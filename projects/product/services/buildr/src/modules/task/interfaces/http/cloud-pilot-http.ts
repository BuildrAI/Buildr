import type { IncomingMessage } from 'node:http';
import { readCloudPilotConfig } from '../../infrastructure/cloud-pilot-config.ts';
import { openPilotAccounts } from '../../persistence/pilot-accounts.ts';
import { createTeamRunApplication } from '../../application/team-run-application.ts';
import { openTeamRunStore } from '../../persistence/team-run-store.ts';

type TaskSnapshot = { recordDigest: string; record: { status: string; scope: { projects: string[] } } };
type Context = {
  request: IncomingMessage;
  suffix: string;
  workspaceId: string;
  root: string;
  authorizeRead(): void;
  authorizeWrite(): void;
  readBody(allowed: Set<string>, label: string, maxBytes: number): Promise<Record<string, unknown>>;
  respond: { setCookie(value: string): void };
};

const route = /^\/tasks\/([a-zA-Z0-9][a-zA-Z0-9._-]*)\/team-pilot(?:\/(login|logout|runs|retry))?$/;
const cookieName = 'buildr-team-pilot';

const reply = (status: number, body: object) => ({ status, body });
const failure = (status: number, code: string, message: string) => reply(status, { error: { code, message } });

export function createCloudPilotHttp(
  inspectTask: (root: string, taskId: string) => TaskSnapshot,
  filename = process.env.BUILDR_CLOUD_TEAM_PILOT_CONFIG,
) {
  const config = filename ? readCloudPilotConfig(filename) : undefined;
  let loginAttempts = 0;
  let loginWindowStarted = 0;
  let authenticating = false;

  return {
    id: 'task.cloud-team-pilot',
    async handle(context: Context) {
      const { request, suffix, workspaceId, root } = context;
      const match = route.exec(suffix);
      if (!match) return null;
      const [, taskId, action] = match;
      const read = request.method === 'GET' && !action;
      if (read) context.authorizeRead();
      else if (request.method === 'POST' && action) context.authorizeWrite();
      else return failure(405, 'method_not_allowed', '此入口不支持该请求方式。');

      if (!config || config.workspaceId !== workspaceId || config.taskId !== taskId || config.root !== root) {
        return read ? reply(200, { enabled: false }) : failure(404, 'team_pilot_unavailable', '此任务未启用团队执行验证。');
      }

      const path = `/api/v1/workspaces/${workspaceId}/tasks/${taskId}/team-pilot`;
      const setSession = (token: string, seconds: number) => context.respond.setCookie(
        `${cookieName}=${token}; Path=${path}; HttpOnly; SameSite=Strict; Secure; Max-Age=${seconds}`,
      );
      const token = request.headers.cookie?.split(';').map(value => value.trim())
        .find(value => value.startsWith(cookieName + '='))?.slice(cookieName.length + 1) ?? '';
      const accounts = openPilotAccounts(config.accountsFile);
      try {
        if (action === 'login') {
          const body = await context.readBody(new Set(['username', 'password']), '试点登录', 4096);
          if (typeof body.username !== 'string' || typeof body.password !== 'string') {
            return failure(400, 'team_pilot_login_invalid', '请输入试点用户名和密码。');
          }
          const time = Date.now();
          if (time - loginWindowStarted >= 60_000) {
            loginWindowStarted = time;
            loginAttempts = 0;
          }
          if (authenticating || loginAttempts >= 10) return failure(429, 'team_pilot_login_limited', '登录尝试过于频繁，请稍后再试。');
          loginAttempts++;
          authenticating = true;
          try {
            const session = await accounts.login(body.username, body.password);
            if (!session) return failure(401, 'team_pilot_login_failed', '用户名或密码错误。');
            if (!accounts.taskRole(config, session.account.id)) {
              accounts.logout(session.token);
              return failure(403, 'team_task_access_denied', '此账号没有该项目的访问权限。');
            }
            accounts.logout(token);
            setSession(session.token, Math.floor((session.expiresAt - Date.now()) / 1000));
            return reply(200, { signedIn: true });
          } finally {
            authenticating = false;
          }
        }
        if (action === 'logout') {
          accounts.logout(token);
          setSession('', 0);
          return reply(200, { signedIn: false });
        }
        const account = accounts.authenticate(token);
        if (!account) return read ? reply(200, { enabled: true, signedIn: false }) : failure(401, 'team_pilot_login_required', '请先登录试点账号。');
        const role = accounts.taskRole(config, account.id);
        if (!role) return read ? reply(200, { enabled: true, signedIn: false }) : failure(403, 'team_task_access_denied', '此账号没有该项目的访问权限。');

        const snapshot = () => {
          const task = inspectTask(root, taskId);
          return task.record.scope.projects.includes(config.projectId) ? task : undefined;
        };
        const runs = openTeamRunStore(config.runsFile);
        try {
          const app = createTeamRunApplication(runs, accounts, {
            async taskRevision() {
              const task = snapshot();
              return read || task?.record.status === 'active' ? task?.recordDigest : undefined;
            },
            async allowedRepositoryCommit(_scope, repository, commit) {
              return repository === config.repositoryId && commit === config.baseCommit;
            },
          });
          if (read) {
            const run = await app.inspect(token, config);
            const task = snapshot();
            return reply(200, { enabled: true, signedIn: true, username: account.username,
              canStart: role === 'owner' && task?.record.status === 'active',
              canRetry: role === 'owner' && task?.record.status === 'active',
              revision: task?.recordDigest, run: run ? {
                runId: run.runId, attempt: run.attempt, status: run.status,
                baseCommit: run.baseCommit, candidateCommit: run.candidateCommit, summary: run.summary,
              } : null });
          }
          if (role !== 'owner') return failure(403, 'team_task_access_denied', '只有任务负责人可以操作执行。');
          if (snapshot()?.record.status !== 'active') return failure(409, 'team_pilot_task_inactive', '只有进行中的任务可以执行。');
          if (action === 'runs') {
            const input = await context.readBody(new Set(['revision', 'requestId']), '提交团队执行', 4096);
            if (typeof input.revision !== 'string' || typeof input.requestId !== 'string' || !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(input.requestId)) {
              return failure(400, 'team_pilot_input_invalid', '执行请求缺少有效的任务版本或请求标识。');
            }
            const result = await app.start(token, config, {
              runId: input.requestId, expectedTaskRevision: input.revision,
              repositoryId: config.repositoryId, baseCommit: config.baseCommit,
            });
            if (result.status === 'accepted') return reply(202, { runId: result.run.runId });
          } else {
            const input = await context.readBody(new Set(['runId', 'attempt']), '恢复团队执行', 4096);
            if (typeof input.runId !== 'string' || typeof input.attempt !== 'number' || !Number.isSafeInteger(input.attempt)) {
              return failure(400, 'team_pilot_input_invalid', '恢复请求缺少有效的执行标识。');
            }
            if (await app.retry(token, config, { runId: input.runId, attempt: input.attempt })) return reply(202, { runId: input.runId });
          }
          return failure(409, 'team_pilot_run_conflict', '任务版本或执行状态已变化，请刷新后再试。');
        } finally {
          runs.close();
        }
      } finally {
        accounts.close();
      }
    },
  };
}

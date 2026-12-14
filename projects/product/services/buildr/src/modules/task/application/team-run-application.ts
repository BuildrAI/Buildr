import type { openPilotAccounts } from '../persistence/pilot-accounts.ts';
import type { openTeamRunStore, TeamRunAttempt, TeamRunScope } from '../persistence/team-run-store.ts';

type TeamRunStart = {
  runId: string;
  repositoryId: string;
  baseCommit: string;
  expectedTaskRevision: string;
};

type TeamRunPolicy = {
  taskRevision(scope: TeamRunScope): Promise<string | undefined>;
  allowedRepositoryCommit(scope: TeamRunScope, repositoryId: string, commit: string): Promise<boolean>;
};

type Store = Pick<ReturnType<typeof openTeamRunStore>, 'enqueue' | 'readLatest' | 'retry'>;
type Accounts = Pick<ReturnType<typeof openPilotAccounts>, 'authenticate' | 'taskRole'>;

function forbidden(): never {
  throw Object.assign(new Error('此账号无权访问或操作该团队任务。'), {
    code: 'team_task_access_denied',
    status: 403,
  });
}

export function createTeamRunApplication(store: Store, accounts: Accounts, policy: TeamRunPolicy) {
  function authorize(token: string, scope: TeamRunScope, requiredRole: 'member' | 'owner') {
    const account = accounts.authenticate(token);
    if (!account) forbidden();
    const role = accounts.taskRole(scope, account.id);
    if (!role || (requiredRole === 'owner' && role !== 'owner')) forbidden();
    return account.id;
  }

  async function observeTask(token: string, scope: TeamRunScope, role: 'member' | 'owner') {
    authorize(token, scope, role);
    const revision = await policy.taskRevision(scope);
    if (!revision) forbidden();
    return revision;
  }

  return {
    async inspect(token: string, scope: TeamRunScope) {
      await observeTask(token, scope, 'member');
      authorize(token, scope, 'member');
      return store.readLatest(scope);
    },

    async start(token: string, scope: TeamRunScope, input: TeamRunStart) {
      const initialRevision = await observeTask(token, scope, 'owner');
      authorize(token, scope, 'owner');
      if (initialRevision !== input.expectedTaskRevision) return { status: 'task_changed' as const };
      const allowed = await policy.allowedRepositoryCommit(scope, input.repositoryId, input.baseCommit);
      const revision = await observeTask(token, scope, 'owner');
      const accountId = authorize(token, scope, 'owner');
      if (!allowed) return { status: 'repository_commit_unavailable' as const };
      if (revision !== input.expectedTaskRevision) return { status: 'task_changed' as const };
      return store.enqueue({
        ...scope,
        runId: input.runId,
        repositoryId: input.repositoryId,
        baseCommit: input.baseCommit,
        taskRevision: revision,
        requestedBy: accountId,
      });
    },

    async retry(token: string, scope: TeamRunScope, attempt: TeamRunAttempt) {
      await observeTask(token, scope, 'owner');
      authorize(token, scope, 'owner');
      return store.retry(scope, attempt);
    },
  };
}

import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { write } from './handoff.ts';
import type { Backend } from './local-page.ts';
import { verify, type Target } from './runtime.ts';
import { prepareUpdate } from './update.ts';

type Ref = { workspaceId: string; id: string };
type Run = {
  id: string;
  participantId: string;
  generation: string;
  status: string;
  accepted: boolean;
  stopRequested?: boolean;
  executionState?: string;
  resourcesReleased?: boolean;
  model?: string;
  modelAccountId?: string;
  modelAccountIdentity?: string;
  modelAccountRevision?: string;
  permissionMode?: string;
  reasoningEffort?: string;
  serviceTier?: string;
  provider: string;
  tools: { status: string }[];
};
type View = Ref & {
  cwd?: string;
  title: string;
  revision: string;
  run?: Run;
  retainedRuns?: Run[];
  pendingSend?: { id: string; state: string };
  requests: unknown[];
  participants: { id: string; connectionId: string }[];
  stopRequest?: { id: string; runIds: string[] };
  activity?: { active: boolean; pendingDecisionCount?: number; pendingSend?: { state: string } };
};
type Saved = Ref & { runId: string; generation: string; stopId: string };
const list = '/api/v1/app/agent-service/conversations';
function endpoint({ workspaceId, id }: Ref) {
  if (!/^[a-f0-9-]{36}$/.test(id) || !workspaceId || /^\.{1,2}$/.test(workspaceId))
    throw Error('会话身份无效');
  if (workspaceId === '@default') return `${list}/${id}`;
  if (workspaceId.startsWith('scope:')) {
    const parts = JSON.parse(Buffer.from(workspaceId.slice(6), 'base64url').toString());
    if (
      !Array.isArray(parts) ||
      parts.length !== 2 ||
      parts.some((x) => typeof x !== 'string' || !x || /^\.{1,2}$/.test(x))
    )
      throw Error('执行范围无效');
    return `/api/v1/harness/sources/${encodeURIComponent(parts[0])}/scopes/${encodeURIComponent(parts[1])}/conversations/${id}`;
  }
  return `/api/v1/workspaces/${encodeURIComponent(workspaceId)}/agent-conversations/${id}`;
}
function sessions(data: string, backend: Backend, request: typeof fetch) {
  const file = path.join(data, 'quit-sessions.json');
  const saved: Saved[] = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : [];
  if (!Array.isArray(saved)) throw Error('退出记录不可读');
  async function call<T>(url: string, body?: unknown): Promise<T> {
    const response = await request(backend.origin + url, {
      method: body ? 'POST' : 'GET',
      redirect: 'error',
      signal: AbortSignal.timeout(15000),
      headers: {
        origin: backend.origin,
        'x-buildr-session': backend.token,
        'content-type': 'application/json',
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    if (!response.ok) throw Error('会话操作未确认，请核对原对话');
    return response.json();
  }
  async function read(ref: Ref) {
    const view = await call<View>(endpoint(ref) + '?limit=1');
    if (view.workspaceId !== ref.workspaceId || view.id !== ref.id) throw Error('会话已变化');
    return view;
  }
  return { saved, call, read, save: () => write(file, saved) };
}
const active = (run: Run) =>
  run.executionState === 'active' ||
  run.tools.some((t) => t.status === 'running') ||
  (!run.resourcesReleased &&
    ['starting', 'running', 'waiting-approval', 'waiting-question', 'tools-active', 'stopping'].includes(
      run.status,
    ));

export async function stopSessions(data: string, backend: Backend, request = fetch) {
  const { call, saved, save, read } = sessions(data, backend, request);
  const candidates: View[] = [];
  let cursor: string | undefined;
  do {
    const page = await call<{ conversations: View[]; nextCursor?: string }>(
      list + '?limit=100' + (cursor ? '&cursor=' + encodeURIComponent(cursor) : ''),
    );
    for (const row of page.conversations) {
      if (
        row.activity?.pendingSend?.state === 'waiting' ||
        row.activity?.pendingDecisionCount ||
        (row.run && active(row.run)) ||
        row.retainedRuns?.some(active)
      )
        candidates.push(row);
    }
    // The list places all active rows before inactive history.
    cursor = page.conversations.every((row) => row.activity?.active !== false) ? page.nextCursor : undefined;
  } while (cursor);
  const stops = [];
  for (const row of candidates) {
    const view = await read(row);
    const run = view.run;
    if (run?.id !== row.run?.id) throw Error('执行已变化，请重新核对');
    const runs = [...(run ? [run] : []), ...(view.retainedRuns ?? [])];
    if (!runs.some(active) && !view.requests.length && view.pendingSend?.state !== 'waiting') continue;
    const stopId = randomUUID();
    if (run && active(run) && !run.stopRequested) {
      saved.push({
        id: view.id,
        workspaceId: view.workspaceId,
        runId: run.id,
        generation: run.generation,
        stopId,
      });
    }
    stops.push({
      url: endpoint(view) + '/stop-all',
      body: {
        expectedRevision: view.revision,
        clientRequestId: stopId,
        observedScope: {
          currentRunId: run?.id ?? null,
          pendingSendId: view.pendingSend?.id ?? null,
          targets: runs.map((r) => ({
            runId: r.id,
            participantId: r.participantId,
            generation: r.generation,
          })),
        },
      },
    });
  }
  if (stops.length) save();
  for (const stop of stops) {
    const result = await call<View>(stop.url, stop.body);
    if (result.stopRequest?.id !== stop.body.clientRequestId) throw Error('停止请求未确认');
  }
}

export async function quitDesktop(target: Target, backend: Backend) {
  async function idle() {
    const state = await verify(target);
    if (state.backend?.token !== backend.token || state.backend.origin !== backend.origin)
      throw Error('后台身份发生变化');
    return state.idle;
  }
  await idle();
  await stopSessions(target.data, backend);
  for (let i = 0; i < 60; i++) {
    if (await idle()) return prepareUpdate(target, backend);
    await delay(250);
  }
  throw Error('后台仍忙或尚未确认停止');
}

export type ResumeRow = { title: string; directory: string; model: string; permission: string };
export type Picker = (rows: ResumeRow[], notices: string[]) => Promise<number[]>;

function matches(ref: Saved, view: View) {
  const run = view.run;
  return (
    run &&
    run.id === ref.runId &&
    run.generation === ref.generation &&
    run.status !== 'completed' &&
    view.stopRequest?.id === ref.stopId &&
    view.stopRequest.runIds.includes(run.id)
  );
}
function resumable(view: View) {
  const run = view.run;
  const connectionId = view.participants.find((p) => p.id === run?.participantId)?.connectionId;
  if (
    !run ||
    !connectionId ||
    !run.accepted ||
    run.status !== 'stopped' ||
    active(run) ||
    view.requests.length ||
    view.pendingSend ||
    view.retainedRuns?.some(active) ||
    run.tools.some((t) => t.status !== 'completed')
  )
    return;
  return { run, connectionId };
}

export async function offerSessions(
  data: string,
  backend: Backend,
  ask: Picker,
  warn: (message: string) => void,
  request = fetch,
) {
  const { saved, save, call, read } = sessions(data, backend, request);
  if (!saved.length) return;
  const options: { ref: Saved; revision: string; row: ResumeRow }[] = [];
  const retry: Saved[] = [];
  const notices: string[] = [];
  const seen = new Set<string>();
  for (const ref of saved) {
    let view: View;
    try {
      view = await read(ref);
    } catch {
      retry.push(ref);
      continue;
    }
    if (!matches(ref, view)) continue;
    const key = endpoint(ref);
    if (seen.has(key)) continue;
    seen.add(key);
    const ready = resumable(view);
    if (!ready) {
      notices.push(`“${view.title}”暂不能接续，请核对原对话。`);
      continue;
    }
    const { run } = ready;
    options.push({
      ref,
      revision: view.revision,
      row: {
        title: view.title,
        directory: view.cwd || view.workspaceId,
        model: run.model || run.provider,
        permission: run.permissionMode === 'full-access' ? '完全访问' : '默认权限',
      },
    });
  }
  if (retry.length) notices.push(`${retry.length} 个会话无法核对，已保留记录。`);
  const selected = options.length
    ? new Set(
        await ask(
          options.map((o) => o.row),
          notices,
        ),
      )
    : new Set<number>();
  // Consume decisions before the first send; never persist consent or replay unknown outcomes.
  saved.splice(0, saved.length, ...retry);
  save();
  const failures: string[] = options.length ? [] : notices;
  for (const [index, { ref, revision, row }] of options.entries()) {
    if (!selected.has(index)) continue;
    const view = await read(ref).catch(() => undefined);
    const ready = view && view.revision === revision && matches(ref, view) && resumable(view);
    if (!view || !ready) {
      failures.push(`“${row.title}”状态已变化或无法核对，未继续。`);
      continue;
    }
    const { run, connectionId } = ready;
    const {
      model,
      modelAccountId,
      modelAccountIdentity,
      modelAccountRevision,
      reasoningEffort,
      serviceTier,
      permissionMode,
    } = run;
    try {
      await call(endpoint(ref) + '/send', {
        clientRequestId: randomUUID(),
        expectedRevision: view.revision,
        continueRunId: run.id,
        connectionId,
        text: '',
        model,
        modelAccountId,
        modelAccountIdentity,
        modelAccountRevision,
        reasoningEffort,
        serviceTier,
        permissionMode,
      });
    } catch {
      failures.push(`“${row.title}”接续结果未确认，请核对原对话，不会自动重试。`);
    }
  }
  if (failures.length) warn(failures.join('\n'));
}

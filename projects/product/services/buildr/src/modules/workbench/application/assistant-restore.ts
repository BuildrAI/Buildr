import { diagnostic, requireThat, type Event, type Goals, type Job } from './assistant-contract.ts';
import type { AssistantStore } from '../persistence/assistant-store.ts';

export type Restore = (
  input: { goal: string; revision: number; task?: string; version?: number },
  current?: () => boolean,
) => Promise<ReturnType<Goals['read']>>;

type Candidate = {
  id: string;
  title: string;
  revision: number;
  status: string;
  updatedAt: string;
  tasks: Pick<Job, 'id' | 'title' | 'scope' | 'version'>[];
};
export function restoreCandidates(
  summaries: ReturnType<Goals['list']>['tasks'],
  roster: Job[],
  directory: string[],
  focus: string | undefined,
  budget: number,
) {
  const rows: Candidate[] = [];
  const grouped = new Map<string, Job[]>();
  for (const j of roster) {
    if (!j.archived || (focus && focus !== j.goal)) continue;
    const group = grouped.get(j.goal) ?? [];
    group.push(j);
    grouped.set(j.goal, group);
  }
  for (const { id, title, revision, status, workspaceIds, updatedAt } of summaries.sort(
    (a, b) => b.updatedAt.localeCompare(a.updatedAt),
  )) {
    const group = grouped.get(id);
    if (!group?.every((j) => directory.includes(j.scope))) continue;
    if (!workspaceIds?.every((scope) => directory.includes(scope))) continue;
    const tasks = group
      .filter((j) => j.sealed && j.conversation && j.revision && !j.replacedBy && workspaceIds.includes(j.scope))
      .map(({ id, title, scope, version }) => ({ id, title, scope, version }));
    if (status === 'active' ? !tasks.length : !['completed', 'abandoned'].includes(status)) continue;
    const row = { id, title, revision, status, updatedAt, tasks };
    const size = Buffer.byteLength(JSON.stringify(row)) + 1;
    if (size > budget) continue;
    rows.push(row);
    budget -= size;
    if (rows.length === 100) break;
  }
  return rows;
}

export async function applyRestore(
  store: AssistantStore,
  restore: Restore,
  batch: Event[],
  stamp: number,
  candidates: Candidate[],
  result: {
    restore: { message?: unknown; goal?: unknown; tasks?: unknown };
    question?: unknown;
    instructionGoal?: unknown;
    actions?: unknown;
    holdTasks?: unknown;
    instructionIds?: unknown;
  },
  isolated: boolean,
) {
  const first = batch[0]!;
  const request = result.restore;
  const goal = candidates.find((g) => g.id === request?.goal);
  const ids: unknown = request?.tasks;
  if (
    !isolated ||
    !goal ||
    request.message !== first.id ||
    !Array.isArray(ids) ||
    ids.length !== new Set(ids).size ||
    ids.some((id) => !goal.tasks.some((j) => j.id === id)) ||
    first.operation !== (ids.length ? 'restoreTasks' : 'restoreGoal') ||
    (!ids.length && goal.status === 'active') ||
    result.question ||
    result.instructionGoal ||
    [result.actions, result.holdTasks, result.instructionIds].some(
      (v) => v !== undefined && (!Array.isArray(v) || v.length),
    )
  ) {
    store.batch(stamp, batch, true, () => [], {
      role: 'notice', visible: true,
      text: '未执行恢复。请单独说明要恢复的原目标，以及是否要恢复哪些任务。',
    });
    return;
  }
  const selected = goal.tasks.filter((j) => ids.includes(j.id));
  // Consume before crossing the asynchronous conversation boundary. On a lost
  // reply or restart, a pending message must never replay an unseal operation.
  if (
    !store.batch(stamp, batch, true, () => [], {
      goal: goal.id,
      text: `正在核对「${goal.title}」的恢复请求，结果以实际状态为准。`,
    })
  )
    return;
  const current = () => store.inbox().stamp === stamp;
  const notes: string[] = [];
  let confirmed = false;
  let checking = `目标「${goal.title}」及所选任务`;
  try {
    requireThat(current() && selected.every((j) => store.get(j.id).version === j.version), '输入或原任务已变化。', 409);
    let revision = goal.revision;
    if (goal.status !== 'active') {
      revision = (await restore({ goal: goal.id, revision }, current)).revision;
      notes.push(`已恢复目标「${goal.title}」。`);
    }
    for (const task of selected) {
      checking = `任务「${task.title}」`;
      await restore({ goal: goal.id, revision, task: task.id, version: task.version }, current);
      notes.push(`已恢复任务「${task.title}」的原会话。`);
    }
    confirmed = true;
    notes.push(selected.length ? '未发送执行指令，等待新要求。' : '原任务会话仍归档。');
  } catch (error) {
    notes.push(`未确认${checking}的恢复结果，已停止后续恢复，请核对原记录。${diagnostic(error)}`);
  }
  store.restoreResult(first.id, goal.id, notes.join(''), confirmed);
}

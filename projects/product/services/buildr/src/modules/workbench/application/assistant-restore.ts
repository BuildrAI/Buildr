import { diagnostic, requireThat, type Event, type Goals, type Input, type Job } from './assistant-contract.ts';
import type { AssistantStore } from '../persistence/assistant-store.ts';

export type Restore = (
  input: { goal: string; revision: number; task?: string; version?: number },
  current?: () => boolean,
) => Promise<ReturnType<Goals['read']>>;

// Only current user text can open this capability. The planner still has to
// distinguish a request from a question, example, correction or unrelated work.
export function restoreContext(input: Input) {
  return (
    input.mode === 'auto' &&
    !input.task &&
    !input.material &&
    !input.previousTasks &&
    input.text
      .split(/[，,。；;！？!?\n]/)
      .some(
        (part) =>
          /恢复|还原|解封|取消归档|撤销归档|重新开启|重新打开|重开|\b(?:restore|unarchive|reopen)\b/i.test(part) &&
          !/(?:不要|不用|别|禁止|无需|暂不|没有|为什么|为何|如何|怎么).*(?:恢复|还原|解封|归档|重开)|\b(?:don't|do not|why|how)\b/i.test(
            part,
          ),
      )
  );
}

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
  text: string,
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
  const named = (item: (typeof summaries)[number]) => Number(text.includes(item.title) || text.includes(item.id));
  for (const { id, title, revision, status, workspaceIds, updatedAt } of summaries.sort(
    (a, b) => named(b) - named(a) || b.updatedAt.localeCompare(a.updatedAt),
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
    (ids.length && /只恢复(?:原)?目标|(?:不要|不用|别|无需|暂不)恢复.{0,8}(?:任务|会话)/.test(first.text)) ||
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

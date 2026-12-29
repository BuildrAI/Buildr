import { randomUUID } from 'node:crypto';
import type { ExecutionReceipt } from '../domain/assistant.ts';
import type { Host } from './assistant-goal-loop.ts';
import { diagnostic, requireThat, type Job } from './assistant-contract.ts';

// No transaction spans Harness and the two workbench stores. Keep compensation
// conditional on exactly the revisions returned by our own visibility writes.
export async function archiveGoal(host: Host, peers: Job[], stamp: number, summary: string, reviewedRevision: number, covered: ReadonlySet<string>, answer: import('../domain/assistant-answer.ts').Answer, reported: ExecutionReceipt[] = [], readings?: import('../domain/assistant.ts').Reading[], resolvedBlocker = false) {
  const {
    goals,
    store,
    port: { conversations: c },
  } = host;
  const first = peers[0]!;
  const history = store
    .jobs()
    .filter((j) => j.goal === first.goal && (j.archived || j.cancelled || j.replacedBy) && j.conversation);
  const sessions = [...peers, ...history];
  const changed = new Map<Job, string>();
  const wasHidden = new Set<Job>();
  const guard = () => {
    const goal = goals.read(first.goal);
    const all = store.jobs().filter((j) => j.goal === goal.id);
    requireThat(goal.status === 'active', '目标已不是进行中状态，未归档。', 409);
    requireThat(goal.attention?.kind !== 'decision' || (resolvedBlocker && first.lifecycle?.userRequested && first.lifecycle.mode === 'finish'), '目标仍有待决定事项，未归档。', 409);
    requireThat(first.lifecycle?.userRequested || (!goal.attention && goal.delivery !== 'keep'), '目标仍待验收或要求保留，未归档。', 409);
    // goal.executionSessions holds external Cindy partner session links (with optional deviceId),
    // not Buildr Harness j.conversation IDs; preserve them as history without blocking archive.
    requireThat(store.inbox().stamp === stamp, '收到新消息或新回报，已暂缓本次归档。', 409);
    requireThat(
      all.every(
        (j) =>
          sessions.some((p) => p.id === j.id && p.version === j.version) ||
          (!j.conversation && (j.archived || j.cancelled || j.replacedBy)),
      ),
      '目标下的执行任务列表或版本已变化，未归档。',
      409,
    );
    requireThat(
      goal.revision === reviewedRevision && peers.every((j) =>
        !store.superseded(j, covered) && goal.workspaceIds?.includes(j.scope) && host.scopes().includes(j.scope)),
      '目标内容已更新、已有新指令或工作空间已不可用，未归档。',
      409,
    );
    for (const task of goal.formalTasks ?? [])
      requireThat(
        'status' in task && ['completed', 'abandoned'].includes(task.status),
        '关联工程任务未结束或无法核实。',
        409,
      );
    for (const j of sessions)
      requireThat(
        host.scopes().includes(j.scope) && goals.canArchiveSession(goal.id, j.conversation!, j.links),
        '会话或工程任务仍在使用、未结束或无法核实。',
        409,
      );
    requireThat(
      history.every(
        (j) =>
          !j.paused &&
          !j.stopping &&
          (!j.changedFiles || j.readOnlyRun === j.run || (j.phase === 'delivered' && j.links.length)),
      ),
      '历史执行仍有待核对变更，未归档。',
      409,
    );
    return goal;
  };
  async function check(j: Job) {
    const v = await c.read(j.scope, j.conversation!, { limit: 1, compactTools: true });
    requireThat(
      v.id === j.conversation &&
        v.workspaceId === j.scope &&
        v.revision === (changed.get(j) ?? j.revision) &&
        v.run?.id === j.run &&
        v.run &&
        ((v.run.status === 'completed' && v.run.accepted) || (history.includes(j) && v.run.status === 'stopped')) &&
        !v.run.tools.some((t) => t.status !== 'completed') &&
        !v.requests.length &&
        !v.pendingSend &&
        !v.retainedRuns?.length &&
        !v.childOf &&
        (!changed.has(j) || (v.hidden && v.archived)),
      '会话已变化、仍有占用或未确认结束。',
      409,
    );
    return v;
  }
  let writing = false;
  const release = host.beginArchive?.(first.goal);
  try {
    guard();
    const views = await Promise.all(sessions.map(check));
    for (const [i, j] of sessions.entries()) {
      if (views[i]!.archived) continue;
      if (views[i]!.hidden) wasHidden.add(j);
      guard();
      writing = true;
      const v = await c.update(j.scope, j.conversation!, { expectedRevision: j.revision!, hidden: true, archived: true });
      requireThat(v.archived && v.hidden && v.workspaceId === j.scope && v.id === j.conversation, '未确认会话归档结果。', 409);
      changed.set(j, v.revision);
      writing = false;
    }
    await Promise.all(sessions.map(check));
    const goal = guard();
    const updates = peers.map((j) => ({
      ...j,
      revision: changed.get(j) ?? j.revision,
      archived: true,
      sealed: true,
      checkedRun: j.run,
      phase: 'delivered' as const,
      lifecycle: undefined,
      detail: '已收尾归档',
      goalSummary: summary,
    }));
    for (const j of history)
      updates.push({
        ...j,
        revision: changed.get(j) ?? j.revision,
        archived: true,
        sealed: true,
        checkedRun: j.run,
        phase: 'delivered',
        lifecycle: undefined,
        detail: '历史执行已归档',
        goalSummary: summary,
      });
    const messageId = randomUUID();
    requireThat(
      store.settle(stamp, peers, updates, { id: messageId, goal: goal.id, task: first.id, ...answer, archiveCount: sessions.length,
        requestedArchive: first.lifecycle?.userRequested && first.lifecycle.mode === 'archive' ? goal.title : undefined, readings }, () => {
        goals.completeArchived(goal.id, {
          expectedRevision: goal.revision,
          status: 'completed',
          result: { summary },
          progress: summary.slice(0, 3000),
          nextStep: '',
        }, messageId);
      }, undefined, reported),
      '归档期间收到新要求，未结束目标。',
      409,
    );
  } catch (error) {
    let uncertain = writing;
    if (goals.read(first.goal).status === 'active')
      for (const [j, revision] of changed) {
        try {
          const restored = await c.update(j.scope, j.conversation!, { expectedRevision: revision, hidden: wasHidden.has(j), archived: false });
          if (restored.archived || !!restored.hidden !== wasHidden.has(j)) uncertain = true;
          else j.revision = restored.revision;
        } catch {
          uncertain = true;
        }
      }
    return `未确认目标归档。${diagnostic(error)}${uncertain ? '部分会话状态待核对，未重放。' : ''}`;
  } finally {
    release?.();
  }
}

import { randomUUID } from 'node:crypto';
import type { ExecutionReceipt } from '../domain/assistant.ts';
import type { Host } from './assistant-goal-loop.ts';
import { diagnostic, requireThat, type Job } from './assistant-contract.ts';

// No transaction spans Harness and the two workbench stores. Keep compensation
// conditional on exactly the revisions returned by our own visibility writes.
export async function archiveGoal(host: Host, peers: Job[], stamp: number, summary: string, reviewedRevision: number, covered: ReadonlySet<string>, answer: import('../domain/assistant-answer.ts').Answer | undefined, reported: ExecutionReceipt[] = [], readings?: import('../domain/assistant.ts').Reading[], resolvedBlocker = false) {
  const {
    goals,
    store,
    port: { conversations: c },
  } = host;
  const first = peers[0]!;
  const history = store
    .jobs()
    .filter((j) => j.goal === first.goal && (j.archived || j.cancelled || j.replacedBy) && j.conversation);
  // A handed-off discussion is a conversation to seal, not a worker or a receipt.
  const discussions = store.managedJobs().filter(j => j.goal === first.goal && j.discussion?.handedOff &&
    j.conversation && !j.archived);
  const executionCount = peers.length + history.length;
  const sessions = [...peers, ...history, ...discussions];
  let plan = first.archivePlan;
  const changed = new Map<Job, string>();
  const wasHidden = new Set<Job>();
  const guard = () => {
    const goal = goals.read(first.goal);
    const all = store.managedJobs().filter((j) => j.goal === goal.id);
    requireThat(!all.some(j => j.discussion && !j.archived && !j.discussion.handedOff),
      '目标下仍有未交办的深度讨论，请先核对并结束讨论。', 409);
    requireThat((first.lifecycle?.mode === 'idle' && goal.status === 'completed' && peers.every(j => j.archiveAfterDelivery)) || (first.lifecycle?.userRequested &&
      (first.lifecycle.mode === 'archive' || first.lifecycle.archiveRequested)), '缺少归档请求或发布交付依据。', 409);
    requireThat(goal.status === 'active' || (goal.status==='completed' && goal.deliveryFact && !goal.deliveryFact.keep && first.lifecycle?.mode==='idle'), '目标已不是进行中状态，未归档。', 409);
    requireThat(goal.attention?.kind !== 'decision' || (resolvedBlocker && first.lifecycle?.userRequested &&
      (first.lifecycle.mode === 'finish' || (first.lifecycle.mode==='archive' && first.lifecycle.internalReview===reviewedRevision &&
        goals.reviewableDecision(goal.id,reviewedRevision)))), '目标仍有待决定事项，未归档。', 409);
    requireThat(first.lifecycle?.userRequested || (!goal.attention && goal.delivery !== 'keep'), '目标仍待验收或要求保留，未归档。', 409);
    // goal.executionSessions holds external Cindy partner session links (with optional deviceId),
    // not Buildr Harness j.conversation IDs; preserve them as history without blocking archive.
    requireThat(store.inbox().stamp === stamp, '收到新消息或新回报，已暂缓本次归档。', 409);
    requireThat(
      all.every(
        (j) =>
          sessions.some((p) => p.id === j.id && p.version === j.version) ||
          (j.discussion && j.archived && j.sealed) ||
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
  const silent = !answer && first.lifecycle?.mode === 'idle';
  let writing = false;
  const release = host.beginArchive?.(first.goal);
  try {
    guard();
    const views = await Promise.all(sessions.map(check));
    guard();
    if (store.lane === 'execution') {
      if (answer || (silent && !plan)) {
        // Report the confirmed work, not an archive success. Commit the
        // remaining intent and all receipt links together with that bubble.
        const message = answer ? randomUUID() : '';
        plan = {safetyReviewed:true, message, revision: reviewedRevision, stamp, covered:[...covered], resolved:resolvedBlocker,
          members:sessions.map(j=>({id:j.id, version:j.version + Number(peers.includes(j)),
            conversation:j.conversation, run:j.run, operation:randomUUID()}))};
        const pending = peers.map(j=>({...j, archivePlan:j===first ? plan : undefined,
          ...(answer ? {lastReport:{run:j.run!,messageId:message},goalSummary:summary,summaryMessage:message} : {})}));
        const note = answer
          ? {...answer,id:message,goal:first.goal,task:first.id,readings}
          : {role:'notice' as const,visible:false,goal:first.goal,task:first.id,text:''};
        requireThat(store.settle(stamp,peers,pending,note,
          undefined,undefined,answer ? reported : []),'成果依据变化，未提交归档。',409);
        pending.forEach((j,i)=>Object.assign(peers[i]!,j,{version:j.version+1}));
        if (answer) host.published?.();
      }
      requireThat(plan?.safetyReviewed && plan.members.length === sessions.length && sessions.every(j=>plan!.members.some(m=>
        m.id===j.id && m.version===j.version && m.conversation===j.conversation && m.run===j.run)) &&
        (silent || store.events([plan.message]).some(m=>m.role==='assistant' && m.goal===first.goal && m.task===first.id)),
        '已汇报的归档依据变化，未重放。',409);
      if (host.port.draining?.() || host.port.lifetime?.aborted) return;
    }
    for (const [i, j] of sessions.entries()) {
      if (views[i]!.archived) continue;
      if (views[i]!.hidden) wasHidden.add(j);
      guard();
      writing = true;
      const write = () => c.update(j.scope, j.conversation!, { expectedRevision: j.revision!, hidden: true, archived: true });
      const v = plan ? await store.operation(plan.members.find(m=>m.id===j.id)!.operation,'archive',write) : await write();
      requireThat(v.archived && v.hidden && v.workspaceId === j.scope && v.id === j.conversation, '未确认会话归档结果。', 409);
      changed.set(j, v.revision);
      writing = false;
    }
    await Promise.all(sessions.map(check));
    const goal = guard();
    const updates: Job[] = peers.map((j) => ({
      ...j,
      revision: changed.get(j) ?? j.revision,
      archived: true,
      sealed: true,
      checkedRun: j.run,
      phase: 'delivered' as const,
      lifecycle: undefined,
      detail: '已完成',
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
    for (const j of discussions) updates.push({
      ...j, revision: changed.get(j) ?? j.revision, archived: true, sealed: true, detail: '深度讨论已归档',
    });
    const messageId = plan?.message ?? randomUUID();
    const note = plan
      ? { role: 'notice' as const, goal: goal.id, task: first.id, visible: false,
          text: `已完成并归档 ${executionCount} 个执行会话，历史保留。` }
      : { id: messageId, goal: goal.id, task: first.id, ...answer!, archiveCount: executionCount, readings };
    requireThat(
      store.settle(stamp, peers, updates, note, () => {
        if (goal.status==='completed') return;
        goals.completeArchived(goal.id, {
          expectedRevision: goal.revision,
          status: 'completed',
          result: { summary },
          progress: summary.slice(0, 3000),
          nextStep: '',
        }, messageId);
      }, undefined, plan ? [] : reported),
      '归档期间收到新要求，未结束目标。',
      409,
    );
  } catch (error) {
    let uncertain = writing;
    if (goals.read(first.goal).status === 'active' || (first.lifecycle?.mode==='idle' && !store.get(first.id).archived))
      for (const [j, revision] of changed) {
        try {
          const restored = await c.update(j.scope, j.conversation!, { expectedRevision: revision, hidden: wasHidden.has(j), archived: false });
          if (restored.archived || !!restored.hidden !== wasHidden.has(j)) uncertain = true;
          else j.revision = restored.revision;
        } catch {
          uncertain = true;
        }
      }
    const alreadyCompleted = first.lifecycle?.mode === 'idle' && goals.read(first.goal).status === 'completed';
    return `${alreadyCompleted ? '目标已完成，但关联会话暂未归档。' : '未确认目标已完成。'}${diagnostic(error)}${uncertain ? '部分会话状态待核对，未重放。' : ''}`;
  } finally {
    release?.();
  }
}

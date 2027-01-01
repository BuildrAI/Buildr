import { boundCompletion, type ExecutionReceipt } from '../domain/assistant.ts';
export { boundCompletion } from '../domain/assistant.ts';
import type { Goals, Job } from './assistant-contract.ts';
import { requireThat } from './assistant-contract.ts';

export const DEFAULT_FINISH_BRIEF = '核对并完成本任务收尾；无变更无需制造提交，有未完成项或阻塞直接说明。';

export type GoalLifecycleMode = 'finish' | 'archive';

// Each key identifies a source in this review, not a durable requirement or permission.
export const archiveChecks = ['deliveryIntegration', 'worktreesBranches', 'instancesResources', 'conflictsAcceptance', 'operationResults'];
export function coversGoal(keys: string[], coverage: unknown, allowOpen = false) {
  if (!Array.isArray(coverage) || coverage.length !== keys.length) return false;
  const remaining = new Set(keys);
  return coverage.every((item) =>
    remaining.delete(item?.key) &&
    (item.status === 'met' || (allowOpen && item.status === 'open') || (!archiveChecks.includes(item.key) && item.status === 'superseded')) &&
    typeof item.basis === 'string' && !!item.basis.trim(),
  );
}

export function completionSources(peers: Job[], receipts: (ExecutionReceipt | undefined)[]) {
  const sources = new Set<string>();
  peers.forEach((job, i) => {
    const receipt = receipts[i];
    if (job.paused || job.stopping || job.cleanup || job.requests.length || job.cancelled || job.archived ||
        job.replacedBy || !boundCompletion(job, receipt)) return;
    for (const id of receipt.sources) if (job.sources.includes(id)) sources.add(id);
  });
  return sources;
}

// Cross-assignment discharge requires both a current receipt and an explicit
// finding on that very message. An open item may justify follow, never closure.
export function reviewedSources(peers: Job[], receipts: (ExecutionReceipt | undefined)[], keys: string[], coverage: unknown) {
  if (!keys.length || !coversGoal(keys, coverage, true) || !Array.isArray(coverage)) return new Set<string>();
  const sources = completionSources(peers, receipts);
  return new Set<string>(coverage.filter(item => item.status !== 'open' && sources.has(item.key)).map(item => item.key));
}

// A follow can repair a *specific* open message handled by another worker.
// The decision must map the gap to this assignment; an open flag alone is not
// permission. Keep the key outside reviewedSources, including after a restart.
export function repairSource(
  target: Job, peers: Job[], receipts: (ExecutionReceipt | undefined)[], keys: string[],
  decision: {coverage?: unknown; missingRequired?: unknown; task?: unknown; needsUser?: unknown},
) {
  const { coverage, missingRequired } = decision;
  if (decision.task !== target.id || decision.needsUser || !Array.isArray(missingRequired) || !missingRequired.length ||
      !missingRequired.every(v => typeof v === 'string' && v.trim()) || !Array.isArray(coverage) ||
      !coversGoal(keys, coverage, true) || !peers.every((j, i) => boundCompletion(j, receipts[i]))) return;
  const items = coverage.filter(item => item.repairTask !== undefined);
  if (items.length !== 1 || items[0].status !== 'open' || items[0].repairTask !== target.id) return;
  const message: string = items[0].key;
  const targetReceipt = receipts[peers.indexOf(target)];
  const owner = peers.find((j, i) => j.goal === target.goal && j.scope === target.scope &&
    j.sources.includes(message) && receipts[i]!.sources.includes(message));
  if (owner && target.sources.some(id => targetReceipt?.sources.includes(id) &&
      coverage.some(item => item.key === id && item.status !== 'superseded')))
    return { message, owner: owner.id, task: target.id };
}

// A receipt may settle a factual obstacle, never a choice, approval or acceptance.
// The caller commits only after the inbox, roster and goal revision still match.
export function reviewBlocker(
  goal: ReturnType<Goals['read']>, peers: Job[], receipts: (ExecutionReceipt | undefined)[],
  proof: unknown, batchConfirmed: boolean | undefined,
) {
  if (goal.attention?.kind !== 'decision' || !proof || typeof proof !== 'object') return;
  const { kind, revision, quote, nextQuestion } = proof as Record<string, unknown>;
  if (kind !== 'external' || revision !== goal.revision || typeof quote !== 'string' || !quote.trim()) return;
  if (nextQuestion !== undefined && (typeof nextQuestion !== 'string' || !nextQuestion.trim() || nextQuestion.length > 1000)) return;
  const bound = peers.some((job, i) => {
    const r = receipts[i];
    if (!r || r.status !== 'completed' || r.goal !== goal.id || r.task !== job.id || r.scope !== job.scope ||
        r.run !== job.run || r.conversation !== job.conversation || !r.final.includes(quote)) return false;
    if (job.lifecycle) {
      const batch=job.lifecycle;
      if(!batchConfirmed || !batch.userRequested || !batch.request || !r.requests.includes(batch.request)) return false;
      if(batch.mode==='finish') return true;
      // Historical internal questions need a fresh read-only observation, not
      // a re-interpretation of a previous receipt or an implied approval.
      return batch.mode==='archive' && batch.internalReview===revision && job.goalRevision===revision &&
        (proof as Record<string,unknown>).internalOnly===true && !nextQuestion && !r.files.length &&
        !!r.receivedAt && Date.parse(r.receivedAt)>Date.parse(goal.updatedAt);
    }
    return job.phase === 'checking' && !job.recheckRun && job.goalRevision === goal.revision &&
      r.requests.includes(job.request) && !!r.receivedAt && Date.parse(r.receivedAt) > Date.parse(goal.updatedAt);
  });
  if (bound) return { nextQuestion: typeof nextQuestion === 'string' ? nextQuestion.trim() : undefined };
}

export function selectFinishTasks(
  goal: ReturnType<Goals['read']>,
  peers: Job[],
  mode: GoalLifecycleMode,
  finishTasks?: unknown,
): Job[] {
  if (mode === 'archive') {
    if (finishTasks !== undefined) {
      requireThat(
        Array.isArray(finishTasks) && finishTasks.length === 0,
        '仅归档不派发工程收尾指令。',
        400,
      );
    }
    return [];
  }
  if (finishTasks === undefined) {
    return peers.filter(
      (j) =>
        j.phase !== 'delivered' ||
        (j.changedFiles && j.readOnlyRun !== j.run) ||
        j.links.length ||
        goal.formalTasks?.length,
    );
  }
  requireThat(
    Array.isArray(finishTasks) &&
      new Set(finishTasks).size === finishTasks.length &&
      finishTasks.every((id) => typeof id === 'string' && peers.some((j) => j.id === id)),
    '收尾任务列表包含无效、重复或不属于该目标的任务。',
    400,
  );
  const selected = new Set(finishTasks as string[]);
  return peers.filter((j) => selected.has(j.id));
}

export function validateGoalLifecycle(input: {
  goal: ReturnType<Goals['read']>;
  peers: Job[];
  mode: GoalLifecycleMode;
  expectedGoalRevision: number;
  allowedPhases: readonly Job['phase'][];
  userRequested?: boolean;
  checkPeer?: (job: Job) => boolean;
}) {
  const { goal, peers, mode, expectedGoalRevision, allowedPhases, checkPeer } = input;
  const check = (ok: unknown, reason: string) => requireThat(ok, `目标「${goal.title}」${reason}，未启动${mode === 'finish' ? '收尾' : '归档'}。`, 409);
  check(goal.status === 'active', '已不在进行中');
  check(goal.revision === expectedGoalRevision, '版本已变化');
  check(input.userRequested || goal.attention?.kind !== 'decision', '有待决定事项');
  check(peers.length, '没有可核对的执行');
  for (const job of peers) {
    check(!checkPeer || checkPeer(job), '执行版本已变化或不在本次范围');
    check(job.conversation && job.run, '缺少原执行会话或轮次');
    check(!job.paused, '执行已暂停');
    check(!job.cleanup, '正在核对取消收尾');
    check(!job.stopping, '正在停止执行');
    check(!job.requests.length, '有未回答的执行请求');
    check(!job.priorRequest, '上一条派发尚未确认');
    check(!job.lifecycle || job.phase === 'blocked', '已有收尾批次');
    check(mode !== 'archive' || job.phase !== 'running', '仍有执行中任务');
    check(allowedPhases.includes(job.phase), '执行尚未就绪');
  }
}

export function buildLifecycleUpdates(input: {
  lifecycleId: string;
  acceptanceRevision?: number;
  archiveRequested?: boolean;
  mode: GoalLifecycleMode;
  goal: ReturnType<Goals['read']>;
  peers: Job[];
  sent: Job[];
  appendSources?: string[];
  coveredSources?: string[];
  userRequested?: boolean;
}): Job[] {
  const { lifecycleId, mode, goal, peers, sent, appendSources } = input;
  const sentById = new Map(sent.map((job) => [job.id, job]));
  const goalRevision = sent[0]?.goalRevision ?? goal.revision;
  return peers.map((j) => {
    const next = sentById.get(j.id);
    const lifecycle = {
      id: lifecycleId, mode,
      ...(input.acceptanceRevision !== undefined && { acceptanceRevision: input.acceptanceRevision }),
      ...(input.archiveRequested && { archiveRequested: true }),
      ...(input.coveredSources?.length && { coveredSources: input.coveredSources }),
      ...(input.userRequested ? { userRequested: true } : {}),
      request: next?.request,
      run: next ? undefined : j.run,
    };
    if (next) {
      return { ...next, lifecycle, changedFiles: j.changedFiles, lastReport: j.lastReport };
    }
    return {
      ...j,
      lifecycle,
      goalRevision,
      phase: 'checking',
      checkedRun: undefined,
      closeout: undefined,
      attempts: 0,
      sources: appendSources?.length ? [...new Set([...j.sources, ...appendSources])] : j.sources,
    };
  });
}

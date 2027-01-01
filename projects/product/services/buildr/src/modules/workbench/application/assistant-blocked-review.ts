import type { ReviewSignal } from './review-signals.ts';
import {
  boundCompletion,
  type ExecutionReceipt,
  type Job,
  type ReviewBlockedOutcome,
  type ReviewResumeCondition,
  type ReviewResumeWatch,
} from '../domain/assistant.ts';

const BLOCKED_KINDS = new Set<ReviewBlockedOutcome['kind']>(['verification', 'decision', 'external', 'blocked']);
const RESUME_KINDS = new Set<ReviewResumeCondition['kind']>([
  'new-evidence',
  'goal-change',
  'progression-change',
  'external-condition',
  'desktop-ready',
]);

export type BlockedWatchContext = {
  goal: { id: string; revision: number; formalTasks?: { workspaceId: string; taskId: string }[] };
  progression: { scope: string; revision: number }[];
  peers: Job[];
  self: Job;
  signals?: ReviewSignal[];
  desktop?: {generation:string; current:boolean};
  hasReceipt?: (peer:Job) => boolean;
  readVerificationDigest?: (workspaceId: string, taskId: string) => string | undefined;
};

export type ResumeEvidenceContext = {
  goal: { id: string; revision: number; status: string; attention?: unknown; delivery?: string };
  signals?: ReviewSignal[];
  desktopStatus?: () => {generation:string; current:boolean} | undefined;
  progressionRevision: (scope: string) => number;
  peers: Job[];
  getReceipt: (job: Job) => ExecutionReceipt | undefined;
  readVerificationDigest?: (workspaceId: string, taskId: string) => string | undefined;
};

function cleanStrings(value: unknown, maxItems = 20, maxLength = 300): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const items = value
    .filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
    .map((item) => item.trim().slice(0, maxLength))
    .slice(0, maxItems);
  return items.length ? items : undefined;
}

function cleanResumeCondition(value: unknown): Omit<ReviewResumeCondition, 'watches'> | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const record = value as Record<string, unknown>;
  const summary = typeof record.summary === 'string' ? record.summary.trim().slice(0, 600) : '';
  if (!summary) return undefined;
  const rawKind = typeof record.kind === 'string' ? record.kind : '';
  const kind: ReviewResumeCondition['kind'] = RESUME_KINDS.has(rawKind as ReviewResumeCondition['kind'])
    ? (rawKind as ReviewResumeCondition['kind'])
    : 'external-condition';
  return { kind, summary };
}

export function buildBlockedWatches(context: BlockedWatchContext): ReviewResumeWatch[] {
  const watches: ReviewResumeWatch[] = [
    { kind: 'goal-revision', goalId: context.goal.id, baselineRevision: context.goal.revision },
  ];
  const seenScopes = new Set<string>();
  for (const item of context.progression) {
    if (seenScopes.has(item.scope)) continue;
    seenScopes.add(item.scope);
    watches.push({ kind: 'progression-revision', scope: item.scope, baselineRevision: item.revision });
  }
  for (const peer of context.peers) {
    if (peer.id === context.self.id || peer.archived || peer.cancelled || peer.replacedBy) continue;
    watches.push({ kind: 'peer-receipt', taskId: peer.id, baselineRun: context.hasReceipt && !context.hasReceipt(peer) ? undefined : peer.run });
  }
  const seenTasks = new Set<string>();
  for (const task of context.goal.formalTasks ?? []) {
    const key = `${task.workspaceId}:${task.taskId}`;
    if (seenTasks.has(key)) continue;
    seenTasks.add(key);
    let baselineDigest: string | undefined;
    try {
      baselineDigest = context.readVerificationDigest?.(task.workspaceId, task.taskId);
    } catch {
      baselineDigest = undefined;
    }
    watches.push({
      kind: 'formal-task-verification',
      workspaceId: task.workspaceId,
      taskId: task.taskId,
      ...(baselineDigest ? { baselineDigest } : {}),
    });
  }
  return watches;
}

/**
 * Build a structured blocked review outcome from explicit decision output and
 * deterministic baseline watches. Never infers intent from free text.
 */
export function buildBlockedOutcome(input: {
  run: string;
  at?: number;
  summary: string;
  needsUser: boolean;
  blockedKind?: unknown;
  missingRequired?: unknown;
  resumeCondition?: unknown;
  watchContext: BlockedWatchContext;
}): ReviewBlockedOutcome {
  const missingRequired = cleanStrings(input.missingRequired);
  const rawKind = typeof input.blockedKind === 'string' ? input.blockedKind : '';
  const explicitKind = BLOCKED_KINDS.has(rawKind as ReviewBlockedOutcome['kind'])
    ? (rawKind as ReviewBlockedOutcome['kind'])
    : undefined;
  const parsedCondition = cleanResumeCondition(input.resumeCondition);
  const kind: ReviewBlockedOutcome['kind'] = input.needsUser
    ? 'decision'
    : explicitKind && explicitKind !== 'decision'
      ? explicitKind
      : missingRequired?.length
        ? 'verification'
        : parsedCondition
          ? 'external'
          : 'blocked';
  let condition = kind === 'decision' ? undefined : parsedCondition
    ?? (kind === 'verification'
      ? { kind: 'new-evidence' as const, summary: '补充所需验证或新证据后自动重新评估' }
      : kind === 'blocked'
        ? { kind: 'new-evidence' as const, summary: '目标、推进要求或关联验证证据变化后重新评估，也可在任务详情重新复核' }
      : kind === 'external'
        ? { kind: 'external-condition' as const, summary: '外部条件满足后从任务详情重新复核，关联证据变化时自动重评' }
        : undefined);
  const watches = kind === 'decision' ? undefined : buildBlockedWatches(input.watchContext);
  if (watches && condition?.kind === 'desktop-ready') {
    const desktop = input.watchContext.desktop;
    if (desktop && !desktop.current) watches.push({ kind:'desktop-ready', generation:desktop.generation });
    else condition = { kind:'external-condition', summary:'请在确认桌面环境就绪后从任务详情重新复核，或补充验证记录。' };
  }
  if (condition?.kind === 'external-condition' && watches) {
    const key = (input.resumeCondition as {signal?:unknown} | undefined)?.signal;
    const signal = input.watchContext.signals?.find(item => item.key === key && item.ready === false);
    if (signal) {
      watches.push({kind:'signal',key:signal.key,scope:input.watchContext.self.scope});
      condition = {kind:condition.kind,summary:`${signal.label}时自动重新核对，也可在目标详情补充验证结果。`};
    } else {
      condition = {kind:condition.kind,summary:'外部条件未接入自动监测。请在目标详情补充验证结果，或条件满足后在任务详情重新复核。'};
    }
  }
  return {
    kind,
    run: input.run,
    at: input.at ?? Date.now(),
    summary: input.summary.trim().slice(0, 1200),
    ...(missingRequired ? { missingRequired } : {}),
    ...(condition
      ? {
          resumeCondition: {
            ...condition,
            ...(watches?.length ? { watches } : {}),
          },
        }
      : {}),
  };
}

export function backfillGoalRevisionWatch(
  outcome: ReviewBlockedOutcome | undefined,
  goalId: string,
  revision: number,
): ReviewBlockedOutcome | undefined {
  const watches = outcome?.resumeCondition?.watches;
  if (!outcome || !outcome.resumeCondition || !watches?.length) return outcome;
  return {
    ...outcome,
    resumeCondition: {
      ...outcome.resumeCondition,
      watches: watches.map((watch) =>
        watch.kind === 'goal-revision' && watch.goalId === goalId
          ? { ...watch, baselineRevision: revision }
          : watch,
      ),
    },
  };
}

/**
 * Check whether any deterministically registered resume watch observed new
 * evidence since the blocked review completed. Returns a short description of
 * the first changed evidence source, or undefined when unchanged.
 */
export function detectResumeEvidence(job: Job, context: ResumeEvidenceContext): string | undefined {
  if (
    job.phase !== 'blocked' ||
    job.paused ||
    job.stopping ||
    job.cleanup ||
    job.archived ||
    job.cancelled ||
    job.replacedBy ||
    job.reviewInterrupted ||
    job.reviewIssue ||
    job.requests.length
  ) {
    return undefined;
  }
  const outcome = job.reviewBlocked;
  const watches = outcome?.resumeCondition?.watches;
  if (!outcome || outcome.run !== job.run || outcome.kind === 'decision' || !watches?.length) return undefined;
  if (context.goal.status !== 'active' || context.goal.attention || context.goal.delivery === 'keep') {
    return undefined;
  }
  for (const watch of watches) {
    switch (watch.kind) {
      case 'signal': {
        const signal = context.signals?.find(s => s.key === watch.key && s.ready);
        if (watch.scope === job.scope && signal) return `${signal.label}，需核对原验证缺口`;
        break;
      }
      case 'desktop-ready': {
        const desktop = context.desktopStatus?.();
        if (desktop?.current && desktop.generation !== watch.generation) return '新版开发桌面已就绪，需重新核对实际场景';
        break;
      }
      case 'goal-revision': {
        if (
          watch.goalId === context.goal.id &&
          context.goal.revision > watch.baselineRevision &&
          job.progressRevision !== context.goal.revision
        ) {
          return `目标修订已更新（${watch.baselineRevision} → ${context.goal.revision}）`;
        }
        break;
      }
      case 'progression-revision': {
        const current = context.progressionRevision(watch.scope);
        if (current > watch.baselineRevision) {
          return `工作空间推进要求已更新（${watch.baselineRevision} → ${current}）`;
        }
        break;
      }
      case 'peer-receipt': {
        const peer = context.peers.find(
          (item) =>
            item.id === watch.taskId &&
            !item.archived &&
            !item.cancelled &&
            !item.replacedBy &&
            !item.paused &&
            !item.stopping &&
            !item.cleanup,
        );
        if (peer?.run && peer.run !== watch.baselineRun && boundCompletion(peer, context.getReceipt(peer))) {
          return `关联任务「${peer.title}」产生了新完成回执`;
        }
        break;
      }
      case 'formal-task-verification': {
        if (!context.readVerificationDigest) break;
        let current: string | undefined;
        try {
          current = context.readVerificationDigest(watch.workspaceId, watch.taskId);
        } catch {
          current = undefined;
        }
        if (current && current !== watch.baselineDigest) {
          return `关联任务 ${watch.taskId} 的验证报告已更新`;
        }
        break;
      }
    }
  }
  // Whole-goal watches cover future assignments too. Older records only list
  // peers present at review time. Never widen an assignment-only dependency.
  if (!outcome.assignmentOnly && watches.some(w => w.kind === 'goal-revision' && w.goalId === job.goal)) {
    for (const peer of context.peers) {
      if (peer.goal !== job.goal || peer.id === job.id || peer.paused || peer.archived || peer.cancelled ||
          peer.replacedBy || peer.stopping || peer.cleanup || peer.phase !== 'delivered' ||
          watches.some(w => w.kind === 'peer-receipt' && w.taskId === peer.id)) continue;
      const receipt = context.getReceipt(peer);
      if (receipt?.receivedAt && Date.parse(receipt.receivedAt) > outcome.at && boundCompletion(peer,receipt))
        return `新增分工「${peer.title}」已交回结果`;
    }
  }
  return undefined;
}

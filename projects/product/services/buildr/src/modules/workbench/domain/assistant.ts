import type { ConversationView, PendingRequestView } from '@buildr-ai/buildr-harness';

export type Selection = { model: string; identity: string; serviceTier?: string; effort?: string; decisionEffort?: string; connection?: string };
export type ModelSelectionPreference = { selection: Selection; updatedAt: number; seq: number };
export function resolveTaskModelPreference(
  executor?: ModelSelectionPreference,
  manual?: ModelSelectionPreference,
): { source: 'config' | 'manual'; preference: ModelSelectionPreference } | undefined {
  if (!executor && !manual) return undefined;
  if (executor && !manual) return { source: 'config', preference: executor };
  if (manual && !executor) return { source: 'manual', preference: manual };
  if (manual!.seq !== executor!.seq) {
    return manual!.seq > executor!.seq
      ? { source: 'manual', preference: manual! }
      : { source: 'config', preference: executor! };
  }
  return manual!.updatedAt >= executor!.updatedAt
    ? { source: 'manual', preference: manual! }
    : { source: 'config', preference: executor! };
}
export function sameModelSelection(a?: Selection, b?: Selection): boolean {
  if (!a || !b) return false;
  return a.model === b.model &&
    a.identity === b.identity &&
    a.connection === b.connection &&
    a.serviceTier === b.serviceTier &&
    a.effort === b.effort;
}
export type ModelRequest = { name: string; source?: string };
export type ModelBinding = {
  requested: ModelRequest;
  selection: Selection;
  accountId: string;
  modelId: string;
  provider: string;
};
export type ModelEvidence = {
  run: string;
  requested?: ModelRequest;
  bound?: string;
  actual?: string;
  account?: string;
  connection?: string;
  matches?: boolean;
};
export type FileInput = { name: string; mimeType: string; data: string };
// Set only by the assistant after reading the exact conversation. Never trust a client transcript.
export type DiscussionEvidence = { task: string; version: number; revision: string; title: string; excerpt: string; truncated: boolean };
export type Input = {
  discussion?: DiscussionEvidence;
  replyTo?: string;
  id: string;
  text: string;
  mode: 'chat' | 'auto' | 'review';
  scopes: string[];
  routing?: 'task';
  // Server-only. Legacy scope lists remain explicit restrictions.
  catalog?: boolean;
  previousTasks?: string[];
  // Assigned only during local batch commit, never accepted from clients.
  instructionGoal?: string;
  goal?: string;
  goalRevision?: number;
  task?: string;
  assistant: Selection;
  executor?: Selection;
  file?: Omit<FileInput, 'data'>;
  attachmentIds?: string[];
  files?: (Omit<FileInput, 'data'> & { size: number })[];
  readInChat?: true;
  forwardFile?: true;
  material?: string;
};
// Only unpinned catalogue text can be routed independently of the UI context.
export function isGoalHint(input: Input) {
  return !input.discussion && !!input.goal && !!input.catalog && input.mode === 'auto' && !input.task && !input.material &&
    !input.file && !input.files?.length && !input.attachmentIds?.length && !input.previousTasks;
}
// Once the planner has claimed a cancellation, only those two goals depend on its receipt.
export function blocksGoal(events: Event[], goal: string) {
  return events.some(({control}) => !control || control.goal === goal || control.next?.goal === goal);
}
export type Reading = {title:string;path:string;after?:string;dense?:boolean} | {title:string;markdown:string};
export type WorkControl = {
  observe?: boolean;
  goal: string;
  revision: number;
  whole: boolean;
  tasks: Pick<Job, 'id' | 'conversation' | 'run'>[];
  next?: { id: string; goal: string; version: number; revision: number; brief: string; binding?: ModelBinding; verifier?: ModelBinding | null; resolved: boolean };
};
// Only recorded by the answer consumer. Not a client field or an operation permit.
export const workOperations = ['cancelTask', 'cancelGoal', 'cancelTaskAndContinue', 'cancelGoalAndContinue',
  'pauseTask', 'pauseGoal', 'resumeTask', 'resumeGoal', 'stopTask', 'assessDeliveryTask', 'reconcileReplyTask', 'retryReplyTask', 'recheckTask', 'closeDiscussion', 'restoreGoal', 'restoreTasks'] as const;
export type Event = {
  decision?: import('./task-question.ts').Decision;
  deliveryGoals?: string[];
  locatedGoals?: string[]; // host-resolved lookup candidates, never an operation permit
  planIds?: string[];
  planRequest?: boolean;
  operation?: typeof workOperations[number];
  visible?: boolean;
  userQuestion?: 'decision' | 'clarification';
  confirmation?: boolean;
  informational?: boolean;
  noticeSummary?: string;
  reviewRequest?: {task:string; goal:string; run:string};
  reviewRun?: string;
  control?: WorkControl;
  controlResult?: { operation: string; goal: string; tasks: string[]; status: 'confirmed' | 'unknown'; detail: string };
  readings?: Reading[];
  reference?: { id: string; role: 'assistant' | 'user'; text: string; files: string[] };
  executionQuote?: string;
  quote?: string;
  quoteId?: string;
  discussionHandoff?: {
    title: string; truncated: boolean; preview?: string;
    summary?: { background: string; plan: string };
  };
  seq?: number;
  id: string;
  at: number;
  text: string;
  role: 'user' | 'assistant' | 'notice';
  task?: string;
  goal?: string;
  input?: Input;
  scopes?: string[];
  failures?: number;
  lastError?: string;
  retryAt?: number;
  answered?: boolean;
  forwardedAt?: number;
  relay?: string;
  requestedModels?: string[];
  promisedWork?: boolean;
  // Internal narrowing signal from the answer lane, never a grant.
  reviewOnly?: true;
  temporary?: 'inspect' | 'closeout';
  steering?: string;
  inFlight?: string;
};
export type ExecutionReceipt = {
  modelEvidence?: ModelEvidence;
  // Observation time, not the time the model produced the answer. Absent on older receipts.
  receivedAt?: string;
  workspaceName?: string;
  task: string;
  goal: string;
  scope: string;
  conversation: string;
  run: string;
  requests: string[];
  sources: string[];
  assignment: string;
  status: string;
  final: string;
  steps: { name?: string; status?: string }[];
  files: string[];
};

// A completed run is admissible for reconsideration, not by itself proof
// that the goal is met. Never promote an earlier request or a prior run.
export function boundCompletion(job: Job, receipt: ExecutionReceipt | undefined): receipt is ExecutionReceipt {
  return !!receipt && (!job.binding || receipt.modelEvidence?.matches === true) && receipt.status === 'completed' && !!receipt.final.trim() &&
    receipt.task === job.id && receipt.goal === job.goal && receipt.scope === job.scope &&
    receipt.conversation === job.conversation && receipt.run === job.run &&
    !job.priorRequest && receipt.requests.includes(job.request);
}

export type ReviewResumeWatch =
  | { kind: 'signal'; key: string; scope: string }
  | { kind: 'desktop-ready'; generation: string }
  | { kind: 'goal-revision'; goalId: string; baselineRevision: number }
  | { kind: 'progression-revision'; scope: string; baselineRevision: number }
  | { kind: 'peer-receipt'; taskId: string; baselineRun?: string }
  | { kind: 'formal-task-verification'; workspaceId: string; taskId: string; baselineDigest?: string };

export type ReviewResumeCondition = {
  kind: 'new-evidence' | 'goal-change' | 'progression-change' | 'external-condition' | 'desktop-ready';
  summary: string;
  watches?: ReviewResumeWatch[];
};

export type ReviewBlockedOutcome = {
  assignmentOnly?: boolean;
  kind: 'verification' | 'decision' | 'external' | 'blocked';
  run: string;
  at: number;
  summary: string;
  missingRequired?: string[];
  resumeCondition?: ReviewResumeCondition;
};

export type Job = {
  openQuestions?: import('./task-question.ts').Decision[];
  binding?: ModelBinding;
  verifier?: ModelBinding;
  verifies?: { task: string; run: string };
  modelEvidence?: ModelEvidence;
  handoffRun?: string;
  proposedTurn?: { binding: ModelBinding; textDigest: string; run?: string; after: number };
  discussion?: { attachments?: string[]; source?: string; createdGoal?: boolean; handedOff?: string };
  cleanup?: { original?: string; message?: string; request: string; run?: string; result?: string; links: Job['links']; observedTool?: boolean };
  assignedRevision?: number;
  replacedBy?: string;
  goalSummary?: string;
  reviewInterrupted?: boolean;
  reviewFailure?: 'timeout' | 'cancelled' | 'connection' | 'unconfirmed' | 'incomplete';
  reviewAlert?: string;
  replyRecovery?: {mode:'match'|'write'|'delivery';model?:string;revision:number;run:string;roster:string};
  pendingReply?: { digest:string; reason:string; requested?:boolean; decision:string };
  reviewRetryRun?: string;
  rejectedReview?: string;
  rejectedCount?: number;
  reviewCheckpoint?: {
    run:string; revision:number; sources:string[]; verdict:string; summary:string;
    coverage:{key:string;status:string;basis:string}[];
    evidence?:{messages:string[];instructions:string[];tasks:string[][];progression:(string|number)[][]};
  };
  // This is a review outcome, not a change to the bound execution receipt.
  reviewBlockedRun?: string;
  reviewBlocked?: ReviewBlockedOutcome;
  reviewIssue?: { message?: string; reason: string };
  // Private, bounded trace of one automatic work chain. Legacy jobs start empty.
  actions?: {
    key: string; basis: string; task: string; run?: string; scope: string;
    action: string; brief: string; reason: string;
  }[];
  // Only valid for the queued action or the unrecorded delivery it accompanies.
  reviewBasis?: {
    publication?:string;
    source?:string;
    resource?: {kind:'desktop';generation:string} | {kind:'signal';key:string};
    priorActions?: Job['actions'];
    covered: string[];
    // One pending follow only. Never used by delivery, archive or another task.
    repair?: { message: string; owner: string; task: string; request: string };
    progression: {scope: string; revision: number}[];
    peers: Pick<Job, 'id' | 'run' | 'revision' | 'request'>[];
    attempts: number;
  };
  reviewError?: string;
  archivePlan?: {
    safetyReviewed?: true;
    message: string; revision: number; stamp: number; covered: string[]; resolved: boolean;
    members: {id:string; version:number; run?:string; conversation?:string; operation:string}[];
  };
  summaryMessage?: string;
  // A result message can cover several tasks. A later run keeps the link as context only.
  lastReport?: { run: string; messageId: string };
  // Task-only delivery is not a goal verdict. Older records stored the reply inline.
  taskDelivery?: { run: string; feedback?: string };
  management?: {count:number;source:string; request:string; rows:{id:string;title:string;revision:number;tasks:{id:string;version:number;run?:string}[]}[]; submitted?:boolean};
  waitingFor?: string;
  runRequests?: string[];
  priorRequest?: string;
  priorAssignment?: string;
  priorSources?: string[];
  missingSince?: number;

  id: string;
  version: number;
  title: string;
  assignment?: string;
  workspaceName?: string;
  goal: string;
  scope: string;
  sources: string[];
  selection: Selection;
  assistant: Selection;
  review: boolean;
  request: string;
  prompt: string;
  promptGoalDigest?: string;
  phase: 'restored' | 'queued' | 'sending' | 'running' | 'waiting' | 'checking' | 'delivered' | 'blocked' | 'unknown' | 'cancelled';
  conversation?: string;
  run?: string;
  revision?: string;
  releaseEvidence?: string;
  goalRevision: number;
  detail?: string;
  requests: (PendingRequestView & { progress?: string })[];
  links: NonNullable<ConversationView['taskLinks']>;
  attempts: number;
  closings: number;
  failures: number;
  updated: number;
  lastSequence: number;
  closeout?: 'recorded' | 'manual';
  closedRevision?: number;
  progressRevision?: number;
  changedFiles?: boolean;
  stopping?: string;
  stoppedFor?: string;
  stopNoticeRun?: string;
  stoppedRun?: string;
  resumeStopped?: {run: string; request: string};
  stopContext?: { message?: string; run?: string; revision: number };
  paused?: boolean;
  archived?: boolean;
  sealed?: boolean;
  cancelled?: boolean;
  lifecycle?: {
    id: string;
    mode: 'finish' | 'archive' | 'idle';
    archiveRequested?: boolean;
    userRequested?: boolean;
    acceptanceRevision?: number;
    coveredSources?: string[];
    reconciled?: boolean;
    evidenceGap?: string;
    internalReview?: number;
    request?: string;
    run?: string;
  };
  readOnlyRun?: string;
  delivery?: 'ready' | 'idle' | 'keep';
  deliveryCheck?: { source: string; revision: number; request: string; scopes: string[] };
  archiveAfterDelivery?: boolean;
  archiveIssue?: string;
  idleReview?: boolean;
  fileSource?: string;
  fileIndexes?: number[];
  result?: string;
  checkedRun?: string;
  direct?: string;
  interventions?: { sequence: number; run?: string; recordedAt?: string; text: string }[];
  recheckRun?: string;
  signalWake?: {run:string; key:string};
  desktopWake?: {run:string; generation:string};
  acceptedAction?: { kind: string; run?: string };
  appendRun?: string;
  supplement?: boolean;
};
// A queued continuation has not crossed the send boundary. Restore the
// original assignment; never do this for sending or unknown operations.
export function reconsider(job: Job, issue: NonNullable<Job['reviewIssue']>) {
  if (!job.reviewBasis || !job.priorRequest || !job.run || job.phase !== 'queued') return false;
  job.request = job.priorRequest;
  job.assignment = job.priorAssignment;
  job.sources = job.priorSources ?? job.sources;
  job.attempts = job.reviewBasis.attempts;
  job.actions = job.reviewBasis.priorActions;
  // A rejected send cannot turn an event-bound check into an unrestricted retry.
  const resource = job.reviewBasis.resource;
  if (resource?.kind === 'signal') job.signalWake = { run: job.run, key: resource.key };
  if (resource?.kind === 'desktop') job.desktopWake = { run: job.run, generation: resource.generation };
  job.priorRequest = job.priorAssignment = job.priorSources = undefined;
  job.lifecycle = job.reviewBasis = undefined;
  job.phase = 'checking';
  job.checkedRun = undefined;
  job.reviewBlocked = undefined;
  job.reviewIssue = issue;
  job.detail = `原执行已完成，旧决定未发送，重新核对：${issue.reason}`;
  return true;
}
export function requireCurrentReview(check?: () => boolean) {
  if (check && !check()) throw Object.assign(new Error('待复核工作已变化。'),
    { code:'development_workbench_assistant_invalid', status:409, staleReview:true });
}

export function requireThat(condition: unknown, reason: string, status = 400): asserts condition {
  if (!condition) throw Object.assign(new Error(reason), { code: 'development_workbench_assistant_invalid', status });
}

export const retention = 7 * 86400000;
export type Role = 'answer' | 'decision' | 'check';
export type Usage = {
  attempt?:'initial'|'lookup'|'correction'|'retry'|'receipt'|'observation';
  evidenceKey?:string;
  priorUsed?:number;
  priorAt?:number;
  recordedAt?:number;
  model?: string;
  tier?: string;
  mode?: 'resident' | 'isolated' | 'direct';
  opening?: 'first' | 'directory' | 'account' | 'selection' | 'reopened';
  goal?: string; task?: string; run?: string;
  uncachedInput?:number; historyInput?:number; newInput?:number; previousInput?:number; prefixReuse?:number;
  native?: { opened:boolean; compacted:boolean; afterCompaction:boolean; thread?:string; owner?:string; previousThread?:string; previousOwner?:string; priorWindow?:number; sentBytes?:number;
    reason?:string; recovered?:boolean; evidenceSaved?:number; sections?:Record<string,number>; sectionTokenEstimates?:Record<string,number> };
  lookup?: boolean;
  image?: boolean;
  failure?: 'limited' | 'timeout' | 'cancelled' | 'other' | 'staleReview' | 'handoff' | 'unconfirmed' | 'busy' | 'conflict' | 'invalid';
  sessionWindow?: { usedTokens:number; windowTokens:number }; sessionCache?: { input:number; cached:number } | null; nativeReusedBytes?: number; timings?:import('@buildr-ai/buildr-harness').TurnTimings & { generationMs?:number; sessionWaitMs?:number; capacityMs?:number }; input?: number; output?: number; cached?: number; reusedBytes?: number; reset?: boolean };
export const cacheCounters = () => ({ calls: 0, reportedInput: 0, cached: 0, cacheMissing: 0 });

export function prefixStats({ prefixSamples, previousInput, reusedPrefix }: {
  prefixSamples: number; previousInput: number; reusedPrefix: number;
}) {
  const unreusedPrefix = prefixSamples ? previousInput - reusedPrefix : null;
  return {
    prefixReuse: previousInput ? reusedPrefix / previousInput : null,
    unreusedPrefix,
    meanUnreusedPrefix: unreusedPrefix === null ? null : unreusedPrefix / prefixSamples,
  };
}

// Only paired counters contribute to a rate. Diagnostics can still report
// the full input count when the provider omitted the cache breakdown.
export function countCacheUsage(stats: ReturnType<typeof cacheCounters>, { input, cached }: Usage) {
  stats.calls++;
  if (input === undefined || !Number.isSafeInteger(input) || input <= 0) {
    stats.cacheMissing++;
    return;
  }
  if (cached === undefined || !Number.isSafeInteger(cached) || cached < 0 || cached > input) {
    stats.cacheMissing++;
  } else {
    stats.reportedInput += input;
    stats.cached += cached;
  }
  return input;
}

export type Metric = { role: Role } & (
  | { kind: 'call'; usage: Usage }
  | { kind: 'window'; reason: 'initial' | 'identityChanged' | 'rewind' | 'budget' | 'refill' | 'delta'; compact: boolean }
  | { kind:'duration'; readyMs?:number; preparedMs?:number; queued:number; elapsed:number; failed:boolean }
  | { kind: 'clear' }
);

// The assignment stays in the dispatch prompt; only the display fallback has a short budget.
export function executionTitle(taskTitle: unknown, brief: string, goal: string) {
  const supplied = typeof taskTitle === 'string' ? taskTitle.trim() : '';
  if (supplied && supplied !== brief.trim() && !/[\r\n]/u.test(supplied)) return Array.from(supplied).slice(0, 120).join('');
  const name = Array.from(brief.trim().split(/[\r\n]/u, 1)[0] || goal.trim().replace(/\s+/gu, ' ') || '执行任务');
  return name.length > 32 ? name.slice(0, 31).join('') + '…' : name.join('');
}

import type { ConversationView, PendingRequestView } from '@buildr-ai/buildr-harness';

export type Selection = { model: string; identity: string; serviceTier?: string; effort?: string; decisionEffort?: string; connection?: string };
export type FileInput = { name: string; mimeType: string; data: string };
export type Input = {
  recentReading?: { message: string; index: number };
  readingIndex?: number;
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
  return !!input.goal && !!input.catalog && input.mode === 'auto' && !input.task && !input.material &&
    !input.file && !input.files?.length && !input.attachmentIds?.length && !input.previousTasks;
}
// Once the planner has claimed a cancellation, only those two goals depend on its receipt.
export function blocksGoal(events: Event[], goal: string) {
  return events.some(({control}) => !control || control.goal === goal || control.next?.goal === goal);
}
export type Reading = {title:string;path:string;after?:string;dense?:boolean} | {title:string;markdown:string};
export type WorkControl = {
  goal: string;
  revision: number;
  whole: boolean;
  tasks: Pick<Job, 'id' | 'conversation' | 'run'>[];
  next?: { id: string; goal: string; version: number; revision: number; brief: string; resolved: boolean };
};
export type Event = {
  visible?: boolean;
  confirmation?: boolean;
  noticeSummary?: string;
  control?: WorkControl;
  readings?: Reading[];
  reference?: { id: string; role: 'assistant' | 'user'; text: string; files: string[] };
  quote?: string;
  quoteId?: string;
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
  steering?: string;
  inFlight?: string;
};
export type ExecutionReceipt = {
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
export type Job = {
  cleanup?: { original?: string; message?: string; request: string; run?: string; result?: string; links: Job['links']; observedTool?: boolean };
  assignedRevision?: number;
  replacedBy?: string;
  goalSummary?: string;
  reviewError?: string;
  archivePlan?: {
    message: string; revision: number; stamp: number; covered: string[]; resolved: boolean;
    members: {id:string; version:number; run?:string; conversation?:string; operation:string}[];
  };
  summaryMessage?: string;
  // A result message can cover several tasks. A later run keeps the link as context only.
  lastReport?: { run: string; messageId: string };
  // Task-only delivery is not a goal verdict. Older records stored the reply inline.
  taskDelivery?: { run: string; feedback?: string };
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
  stopContext?: { message?: string; run?: string; revision: number };
  paused?: boolean;
  archived?: boolean;
  sealed?: boolean;
  cancelled?: boolean;
  lifecycle?: {
    id: string;
    mode: 'finish' | 'archive' | 'idle';
    userRequested?: boolean;
    coveredSources?: string[];
    reconciled?: boolean;
    request?: string;
    run?: string;
  };
  readOnlyRun?: string;
  delivery?: 'idle' | 'keep';
  idleReview?: boolean;
  fileSource?: string;
  fileIndexes?: number[];
  result?: string;
  checkedRun?: string;
  direct?: string;
  interventions?: { sequence: number; run?: string; recordedAt?: string; text: string }[];
  recheckRun?: string;
  acceptedAction?: { kind: string; run?: string };
  supplement?: boolean;
};
export function requireThat(condition: unknown, reason: string, status = 400): asserts condition {
  if (!condition) throw Object.assign(new Error(reason), { code: 'development_workbench_assistant_invalid', status });
}

// A correction must name the complete earlier requirement. Keep source rows
// intact for audit. Never let a model-supplied id erase an earlier restriction.
export function revisionOf(text: string) {
  return /^(?:请)?(?:撤回|取消|撤销)(?:之前的|原)?(?:要求|指令)?[：:]?[「“]([^」”]+)[」”](?:[，,；;。]?(?:改为|替换为)[：:]?(.+?))?[。！!]?$/u.exec(
    text.trim(),
  );
}
export function applyInstruction(active: string[], event: Event) {
  const edit = revisionOf(event.text);
  if (edit) {
    const index = active.indexOf(edit[1]!);
    if (index >= 0 && active.lastIndexOf(edit[1]!) === index) {
      active.splice(index, 1);
      if (edit[2]) active.push(edit[2]);
      return active;
    }
  }
  active.push(event.text);
  return active;
}

export const retention = 7 * 86400000;
export type Role = 'answer' | 'decision' | 'check';
export type Usage = { nativeReusedBytes?: number; timings?:import('@buildr-ai/buildr-harness').TurnTimings & { generationMs?:number; capacityMs?:number }; input?: number; output?: number; cached?: number; reusedBytes?: number; reset?: boolean };
export type Metric = { role: Role } & (
  | { kind: 'call'; usage: Usage }
  | { kind: 'window'; reason: 'initial' | 'identityChanged' | 'rewind' | 'budget' | 'refill' | 'delta'; compact: boolean }
  | { kind:'duration'; readyMs?:number; preparedMs?:number; queued:number; elapsed:number; failed:boolean }
  | { kind: 'clear' }
);

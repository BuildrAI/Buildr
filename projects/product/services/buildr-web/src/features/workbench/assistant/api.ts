import { operationLedger, type Receipt } from './operations';
import { snapshotFile } from './draft';
import { interrupted, trace } from './recovery';
import { api } from '../../../api';
import type { HarnessRequest } from '../../../../../buildr-harness-web/src/conversation';
import type { WorkTask } from '../pages/DevelopmentWorkbenchPage';

export type Reading = {title:string;path?:string;after?:string;dense?:boolean;markdown?:string};
export type Decision = {id:string; title:string; request:Job['requests'][number];
  status:'pending'|'unknown'|'expired'|'answered'; answer?:unknown; answeredAt?:string};
export type Message = {
  decision?: Decision;
  planIds?: string[];
  visible?: boolean;
  userQuestion?: 'decision' | 'clarification';
  confirmation?: boolean;
  informational?: boolean;
  noticeSummary?: string;
  reviewRun?: string;
  readings?: Reading[];
  goalTitle?: string;
  goalReference?: { id: string; revision?: number; title?: string };
  reference?: { id: string; role: 'assistant' | 'user'; text: string; files: string[] };
  attachments?: { name: string; mimeType: string; size?: number }[];
  executionQuote?: string;
  processing?: boolean;
  answered?: boolean;
  quote?: string;
  quoteId?: string;
  discussionHandoff?: {
    title: string; truncated: boolean; hasPreview?: boolean;
    summary?: { background: string; plan: string };
  };
  seq: number;
  id: string;
  text: string;
  at: number;
  task?: string;
  goal?: string;
  role: 'assistant' | 'notice' | 'user';
  fileName?: string;
};
export type Binding = { scope: string; conversation: string; waiting: boolean };
export type ReviewResumeWatch =
  | { kind: 'signal'; scope: string; key: string }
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
  assignmentSettled?: boolean;
  openQuestions?: Decision[];
  requestedModel?: {name:string; source?:string};
  verificationModel?: string;
  modelEvidence?: {run:string; actual?:string; account?:string; connection?:string; matches?:boolean};
  sources?: string[];
  revision?: string;
  discussion?: { source?: string; handedOff?: string };
  id: string;
  title: string;
  goal: string;
  goalTitle?: string;
  goalRevision: number;
  closedRevision?: number;
  scope: string;
  conversation?: string;
  version: number;
  phase: string;
  detail?: string;
  questionTask?: string;
  requests: (HarnessRequest & { progress?: string })[];
  links: { workspaceId: string; taskId: string }[];
  paused?: boolean;
  reviewInterrupted?: boolean;
  reviewAlert?: string;
  reviewFailure?: 'timeout' | 'cancelled' | 'connection' | 'unconfirmed' | 'incomplete';
  canRecheck?: boolean;
  deliveryReviewRevision?: number;
  replyRecovery?: 'match' | 'write';
  replyIssue?: string;
  recheckRevision?: number;
  reviewBlockedRun?: string;
  reviewBlocked?: ReviewBlockedOutcome;
  run?: string;
  reviewIssue?: {message?: string; reason: string};
  executionCompleted?: boolean;
  summaryMessage?: string;
  cancelled?: boolean;
  archived?: boolean;
  replacedBy?: string;
  updated: number;
  review: boolean;
  model: string;
  connection: string;
  serviceTier?: string;
  manualModelPreference?: ModelSelectionPreference;
  stopping?: string;
  result?: string;
  idleReview?: boolean;
  delivery?: 'ready' | 'idle' | 'keep';
};
export type ModelSelectionPreference = {
  selection: Combo;
  updatedAt: number;
  seq: number;
};
export type State = {
  activityRevision?: string;
  activity?: 'waiting' | 'thinking' | 'answer' | 'decision' | 'report' | 'check';
  jobs: Job[];
  messages: Message[];
  earlier: boolean;
  pending: number;
  issue?: string;
  executorPreference?: ModelSelectionPreference;
};
type DeliveryFact = { at: string; version: string; method: string; keep?: boolean };
export type Goal = WorkTask & {
  deliveryFact?: DeliveryFact;
  deliveryPlan?: { gap?: string; spaces: {scope: string; platforms: string[]; remaining: string[]}[];
    tasks: {workspaceId: string; taskId: string; commits: {hash: string}[]}[] };
  goalChanges?: Array<{ revision: number; at: string; description?: {before: string; after: string};
    deliveryFact?: DeliveryFact; delivery?: 'ready' | 'idle' | 'keep'; stage?: WorkTask['status']; outcome?: string; attention?: WorkTask['attention']; response?: string }>;
};
export type Workspace = { id: string; name: string };
export type Combo = { model: string; identity: string; serviceTier?: string; connection?: string; effort?: string; decisionEffort?: string };
type Option = { id: string; label: string };
export type Model = Option & {
  modelId: string;
  identity: string;
  chat: boolean;
  requiresConnection?: boolean;
  routeIssue?: string;
  accountId: string;
  account: string;
  provider: string;
  presentation?: { vendorLabel: string; sourceLabel?: string; quotaLabel?: string };
  name: string;
  window?: number;
  inputBudget: number;
  issue?: string;
  images: boolean;
  defaultServiceTier?: string;
  serviceTiers?: (Option & { reasoningEfforts?: Option[]; defaultReasoningEffort?: string })[];
  defaultEffort?: string;
  executors: Option[];
  efforts: Option[];
};
export class PendingOperation extends Error {}
export function assistantClient(scope: ReturnType<typeof import('./instance').assistantScope>) {
  function instanceRoute(route: string) {
    if (!scope.endpoint) throw Error('请先选择助手。');
    return scope.endpoint + route;
  }
  const get = <T>(route: string, signal?: AbortSignal) =>
    api(instanceRoute(route), { signal, headers: { 'x-buildr-session': '' } }) as Promise<T>;
  const operations = operationLedger(scope.suffix);
  async function post(route: 'control' | 'discard' | 'restore' | 'discussion', body: unknown, target?: string) {
    const id = crypto.randomUUID();
    const url = instanceRoute('assistant/' + route);
    const payload = JSON.stringify(body);
    if (!operations.begin(id, target, route)) throw new PendingOperation();
    try {
      const result = await api(url, {
        method: 'POST', headers: { 'x-buildr-operation': id }, body: payload, signal: AbortSignal.timeout(30000),
      });
      operations.settle(id, true);
      return result;
    } catch (error) {
      const status = Number((error as {status?:number})?.status);
      // The session adapter has already refreshed once. A final 403 rejects
      // the write before the server records an operation, unlike a lost response.
      const rejected = status >= 400 && status < 500 && status !== 408;
      operations.settle(id, rejected);
      if (!rejected) throw new PendingOperation();
      throw error;
    }
  }
  const reconcileOperations = (signal: AbortSignal) => operations.reconcile(signal, (id, bounded, handoff) =>
    handoff ? api(instanceRoute('assistant/reconcile-handoff'), {
      method: 'POST', body: JSON.stringify({id}), signal: bounded,
    }) as Promise<Receipt> : get<Receipt>('assistant/operation-receipt?id=' + id, bounded));
  async function received(id: string) {
    const result = await get<{ id: string; accepted: boolean }>(
      'assistant/receipt?id=' + encodeURIComponent(id),
      AbortSignal.timeout(8000),
    ).catch((error) => {
      trace('receipt', error);
      if (interrupted(error)) throw error;
      throw Error('无法核对消息回执。', { cause: error });
    });
    if (result?.id !== id || typeof result.accepted !== 'boolean') throw Error('无法核对消息回执。');
    return result.accepted;
  }
  async function sendMessage(id: string, body: object) {
    const payload = JSON.stringify({ ...body, id });
    const result = (await api(instanceRoute('assistant/messages'), {
      method: 'POST',
      body: payload,
      signal: AbortSignal.timeout(20000),
    })) as { id: string };
    if (result.id !== id) throw Error('消息回执不匹配，请核对后再发送。');
  }
  async function uploadAttachment({ file, id, mimeType }: { file: File; id: string; mimeType: string }) {
    // Validate legacy drafts and queued files before making any network request.
    file = await snapshotFile(file);
    const preview = mimeType.startsWith('image/') ? await modelImage(file).catch(() => undefined) : undefined;
    const result = (await api(instanceRoute('assistant/attachments'), {
      signal: AbortSignal.timeout(120000),
      method: 'POST',
      headers: {
        'content-type': 'application/octet-stream',
        'x-attachment-name': encodeURIComponent(file.name),
        'x-attachment-size': String(file.size),
        'x-attachment-id': id,
        'x-attachment-type': mimeType,
      },
      body: preview ? new Blob([file, preview]) : file,
    })) as { id: string };
    if (result?.id !== id) throw Error('附件回执不匹配，请核对后再发送。');
  }

  async function turnModel(body: unknown) {
    const result = await api(instanceRoute('assistant/turn-model'), { method: 'POST', body:JSON.stringify(body) }) as {
      model?:string; modelAccountId:string; modelAccountIdentity:string; connectionId:string; serviceTier?:string; reasoningEffort?:string;
    };
    return result.model ? {...result, model:result.model} : undefined;
  }
  async function selectModel(selection: unknown) {
    return api(instanceRoute('assistant/assistant-model'), {method:'POST',body:JSON.stringify(selection)});
  }
  async function selectExecutorModel(selection: Combo) {
    return api(instanceRoute('assistant/executor-model'), {method:'POST',body:JSON.stringify(selection)}) as Promise<{
      preference: ModelSelectionPreference;
    }>;
  }
  async function selectTaskModel(body: { task: string; scope: string; conversation: string; selection: Combo }) {
    return api(instanceRoute('assistant/task-model'), {method:'POST',body:JSON.stringify(body)}) as Promise<{
      task: string;
      preference: ModelSelectionPreference;
    }>;
  }
  return { ...scope, get, post, turnModel, selectModel, selectExecutorModel, selectTaskModel, reconcileOperations, operations, received, sendMessage, uploadAttachment };
}
export const problem = (e: unknown) => (e instanceof Error ? e.message : '请求未成功，请刷新后核对。');
export function blockedReviewLabel(job: Pick<Job, 'executionCompleted' | 'run' | 'reviewBlockedRun' | 'reviewBlocked' | 'reviewInterrupted' | 'reviewFailure' | 'reviewIssue' | 'replyIssue'>) {
  if (job.reviewInterrupted) {
    switch (job.reviewFailure) {
      case 'timeout': return '核对超时';
      case 'cancelled': return '核对已中止';
      case 'unconfirmed': return '核对结果未确认';
      case 'incomplete': return '核对未完成';
      default: return '核对中断';
    }
  }
  if (job.reviewIssue) return '等待核对';
  if (job.replyIssue && !job.reviewBlocked) return '答复待整理';
  const reviewed = job.reviewBlocked ?? (job.executionCompleted && job.run && job.reviewBlockedRun === job.run ? { kind: 'blocked' as const } : undefined);
  if (job.reviewBlocked?.resumeCondition?.kind === 'desktop-ready') return '等待新版桌面端';
  if (reviewed) {
    switch (reviewed.kind) {
      case 'decision': return '已核对 · 待决定';
      case 'verification': return '已核对 · 待补充验证';
      case 'external': return '已核对 · 待外部条件';
      default: return '已核对受阻';
    }
  }
  return job.executionCompleted ? '原执行已完成 · 等待核对' : '需核对';
}
export const phase = (job: Job) =>
  job.archived
    ? '已归档'
    : job.discussion?.handedOff ? '已交办'
    : job.stopping
      ? '停止待确认'
      : job.paused
        ? '已暂停跟进'
        : job.discussion && (job.phase === 'restored' || job.phase === 'running')
          ? job.phase === 'running' ? '讨论中' : '可继续讨论'
          : (
            {
              restored: '等待新要求',
              queued: job.discussion ? '准备讨论' : '待派发',
              sending: '提交中',
              running: '执行中',
              waiting: '等待处理',
              checking: '核对中',
              blocked: blockedReviewLabel(job),
              unknown: '送达待核对',
              delivered: job.assignmentSettled ? '本项已核对' : job.delivery === 'ready' ? '待交付' : '已交付',
              cancelled: '已取消',
            } as Record<string, string>
          )[job.phase];

// Upload the original once. A bounded JPEG is only a model input, never the execution original.
async function modelImage(file: File) {
  if (file.size <= 1024 * 1024 && file.type !== 'image/gif') return;
  const bitmap = await createImageBitmap(file);
  try {
    const canvas = document.createElement('canvas');
    for (const edge of [2048, 1440, 960]) {
      const scale = Math.min(1, edge / Math.max(bitmap.width, bitmap.height));
      canvas.width = Math.max(1, Math.round(bitmap.width * scale));
      canvas.height = Math.max(1, Math.round(bitmap.height * scale));
      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      ctx.fillStyle = 'white';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      const jpeg = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.87));
      if (jpeg && jpeg.size <= 1024 * 1024) return jpeg;
    }
  } finally {
    bitmap.close();
  }
}
export async function readyGeneration(signal: AbortSignal) {
  const status = await api('/api/v1/development/status', {
    headers: { 'x-buildr-session': '' }, signal: AbortSignal.any([signal, AbortSignal.timeout(5000)]),
  }) as { hostSnapshot: string; update?: { phase: string; current: string; target: string } };
  const state = status.update;
  if (state?.phase === 'ready' && state.current === state.target && state.current === status.hostSnapshot)
    return status.hostSnapshot;
}

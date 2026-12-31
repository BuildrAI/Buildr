import { snapshotFile } from './draft';
import { interrupted, trace } from './recovery';
import { api } from '../../../api';
import type { HarnessRequest } from '../../../../../buildr-harness-web/src/conversation';
import type { WorkTask } from '../pages/DevelopmentWorkbenchPage';

export type Reading = {title:string;path?:string;after?:string;dense?:boolean;markdown?:string};
export type Message = {
  visible?: boolean;
  confirmation?: boolean;
  noticeSummary?: string;
  readings?: Reading[];
  goalTitle?: string;
  goalReference?: { id: string; revision?: number; title?: string };
  reference?: { id: string; role: 'assistant' | 'user'; text: string; files: string[] };
  attachments?: { name: string; mimeType: string; size?: number }[];
  executionQuote?: string;
  processing?: boolean;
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
export type Job = {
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
  canRecheck?: boolean;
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
  stopping?: string;
  result?: string;
  idleReview?: boolean;
  delivery?: 'idle' | 'keep';
  idleSince?: number;
};
export type State = {
  activityRevision?: string;
  activity?: 'waiting' | 'thinking' | 'answer' | 'decision' | 'report' | 'check';
  jobs: Job[];
  messages: Message[];
  earlier: boolean;
  pending: number;
  issue?: string;
};
export type Goal = WorkTask & {
  goalChanges?: Array<{ revision: number; at: string; description?: {before: string; after: string};
    delivery?: 'idle' | 'keep'; stage?: WorkTask['status']; outcome?: string; attention?: WorkTask['attention']; response?: string }>;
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
  // Keep identities only. A missing receipt never authorizes a second POST.
  const receiptKey = 'buildr.assistant.operations.v1' + scope.suffix;
  const pending = new Set<string>();
  try {
    for (const id of JSON.parse(sessionStorage.getItem(receiptKey) ?? '[]'))
      if (typeof id === 'string' && /^[a-f0-9-]{36}$/.test(id)) pending.add(id);
  } catch { /* Memory-only when storage is unavailable. */ }
  function persist() {
    try { sessionStorage.setItem(receiptKey, JSON.stringify([...pending])); } catch { /* memory only */ }
  }
  async function post(route: 'control' | 'discard' | 'restore' | 'discussion', body: unknown) {
    const id = crypto.randomUUID();
    pending.add(id);
    persist();
    try {
      const result = await api(instanceRoute('assistant/' + route), {
        method: 'POST', headers: { 'x-buildr-operation': id }, body: JSON.stringify(body), signal: AbortSignal.timeout(30000),
      });
      pending.delete(id);
      return result;
    } catch (error) {
      if (!interrupted(error) && Number((error as {status?:number}).status) < 500) pending.delete(id);
      if (pending.has(id)) throw new PendingOperation();
      throw error;
    } finally { persist(); }
  }
  async function reconcileOperations(signal: AbortSignal) {
    for (const id of [...pending]) {
      const receipt = await get<{id:string; confirmed:boolean}>('assistant/operation-receipt?id=' + id, signal).catch(() => undefined);
      if (receipt?.id === id && receipt.confirmed === true) pending.delete(id);
    }
    persist();
    return pending.size;
  }
  const pendingOperations = () => pending.size;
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

  return { ...scope, get, post, reconcileOperations, pendingOperations, received, sendMessage, uploadAttachment };
}
export const problem = (e: unknown) => (e instanceof Error ? e.message : '请求未成功，请刷新后核对。');
export const phase = (job: Job) =>
  job.archived
    ? '已归档'
    : job.stopping
      ? '停止待确认'
      : job.paused
        ? '已暂停跟进'
        : job.discussion && (job.phase === 'restored' || job.phase === 'running')
          ? job.discussion.handedOff ? '已交办' : job.phase === 'running' ? '讨论中' : '可继续讨论'
          : (
            {
              restored: '等待新要求',
              queued: job.discussion ? '准备讨论' : '待派发',
              sending: '提交中',
              running: '执行中',
              waiting: '等待处理',
              checking: '核对中',
              blocked: job.reviewInterrupted ? '待重新复核' : job.executionCompleted ? '原执行已完成 · 后续需核对' : '需核对',
              unknown: '送达待核对',
              delivered: '已交付',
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

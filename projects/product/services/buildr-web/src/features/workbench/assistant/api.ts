import { recover, interrupted, trace } from './recovery';
import { api } from '../../../api';
import type { HarnessRequest } from '../../../../../buildr-harness-web/src/conversation';
import type { WorkTask } from '../pages/DevelopmentWorkbenchPage';

export type Message = {
  goalTitle?: string;
  reference?: { id: string; role: 'assistant' | 'user'; text: string; files: string[] };
  attachments?: { name: string; mimeType: string; size?: number }[];
  quote?: string;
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
  id: string;
  title: string;
  goal: string;
  goalRevision: number;
  closedRevision?: number;
  scope: string;
  conversation?: string;
  version: number;
  phase: string;
  detail?: string;
  requests: HarnessRequest[];
  links: { workspaceId: string; taskId: string }[];
  paused?: boolean;
  canRecheck?: boolean;
  cancelled?: boolean;
  archived?: boolean;
  replacedBy?: string;
  updated: number;
  review: boolean;
  model: string;
  connection: string;
  stopping?: string;
  result?: string;
  idleReview?: boolean;
};
export type State = {
  activity?: 'thinking' | 'answer' | 'report';
  jobs: Job[];
  messages: Message[];
  earlier: boolean;
  pending: number;
  issue?: string;
};
export type Goal = WorkTask;
export type Workspace = { id: string; name: string };
export type Combo = { model: string; identity: string; serviceTier?: string; connection?: string; effort?: string };
type Option = { id: string; label: string };
export type Model = Option & {
  modelId: string;
  identity: string;
  chat: boolean;
  accountId: string;
  account: string;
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
export const endpoint = '/api/v1/development-workbench/';
export const get = <T>(route: string, signal?: AbortSignal) =>
  api(endpoint + route, { signal, headers: { 'x-buildr-session': '' } }) as Promise<T>;
export const post = (route: string, body: unknown) =>
  api(endpoint + 'assistant/' + route, { method: 'POST', body: JSON.stringify(body) });
export async function received(id: string) {
  const result = await get<{ id: string; accepted: boolean }>(
    'assistant/receipt?id=' + encodeURIComponent(id),
    AbortSignal.timeout(8000),
  ).catch((error) => {
    trace('receipt',error);
    if (interrupted(error)) throw error;
    throw Error('无法核对消息回执，草稿已保留。', { cause: error });
  });
  if (result?.id !== id || typeof result.accepted !== 'boolean') throw Error('无法核对消息回执。');
  return result.accepted;
}
export async function sendMessage(id: string, body: object) {
  const payload = JSON.stringify({ ...body, id });
  await recover(
    async () => {
      const result = (await api(endpoint + 'assistant/messages', {
        method: 'POST',
        body: payload,
        signal: AbortSignal.timeout(20000),
      })) as { id: string };
      if (result.id !== id) throw Error('消息回执不匹配，请核对后再发送。');
    },
    () => received(id),
  );
}
export const problem = (e: unknown) => (e instanceof Error ? e.message : '请求未成功，请刷新后核对。');
export const phase = (job: Job) =>
  job.archived
    ? '已归档'
    : job.stopping
      ? '停止待确认'
      : job.paused
        ? '已暂停跟进'
        : (
            {
              restored: '等待新要求',
              queued: '待派发',
              sending: '提交中',
              running: '执行中',
              waiting: '等待处理',
              checking: '核对中',
              blocked: '需核对',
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
export async function uploadAttachment({ file, id, mimeType }: { file: File; id: string; mimeType: string }) {
  const preview = mimeType.startsWith('image/') ? await modelImage(file).catch(() => undefined) : undefined;
  const result = (await recover(() =>
    api(endpoint + 'assistant/attachments', {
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
    }),
  )) as { id: string };
  if (result?.id !== id) throw Error('附件回执不匹配，请核对后再发送。');
}

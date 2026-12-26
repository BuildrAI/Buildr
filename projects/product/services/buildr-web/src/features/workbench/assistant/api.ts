import { api } from '../../../api';
import type { HarnessRequest } from '../../../../../buildr-harness-web/src/conversation';
import type { WorkTask } from '../pages/DevelopmentWorkbenchPage';

export type Message = {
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
  cancelled?: boolean;
  archived?: boolean;
  updated: number;
  review: boolean;
  model: string;
  connection: string;
  stopping?: string;
  result?: string;
  idleReview?: boolean;
};
export type State = { jobs: Job[]; messages: Message[]; earlier: boolean; pending: number; issue?: string };
export type Goal = WorkTask;
export type Workspace = { id: string; name: string };
export type Combo = { model: string; identity: string; connection?: string; effort?: string };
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
  defaultEffort?: string;
  executors: Option[];
  efforts: Option[];
};
export const endpoint = '/api/v1/development-workbench/';
export const get = <T>(route: string, signal?: AbortSignal) =>
  api(endpoint + route, { signal, headers: { 'x-buildr-session': '' } }) as Promise<T>;
export const post = (route: string, body: unknown) =>
  api(endpoint + 'assistant/' + route, { method: 'POST', body: JSON.stringify(body) });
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

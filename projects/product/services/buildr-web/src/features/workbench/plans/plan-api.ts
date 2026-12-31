import { api } from '../../../api';
import { instancesPath } from '../assistant/instance';

export type Schedule = {
  kind: 'once' | 'daily' | 'weekly' | 'interval';
  time?: string;
  at?: number;
  day?: number;
  minutes?: number;
};
export type Model = { model: string; identity: string; label?: string };
export type Plan = {
  id: string;
  version: number;
  name: string;
  instruction: string;
  owner: string | null;
  zone: string;
  next: number | null;
  schedule: Schedule;
  status: 'enabled' | 'paused' | 'ended';
  mode: 'due' | 'read';
  scope?: string;
  model?: Model;
  source?: string;
  notify?: string;
  last?: Run;
};
export type Run = {
  id: string;
  due: number;
  actual: number | null;
  manual: boolean;
  summary: string;
  plan: Plan;
  state: 'running' | 'success' | 'failed' | 'unknown' | 'skipped';
  delivery: 'sent' | 'failed' | 'none' | 'pending';
};
export type Index = { zone: string; owners: string[]; workspaces: Record<string, string>; plans: Plan[] };
export const url = (owner?: string) => (owner ? `${instancesPath}/${owner}/plans` : '/api/v1/plans');
export const read = <T>(path: string, signal?: AbortSignal) =>
  api(path, { signal, headers: { 'x-buildr-session': '' } }) as Promise<T>;
export const post = <T>(path: string, body: unknown, signal?: AbortSignal) =>
  api(path, { method: 'POST', body: JSON.stringify(body), signal }) as Promise<T>;
export const statuses = { enabled: '已启用', paused: '已暂停', ended: '已结束' };
export const results = { running: '执行中', success: '成功', failed: '失败', unknown: '结果待核对', skipped: '已跳过' };
export const frequencies = { once: '一次', daily: '每天', weekly: '每周', interval: '固定间隔' };
export const days = '日一二三四五六';
export function rule(s: Schedule) {
  if (s.kind === 'interval') return `每 ${s.minutes} 分钟`;
  if (s.kind === 'once') return '仅一次';
  return (s.kind === 'daily' ? '每天' : `每周${days[s.day!]}`) + ' ' + s.time;
}
export function when(at: number | null, timeZone: string) {
  return at
    ? new Date(at).toLocaleString('zh-CN', {
        timeZone,
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        hourCycle: 'h23',
      })
    : '暂无';
}
export function label(run?: Run) {
  return !run ? '尚未运行' : run.state === 'success' && run.plan.mode === 'due' ? '已记录' : results[run.state];
}

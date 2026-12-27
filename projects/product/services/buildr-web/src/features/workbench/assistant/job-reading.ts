import type { Job } from './api';
import type { ConversationView } from '../../harness-ui/types';

export function progress(job: Job, chat: ConversationView | null) {
  if (job.phase !== 'running' || job.archived || !job.run || !chat ||
      chat.workspaceId !== job.scope || chat.id !== job.conversation) return;
  for (let i = chat.entries.length - 1; i >= 0; i--) {
    const entry = chat.entries[i];
    if (entry.kind === 'message' && entry.role === 'assistant' && entry.runId === job.run &&
        !entry.parentToolId && !entry.thinking && !['failed', 'unknown'].includes(entry.status || '') && entry.text.trim()) return entry.text;
  }
}

export function report(job: Job, status: string) {
  const detail = job.detail?.trim();
  return detail && ![job.title, status, '已收尾归档', '历史执行已归档', '已归档'].includes(detail) ? detail : '';
}

export function conclusion(text: string) {
  return text.match(/^[#*> \t-]*(?:交付结论|结论|交付结果|最终结果)[：:][^\n]+/m)?.[0];
}

export function excerpt(text: string, query = '') {
  const index = query ? text.toLowerCase().indexOf(query.toLowerCase()) : -1;
  const start = index >= 0 ? Math.max(0, index - 18) : 0;
  const sample = index >= 0 ? text.slice(start, start + 160) :
    conclusion(text) || text.slice(0, 160);
  return (start ? '…' : '') + sample.replace(/[*`#]/g, '').replace(/\s+/g, ' ').trim();
}

export function taskRow(job: Job, space: string, status: string, query: string, filter: string, live?: string) {
  const pending = !job.archived && !job.cancelled && job.requests.length > 0;
  if (filter === 'pending' && !pending || filter === 'result' && !job.result?.trim() ||
    filter === 'running' && (job.phase !== 'running' || job.paused || job.stopping) ||
    filter === 'attention' && !['blocked','unknown'].includes(job.phase)) return;
  const fields = [...(pending ? job.requests.flatMap(r => [r.title, r.description, ...(r.questions?.map(q => q.label) || [])]) : []),
    live, job.result, report(job, status), ...job.links.map(link => link.taskId)].filter((s): s is string => !!s?.trim());
  const needle = query.trim().toLowerCase();
  const match = needle && fields.find(field => field.toLowerCase().includes(needle));
  if (needle && !match && ![job.title, space, status].some(field => field?.toLowerCase().includes(needle))) return;
  return excerpt(match || fields[0] || (job.phase === 'running' && !job.archived ? '暂无进展回报' : ''), needle);
}

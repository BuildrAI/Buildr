import { createHash } from 'node:crypto';
import type { ConversationView } from '@buildr-ai/buildr-harness';
import type { Job } from './assistant.ts';

type Request = Job['requests'][number];
export type Decision = {
  id: string; title: string; request: Request;
  status: 'pending' | 'unknown' | 'expired' | 'answered';
  answer?: unknown; answeredAt?: string;
};

export function questionId(job: Job, r: Request) {
  return 'question:' + createHash('sha256').update(JSON.stringify([job.id, r.workspaceId, r.conversationId,
    r.runId, r.participantId, r.generation, r.id])).digest('hex');
}

// A resolved tool alone is not evidence of a reply. Read only the Harness reply envelope.
export function observeQuestions(job: Job, view: ConversationView) {
  if (job.discussion || job.scope !== view.workspaceId || job.conversation !== view.id) return;
  const records = new Map(job.openQuestions?.map(d => [d.id, d]));
  for (const r of job.requests) {
    if (r.kind !== 'question' || r.workspaceId !== job.scope || r.conversationId !== view.id) continue;
    const id = questionId(job, r);
    if (!records.has(id)) records.set(id, { id, request: r, title: job.title, status: 'pending' });
  }
  for (const d of records.values()) {
    const r = d.request;
    if (r.conversationId !== view.id || r.workspaceId !== view.workspaceId) continue;
    const pending = view.requests.some(q => questionId(job, q) === d.id);
    if (!pending && d.status === 'pending') d.status = view.nextEntryCursor ? 'unknown' : 'expired';
    const handoff = view.entries.find(e => e.id === `waiting-question-${r.runId}-${r.id}` &&
      e.role === 'system' && e.runId === r.runId && e.participantId === r.participantId);
    if (handoff && view.pendingSend && !pending) d.status = 'unknown';
    for (const e of view.entries) {
      if (e.kind !== 'notice' || e.role !== 'user') continue;
      const direct = e.runId === r.runId && e.participantId === r.participantId &&
        (e.id === `reply-${r.id}` || e.id.startsWith(`reply-${r.id}-`));
      const transferred = handoff && e.sequence > handoff.sequence && e.id.startsWith('waiting-handoff-') && e.id.endsWith(`-${r.id}`);
      if (!direct && !transferred) continue;
      let body;
      try { body = JSON.parse(e.text); } catch { continue; }
      if (body?.请求标识 !== r.id || (direct && body.授权性质 !== '用户答复') || !Object.hasOwn(body, '回答')) continue;
      if (e.status === 'accepted') {
        d.status = 'answered'; d.answer = body.显示回答 ?? body.回答; d.answeredAt = e.createdAt;
        break;
      }
      if (e.status === 'sending' || e.status === 'unknown') d.status = 'unknown';
    }
  }
  if (records.size) job.openQuestions = [...records.values()];
}

import type { Goal, Job, Message } from './api';
type Entry = {
  key: string;
  at: number;
  day: string;
  message?: Message;
  related: Job[];
  change?: NonNullable<Goal['goalChanges']>[number];
};
const day = (at: number) =>
  new Date(at).toLocaleDateString('zh-CN', { year: 'numeric', month: 'long', day: 'numeric' });
export function goalEntries(
  goal: Goal,
  jobs: Job[],
  history: Message[],
  live: Message[],
  mine: boolean,
  earlier: boolean,
) {
  const related = jobs.filter((j) => j.goal === goal.id);
  const messages = new Map<string, Message>();
  for (const m of [...history, ...live]) {
    if (m.goal ? m.goal !== goal.id : !m.task || !related.some((j) => j.id === m.task)) continue;
    messages.set(m.id, m);
  }
  const rows: Entry[] = [];
  for (const m of messages.values()) {
    if (m.role === 'notice' || m.visible === false || (mine && m.role !== 'user')) continue;
    rows.push({
      key: m.id,
      at: m.at,
      day: day(m.at),
      message: m,
      related: related.filter((j) => j.id === m.task || j.summaryMessage === m.id || j.sources?.includes(m.id)),
    });
  }
  if (!mine) {
    const changes = [...(goal.goalChanges ?? [])];
    if (!changes.some(c => c.outcome) && goal.result?.summary && ['completed', 'abandoned'].includes(goal.status)) {
      changes.push({ revision: goal.revision, at: goal.updatedAt, stage: goal.status, outcome: goal.result.summary });
    }
    const start = earlier ? (history.at(-1)?.at ?? Infinity) : 0;
    const replies = rows.filter(row => row.message?.role === 'assistant');
    for (const original of changes) {
      let change = original;
      const at = Date.parse(change.at);
      if (change.attention?.kind === 'acceptance') {
        const reason = change.attention.reason.trim();
        const repeated = reason && replies.some(row => {
          if (!row.message?.text?.trim().includes(reason)) return false;
          const delivery = row.related.find(job => job.summaryMessage === row.key);
          return delivery?.goalRevision === original.revision || Math.abs(row.at - at) <= 60_000;
        });
        if (repeated) {
          if (!change.description && !change.stage && !change.response && !change.outcome) continue;
          change = { ...change, attention: undefined };
        }
      }
      if (at >= start) rows.push({ key: 'revision:' + change.revision, day: day(at), at, change, related: [] });
    }
  }
  return rows.sort((a, b) => a.at - b.at || (a.message?.seq ?? Infinity) - (b.message?.seq ?? Infinity));
}

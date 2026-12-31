export type GoalStatusFilter = 'all' | 'live' | 'review' | 'todo' | 'delivered' | 'closed';
export type GoalSearch = {
  query: string | null;
  filters?: { status: GoalStatusFilter; workspace: string };
};

// The user's normal browsing filters stay intact underneath the search session.
export function goalQuery(previous: GoalSearch, query: string | null, workspace: string): GoalSearch {
  if (!query?.trim()) return { query };
  return { query, filters: previous.filters ?? { status: 'all', workspace } };
}

// Only normal browsing follows the outer workspace. A compact picker is still a filter.
export function taskSearchScope(query: string | null, selected: string, browsing?: string | null) {
  return query === null && !selected ? browsing ?? '' : selected;
}

// Match the ordinary history search's first six whitespace-separated literal terms.
export function taskTerms(text: string) {
  return text.trim().slice(0, 200).split(/\s+/).filter(Boolean).slice(0, 6);
}

// Odd indices are matches. Keep original casing and never interpret markup.
export function splitHits(text: string, terms: string[]) {
  if (!terms.length) return [text];
  const literals = [...terms].sort((a, b) => b.length - a.length).map(term => term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  return text.split(new RegExp(`(${literals.join('|')})`, 'giu'));
}

export function taskExcerpt(job: { id: string; title: string; conversation?: string },
  hit: { title?: string; snippet?: string }, terms: string[]) {
  const missing = terms.filter(term => !job.title.toLowerCase().includes(term.toLowerCase()));
  if (!missing.length) return;
  if (hit.snippet) return { label: '', text: hit.snippet };
  if (hit.title) return { label: '会话', text: hit.title };
  for (const [label, id] of [['ID', job.id], ['会话 ID', job.conversation]] as const) {
    if (!id) continue;
    const [before, match] = splitHits(id, missing);
    if (!match) continue;
    const size = Math.max(12, match.length);
    const start = Math.max(0, Math.min(id.length - size, before.length - Math.floor((size - match.length) / 2)));
    const text = (start ? '…' : '') + id.slice(start, start + size) + (start + size < id.length ? '…' : '');
    return { label, text };
  }
}

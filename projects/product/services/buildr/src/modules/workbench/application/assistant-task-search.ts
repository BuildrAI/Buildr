import { conversationSearchTerms } from '@buildr-ai/buildr-harness';
import type { AssistantPort, Job } from './assistant-contract.ts';

type SearchJob = Pick<Job, 'id' | 'scope' | 'title' | 'conversation'>;

/** Membership comes from this instance's jobs, never from the global conversation list. */
export async function searchTasks(jobs: SearchJob[], scopes: string[], connect: () => Promise<AssistantPort>,
  query: string, workspace?: string) {
  const terms = conversationSearchTerms(query.trim().slice(0, 200));
  const matches: { id: string; title?: string; snippet?: string }[] = [];
  if (!terms.length) return matches;
  const available = new Set(scopes);
  const groups = new Map<string, { scope: string; query: string; tasks: Map<string, string> }>();
  for (const job of jobs) {
    if (workspace && workspace !== job.scope) continue;
    const label = `${job.title}\n${job.id}`.toLowerCase();
    const remaining = terms.filter(term => !label.includes(term.toLowerCase()));
    if (!remaining.length) {
      matches.push({ id: job.id });
      continue;
    }
    if (!job.conversation || !available.has(job.scope)) continue;
    const text = remaining.join(' ');
    const key = JSON.stringify([job.scope, text]);
    let group = groups.get(key);
    if (!group) groups.set(key, group = { scope: job.scope, query: text, tasks: new Map() });
    group.tasks.set(job.conversation, job.id);
  }
  if (!groups.size) return matches;
  const { conversations } = await connect();
  for (const group of groups.values()) {
    const ids = [...group.tasks.keys()];
    for (let start = 0; start < ids.length; start += 200) {
      const hits = await conversations.searchWithin(group.scope, { ids: ids.slice(start, start + 200), query: group.query });
      for (const hit of hits) {
        const id = group.tasks.get(hit.id);
        if (id) matches.push({ id, ...(hit.title ? { title: hit.title } : {}), snippet: hit.snippet });
      }
    }
  }
  return matches;
}

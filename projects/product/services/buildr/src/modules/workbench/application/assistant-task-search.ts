import { executionTitle } from '../domain/assistant.ts';
import { machineId } from './assistant-discussion.ts';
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

// Project names onto the response only. Never modify the dispatch record or review basis.
export async function displayTitles(jobs: (SearchJob & { discussion?: Job['discussion']; goalTitle?: string })[],
  scopes: string[], connect: () => Promise<AssistantPort>) {
  const groups = new Map<string, Map<string, SearchJob>>();
  for (const job of jobs) {
    if (job.discussion) continue;
    if (/[\r\n]/u.test(job.title) || job.title.length === 120) {
      job.title = executionTitle(undefined, job.title, job.goalTitle || job.title.split(/[\r\n]/u, 1)[0]!);
    }
    if (!job.conversation || !scopes.includes(job.scope)) continue;
    let group = groups.get(job.scope);
    if (!group) groups.set(job.scope, group = new Map());
    group.set(job.conversation, job);
  }
  if (!groups.size) return;
  const port = await connect().catch(() => undefined);
  if (!port) return;
  for (const [scope, group] of groups) {
    const ids = [...group.keys()];
    for (let i = 0; i < ids.length; i += 200) {
      try {
        for (const row of await port.conversations.titlesWithin(scope, ids.slice(i, i + 200))) {
          const job = group.get(row.id);
          const title = row.title.trim();
          if (job && title && (row.status === 'manual' || (row.status === 'generated' && title !== job.id && title !== row.id && !machineId.test(title)))) job.title = title;
        }
      } catch { /* A missing batch or older service must not block the assistant. */ }
    }
  }
}

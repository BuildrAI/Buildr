import { useEffect, useRef, useState } from 'react';
import { ScopedSearch } from '../../../../../buildr-harness-web/src/conversation';
import { problem, type Job } from './api';
import { useBot } from './BotPicker';
import { taskGroups } from './assistant-view-state';
import { InlineSearch, useSearchDelay } from './InlineSearch';

type Hit = { id: string; snippet?: string; title?: string };
type Result = { owner: string; text: string; revisions: string; hits?: Map<string, Hit>; error?: string };
const binding = (job: Job) => JSON.stringify([job.id, job.scope, job.conversation, job.title]);

function useMatches(jobs: Job[], text: string, scope: string, archive: boolean, visible: boolean) {
  const { id, get } = useBot();
  const [result, setResult] = useState<Result>();
  const [attempt, retry] = useState(0);
  const owner = JSON.stringify([id, scope]);
  const revisions = text && JSON.stringify(jobs.map(job => [binding(job), job.revision]));
  const previousResult = text && result?.owner === owner ? result : undefined;
  const current = previousResult?.text === text ? previousResult : undefined;
  const refresh = !!current && !current.error && current.revisions !== revisions;
  const previous = useRef<{ scope: string; archive: boolean; attempt: number } | null>(null);
  useEffect(() => {
    const last = previous.current;
    previous.current = visible ? { scope, archive, attempt } : null;
    if (!text) setResult(undefined);
    if (!text || !visible) return;
    const switched = !last || last.scope !== scope || last.archive !== archive || last.attempt !== attempt;
    if (!switched && current && !refresh) return;
    const controller = new AbortController();
    const { signal } = controller;
    const params = new URLSearchParams({ query: text });
    if (scope) params.set('workspace', scope);
    // Keep the last completed read, including an empty one, while the same query
    // refreshes. Index by the original binding so reused rows cannot inherit text.
    const bindings = new Map(jobs.map(job => [job.id, binding(job)]));
    const timer = setTimeout(() => {
      void get<Hit[]>('assistant/task-search?' + params, signal).then(rows => {
        if (signal.aborted) return;
        const hits = new Map<string, Hit>();
        for (const row of rows) {
          const bindingKey = bindings.get(row.id);
          if (bindingKey) hits.set(bindingKey, row);
        }
        setResult({ owner, text, revisions, hits });
      }).catch(reason => {
        if (!signal.aborted) setResult({ owner, text, revisions, error: problem(reason) });
      });
    }, !switched && refresh ? 1000 : 0);
    return () => { clearTimeout(timer); controller.abort(); };
    // Stream updates coalesce until this read settles, instead of cancelling on every token.
  }, [get, owner, text, scope, archive, visible, attempt, current, refresh]);
  // Keep the rows and their highlights together until a replacement arrives.
  return { text: previousResult?.hits ? previousResult.text : '',
    hit: (job: Job) => previousResult?.hits?.get(binding(job)), loading: !!text && !current,
    error: current?.error, retry: () => retry(n => n + 1) };
}

export function useTaskSearch(jobs: Job[], workspace: string | null | undefined, names: Record<string, string>,
  archive: boolean, visible: boolean) {
  const [query, setQuery] = useState<string | null>(null);
  const [selected, select] = useState<string>();
  useEffect(() => select(undefined), [workspace]);
  const scope = selected ?? workspace ?? '';
  const text = query?.trim().slice(0, 200) ?? '';
  const delay = useSearchDelay(text, visible, JSON.stringify([scope, archive]));
  const groups = taskGroups(jobs, scope);
  const matches = useMatches([...groups.active, ...groups.archived], text, scope, archive, visible && !delay.waiting);
  const include = (job: Job) => !matches.text || !!matches.hit(job);
  const options = [{ value: '', label: '全部工作空间' },
    ...Object.entries(names).map(([value, label]) => ({ value, label }))];
  const toolbar = <InlineSearch name="任务" compose={delay.compose} onOpen={() => setQuery('')} onClose={() => { setQuery(null); select(undefined); }}>
    {query !== null && <ScopedSearch autoFocus label="搜索任务" placeholder="搜索任务" query={query} onQueryChange={setQuery}
      scopeLabel="任务列表工作空间" scope={scope} options={options} onScopeChange={select} />}
  </InlineSearch>;
  return { toolbar, ...matches, filtered: !!matches.text || selected !== undefined,
    active: groups.active.filter(include), archived: groups.archived.filter(include) };
}

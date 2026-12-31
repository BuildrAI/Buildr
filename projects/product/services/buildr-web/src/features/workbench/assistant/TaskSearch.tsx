import { CloseOutlined, SearchOutlined } from '@ant-design/icons';
import { Alert, Button } from 'antd';
import { useEffect, useId, useRef, useState } from 'react';
import { ScopedSearch } from '../../../../../buildr-harness-web/src/conversation';
import { problem, type Job } from './api';
import { useBot } from './BotPicker';
import { taskGroups } from './assistant-view-state';
import './task-search.css';

type Hit = { id: string; snippet?: string };
type Result = { key: string; revisions: string; hits?: Map<string, string | undefined>; error?: string };

function useMatches(jobs: Job[], query: string, scope: string) {
  const { id, get } = useBot();
  const [result, setResult] = useState<Result>();
  const [attempt, retry] = useState(0);
  const text = query.trim().slice(0, 200);
  // Ignore status-only list refreshes, but never display a snippet against a new binding.
  const key = text && JSON.stringify([id, scope, text, attempt, jobs.map(j => [j.id, j.scope, j.conversation, j.title])]);
  const revisions = text && JSON.stringify(jobs.map(j => j.revision));
  const current = key && result?.key === key ? result : undefined;
  // Stream updates coalesce behind the outstanding read instead of cancelling it on every token.
  const refresh = !!current && !current.error && current.revisions !== revisions;
  useEffect(() => {
    if (!key) {
      setResult(undefined);
      return;
    }
    if (current && !refresh) return;
    const controller = new AbortController();
    const { signal } = controller;
    const params = new URLSearchParams({ query: text });
    if (scope) params.set('workspace', scope);
    const timer = setTimeout(() => {
      void get<Hit[]>('assistant/task-search?' + params, signal).then(rows => {
        if (!signal.aborted) setResult({ key, revisions, hits: new Map(rows.map(row => [row.id, row.snippet])) });
      }).catch(reason => {
        if (!signal.aborted) setResult({ key, revisions, error: problem(reason) });
      });
    }, refresh ? 1000 : 250);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [get, key, text, scope, current, refresh]);
  return { hits: current?.hits, loading: !!key && !current, error: current?.error, retry: () => retry(n => n + 1) };
}

export function useTaskSearch(jobs: Job[], workspace: string | null | undefined, names: Record<string, string>,
  models: Record<string, string>) {
  const button = useRef<HTMLButtonElement>(null);
  const field = useId();
  const [query, setQuery] = useState<string | null>(null);
  const [selected, select] = useState('');
  const [model, filter] = useState('');
  const scope = workspace || selected;
  const searching = query !== null;
  const label = searching ? '关闭任务搜索' : '搜索任务';
  const close = () => {
    setQuery(null);
    select('');
    filter('');
    button.current?.focus();
  };
  const toggle = <Button type="text" size="small" ref={button} title={label} aria-label={label}
    aria-expanded={searching} aria-controls={searching ? field : undefined} onClick={searching ? close : () => setQuery('')}
    icon={searching ? <CloseOutlined /> : <SearchOutlined className="ac-history-search-icon" />} />;
  const groups = taskGroups(jobs, scope);
  const running = (job: Job) => !job.archived && !job.paused && !job.cancelled && !job.replacedBy &&
    (job.stopping || job.phase === 'running' || job.phase === 'sending');
  const executing = new Set(groups.active.filter(running).map(j => j.model).filter(id => models[id]));
  const candidates = searching ? jobs.filter(j => !j.discussion && (!scope || j.scope === scope)) : [];
  const { hits, loading, error, retry } = useMatches(candidates, query ?? '', scope);
  const matches = (job: Job) => (!model || (running(job) && job.model === model)) && (!hits || hits.has(job.id));
  const options = workspace ? [{ value: workspace, label: names[workspace] || '当前工作空间' }] : [
    { value: '', label: '全部工作空间' }, ...Object.entries(names).map(([value, label]) => ({ value, label })),
  ];
  const toolbar = searching && <div id={field} className="bot-task-search">
    <ScopedSearch autoFocus onEscape={close} label="搜索任务" placeholder="搜索任务" query={query} onQueryChange={setQuery}
      scopeLabel="任务列表工作空间" scope={scope} options={options} onScopeChange={value => { select(value); filter(''); }}
      extraGroup={executing.size ? { label: '按执行模型筛选', options: [...executing].map(id => ({
        key: id, label: models[id], selected: model === id, onSelect: () => filter(model === id ? '' : id),
      })) } : undefined} />
    {model && <div>执行中 · {models[model] || '模型不可用'}<Button type="link" size="small" onClick={() => filter('')}>清除筛选</Button></div>}
    {error && <Alert type="warning" showIcon message={error} action={<Button size="small" onClick={retry}>重试</Button>} />}
  </div>;
  return { toggle, toolbar, hits, loading, error, filtered: !!(query?.trim() || selected || model),
    active: groups.active.filter(matches), archived: groups.archived.filter(matches) };
}

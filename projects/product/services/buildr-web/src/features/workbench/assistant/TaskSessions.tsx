import { DeliveryHint } from './DeliveryHelp';
import { AimOutlined, ArrowLeftOutlined, BulbOutlined, UnorderedListOutlined } from '@ant-design/icons';
import { Alert, Button, Tooltip } from 'antd';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { phase, problem, type Job } from './api';
import { headingTone, taskNavigation, type TaskOrigin, reviewState } from './assistant-view-state';
import { useBot } from './BotPicker';
import { TaskMenu, type TaskControls } from './TaskActions';
import { useVisibleTab } from './InlineSearch';
import { useTaskSearch } from './TaskSearch';
import { splitHits, taskExcerpt, taskTerms } from './search-state';

function highlighted(text: string, terms: string[]) {
  const [before, first, ...after] = splitHits(text, terms);
  if (!first) return text;
  return <span className="bot-hit-line">
    {before && <span className="bot-hit-before"><bdi>{before}</bdi></span>}
    <mark>{first}</mark>
    <span>{after.map((part, i) => i % 2 ? <mark key={i}>{part}</mark> : part)}</span>
  </span>;
}

export function DiscussionMarks({ job }: { job: Job }) {
  if (!job.discussion) return null;
  return <BulbOutlined className="bot-task-bulb" aria-label="深度讨论" title="深度讨论" />;
}

function TaskName({ job, terms = [] }: { job: Job; terms?: string[] }) {
  const execution = job.modelEvidence;
  const title = [job.title, job.requestedModel && `指定：${job.requestedModel.name}`, `绑定：${job.model}`,
    job.verificationModel && `独立验证：${job.verificationModel}`,
    execution && `最近执行：${execution.actual ?? '未确认'} · ${execution.account ?? '来源未确认'} · ${execution.connection ?? '连接未确认'}`,
    execution?.matches === false && '执行与指定不符'].filter(Boolean).join('\n');
  return <>
    <strong title={title}>{job.review ? '复核 · ' : ''}{highlighted(job.title, terms)}</strong>
    <DiscussionMarks job={job} />
  </>;
}

export function TaskGoal({ job, inspect, tooltip, iconOnly }: { job: Job; inspect(id: string): void; tooltip?: boolean; iconOnly?: boolean }) {
  if (!job.goal) return iconOnly ? null : <span className="bot-task-no-goal" aria-label="暂无所属目标">—</span>;
  const label = job.goalTitle || '查看所属目标';
  const link = <button type="button" className="bot-task-goal" title={tooltip || iconOnly ? undefined : label}
    aria-label={`所属目标：${label}`} onClick={() => inspect(job.goal)}>
    <AimOutlined aria-hidden />
    {!iconOnly && <span>{label}</span>}
  </button>;
  return tooltip || iconOnly ? <Tooltip title={label} trigger={['hover', 'focus']} placement="bottom">{link}</Tooltip> : link;
}

export function TaskState({ job, heading }: { job: Job; heading?: boolean }) {
  if (job.discussion?.handedOff && !job.archived) return <span className="bot-task-state">已交办</span>;
  const waiting = !job.archived && !job.cancelled && !job.replacedBy && !job.stopping && !job.paused && job.requests.length;
  const status = job.archived ? 'archived' : job.stopping ? 'stopping' : job.paused ? 'paused' : waiting ? 'waiting' : job.phase;
  const review = status === 'blocked' ? reviewState(job) : undefined;
  const tone = heading && !job.discussion && headingTone(job, status, review);
  if (tone === 'hidden') return null;
  const label = waiting ? `${waiting} 待处理` : review && review.kind !== 'none' ? review.label : phase(job);
  if (status === 'delivered') return <DeliveryHint><span className="bot-task-state" data-phase={status} tabIndex={0}>{label}</span></DeliveryHint>;
  const reviewKind = review?.kind === 'blocked' && job.reviewBlocked?.kind === 'decision' ? 'decision' : review?.kind;
  const reason = review?.detail || job.reviewIssue?.reason || (job.reviewInterrupted ? '核对中断，原回报已保留。' : undefined);
  const title = status === 'blocked' && job.executionCompleted
    ? [phase(job), reason, !job.canRecheck && '请核对最新目标及其他分工。'].filter(Boolean).join('\n')
    : [phase(job), reason].filter(Boolean).join('\n');
  return <span className="bot-task-state" title={title} data-tone={tone || undefined} data-review={reviewKind && reviewKind !== 'none' ? reviewKind : undefined} aria-label={title} data-phase={status}>
    {label}
  </span>;
}

export function TaskSessions({ jobs, discussionActions, names, visible, archive, setArchive, restore, open, inspect, busy, notice, control, locate }: TaskControls & {
  jobs: Job[];
  discussionActions(job: Job): React.ReactNode;
  names: Record<string, string>;
  visible: boolean;
  archive: boolean;
  setArchive(archive: boolean): void;
  restore?: TaskOrigin;
  open(job: Job, origin: TaskOrigin): void;
  inspect(id: string): void;
  locate(id: string): void;
  notice: React.ReactNode;
}) {
  const list = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (restore?.kind === 'tasks' && list.current) list.current.scrollTop = restore.top;
  }, [restore]);
  const search = useTaskSearch(jobs, names, archive, visible);
  const tabs = useVisibleTab(archive ? 'archived' : 'active', visible);
  const terms = taskTerms(search.text);
  const rows = archive ? search.archived : search.active;
  const pending = search.error;
  const empty = search.filtered ? '没有匹配的任务' : archive ? '暂无归档任务' : '暂无活跃任务';
  return <>
    <div className="bot-task-toolbar">
      <div ref={tabs} className="goal-tabs" role="group" aria-label="任务范围">
        <button type="button" aria-pressed={!archive} onClick={() => setArchive(false)}>活跃 <small>{pending ? '–' : search.active.length}</small></button>
        <button type="button" aria-pressed={archive} onClick={() => setArchive(true)}>已归档 <small>{pending ? '–' : search.archived.length}</small></button>
      </div>
      {search.toolbar}
    </div>
    {search.error && <Alert type="warning" showIcon message={search.error} action={<Button size="small" onClick={search.retry}>重试</Button>} />}
    {notice}
    {!pending && <div ref={list} className="bot-tasks-list" aria-busy={search.loading}>
      {!rows.length ? <p className="bot-muted" role="status">{empty}</p> :
        <div className="bot-task-columns" aria-hidden>
          <span>任务名称</span><span>所属目标</span><span>工作空间</span><span>状态</span>
        </div>}
      {rows.map(job => {
        const hit = search.hit(job);
        const excerpt = hit && taskExcerpt(job, hit, terms);
        return <div key={job.id} className="bot-task">
          <button type="button" className="bot-task-name" onClick={() => open(job, { kind: 'tasks', archive, top: list.current?.scrollTop ?? 0 })}>
            <TaskName job={job} terms={terms} />
          </button>
          <TaskGoal job={job} inspect={inspect} />
          <span className={`development-workspace-tag${names[job.scope] ? '' : ' unassigned'}`} title={names[job.scope] || '工作空间不可用'}>{names[job.scope] || '工作空间不可用'}</span>
          <div className="bot-row-actions">
            <TaskState job={job} />
            {job.discussion ? discussionActions(job) : <TaskMenu job={job} busy={busy} control={control} locate={locate} />}
          </div>
          {excerpt && <span className="bot-task-snippet" title={excerpt.text}>
            {excerpt.label && <span>{excerpt.label}</span>}{highlighted(excerpt.text, terms)}
          </span>}
        </div>;
      })}
    </div>}
  </>;
}

export function TaskHeading({ job, origin, list, back, inspect, recheckRef }: {
  origin?: TaskOrigin;
  list(): void;
  job?: Job;
  back(): void;
  inspect(id: string): void;
  recheckRef(node: HTMLSpanElement | null): void;
}) {
  const nav = taskNavigation(origin);
  return <div className="bot-task-heading">
    <Button type="text" size="small" icon={<ArrowLeftOutlined />} aria-label={nav.label} title={nav.label} onClick={back} />
    {job && <>
      <span className="bot-task-name" title={job.title}><TaskName job={job} /></span>
      <TaskGoal job={job} inspect={inspect} iconOnly />
      <span className="bot-heading-space" />
      <TaskState job={job} heading />
      <span className="bot-task-recheck" ref={recheckRef} />
      {nav.shortcut && <Button type="text" size="small" icon={<UnorderedListOutlined />}
        aria-label="查看任务列表" title="查看任务列表" onClick={list} />}
    </>}
  </div>;
}

export function TaskSource({ id, locate }: { id: string; locate(id: string): void }) {
  const { get } = useBot();
  const [expanded, expand] = useState(false);
  const [source, show] = useState<{ id: string; text: string }[]>();
  const [error, fail] = useState('');
  useEffect(() => {
    if (!expanded) return;
    const controller = new AbortController();
    fail('');
    void get<{ id: string; text: string }[]>('assistant/sources?id=' + encodeURIComponent(id), controller.signal)
      .then(value => { if (!controller.signal.aborted) show(value); })
      .catch(reason => { if (!controller.signal.aborted) fail(problem(reason)); });
    return () => controller.abort();
  }, [id, expanded, get]);
  return <details onToggle={event => expand(event.currentTarget.open)}>
    <summary>要求原文</summary>
    {error || (!source ? '正在读取…' : !source.length ? '暂无要求原文' :
      source.map(item => <p key={item.id}>{item.text} <Button type="link" size="small" onClick={() => locate(item.id)}>定位原消息</Button></p>))}
  </details>;
}

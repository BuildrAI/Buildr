import { AimOutlined, ArrowLeftOutlined, InfoCircleOutlined } from '@ant-design/icons';
import { Button } from 'antd';
import { useEffect, useState } from 'react';
import { phase, problem, type Job } from './api';
import { useBot } from './BotPicker';
import { taskGroups } from './assistant-view-state';

function TaskName({ job }: { job: Job }) {
  return <>
    {job.discussion && <span className="bot-discussion-badge">深度讨论</span>}
    <strong title={job.title}>{job.review ? '复核 · ' : ''}{job.title}</strong>
  </>;
}

function TaskGoal({ job, inspect }: { job: Job; inspect(id: string): void }) {
  const label = job.goalTitle || '查看所属目标';
  return <button type="button" className="bot-task-goal" title={label}
    aria-label={`所属目标：${job.goalTitle || job.goal}`} onClick={() => inspect(job.goal)}>
    <AimOutlined aria-hidden />
    <span>{label}</span>
  </button>;
}

function TaskState({ job }: { job: Job }) {
  const waiting = !job.archived && !job.cancelled && !job.replacedBy && !job.stopping && !job.paused && job.requests.length;
  const status = job.archived ? 'archived' : job.stopping ? 'stopping' : job.paused ? 'paused' : waiting ? 'waiting' : job.phase;
  const label = waiting ? `${waiting} 待处理` : status === 'blocked' ? '需核对' : phase(job);
  return <span className="bot-task-state" title={phase(job)} data-phase={status}>
    {label}
  </span>;
}

export function TaskSessions({ jobs, workspace, names, archive, setArchive, open, inspect, busy, discuss, notice }: {
  jobs: Job[];
  workspace?: string | null;
  names: Record<string, string>;
  archive: boolean;
  setArchive(archive: boolean): void;
  open(job: Job): void;
  inspect(id: string): void;
  busy: boolean;
  discuss(): void;
  notice: React.ReactNode;
}) {
  const groups = taskGroups(jobs, workspace);
  const rows = archive ? groups.archived : groups.active;
  return <>
    <div className="bot-task-toolbar">
      <div className="goal-tabs" role="group" aria-label="任务范围">
        <button type="button" aria-pressed={!archive} onClick={() => setArchive(false)}>活跃 <small>{groups.active.length}</small></button>
        <button type="button" aria-pressed={archive} onClick={() => setArchive(true)}>已归档 <small>{groups.archived.length}</small></button>
      </div>
      {!archive && <Button size="small" disabled={busy} onClick={discuss}>新建深度讨论</Button>}
    </div>
    {notice}
    <div className="bot-tasks-list">
      {!rows.length ? <p className="bot-muted">{archive ? '暂无归档任务' : '暂无活跃任务'}</p> :
        <div className="bot-task-columns" aria-hidden>
          <span>任务名称</span><span>所属目标</span><span>工作空间</span><span>状态</span>
        </div>}
      {rows.map(job => (
        <div key={job.id} className="bot-task">
          <button type="button" className="bot-task-name" onClick={() => open(job)}><TaskName job={job} /></button>
          <TaskGoal job={job} inspect={inspect} />
          <span className="bot-task-space" title={names[job.scope] || job.scope}>{names[job.scope] || job.scope}</span>
          <TaskState job={job} />
        </div>
      ))}
    </div>
  </>;
}

export function TaskHeading({ job, back, inspect, info }: {
  job?: Job;
  back(): void;
  inspect(id: string): void;
  info(id: string): void;
}) {
  return <div className="bot-task-heading">
    <Button type="text" size="small" icon={<ArrowLeftOutlined />} aria-label="返回列表" title="返回列表" onClick={back} />
    {job && <>
      <button type="button" className="bot-task-name" title="查看任务信息" aria-label={`任务信息：${job.title}`} onClick={() => info(job.id)}>
        <TaskName job={job} />
        <InfoCircleOutlined aria-hidden />
      </button>
      <TaskState job={job} />
      <TaskGoal job={job} inspect={inspect} />
    </>}
  </div>;
}

export function TaskSource({ id }: { id: string }) {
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
      source.map(item => <p key={item.id}>{item.text}</p>))}
  </details>;
}

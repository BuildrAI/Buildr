import { taskListScrollHost } from '../taskNavigation';
import { TaskTypeBadge } from '../../../components/TaskTypeBadge';
import { useEffect, useRef, useState, type Ref } from 'react';
import { Link } from 'react-router-dom';
import { Button, Table, Tooltip } from 'antd';
import { PushpinFilled, PushpinOutlined } from '@ant-design/icons';
import type { ColumnsType } from 'antd/es/table';
import { formatDateTime, taskStatusLabel } from '../../../lib/taskLabels';
import type { TaskWorkContextResponse } from '../../../../build/generated/workbench-dto';
import type { TaskListItem } from '../hooks/useTaskList';

const TableBody = (props: React.HTMLAttributes<HTMLTableSectionElement>) => <tbody id="task-table-body" {...props} />;

export function CompactTaskTable<T extends object>({ items, columns, rowKey, activeTaskId, prefetchTaskId, onOpen, rootRef, bodyId }: {
  items: T[];
  columns: ColumnsType<T>;
  rowKey(item: T): string;
  activeTaskId?: string;
  prefetchTaskId?: string;
  onOpen(id: string): void;
  rootRef?: Ref<HTMLDivElement>;
  bodyId?: 'task-table-body';
}) {
  return <div ref={rootRef} className="resource-directory-table task-list-table">
    <Table className="task-compact-table" rowKey={rowKey} pagination={false} showHeader tableLayout="fixed"
      dataSource={items} columns={columns}
      rowClassName={item => rowKey(item) === activeTaskId ? 'task-row-current' : ''}
      onRow={item => {
        const id = rowKey(item);
        return {
          onClick: () => onOpen(id),
          'data-task-id': id,
          'aria-current': id === activeTaskId ? true : undefined,
          ...(id === prefetchTaskId ? { 'data-task-prefetch': 'true' } : {}),
        };
      }}
      components={bodyId ? { body: { wrapper: TableBody } } : undefined} />
  </div>;
}

export function taskProjectGroup(item: TaskListItem, projectNames: Record<string, string>) {
  const projects = item.record.scope.projects;
  return projects.length > 1 ? '跨项目工作' : projects.length === 1 ? (projectNames[projects[0]] || projects[0]) : '工作空间';
}

export function TaskTable({ activeTaskId, tasks, prefetchTaskId, projectNames, contexts, grouped, taskHref, projectHref, onOpen, isPinned, onPin, pending }: {
  activeTaskId?: string;
  tasks: TaskListItem[];
  prefetchTaskId?: string;
  projectNames: Record<string, string>;
  grouped: boolean;
  contexts: Record<string, TaskWorkContextResponse>;
  taskHref(taskId: string): string;
  projectHref(projectCode: string): string;
  onOpen(taskId: string): void;
  isPinned(taskId: string): boolean;
  onPin(taskId: string): void;
  pending?: string;
}) {
  const root = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  useEffect(() => {
    if (!root.current) return;
    const observer = new ResizeObserver(([entry]) => setWidth(entry.contentRect.width));
    observer.observe(root.current);
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    if (!activeTaskId || !root.current) return;
    const row = [...root.current.querySelectorAll<HTMLElement>('[data-task-id]')].find(item => item.dataset.taskId === activeTaskId);
    if (!row) return;
    const host = taskListScrollHost();
    const bounds = row.getBoundingClientRect();
    const frame = host instanceof Window ? { top: 0, bottom: window.innerHeight } : host.getBoundingClientRect();
    const tools = root.current.closest('.task-list-workspace')?.querySelector('.task-workbench-toolbar');
    const visibleTop = Math.max(frame.top, tools?.getBoundingClientRect().bottom ?? frame.top);
    const delta = bounds.top < visibleTop ? bounds.top - visibleTop : bounds.bottom > frame.bottom ? bounds.bottom - frame.bottom : 0;
    if (delta) host.scrollBy({ top: delta });
  }, [activeTaskId, tasks.length]);
  const columns: ColumnsType<TaskListItem> = [
    { title: '任务', key: 'task', render: (_value, item, index) => {
      const record = item.record;
      const group = taskProjectGroup(item, projectNames);
      const showGroup = grouped && (index === 0 || group !== taskProjectGroup(tasks[index - 1], projectNames));
      return <>
        {showGroup && <div className="task-project-group">{group}</div>}
          <div className="task-row-heading"><Link className="task-row-main" to={taskHref(record.taskId)} onClick={event => { event.stopPropagation(); if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return; event.preventDefault(); onOpen(record.taskId); }}><strong>{record.title}</strong></Link><TaskTypeBadge isParent={record.isParent} /></div>
      </>;
    } },
    ...(width >= 570 && !grouped ? [{ title: '项目', key: 'project', width: 120, ellipsis: true, render: (_value: unknown, item: TaskListItem) => {
      const projects = item.record.scope.projects;
      if (projects.length !== 1) return taskProjectGroup(item, projectNames);
      return <Link to={projectHref(projects[0])} onClick={event => event.stopPropagation()}>{projectNames[projects[0]] || projects[0]}</Link>;
    } }] : []),
    { title: '状态', key: 'status', width: 88, render: (_value, item) => {
      const openable = item.record.status === 'todo' || item.record.status === 'active';
      const attention = openable ? contexts[item.record.taskId]?.context?.attention : undefined;
      return <div className="task-compact-status"><span className={`lifecycle-badge ${item.record.status}`}>{taskStatusLabel(item.record.status)}</span>{attention?.state === 'pending' && <small className="task-attention-label">{attention.kind === 'acceptance' ? '等待验收' : attention.kind === 'question' ? '需要答复' : '等待决定'}</small>}{item.record.retrospective?.state === 'pending-decision' && <small className="task-attention-label">复盘待决定</small>}</div>;
    } },
    ...(width >= 740 ? [{ title: '更新', key: 'updated', width: 138, render: (_value: unknown, item: TaskListItem) => {
      const recorded = item.record.updatedAt, progress = contexts[item.record.taskId]?.context?.updatedAt;
      const time = progress && progress > recorded ? progress : recorded;
      return <time className="task-row-time" title={formatDateTime(time)}>{formatDateTime(time).replace(/:\d{2}$/, '')}</time>;
    } }] : []),
    { title: '', key: 'pin', width: 54, align: 'right', render: (_value, item) => <Tooltip title={isPinned(item.record.taskId) ? '取消置顶' : '置顶这项工作'}><Button type="text" size="small" loading={pending === item.record.taskId} aria-label={`${isPinned(item.record.taskId) ? '取消置顶' : '置顶'}：${item.record.title}`} icon={isPinned(item.record.taskId) ? <PushpinFilled /> : <PushpinOutlined />} onClick={event => { event.stopPropagation(); onPin(item.record.taskId); }} /></Tooltip> },
  ];
  return <CompactTaskTable rootRef={root} items={tasks} columns={columns} rowKey={item => item.record.taskId}
    activeTaskId={activeTaskId} prefetchTaskId={prefetchTaskId} onOpen={onOpen} bodyId="task-table-body" />;
}

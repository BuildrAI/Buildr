import { useContext, useEffect, useState } from 'react';
import { Alert } from 'antd';
import { Link } from 'react-router-dom';
import { api } from '../../../api';
import { WorkspaceViewActiveContext } from '../../../app/pageTabs';
import { useCindyEmbed, withCindyEmbed } from '../../../app/cindy-embed';
import { taskStatusLabel } from '../../../lib/taskLabels';

type WorkbenchTask = { id: string; title: string; status: string };

export function RelatedWorkbenchTasks({ workspaceId, taskId, refreshToken }: {
  workspaceId: string; taskId: string; refreshToken: number;
}) {
  const active = useContext(WorkspaceViewActiveContext);
  const embedded = useCindyEmbed();
  const [tasks, setTasks] = useState<WorkbenchTask[]>([]);
  const [error, setError] = useState('');
  useEffect(() => {
    if (!active) return;
    const controller = new AbortController();
    const query = new URLSearchParams({ workspaceId, taskId });
    void api('/api/v1/development-workbench/formal-task-links?' + query, {
      signal: controller.signal, headers: { 'x-buildr-session': '' },
    }).then(result => {
      if (controller.signal.aborted) return;
      setTasks((result as { tasks: WorkbenchTask[] }).tasks);
      setError('');
    }).catch(cause => {
      if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : '读取失败，请刷新任务。');
    });
    return () => controller.abort();
  }, [active, workspaceId, taskId, refreshToken]);

  if (error) return <Alert type="warning" message="关联工作台任务暂时不可用" description={error} />;
  if (!tasks.length) return null;
  return <section className="task-workbench-relations" aria-label="关联工作台任务">
    <strong>关联工作台任务</strong>
    <ul>{tasks.map(task => <li key={task.id}>
      <Link to={withCindyEmbed('/development-workbench?task=' + encodeURIComponent(task.id), embedded)}>{task.title}</Link>
      <span>{task.status === 'abandoned' ? '已取消' : taskStatusLabel(task.status)}</span>
    </li>)}</ul>
  </section>;
}

import { useCallback, useState } from 'react';
import { Alert, Button } from 'antd';
import { DownOutlined, RightOutlined } from '@ant-design/icons';
import { Link } from 'react-router-dom';
import { taskStatusLabel } from '../../../lib/taskLabels';
import { workspaceHref } from '../../../lib/labels';
import { AssociationSearch } from '../../harness-ui/ConversationAssociationPopover';
import { associationWorkspaces, searchTaskAssociations } from '../../harness-ui/conversation-association-client';
import { taskLinkKey } from '../../harness-ui/conversation-associations';
import { WorkDetailMenu } from './WorkDetailMenu';

type FormalTaskKey = { workspaceId: string; taskId: string };
export type FormalTask = FormalTaskKey & {
  workspaceName?: string;
  title?: string;
  status?: 'todo' | 'active' | 'completed' | 'abandoned';
  unavailableReason?: string;
};
export type FormalTaskChange = { addFormalTask: FormalTaskKey } | { removeFormalTask: FormalTaskKey };

export function FormalTaskSection({ readOnly, tasks = [], revision, onUpdate }: {
  readOnly?: boolean;
  tasks?: FormalTask[];
  revision: number;
  onUpdate(observed: number, change: FormalTaskChange): Promise<void>;
}) {
  const [expanded, setExpanded] = useState(false);
  const [editing, setEditing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [names, setNames] = useState<Record<string, string>>({});
  const search = useCallback(async (query: string, signal: AbortSignal) => {
    const spaces = await associationWorkspaces(signal);
    if (!signal.aborted) setNames(Object.fromEntries(spaces.map(space => [space.id, space.name])));
    return searchTaskAssociations(spaces, query, signal);
  }, []);

  async function update(change: FormalTaskChange) {
    setSaving(true);
    setError('');
    try {
      await onUpdate(revision, change);
      if ('addFormalTask' in change) setExpanded(true);
      setEditing(false);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '任务关联保存失败。');
    } finally {
      setSaving(false);
    }
  }

  return <section className="development-dock-section" aria-label="关联空间任务">
    <div className="development-section-heading">
      <h3 className="development-dock-title">
        <button type="button" className="development-disclosure-row" aria-expanded={expanded}
          onClick={() => setExpanded(value => !value)}>
          {expanded ? <DownOutlined aria-hidden /> : <RightOutlined aria-hidden />}
          <span>关联空间任务</span>
          {tasks.length > 0
            ? <span className="development-section-count">{tasks.length}</span>
            : <span className="development-section-muted">暂无</span>}
        </button>
      </h3>
      {!readOnly && <Button type="link" size="small" disabled={saving} onClick={() => {
        if (!editing) setExpanded(true);
        setEditing(value => !value);
      }}>{editing ? '收起搜索' : '关联空间任务'}</Button>}
    </div>
    {error && <Alert type="error" message={error} />}
    {expanded && (tasks.length > 0 ? <ul className="development-associations">
      {tasks.map(({ workspaceId, taskId, workspaceName, title, status, unavailableReason }) =>
        <li className="development-association-row" key={taskLinkKey({ workspaceId, taskId })} data-formal-workspace={workspaceId} data-formal-task={taskId}>
          <div className="development-association-copy">
            {unavailableReason ? <strong>{title || taskId}</strong> :
              <Link to={workspaceHref(workspaceId, '/tasks/' + encodeURIComponent(taskId))}>{title || taskId}</Link>}
            <small>{workspaceName ?? workspaceId}{unavailableReason ? ` · ${unavailableReason}` : status && ` · ${taskStatusLabel(status)}`}</small>
          </div>
          {!readOnly && <WorkDetailMenu label={`正式任务操作 ${title || taskId}`} disabled={saving} menu={{
            items: [{ key: 'remove', label: '解除关联', danger: true }],
            onClick: ({ key }) => {
              if (key === 'remove') void update({ removeFormalTask: { workspaceId, taskId } });
            },
          }} />}
        </li>)}
    </ul> : !editing && <p className="development-material-meta">暂无关联空间任务</p>)}
    {!readOnly && editing && <AssociationSearch kind="task" names={names} selected={new Set(tasks.map(taskLinkKey))}
      search={search} saving={saving} onAdd={item => void update({ addFormalTask: { workspaceId: item.workspaceId, taskId: item.id } })} />}
  </section>;
}

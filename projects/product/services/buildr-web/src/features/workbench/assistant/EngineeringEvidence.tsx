import { ArrowUpOutlined } from '@ant-design/icons';
import { Link } from 'react-router-dom';
import { workspaceHref } from '../../../lib/labels';
import type { Job } from './api';

// The linked workspace owns the live evidence, not the active conversation's workspace.
export function EngineeringEvidence({ links, names, onOpen }: {
  links: Job['links'];
  names: Record<string, string>;
  onOpen(): void;
}) {
  if (!links.length) return null;
  return <section className="bot-evidence" aria-label="关联工程任务">
    <span>关联工程任务</span>
    {links.map(({ workspaceId, taskId }) => (
      <Link key={`${workspaceId}:${taskId}`} to={workspaceHref(workspaceId, `/tasks/${encodeURIComponent(taskId)}`)}
        onClick={onOpen}>
        <span>{names[workspaceId] || workspaceId} / {taskId}</span>
        <ArrowUpOutlined rotate={45} aria-hidden />
      </Link>
    ))}
  </section>;
}

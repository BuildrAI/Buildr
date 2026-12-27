import { TaskIdentifier } from './TaskHeaderMetadata';
import type { ReactNode } from 'react';
import type { TaskRecord } from '../../../../build/generated/task-dto';
import type { TaskWorkContext } from '../../../../build/generated/workbench-dto';
import { MarkdownHost } from '../../../components/MarkdownHost';
import { taskStatusLabel } from '../../../lib/taskLabels';

export function TaskIdentity({ record, actions }: { record: TaskRecord; actions: ReactNode }) {
  return <header className="task-identity">
    <div className="task-identity-name">
      <h1 id="task-detail-title" title={record.title}>{record.title}</h1>
      <TaskIdentifier record={record} />
    </div>
    <span id="task-detail-status" className={`lifecycle-badge ${record.status}`}>{taskStatusLabel(record.status)}</span>
    <div className="task-header-actions">{actions}</div>
  </header>;
}

export function TaskBriefContext({ record, context, metadata, children, onRelativeLink }: {
  record: TaskRecord; context?: TaskWorkContext | null; metadata: ReactNode; children: ReactNode; onRelativeLink(href: string): void;
}) {
  return <section className="task-brief-context" aria-label="任务概况">
    {record.result?.summary && <p><strong>交付结果</strong>{record.result.summary}</p>}
    {context?.progress && <p><strong>最近进展</strong>{context.progress}</p>}
    {!record.result && context?.nextStep && <p><strong>下一步</strong>{context.nextStep}</p>}
    {metadata}
    {children}
    <div id="task-detail-intent" className="task-intent-markdown"><MarkdownHost markdown={record.intent} options={{ allowRelativeLinks: true, onRelativeLinkClick: onRelativeLink }} /></div>
  </section>;
}

import { ArrowRightOutlined, BulbOutlined, CheckOutlined, CloseOutlined } from '@ant-design/icons';
import { Button } from 'antd';
import type { Job } from './api';
import { discussionHeaderState } from './assistant-view-state';
import { useBot } from './BotPicker';
import { DiscussionActions } from './DiscussionActions';
import type { DiscussionEntry } from './DiscussionDialog';
import { TaskGoal } from './TaskSessions';

export function DiscussionHeader({ job, starting, busy, handoffPending, start, inspect, archived, close }: {
  job?: Job;
  starting: boolean;
  busy: boolean;
  handoffPending?: boolean;
  start(entry: DiscussionEntry): void;
  inspect(goal: string): void;
  archived(id: string): void;
  close(): void;
}) {
  const bot = useBot();
  const { status, showGoal, canHandoff } = discussionHeaderState(job);
  return <header className="bot-discussion-bar">
    <span className="bot-discussion-mark" title="深度讨论"><BulbOutlined aria-hidden /></span>
    <div className="bot-discussion-subject">
      <div className="bot-discussion-title">
        <h2 title={job?.title}>{starting ? '新建讨论' : job?.title || '深度讨论'}</h2>
        {status && <span className="bot-discussion-status" data-handed-off={!!job?.discussion?.handedOff && !job.archived}>
          {job?.discussion?.handedOff && !job.archived && <CheckOutlined aria-hidden />}{status}
        </span>}
      </div>
      {job && showGoal && <TaskGoal job={job} inspect={inspect} />}
    </div>
    <div className="bot-discussion-tools">
      {job && canHandoff && <Button className="bot-discussion-handoff" type="primary" size="small"
        aria-label="交给助手执行" title="交给助手执行" disabled={busy || handoffPending}
        onClick={() => start({action:'handoff', job})}>
        <span className="bot-handoff-full">交给助手执行</span><span className="bot-handoff-short">交办</span>
        <ArrowRightOutlined aria-hidden />
      </Button>}
      {job && <DiscussionActions key={job.id} client={bot} item={job} job={job} busy={busy}
        offsetY={showGoal ? 24 : undefined} start={start} archived={() => archived(job.id)} />}
      <Button type="text" size="small" className="bot-discussion-close" title="返回主聊 (Esc)"
        aria-label="返回主聊" icon={<CloseOutlined />} onClick={close} />
    </div>
  </header>;
}

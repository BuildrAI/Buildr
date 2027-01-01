import { ArrowRightOutlined, BulbOutlined, CloseOutlined } from '@ant-design/icons';
import { HandoffStatus } from './DiscussionLabel';
import { Button } from 'antd';
import type { Job } from './api';
import { discussionHeaderState } from './assistant-view-state';
import { useBot } from './BotPicker';
import { useDiscussionArchive } from './DiscussionActions';
import { discussionKey } from './operations';
import type { DiscussionEntry } from './DiscussionDialog';
import { TaskGoal } from './TaskSessions';

export function DiscussionHeader({ job, starting, busy, handoffPending, start, inspect, archived, close, task }: {
  job?: Job;
  starting: boolean;
  busy: boolean;
  handoffPending?: boolean;
  start(entry: DiscussionEntry): void;
  inspect(goal: string): void;
  archived(id: string): void;
  task?: boolean;
  close?: () => void;
}) {
  const { archive, saving, pending } = useDiscussionArchive(useBot(), archived);
  const state = discussionHeaderState(job);
  const locked = busy || saving || handoffPending || (job && pending.includes(discussionKey('archive', job.id)));
  const end = job && state.archive !== 'hidden' && <Button className="bot-discussion-archive" type="text" size="small"
        title="结束讨论" autoInsertSpace={false} disabled={locked || state.archive !== 'ready'}
        onClick={() => void archive(job)}>结束讨论</Button>;
  const handoff = job && state.handoff !== 'hidden' && <Button className="bot-discussion-handoff" type="primary" size="small"
        disabled={locked || state.handoff !== 'ready'} onClick={() => start({action:'handoff', job})}>
        给助手执行<ArrowRightOutlined aria-hidden />
      </Button>;
  if (task) return end || handoff ? <div className="bot-task-discussion-tools">{end}{handoff}</div> : null;
  return <header className="bot-discussion-bar">
    <span className="bot-discussion-mark" title="深度讨论"><BulbOutlined aria-hidden /></span>
    <div className="bot-discussion-subject">
      <h2 title={job?.title}>{starting ? '新建讨论' : job?.title || '深度讨论'}</h2>
      {state.status && <span className="bot-discussion-status" data-handed-off={!!job?.discussion?.handedOff && !job.archived}>
        {job?.discussion?.handedOff ? <>{job.archived && '已归档 · '}<HandoffStatus /></> : state.status}
      </span>}
      {end}
      {job && state.showGoal && <TaskGoal job={job} inspect={inspect} tooltip />}
    </div>
    <div className="bot-discussion-tools">
      {handoff}
      <Button type="text" size="small" className="bot-discussion-close" title="返回主聊 (Esc)"
        aria-label="返回主聊" icon={<CloseOutlined />} onClick={close} />
    </div>
  </header>;
}

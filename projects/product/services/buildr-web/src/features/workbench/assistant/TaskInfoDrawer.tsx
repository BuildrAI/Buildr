import { DownOutlined } from '@ant-design/icons';
import { Alert, Button, Drawer, Dropdown, type MenuProps } from 'antd';
import { confirmModal } from '../../../lib/confirm';
import { WorkbenchMarkdown } from '../components/WorkbenchMarkdown';
import type { Job } from './api';
import { taskInfoActions, taskNote } from './assistant-view-state';
import { EngineeringEvidence } from './EngineeringEvidence';
import { TaskSource } from './TaskSessions';

type Actions = {
  busy: boolean;
  onContinue(job: Job): void;
  onDiscuss(job: Job): void;
  control(job: Job, action: 'pause' | 'resume' | 'recheck' | 'archive' | 'cancel'): Promise<void>;
};

function controls(job: Job, { busy, onContinue, onDiscuss, control }: Actions) {
  const actions = taskInfoActions(job);
  if (!actions.manage) {
    return actions.archive ? <Button disabled={busy} onClick={() => control(job, 'archive')}>归档记录</Button> : null;
  }
  const items: MenuProps['items'] = [
    { key: 'discussion', label: '深入讨论', onClick: () => onDiscuss(job) },
  ];
  if (actions.pause) items.push({
    key: 'pause', label: '暂停跟进（不停止执行）', onClick: () => control(job, 'pause'),
  });
  if (actions.archive) items.push({ key: 'archive', label: '归档记录', onClick: () => control(job, 'archive') });
  if (actions.cancel) items.push({ type: 'divider' }, {
    key: 'cancel', danger: true, label: '取消任务', onClick: async () => {
      if (await confirmModal({
        title: '取消此任务？',
        content: `将停止「${job.title}」执行对话的全部运行与排队输入。`,
        okText: '确认取消', okButtonProps: { danger: true }, cancelText: '返回',
      })) await control(job, 'cancel');
    },
  });
  return <div className="bot-task-controls">
    {actions.recheck && <Button disabled={busy} onClick={async () => {
      if (await confirmModal({
        title: '重新复核原回执？',
        content: '助手会核对已有成果，必要时仅在原对话、原授权内补办。',
        okText: '确认复核', cancelText: '取消',
      })) await control(job, 'recheck');
    }}>重新复核</Button>}
    {actions.resume && <Button disabled={busy} onClick={() => control(job, 'resume')}>继续跟进</Button>}
    {actions.continueInChat && <Button disabled={busy} title="将主聊的下一条要求指定给此任务"
      onClick={() => onContinue(job)}>在主聊续办</Button>}
    {items.length === 1 ? <Button disabled={busy} onClick={() => onDiscuss(job)}>深入讨论</Button> :
      <Dropdown disabled={busy} trigger={['click']} menu={{ items }}>
        <Button disabled={busy}>更多操作<DownOutlined aria-hidden /></Button>
      </Dropdown>}
  </div>;
}

export function TaskInfoDrawer({ job, names, config, issue, onClose, ...actions }: Actions & {
  job?: Job;
  names: Record<string, string>;
  config?: string;
  issue: string;
  onClose(): void;
}) {
  const note = job?.conversation && taskNote(job);
  return <Drawer title="任务信息" open={!!job} width="min(400px, 100vw)" onClose={onClose}
    footer={job && controls(job, actions)}>
    {job && <div className="bot-detail" key={job.id}>
      {issue && <Alert type="warning" message={issue} />}
      {job.executionCompleted && !job.archived && (
        <Alert type="warning" showIcon message="原执行已完成，后续仍需核对。" />
      )}
      {note && <details>
        <summary>{job.cancelled ? '取消说明' : '状态说明'}</summary>
        <WorkbenchMarkdown text={note} />
      </details>}
      <div className="bot-task-workspace"><span>工作空间</span><span>{names[job.scope] || job.scope}</span></div>
      {!job.discussion && job.sources?.length !== 0 && <TaskSource id={job.id} />}
      {config && <details>
        <summary>任务配置</summary>
        <p>{config}</p>
      </details>}
      <EngineeringEvidence links={job.links} names={names} onOpen={onClose} />
    </div>}
  </Drawer>;
}

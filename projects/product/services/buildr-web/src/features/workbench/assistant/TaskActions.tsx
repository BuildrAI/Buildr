import { MoreOutlined } from '@ant-design/icons';
import { Alert, Button, Dropdown, type MenuProps } from 'antd';
import { confirmModal } from '../../../lib/confirm';
import type { Job } from './api';
import { hasReviewReply, taskActions, taskNote } from './assistant-view-state';

export type TaskControls = {
  busy: boolean;
  control(job: Job, action: 'pause' | 'resume' | 'recheck' | 'archive' | 'cancel'): Promise<void>;
};

export function TaskMenu({ job, busy, control, locate }: TaskControls & { job: Job; locate(id: string): void }) {
  const actions = taskActions(job);
  const items: MenuProps['items'] = [];
  const sources = job.discussion ? [] : job.sources ?? [];
  if (sources.length === 1) items.push({ key: 'source', label: '定位原始要求', onClick: () => locate(sources[0]) });
  if (sources.length > 1) items.push({ key: 'sources', label: '定位原始要求', children: sources.map((id, index) => ({
    key: `source-${index}`, label: index ? `第 ${index + 1} 次要求` : '首次要求', onClick: () => locate(id),
  })) });
  if (actions.pause) items.push({ key: 'pause', label: '暂停自动跟进（不停止执行）', onClick: () => control(job, 'pause') });
  if (actions.archive) items.push({ key: 'archive', label: '归档记录', onClick: () => control(job, 'archive') });
  if (actions.cancel) items.push({
    key: 'cancel', danger: true, label: '取消任务', onClick: async () => {
      if (await confirmModal({
        title: '取消此任务？',
        content: `将停止「${job.title}」的全部运行与排队输入。`,
        okText: '确认取消', okButtonProps: { danger: true }, cancelText: '返回',
      })) await control(job, 'cancel');
    },
  });
  if (!items.length) return null;
  return <Dropdown disabled={busy} trigger={['click']} menu={{ items }}>
    <Button type="text" size="small" icon={<MoreOutlined />} aria-label={`任务操作：${job.title}`} />
  </Dropdown>;
}

export function TaskNotice({ job, busy, control }: TaskControls & { job: Job }) {
  const actions = taskActions(job);
  const note = job.conversation && taskNote(job);
  const paused = job.paused && !job.archived && !job.cancelled && !job.stopping;
  const completed = job.executionCompleted && !job.archived;
  if (!note && !paused && !completed && !actions.recheck) return null;
  return <Alert className="bot-task-notice" type={paused || hasReviewReply(job) ? 'info' : 'warning'} showIcon
    message={<>
      {paused && <div>已暂停助手跟进，原执行可能仍在进行。</div>}
      {completed && !note && <div>原执行已完成，后续仍需核对。</div>}
      {note || (!paused && !completed && '任务需核对')}
    </>}
    action={<>
    {actions.recheck && <Button disabled={busy} onClick={async () => {
      if (await confirmModal({
        title: '重新复核原回执？',
        content: '助手会核对已有成果，必要时仅在原对话、原授权内补办。',
        okText: '确认复核', cancelText: '取消',
      })) await control(job, 'recheck');
    }}>重新复核</Button>}
    {actions.resume && <Button disabled={busy} onClick={() => control(job, 'resume')}>继续跟进</Button>}
    </>} />;
}

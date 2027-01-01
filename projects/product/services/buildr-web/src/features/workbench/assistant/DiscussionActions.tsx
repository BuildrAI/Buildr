import { EllipsisOutlined } from '@ant-design/icons';
import { App, Button, Dropdown } from 'antd';
import { useState, useSyncExternalStore } from 'react';
import { type assistantClient, type Job, PendingOperation, problem } from './api';
import { discussionActions } from './assistant-view-state';
import type { DiscussionEntry } from './DiscussionDialog';
import { discussionKey } from './operations';

type Client = ReturnType<typeof assistantClient>;

export function useDiscussionArchive(client: Client, archived: (id: string) => void) {
  const { message } = App.useApp();
  const [saving, save] = useState(false);
  const pending = useSyncExternalStore(client.operations.subscribe, client.operations.snapshot);
  async function archive(target: Job) {
    save(true);
    try {
      await client.post('control', { action: 'archive', id: target.id, version: target.version }, discussionKey('archive', target.id));
      archived(target.id);
    } catch (e) {
      message.warning(e instanceof PendingOperation ? '结束结果待核对，请勿重复操作。' : problem(e));
    } finally {
      save(false);
    }
  }
  return { archive, saving, pending };
}

export function DiscussionActions({ client, job, busy, start, archived, dismiss }: {
  client: Client;
  job: Job;
  busy: boolean;
  start(entry: DiscussionEntry): void;
  archived(): void;
  dismiss?(): void;
}) {
  const { archive, saving, pending } = useDiscussionArchive(client, archived);
  const [open, setOpen] = useState(false);
  const items = discussionActions(job).map(({key, label}) => ({
    key, label, disabled: busy || saving || pending.includes(discussionKey(key, job.id)),
    onClick: () => {
      setOpen(false);
      dismiss?.();
      if (key === 'archive') void archive(job);
      else start({action:key, job:{id:job.id, version:job.version, title:job.title}});
    },
  }));
  if (!items.length) return null;
  return <Dropdown trigger={['click']} placement="bottomRight" open={open} onOpenChange={setOpen}
    menu={{className:'bot-discussion-actions', onClick:({domEvent}) => domEvent.stopPropagation(),
      items,
    }}>
    <Button className="bot-discussion-more" type="text" size="small" disabled={busy || saving}
      aria-label={`更多讨论操作：${job.title}`} title="更多讨论操作" aria-expanded={open} icon={<EllipsisOutlined />}
      onClick={event => event.stopPropagation()} onKeyDown={event => event.stopPropagation()} />
  </Dropdown>;
}

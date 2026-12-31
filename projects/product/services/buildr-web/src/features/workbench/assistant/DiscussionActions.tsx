import { EllipsisOutlined } from '@ant-design/icons';
import { App, Button, Dropdown } from 'antd';
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { type assistantClient, type Job, type State, PendingOperation, problem } from './api';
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
      message.warning(e instanceof PendingOperation ? '归档结果待核对，请勿重复操作。' : problem(e));
    } finally {
      save(false);
    }
  }
  return { archive, saving, pending };
}

// The directory omits control state. Resolve inactive rows on demand,
// through their own instance, without switching the current conversation.
export function DiscussionActions({ client, item, job, busy, start, archived, dismiss }: {
  client: Client;
  item: { id: string; title: string };
  job?: Job;
  busy: boolean;
  start(entry: DiscussionEntry): void;
  archived(): void;
  dismiss?(): void;
}) {
  const { archive, saving, pending } = useDiscussionArchive(client, archived);
  const [open, setOpen] = useState(false);
  const [resolved, setResolved] = useState<Job>();
  const [error, fail] = useState('');
  const request = useRef<AbortController | undefined>(undefined);
  useEffect(() => () => request.current?.abort(), []);
  const current = job ?? resolved;
  function toggle(next: boolean) {
    request.current?.abort();
    setOpen(next);
    setResolved(undefined);
    fail('');
    if (!next || job) return;
    const controller = request.current = new AbortController();
    void client.get<State>('assistant/state', AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]))
      .then(state => {
        if (controller.signal.aborted) return;
        const match = state.jobs.find(j => j.id === item.id && j.discussion && !j.archived && !j.cancelled);
        if (match) setResolved(match);
        else fail('讨论已变化，请刷新');
      }).catch(() => { if (!controller.signal.aborted) fail('无法核对讨论，请重试'); });
  }
  const items = current && discussionActions(current).map(({key, label}) => ({
    key, label, disabled: busy || saving || pending.includes(discussionKey(key, current.id)),
    onClick: () => {
      toggle(false);
      dismiss?.();
      if (key === 'archive') void archive(current);
      else start({action:key, job:{id:current.id, version:current.version, title:current.title}});
    },
  }));
  if (job && !items?.length) return null;
  return <Dropdown trigger={['click']} placement="bottomRight" open={open} onOpenChange={toggle}
    menu={{className:'bot-discussion-actions', onClick:({domEvent}) => domEvent.stopPropagation(),
      items: items?.length ? items : [{key:'status', disabled:true, label:error || (current ? '暂无可用操作' : '正在读取…')}],
    }}>
    <Button className="bot-discussion-more" type="text" size="small" disabled={busy || saving}
      aria-label={`更多讨论操作：${item.title}`} title="更多讨论操作" aria-expanded={open} icon={<EllipsisOutlined />}
      onClick={event => event.stopPropagation()} onKeyDown={event => event.stopPropagation()} />
  </Dropdown>;
}

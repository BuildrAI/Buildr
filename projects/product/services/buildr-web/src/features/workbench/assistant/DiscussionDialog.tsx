import { useState } from 'react';
import { Alert, Input, Modal } from 'antd';
import type { Job } from './api';

export type DiscussionEntry = { action: 'ask' | 'handoff'; job: Pick<Job, 'id' | 'title' | 'version'>; initial?: string };

const labels = {
  ask: ['引用讨论', '在主聊提问', '想了解这场讨论的哪些内容？'],
  handoff: ['交给助手执行', '交办并返回主聊', '说明本次要实施的方案和范围…'],
};

export function DiscussionDialog({ entry, busy, blocked, error, close, submit }: {
  entry: DiscussionEntry; busy: boolean; blocked?: boolean; error: string;
  close(): void; submit(text: string): void;
}) {
  const [title, action, placeholder] = labels[entry.action];
  const [text, edit] = useState(entry.initial ?? '');
  const source = entry.job.title;
  const handoff = entry.action === 'handoff';
  const canSubmit = !busy && !blocked && !!text.trim();
  const confirm = () => {
    if (canSubmit) submit(text);
  };
  return <Modal open centered={handoff} title={title} onCancel={close} closable={!busy} maskClosable={!busy}
    cancelText="取消" cancelButtonProps={{disabled: busy}} confirmLoading={busy} keyboard={!busy}
    okText={action} okButtonProps={{disabled: !canSubmit}}
    onOk={confirm}>
    <div className="bot-discussion-form">
      {source && <div className="bot-discussion-reference">{source.slice(0, 220)}{source.length > 220 ? '…' : ''}</div>}
      <Input.TextArea autoFocus value={text} aria-label={placeholder} onChange={e => edit(e.target.value)}
        onKeyDown={e => {
          if (!handoff || e.key !== 'Enter' || e.shiftKey || e.altKey || e.ctrlKey || e.metaKey) return;
          if (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return;
          e.preventDefault();
          if (!e.repeat) confirm();
        }}
        disabled={busy} autoSize={{minRows: 3, maxRows: 9}} placeholder={placeholder} />
      <small>{handoff ? '助手会结合讨论安排执行，在主聊反馈进展。请明确最终要求，讨论历史不代表授权。'
        : '只查询讨论，不执行。问题和答复会保留在主聊。'}</small>
      {error && <Alert type="warning" message={error} />}
    </div>
  </Modal>;
}

import { useState } from 'react';
import { Alert, Input, Modal } from 'antd';
import type { Job } from './api';

export type DiscussionEntry = { action: 'ask' | 'continue' | 'handoff'; job: Job; initial?: string };

const labels = {
  continue: ['继续讨论', '带着问题继续讨论', '继续上次的讨论…'],
  ask: ['引用讨论', '在主聊提问', '想了解这场讨论的哪些内容？'],
  handoff: ['交给助手执行', '交办并返回主聊', '说明本次要实施的方案和范围…'],
};

export function DiscussionDialog({ entry, busy, error, close, submit }: {
  entry: DiscussionEntry; busy: boolean; error: string;
  close(): void; submit(text: string): void;
}) {
  const [title, action, placeholder] = labels[entry.action];
  const [text, edit] = useState(entry.initial ?? '');
  const source = entry.job.title;
  return <Modal open title={title} onCancel={close} closable={!busy} maskClosable={!busy}
    cancelText="取消" cancelButtonProps={{disabled: busy}} confirmLoading={busy} keyboard={!busy}
    okText={action} okButtonProps={{disabled: !text.trim()}}
    onOk={() => submit(text)}>
    <div className="bot-discussion-form">
      {source && <div className="bot-discussion-reference">{source.slice(0, 220)}{source.length > 220 ? '…' : ''}</div>}
      <Input.TextArea autoFocus value={text} aria-label={placeholder} onChange={e => edit(e.target.value)}
        disabled={busy} autoSize={{minRows: 3, maxRows: 9}} placeholder={placeholder} />
      <small>{entry.action === 'handoff' ? '助手会结合讨论安排执行，在主聊反馈进展。请明确最终要求，讨论历史不代表授权。'
        : entry.action === 'ask' ? '只查询讨论，不执行。问题和答复会保留在主聊。'
        : '只在这场讨论中交流，不逐轮同步到主聊。确定方案后再交给助手执行。'}</small>
      {error && <Alert type="warning" message={error} />}
    </div>
  </Modal>;
}

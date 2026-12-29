import { useState } from 'react';
import { Alert, Input, Modal, Select } from 'antd';
import type { Job, Message, Workspace } from './api';

export type DiscussionEntry =
  | { action: 'open'; source?: Message; goal?: string; workspace?: string; initial?: string }
  | { action: 'ask' | 'continue' | 'handoff'; job: Job; initial?: string };

const labels = {
  open: ['深度讨论', '开始讨论', '想深入了解什么？'],
  continue: ['继续讨论', '带着问题继续讨论', '继续上次的讨论…'],
  ask: ['引用讨论', '在主聊提问', '想了解这场讨论的哪些内容？'],
  handoff: ['交给助手执行', '交办并返回主聊', '说明本次要实施的方案和范围…'],
};

export function DiscussionDialog({ entry, workspaces, busy, error, close, submit }: {
  entry: DiscussionEntry; workspaces: Workspace[]; busy: boolean; error: string;
  close(): void; submit(text: string, workspace: string): void;
}) {
  const [title, action, placeholder] = labels[entry.action];
  const [text, edit] = useState(entry.initial ?? '');
  const [workspace, select] = useState(entry.action === 'open' && entry.workspace ||
    (workspaces.length === 1 ? workspaces[0]!.id : ''));
  const opening = entry.action === 'open';
  const source = opening ? entry.source?.text : entry.job.title;
  return <Modal open title={title} onCancel={close} closable={!busy} maskClosable={!busy}
    cancelText="取消" cancelButtonProps={{disabled: busy}} confirmLoading={busy} keyboard={!busy}
    okText={action} okButtonProps={{disabled: !text.trim() || (opening && !workspace)}}
    onOk={() => submit(text, workspace)}>
    <div className="bot-discussion-form">
      {source && <div className="bot-discussion-reference">{source.slice(0, 220)}{source.length > 220 ? '…' : ''}</div>}
      {opening && <Select aria-label="讨论工作空间" placeholder="选择讨论工作空间" showSearch optionFilterProp="label"
        value={workspace || undefined} onChange={select} disabled={busy}
        options={workspaces.map(w => ({value: w.id, label: w.name}))} />}
      <Input.TextArea autoFocus value={text} aria-label={placeholder} onChange={e => edit(e.target.value)}
        disabled={busy} autoSize={{minRows: 3, maxRows: 9}} placeholder={placeholder} />
      <small>{entry.action === 'handoff' ? '助手会结合讨论安排执行，在主聊反馈进展。请明确最终要求，讨论历史不代表授权。'
        : entry.action === 'ask' ? '只查询讨论，不执行。问题和答复会保留在主聊。'
        : '只在这场讨论中交流，不逐轮同步到主聊。确定方案后再交给助手执行。'}</small>
      {error && <Alert type="warning" message={error} />}
    </div>
  </Modal>;
}

import { BulbOutlined, PlusOutlined } from '@ant-design/icons';
import './discussion-label.css';

export function DiscussionLabel({ title, handedOff }: { title?: string; handedOff?: boolean }) {
  const Icon = title === undefined ? PlusOutlined : BulbOutlined;
  return <span className="bot-discussion-label" data-new={title === undefined || undefined}>
    <Icon aria-hidden />
    <span className="bot-discussion-label-text" title={title}>{title ?? '新建讨论'}</span>
    {handedOff && <HandoffIcon />}
  </span>;
}

export function HandoffIcon() {
  return <span className="bot-discussion-sent" role="img" aria-label="已交办" title="已交给助手执行">
      <svg viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
        <path d="M14.7 1.3a.8.8 0 0 0-.86-.17L1.62 6.06a.8.8 0 0 0 .04 1.5l4.52 1.52 5.51-4.77-4.77 5.51 1.52 4.52a.8.8 0 0 0 1.5.04l4.93-12.22a.8.8 0 0 0-.17-.86Z" />
      </svg>
    </span>;
}

export function HandoffStatus() {
  return <span className="bot-handoff-status"><HandoffIcon />已交办</span>;
}

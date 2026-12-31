import { BulbOutlined, PlusOutlined, SendOutlined } from '@ant-design/icons';
import './discussion-label.css';

export function DiscussionLabel({ title, handedOff }: { title?: string; handedOff?: boolean }) {
  const Icon = title === undefined ? PlusOutlined : BulbOutlined;
  return <span className="bot-discussion-label" data-new={title === undefined || undefined}>
    <Icon aria-hidden />
    <span className="bot-discussion-label-text" title={title}>{title ?? '新建讨论'}</span>
    {handedOff && <SendOutlined className="bot-discussion-sent" aria-label="已交办" title="已交给助手执行" />}
  </span>;
}

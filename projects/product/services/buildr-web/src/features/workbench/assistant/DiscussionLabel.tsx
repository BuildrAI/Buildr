import { CommentOutlined, PlusOutlined } from '@ant-design/icons';
import './discussion-label.css';

export function DiscussionLabel({ title }: { title?: string }) {
  const Icon = title === undefined ? PlusOutlined : CommentOutlined;
  return <span className="bot-discussion-label" data-new={title === undefined || undefined}>
    <Icon aria-hidden />
    <span title={title}>{title ?? '新建讨论'}</span>
  </span>;
}

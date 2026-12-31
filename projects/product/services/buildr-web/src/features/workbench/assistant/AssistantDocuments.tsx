import { RightOutlined } from '@ant-design/icons';
import { Tooltip } from 'antd';
import type { Message } from './api';

export function DocumentCard({ title, onClick }: { title: string; onClick: () => void }) {
  return (
    <Tooltip title={title} trigger={['hover', 'focus']} mouseEnterDelay={0.35}>
      <button type="button" className="bot-artifact bot-document" aria-label={title} onClick={onClick}>
        <svg className="bot-document-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor"
          strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M12 6C9 4 5.5 4 2 5v14c3.5-1 7-1 10 1 3-2 6.5-2 10-1V5c-3.5-1-7-1-10 1Zm0 0v14" />
          <path d="M5 9q2-.5 4 .3M15 9.3q2-.8 4-.3M5 12.5q2-.5 4 .3" />
        </svg>
        <span className="bot-artifact-info">{title}</span>
        <RightOutlined className="bot-document-arrow" aria-hidden="true" />
      </button>
    </Tooltip>
  );
}

export function DiscussionSummary({ event, open }: {
  event: Message;
  open: (message: string, title: string) => void;
}) {
  const handoff = event.discussionHandoff;
  if (event.role !== 'user' || !handoff) return null;
  const { title, truncated, summary, hasPreview } = handoff;
  // Processing also covers dispatch, which can continue after the answer arrived.
  const waiting = !summary && !!event.processing && !event.answered;
  const documentTitle = '讨论方案（末轮原文）';
  return (
    <section className="bot-discussion-summary" aria-label="深度讨论摘要">
      <small>{waiting ? '正在整理摘要' : '深度讨论摘要'}{truncated && ' · 仅依据部分讨论内容'}</small>
      <div className="bot-summary-body" aria-busy={waiting}>
        {summary || waiting ? <>
          <p><strong>背景</strong>{summary?.background ?? <span aria-hidden="true" />}</p>
          <p><strong>方案</strong>{summary?.plan ?? <span aria-hidden="true" />}</p>
        </> : <p><strong>讨论主题</strong>{title}</p>}
      </div>
      {hasPreview && (
        <div className="bot-materials">
          <DocumentCard title={documentTitle} onClick={() => open(event.id, documentTitle)} />
        </div>
      )}
    </section>
  );
}

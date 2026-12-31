import { DatabaseOutlined } from '@ant-design/icons';
import { Popover, Progress } from 'antd';
import type { ReactNode } from 'react';
import './usage-footer.css';

type Props = {
  cacheLabel: string;
  cacheDetails: ReactNode;
  contextPercent?: number;
  contextDetails?: ReactNode;
  onInspect?: () => void;
};

export function UsageFooter({ cacheLabel, cacheDetails, contextPercent, contextDetails, onInspect }: Props) {
  const warning = contextPercent !== undefined && contextPercent >= 90;
  const label = contextPercent === undefined ? '—' : `${contextPercent}%`;
  const inspect = (open: boolean) => { if (open) onInspect?.(); };
  return <div className="ac-usage-footer" role="group" aria-label="会话用量">
    <Popover placement="top" trigger="click" content={cacheDetails} onOpenChange={inspect}>
      <button type="button" aria-label={`缓存命中率 ${cacheLabel}`}>
        <DatabaseOutlined aria-hidden />缓存命中 {cacheLabel}
      </button>
    </Popover>
    {contextDetails !== undefined && <Popover placement="top" trigger="click" content={contextDetails} onOpenChange={inspect}>
      <button type="button" aria-label={`上下文用量 ${label}`} data-warning={warning || undefined}>
        <Progress aria-hidden type="circle" size={13} strokeWidth={15} strokeColor="currentColor" percent={contextPercent ?? 0} showInfo={false} />
        上下文 {label}
      </button>
    </Popover>}
  </div>;
}

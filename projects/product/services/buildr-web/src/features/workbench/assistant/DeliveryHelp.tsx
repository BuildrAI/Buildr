import { QuestionCircleOutlined } from '@ant-design/icons';
import { Button, Popover, Tooltip } from 'antd';
import type { ReactElement } from 'react';

const explanation = '待交付表示本轮推进要求已达成，可以追加工作，不代表验收、发布或归档。空间发布技能回传结果后自动核对。也可直接告诉助手哪些目标已上线，由助手调用空间技能只读核查，满足全部条件才标为已完成，并安全归档关联讨论和执行会话。共享或明确保留的会话不会自动归档。';

export function DeliveryHelp() {
  return <Popover title="交付与自动归档" placement="bottomRight" trigger={['hover', 'focus', 'click']}
    content={<div style={{ maxWidth: 256 }}>{explanation}</div>}>
    <Button size="small" type="text" aria-label="交付与自动归档说明" icon={<QuestionCircleOutlined />} />
  </Popover>;
}

export function DeliveryHint({ children }: { children: ReactElement }) {
  return <Tooltip title={explanation} trigger={['hover', 'focus']}>{children}</Tooltip>;
}

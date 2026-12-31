import { QuestionCircleOutlined } from '@ant-design/icons';
import { Button, Popover, Tooltip } from 'antd';
import type { ReactElement } from 'react';

const explanation = '待交付表示本轮推进要求已达成，可以追加工作，不代表验收、发布或归档。交付条件满足即可完成。普通会话静置满 24 小时后复核归档，明确保留的现场不自动归档。';

export function DeliveryHelp() {
  return <Popover title="交付与自动归档" placement="bottomRight" trigger={['hover', 'focus', 'click']}
    content={<div style={{ maxWidth: 256 }}>{explanation}</div>}>
    <Button size="small" type="text" aria-label="交付与自动归档说明" icon={<QuestionCircleOutlined />} />
  </Popover>;
}

export function DeliveryHint({ children }: { children: ReactElement }) {
  return <Tooltip title={explanation} trigger={['hover', 'focus']}>{children}</Tooltip>;
}

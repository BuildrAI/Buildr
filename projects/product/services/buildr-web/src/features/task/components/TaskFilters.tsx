import type { ReactNode } from 'react';
import { Button, Popover } from 'antd';
import { FilterOutlined } from '@ant-design/icons';

export function TaskFilters({ open, active, content, onOpenChange }: {
  open: boolean;
  active: boolean;
  content: ReactNode;
  onOpenChange(open: boolean): void;
}) {
  return <Popover trigger="click" placement="bottomRight" arrow={false} destroyOnHidden overlayClassName="task-filter-overlay" open={open} onOpenChange={onOpenChange} content={content}>
    <Button id="task-filter-panel-toggle" type="text" aria-label="筛选任务" aria-expanded={open} className={open || active ? 'is-active' : ''} icon={<FilterOutlined />} />
  </Popover>;
}

export function TaskStatusTabs<T extends string>({ status, options, onChange, showZero = false }: {
  showZero?: boolean;
  status: T;
  options: readonly (readonly [T, string] | readonly [T, string, number | undefined])[];
  onChange(status: T): void;
}) {
  return <div className="task-state-tabs" role="tablist" aria-label="任务状态">
    {options.map(([value, label, count]) => <Button key={value} role="tab" aria-selected={status === value}
      type="text" className={status === value ? 'active' : ''} data-task-status={value}
      onClick={() => onChange(value)}>{label}{showZero || (count !== undefined && count > 0) ? <span className="task-tab-badge" aria-hidden="true">{count ?? '–'}</span> : null}</Button>)}
  </div>;
}

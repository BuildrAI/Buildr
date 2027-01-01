import { PlusOutlined } from '@ant-design/icons';
import { Button, Select } from 'antd';
import { useState } from 'react';

// The caller owns the meaning of an empty selection (ordinary or assistant workspace).
export function ConversationWorkspacePicker({ label, workspaces, value, onChange, disabled, required, onAdd, onMenuAdd }: {
  label: string;
  workspaces: readonly { id: string; name: string }[];
  value?: string;
  onChange(value?: string): void;
  disabled?: boolean;
  required?: boolean;
  onAdd?(): void;
  onMenuAdd?(): void;
}) {
  const [menuOpen, setMenuOpen] = useState(false);
  return <div className="ac-location-section">
    <strong className="ac-location-label">工作空间</strong>
    <div className="ac-location-controls">
      <Select<string> className="ac-workspace-select" classNames={{popup: {root: 'ac-panel-popup'}}}
        aria-label={label} disabled={disabled} allowClear={!required && !!value} value={value}
        placeholder={required ? '选择工作空间' : '默认工作空间'} showSearch optionFilterProp="label"
        open={onMenuAdd ? menuOpen : undefined} onOpenChange={onMenuAdd ? setMenuOpen : undefined}
        popupRender={onMenuAdd && (list => <>
          <Button type="text" block icon={<PlusOutlined aria-hidden />} disabled={disabled}
            style={{ justifyContent: 'flex-start', color: 'var(--soft-primary, #397d74)' }}
            onMouseDown={event => event.preventDefault()}
            onClick={() => { setMenuOpen(false); onMenuAdd(); }}>新增</Button>
          {list}
        </>)}
        options={workspaces.filter(item => item.id !== '@default').map(item => ({value: item.id, label: item.name}))}
        labelRender={({label}) => label ?? '工作空间不可用'} onChange={onChange} />
      {onAdd && <Button className="ac-workspace-add-btn" icon={<PlusOutlined aria-hidden />} onClick={onAdd}>添加工作空间</Button>}
    </div>
  </div>;
}

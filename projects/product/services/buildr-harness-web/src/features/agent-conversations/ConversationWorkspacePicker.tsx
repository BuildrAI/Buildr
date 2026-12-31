import { PlusOutlined } from '@ant-design/icons';
import { Button, Select } from 'antd';

// The caller owns the meaning of an empty selection (ordinary or assistant workspace).
export function ConversationWorkspacePicker({ label, workspaces, value, onChange, disabled, required, onAdd }: {
  label: string;
  workspaces: readonly { id: string; name: string }[];
  value?: string;
  onChange(value?: string): void;
  disabled?: boolean;
  required?: boolean;
  onAdd?(): void;
}) {
  return <div className="ac-location-section">
    <strong className="ac-location-label">工作空间</strong>
    <div className="ac-location-controls">
      <Select<string> className="ac-workspace-select" classNames={{popup: {root: 'ac-panel-popup'}}}
        aria-label={label} disabled={disabled} allowClear={!required && !!value} value={value}
        placeholder={required ? '选择工作空间' : '默认工作空间'} showSearch optionFilterProp="label"
        options={workspaces.filter(item => item.id !== '@default').map(item => ({value: item.id, label: item.name}))}
        labelRender={({label}) => label ?? '工作空间不可用'} onChange={onChange} />
      {onAdd && <Button className="ac-workspace-add-btn" icon={<PlusOutlined aria-hidden />} onClick={onAdd}>添加工作空间</Button>}
    </div>
  </div>;
}

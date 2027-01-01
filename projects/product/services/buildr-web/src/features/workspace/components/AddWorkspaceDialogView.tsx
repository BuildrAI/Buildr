import { Alert, Button, Input, Spin } from 'antd';
import { FolderOpenOutlined } from '@ant-design/icons';
import { ModalShell } from '../../../components/ModalShell';
import type { WorkspacePreparation } from '../api/workspace-preparation-api';
import '../../workbench/plans/plans.css';
import '../workspace-add-dialog.css';

type Props = {
  open: boolean; value: WorkspacePreparation | null; name: string; busy: boolean; error: string;
  mode: 'add' | 'prepare';
  onName(name: string): void; onChoose(): void; onConfirm(): void; onClose(): void;
};

export function AddWorkspaceDialogView({ open, value, name, busy, error, mode, onName, onChoose, onConfirm, onClose }: Props) {
  const preparing = value?.status === 'preparing';
  const failed = value?.status === 'failed';
  const keep = Boolean(value?.customizations?.length);
  const action = mode === 'add' ? '添加' : '准备';
  const canSubmit = value && name.trim() && !busy && !preparing && value.status !== 'ready';
  return <ModalShell open={open} width="min(520px, calc(100vw - 32px))" rootClassName="workspace-add-dialog"
    title={`${preparing ? '正在' : ''}${action}工作空间`} onClose={onClose}
    closeDisabled={busy} keyboard={!busy} maskClosable={!busy && !preparing}
    footer={<div className="plans-footer">
      <Button disabled={busy} onClick={onClose}>{preparing ? '后台继续' : '取消'}</Button>
      <Button id="workspace-add-confirm" type="primary" htmlType="submit" form="workspace-add-form"
        loading={preparing || (busy && !!value)} disabled={!canSubmit}>
        {preparing ? `正在${action}` : failed ? keep ? '保留当前定制并重试' : '重试' : `确认${action}`}
      </Button>
    </div>}>
    <form id="workspace-add-form" className="plans-form" onSubmit={event => {
      event.preventDefault();
      if (canSubmit) onConfirm();
    }}>
      {error && <Alert showIcon type="error" message={error} />}
      <label>名称
        <Input id="workspace-add-name" maxLength={160} placeholder="输入工作空间名称" value={name} required
          disabled={busy || preparing} onChange={event => onName(event.target.value)} />
      </label>
      <div className="workspace-add-field">
        <span className="workspace-add-label">选择文件夹</span>
        {value ? <div className="plan-summary workspace-add-directory">
          <FolderOpenOutlined />
          <div><strong>{value.name}</strong><small>{value.rootPath}</small></div>
          {!preparing && <Button type="text" size="small" disabled={busy} onClick={onChoose}>更换</Button>}
        </div> : <button type="button" id="workspace-choose-directory" className="workspace-add-picker" disabled={busy} onClick={onChoose}>
          <FolderOpenOutlined />
          <span>点击选择本机文件夹</span>
          {busy && <Spin size="small" />}
        </button>}
      </div>
      {preparing ? <div className="plan-summary workspace-add-progress" role="status">
        <Spin size="small" /><div>正在准备并加入列表。<small>关闭后会在后台继续。</small></div>
      </div> : failed ? <Alert showIcon type="warning" message={value.error || '准备尚未完成'}
        description={keep ? '发现本地定制内容。重试会保留这些定制，并继续准备。' : '已完成的内容会保留，可以直接重试。'} /> : null}
      {failed && value.details && <details className="workspace-add-details"><summary>查看详情</summary><pre>{value.details}</pre></details>}
    </form>
  </ModalShell>;
}

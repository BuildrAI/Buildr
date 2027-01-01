import { useState } from 'react';
import { Alert, Button, Popconfirm } from 'antd';
import { ModalShell } from '../../../components/ModalShell';
import type { WorkspaceRegistry } from '../api/workspace-client';
import { workspaceStatus, type WorkspaceEntry } from './WorkspacesCatalogView';

type Props = {
  entry: WorkspaceEntry;
  removing: boolean;
  readRegistry(): Promise<WorkspaceRegistry>;
  remove(entry: WorkspaceEntry, observed: WorkspaceRegistry): Promise<void>;
  edit(id: string): void;
  close(): void;
};

export function WorkspaceDetails({ entry, removing, readRegistry, remove, edit, close }: Props) {
  const [pending, confirm] = useState<WorkspaceRegistry>();
  const [reading, setReading] = useState(false);
  const [error, fail] = useState('');
  const busy = reading || removing;
  const ws = entry.workspace;
  async function requestRemoval() {
    if (busy) return;
    setReading(true);
    fail('');
    try {
      const observed = await readRegistry();
      const current = observed.workspaces.find(item => item.rootPath === entry.rootPath);
      if (!current || current.workspace?.id !== ws?.id || current.workspace?.name !== ws?.name) {
        fail('工作空间登记已变化。请关闭详情并重新核对列表。');
        return;
      }
      confirm(observed);
    } catch (reason) {
      fail(reason instanceof Error ? reason.message : '暂时无法核对登记。');
    } finally { setReading(false); }
  }
  return <ModalShell open width="min(620px, calc(100vw - 32px))" title="工作空间详情"
    sub={ws?.name || entry.rootPath} rootClassName="workspace-details-modal" closeDisabled={busy}
    keyboard={!busy} maskClosable={!busy} onClose={() => pending ? confirm(undefined) : close()}
    footer={<div className="plans-footer">
      <Popconfirm open={!!pending} title="移除工作空间？" overlayClassName="workspace-remove-dialog"
        description={<div className="wm-confirm">仅取消登记，不删除本机目录和文件。<br />{entry.rootPath}</div>}
        onOpenChange={open => { if (!open && !busy) confirm(undefined); }} okText="移除" cancelText="取消"
        okButtonProps={{ danger: true, loading: removing }} cancelButtonProps={{ disabled: removing }}
        onConfirm={async () => {
          if (!pending || busy) return;
          await remove(entry, pending);
          close();
        }}>
        <Button className="plans-footer-leading" danger type="text" disabled={busy || entry.registryScope === 'shared'} loading={reading} onClick={requestRemoval}>移除登记</Button>
      </Popconfirm>
      {entry.status === 'ready' && ws?.id ? <Button type="primary" disabled={busy} onClick={() => edit(ws.id)}>编辑工作空间</Button>
        : <Button disabled={busy} onClick={close}>关闭</Button>}
    </div>}>
    <div className="plans-form">
      <h3>{ws?.name || '不可用的工作空间'}</h3>
      <div>{workspaceStatus(entry)} · {entry.updatedAt ? `最近登记 ${new Date(entry.updatedAt).toLocaleDateString('zh-CN')}` : '本机登记'}</div>
      <div className="plan-summary">本地目录<small>{entry.rootPath}</small></div>
      <div className="plan-text">{ws?.description || '尚未填写说明'}</div>
      {entry.error && <Alert type="warning" message={entry.error.message} />}
      {entry.registryScope === 'shared' && <small>共享登记不能在预览中移除。</small>}
      {error && <Alert type="error" message={error} />}
    </div>
  </ModalShell>;
}

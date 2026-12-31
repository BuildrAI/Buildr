import { useEffect, useState } from 'react';
import { Alert, App, Button, Dropdown, Input, Skeleton, Tag } from 'antd';
import { ArrowLeftOutlined, EllipsisOutlined, FolderOutlined, PlusOutlined, RobotOutlined, SearchOutlined } from '@ant-design/icons';
import { useAppShell } from '../../../app/AppShellContext';
import type { WorkspaceResponse } from '../api/workspace-api';
import type { WorkspacePreparation } from '../api/workspace-preparation-api';
import { AddWorkspaceDialog } from '../components/AddWorkspaceDialog';
import { WorkspaceSettingsDrawer } from '../components/WorkspaceSettingsDrawer';
import type { WorkspaceEntry } from '../components/WorkspacesCatalogView';
import { useWorkspaceCatalog } from './useWorkspaceCatalog';
import './workspace-manager.css';

const noop = () => {};
type Props = {
  mode: string;
  directAdd?: boolean;
  onLeave(): void;
  onSaved(id: string, data: WorkspaceResponse): void;
};

function status(entry: WorkspaceEntry) {
  if (entry.readiness === 'preparing') return <Tag color="processing">准备中</Tag>;
  if (entry.readiness === 'failed') return <Tag color="warning">待完成</Tag>;
  if (entry.status !== 'ready') return <Tag color="error">暂不可用</Tag>;
  if (entry.readiness && entry.readiness !== 'ready') return <Tag color="warning">待准备</Tag>;
  return <Tag color="success">可用</Tag>;
}

export function WorkspaceManager({ mode, directAdd = false, onLeave, onSaved }: Props) {
  const { message: toast } = App.useApp();
  const { openAgentAction, workspaceRegistryRevision, refreshWorkspaceRegistry } = useAppShell();
  const { registry, removing, remove, refresh, refreshing, failure, message } = useWorkspaceCatalog({
    stayOnCatalog: true, onOpenWorkspace: noop, onRecoveryPrompt: noop, onPreparationStart: noop,
    workspaceRegistryRevision, onRegistryChanged: refreshWorkspaceRegistry,
  });
  const [query, setQuery] = useState('');
  const [editing, edit] = useState<string | null>(null);
  const [pending, confirm] = useState<{entry: WorkspaceEntry; observed: NonNullable<typeof registry>} | null>(null);
  const [adding, add] = useState(directAdd);
  const [progress, report] = useState<WorkspacePreparation | null>(null);
  const list = !editing && !pending && !adding;
  useEffect(() => {
    if (!list || removing) return;
    const escape = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !e.isComposing && !e.defaultPrevented && !document.querySelector('.ant-dropdown:not(.ant-dropdown-hidden)')) onLeave();
    };
    document.addEventListener('keydown', escape);
    return () => document.removeEventListener('keydown', escape);
  }, [list, removing, onLeave]);
  const entries = registry?.workspaces ?? [];
  const search = query.trim().toLowerCase();
  const rows = entries.filter(entry => [entry.workspace?.name, entry.rootPath].some(s => s?.toLowerCase().includes(search)));
  const actions = <div className="wm-tools">
    <Button type="primary" icon={<PlusOutlined />} disabled={!!removing} onClick={() => add(true)}>添加工作空间</Button>
    <Button icon={<RobotOutlined />} onClick={() => { onLeave(); openAgentAction('workspace'); }}>让智能体创建</Button>
  </div>;
  return <main className="workspace-manager" aria-label="工作空间管理">
    <div className="wm-inner">
      {list && <Button type="text" className="wm-back" icon={<ArrowLeftOutlined />} disabled={!!removing} onClick={onLeave}>
        {mode === 'agent' ? '返回智能体' : '返回工作台'}
      </Button>}
      {!editing && <div className="wm-heading"><h1>{adding ? '添加工作空间' : pending ? '移除工作空间' : '工作空间'}</h1>
        {list && !!entries.length && actions}
      </div>}
      {failure && <Alert type="error" showIcon message={failure} action={<Button disabled={refreshing} onClick={() => void refresh()}>重新读取</Button>} />}
      {editing && <WorkspaceSettingsDrawer inline open workspaceId={editing} onClose={() => edit(null)} onSaved={onSaved} />}
      <AddWorkspaceDialog inline open={adding} onClose={directAdd && progress?.status !== 'preparing' ? onLeave : () => add(false)} onProgress={report} onSettled={value => {
        refreshWorkspaceRegistry();
        if (value.status === 'ready') { setQuery(''); void toast.success(`已添加「${value.name}」`); }
      }} />
      {pending && <section className="wm-form">
        <p>从本机列表移除「{pending.entry.workspace?.name || pending.entry.rootPath}」？</p>
        <code>{pending.entry.rootPath}</code><p>仅取消登记，不删除本机目录或文件。</p>
        <div className="wm-actions"><Button disabled={!!removing} onClick={() => confirm(null)}>取消</Button>
          <Button danger type="primary" loading={!!removing} onClick={async () => {
            await remove(pending.entry, pending.observed); confirm(null);
          }}>确认移除</Button></div>
      </section>}
      {list && <>
        {message && <div role="status">{message}</div>}
        {progress && progress.status !== 'ready' && <Button onClick={() => add(true)}>{progress.status === 'preparing' ? '查看准备进度' : '继续添加'}</Button>}
        {!registry ? !failure && <Skeleton active /> : !entries.length ? <section className="wm-form wm-empty">
          <FolderOutlined /><h2>添加第一个工作空间</h2><p>选择已有文件夹，或让智能体帮你创建。</p>{actions}
        </section> : <section className="wm-form wm-list">
          <div className="wm-tools"><Input allowClear prefix={<SearchOutlined />} aria-label="搜索工作空间" placeholder="搜索名称或路径" value={query} onChange={e => setQuery(e.target.value)} />
            <span>{search ? '找到' : '共'} {rows.length} 个工作空间</span></div>
          {!rows.length && <div className="wm-empty">没有匹配的工作空间<Button type="link" onClick={() => setQuery('')}>清除搜索</Button></div>}
          {rows.map(entry => {
            const ws = entry.workspace;
            const split = Math.max(entry.rootPath.lastIndexOf('/'), entry.rootPath.lastIndexOf('\\'), 0);
            return <div className="wm-row" key={entry.rootPath}>
              <FolderOutlined /><div className="wm-info"><strong>{ws?.name || '不可用的工作空间'}</strong>
                <span>{entry.error?.message || ws?.description}</span>
                <div className="wm-path" title={entry.rootPath}><span>{entry.rootPath.slice(0, split)}</span><span>{entry.rootPath.slice(split)}</span></div>
              </div>
              {status(entry)}
              <Button type="link" disabled={!ws?.id || entry.status !== 'ready'} onClick={() => ws && edit(ws.id)}>编辑</Button>
              <Dropdown trigger={['click']} menu={{items:[{key:'remove', label:'移除登记', danger:true, disabled:refreshing, onClick:() => confirm({entry, observed:registry})}]}}>
                <Button type="text" aria-label={`更多操作：${ws?.name || entry.rootPath}`} icon={<EllipsisOutlined />} />
              </Dropdown>
            </div>;
          })}
          <footer>移除仅取消登记，不删除本机目录和文件。</footer>
        </section>}
      </>}
    </div>
  </main>;
}

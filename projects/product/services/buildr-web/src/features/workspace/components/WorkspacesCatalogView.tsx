import { useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { Alert, Button, Input } from 'antd';
import { AppstoreOutlined, EditOutlined, FolderOutlined, InfoCircleOutlined, SearchOutlined } from '@ant-design/icons';
import type { WorkspaceRegistry } from '../api/workspace-client';
import { workspaceHomePath } from '../../../lib/labels';
import '../../workbench/plans/plans.css';
import '../pages/workspace-manager.css';

export type WorkspaceEntry = WorkspaceRegistry['workspaces'][number];

export type WorkspacesCatalogViewProps = {
  entries: WorkspaceEntry[] | null;
  toolbar: ReactNode;
  description?: ReactNode;
  message?: ReactNode;
  error?: ReactNode;
  removing?: string | null;
  refreshing?: boolean;
  onDetails?(entry: WorkspaceEntry): void;
  onRemove?(entry: WorkspaceEntry): void;
  onSettings(workspaceId: string): void;
  onOpen?(entry: WorkspaceEntry): void;
  onRetry?(): void;
  emptyActions?: ReactNode;
  emptyDescription?: ReactNode;
  emptyEyebrow?: ReactNode;
  renderStatus?(entry: WorkspaceEntry): ReactNode;
  renderExtra?(entry: WorkspaceEntry): ReactNode;
};

const filters = ['全部', '可用', '准备中', '待处理'] as const;
export function workspaceStatus(entry: WorkspaceEntry) {
  if (entry.readiness === 'preparing') return '准备中';
  if (entry.readiness === 'failed') return '待完成';
  if (entry.status !== 'ready') return '暂不可用';
  if (entry.readiness && entry.readiness !== 'ready') return '待准备';
  return '可用';
}

function matches(entry: WorkspaceEntry, filter: typeof filters[number]) {
  const status = workspaceStatus(entry);
  return filter === '全部' || filter === (status === '可用' || status === '准备中' ? status : '待处理');
}

function WorkspaceLabel({ entry }: { entry: WorkspaceEntry }) {
  const description = entry.error?.message || entry.workspace?.description;
  const path = entry.rootPath;
  const split = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\'), 0);
  return <>
    <span className="plan-icon"><FolderOutlined /></span>
    <span className="wm-info">
      <span className="wm-heading">
        <strong title={entry.workspace?.name}>{entry.workspace?.name || '不可用的工作空间'}</strong>
        {description && <small title={description}>{description}</small>}
      </span>
      <small className="wm-path" title={path}><span>{path.slice(0, split)}</span><span>{path.slice(split)}</span></small>
    </span>
  </>;
}

/** The catalog enters a workspace; the management page inspects it without switching scope. */
export function WorkspacesCatalogView({
  entries, toolbar, description, message, error, removing, refreshing, onRemove, onDetails, onSettings, onOpen,
  onRetry, emptyActions, emptyDescription, emptyEyebrow, renderStatus, renderExtra,
}: WorkspacesCatalogViewProps) {
  const [filter, select] = useState<typeof filters[number]>('全部');
  const [query, search] = useState('');
  const term = query.trim().toLowerCase();
  const results = entries?.filter(entry => [entry.workspace?.name, entry.workspace?.description, entry.rootPath]
    .some(field => field?.toLowerCase().includes(term)));
  const rows = results?.filter(entry => matches(entry, filter));
  const empty = entries?.length === 0;
  return <div className="plans-list wm-list">
    <div className="plans-toolbar">
      <h2><AppstoreOutlined /> 工作空间</h2>
      <div className="plans-controls">{empty && emptyActions ? emptyActions : toolbar}</div>
    </div>
    {description && <small className="wm-hint">{description}</small>}
    {!empty && <div className="plans-filter">
      <div className="plans-status" role="group" aria-label="工作空间状态">
        {filters.map(key => <button key={key} type="button" aria-pressed={key === filter} onClick={() => select(key)}>
          {key} <small>{results?.filter(entry => matches(entry, key)).length}</small>
        </button>)}
      </div>
      <Input allowClear prefix={<SearchOutlined />} aria-label="搜索工作空间" placeholder="搜索名称、说明或路径"
        value={query} onChange={event => search(event.target.value)} />
    </div>}
    {message && <div id={onOpen ? 'workspace-global-message' : undefined} role="status">{message}</div>}
    {error && <Alert id={onOpen ? 'workspace-operation-error' : undefined} type="error" message={error} action={onRetry &&
      <Button size="small" loading={refreshing} disabled={!!removing} onClick={onRetry}>重新读取登记</Button>} />}
    <section className="plans-scroll" id={onOpen ? 'workspace-grid' : undefined} aria-label="已登记工作空间" key={`${filter}:${term}`}>
      {rows?.length ? rows.map(entry => {
        const ws = entry.workspace;
        const id = entry.status === 'ready' ? ws?.id : undefined;
        const name = ws?.name || entry.rootPath;
        const main = <WorkspaceLabel entry={entry} />;
        return <article key={entry.rootPath} className="plan-row wm-row workspace-card" data-workspace-id={ws?.id}>
          {onOpen && id ? <Link className="plan-main workspace-card-main" aria-label={`进入工作空间：${name}`}
            to={workspaceHomePath(id)} onClick={event => { event.preventDefault(); onOpen(entry); }}>{main}</Link>
            : <button type="button" className="plan-main" aria-label={`工作空间详情：${name}`}
                onClick={() => onDetails?.(entry)}>{main}</button>}
          {renderStatus ? renderStatus(entry) : <span className="plan-owner">{workspaceStatus(entry)}</span>}
          {renderExtra?.(entry)}
          <div className="plan-actions">
            <Button type="text" size="small" disabled={!id || !!removing} onClick={() => id && onSettings(id)}
              title="编辑工作空间" aria-label={onOpen ? `设置工作空间：${name}` : '编辑'}>
              <EditOutlined /><span className="wm-edit-label">编辑</span>
            </Button>
            {onOpen && onDetails && id && <Button type="text" size="small" title="工作空间详情" aria-label={`工作空间详情：${name}`}
              icon={<InfoCircleOutlined />} onClick={() => onDetails(entry)} />}
            {onRemove && <Button size="small" danger type="text" onClick={() => onRemove(entry)}>移除</Button>}
          </div>
        </article>;
      }) : (!error || entries) && <div className="plans-empty" id={empty && onOpen ? 'workspace-empty' : undefined}>
        <FolderOutlined />
        {empty && emptyEyebrow}
        <strong>{!entries ? '正在读取工作空间…' : empty ? '还没有工作空间' : '没有匹配的工作空间'}</strong>
        {empty && <span>{emptyDescription || '添加一个本机文件夹，作为你的工作空间。'}</span>}
        {!!entries?.length && <Button type="link" onClick={() => { search(''); select('全部'); }}>
          {term && filter === '全部' ? '清除搜索' : '清除筛选'}
        </Button>}
      </div>}
    </section>
  </div>;
}

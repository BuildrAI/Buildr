import { useCallback, useEffect, useId, useState, type FormEvent } from 'react';
import { Alert, App, Button, Input, Modal, Select } from 'antd';
import { DownOutlined, ExportOutlined, FileTextOutlined, FullscreenOutlined, LinkOutlined, PlusOutlined, UpOutlined } from '@ant-design/icons';
import { api } from '../../../api';
import { MarkdownReader } from '../../../components/MarkdownReader';
import { ResourceDocumentPane, type ResourceDocument } from '../../../components/ResourceDocumentPane';
import { associationWorkspaces, type AssociationWorkspace } from '../../harness-ui/conversation-association-client';

import { WorkDetailMenu } from './WorkDetailMenu';

export type WorkLink = { label: string; href: string };
type MaterialSource = { workspaceId: string; path: string };
type MaterialDetails = { label: string; description?: string };
export type WorkMaterial = MaterialDetails & { id: string; workspaceId: string; format: 'markdown' | 'sql' | 'text' };
export type WorkMaterialChange = { addLink: WorkLink }
  | { addMaterial: MaterialSource & MaterialDetails }
  | { editMaterial: MaterialDetails & { id: string } }
  | { removeMaterial: string };

type MaterialForm = {
  revision: number;
  kind: 'link' | 'local';
  materialId?: string;
  label: string;
  href: string;
  purpose: string;
  workspaceId?: string;
  path: string;
};

function legacyLinkHref(href: string): string | undefined {
  if (/[\\\s\u0000-\u001f\u007f]/u.test(href)) return;
  if (/^\/(?!\/)/u.test(href)) return href;
  try {
    const url = new URL(href);
    if (url.hostname && !url.username && !url.password && ['http:', 'https:', 'cindy:'].includes(url.protocol)) return href;
  } catch { /* A malformed legacy link can still be shown as text. */ }
}

const materialFormats = { markdown: 'Markdown', sql: 'SQL', text: '文本' };

function WorkLinkRow({ link }: { link: WorkLink }) {
  const titleId = useId();
  const metaId = useId();
  const href = legacyLinkHref(link.href);
  const source = href && /^https?:/iu.test(href) ? new URL(href).hostname : undefined;
  const copy = <>
    <LinkOutlined aria-hidden />
    <span className="development-material-copy">
      <span id={titleId} className="development-material-title">{link.label}</span>
      <span id={metaId} className="development-material-meta">
        {href ? (source ? `外链 · ${source}` : '链接') : '链接不可用'}
      </span>
    </span>
  </>;
  return <li className="development-material-row">
    {href ? <a className="development-material-target" href={href} target="_blank" rel="noreferrer"
      aria-labelledby={titleId} aria-describedby={metaId}>
      {copy}<ExportOutlined className="development-material-indicator" aria-hidden />
    </a> : <div className="development-material-target">{copy}</div>}
  </li>;
}

function LocalMaterialRow({ taskUrl, material, workspaceName, expanded, saving, onToggle, onExpand, onEdit, onRemove }: {
  taskUrl: string;
  material: WorkMaterial;
  workspaceName?: string;
  expanded: boolean;
  saving: boolean;
  onToggle(): void;
  onExpand(): void;
  onEdit(): void;
  onRemove(): void;
}) {
  const titleId = useId();
  const metaId = useId();
  const descriptionId = useId();
  return <li data-work-material={material.id}>
    <div className="development-material-row">
      <button type="button" className="development-material-target" aria-expanded={expanded}
        aria-controls={expanded ? `work-material-${material.id}` : undefined}
        aria-labelledby={titleId} aria-describedby={material.description ? `${metaId} ${descriptionId}` : metaId} onClick={onToggle}>
        <FileTextOutlined aria-hidden />
        <span className="development-material-copy">
          <span id={titleId} className="development-material-title">{material.label}</span>
          <span id={metaId} className="development-material-meta">本地{workspaceName ? ` · ${workspaceName}` : ''} · {materialFormats[material.format]}</span>
          {material.description && <span id={descriptionId} className="development-material-description">{material.description}</span>}
        </span>
        {expanded ? <UpOutlined className="development-material-indicator" aria-hidden />
          : <DownOutlined className="development-material-indicator" aria-hidden />}
      </button>
      <WorkDetailMenu label={`资料操作 ${material.label}`} disabled={saving} menu={{
        items: [{ key: 'expand', label: '放大阅读' }, { key: 'edit', label: '编辑资料' }, { key: 'remove', label: '移除关联', danger: true }],
        onClick: ({ key }) => {
          if (key === 'expand') onExpand();
          else if (key === 'edit') onEdit();
          else onRemove();
        },
      }} />
    </div>
    {expanded && <WorkMaterialPreview taskUrl={taskUrl} material={material} onExpand={onExpand} />}
  </li>;
}

function WorkMaterialDocument({ taskUrl, material, headingOffset = 2 }: { taskUrl: string; material: WorkMaterial; headingOffset?: number }) {
  const { id, label } = material;
  const load = useCallback(async (_file: string, signal?: AbortSignal): Promise<ResourceDocument> => {
    const document = await api(`${taskUrl}/materials/${encodeURIComponent(id)}`, {
      signal, headers: { 'x-buildr-session': '' },
    }) as WorkMaterial & { content: string };
    return { path: id, exists: true, format: document.format === 'markdown' ? 'markdown' : 'text', content: document.content };
  }, [id, taskUrl]);
  return <ResourceDocumentPane file={label} showHeader={false} load={load}
    renderMarkdown={document => <MarkdownReader path={id} content={document.content ?? ''} toolbarStart={label} options={{ headingOffset }} />} />;
}

function WorkMaterialPreview({ taskUrl, material, onExpand }: { taskUrl: string; material: WorkMaterial; onExpand(): void }) {
  return <div className="development-material-preview" id={`work-material-${material.id}`} data-work-material-preview={material.id}>
    <div className="development-material-preview-bar">
      <Button type="link" size="small" icon={<FullscreenOutlined aria-hidden />} onClick={onExpand}>放大阅读</Button>
    </div>
    <WorkMaterialDocument taskUrl={taskUrl} material={material} />
  </div>;
}

export function WorkMaterialsSection({ taskUrl, links = [], materials = [], workspaceNames = {}, revision, onUpdate }: {
  taskUrl: string;
  links?: WorkLink[];
  materials?: WorkMaterial[];
  workspaceNames?: Record<string, string>;
  revision: number;
  onUpdate(observed: number, change: WorkMaterialChange): Promise<void>;
}) {
  const { modal } = App.useApp();
  const [selected, setSelected] = useState<string>();
  const [expandedModal, setExpandedModal] = useState<WorkMaterial | null>(null);
  const [form, setForm] = useState<MaterialForm | null>(null);
  const [workspaces, setWorkspaces] = useState<AssociationWorkspace[]>([]);
  const [workspaceError, setWorkspaceError] = useState('');
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const choosingWorkspace = form?.kind === 'local' && !form.materialId;

  useEffect(() => {
    if (!choosingWorkspace) return;
    const controller = new AbortController();
    setWorkspaces([]);
    setWorkspaceError('');
    void associationWorkspaces(controller.signal).then(items => {
      if (!controller.signal.aborted) setWorkspaces(items);
    }).catch(cause => {
      if (!controller.signal.aborted) setWorkspaceError(cause instanceof Error ? cause.message : '无法读取工作空间。');
    });
    return () => controller.abort();
  }, [choosingWorkspace]);

  function edit(material?: WorkMaterial) {
    setError('');
    setForm({ revision, kind: material ? 'local' : 'link', materialId: material?.id, label: material?.label ?? '',
      purpose: material?.description ?? '', href: '', workspaceId: material?.workspaceId, path: '' });
  }

  async function update(observed: number, change: WorkMaterialChange) {
    if (saving) return;
    setSaving(true);
    setError('');
    try {
      await onUpdate(observed, change);
      if ('removeMaterial' in change && change.removeMaterial === selected) setSelected(undefined);
      setForm(null);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '任务资料更新失败。');
    } finally {
      setSaving(false);
    }
  }

  const canSave = form?.label.trim() && (form.kind === 'link' ? form.href.trim() : form.materialId || (form.workspaceId && form.path.trim()));
  function submit(event: FormEvent) {
    event.preventDefault();
    if (!form || !canSave) return;
    const label = form.label.trim();
    const description = form.purpose.trim();
    if (form.kind === 'link') {
      void update(form.revision, { addLink: { label, href: form.href.trim() } });
    } else if (form.materialId) {
      void update(form.revision, { editMaterial: { id: form.materialId, label, description } });
    } else if (form.workspaceId) {
      const path = form.path.trim();
      if (!path.startsWith('.buildr/local/artifacts/')) {
        setError('请输入 .buildr/local/artifacts/ 内的工作空间相对路径。');
        return;
      }
      void update(form.revision, { addMaterial: { workspaceId: form.workspaceId, path, label, ...(description ? { description } : {}) } });
    }
  }

  return <section className="task-reader-section development-work-section" aria-labelledby="work-materials-heading">
    <div className="development-section-heading">
      <h3 id="work-materials-heading">任务资料</h3>
      <Button type="link" size="small" icon={<PlusOutlined />} disabled={saving} onClick={() => edit()}>添加资料</Button>
    </div>
    {!form && error && <Alert type="error" showIcon message={error} />}
    {!links.length && !materials.length ? <p className="development-material-meta">暂无关联资料</p> : <ul className="development-materials">
      {links.map(link => <WorkLinkRow key={JSON.stringify([link.label, link.href])} link={link} />)}
      {materials.map(material => <LocalMaterialRow key={material.id} taskUrl={taskUrl} material={material}
        workspaceName={workspaceNames[material.workspaceId]}
        expanded={selected === material.id} saving={saving}
        onToggle={() => setSelected(selected === material.id ? undefined : material.id)}
        onExpand={() => setExpandedModal(material)}
        onEdit={() => edit(material)}
        onRemove={() => {
          if (expandedModal?.id === material.id) setExpandedModal(null);
          modal.confirm({
            title: '移除这项关联？', content: '原文件将保留。', okText: '移除', cancelText: '取消',
            okButtonProps: { danger: true }, onOk: () => update(revision, { removeMaterial: material.id }),
          });
        }} />)}
    </ul>}
    {expandedModal && <Modal open width={920} footer={null} onCancel={() => setExpandedModal(null)}
      title={<div className="development-material-modal-title">
        <span>{expandedModal.label}</span>
        <small>本地{workspaceNames[expandedModal.workspaceId] ? ` · ${workspaceNames[expandedModal.workspaceId]}` : ''} · {materialFormats[expandedModal.format]}</small>
      </div>}>
      <div className="development-material-modal-body">
        <WorkMaterialDocument taskUrl={taskUrl} material={expandedModal} headingOffset={1} />
      </div>
    </Modal>}
    {form && <Modal open title={form.materialId ? '编辑资料' : '添加资料'} onCancel={() => setForm(null)}
      closable={!saving} keyboard={!saving} maskClosable={false} footer={null}>
      <form className="development-work-form" onSubmit={submit}>
        {error && <Alert type="error" showIcon message={error} />}
        {!form.materialId && <label>资料类型<Select aria-label="资料类型" value={form.kind}
          options={[{ value: 'link', label: '外部链接' }, { value: 'local', label: '本地文件' }]}
          onChange={kind => setForm({ ...form, kind })} /></label>}
        <label>资料名称<Input autoFocus required maxLength={160} value={form.label} onChange={event => setForm({ ...form, label: event.target.value })} /></label>
        {form.kind === 'link' ? <label>链接地址<Input required maxLength={4096} value={form.href} onChange={event => setForm({ ...form, href: event.target.value })} /></label> : <>
          {!form.materialId && <>
            <label>工作空间<Select aria-label="工作空间" value={form.workspaceId} placeholder="选择文件所在的工作空间"
              options={workspaces.map(({ id, name }) => ({ value: id, label: name }))} onChange={workspaceId => setForm({ ...form, workspaceId })} /></label>
            {workspaceError && <Alert type="error" showIcon message={workspaceError} />}
            <label>工作空间相对路径<Input required maxLength={1024} value={form.path} placeholder="例如 .buildr/local/artifacts/checklist.md"
              onChange={event => setForm({ ...form, path: event.target.value })} /></label>
          </>}
          <label>用途（可选）<Input maxLength={240} value={form.purpose} onChange={event => setForm({ ...form, purpose: event.target.value })} /></label>
        </>}
        <div className="development-work-actions">
          <Button disabled={saving} onClick={() => setForm(null)}>取消</Button>
          <Button type="primary" htmlType="submit" loading={saving} disabled={!canSave}>保存</Button>
        </div>
      </form>
    </Modal>}
  </section>;
}

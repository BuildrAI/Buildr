import { useCallback, useEffect, useId, useState, type FormEvent } from 'react';
import { Alert, App, Button, Input, Modal, Select } from 'antd';
import { DownOutlined, ExportOutlined, FileTextOutlined, FullscreenOutlined, LinkOutlined, PlusOutlined, RightOutlined, UpOutlined } from '@ant-design/icons';
import { api } from '../../../api';
import { MarkdownReader } from '../../../components/MarkdownReader';
import { ResourceDocumentPane, type ResourceDocument } from '../../../components/ResourceDocumentPane';
import { associationWorkspaces, type AssociationWorkspace } from '../../harness-ui/conversation-association-client';
import { DEFAULT_VISIBLE_MATERIALS, formatLocalMaterialMeta, partitionWorkMaterials } from '../development-workbench-presentation';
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

type MaterialReference = { disabled: boolean; nameOnly: boolean; local(material: WorkMaterial): void; link(text: string): void };

function WorkLinkRow({ link, reference }: { link: WorkLink; reference?: MaterialReference }) {
  const titleId = useId();
  const metaId = useId();
  const href = legacyLinkHref(link.href);
  const source = href && /^https?:/iu.test(href) ? new URL(href).hostname : undefined;
  const copy = <>
    <LinkOutlined aria-hidden />
    <span className="development-material-copy">
      <span className="development-material-head">
        <span id={titleId} className="development-material-title">{link.label}</span>
        <span id={metaId} className="development-material-meta">
          {href ? (source ?? '链接') : '链接不可用'}
        </span>
      </span>
    </span>
  </>;
  return <li className="development-material-row">
    {href ? <a className="development-material-target" href={href} target="_blank" rel="noreferrer"
      aria-labelledby={titleId} aria-describedby={metaId}>
      {copy}<ExportOutlined className="development-material-indicator" aria-hidden />
    </a> : <div className="development-material-target">{copy}</div>}
    {reference && href && <Button size="small" type="link" disabled={reference.disabled}
      onClick={() => reference.link(`${link.label}：${href}`)}>引用</Button>}
  </li>;
}

function LocalMaterialRow({ taskUrl, material, taskWorkspaceIds, workspaceNames, expanded, saving, onToggle, onExpand, onEdit, onRemove, reference }: {
  reference?: MaterialReference;
  taskUrl: string;
  material: WorkMaterial;
  taskWorkspaceIds: readonly string[];
  workspaceNames: Record<string, string>;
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
  const metaText = formatLocalMaterialMeta(material, taskWorkspaceIds, workspaceNames);
  const describedBy = [metaText ? metaId : undefined, material.description ? descriptionId : undefined]
    .filter(Boolean)
    .join(' ') || undefined;
  return <li data-work-material={material.id}>
    <div className="development-material-row">
      <button type="button" className="development-material-target" aria-expanded={expanded}
        aria-controls={expanded ? `work-material-${material.id}` : undefined}
        aria-labelledby={titleId} aria-describedby={describedBy} onClick={onToggle}>
        <FileTextOutlined aria-hidden />
        <span className="development-material-copy">
          <span className="development-material-head">
            <span id={titleId} className="development-material-title">{material.label}</span>
            {metaText && <span id={metaId} className="development-material-meta">{metaText}</span>}
          </span>
          {material.description && <span id={descriptionId}
            className={'development-material-description' + (expanded ? '' : ' is-compact')}
            title={!expanded ? material.description : undefined}>{material.description}</span>}
        </span>
        {expanded ? <UpOutlined className="development-material-indicator" aria-hidden />
          : <DownOutlined className="development-material-indicator" aria-hidden />}
      </button>
      {reference ? <Button size="small" type="link" disabled={reference.disabled} onClick={() => reference.local(material)}>{reference.nameOnly ? '引用名称' : '引用'}</Button> :
      <WorkDetailMenu label={`资料操作 ${material.label}`} disabled={saving} menu={{
        items: [{ key: 'expand', label: '放大阅读' }, { key: 'edit', label: '编辑资料' }, { key: 'remove', label: '移除关联', danger: true }],
        onClick: ({ key }) => {
          if (key === 'expand') onExpand();
          else if (key === 'edit') onEdit();
          else onRemove();
        },
      }} />}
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

export function WorkMaterialsSection({ taskUrl, links = [], materials = [], taskWorkspaceIds = [], workspaceNames = {}, revision, onUpdate, reference }: {
  reference?: MaterialReference;
  taskUrl: string;
  links?: WorkLink[];
  materials?: WorkMaterial[];
  taskWorkspaceIds?: string[];
  workspaceNames?: Record<string, string>;
  revision: number;
  onUpdate?(observed: number, change: WorkMaterialChange): Promise<void>;
}) {
  const { modal } = App.useApp();
  const [expanded, setExpanded] = useState(!!reference);
  const [selected, setSelected] = useState<string>();
  const [showAll, setShowAll] = useState(false);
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
    if (saving || !onUpdate) return;
    setSaving(true);
    setError('');
    try {
      await onUpdate(observed, change);
      if ('removeMaterial' in change && change.removeMaterial === selected) setSelected(undefined);
      if ('addMaterial' in change || 'addLink' in change) setExpanded(true);
      if ('addLink' in change) setShowAll(true);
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

  const { visible, hidden, total } = partitionWorkMaterials(materials, links, DEFAULT_VISIBLE_MATERIALS);
  const displayed = showAll ? [...visible, ...hidden] : visible;

  const heading = reference ? '成果与资料' : '任务资料';
  return <section className="development-dock-section" aria-label={heading}>
    <div className="development-section-heading">
      <h3 className="development-dock-title">
        <button type="button" className="development-disclosure-row" aria-expanded={expanded}
          onClick={() => setExpanded(value => !value)}>
          {expanded ? <DownOutlined aria-hidden /> : <RightOutlined aria-hidden />}
          <span>{heading}</span>
          {total > 0
            ? <span className="development-section-count">{total}</span>
            : <span className="development-section-muted">暂无</span>}
        </button>
      </h3>
      {!reference && <Button type="link" size="small" icon={<PlusOutlined />} disabled={saving} onClick={() => edit()}>添加资料</Button>}
    </div>
    {!form && error && <Alert type="error" showIcon message={error} />}
    {expanded && (total === 0 ? <p className="development-material-meta">暂无关联资料</p> : <>
      <ul className="development-materials">
        {displayed.map(entry => entry.kind === 'link'
          ? <WorkLinkRow reference={reference} key={`link:${entry.item.label}:${entry.item.href}`} link={entry.item} />
          : <LocalMaterialRow reference={reference} key={entry.item.id} taskUrl={taskUrl} material={entry.item}
            taskWorkspaceIds={taskWorkspaceIds} workspaceNames={workspaceNames}
            expanded={selected === entry.item.id} saving={saving}
            onToggle={() => setSelected(selected === entry.item.id ? undefined : entry.item.id)}
            onExpand={() => setExpandedModal(entry.item)}
            onEdit={() => edit(entry.item)}
            onRemove={() => {
              if (expandedModal?.id === entry.item.id) setExpandedModal(null);
              modal.confirm({
                title: '移除这项关联？', content: '原文件将保留。', okText: '移除', cancelText: '取消',
                okButtonProps: { danger: true }, onOk: () => update(revision, { removeMaterial: entry.item.id }),
              });
            }} />)}
      </ul>
      {hidden.length > 0 && (
        <Button type="link" size="small" className="development-section-toggle" aria-expanded={showAll}
          onClick={() => {
            if (showAll && selected && hidden.some(entry => entry.kind === 'material' && entry.item.id === selected)) {
              setSelected(undefined);
            }
            setShowAll(value => !value);
          }}>
          {showAll ? '收起历史资料' : `展开其余 ${hidden.length} 份历史资料`}
        </Button>
      )}
    </>)}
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

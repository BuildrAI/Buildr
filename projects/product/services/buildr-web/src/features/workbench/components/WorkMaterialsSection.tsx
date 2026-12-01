import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Alert, Button, Input, Modal, Popconfirm, Select } from 'antd';
import { FileTextOutlined, LinkOutlined, PlusOutlined } from '@ant-design/icons';
import { api } from '../../../api';
import { MarkdownReader } from '../../../components/MarkdownReader';
import { ResourceDocumentPane, type ResourceDocument } from '../../../components/ResourceDocumentPane';
import { associationWorkspaces, type AssociationWorkspace } from '../../harness-ui/conversation-association-client';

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

function WorkMaterialPreview({ taskUrl, material }: { taskUrl: string; material: WorkMaterial }) {
  const { id, label } = material;
  const load = useCallback(async (_file: string, signal?: AbortSignal): Promise<ResourceDocument> => {
    const document = await api(`${taskUrl}/materials/${encodeURIComponent(id)}`, {
      signal, headers: { 'x-buildr-session': '' },
    }) as WorkMaterial & { content: string };
    return { path: id, exists: true, format: document.format === 'markdown' ? 'markdown' : 'text', content: document.content };
  }, [id, taskUrl]);
  return <div className="development-material-preview" id={`work-material-${id}`} data-work-material-preview={id}>
    <ResourceDocumentPane file={label} showHeader={false} load={load}
      renderMarkdown={document => <MarkdownReader path={id} content={document.content ?? ''} toolbarStart={label} options={{ headingOffset: 2 }} />} />
  </div>;
}

export function WorkMaterialsSection({ taskUrl, links = [], materials = [], revision, onUpdate }: {
  taskUrl: string;
  links?: WorkLink[];
  materials?: WorkMaterial[];
  revision: number;
  onUpdate(observed: number, change: WorkMaterialChange): Promise<void>;
}) {
  const [selected, setSelected] = useState<string>();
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
    <div className="development-work-actions">
      <h3 id="work-materials-heading">任务资料</h3>
      <Button type="link" size="small" icon={<PlusOutlined />} disabled={saving} onClick={() => edit()}>添加资料</Button>
    </div>
    {!form && error && <Alert type="error" showIcon message={error} />}
    {!links.length && !materials.length ? <p className="development-material-meta">暂无关联资料</p> : <ul className="development-materials">
      {links.map(link => {
        const href = legacyLinkHref(link.href);
        return <li key={JSON.stringify([link.label, link.href])} className="development-material-row">
          <LinkOutlined aria-hidden />
          {href ? <a href={href} target="_blank" rel="noreferrer">{link.label}</a> : <span>{link.label} · 链接不可用</span>}
        </li>;
      })}
      {materials.map(material => {
        const expanded = selected === material.id;
        return <li key={material.id} data-work-material={material.id}>
          <div className="development-material-row">
            <FileTextOutlined aria-hidden />
            <div className="development-material-copy">
              <Button type="link" className="development-material-open" aria-expanded={expanded} aria-controls={expanded ? `work-material-${material.id}` : undefined}
                onClick={() => setSelected(expanded ? undefined : material.id)}>{material.label}</Button>
              {material.description && <p className="development-material-meta">{material.description}</p>}
            </div>
            <div className="development-work-actions">
              <Button size="small" type="text" disabled={saving} aria-label={`编辑资料 ${material.label}`} onClick={() => edit(material)}>编辑</Button>
              <Popconfirm title="移除这项关联？" description="原文件将保留。" okText="移除" cancelText="取消" onConfirm={() => update(revision, { removeMaterial: material.id })}>
                <Button size="small" type="text" disabled={saving} aria-label={`移除资料 ${material.label}`}>移除</Button>
              </Popconfirm>
            </div>
          </div>
          {expanded && <WorkMaterialPreview taskUrl={taskUrl} material={material} />}
        </li>;
      })}
    </ul>}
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

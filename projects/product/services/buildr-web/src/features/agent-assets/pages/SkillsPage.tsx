import { useReloadField } from '../../../lib/reload-view';
import { InfoCircleOutlined } from '@ant-design/icons';
import { InstallationInfoDialog } from '../../installation/components/InstallationInfoDialog';
import { SkillRegistrationDrawer } from '../components/SkillRegistrationDrawer';
import { SkillRemoveDialog } from '../components/SkillRemoveDialog';
import { useResourcePreview } from '../../../app/resource-preview';
import { ResourceDirectory } from '../../../components/ResourceDirectory';
import { useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { workspaceHref } from '../../../lib/labels';
import { WorkspaceStage } from '../../../components/WorkspaceStage';
import { useWorkspacePageTabs } from '../../../app/pageTabs';
import { useEffect, useRef, useState } from 'react';
import { Alert, App, Button, Segmented, Select, Spin, Tag } from 'antd';
import {
  agentAssetsApi,
  type EffectiveSkillsList,
  type EffectiveSkillSummary,
  type SkillSummary,
} from '../api/agent-assets-api';
import { useAppShell } from '../../../app/AppShellContext';
import { SkillHome } from '../components/SkillHome';
import { SkillActionDrawer } from '../components/SkillActionDrawer';
import { EffectiveSkillDetailDrawer } from '../components/EffectiveSkillDetailDrawer';
import {
  effectiveSkillOwnershipLabel,
  effectiveSkillScopeLabel,
  effectiveSkillStatusLabel,
  filterEffectiveSkills,
  filterSkills,
  type EffectiveSkillStateFilter,
  type SkillAction,
} from '../skill-presentation';
import '../skills.css';

export function SkillsPage({ previewId }: { previewId?: string }) {
  const { workspaceId } = useAppShell();
  return <WorkspaceSkills key={workspaceId} previewId={previewId} />;
}
function WorkspaceSkills({ previewId }: { previewId?: string }) {
  const location = useLocation(), navigate = useNavigate(), params = useParams();
  const [searchParams, setSearchParams] = useSearchParams();
  const skillId = previewId ?? params.skillId;
  const view: 'manifest' | 'effective' = searchParams.get('view') === 'effective' ? 'effective' : 'manifest';
  const setView = (next: 'manifest' | 'effective') => {
    const updated = new URLSearchParams(searchParams);
    if (next === 'effective') updated.set('view', 'effective');
    else updated.delete('view');
    setSearchParams(updated, { state: location.state });
  };
  const { workspaceId, workspace, setBreadcrumbParts } = useAppShell();
  const { message } = App.useApp();
  const tabs = useWorkspacePageTabs(workspaceId);
  const href = (id?: string) => workspaceHref(workspaceId, id ? `/skills/${encodeURIComponent(id)}` : '/skills');
  const previews = useResourcePreview();
  const [resourceInfoOpen, setResourceInfoOpen] = useState(false);
  const [creating, setCreating] = useState(false), [removing, setRemoving] = useState<SkillSummary>();
  const [skills, setSkills] = useState<SkillSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);
  const [query, setQuery] = useReloadField<string>('skills:query', '');
  const [source, setSource] = useReloadField<string>('skills:source', '');
  const [effectiveList, setEffectiveList] = useState<EffectiveSkillsList | null>(null);
  const [effectiveLoading, setEffectiveLoading] = useState(false);
  const [effectiveError, setEffectiveError] = useState('');
  const [effectiveRetry, setEffectiveRetry] = useState(0);
  const [effectiveQuery, setEffectiveQuery] = useReloadField<string>('skills:effectiveQuery', '');
  const [effectiveScope, setEffectiveScope] = useReloadField<'' | EffectiveSkillSummary['scope']>('skills:effectiveScope', '');
  const [effectiveState, setEffectiveState] = useReloadField<EffectiveSkillStateFilter>('skills:effectiveState', '');
  const [effectiveDrawerId, setEffectiveDrawerId] = useState<string | null>(null);
  const selected = skills.find(skill => skill.id === skillId) || null;
  useEffect(() => { tabs.register({ key: selected ? `skill:${selected.id}` : 'dir:skills', kind: selected ? 'svc' : 'dir', title: selected?.title || '技能目录', path: href(selected?.id) }); }, [selected?.id, selected?.title, workspaceId]);
  const actionOrigin = useRef<HTMLElement | null>(null);
  const [actionOpen, setActionOpen] = useState(false);
  const [drafts, setDrafts] = useState<Record<string, Partial<Record<SkillAction, string>>>>({});
  const [action, setAction] = useState<{ kind: SkillAction; skill?: SkillSummary } | null>(null);
  const openAction = (kind: SkillAction, skill?: SkillSummary) => {
    actionOrigin.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setAction({ kind, skill }); setActionOpen(true);
  };
  useEffect(() => {
    const controller = new AbortController(); setLoading(true); setError('');
    void agentAssetsApi.skills({ signal: controller.signal }).then((data) => { if (!controller.signal.aborted) setSkills(data.skills); })
      .catch((err: Error) => { if (!controller.signal.aborted) setError(err.message || '技能读取失败'); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [retry]);
  useEffect(() => {
    if (skillId || view !== 'effective') return;
    const controller = new AbortController();
    setEffectiveLoading(true);
    setEffectiveError('');
    void agentAssetsApi.effectiveSkills({ signal: controller.signal })
      .then((data) => {
        if (!controller.signal.aborted) setEffectiveList(data);
      })
      .catch((err: Error) => {
        if (!controller.signal.aborted) setEffectiveError(err.message || '实际生效技能读取失败');
      })
      .finally(() => {
        if (!controller.signal.aborted) setEffectiveLoading(false);
      });
    return () => controller.abort();
  }, [skillId, view, effectiveRetry]);
  useEffect(() => { setBreadcrumbParts([workspace?.name || '工作空间', '技能']); }, [workspace?.name, setBreadcrumbParts]);
  useEffect(() => {
    const reload = () => {
      setRetry(n => n + 1);
      setEffectiveRetry(n => n + 1);
    };
    window.addEventListener('buildr:skills-changed', reload);
    return () => window.removeEventListener('buildr:skills-changed', reload);
  }, []);
  const maintenance = <>{creating && <SkillRegistrationDrawer onClose={() => setCreating(false)} onSaved={() => setCreating(false)} onAgent={() => { setCreating(false); openAction('add'); }} />}{removing && <SkillRemoveDialog skill={removing} onClose={() => setRemoving(undefined)} onRemoved={() => { previews?.remove('skill', removing.id); tabs.close(`skill:${removing.id}`); setRemoving(undefined); navigate(href()); }} />}</>;
  const filtered = filterSkills(skills, query, source);
  const effectiveSkills = effectiveList?.skills || [];
  const filteredEffective = filterEffectiveSkills(effectiveSkills, effectiveQuery, effectiveScope, effectiveState);
  const effectiveDrawerSummary = effectiveSkills.find(item => item.entryId === effectiveDrawerId);
  const viewSwitch = (
    <Segmented
      aria-label="技能视图切换"
      value={view}
      onChange={(next) => setView(next === 'effective' ? 'effective' : 'manifest')}
      options={[
        { label: '工作空间清单', value: 'manifest' },
        { label: '实际生效', value: 'effective' },
      ]}
    />
  );
  const openEffectiveDirectory = async (entry: EffectiveSkillSummary) => {
    try {
      await agentAssetsApi.openEffectiveSkill(entry.entryId);
      void message.success(`已请求打开目录：${entry.locationPath}`);
    } catch (err) {
      void message.error(err instanceof Error ? err.message : '无法打开技能所在目录。');
    }
  };
  if (skillId) return selected ? <SkillHome skill={selected} onAction={openAction} onRemove={() => setRemoving(selected)}>{renderAction()}{maintenance}</SkillHome> : loading ? <Spin /> : <Alert type="error" message={error || '技能不存在'} />;
  if (view === 'effective') {
    const diagnostics = effectiveList?.diagnostics || [];
    const conflicts = effectiveSkills.filter(item => item.status === 'conflict').length;
    return <WorkspaceStage pageTabs={tabs.tabs} onClosePageTab={tabs.close}>
      <ResourceDirectory
        onRefresh={() => setEffectiveRetry(value => value + 1)}
        refreshing={effectiveLoading}
        title="技能"
        noun="生效技能"
        description="按实际磁盘生效路径扫描当前工作空间与用户目录（.agents/skills、.claude/skills），保持只读查看。"
        data={filteredEffective}
        total={effectiveSkills.length}
        loading={effectiveLoading}
        error={effectiveError}
        rowKey={s => s.entryId}
        name={s => s.title}
        summary={s => s.description || s.locationPath}
        onOpen={s => setEffectiveDrawerId(s.entryId)}
        query={effectiveQuery}
        onQueryChange={setEffectiveQuery}
        searchPlaceholder="搜索实际生效技能名称、标识或路径"
        searchText={s => `${s.title} ${s.id} ${s.description} ${s.locationPath} ${s.runtimeRoots.join(' ')}`}
        searchId="effective-skills-search"
        listId="effective-skills-list"
        filtered={Boolean(effectiveScope || effectiveState)}
        onClearFilters={() => { setEffectiveScope(''); setEffectiveState(''); }}
        rowAttributes={s => ({ 'data-effective-skill-entry-id': s.entryId, 'data-skill-id': s.id } as React.HTMLAttributes<HTMLTableRowElement>)}
        actionWidth={168}
        rowActions={s => (
          <>
            <Button type="text" onClick={() => setEffectiveDrawerId(s.entryId)}>查看</Button>
            <Button type="text" onClick={() => void openEffectiveDirectory(s)}>打开目录</Button>
          </>
        )}
        notice={
          <Alert
            className="skills-effective-notice"
            showIcon
            type={diagnostics.length || conflicts ? 'warning' : 'info'}
            message={diagnostics.length
              ? `当前视图为只读视图（仅查看实际生效目录，不直接编辑或删除外部及用户目录文件）。发现 ${diagnostics.length} 条扫描提示${conflicts ? `、${conflicts} 条同名冲突` : ''}。`
              : conflicts
                ? `当前视图为只读视图（仅查看实际生效目录）。检测到 ${conflicts} 个同名冲突或重复生效入口，点击对应条目可查看具体路径。`
                : '当前展示磁盘上实际生效的 .agents/skills 与 .claude/skills 入口（含工作空间与用户目录），支持查看说明、附属文件与来源路径，保持严格只读。'}
            description={diagnostics.length ? diagnostics.join('；') : undefined}
          />
        }
        columns={[
          {
            title: '生效范围',
            width: 210,
            render: (_, s) => (
              <div className="skills-effective-meta">
                <span><Tag>{effectiveSkillScopeLabel(s.scope)}</Tag></span>
                <small>{s.runtimeRoots.join(' · ')}</small>
                <small title={s.locationPath}>{s.locationPath}</small>
              </div>
            ),
          },
          {
            title: '来源归属',
            width: 120,
            render: (_, s) => (
              <Tag color={s.ownership === 'buildr-managed' ? 'cyan' : 'default'}>
                {effectiveSkillOwnershipLabel(s.ownership)}
              </Tag>
            ),
          },
          {
            title: '状态',
            width: 170,
            render: (_, s) => (
              <div className="skills-effective-status">
                <Tag color={s.status === 'conflict' ? 'warning' : s.status === 'modified' ? 'processing' : 'success'}>
                  {effectiveSkillStatusLabel(s.status)}
                </Tag>
                {s.statusReason && <small>{s.statusReason}</small>}
                {s.contentIssue && <span className="skills-issue">{s.contentIssue}</span>}
              </div>
            ),
          },
        ]}
        filters={
          <>
            <Select
              aria-label="生效范围筛选"
              value={effectiveScope}
              onChange={setEffectiveScope}
              options={[
                { label: '全部范围', value: '' },
                { label: '当前工作空间', value: 'workspace' },
                { label: '用户目录 (~)', value: 'user' },
              ]}
            />
            <Select
              aria-label="归属与状态筛选"
              value={effectiveState}
              onChange={setEffectiveState}
              options={[
                { label: '全部状态', value: '' },
                { label: 'Buildr 托管', value: 'buildr-managed' },
                { label: '外部技能', value: 'external' },
                { label: '本地已改', value: 'modified' },
                { label: '同名冲突', value: 'conflict' },
              ]}
            />
          </>
        }
        actions={<>{viewSwitch}<Button icon={<InfoCircleOutlined />} onClick={() => setResourceInfoOpen(true)}>安装信息</Button></>}
      />
      <InstallationInfoDialog open={resourceInfoOpen} onClose={() => setResourceInfoOpen(false)} />
      <EffectiveSkillDetailDrawer
        open={Boolean(effectiveDrawerId)}
        entryId={effectiveDrawerId}
        summary={effectiveDrawerSummary}
        onClose={() => setEffectiveDrawerId(null)}
        onOpenManifestSkill={(id) => {
          setEffectiveDrawerId(null);
          navigate(href(id));
        }}
      />
    </WorkspaceStage>;
  }
  return <WorkspaceStage pageTabs={tabs.tabs} onClosePageTab={tabs.close}>
    <ResourceDirectory onRefresh={() => setRetry(value => value + 1)} refreshing={loading} title="技能" noun="技能" description="组织可复用的工作方法，明确来源与启用情况。" data={filtered} total={skills.length} loading={loading} error={error}
      rowKey={s => s.id} name={s => s.title} summary={s => s.description} href={s => href(s.id)} onOpen={s => navigate(href(s.id))} onEdit={s => openAction('adjust', s)} onDelete={setRemoving}
      query={query} onQueryChange={setQuery} searchText={s => `${s.title} ${s.id} ${s.description}`} searchId="skills-search" listId="skills-list" rowAttributes={s => ({ 'data-skill-id': s.id } as React.HTMLAttributes<HTMLTableRowElement>)}
      columns={[{ title: '来源', width: 170, dataIndex: 'sourceLabel' }, { title: '启用情况', width: 130, render: (_, s) => <Tag color={s.enabled ? 'success' : 'default'}>{s.enabled ? '已启用' : '已停用'}</Tag> }]}
      filters={<Select aria-label="来源筛选" value={source} onChange={setSource} options={[{ label: '全部来源', value: '' }, ...[...new Set(skills.map(s => s.sourceLabel))].sort().map(label => ({ label, value: label }))]} />}
      actions={<>{viewSwitch}<Button icon={<InfoCircleOutlined />} onClick={() => setResourceInfoOpen(true)}>安装信息</Button><Button id="skills-add" type="primary" disabled={!workspace?.rootPath} onClick={() => setCreating(true)}>新增技能</Button></>} />
    <InstallationInfoDialog open={resourceInfoOpen} onClose={() => setResourceInfoOpen(false)} />
    {renderAction()}{maintenance}
  </WorkspaceStage>;
  function renderAction() {
    if (!action) return null;
    const draftKey = action.skill?.id || '$new';
    return <SkillActionDrawer open={actionOpen} action={action.kind} skill={action.skill} root={workspace?.rootPath || ''}
      drafts={drafts[draftKey] || {}} onDraftChange={(kind, input) => setDrafts((current) => ({ ...current, [draftKey]: { ...current[draftKey], [kind]: input } }))}
      onClose={() => setActionOpen(false)} onClosed={() => { setAction(null); requestAnimationFrame(() => actionOrigin.current?.focus()); }} />;
  }
}

import { useReloadField, useReloadView } from '../../../lib/reload-view';
import { AssetDeleteDialog } from '../../workspace/components/AssetDeleteDialog';
import { useAssetList } from '../../workspace/components/useAssetList';
import { Alert, App, Select, Tag, Tooltip } from 'antd';
import { ResourceDirectory } from '../../../components/ResourceDirectory';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Button } from 'antd';
import { CheckOutlined, CommentOutlined, PlayCircleOutlined, SettingOutlined, StarFilled, StarOutlined, UnorderedListOutlined } from '@ant-design/icons';
import { useOptionalAgentConversations } from '../../harness-ui/AgentConversationsContext';
import { useAppShell } from '../../../app/AppShellContext';
import { useWorkspacePageTabs } from '../../../app/pageTabs';
import { WorkspaceStage } from '../../../components/WorkspaceStage';
import { workspaceHref, serviceTypeTagLabel } from '../../../lib/labels';
import { useAssetCatalog } from '../../workspace/components/useAssetCatalog';
import { AssetEditDrawer } from '../../workspace/components/AssetEditDrawer';
import { assetCatalogApi, type ServiceDraft } from '../../workspace/api/asset-catalog-api';
import { ServiceCreateDrawer } from '../../workspace/components/ServiceCreateDrawer';
import { RuntimeConfigurationDrawer } from '../../service-runtime/components/RuntimeConfigurationDrawer';
import { ServiceRuntimeStatusCell } from '../../service-runtime/components/ServiceRuntimeStatusCell';
import { StartWorktreeModal } from '../../service-runtime/components/StartWorktreeModal';
import { usePrepareServiceStart, useServiceRuntimeOverview } from '../../service-runtime/hooks/useServiceRuntime';
import { useRuntimeConfiguration } from '../../service-runtime/hooks/useRuntimeConfiguration';
import { useWorkbenchPreferences } from '../../workbench/hooks/useWorkbenchPreferences';
import { activeRuns } from '../../service-runtime/model';
import '../../service-runtime/service-runtime.css';

export function ServicesPage() {
  const { workspaceId } = useAppShell(), navigate = useNavigate(), tabs = useWorkspacePageTabs(workspaceId), listing = useAssetList('services');
  const conversations = useOptionalAgentConversations();
  const { message } = App.useApp(), preferences = useWorkbenchPreferences(workspaceId);
  const prepareStart = usePrepareServiceStart(workspaceId), startSequence = useRef(0);
  const [editing, setEditing] = useState<string | null>(null), [creating, setCreating] = useState(false), [draft, setDraft] = useState<ServiceDraft>();
  const [actionError, setActionError] = useState('');
  const [deleting, setDeleting] = useState<string | null>(null);
  const [starting, setStarting] = useState<{ code: string; name: string } | null>(null);
  const [onlyRunning, setOnlyRunning] = useReloadField<boolean>('services:running', false);
  const projects = useReloadView('services:projects', (): string[] => projectFilter);
  const [projectFilter, setProjectFilter] = useState<string[]>(() => Array.isArray(projects)
    ? projects.filter(id => typeof id === 'string') : []);
  const [onlyFrequent, setOnlyFrequent] = useReloadField<boolean>('services:frequent', false), [savingFrequent, setSavingFrequent] = useState(''), [preparing, setPreparing] = useState('');
  const catalog = useAssetCatalog(Boolean(editing || creating)), data = catalog.data, list = listing.data;
  const runtime = useServiceRuntimeOverview(workspaceId);
  const configuration = useRuntimeConfiguration();
  const href = (id: string) => workspaceHref(workspaceId, `/services/${id}`);
  useEffect(() => { tabs.register({ key: 'dir:services', kind: 'dir', title: '服务目录', path: workspaceHref(workspaceId, '/services') }); }, [workspaceId]);

  const runtimeByCode = useMemo(() => new Map((runtime.data?.services ?? []).map(service => [service.code, service])), [runtime.data]);
  const projectOptions = useMemo(() => {
    const projects = new Map((list?.services ?? []).flatMap(service => service.projects).map(project => [project.id, project]));
    return [...projects.values()].sort((a, b) => a.name.localeCompare(b.name)).map(project => ({ value: project.id, label: `${project.name}（${project.code}）` }));
  }, [list]);
  const selectedProjects = new Set(projectFilter);
  const frequent = (id: string) => preferences.has('saved-resource', 'service:' + id);
  const toggleFrequent = async (service: NonNullable<typeof list>['services'][number]) => {
    setSavingFrequent(service.id);
    try {
      if (frequent(service.id)) await preferences.remove('saved-resource', 'service:' + service.id);
      else await preferences.set('saved-resource', 'service:' + service.id, { label: service.name, href: href(service.id) });
    } catch (cause) { message.error(cause instanceof Error ? cause.message : '常用服务未保存'); }
    finally { setSavingFrequent(''); }
  };
  const openStart = async (service: { code: string; name: string }) => {
    const sequence = ++startSequence.current; setPreparing(service.code);
    try { await prepareStart(service.code); if (sequence === startSequence.current) setStarting(service); }
    catch (cause) { if (sequence === startSequence.current) message.error(cause instanceof Error ? cause.message : '启动配置读取失败，请重试'); }
    finally { if (sequence === startSequence.current) setPreparing(''); }
  };
  const services = (list?.services || []).filter(service =>
    (!onlyRunning || activeRuns(runtimeByCode.get(service.code)).length > 0)
    && (!onlyFrequent || frequent(service.id))
    && (!selectedProjects.size || service.projects.some(project => selectedProjects.has(project.id))))
    .sort((a, b) => Number(frequent(b.id)) - Number(frequent(a.id)));

  return <WorkspaceStage pageTabs={tabs.tabs} onClosePageTab={tabs.close}>
    <ResourceDirectory onRefresh={() => { listing.reload(); void runtime.refresh(); }} refreshing={listing.loading || runtime.loading} title="服务" noun="服务" description="了解实现职责，连接业务与代码；查看服务在主工作库和任务目录中的本地运行。" data={services} loading={!list && !listing.error} error={listing.error || catalog.error || actionError}
      rowKey={s => s.id} name={s => s.name} summary={s => s.description} searchText={s => `${s.name} ${s.code} ${s.description}`} href={s => href(s.id)} onOpen={s => navigate(href(s.id))} onEdit={s => setEditing(s.id)} onDelete={s => setDeleting(s.id)} editDisabled={list?.migrationRequired}
      nameContent={s => <div className="service-directory-name"><Tooltip title={frequent(s.id) ? '取消常用' : '设为常用，优先展示'}><Button className={'service-frequent-button' + (frequent(s.id) ? ' is-frequent' : '')} type="text" size="small" disabled={preferences.loading} loading={savingFrequent === s.id} icon={frequent(s.id) ? <StarFilled /> : <StarOutlined />} aria-label={`${frequent(s.id) ? '取消常用' : '设为常用'}：${s.name}`} aria-pressed={frequent(s.id)} onClick={() => void toggleFrequent(s)} /></Tooltip><div className="resource-name"><Link to={href(s.id)}>{s.name}</Link><span>{s.description || '尚未填写说明'}</span></div></div>}
      rowAttributes={s => ({ 'data-service-code': s.code } as React.HTMLAttributes<HTMLTableRowElement>)}
      tableId="service-table-wrap" bodyId="service-table-body" searchId="services-search"
      total={list?.services.length} filtered={onlyFrequent || onlyRunning || projectFilter.length > 0} onClearFilters={() => { setOnlyFrequent(false); setOnlyRunning(false); setProjectFilter([]); }}
      filters={<>
        <Select id="service-project-filter" aria-label="所属项目筛选" mode="multiple" allowClear showSearch maxTagCount={1} placeholder="所属项目" value={projectFilter} options={projectOptions} onChange={setProjectFilter} filterOption={(input, option) => String(option?.label ?? '').toLocaleLowerCase().includes(input.trim().toLocaleLowerCase())} />
        <Button id="service-frequent-filter" icon={onlyFrequent ? <CheckOutlined /> : <StarOutlined />} className={onlyFrequent ? 'service-directory-filter is-active' : 'service-directory-filter'} aria-pressed={onlyFrequent} onClick={() => setOnlyFrequent(value => !value)}>只看常用</Button>
        <Button id="service-runtime-filter" icon={onlyRunning ? <CheckOutlined /> : <PlayCircleOutlined />} className={onlyRunning ? 'service-directory-filter is-active' : 'service-directory-filter'} aria-pressed={onlyRunning} onClick={() => setOnlyRunning(value => !value)}>只看运行中</Button>
      </>}
      columns={[
        { title: '类型', width: 80, render: (_, s) => serviceTypeTagLabel(s.type) ? <Tag>{serviceTypeTagLabel(s.type)}</Tag> : null },
        { title: '关联项目', width: 170, render: (_, s) => s.projects.map(p => p.name).join('、') || '尚未关联' },
        { title: '代码库', width: 180, render: (_, s) => { const r = s.repository; return r ? <Link to={workspaceHref(workspaceId, `/repositories/${r.id}`)}>{r.name}</Link> : '引用缺失'; } },
        {
          title: '本地运行', width: 280, render: (_, s) => {
            const summary = runtimeByCode.get(s.code);
            return summary
              ? <ServiceRuntimeStatusCell service={summary} configuring={configuration.pending?.code === s.code} onOpenDetail={() => navigate(href(s.id) + '?view=runtime')} />
              : <span className="directory-muted">{runtime.error ? '状态不可用' : runtime.loading && !runtime.data ? '正在读取' : '未登记运行状态'}</span>;
          },
        },
      ]}
      actionWidth={224}
      rowActions={s => {
        const summary = runtimeByCode.get(s.code);
        const pending = configuration.pending?.code === s.code ? configuration.pending : null;
        return <>
          {pending
            ? <Button type="text" icon={<CommentOutlined />} disabled={!conversations || !workspaceId} onClick={() => { if (conversations && workspaceId) void conversations.openConversation(workspaceId, pending.conversationId); }}>查看对话</Button>
            : activeRuns(summary).length
            ? <Button type="text" icon={<UnorderedListOutlined />} onClick={() => navigate(href(s.id) + '?view=runtime')}>查看运行</Button>
            : summary?.definition
            ? <Button className="service-directory-start" icon={<PlayCircleOutlined />} loading={preparing === s.code} disabled={list?.migrationRequired} onPointerEnter={() => { void prepareStart(s.code).catch(() => undefined); }} onFocus={() => { void prepareStart(s.code).catch(() => undefined); }} onClick={() => void openStart({ code: s.code, name: s.name })}>启动</Button>
            : <Button type="text" icon={<SettingOutlined />} disabled={list?.migrationRequired} onClick={() => configuration.open({ code: s.code, name: s.name, definition: summary?.definition ?? null })}>运行配置</Button>}
          <Button type="text" disabled={list?.migrationRequired} onClick={() => setEditing(s.id)}>编辑</Button>
          <Button type="text" disabled={list?.migrationRequired} onClick={() => setDeleting(s.id)}>移除</Button>
        </>;
      }}
      notice={<>{list?.migrationRequired && <Alert type="info" message="旧服务登记需要迁移" action={<Button onClick={async () => { try { await assetCatalogApi.migrate(list.revision); setActionError(''); } catch (err) { setActionError((err as Error).message); } }}>迁移登记</Button>} />}
        {runtime.error ? <Alert type="warning" showIcon message="本地运行状态暂时不可用" description={runtime.error} action={<Button size="small" onClick={() => void runtime.refresh()}>重试</Button>} /> : null}</>}
      actions={<Button type="primary" disabled={!list || list.migrationRequired} onClick={() => setCreating(true)}>新增服务</Button>} />
    {deleting && <AssetDeleteDialog kind="service" id={deleting} onClose={() => setDeleting(null)} onDeleted={listing.reload} />}
    {data && editing && <AssetEditDrawer key={editing} catalog={data} kind="service" id={editing} onClose={() => setEditing(null)} />}
    {data && creating && <ServiceCreateDrawer catalog={data} initial={draft} onClose={d => { setDraft(d); setCreating(false); }} onSave={async service => { await assetCatalogApi.service({ revision: data.revision, service }); setDraft(undefined); setCreating(false); }} />}
    <StartWorktreeModal open={Boolean(starting)} serviceCode={starting?.code ?? null} serviceName={starting?.name} onClose={() => setStarting(null)} onStarted={() => void runtime.refresh({ silent: true })} />
    <RuntimeConfigurationDrawer target={configuration.target} submitting={configuration.submitting} feedback={configuration.feedback} pending={configuration.pending} onSubmit={() => void configuration.submit()} onClose={configuration.close} onOpenConversation={configuration.openPendingConversation} />
  </WorkspaceStage>;
}

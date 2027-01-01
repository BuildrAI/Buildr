import {lifecycle,transient} from '../../../buildr-harness-web/src/http.ts';
import { InstallationInfo, InstallationInfoDialog } from '../features/installation/components/InstallationInfoDialog';
import { WorkspacePreparationNotice } from '../features/workspace/components/WorkspacePreparationNotice';
import { AgentConversationsProvider } from '../features/harness-ui/AgentConversationsContext';
import { ConversationWorkspace } from '../features/harness-ui/ConversationWorkspace';
import { DevelopmentHarnessShell } from './DevelopmentHarnessShell';
import { useCindyEmbed, withCindyEmbed } from './cindy-embed';
import { AppPrimaryNavigation } from './AppPrimaryNavigation';
import { WorkspaceManager } from '../features/workspace/pages/WorkspaceManager';
import { AddWorkspaceDialog } from '../features/workspace/components/AddWorkspaceDialog';
import { WorkspaceSwitcher, AppShellHeader, AppShellFrame } from './AppShellView';
import { WorkbenchPreferencesProvider } from '../features/workbench/hooks/useWorkbenchPreferences';
import { WorkspaceReadCacheProvider } from '../components/WorkspaceReadCache';
import { RuntimeConfigurationOutcome } from '../features/service-runtime/components/RuntimeConfigurationOutcome';
import { WorkbenchSearch } from '../features/workbench/components/WorkbenchSearch';
import { readWorkbenchTabFilters } from '../features/workbench/development-workbench-workspace-filter';
import type { ResourcePreview } from './resource-preview';
import { WorkspacePages } from './WorkspacePages';
import type { WorkspacePageNavigationRequest } from './WorkspacePaneHost';
import { runtimeSystemApi } from './api/runtime-system-api';
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Link, Outlet, useLocation, useNavigate, useParams } from 'react-router-dom';
import { Alert, Button, Dropdown, Drawer, Tooltip, Typography } from 'antd';
import { AppstoreOutlined, CheckOutlined, CloseCircleOutlined, EllipsisOutlined, InfoCircleOutlined, MenuOutlined, PlusOutlined, PoweroffOutlined, SettingOutlined, SyncOutlined } from '@ant-design/icons';
import { setWorkspaceId } from '../api';
import { AppShellContext, type WorkspaceShellInfo } from './AppShellContext';
import { AppNavigation } from './AppNavigation';
import { navigationState } from './navigation';
import { workspaceApi, type WorkspaceResponse } from '../features/workspace/api/workspace-api';
import { WorkspaceSettingsDrawer } from '../features/workspace/components/WorkspaceSettingsDrawer';
import { AgentActionDrawer } from './AgentActionDrawer';
import { DrawerShell } from '../components/DrawerShell';
import { confirmModal } from '../lib/confirm';
import { UpdateEntry, type UpdateEntryHandle } from '../features/installation/components/UpdateEntry';
import { ArticleEditorProvider } from '../features/publication/components/ArticleEditorProvider';
import { WorkspaceFileEditingProvider, useFileEditingDraftProtection } from './WorkspaceFileEditingProvider';
import { WorkspaceSourceControlProvider } from './WorkspaceSourceControlProvider';
import { readOptionalPreference, writeOptionalPreference } from '../lib/optional-preferences';
import { clearShellPageIf, readShellPage, writeShellPage } from '../lib/shell-page-state';
import { waitForRestart, withRestartRequest, type RestartFailure } from './restart-watch';
import { WorkspacePanelIcon } from '../../../buildr-harness-web/src/shell';
import {
  DesktopLinkFallbackNotice,
  desktopReturnToHost,
  isDevelopmentDesktop,
  reportDesktopWorkspace,
  toggleDesktopRightSidebar,
  useDesktopNativeSidebar,
} from './dsh-desktop';

type PreviewIdentity = {
  instance: string;
  branch: string;
  head: string;
  dirty?: boolean;
  worktree?: string;
  workspaceMode?: 'shared' | 'snapshot';
  environmentRoot?: string;
  frontendSource?: string;
  agent?: { digest: string; generation?: string; accepting?: boolean };
  reuse?: { source: string; facets: string[] };
};

type WebProfile = 'released' | 'development' | 'desktop';

type WorkspaceEntry = {
  status: string;
  rootPath: string;
  workspace?: { id: string; name: string };
};

function readPreviewIdentity(): PreviewIdentity | null {
  const raw = document.querySelector('meta[name="buildr-preview"]')?.getAttribute('content');
  if (!raw) return null;
  try {
    return JSON.parse(decodeURIComponent(raw)) as PreviewIdentity;
  } catch {
    return null;
  }
}

function readWebProfile(): WebProfile | null {
  const profile = document.querySelector('meta[name="buildr-web-profile"]')?.getAttribute('content');
  return profile === 'released' || profile === 'development' || profile === 'desktop' ? profile : null;
}

function productTitle(webProfile: WebProfile | null): string {
  return webProfile === 'development' ? 'Buildr Dev' : 'Buildr';
}

export function AppLayout(props: { renderResource: (item: ResourcePreview) => ReactNode }) {
  return <AgentConversationsProvider><AppLayoutView {...props} /></AgentConversationsProvider>;
}

function AppLayoutView({ renderResource }: { renderResource: (item: ResourcePreview) => ReactNode }) {
  useFileEditingDraftProtection();
  const params = useParams();
  const navigate = useNavigate();
  const location = useLocation();
  const workspaceId = params.workspaceId ?? null;
  const activeWorkspaceId = useRef(workspaceId);
  activeWorkspaceId.current = workspaceId;
  const isGlobal = !workspaceId;
  const area = navigationState(location.pathname, location.search, workspaceId).area;
  const retainedSearch = location.search;
  const [sidebarCollapsed, setSidebarCollapsed] = useState(() => readOptionalPreference('buildr.sidebar-collapsed') === 'true');
  const [sidebarWidth, setSidebarWidth] = useState(() => {
    const saved = Number(readOptionalPreference('buildr.sidebar-width'));
    return Number.isFinite(saved) && saved >= 150 && saved <= 256 ? saved : 256;
  });
  const resizeSidebar = (width: number) => { setSidebarWidth(width); writeOptionalPreference('buildr.sidebar-width', String(Math.round(width))); };
  const [navigationOpen, setNavigationOpen] = useState(false);
  const [pageNavigationRequest, setPageNavigationRequest] = useState<WorkspacePageNavigationRequest>();
  const requestWorkspacePage = useCallback((destination: string) => setPageNavigationRequest(previous => ({ sequence: (previous?.sequence || 0) + 1, destination })), []);
  const [compactNavigation, setCompactNavigation] = useState(() => window.matchMedia('(max-width: 899px)').matches);
  useEffect(() => {
    const media = window.matchMedia('(max-width: 899px)');
    const update = () => { setCompactNavigation(media.matches); setNavigationOpen(false); };
    media.addEventListener('change', update);
    return () => media.removeEventListener('change', update);
  }, []);
  const workspaceDestination = useRef({ workspaceId, path: `/workspaces/${workspaceId}/workspace-overview`, state: null });
  if (workspaceDestination.current.workspaceId !== workspaceId) {
    workspaceDestination.current = { workspaceId, path: `/workspaces/${workspaceId}/workspace-overview`, state: null };
  }
  const [codeEntry, setCodeEntry] = useState<{ workspaceId: string | null; path: string }>(() => ({
    workspaceId,
    path: workspaceId ? `/workspaces/${workspaceId}/code/source-control` : '',
  }));
  const codeEntryPath = workspaceId
    ? codeEntry.workspaceId === workspaceId ? codeEntry.path : `/workspaces/${workspaceId}/code/source-control`
    : undefined;
  const setCodeEntryPath = useCallback((path: string) => setCodeEntry({ workspaceId, path }), [workspaceId]);
  const [, refreshSectionLinks] = useState(0);
  const sectionHistory = useRef<{ workspaceId: string | null; pages: Record<string, { to: string; state?: unknown }> }>({ workspaceId, pages: {} });
  if (sectionHistory.current.workspaceId !== workspaceId) sectionHistory.current = { workspaceId, pages: {} };
  const section = workspaceId ? location.pathname.slice(`/workspaces/${workspaceId}/`.length).split('/')[0] : '';
  if (workspaceId && ['workspace-overview', 'projects', 'services', 'repositories', 'connection-skills', 'skills', 'articles'].includes(section) && !/\/(new|edit)$/.test(location.pathname)) {
    sectionHistory.current.pages[section] = { to: location.pathname + retainedSearch + location.hash, state: location.state };
  }
  const workspaceMenuTarget = (name: string) => sectionHistory.current.pages[name] || { to: `/workspaces/${workspaceId}/${name}` };
  const forgetWorkspacePage = (path: string) => {
    let changed = false;
    for (const [name, target] of Object.entries(sectionHistory.current.pages)) if (target.to.split(/[?#]/)[0] === path) { delete sectionHistory.current.pages[name]; changed = true; }
    if (changed) refreshSectionLinks(value => value + 1);
  };
  setWorkspaceId(workspaceId);

  const [workspace, setWorkspaceState] = useState<WorkspaceShellInfo | null>(null);
  const [breadcrumbParts, setBreadcrumbParts] = useState<string[]>(['工作空间']);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [drawerWorkspaceId, setDrawerWorkspaceId] = useState<string | null>(null);
  const [drawerAction, setDrawerAction] = useState<string | undefined>();
  const [drawerContext, setDrawerContext] = useState<Record<string, unknown>>({});
  const [exited, setExited] = useState(false);
  const [quitting, setQuitting] = useState(false);
  const [quitError, setQuitError] = useState('');
  const quitPending = useRef(false);
  const [installationInfoOpen, setInstallationInfoOpen] = useState(false);
  const updateEntryRef = useRef<UpdateEntryHandle>(null);
  const [restartPhase, setRestartPhase] = useState<null | 'watching' | 'timed-out' | 'failed'>(null);
  const [restartError, setRestartError] = useState('');
  const [harnessError, setHarnessError] = useState('');
  const [agentRestarting, setAgentRestarting] = useState(false);
  const agentRestartPending = useRef(false);
  const restartPending = useRef(false);
  const restartWatcher = useRef<AbortController | null>(null);
  const restartRequest = useRef<AbortController | null>(null);
  useEffect(() => () => {
    restartWatcher.current?.abort();
    restartRequest.current?.abort();
  }, []);
  const [taskListResetToken, setTaskListResetToken] = useState(0);
  const [navigationRevision, setNavigationRevision] = useState(0);
  const refreshNavigation = useCallback(() => setNavigationRevision((value) => value + 1), []);
  const [registryLoaded,setRegistryLoaded] = useState(false);
  const [registry, setRegistry] = useState<WorkspaceEntry[]>([]);
  const [workspaceRegistryRevision, setWorkspaceRegistryRevision] = useState(0);
  const [settingsWorkspaceId, setSettingsWorkspaceId] = useState<string | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const settingsRouteWorkspace = useRef(workspaceId);
  useEffect(() => {
    if (settingsRouteWorkspace.current !== workspaceId) {
      setSettingsOpen(false);
      settingsRouteWorkspace.current = workspaceId;
    }
  }, [workspaceId]);

  const preview = useMemo(() => readPreviewIdentity(), []);
  const webProfile = useMemo(() => readWebProfile(), []);
  const development = webProfile === 'development';

  useEffect(() => {
    document.body.classList.toggle('global-context', isGlobal);
    if (isGlobal) {
      setWorkspaceState(null);
      document.title = productTitle(webProfile);
      setBreadcrumbParts(['工作空间']);
    }
  }, [isGlobal, webProfile]);

  const workspaceHref = (suffix: string) => (
    workspaceId ? `/workspaces/${workspaceId}${suffix}` : '/'
  );

  const setWorkspace = useCallback((data: { workspace: { name: string }; rootPath: string }) => {
    setWorkspaceState({ name: data.workspace.name, rootPath: data.rootPath });
    document.title = `${data.workspace.name} · ${productTitle(webProfile)}`;
  }, [webProfile]);

  const openWorkspaceSettings = useCallback((id: string) => {
    setSettingsWorkspaceId(id);
    setSettingsOpen(true);
  }, []);

  const refreshWorkspaceRegistry = useCallback(() => setWorkspaceRegistryRevision(value => value + 1), []);

  const workspaceSettingsSaved = (id: string, data: WorkspaceResponse) => {
    if (id === activeWorkspaceId.current) setWorkspace(data);
    setRegistry(entries => entries.map(entry => entry.workspace?.id === id ? { ...entry, workspace: data.workspace } : entry));
    setWorkspaceRegistryRevision(value => value + 1);
  };

  const openAgentAction = useCallback((action?: string, context: Record<string, unknown> = {}) => {
    setDrawerWorkspaceId(workspaceId);
    setDrawerAction(action);
    setDrawerContext(context);
    setDrawerOpen(true);
  }, [workspaceId]);

  const closeAgentAction = useCallback(() => {
    setDrawerOpen(false);
    setDrawerAction(undefined);
    setDrawerContext({});
  }, []);

  // An action belongs to the workspace in which the user opened it.
  // Hide it synchronously on scope change, then discard its old context.
  const visibleDrawer = drawerOpen && drawerWorkspaceId === workspaceId;
  useEffect(() => {
    setDrawerOpen(false);
    setDrawerAction(undefined);
    setDrawerContext({});
  }, [workspaceId]);

  const resetTaskList = useCallback(() => {
    setTaskListResetToken((value) => value + 1);
  }, []);

  useEffect(() => {
    document.body.classList.toggle('drawer-open', visibleDrawer);
  }, [visibleDrawer]);

  useEffect(() => {
    const controller = new AbortController();
    void (async () => {
      try {
        const data = await workspaceApi.listRegistered({ signal: controller.signal });
        if (!controller.signal.aborted) {
          setRegistryLoaded(true);
          setRegistry((data.workspaces || []).map(entry=>({...entry,workspace:entry.workspace??undefined})));
        }
      } catch {
        if (!controller.signal.aborted) {
          setRegistry([]);
        }
      }
    })();
    return () => controller.abort();
  }, [workspaceRegistryRevision]);

  useEffect(() => {
    if (!workspaceId) return;
    const controller = new AbortController();
    setWorkspaceState(null);
    void workspaceApi.readById(workspaceId, { signal: controller.signal }).then((data) => {
      if (!controller.signal.aborted) setWorkspace(data);
    }).catch(() => { /* Page-level diagnostics remain available. */ });
    return () => controller.abort();
  }, [workspaceId, setWorkspace]);

  useEffect(() => { setNavigationOpen(false); }, [location.pathname, location.search]);

  const quit = async (ask = true) => {
    if (quitPending.current) return;
    quitPending.current = true;
    try {
      const ok = !ask || await confirmModal({
        title: development ? '停止 Web 服务？' : '退出 Buildr？',
        content: development
          ? '工作台和助手调度将停止，正在进行的验证、派发等操作可能中断。不会主动停止已由 Harness 接管的执行任务，但后续派发和结果复核需等 Web 服务重新启动。'
          : '退出 Buildr 后，本机服务将停止。确定退出吗？',
        okText: development ? '停止 Web 服务' : '退出',
        okButtonProps: { danger: true },
      });
      if (!ok) return;
      setQuitError(''); setQuitting(true);
      await runtimeSystemApi.quit();
      lifecycle('quit');
      setExited(true);
    } catch (error) {
      setQuitError(error instanceof Error ? error.message : development ? '请核对 Web 服务状态。' : '退出失败，请重试。');
    } finally {
      quitPending.current = false; setQuitting(false);
    }
  };

  const watchRestart = useCallback(async () => {
    lifecycle('restart');
    restartWatcher.current?.abort();
    const controller = new AbortController();
    restartWatcher.current = controller;
    let failure: RestartFailure | undefined;
    const status = await waitForRestart({
      url: window.location.origin + '/',
      previousToken: document.querySelector('meta[name="buildr-session"]')?.getAttribute('content') ?? null,
      signal: controller.signal,
      readStatus: signal => runtimeSystemApi.restartStatus(signal),
      onFailure: error => { failure = error; },
    });
    if (controller.signal.aborted || restartWatcher.current !== controller) return;
    restartWatcher.current = null;
    if (status === 'ready') {
      lifecycle('ready');
      window.location.reload();
      return;
    }
    setRestartError(failure?.message || '');
    setRestartPhase(status === 'failed' ? 'failed' : 'timed-out');
  }, []);

  const restartAgent = async () => {
    if (agentRestartPending.current || restartPending.current || quitPending.current) return;
    agentRestartPending.current = true;
    const controller = new AbortController();
    restartRequest.current = controller;
    try {
      const current = await withRestartRequest(signal => runtimeSystemApi.agentRuntime(signal), {signal:controller.signal,timeoutMs:5000});
      const ok = await confirmModal({
        title: development ? '重启 Harness 执行服务？' : '重启 Agent 执行服务？',
        content: development
          ? '只重启 Harness 执行服务，不重启 Web 服务。若有任务运行、待处理事项或正在切换版本，将拒绝重启。成功后页面会刷新，保留对话历史和账号，不会重发历史指令。'
          : '只重启独立执行服务，网页保持打开，对话历史与账号保留。有任务运行、待处理事项或版本切换时会拒绝重启；不会重发历史指令。',
        okText: development ? '重启 Harness 执行服务' : '重启执行服务',
        okButtonProps: { danger: true },
      });
      if (!ok) return;
      setAgentRestarting(true); setRestartError(''); setHarnessError('');
      await withRestartRequest(signal => runtimeSystemApi.restartAgent(current.generation,signal), {signal:controller.signal,timeoutMs:30000});
      window.location.reload();
    } catch (error) {
      if (controller.signal.aborted) return;
      const message = error instanceof Error ? error.message : '执行服务重启尚未确认，请重新读取后核对。';
      if (development) setHarnessError(message);
      else setRestartError(message);
    } finally { if (restartRequest.current === controller) restartRequest.current = null; agentRestartPending.current = false; setAgentRestarting(false); }
  };
  const restart = async () => {
    if (agentRestartPending.current || restartPending.current || quitPending.current) return;
    restartPending.current = true;
    let controller: AbortController | null = null;
    try {
      const ok = await confirmModal({
        title: development ? '重启 Web 服务？' : '重启 Buildr？',
        content: development
          ? '工作台将短暂断开连接，助手调度会暂停，部分验证等操作可能中断。不会主动停止已由 Harness 接管的执行任务。重启成功后页面会自动刷新，请核对操作结果。'
          : '重启会短暂断开网页连接，网页服务中的验证可能中断；独立智能体（Agent）执行服务不会被强制停止。确定重启吗？',
        okText: development ? '重启 Web 服务' : '重启',
        okButtonProps: { danger: true },
      });
      if (!ok) return;
      setRestartError('');
      controller = new AbortController();
      restartRequest.current = controller;
      await withRestartRequest(signal => runtimeSystemApi.restart(signal), { signal: controller.signal, timeoutMs: 5000 });
      if (controller.signal.aborted) return;
      setRestartPhase('watching');
      void watchRestart();
    } catch (error) {
      if (controller?.signal.aborted) return;
      if(transient(error)||(error as {code?:string})?.code==='restart_request_timeout'){setRestartPhase('watching');void watchRestart();return;}
      setRestartError(error instanceof Error ? error.message : '重启失败，请重试。');
      // A lost response does not establish whether the server accepted restart.
      // Keep reconnection available without sending another mutation blindly.
      if (restartPhase || typeof (error as { status?: unknown })?.status !== 'number') setRestartPhase('timed-out');
    } finally {
      if (restartRequest.current === controller) restartRequest.current = null;
      restartPending.current = false;
    }
  };

  const beginRestartWatch = useCallback(() => {
    setRestartPhase('watching');
    void watchRestart();
  }, [watchRestart]);

  const devUpdateCompleted = useCallback(() => {
    const controller = new AbortController();
    restartRequest.current = controller;
    void withRestartRequest(signal => runtimeSystemApi.restart(signal), { signal: controller.signal, timeoutMs: 5000 }).catch(() => {}).then(() => {
      if (controller.signal.aborted) return;
      if (restartRequest.current === controller) restartRequest.current = null;
      beginRestartWatch();
    });
  }, [beginRestartWatch]);

  const retryRestartWatch = () => {
    if (restartPhase !== 'timed-out') return;
    setRestartPhase('watching');
    void watchRestart();
  };

  const [managementPage, setManagementPageState] = useState<'list' | 'add' | undefined>(() => {
    const saved = readShellPage();
    return saved === 'workspaces' ? 'list' : saved === 'workspaces-add' ? 'add' : undefined;
  });
  const setManagementPage = useCallback((next?: 'list' | 'add') => {
    setManagementPageState(next);
    if (next === 'list') writeShellPage('workspaces');
    else if (next === 'add') writeShellPage('workspaces-add');
    else clearShellPageIf(['workspaces', 'workspaces-add']);
  }, []);
  const managementOpen = !!managementPage;
  const shellValue = {
    requestWorkspacePage,
    workspaceId,
    navigationRevision,
    refreshNavigation,
    workspace,
    setWorkspace,
    openWorkspaceSettings,
    openWorkspaceAddition: () => setManagementPage('add'),
    workspaceRegistryRevision,
    refreshWorkspaceRegistry,
    openAgentAction,
    breadcrumbParts,
    setBreadcrumbParts,
    taskListResetToken,
    resetTaskList,
    workspaceMenuTarget,
    forgetWorkspacePage,
    codeEntryPath,
    setCodeEntryPath,
  };

  const desktopMode = isDevelopmentDesktop();
  const cindyEmbed = useCindyEmbed();
  const desktopSidebar = useDesktopNativeSidebar();
  const embedPath = (path: string) => withCindyEmbed(path, cindyEmbed);
  const isDevelopmentWorkbench = isGlobal && location.pathname === '/development-workbench';
  const workbenchFilters = isDevelopmentWorkbench ? location.search : readWorkbenchTabFilters();
  const workbenchDestination = embedPath(`/development-workbench${workbenchFilters}`);

  const switchWorkspace = (id: string | null) => {
    if (!cindyEmbed && id && id === workspaceId) return;
    navigate(embedPath(id ? `/workspaces/${id}/tasks` : '/?catalog=1'), {state: {workAreaScope: true}});
  };

  const [addOpen, setAddOpen] = useState(false);
  const embeddedNavigation = cindyEmbed || desktopSidebar;
  const workspaceLabel = isGlobal ? (embeddedNavigation || location.pathname === '/development-workbench' ? '全部工作空间' : '选择工作空间') : (workspace?.name || '正在读取…');
  const workspaceMenuItems = [
    ...registry.map((entry) => {
      const id = entry.workspace?.id;
      const name = entry.workspace?.name || id || entry.rootPath;
      return {
        key: id || entry.rootPath,
        disabled: !id || entry.status !== 'ready',
        className: id === workspaceId ? 'workspace-switcher-current' : undefined,
        label: <span className="workspace-switcher-option" data-workspace-navigation={id} aria-current={id === workspaceId ? 'true' : undefined}>
          <span className="workspace-switcher-option-name" title={name}>{name}</span>
          <span className="workspace-switcher-option-check" aria-hidden="true">{id === workspaceId ? <CheckOutlined /> : null}</span>
        </span>,
        onClick: id ? () => switchWorkspace(id) : undefined,
      };
    }),
    { type: 'divider' as const },
    ...(workspaceId ? [{
      key: 'settings',
      icon: <SettingOutlined />,
      label: <span data-action="workspace-settings">工作空间设置</span>,
      onClick: () => openWorkspaceSettings(workspaceId),
    }] : []),
    {
      key: 'all',
      icon: <AppstoreOutlined />,
      label: <span data-workspace-navigation="all">{embeddedNavigation ? '全部工作空间' : '工作空间目录'}</span>,
      onClick: () => switchWorkspace(null),
    },
    ...embeddedNavigation ? [] : [
      {key: 'add', icon: <PlusOutlined />, label: '新增工作空间', onClick: () => setAddOpen(true)},
      {key: 'manage', icon: <AppstoreOutlined />, label: '工作空间管理', onClick: () => setManagementPage('list')},
    ],
  ];

  const desktopScope = useMemo(() => {
    if (!workspaceId) return null;
    if (workspace?.rootPath) {
      return { id: workspaceId, path: workspace.rootPath, name: workspace.name };
    }
    const entry = registry.find(item => item.workspace?.id === workspaceId);
    if (entry?.workspace && entry.rootPath) {
      return { id: entry.workspace.id, path: entry.rootPath, name: entry.workspace.name };
    }
    return undefined;
  }, [workspaceId, workspace, registry]);

  useEffect(() => {
    if (!desktopMode || desktopScope === undefined) return;
    reportDesktopWorkspace(desktopScope);
  }, [desktopMode, desktopScope]);

  if (exited) {
    return (
      <div className="exit-screen">
        <Typography.Title level={2}>{development ? '已请求停止 Web 服务' : 'Buildr 已退出'}</Typography.Title>
        <Typography.Paragraph type="secondary">
          {development ? '此页面已停止重连。要继续使用工作台，请重新启动 Web 服务后打开页面。' : '你可以关闭此页面；再次点击 Buildr 图标即可重新打开。'}
        </Typography.Paragraph>
      </div>
    );
  }

  if (restartPhase) {
    const service = development ? 'Web 服务' : 'Buildr';
    return (
      <div className="exit-screen" id="restart-screen">
        <Typography.Title level={2}>{restartPhase === 'watching' ? `正在重启 ${service}…` : restartPhase === 'failed' ? `${service} 重启失败` : '尚未确认重启完成'}</Typography.Title>
        <Typography.Paragraph type="secondary">
          {restartPhase === 'watching'
            ? '页面将在新实例就绪后自动刷新，请稍候。'
            : restartPhase === 'failed'
              ? '原服务仍可访问。你可以重新发起重启，或返回页面继续工作。'
              : '尚未从原地址检测到新页面。你可以继续连接；也可以重新打开 Buildr 应用，由应用查找当前服务地址。'}
        </Typography.Paragraph>
        {restartPhase === 'failed' ? (
          <>
            <Alert id="restart-buildr-error" type="error" showIcon message="重启未完成" description={restartError} />
            <Button id="restart-again" type="primary" onClick={() => void restart()}>重新重启</Button>
            <Button id="restart-return" onClick={() => { setRestartPhase(null); setRestartError(''); }}>返回页面</Button>
          </>
        ) : null}
        {restartPhase === 'timed-out' ? (
          <>
            {restartError ? <Alert type="warning" showIcon message="未能确认重启请求" description={restartError} /> : null}
            <Button id="restart-retry" type="primary" onClick={retryRestartWatch}>继续等待</Button>
          </>
        ) : null}
      </div>
    );
  }

  const returnItems = desktopMode ? [{ key: 'return-dsh', label: <span id="return-buildr-dsh">返回 DSH</span>, onClick: desktopReturnToHost() }] : [];
  const exitItems = webProfile === 'desktop' ? [] : [
    { key: 'quit', danger: true, icon: <CloseCircleOutlined />, label: <span id="quit-buildr">{development ? '停止 Web 服务…' : '退出 Buildr'}</span>, onClick: () => { void quit(); } },
  ];
  const maintenanceItems = [
    ...returnItems,
    // Embedded hosts without the product settings page still need installation details.
    ...(embeddedNavigation ? [{ key: 'installation-info', icon: <InfoCircleOutlined />, label: '安装信息', onClick: () => setInstallationInfoOpen(true) }] : []),
    ...(webProfile === 'desktop' ? [] : [
      { key: 'check-update', icon: <SyncOutlined />, label: <span id="check-buildr-update">{development ? '检查更新' : '检查更新…'}</span>, onClick: () => updateEntryRef.current?.check() },
      { key: 'restart', icon: <PoweroffOutlined />, disabled: Boolean(preview), title: preview ? '托管预览由开发工具重新启动' : undefined, label: <span id="restart-buildr">{development ? '重启 Web 服务…' : '重启 Buildr'}</span>, onClick: () => { void restart(); } },
      { key: 'restart-agent', icon: <SyncOutlined />, disabled: Boolean(preview) || agentRestarting, label: <span id="restart-buildr-harness">{development ? '重启 Harness 执行服务…' : '重启 Agent 执行服务'}</span>, onClick: () => { void restartAgent(); } },
      ...exitItems,
    ]),
  ];
  return (
    <AppShellContext.Provider value={shellValue}>
      <DesktopLinkFallbackNotice />
      {/* 交接的完成观察固定在壳层，离开服务页后仍按原对话与运行定义对齐结果。 */}
      <RuntimeConfigurationOutcome workspaceId={workspaceId} />
      <WorkspaceReadCacheProvider scopeKey={workspaceId || 'global'}>
      <WorkbenchPreferencesProvider workspaceId={workspaceId}>
      <DevelopmentHarnessShell hasWorkspace={workspaceId ? true : registryLoaded ? registry.some(entry=>!!entry.workspace) : undefined} about={<section aria-label="安装信息"><h2>Buildr</h2><InstallationInfo/></section>}
        agentMenuItems={[...returnItems, ...exitItems]}
        onManage={() => setManagementPage('list')} leaveManagement={() => setManagementPage(undefined)}
        management={managementOpen ? guiding=><WorkspaceManager guiding={guiding} directAdd={managementPage === 'add'}
          onLeave={() => setManagementPage(undefined)} onSaved={workspaceSettingsSaved} /> : undefined}
        workspaceControl={<WorkspaceSwitcher local workspaceName={workspaceLabel} workspaceMenuItems={workspaceMenuItems} />} workspaceOnly={cindyEmbed} workspaceId={workspaceId} conversation={headerAction => <ConversationWorkspace headerAction={headerAction} defaultWorkspaceId={workspaceId} workspaces={[{id:'@default',name:'默认工作空间',rootPath:''},...registry.flatMap(entry => entry.workspace ? [{id:entry.workspace.id,name:entry.workspace.name,rootPath:entry.rootPath}] : [])]} />}
        header={({mode, onModeChange, openComponents}) => <AppShellHeader managing={managementOpen} primaryNavigation="rail" developmentTopbar modeNavigation={
          embeddedNavigation && <nav className="development-mode-navigation" aria-label={cindyEmbed ? '主导航' : '产品模式'}>
            {!cindyEmbed && <button type="button" aria-current={mode === 'agent' ? 'page' : undefined}
              disabled={managementOpen} onClick={() => onModeChange('agent')}>智能体</button>}
            {cindyEmbed && <Link to={workbenchDestination} aria-current={mode === 'workbench' ? 'page' : undefined}
              onClick={event => {
                if (!event.defaultPrevented && event.button === 0 && !event.metaKey && !event.altKey && !event.ctrlKey && !event.shiftKey) {
                  onModeChange('workbench');
                }
              }}>工作台</Link>}
            <button type="button" aria-current={mode === (cindyEmbed ? 'workspace' : 'workbench') ? 'page' : undefined}
              disabled={managementOpen} onClick={() => onModeChange(cindyEmbed ? 'workspace' : 'workbench')}>{cindyEmbed ? '工作空间' : '工作台'}</button>
          </nav>
        } isGlobal={isGlobal} brandHref={embedPath(isGlobal ? '/' : workspaceHref('/tasks'))} development={webProfile === 'development'}
          workspaceName={workspaceLabel} workspaceMenuItems={workspaceMenuItems}
          showIdentity={embeddedNavigation || mode !== 'agent'}
          workspaceControl={embeddedNavigation ? undefined : <><strong className="development-domain">软件开发</strong><span inert={managementOpen}><WorkspaceSwitcher workspaceName={workspaceLabel} workspaceMenuItems={workspaceMenuItems} /></span></>}
          area={area} workbenchHref={workspaceHref('/tasks')} codeHref={codeEntryPath}
          workspaceDestination={{to:workspaceDestination.current.path,state:workspaceDestination.current.state}} actions={<>
            {!isGlobal && mode !== 'agent' ? <WorkbenchSearch key={workspaceId} /> : null}
            {!isGlobal ? <Button className="shell-menu-toggle" aria-label="打开导航菜单" icon={<MenuOutlined />} onClick={() => setNavigationOpen(true)} /> : null}
            {desktopMode && desktopSidebar && mode === (cindyEmbed ? 'workspace' : 'workbench') ? <Button type="text" className="harness-workspace-toggle" title="切换 DSH 工作区侧栏" aria-label="切换 DSH 工作区侧栏" icon={<WorkspacePanelIcon open={false} />} onClick={toggleDesktopRightSidebar} /> : null}
            <InstallationInfoDialog open={installationInfoOpen} onClose={() => setInstallationInfoOpen(false)} />
            <UpdateEntry openComponents={openComponents} ref={updateEntryRef} showEntry={mode !== 'agent'} enabled={webProfile !== 'desktop'} checkOnly={Boolean(preview)} openAgentAction={openAgentAction} onCompleted={webProfile === 'development' ? devUpdateCompleted : undefined} />
            {mode === 'agent' && desktopMode && embeddedNavigation && <Button type="text" id="return-buildr-dsh" onClick={desktopReturnToHost()}>返回 DSH</Button>}
            {mode !== 'agent' && maintenanceItems.length > 0 && <Dropdown menu={{items: maintenanceItems}}
              trigger={['hover', 'click']} placement="bottomRight">
              <Button id="more-actions" className="nav-more" aria-label="工作台维护" title="工作台维护" type="text" icon={<EllipsisOutlined />} loading={quitting || agentRestarting} />
            </Dropdown>}
            <div
              id="preview-identity"
              className={preview ? 'preview-identity' : 'preview-identity hidden'}
              aria-hidden={preview ? undefined : true}
              data-preview={preview
                ? `开发预览：${preview.instance} · ${preview.branch} · ${preview.head.slice(0, 12)}${preview.dirty ? ' · 有未提交修改' : ''}`
                : undefined}
              data-workspace-mode={preview?.workspaceMode}
              data-agent-digest={preview?.agent?.digest}
              data-frontend-source={preview?.frontendSource}
              title={preview?.worktree || undefined}
            >
              {preview ? (
                <>
                  <span className="preview-identity-label">开发预览</span>
                  <span>{preview.instance} · {preview.branch} · {preview.head.slice(0, 12)}{preview.dirty ? ' · 有未提交修改' : ''}</span>
                  {preview.workspaceMode ? <span>数据：{preview.workspaceMode === 'shared' ? '开发版工作空间' : '工作树快照（旧实例）'}{preview.reuse ? ` · 沿用 ${preview.reuse.source}` : ''}</span> : null}
                  {preview.agent ? <span>Agent：{preview.agent.digest.slice(0, 12)}{preview.agent.generation ? ` · generation ${preview.agent.generation}` : ''}{preview.agent.accepting ? ' · 已就绪' : ''}</span> : null}
                  {preview.frontendSource ? <span title={preview.frontendSource}>前端：工作树构建</span> : null}
                </>
              ) : null}
            </div>
            {!isGlobal && mode !== 'agent' && area !== 'workbench' ? (
              <Tooltip styles={{ root: { pointerEvents: 'none' } }} title="交给 Agent">
                <Button id="open-agent-action" aria-label="交给 Agent" type="primary" icon={<PlusOutlined />} onClick={() => openAgentAction()}>
                  交给 Agent
                </Button>
              </Tooltip>
            ) : null}
</>} />}>
        {visible => <WorkspaceSourceControlProvider workspaceId={workspaceId} active={!isGlobal && area === 'code' && visible}>
        <div className={"app-shell has-primary-navigation area-" + area}>
        {workspaceId&&!preview&&<WorkspacePreparationNotice key={workspaceId} workspaceId={workspaceId}/>}
        {quitError && <Alert id="quit-buildr-error" type="error" showIcon message={development ? '尚未确认 Web 服务停止' : 'Buildr 尚未退出'} description={quitError}
          action={<Button size="small" loading={quitting} onClick={() => void quit(development)}>{development ? '重试停止 Web 服务…' : '重试退出'}</Button>} />}
        {harnessError && <Alert id="restart-harness-error" type="error" showIcon message="未能确认 Harness 执行服务重启" description={harnessError}
          action={<Button size="small" loading={agentRestarting} onClick={() => void restartAgent()}>重试重启 Harness 执行服务…</Button>} />}
        {restartError && <Alert id="restart-buildr-error" type="error" showIcon message={development ? '未能确认 Web 服务重启请求' : '未能确认重启请求'} description={restartError}
          action={<Button size="small" onClick={() => { setRestartError(''); void restart(); }}>{development ? '重试重启 Web 服务…' : '重试重启'}</Button>} />}
        <AppShellFrame isGlobal={isGlobal} compactNavigation={compactNavigation} sidebarCollapsed={sidebarCollapsed} sidebarWidth={sidebarWidth} onSidebarResize={resizeSidebar} onToggleSidebar={() => { setSidebarCollapsed(value => !value); writeOptionalPreference('buildr.sidebar-collapsed', String(!sidebarCollapsed)); }} navigation={<AppNavigation key={workspaceId} />} navigationRail={workspaceId ? <AppPrimaryNavigation sidebarWidth={sidebarWidth} onSidebarResize={resizeSidebar} workspaceId={workspaceId} area={area} cindyEmbed={cindyEmbed} /> : undefined}>{/* Business content stays in the live adapter. */}<>{workspaceId ? <WorkspaceFileEditingProvider key={workspaceId} workspaceId={workspaceId}><ArticleEditorProvider workspaceId={workspaceId}><WorkspacePages workspaceId={workspaceId} renderResource={renderResource} navigationRequest={pageNavigationRequest} /></ArticleEditorProvider></WorkspaceFileEditingProvider> : <Outlet />}</></AppShellFrame>
      </div></WorkspaceSourceControlProvider>}
      </DevelopmentHarnessShell>
      {addOpen && <AddWorkspaceDialog open onClose={() => setAddOpen(false)} onProgress={() => {}} onSettled={refreshWorkspaceRegistry} />}

      {!isGlobal ? <Drawer title="导航" placement="left" width={280} open={navigationOpen}
        onClose={() => setNavigationOpen(false)} destroyOnClose>
        {navigationOpen ? <AppNavigation key={workspaceId} onNavigate={() => setNavigationOpen(false)} /> : null}
      </Drawer> : null}
      <div
        id="agent-action-backdrop"
        className={visibleDrawer ? '' : 'hidden'}
        onClick={closeAgentAction}
        aria-hidden
      />
      <DrawerShell
        id="agent-action-drawer"
        open={visibleDrawer}
        onClose={closeAgentAction}
        eyebrow="AGENT ACTION"
        title="交给 Agent"
        titleId="agent-action-title"
        sub="选择要由 Agent 完成的动作"
        closeAriaLabel="关闭"
        closeButtonId="close-agent-action"
        rootClassName="agent-action-shell"
      >
        <div id="agent-action-content">
          {visibleDrawer ? (
            <AgentActionDrawer
              initialAction={drawerAction}
              initialContext={drawerContext}
            />
          ) : null}
        </div>
      </DrawerShell>
      <WorkspaceSettingsDrawer open={settingsOpen} workspaceId={settingsWorkspaceId}
        onClose={() => setSettingsOpen(false)} onSaved={workspaceSettingsSaved} />
    </WorkbenchPreferencesProvider>
    </WorkspaceReadCacheProvider>
    </AppShellContext.Provider>
  );
}

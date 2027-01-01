import {PlansPage} from '../features/workbench/plans/Plans';
import {useReloadField, useReloadView} from '../lib/reload-view';
import {readShellPage, writeShellPage} from '../lib/shell-page-state';
import {useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode} from 'react';
import {useLocation, useNavigate, type Location} from 'react-router-dom';
import {Button, Dropdown, type MenuProps} from 'antd';
import {SlidersOutlined, CalendarOutlined, AppstoreOutlined, DownOutlined, CheckOutlined, AimOutlined, CheckSquareOutlined, ApartmentOutlined, CloseOutlined, CodeOutlined, FolderOpenOutlined, PlusOutlined} from '@ant-design/icons';
import {WorkspacePanelIcon} from '../../../buildr-harness-web/src/shell';
import {ResizablePanels} from '../components/ResizablePanels';
import {useAgentConversations} from '../features/harness-ui/AgentConversationsContext';
import {ASSISTANT_DEFAULT_RATIO} from '../features/workbench/assistant/assistant-view-state';
import {AssistantWorkArea, type AssistantDock} from './AssistantWorkArea';
import {AgentLauncher} from './AgentLauncher';
import {WORKSPACE_ROOT_REPOSITORY_ID} from '../features/code/code-file-read';
import {adjacentModule, canUseFiles, moduleDestination, moduleForPath, modules, restoredTabs, type AreaView, type WorkModule} from './work-area';
import {withCindyEmbed} from './cindy-embed';
import {WorkEnvironmentVisibleContext} from './work-environment-visibility';
import {toggleDesktopRightSidebar, useDesktopNativeSidebar} from './dsh-desktop';
import './development-harness-shell.css';
import './product-navigation.css';

const tools = {
  development: {title: '软件开发', icon: <CodeOutlined />},
  explorer: {title: '资源管理器', icon: <FolderOpenOutlined />},
  'source-control': {title: '源代码管理', icon: <ApartmentOutlined />},
};
type Mode = 'agent' | 'workbench' | 'workspace';
type HeaderLayout = {openComponents?:()=>void;mode: Mode; onModeChange(mode: Mode): void};

export function DevelopmentHarnessShell({hasWorkspace, header, management, about, agentMenuItems, onManage, leaveManagement, workspaceControl, children, conversation, workspaceId, workspaceOnly = false}: {
  hasWorkspace?: boolean;
  about?: ReactNode;
  agentMenuItems?: MenuProps['items'];
  workspaceControl?: ReactNode;
  onManage(): void;
  leaveManagement(): void;
  management?: (guiding:boolean)=>ReactNode;
  header: (layout: HeaderLayout) => ReactNode;
  children: (visible: boolean) => ReactNode;
  conversation: (headerAction: ReactNode) => ReactNode;
  workspaceId: string | null;
  /** Cindy owns the conversation; the embedded shell exposes workbench and workspace modes. */
  workspaceOnly?: boolean;
}) {
  const context = useAgentConversations();
  const location = useLocation(), navigate = useNavigate();
  const desktopSidebar = useDesktopNativeSidebar();
  const shared = !workspaceOnly && !desktopSidebar;
  const [sidebarTarget, setSidebarTarget] = useState<HTMLDivElement | null>(null);
  const [toggleTarget, setToggleTarget] = useState<HTMLDivElement | null>(null);
  const [workbenchExpanded, setWorkbenchExpanded] = useReloadField<boolean>('workbench:navigation', false);
  const [settingsTarget, setSettingsTarget] = useState<HTMLDivElement | null>(null);
  const [modelsTarget,setModelsTarget]=useState<HTMLElement|null>(null);
  const [modelsHeaderActions,setModelsHeaderActions]=useState<HTMLElement|null>(null);
  const [modelsOpen, setModelsOpen] = useState<boolean>(() => readShellPage() === 'models');
  const [plansOpen, setPlansOpen] = useState<boolean>(() => readShellPage() === 'plans');
  const guideKey='buildr.models.guide:'+(document.querySelector('meta[name="buildr-web-profile"]')?.getAttribute('content')||'local');
  const [guide,setGuide]=useState(()=>{try{return localStorage.getItem(guideKey);}catch{return null;}});
  const [leftSetup,setLeftSetup]=useReloadField<boolean>('models:left-setup',false);
  const checked=useRef(false);
  const progress=useCallback((stage:'workspace'|'done')=>{
    setGuide(stage);
    try{localStorage.setItem(guideKey,stage);}catch{/* Keep the current session usable. */}
  },[guideKey]);
  const reportModels=useCallback((usable:boolean,configured:boolean)=>{
    if(!shared||guide||hasWorkspace===undefined)return;
    if(usable||(!checked.current&&configured)){
      const onboarding=checked.current;
      progress(usable&&!hasWorkspace?'workspace':'done');
      if(onboarding&&hasWorkspace){setModelsOpen(false);writeShellPage(null);}
    }else if(!checked.current&&!leftSetup&&!management&&!plansOpen&&location.pathname==='/'&&!location.search){setModelsOpen(true);writeShellPage('models');}
    checked.current=true;
  },[shared,guide,hasWorkspace,progress,management,plansOpen,leftSetup,location.pathname,location.search]);
  useEffect(()=>{
    if(guide==='workspace'&&hasWorkspace){progress('done');setModelsOpen(false);leaveManagement();writeShellPage(null);}
  },[guide,hasWorkspace,progress,leaveManagement]);
  const [modelDestination,setModelDestination]=useState<{accountId?:string;connectionId?:string;components?:boolean}>();
  const openModels=(target?:typeof modelDestination)=>{
    leaveManagement();setPlansOpen(false);setModelsOpen(true);writeShellPage('models');setModelDestination(target??{});
  };
  const modelEntry=(expanded:boolean,close:()=>void)=><button type="button" className="product-models" aria-label="模型" title="模型" aria-pressed={modelsOpen}
    onClick={()=>{openModels();close();}}><SlidersOutlined/>{expanded&&<span>模型</span>}</button>;
  useLayoutEffect(() => {
    if (management || !shared) setPlansOpen(false);
    if (management && shared) setModelsOpen(false);
  }, [management, shared]);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const settings = shared && settingsOpen;
  const covered = settings;
  const pageOpen = modelsOpen || plansOpen || !!management;
  const leavePage = () => {
    setLeftSetup(true);
    setModelsOpen(false);
    setPlansOpen(false);
    writeShellPage(null);
    if (management) leaveManagement();
  };
  const agent = !workspaceOnly && context.open && context.full;
  const legacyPage = location.pathname === '/development-workbench';
  const workspaceLocation = useRef<Location | null>(null);
  const current = moduleForPath(workspaceId, location.pathname);
  const [expanded, expand] = useReloadField<boolean>('agent:tools', false);
  const [view, setView] = useReloadField<AreaView>('work-area:view', agent ? 'assistant' : 'module');
  const [assistant, register] = useState<AssistantDock | null>(null);
  const [target, setTarget] = useState<HTMLDivElement | null>(null);
  const reveal = useCallback(() => {setView('assistant'); expand(false);}, [setView, expand]);
  const launch = useCallback(() => {setView('launcher'); expand(true);}, [setView, expand]);
  // The conversation owns the split. Changing the work-area tab only swaps its contents.
  const activeAssistant = shared && assistant?.active ? assistant : null;
  useEffect(()=>{if(activeAssistant)setLeftSetup(true);},[!!activeAssistant,setLeftSetup]);
  const assistantTab = agent && activeAssistant && view === 'assistant' ? activeAssistant.tab : undefined;
  const open = !agent || (shared && (expanded || !!assistantTab));
  const strip = useRef<HTMLDivElement>(null);
  const pendingClose = useRef<{id: WorkModule; token: string} | null>(null);
  useLayoutEffect(() => {
    if (open && agent) strip.current?.querySelector('[aria-selected=true], .is-active')?.scrollIntoView({inline:'nearest', block:'nearest'});
  }, [open, agent, view, current, assistantTab]);
  const scope = activeAssistant ? activeAssistant.threadScope : context.conversation?.workspaceId;
  const filesReady = canUseFiles(workspaceId, scope, agent);
  const allowed = (id: WorkModule) => id === 'development' || filesReady;
  const home = agent && shared && view === 'launcher';
  const unavailable = agent && !assistantTab && !allowed(current) && !home;
  const showEngineering = open && !home && !assistantTab && !unavailable;

  // Keep locations in memory, scoped by actual workspace. Do not serialize router state (file opens,
  // previews, etc.) as preferences or commit a tab change before the navigation guard accepts it.
  const locations = useRef(new Map<string | null, Partial<Record<WorkModule, Location>>>());
  const saved = useReloadView('work-area:tabs:' + workspaceId, (): WorkModule[] => tabs);
  const [tabs, setTabs] = useState(() => restoredTabs(saved, workspaceId, current, view));
  useLayoutEffect(() => {
    if (!agent && shared && view !== 'launcher' && !assistantTab) {
      setTabs(old => old.includes(current) ? old : [...old, current]);
    }
  }, [agent, shared, view, assistantTab, current]);
  const previous = useRef({location, workspaceId});
  useLayoutEffect(() => {
    if (!legacyPage) workspaceLocation.current = location;
    const before = previous.current;
    previous.current = {location, workspaceId};
    const changedScope = workspaceId !== before.workspaceId;
    if (changedScope) setTabs([current]);
    if (!shared) return;
    const pages = locations.current.get(workspaceId) ?? {};
    pages[current] = location;
    locations.current.set(workspaceId, pages);
    if (before.location.key === location.key) return;
    // Replacing the catalog's layout marker is not a new work object.
    if (before.location.pathname === '/' && location.pathname === '/' &&
        new URLSearchParams(before.location.search).get('catalog') === new URLSearchParams(location.search).get('catalog')) return;
    const closing = pendingClose.current;
    pendingClose.current = null;
    setTabs(old => {
      const kept = !changedScope && closing && location.state?.agentClose === closing.token
        ? old.filter(id => id !== closing.id) : old;
      return kept.includes(current) ? kept : [...kept, current];
    });
    // A remembered page may itself have come from a workspace selection. Reopening
    // it within this scope is a module activation, not another scope change.
    if (changedScope && location.state?.workAreaScope && view !== 'launcher') return;
    setView('module');
    if (agent) expand(true);
  }, [agent, location, workspaceId, legacyPage, current, shared, view, setView, expand]);

  useEffect(() => {
    if (workspaceOnly || location.pathname !== '/' || window.location.search !== location.search) return;
    const params = new URLSearchParams(location.search);
    if (params.get('catalog') !== '1') return;
    const focus = agent ? 'agent' : null;
    if (params.get('mode') === focus || (!focus && params.get('mode') !== 'agent')) return;
    if (focus) params.set('mode', focus);
    else params.delete('mode');
    navigate({pathname: location.pathname, search: params.toString(), hash: location.hash}, {replace: true, state: location.state});
  }, [workspaceOnly, location, agent, navigate]);

  // The inactive mode's layout belongs to this tab, not to the current panel or a new deep link.
  const [sidebarOpen, rememberSidebar] = useReloadField<boolean>('workbench:sidebar', !shared);
  const selectMode = (mode: Mode) => {
    leavePage();
    if (!workspaceOnly) {
      if (agent === (mode === 'agent')) return;
      if (agent) {
        context.setFull(false);
        context.setOpen(sidebarOpen);
      } else {
        rememberSidebar(context.open);
        setWorkbenchExpanded(false);
        context.restoreAgentMode();
      }
    } else if (mode === 'workspace' && legacyPage) {
      const last = workspaceLocation.current;
      if (last) navigate(withCindyEmbed(last.pathname + last.search + last.hash, true), {state: last.state});
      else navigate(withCindyEmbed('/?catalog=1', true));
    }
  };
  const activate = (id: WorkModule, closing?: WorkModule) => {
    if (!allowed(id)) return;
    if (id === current) {
      setTabs(old => old.includes(id) ? old : [...old, id]);
      setView('module');
      expand(true);
      return;
    }
    const to = moduleDestination(workspaceId, id, locations.current.get(workspaceId)?.[id]);
    if (!to) return;
    const state = 'state' in to ? to.state : null;
    if (closing) {
      const token = crypto.randomUUID();
      pendingClose.current = {id: closing, token};
      navigate(to, {state: {...state, agentClose: token}});
    } else navigate(to, {state});
  };
  const fallback = () => {
    if (activeAssistant) activeAssistant.select('goals');
    else { setView('assistant'); expand(false); }
  };
  const availableTab = () => tabs.includes(current) && allowed(current) ? current : tabs.find(allowed);
  const close = (id: WorkModule) => {
    if (agent && showEngineering && id === current) {
      const next = adjacentModule(tabs, id, allowed);
      if (next) return activate(next, id);
    }
    setTabs(old => old.filter(tab => tab !== id));
    if (id === current && !assistantTab && (!agent || !home)) {
      if (!agent) launch();
      else fallback();
    }
  };
  const lastAssistant = useRef<{key: string; tab: NonNullable<AssistantDock['tab']>} | null>(null);
  const collapse = () => {
    if (activeAssistant && assistantTab) {
      lastAssistant.current = {key: activeAssistant.ratioKey, tab: assistantTab};
      activeAssistant.hide();
    }
    expand(false);
  };
  const title = (id: WorkModule) => id === 'development' && !workspaceId
    ? legacyPage ? '目标管理' : '软件开发 · 空间目录' : tools[id].title;
  const toggle = () => {
    if (open) collapse();
    else if (view === 'assistant' && activeAssistant && lastAssistant.current?.key === activeAssistant.ratioKey) {
      activeAssistant.select(lastAssistant.current.tab);
    } else if (view === 'launcher') expand(true);
    else {
      const next = availableTab();
      if (next) activate(next);
      else if (activeAssistant) activeAssistant.select('goals');
      else activate('development');
    }
  };
  const label = open ? '收起对话工作区' : '打开对话工作区';
  const headerAction = agent ? (desktopSidebar
    ? <Button type="text" className="harness-workspace-toggle" title="切换 DSH 工作区侧栏" aria-label="切换 DSH 工作区侧栏"
      icon={<WorkspacePanelIcon open={false}/>} onClick={toggleDesktopRightSidebar} />
    : <Button type="text" className="harness-workspace-toggle" title={label} aria-label={label}
      aria-expanded={open} aria-controls="development-conversation-workspace" icon={<WorkspacePanelIcon open={open}/>}
      onClick={toggle} />) : null;

  // Navigation reserves its own column outside the split.

  const workMinimum = 320;
  const minChat = 360;
  const modeMenu = <Dropdown trigger={['click']} placement="bottomLeft" menu={{
    selectable: true, selectedKeys: [agent ? 'agent' : 'workbench'],
    items: [...(['agent', 'workbench'] as const).map(key => ({
      key, label: key === 'agent' ? '智能体' : '工作台',
      icon: (key === 'agent') === agent ? <CheckOutlined aria-hidden /> : <span/>,
      onClick: () => selectMode(key),
    })), ...(agent && agentMenuItems?.length ? [{type: 'divider' as const}, ...agentMenuItems] : [])],
  }}>
    <button type="button" className="development-mode-menu" aria-label={`产品模式：${agent ? '智能体' : '工作台'}`} aria-haspopup="menu">
      {agent ? '智能体' : '工作台'} <DownOutlined/>
    </button>
  </Dropdown>;
  const chat = <div className="development-conversation-slot" hidden={workspaceOnly}>
    <AssistantWorkArea.Provider value={shared ? {
      navigation: {
        modelDestination, openModels, firstSetup: !guide, models: modelsTarget, modelsHeaderActions, onModelsReady: reportModels, settings: settingsTarget, about, onSettingsChange: setSettingsOpen,
        sidebar: sidebarTarget, toggle: toggleTarget, covered, modeMenu, workspaceEntry: null,
        page: {
          active: pageOpen,
          leave: leavePage,
          renderEntry: (expanded, closeOverlay) => (<>
            <button type="button" className="product-plans" aria-label="计划" title="计划" aria-pressed={plansOpen}
              onClick={() => { setModelsOpen(false); leaveManagement(); setPlansOpen(true); writeShellPage('plans'); closeOverlay(); }}>
              <CalendarOutlined/>{expanded && <span>计划</span>}
            </button>
            {modelEntry(expanded, closeOverlay)}
            <button type="button" className="product-workspaces" aria-label="工作空间" title="工作空间" aria-pressed={!!management}
              onClick={() => { setModelsOpen(false); setPlansOpen(false); onManage(); writeShellPage('workspaces'); closeOverlay(); }}>
              <AppstoreOutlined/>{expanded && <span>工作空间</span>}
            </button>
          </>),
        },
        reservedWidth: agent ? (open ? workMinimum : 0) : (context.open ? context.width : 0) + 52,
        workbenchExpanded, setWorkbenchExpanded,
      },
      workspaceId, target, open, assistantTabSelected: !!assistantTab, register, reveal, headerAction} : null}>
      {conversation(headerAction)}
    </AssistantWorkArea.Provider>
  </div>;
  const launcherOrigin = useRef<typeof lastAssistant.current>(null);
  const addTab = () => {
    if (!home) launcherOrigin.current = agent && activeAssistant && assistantTab
      ? {key: activeAssistant.ratioKey, tab: assistantTab} : null;
    launch();
  };
  const closeLauncher = () => {
    const origin = launcherOrigin.current;
    if (origin && activeAssistant && origin.key === activeAssistant.ratioKey) {
      return activeAssistant.select(origin.tab);
    }
    const next = availableTab();
    if (next) activate(next);
    else fallback();
  };
  const pinned = activeAssistant && <div role="tablist" aria-label={activeAssistant.name + '工作台'} className="bot-workbench-tabs">
        <button type="button" role="tab" aria-selected={assistantTab === 'goals'} onClick={() => activeAssistant.select('goals')}>{agent && <AimOutlined/>}目标</button>
        <button type="button" role="tab" aria-selected={assistantTab === 'tasks'} onClick={() => activeAssistant.select('tasks')}>{agent && <CheckSquareOutlined/>}任务{!!activeAssistant.questions && <small>待回答 {activeAssistant.questions}</small>}{activeAssistant.waiting > 0 && <small>{activeAssistant.waiting}</small>}</button>
        <button type="button" role="tab" aria-label="计划" aria-selected={assistantTab === 'plans'} onClick={() => activeAssistant.select('plans')}>{agent && <CalendarOutlined/>}计划</button>
    </div>;
  const tabItems =
      <div className="harness-workspace-tabs" aria-label="已打开的工作区模块">{tabs.map(id => {
        const active = showEngineering && id === current;
        return <div key={id} className={'harness-workspace-tab' + (active ? ' is-active' : '')}>
          <button type="button" className="development-tool-tab" disabled={!allowed(id)} aria-label={title(id)} title={title(id)} aria-pressed={active}
            onClick={() => activate(id)}>{tools[id].icon}<span>{title(id)}</span></button>
          <Button type="text" size="small" aria-label={'关闭' + title(id) + '标签'} icon={<CloseOutlined/>} onClick={() => close(id)} />
        </div>;
      })}
        {agent && home && <div className="harness-workspace-tab is-active">
          <button type="button" className="development-tool-tab" aria-pressed="true" onClick={launch}><PlusOutlined/>新标签页</button>
          <Button type="text" size="small" aria-label="关闭新标签页" icon={<CloseOutlined/>} onClick={closeLauncher}/>
        </div>}
      </div>;
  const cards = <nav aria-label="工作区内容">{modules.map(id => <button key={id} type="button" disabled={!allowed(id)} onClick={() => activate(id)}>
        <span aria-hidden="true">{tools[id].icon}</span><strong>{title(id)}</strong>{tabs.includes(id) && <small>已打开</small>}
      </button>)}
        {assistant && !assistant.active && <button type="button" onClick={() => assistant.select('goals')}><AimOutlined/><strong>切到{assistant.name}</strong><small>目标与任务</small></button>}
      </nav>;
  const workArea = <section className="development-engineering-region" id="development-conversation-workspace"
    aria-label={agent ? '对话工作区' : '工作台'} hidden={!open}>
    {agent && shared && <header className="harness-workspace-bar">
      {pinned}
      {!assistantTab && workspaceControl}
      <div ref={strip} className="agent-tab-strip">{tabItems}</div>
      <Button className="harness-workspace-add" type="text" size="small" aria-label="打开工作区模块" title="新建标签页" aria-expanded={home} icon={<PlusOutlined/>} onClick={addTab} />
      {agent && <Button className="agent-panel-collapse" size="small" type="text" title={assistantTab ? '收起目标' : '收起工作区'} aria-label={assistantTab ? '收起目标' : '收起工作区'} icon={<CloseOutlined/>} onClick={collapse} />}
    </header>}
    {unavailable && <div className="harness-workspace-home">当前对话无法访问此空间的工作标签，请切换工作空间或选择其他标签。</div>}
    {home && agent && open && <AgentLauncher key={filesReady ? workspaceId : null} workspaceId={filesReady ? workspaceId : null}
      hint={workspaceId ? '对话来源与当前空间不同，请先切换工作空间。' : '选择工作空间后即可搜索文件。'}
      openFile={path => navigate(`/workspaces/${workspaceId}/code/explorer`, {state: {revealFileTree:true, codeEntry: {
        file:{repositoryId:WORKSPACE_ROOT_REPOSITORY_ID, path}, from:{pathname:location.pathname, search:location.search, hash:location.hash}
      }}})}>{cards}</AgentLauncher>}
    <div className="development-assistant-slot" ref={setTarget} hidden={!assistantTab}/>
    <div className="development-engineering-content" hidden={!showEngineering}>
      <WorkEnvironmentVisibleContext.Provider value={showEngineering && !covered && !pageOpen}>{children(showEngineering && !covered && !pageOpen)}</WorkEnvironmentVisibleContext.Provider>
    </div>
  </section>;
  const mode = workspaceOnly ? (legacyPage ? 'workbench' : 'workspace') : (agent ? 'agent' : 'workbench');
  return <div className={'development-work-environment-shell app-shell' + (agent ? ' is-workbench' : ' is-workspace')
    + (workspaceOnly ? ' is-workspace-only' : '') + (agent && open ? ' has-workbench-tools' : '') + (shared ? ' has-product-navigation' : '') + (settings ? ' is-settings-page' : '')
    + (agent && open && activeAssistant ? ' has-assistant-split' : '') + (!context.open ? ' is-conversation-collapsed' : '') + (context.side === 'left' ? ' is-conversation-left' : '')}
    style={{'--development-conversation-width': `${context.width}px`} as CSSProperties}>
    {shared && <div className="development-settings-page" ref={setSettingsTarget} />}
    {header({mode, onModeChange: selectMode,openComponents:shared?()=>openModels({components:true}):undefined})}
    {shared && <>
      <div className="development-sidebar-toggle" ref={setToggleTarget} hidden={covered}/>
      <div className="development-sidebar" ref={setSidebarTarget} inert={covered}/>
    </>}
    <div className="development-shell-body" hidden={pageOpen} inert={covered || pageOpen}>
      <ResizablePanels className="work-area-split" fluid={agent && shared} first={chat} second={workArea} firstHidden={workspaceOnly} secondHidden={!open}
        minFirst={minChat} minSecond={workMinimum} initialRatio={activeAssistant ? ASSISTANT_DEFAULT_RATIO : 0.52}
        storageKey={activeAssistant?.ratioKey ?? 'buildr.work-area.ratio'}
        separatorLabel={activeAssistant ? '调整助手与工作区宽度' : '调整对话与工作区宽度'}/>
    </div>
    {modelsOpen && shared && <section className="plans-page models-page" hidden={covered} aria-label="模型">
      <div className="plans-list models-page-list">
        <div className="plans-toolbar">
          <h2 className="models-page-heading"><SlidersOutlined aria-hidden="true"/> 模型</h2>
          <div className="plans-controls models-page-controls" ref={setModelsHeaderActions}/>
        </div>
        {!guide && <p className="models-guide-line"><strong>① 连接模型</strong>　→　② 创建工作空间　→　③ 开始使用</p>}
        {guide==='workspace'&&<p className="models-guide-line">✓ 已连接模型　<Button type="primary" onClick={()=>{setModelsOpen(false);onManage();}}>创建工作空间 →</Button></p>}
        <div className="models-content" ref={setModelsTarget}/>
      </div>
    </section>}
    {plansOpen && !covered && <PlansPage/>}
    {!covered && management?.(guide==='workspace')}
  </div>;
}

import {reconnecting as reconnectMessage,transient,checkActive,exited} from '../../network.ts';
import { useConversationHost } from '../../integration/ConversationHost';
import { createStreamingSeenScheduler, findDisplayedUnseenConversation, refreshSeenActivity, resolveSeenRefreshTarget } from './seen-activity-refresh.ts';
import { recordSeenActivity, type SeenActivityMap } from './conversation-seen-hold.ts';
import { createVisiblePoller } from '../../lib/visible-poller.ts';
import { activityPollMs } from './activity-polling.ts';
import { usePageVisibility } from './usePageVisibility.ts';
import { modelCatalogRefreshMs } from './page-visibility.ts';
import { readParticipationRun } from './participation-navigation.ts';
import { locateConversationContent } from './conversation-reading.ts';
import { retainObservation } from './retain-observation.ts';
import { createConversationHistoryCache, conversationHistorySignature, activityWorkspaceSignatures, type ConversationHistoryCache } from './conversation-history-page.ts';
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { ConnectionDiscovery, type ConnectionDiscoveryState } from './connection-discovery.ts';
import { agentConversationsApi, type ConversationPage, type AgentConversationsClient } from './api/agent-conversations-api.ts';
import { canSplitFocusHistory, conversationObservationKey, needsConversationObservation, nextConversationPanel, createdConversationVisibility, isCurrentConversationEvent, mergeConversationView, prependConversationEntries, rememberContextReport, resolveInitialStandaloneView, sameConversationSelection, shouldPreserveFocusHistory, type ConversationContextReport, type ConversationSelection } from './conversation-state.ts';
import { readOptionalPreference, writeOptionalPreference } from '../../lib/optional-preferences.ts';
import type { CatalogModel, ConnectionView, ConversationEvent, ConversationView, PendingConversation } from './types.ts';
import { conversationProductActionSelection, recoverConversationProductAction, startConversationProductAction } from './conversation-product-action.ts';
import { firstConversationSubmissions } from './conversation-first-submission.ts';
import { readConversationModelPreference, readConversationModulePreference } from './conversation-preferences.ts';
import { startConversationRecoveryRead } from './conversation-observation-fallback.ts';

type Scope = {workspaceId: string; conversationId: string};
export type DraftScope = {workspaceId: string; taskId?: string;taskLinks?:{workspaceId:string;taskId:string}[]};
type VisibilityOptions={preserveVisibility?:boolean;preserveHistoryView?:boolean;preserveSurface?:boolean};
export type TextConversationActionInput = {workspaceId: string; cwd: string; text: string};
export type TextConversationActionResult =
  | {status: 'started'; conversation: ConversationView}
  | {status: 'recovering'; reason: 'existing-submission' | 'submission-unknown'; conversation?: ConversationView; message: string}
  | {status: 'unavailable' | 'failed' | 'busy'; message: string};
export type AgentConversationsContextValue = {
  activityCounts:ConversationPage['activityCounts'];activityStats:ConversationPage['stats'];activityRows:ConversationView[];activityTotal:number;activityCursor?:string;activityError:string;activityTick:number;activityWorkspaceTicks?:Record<string,number>;
  historyWorkspaceId:string|null|undefined;openHistory(workspaceId?:string|null,options?:VisibilityOptions):void;
  historyCache?:ConversationHistoryCache;
  seenActivities?:SeenActivityMap;
  refreshActivity():Promise<void>;loadMoreActivity():Promise<void>;markSeen(value:ConversationView):Promise<void>;

  api: AgentConversationsClient; reconnecting:boolean; recovering:boolean; open: boolean; side: 'left' | 'right'; full: boolean; view: 'conversation' | 'history';
  focusView?: 'conversation' | 'history';
  restoreFocusView?(view: 'conversation' | 'history'): void;
  setHistoryFits?(fits: boolean): void;
  connectionsReady?:boolean; connectionsLoading?:boolean; connectionsError?:string;
  scope: Scope | null; draftScope: DraftScope | null; conversation: ConversationView | null; connections: ConnectionView[]; pending: PendingConversation[];
  /** Latest real context-usage report retained for the open conversation; optional for isolated view providers. */
  contextReport?: ConversationContextReport | null;
  modelCatalog:CatalogModel[]; modelCatalogReady:boolean; modelCatalogError:string; refreshModelCatalog():Promise<void>;
  loading: boolean; error: string; streamError: string; settings: boolean;
  quotaSettingsRequest?: number; openQuotaSettings?(): void;
  setSettings(value: boolean): void; setOpen(value: boolean): void; setFull(value: boolean): void; setView(value: 'conversation' | 'history'): void; move(): void;
  openGlobal(): void; toggle(): void; toggleView(view:'conversation'|'history'):void; openConversation(workspaceId: string, conversationId: string,options?:VisibilityOptions): Promise<void>; newConversation(options?:VisibilityOptions&{scope?:DraftScope|null}): void;
  refresh(): Promise<void>; refreshConnections(): Promise<void>; refreshPending(): Promise<void>; apply(value: ConversationView, observedRevision?:string): void; prependEntries(value: ConversationView): void; updateConnection(value: ConnectionView): void;
  locateParticipation?(workspaceId:string,conversationId:string,runId:string):Promise<void>;
  selectionGeneration:number; getSelection():ConversationSelection; isSelectionCurrent(selection:ConversationSelection):boolean;
  create(input: {workspaceId: string; cwd?: string; taskId?: string},selection?:ConversationSelection): Promise<ConversationView>;
  /** 产品动作入口在纯展示宿主中可选；真实宿主复用首条提交与恢复记录。 */
  productActionPending?: boolean; productActionError?: string;
  firstSubmissionStore?: ReturnType<typeof firstConversationSubmissions>;
  startTextConversation?(input: TextConversationActionInput): Promise<TextConversationActionResult>;
};
const Context = createContext<AgentConversationsContextValue | null>(null);
type ShellValue=Pick<AgentConversationsContextValue,'open'|'view'|'full'|'pending'|'openGlobal'|'toggle'|'toggleView'|'setSettings'|'newConversation'>;
const ShellContext=createContext<ShellValue|null>(null);

/** A pure view binding allows isolated callers to supply data and operations without host initialization. */
export function AgentConversationsViewProvider({value,children}:{value:AgentConversationsContextValue;children:ReactNode}) {
  return <ShellContext.Provider value={value}><Context.Provider value={value}>{children}</Context.Provider></ShellContext.Provider>;
}
const panelProfile = () => (typeof document === 'undefined' ? 'local' : document.querySelector('meta[name="buildr-web-profile"]')?.getAttribute('content') || 'local');
const panelStateKey = () => 'buildr.agent-conversation.panel:' + panelProfile();
const fullPreferenceKey = () => 'buildr.agent-conversation.full:' + panelProfile();
const focusHistoryPreferenceKey = () => 'buildr.agent-conversation.focus-history:' + panelProfile();
const standaloneHistoryOpenKey = () => 'buildr.harness-standalone.history-open:' + panelProfile();
const standaloneHistorySessionKey = () => 'buildr.harness-standalone.history-session:' + panelProfile();
function readStandaloneHistoryPreference(): string | null {
  const persisted = readOptionalPreference(standaloneHistoryOpenKey());
  if (persisted === 'true' || persisted === 'false') return persisted;
  try {
    const session = sessionStorage.getItem(standaloneHistorySessionKey());
    if (session === 'true' || session === 'false') return session;
  } catch { /* Storage unavailable */ }
  return null;
}
function writeStandaloneHistoryPreference(open: boolean): void {
  const value = String(open);
  writeOptionalPreference(standaloneHistoryOpenKey(), value);
  try {
    sessionStorage.setItem(standaloneHistorySessionKey(), value);
  } catch { /* Storage unavailable */ }
}
type SavedPanelState = { open: boolean; full?: boolean; view?: 'conversation' | 'history'; scope: Scope | null };
function savedPanel(): SavedPanelState {
  try {
    const parsed = JSON.parse(sessionStorage.getItem(panelStateKey()) || 'null');
    const full = typeof parsed?.full === 'boolean' ? parsed.full : undefined;
    const view = parsed?.view === 'conversation' || parsed?.view === 'history' ? parsed.view : undefined;
    return {
      open: parsed?.open === true,
      full,
      view,
      scope: typeof parsed?.scope?.workspaceId === 'string' && typeof parsed?.scope?.conversationId === 'string' ? parsed.scope : null,
    };
  } catch {
    return { open: false, scope: null };
  }
}
function savePanel(open: boolean, scope: Scope | null, full?: boolean, view?: 'conversation' | 'history') {
  try {
    sessionStorage.setItem(panelStateKey(), JSON.stringify({ open, scope, ...(full !== undefined ? { full } : {}), ...(view !== undefined ? { view } : {}) }));
  } catch { /* Input remains usable when browser storage is denied. */ }
}
function canSplitCurrentHistoryPanel(viewportWidth: number): boolean {
  if (typeof document === 'undefined') return canSplitFocusHistory(Math.max(0, viewportWidth - 52), viewportWidth);
  const panel = document.getElementById('agent-conversation-panel');
  if (panel?.dataset.canSplitHistory === 'true') return true;
  if (panel?.dataset.canSplitHistory === 'false') return false;
  const panelWidth = panel?.getBoundingClientRect().width || Math.max(0, viewportWidth - 52);
  return canSplitFocusHistory(panelWidth, viewportWidth);
}
function currentFocusSplitPreservesHistory(full: boolean, view: 'conversation' | 'history'): boolean {
  if (typeof window === 'undefined' || typeof document === 'undefined') return shouldPreserveFocusHistory(full, view);
  if (!full || view !== 'history') return false;
  return canSplitCurrentHistoryPanel(window.innerWidth);
}

export function AgentConversationsProvider({children, client = agentConversationsApi, initialLayout, standalone = false}: {children: ReactNode; client?: AgentConversationsClient; initialLayout?: {open: boolean; full: boolean; view: 'conversation' | 'history'}; standalone?: boolean}) {
  const [initialPanel] = useState(() => {
    const saved = {...savedPanel(), ...initialLayout};
    if (!standalone) return saved;
    const viewportWidth = typeof window === 'undefined' ? 1280 : window.innerWidth;
    const panelWidth = Math.max(0, viewportWidth - 52);
    return {
      ...saved,
      open: true,
      full: true,
      view: initialLayout?.view ?? resolveInitialStandaloneView(readStandaloneHistoryPreference(), panelWidth, viewportWidth),
    };
  });
  const initialFull = standalone ? true : (initialPanel.full ?? (readOptionalPreference(fullPreferenceKey()) === 'true' || readOptionalPreference('buildr.harness-panel-full') === 'true'));
  const initialView: 'conversation' | 'history' = standalone
    ? (initialPanel.view ?? 'history')
    : (initialFull && (initialPanel.view === 'history' || (initialPanel.view === undefined && (readOptionalPreference(focusHistoryPreferenceKey()) === 'true' || readOptionalPreference('buildr.harness-panel-view') === 'history'))) ? 'history' : 'conversation');
  const historyCache=useMemo(createConversationHistoryCache,[client]);
  const [open, setOpenState] = useState(initialPanel.open), [full, setFullState] = useState(initialFull), fullRef = useRef(initialFull), [layoutView, setViewState] = useState<'conversation' | 'history'>(initialView), viewRef = useRef<'conversation' | 'history'>(initialView);
  const [scope, setScope] = useState<Scope | null>(null);
  const scopeRef = useRef(scope);
  const visibility=useRef({open:initialPanel.open,version:0});
  // A temporarily narrow host shows the chat, unless the user navigated to the list.
  // Keep the requested split in the host so it can reserve its minimum again on resize.
  const {modeSwitchInHost: hosted, canReserveHistory, workSurface: surface} = useConversationHost();
  // Layout measurements must not replace openConversation and replay initial selection.
  const reserveHistory = useRef(canReserveHistory);
  reserveHistory.current = canReserveHistory;
  const [historyFits, setFits] = useState(true);
  const [previewHistory, preview] = useState(false);
  const setHistoryFits = useCallback((fits: boolean) => {
    setFits(fits);
    if (fits) preview(false);
  }, []);
  const narrow = hosted && full && !historyFits;
  const view = narrow ? (previewHistory ? 'history' : 'conversation') : layoutView;
  const restoreFocusView = useCallback((next: 'conversation' | 'history') => {
    viewRef.current = next;
    setViewState(next);
    if (standalone) {
      const viewportWidth = typeof window === 'undefined' ? 1280 : window.innerWidth;
      if (next === 'history' || canSplitCurrentHistoryPanel(viewportWidth)) {
        writeStandaloneHistoryPreference(next === 'history');
      }
    } else {
      writeOptionalPreference(focusHistoryPreferenceKey(), fullRef.current && next === 'history' ? 'true' : 'false');
    }
    savePanel(visibility.current.open, scopeRef.current, fullRef.current, next);
  }, [standalone]);
  const setView = useCallback((value: 'conversation' | 'history' | ((current: 'conversation' | 'history') => 'conversation' | 'history')) => {
    const next = typeof value === 'function' ? value(viewRef.current) : value;
    if (hosted && fullRef.current && !canSplitCurrentHistoryPanel(window.innerWidth)) {
      preview(next === 'history');
      if (next === 'conversation' || reserveHistory.current === false || !canSplitFocusHistory(window.innerWidth - 52, window.innerWidth)) return;
    }
    restoreFocusView(next);
  }, [hosted, restoreFocusView]);
  const setFull = useCallback((value: boolean | ((current: boolean) => boolean)) => {
    const next = typeof value === 'function' ? value(fullRef.current) : value;
    if (standalone && !next) return;
    preview(false);
    fullRef.current = next;
    setFullState(next);
    if (!standalone) {
      writeOptionalPreference(fullPreferenceKey(), String(next));
      if (!next) {
        viewRef.current = 'conversation';
        setViewState('conversation');
        writeOptionalPreference(focusHistoryPreferenceKey(), 'false');
      } else {
        writeOptionalPreference(focusHistoryPreferenceKey(), viewRef.current === 'history' ? 'true' : 'false');
      }
    }
    savePanel(visibility.current.open, scopeRef.current, next, viewRef.current);
  }, [standalone]);
  const setVisibility=useCallback((value:boolean,explicit=true)=>{visibility.current={open:value,version:visibility.current.version+(explicit?1:0)};setOpenState(value);},[]);
  const [side, setSide] = useState<'left' | 'right'>(() => standalone ? 'left' : (readOptionalPreference('buildr.agent-conversation-side') === 'left' ? 'left' : 'right'));
  const [quotaSettingsRequest,setQuotaSettingsRequest]=useState(0);
  const openQuotaSettings=useCallback(()=>{setQuotaSettingsRequest(value=>value+1);setSettings(true);},[]);
  const [settings, setSettings] = useState(false), [draftScope, setDraftScope] = useState<DraftScope | null>(null), [conversation, setConversation] = useState<ConversationView | null>(null);
  const [connections, setConnections] = useState<ConnectionView[]>([]), [pending, setPending] = useState<PendingConversation[]>([]), [loading, setLoading] = useState(false), [error, setError] = useState(''), [streamError, setStreamError] = useState('');
  const [reconnecting,setReconnecting]=useState(false),[recovering,setRecovering]=useState(false);
  const [productActionPending,setProductActionPending]=useState(false),[productActionError,setProductActionError]=useState('');
  const productActionBusy=useRef(false);
  const [firstSubmissionStore]=useState(()=>{
    const profile=document.querySelector('meta[name="buildr-web-profile"]')?.getAttribute('content')||'local';
    try{return firstConversationSubmissions(sessionStorage,'buildr.conversation-first:'+profile);}catch{return firstConversationSubmissions();}
  });
  const [activityCounts,setActivityCounts]=useState<ConversationPage['activityCounts']>();
  const [activityStats,setActivityStats]=useState<ConversationPage['stats']>();
  const [activityRows,setActivityRows]=useState<ConversationView[]>([]),[activityTotal,setActivityTotal]=useState(0),[activityCursor,setActivityCursor]=useState<string>(),[activityError,setActivityError]=useState(''),[activityTick,setActivityTick]=useState(0),[historyWorkspaceId,setHistoryWorkspaceId]=useState<string|null|undefined>(undefined);
  const activityGeneration=useRef(0),activitySignature=useRef(''),activityFailed=useRef(false);
  const [activityWorkspaceTicks,setActivityWorkspaceTicks]=useState<Record<string,number>|undefined>({});
  const workspaceSignatures=useRef(new Map<string,string>());
  const tickTracker=useRef<{global:number;workspaces:Record<string,number>}>({global:0,workspaces:{}});
  const bumpGlobalTick=useCallback(()=>{const next=tickTracker.current.global+1;tickTracker.current.global=next;setActivityTick(next);},[]);
  const bumpWorkspaceTicks=useCallback((ids:Iterable<string>)=>{
    const list=[...new Set(ids)];if(!list.length)return;
    const next={...tickTracker.current.workspaces};
    for(const id of list)next[id]=(next[id]??0)+1;
    tickTracker.current.workspaces=next;
    setActivityWorkspaceTicks(current=>current?{...current,...Object.fromEntries(list.map(id=>[id,next[id]]))}:current);
  },[]);
  const activityRead=useRef<Promise<void>|null>(null);
  const modelCatalogReadyRef=useRef(false),modelCatalogErrorRef=useRef('');
  const refreshModelCatalogRef=useRef<()=>Promise<void>>(async()=>{});
  const connectionStateRef=useRef<ConnectionDiscoveryState>({ready:false,loading:false,error:''});
  const discoveryRef=useRef<ConnectionDiscovery|null>(null);
  const openConversationRef=useRef<((workspaceId:string,conversationId:string,options?:VisibilityOptions)=>Promise<void>)|null>(null);
  const readActivity=useCallback(async()=>{if(!client.listAll)return;const generation=++activityGeneration.current;try{const result=client.activitySummary?await client.activitySummary():await client.listAll({activeOnly:true,limit:100});if(generation!==activityGeneration.current)return;const recovered=activityFailed.current;activityFailed.current=false;if('pending' in result)setPending(current=>retainObservation(current,result.pending as PendingConversation[]));const signature=JSON.stringify([result.nextCursor,result.activityCounts,result.conversations.map(row=>[row.workspaceId,row.id,row.title,row.hidden,row.run?.id,row.run?.status,row.run?.model,row.run?.provider,row.run?.modelAccountId,row.run?.modelSourceLabel,row.activity?.updatedAt,row.activity?.userInputAt,row.activity?.active,row.activity?.pendingDecisionCount,row.activity?.pendingSend?.state,row.activity?.pendingSend?.reason,Boolean(row.activity&&row.activity.version>row.activity.seenThrough)])]);const changed=signature!==activitySignature.current;if(changed){
      const next=activityWorkspaceSignatures(result.conversations),previous=workspaceSignatures.current;
      if(result.nextCursor){tickTracker.current.workspaces={};setActivityWorkspaceTicks(undefined);}
      else{
        const changedIds:string[]=[];
        for(const id of new Set([...previous.keys(),...next.keys()]))if(previous.get(id)!==next.get(id))changedIds.push(id);
        if(recovered)for(const id of Object.keys(tickTracker.current.workspaces))if(!next.has(id)&&!previous.has(id))changedIds.push(id);
        bumpWorkspaceTicks(changedIds);
      }
      workspaceSignatures.current=next;
      setActivityRows(result.conversations);setActivityCursor(result.nextCursor);
    }else if(recovered){
      bumpWorkspaceTicks(Object.keys(tickTracker.current.workspaces));
    }setActivityCounts(current=>retainObservation(current,result.activityCounts));setActivityStats(current=>retainObservation(current,result.stats));setActivityTotal(result.total??result.conversations.length);setActivityError('');if(changed){activitySignature.current=signature;}if(changed||recovered){bumpGlobalTick();}if(recovered){
      for(const entry of historyCache.pages.values())if(entry.error&&!entry.stale)entry.version=-1;
      if(!modelCatalogReadyRef.current||modelCatalogErrorRef.current)void refreshModelCatalogRef.current().catch(()=>{});
      if(!connectionStateRef.current.ready||connectionStateRef.current.error)void discoveryRef.current?.refresh().catch(()=>{});
      if(scopeRef.current&&!conversationRef.current&&!selectionRead.current)void openConversationRef.current?.(scopeRef.current.workspaceId,scopeRef.current.conversationId,{preserveVisibility:true,preserveHistoryView:true});
    }}catch(error){if(generation===activityGeneration.current){activityFailed.current=true;setActivityError(error instanceof Error?error.message:'活动对话尚未更新，保留上次结果。');}}},[client,historyCache,bumpGlobalTick,bumpWorkspaceTicks]);
  const refreshActivity=useCallback(()=>{
    if(activityRead.current)return activityRead.current;
    const request=readActivity().finally(()=>{if(activityRead.current===request)activityRead.current=null;});
    activityRead.current=request;return request;
  },[readActivity]);
  const loadMoreActivity=useCallback(async()=>{if(!activityCursor)return;const generation=activityGeneration.current;try{const result=await client.listAll({activeOnly:true,limit:100,cursor:activityCursor});if(generation!==activityGeneration.current)return;setActivityRows(previous=>[...previous,...result.conversations.filter(row=>!previous.some(item=>item.id===row.id&&item.workspaceId===row.workspaceId))]);setActivityCursor(result.nextCursor);}catch{await refreshActivity();}},[client,activityCursor,refreshActivity]);
  const pageVisible=usePageVisibility();
  const [modelCatalog,setModelCatalog]=useState<CatalogModel[]>([]);
  const [modelCatalogReady,setModelCatalogReady]=useState(false),[modelCatalogError,setModelCatalogError]=useState('');
  modelCatalogReadyRef.current=modelCatalogReady;modelCatalogErrorRef.current=modelCatalogError;
  const modelReadGeneration=useRef(0);
  const refreshModelCatalog=useCallback(async()=>{
    const generation=++modelReadGeneration.current;
    try{const result=await client.modelCatalog();if(generation===modelReadGeneration.current){setModelCatalog(current=>retainObservation(current,result.models));setModelCatalogReady(result.hasSnapshot??true);setModelCatalogError(result.diagnostic||'');}}
    catch(error){if(generation===modelReadGeneration.current)setModelCatalogError('模型列表读取失败，已保留已有结果。');throw error;}
  },[client]);
  refreshModelCatalogRef.current=refreshModelCatalog;
  useEffect(()=>{
    if(!open&&!settings)return;
    const timer=setInterval(()=>{if(document.visibilityState==='visible')void refreshModelCatalog().catch(()=>{});},modelCatalogRefreshMs(settings));
    return()=>clearInterval(timer);
  },[open,settings,refreshModelCatalog]);
  const previousSettings=useRef(settings);
  useEffect(()=>{if(previousSettings.current===settings)return;previousSettings.current=settings;void refreshModelCatalog().catch(()=>{});},[refreshModelCatalog,settings]);
  const conversationRef=useRef(conversation);conversationRef.current=conversation;
  const [contextReport,setContextReport]=useState<ConversationContextReport|null>(null);
  useEffect(()=>{setContextReport(current=>rememberContextReport(current,conversation));},[conversation]);
  const attentionSignature=useRef('');
  const [selectionGeneration,setSelectionGeneration]=useState(0);
  const serial = useRef(0), eventCursor = useRef<number | undefined>(undefined), [observation, setObservation] = useState(0);
  const streamLiveAt=useRef(0),streamHealthy=useRef(false);
  const getSelection=useCallback(()=>({generation:serial.current,scope:scopeRef.current}),[]);
  const isSelectionCurrent=useCallback((selection:ConversationSelection)=>sameConversationSelection(getSelection(),selection),[getSelection]);
  const participationNavigation=useRef<AbortController|null>(null);
  const selectionRead=useRef<AbortController|null>(null);
  useEffect(()=>()=>selectionRead.current?.abort(),[]);
  useEffect(()=>{if(!open)participationNavigation.current?.abort();return()=>participationNavigation.current?.abort();},[open]);
  const advanceSelection=useCallback(()=>{participationNavigation.current?.abort();selectionRead.current?.abort();const generation=++serial.current;setSelectionGeneration(generation);return generation;},[]);
  const apply = useCallback((next: ConversationView, observedRevision?:string) => { const current = scopeRef.current; if (current?.workspaceId === next.workspaceId && current.conversationId === next.id) {
    // Keep the observed fact synchronous: a stream can end in the same tick as
    // its completion event, before React commits the corresponding render.
    const merged=mergeConversationView(conversationRef.current,next,observedRevision);
    if(conversationRef.current&&conversationHistorySignature(conversationRef.current)!==conversationHistorySignature(merged)){
      bumpGlobalTick();
      bumpWorkspaceTicks([merged.workspaceId]);
    }
    conversationRef.current=merged;setConversation(merged);setError('');
  } }, []);
  const prependEntries = useCallback((page:ConversationView) => {
    if(!conversationRef.current)return;
    const next=prependConversationEntries(conversationRef.current,page);
    conversationRef.current=next;setConversation(next);
  },[]);
  const connectionReadGeneration=useRef(0);
  const [connectionState,setConnectionState]=useState<ConnectionDiscoveryState>({ready:false,loading:false,error:''});
  connectionStateRef.current=connectionState;
  const discovery=useMemo(()=>{
    let generation=0;
    return new ConnectionDiscovery(async()=>{
      generation=++connectionReadGeneration.current;
      return (await client.connections()).connections;
    },rows=>{if(generation===connectionReadGeneration.current)setConnections(rows);},setConnectionState);
  },[client]);
  discoveryRef.current=discovery;
  useEffect(()=>{discovery.start();return()=>discovery.stop();},[discovery]);
  const refreshConnections=useCallback(()=>discovery.refresh(),[discovery]);
  const refreshPending = useCallback(async () => { if(client.activitySummary){await refreshActivity();return;} void refreshActivity(); const result = await client.pending(); setPending(current=>retainObservation(current,result.conversations)); }, [client,refreshActivity]);
  const updateConnection = useCallback((value: ConnectionView) => {++connectionReadGeneration.current;setConnections(previous=>previous.some(item=>item.id===value.id)?previous.map(item=>item.id===value.id?value:item):[...previous,value]);},[]);
  const activityPoller=useRef<ReturnType<typeof createVisiblePoller>|null>(null);
  useEffect(()=>{activityPoller.current?.reschedule();},[activityCounts,activityError]);
  const activityPolling=useRef({activityCounts,activityError});activityPolling.current={activityCounts,activityError};
  useEffect(() => {
    let metadataAt=-Infinity;
    const metadata=()=>{if(document.visibilityState==='hidden'||Date.now()-metadataAt<1000)return;metadataAt=Date.now();void refreshModelCatalog().catch(()=>{});void refreshConnections().catch(()=>{});};
    metadata();if(document.visibilityState!=='hidden')void refreshPending().catch(()=>{});
    const poller=createVisiblePoller({document,window,read:refreshPending,interval:()=>activityPollMs(activityPolling.current.activityCounts,activityPolling.current.activityError)});
    activityPoller.current=poller;
    window.addEventListener('focus',metadata);document.addEventListener('visibilitychange',metadata);
    return()=>{activityPoller.current=null;poller.dispose();activityRead.current=null;window.removeEventListener('focus',metadata);document.removeEventListener('visibilitychange',metadata);++activityGeneration.current;};
  },[refreshConnections,refreshPending,refreshModelCatalog]);
  const surfaceRef = useRef(surface);
  surfaceRef.current = surface;
  const openConversation = useCallback(async (workspaceId: string, conversationId: string,options:VisibilityOptions={}) => {
    const request = advanceSelection();
    const target = surfaceRef.current?.thread;
    if (!options.preserveSurface && (target?.workspaceId !== workspaceId || target.conversationId !== conversationId)) surfaceRef.current?.dismiss();
    const nextScope = {workspaceId, conversationId};
    const previous = conversationRef.current;
    const sameConversation = previous?.workspaceId === workspaceId && previous.id === conversationId;
    scopeRef.current = nextScope;
    setScope(nextScope);
    setDraftScope(null);
    if (!sameConversation) {
      conversationRef.current = null;
      setConversation(null);
      eventCursor.current = undefined;
    }
    const keepHistory = options.preserveHistoryView ?? currentFocusSplitPreservesHistory(fullRef.current, viewRef.current);
    if (!keepHistory) setView('conversation');
    if(!options.preserveVisibility)setVisibility(true);
    setLoading(true); setError(''); setStreamError('');
    savePanel(visibility.current.open,nextScope,fullRef.current,viewRef.current);
    const controller=new AbortController();selectionRead.current=controller;
    try { const next = await client.read(workspaceId, conversationId,controller.signal); if (request === serial.current && scopeRef.current?.conversationId === conversationId && scopeRef.current.workspaceId === workspaceId) apply(next, sameConversation ? previous.revision : undefined); } catch (failure) { if (request === serial.current&&!controller.signal.aborted) setError(failure instanceof Error ? failure.message : '无法读取对话。'); } finally { if(selectionRead.current===controller)selectionRead.current=null;if (request === serial.current) setLoading(false); }
  }, [client,advanceSelection,setVisibility,setView,apply]);
  openConversationRef.current=openConversation;
  const locateParticipation=useCallback(async(workspaceId:string,conversationId:string,runId:string)=>{
    participationNavigation.current?.abort();
    if(scopeRef.current?.workspaceId!==workspaceId||scopeRef.current.conversationId!==conversationId)await openConversation(workspaceId,conversationId,{preserveVisibility:true});
    else setView('conversation');
    const initial=conversationRef.current;if(!initial||initial.id!==conversationId||initial.workspaceId!==workspaceId)return;
    const selection=getSelection(),controller=new AbortController();participationNavigation.current=controller;
    try{
      const result=await readParticipationRun({initial,runId,signal:controller.signal,current:()=>isSelectionCurrent(selection)&&visibility.current.open,read:(cursor,signal)=>client.entries(workspaceId,conversationId,cursor,signal),prepend:prependEntries});
      if(result==='cancelled')return;
      if(result!=='found'){setError(result==='limit'?'已打开原对话，自动定位达到分页预算；可继续向上阅读，或在参与明细按原版本查看原文。':'原执行正文缺失；未读取当前源文件补写历史。');return;}
      requestAnimationFrame(()=>{if(controller.signal.aborted||!isSelectionCurrent(selection)||!visibility.current.open)return;const target=[...document.querySelectorAll<HTMLElement>('[data-run-id]')].find(node=>node.dataset.runId===runId);if(target)locateConversationContent(target,false);});
    }catch(failure){if(!controller.signal.aborted&&isSelectionCurrent(selection))setError(failure instanceof Error?failure.message:'原执行定位失败');}
  },[client,openConversation,getSelection,isSelectionCurrent,prependEntries]);
  useEffect(() => {
    const saved=initialPanel;
    const currentSurface=surfaceRef.current;
    const preserveHistoryView=initialFull&&initialView==='history';
    if(currentSurface?.active){
      if(currentSurface.thread){
        void openConversation(currentSurface.thread.workspaceId,currentSurface.thread.conversationId,{preserveVisibility:true,preserveHistoryView,preserveSurface:true});
      }else if(saved.scope){
        void openConversation(saved.scope.workspaceId,saved.scope.conversationId,{preserveVisibility:true,preserveHistoryView,preserveSurface:true});
      }
      return;
    }
    if(saved.scope)void openConversation(saved.scope.workspaceId,saved.scope.conversationId,{preserveVisibility:true,preserveHistoryView});
  },[openConversation]);
  const refresh = useCallback(async () => { const current = scopeRef.current; if (!current) return; const selection=getSelection(),observed=conversationRef.current?.revision; const result = await client.read(current.workspaceId, current.conversationId); if(!isSelectionCurrent(selection))return; apply(result,observed); setStreamError(''); setObservation(value => value + 1); void refreshPending().catch(() => {}); }, [client, apply, refreshPending,getSelection,isSelectionCurrent]);
  // Reuse global activity discovery instead of polling a finished run. List rows
  // are only a change signal; reread the authoritative conversation by identity.
  useEffect(()=>{
    const before=conversationRef.current;
    if(!before||needsConversationObservation(before)&&!streamError)return;
    const changed=activityRows.find(row=>row.id===before.id&&row.workspaceId===before.workspaceId);
    // A completed, already-seen run can disappear from the active list without
    // another message. Absence is only a reason to reread, never proof of ending.
    if(changed?changed.revision===before.revision:!streamError)return;
    const selection=getSelection(),controller=new AbortController();
    void client.read(before.workspaceId,before.id,controller.signal).then(next=>{
      if(!controller.signal.aborted&&isSelectionCurrent(selection))apply(next,before.revision);
    }).catch(()=>{ /* A global refresh will retry discovery; do not alarm an ended run. */ });
    return()=>controller.abort();
  },[activityRows,streamError,client,apply,getSelection,isSelectionCurrent]);
  const refreshPendingRef=useRef(refreshPending);refreshPendingRef.current=refreshPending;
  useEffect(()=>{
    let hostActive:boolean|undefined;
    const readCurrent=()=>{
      const before=conversationRef.current;if(!before||document.visibilityState==='hidden')return;
      const selection=getSelection();
      void client.read(before.workspaceId,before.id).then(next=>{if(isSelectionCurrent(selection))apply(next,before.revision);}).catch(()=>{});
    };
    const onHost=(event:Event)=>{
      const active=(event as CustomEvent).detail?.active;
      if(typeof active!=='boolean')return;
      if(active&&hostActive!==true){
        readCurrent();
        if(document.visibilityState!=='hidden')void refreshPendingRef.current().catch(()=>{});
      }
      hostActive=active;
    };
    window.addEventListener('focus',readCurrent);document.addEventListener('visibilitychange',readCurrent);window.addEventListener('buildr-dsh-host',onHost);
    return()=>{window.removeEventListener('focus',readCurrent);document.removeEventListener('visibilitychange',readCurrent);window.removeEventListener('buildr-dsh-host',onHost);};
  },[client,apply,getSelection,isSelectionCurrent]);
  const observationKey=conversationObservationKey(conversation);
  const previousObservationKey=useRef<string|null>(null);
  useEffect(() => {
    setStreamError('');setReconnecting(false);
    if(previousObservationKey.current!==observationKey)eventCursor.current=undefined;
    if(previousObservationKey.current!==observationKey){streamLiveAt.current=0;streamHealthy.current=false;}
    previousObservationKey.current=observationKey;
    if (!scope || !observationKey || !pageVisible) return;
    const selection=getSelection();
    const controller = new AbortController(); let generation: string | undefined;
    let retryTimer: ReturnType<typeof setTimeout> | undefined, failures = 0, disconnectedAt:number|undefined;
    const current=()=>!controller.signal.aborted&&isSelectionCurrent(selection)&&conversationObservationKey(conversationRef.current)===observationKey;
    const finish=()=>{controller.abort();if(retryTimer)clearTimeout(retryTimer);setStreamError('');setReconnecting(false);};
    const reconcile=async()=>{
      const observed=conversationRef.current?.revision;
      try{
        const next=await client.read(scope.workspaceId,scope.conversationId,controller.signal);
        if(!current())return false;
        apply(next,observed);
        if(!needsConversationObservation(conversationRef.current)){finish();return false;}
      }catch{ /* The subscription may recover even when this read failed. */ }
      return current();
    };
    const handle = (event: ConversationEvent) => {
      if (!current()) return;
      const expectedGeneration = generation;
      const previousCursor = eventCursor.current;
      if(!isCurrentConversationEvent(event,scope,expectedGeneration,previousCursor))return;
      streamLiveAt.current=Date.now();streamHealthy.current=true;
      if (event.type === 'snapshot') generation = event.generation;
      if(event.type==='connection'&&event.payload.connection)void refreshConnections().catch(()=>{});
      const next=event.payload.conversation;
      if(next&&next.id===scope.conversationId&&next.workspaceId===scope.workspaceId)apply(next);
      if (!expectedGeneration || event.type === 'snapshot' || event.generation === expectedGeneration) eventCursor.current = event.cursor;
      setStreamError('');
      // Only live changes prove the subscription healthy; a lone snapshot on a
      // connection that closes again must not loop the silent retry.
      if (event.type !== 'snapshot') {failures = 0;disconnectedAt=undefined;}
      setReconnecting(false);
      const snapshot=event.payload.conversation;
      if(snapshot){
        const signature=[snapshot.workspaceId,snapshot.id,snapshot.run?.status||'',...snapshot.requests.map(request=>request.id)].join(':');
        if(signature!==attentionSignature.current){
          attentionSignature.current=signature;
          const flushed=seenSchedulerRef.current?.flushMatching(snapshot);
          if(flushed)void flushed.finally(()=>{void refreshPending().catch(()=>{});});
          else void refreshPending().catch(()=>{});
        }
      }
      if(!needsConversationObservation(conversationRef.current))finish();
    };
    // Every dropped connection first reconciles current facts. A missed final
    // event must not cause retries or an alarm after the run actually ended.
    const connect = async (retry=false): Promise<void> => {
      if(!current())return;
      try{checkActive();}catch{finish();return;}
      if(retry&&!await reconcile())return;
      generation = undefined;
      try { await client.subscribe(scope.workspaceId, scope.conversationId, AbortSignal.any([controller.signal,exited]), handle, eventCursor.current); }
      catch (failure) {
        if (!current()) return;
        streamHealthy.current=false;
        if((failure as {status?:number})?.status&&!transient(failure)){setReconnecting(false);setStreamError(failure instanceof Error?failure.message:'无法读取对话。');return;}
        disconnectedAt??=performance.now();
        if (performance.now()-disconnectedAt<30000) {const delay=Math.min(5000,500*2**failures++);setReconnecting(true);retryTimer=setTimeout(()=>{void connect(true);},delay);return;}
        if(!await reconcile())return;
        setReconnecting(false);
        setStreamError(reconnectMessage);
        // Continue low-frequency recovery while this exact execution needs observation.
        // Reads can still discover progress; only valid events prove the stream recovered.
        retryTimer=setTimeout(()=>{void connect(true);},15_000);
      }
    };
    // The first SSE frame is an authoritative snapshot, registered without an
    // async gap on the server. Do not repeat the selection read before it.
    // Dropped connections still reconcile before retrying above.
    void connect();
    return () => { controller.abort(); if (retryTimer) clearTimeout(retryTimer);setReconnecting(false); };
    // Ordinary snapshot changes must not recreate the subscriber or lose its cursor.
  }, [client, scope?.workspaceId, scope?.conversationId, observationKey, pageVisible, observation, refreshPending, refreshConnections,apply,getSelection,isSelectionCurrent]);
  const recoveryReadKey=conversationObservationKey(conversation);
  useEffect(()=>{
    if(!scope||!recoveryReadKey||!pageVisible)return;
    const selection=getSelection();
    const reader=startConversationRecoveryRead({
      current:()=>conversationRef.current,
      visible:()=>document.visibilityState!=='hidden',
      live:()=>streamHealthy.current&&Date.now()-streamLiveAt.current<10_000,
      probe:client.probeRevision?()=>client.probeRevision!(scope.workspaceId,scope.conversationId):undefined,
      read:()=>client.read(scope.workspaceId,scope.conversationId),
      apply:(next,observedRevision)=>apply(next,observedRevision),
      isCurrent:()=>isSelectionCurrent(selection),
    });
    return()=>reader.stop();
  },[client,scope?.workspaceId,scope?.conversationId,recoveryReadKey,pageVisible,apply,getSelection,isSelectionCurrent]);
  useEffect(()=>{
    if(!scope||conversation?.run?.status!=='unknown')return;
    const selection=getSelection(),key=conversationObservationKey(conversation);
    let active=true,attempts=0,timer:ReturnType<typeof setTimeout>|undefined;setRecovering(true);
    const current=()=>active&&isSelectionCurrent(selection)&&conversationObservationKey(conversationRef.current)===key;
    const recover=async()=>{
      try{const before=conversationRef.current;if(!before||!current())return;const result=await client.observe(before);if(!current())return;apply(result,before.revision);if(result.run?.status!=='unknown'){setRecovering(false);return;}}
      catch(failure){if(!current())return;if(attempts>=2)setStreamError(failure instanceof Error?failure.message:'原执行状态仍未确认。');}
      if(!current())return;if(++attempts<3)timer=setTimeout(()=>{void recover();},1500*attempts);else setRecovering(false);
    };
    void recover();return()=>{active=false;if(timer)clearTimeout(timer);setRecovering(false);};
  },[client,scope?.workspaceId,scope?.conversationId,conversation?.run?.id,conversation?.run?.generation,conversation?.run?.participantId,conversation?.run?.status,apply,getSelection,isSelectionCurrent]);
  const newConversation = useCallback((options:VisibilityOptions&{scope?:DraftScope|null}={}) => { surfaceRef.current?.dismiss(); advanceSelection(); eventCursor.current=undefined; scopeRef.current = null; setScope(null); setDraftScope(options.scope??null); conversationRef.current=null; setConversation(null); setError(''); setStreamError(''); const keepHistory = options.preserveHistoryView ?? currentFocusSplitPreservesHistory(fullRef.current, viewRef.current); if(!keepHistory)setView('conversation'); if(!options.preserveVisibility)setVisibility(true); setLoading(false); savePanel(visibility.current.open,null,fullRef.current,viewRef.current); }, [advanceSelection,setVisibility,setView]);
  const startTextConversation = useCallback(async (input: TextConversationActionInput): Promise<TextConversationActionResult> => {
    if(productActionBusy.current)return {status:'busy',message:'已有一项操作正在提交，请先等待原操作完成。'};
    productActionBusy.current=true;setProductActionPending(true);setProductActionError('');
    try{
      const originalSubmission=firstSubmissionStore.read();
      let result=await recoverConversationProductAction(client,firstSubmissionStore);
      if(!result){
        const connectionGeneration=++connectionReadGeneration.current,modelGeneration=++modelReadGeneration.current;
        const [connectionResult,catalogResult]=await Promise.all([client.connections(),client.modelCatalog()]);
        if(connectionGeneration===connectionReadGeneration.current)setConnections(connectionResult.connections);
        if(modelGeneration===modelReadGeneration.current){setModelCatalog(catalogResult.models);setModelCatalogReady(catalogResult.hasSnapshot??true);setModelCatalogError(catalogResult.diagnostic||'');}
        const selection=conversationProductActionSelection(input.workspaceId,readConversationModulePreference(),readConversationModelPreference(),connectionResult.connections,catalogResult.models);
        if(!selection){
          const message='当前没有已启用并就绪的智能体，或所选执行权限不受支持。';
          setProductActionError(message);return {status:'unavailable',message};
        }
        result=await startConversationProductAction({client,input,selection,submissions:firstSubmissionStore});
      }
      if(result.status==='started'){
        await openConversation(result.conversation.workspaceId,result.conversation.id);
        return result;
      }
      const message=result.reason==='existing-submission'
        ?'还有一条首次提交需要核对，已恢复原提交；核对完成后再发起新操作。'
        :'本次提交结果待核对，已保留原提交，不会自动重复发送。';
      setProductActionError(message);
      if(result.conversation)await openConversation(result.conversation.workspaceId,result.conversation.id);
      else newConversation({scope:{workspaceId:originalSubmission?.workspaceId??input.workspaceId}});
      return {...result,message};
    }catch(failure){
      const message=failure instanceof Error?failure.message:'操作提交失败，尚未确认执行。';
      setProductActionError(message);return {status:'failed',message};
    }finally{productActionBusy.current=false;setProductActionPending(false);}
  },[client,newConversation,openConversation,firstSubmissionStore]);
  const create = useCallback(async (input: {workspaceId: string; cwd?: string; taskId?: string},selection?:ConversationSelection) => {
    const observed=selection??{generation:advanceSelection(),scope:scopeRef.current};
    if(!isSelectionCurrent(observed))throw new Error('已切换对话，原创建操作已取消。');
    const observedVisibility={...visibility.current};
    let result:ConversationView;
    try{result=await client.create(input);}catch(failure){if(isSelectionCurrent(observed)){setLoading(false);setError(failure instanceof Error?failure.message:'创建对话失败。');}throw failure;}
    if(!isSelectionCurrent(observed))return result;
    setLoading(false);setError('');
    const nextOpen=createdConversationVisibility(observedVisibility,visibility.current,selection===undefined);
    eventCursor.current=undefined;scopeRef.current={workspaceId:result.workspaceId,conversationId:result.id};setScope(scopeRef.current);setDraftScope(null);conversationRef.current=result;setConversation(result);if(!currentFocusSplitPreservesHistory(fullRef.current,viewRef.current))setView('conversation');setVisibility(nextOpen,false);savePanel(nextOpen,scopeRef.current,fullRef.current,viewRef.current);setStreamError('');return result;
  },[client,advanceSelection,isSelectionCurrent,setVisibility,setView]);
  const setOpen = useCallback((value: boolean) => { if (standalone && !value) return; setVisibility(value); if (!value) { setFull(false); return; } savePanel(value,scopeRef.current,fullRef.current,viewRef.current); }, [standalone,setVisibility,setFull]);
  const openHistory=useCallback((workspaceId:string|null=null,options:VisibilityOptions={})=>{setHistoryWorkspaceId(workspaceId);if(!options.preserveVisibility)setVisibility(true);setView('history');},[setVisibility,setView]);
  const openGlobal=useCallback(()=>openHistory(null),[openHistory]);
  const seenInFlight=useRef(new Map<string,Promise<boolean>>());
  const [seenActivities,setSeenActivities]=useState<SeenActivityMap>({});
  const displayedActivity=useRef(activityRows);displayedActivity.current=activityRows;
  const sendSeen=useCallback(async(value:ConversationView):Promise<boolean>=>{
    const version=value.activity?.version;if(version===undefined||version<=(value.activity?.seenThrough??0)||!client.seen)return true;
    const key=value.workspaceId+':'+value.id+':'+version;
    const existing=seenInFlight.current.get(key);
    if(existing)return existing;
    const pending=(async()=>{
      try{
        const result=await client.seen!(value,version),previous=conversationRef.current;
        const refreshTarget=resolveSeenRefreshTarget(value,previous);
        setSeenActivities(current=>recordSeenActivity(current,value.workspaceId,value.id,result.activity));
        if(previous?.id===value.id&&previous.workspaceId===value.workspaceId){
          const next={...previous,activity:previous.activity&&previous.activity.version>result.activity.version?{...previous.activity,seenThrough:Math.max(previous.activity.seenThrough,result.activity.seenThrough)}:result.activity};
          conversationRef.current=next;setConversation(next);
        }
        const validVersions=new Set<number|string>([tickTracker.current.global,'global:'+tickTracker.current.global,'workspace:'+(tickTracker.current.workspaces[value.workspaceId]??0)]);
        const beforeGlobal=tickTracker.current.global,beforeWorkspace=tickTracker.current.workspaces[value.workspaceId]??0;
        const refreshed=await refreshSeenActivity(refreshTarget,findDisplayedUnseenConversation(value.workspaceId,value.id,displayedActivity.current,historyCache.pages.values(),validVersions),()=>{
          ++activityGeneration.current;activityRead.current=null;
        },refreshActivity);
        if(refreshed){
          if(tickTracker.current.global===beforeGlobal)bumpGlobalTick();
          if((tickTracker.current.workspaces[value.workspaceId]??0)===beforeWorkspace)bumpWorkspaceTicks([value.workspaceId]);
        }
        return true;
      }catch(error){setActivityError(error instanceof Error?error.message:'查看状态尚未保存。');return false;}
      finally{seenInFlight.current.delete(key);}
    })();
    seenInFlight.current.set(key,pending);
    return pending;
  },[client,historyCache,refreshActivity,bumpGlobalTick,bumpWorkspaceTicks]);
  const sendSeenRef=useRef(sendSeen);sendSeenRef.current=sendSeen;
  const seenSchedulerRef=useRef<ReturnType<typeof createStreamingSeenScheduler>|null>(null);
  if(!seenSchedulerRef.current){
    seenSchedulerRef.current=createStreamingSeenScheduler({
      send:value=>sendSeenRef.current(value),
      shouldRetry:value=>{
        const current=conversationRef.current;
        if(!current||current.workspaceId!==value.workspaceId||current.id!==value.id)return false;
        const version=value.activity?.version;
        return version!==undefined&&version>(current.activity?.seenThrough??0)&&(current.activity?.version??version)<=version;
      },
    });
  }
  useEffect(()=>{
    const scheduler=seenSchedulerRef.current!;
    const onVisibilityChange=()=>{if(document.visibilityState==='hidden')void scheduler.flush();};
    document.addEventListener('visibilitychange',onVisibilityChange);
    return()=>{
      document.removeEventListener('visibilitychange',onVisibilityChange);
      void scheduler.flush();
      scheduler.dispose();
    };
  },[]);
  useEffect(()=>()=>{void seenSchedulerRef.current?.flush();},[scope?.workspaceId,scope?.conversationId]);
  const markSeen=useCallback((value:ConversationView)=>seenSchedulerRef.current!.notify(value).then(()=>undefined),[]);
  const toggleView=useCallback((target:'conversation'|'history')=>{const next=nextConversationPanel(open,view,target);if(target==='history'&&next.open)setHistoryWorkspaceId(null);setView(next.view);setOpen(next.open);},[open,view,setOpen,setView]);
  const toggle=useCallback(()=>setOpen(!open),[open,setOpen]);
  const shell=useMemo(()=>({open,view,full,pending,openGlobal,toggle,toggleView,setSettings,newConversation}),[open,view,full,pending,openGlobal,toggle,toggleView,newConversation]);
  return <ShellContext.Provider value={shell}><Context.Provider value={{focusView: hosted && full ? layoutView : undefined, restoreFocusView, setHistoryFits, historyCache,seenActivities,activityCounts,activityStats,activityRows,activityTotal,activityCursor,activityError,activityTick,activityWorkspaceTicks,historyWorkspaceId,openHistory,refreshActivity,loadMoreActivity,markSeen,api:client,reconnecting,recovering, modelCatalog,modelCatalogReady,modelCatalogError,refreshModelCatalog,open,side,full,view,scope,draftScope,conversation,contextReport,connections,connectionsReady:connectionState.ready,connectionsLoading:connectionState.loading,connectionsError:connectionState.error,pending,loading,error,streamError,settings,setSettings,quotaSettingsRequest,openQuotaSettings,setOpen,setFull,setView,move:() => { if (standalone) return; setSide(current => { const next = current === 'right' ? 'left' : 'right'; writeOptionalPreference('buildr.agent-conversation-side',next); return next; }); },openGlobal,toggle,toggleView,openConversation,locateParticipation,newConversation,refresh,refreshConnections,refreshPending,apply,prependEntries,updateConnection,create,selectionGeneration,getSelection,isSelectionCurrent,productActionPending,productActionError,firstSubmissionStore,startTextConversation}}>{children}</Context.Provider></ShellContext.Provider>;
}
export function useAgentConversations() { const value = useContext(Context); if (!value) throw new Error('AgentConversationsProvider 未提供。'); return value; }
export function useOptionalAgentConversations() { return useContext(Context); }

export function useAgentConversationShell(){const value=useContext(ShellContext);if(!value)throw new Error('AgentConversationsProvider 未提供。');return value;}

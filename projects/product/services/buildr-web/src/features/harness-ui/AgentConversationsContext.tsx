import {useLocation} from 'react-router-dom';
import {useReloadView} from '../../lib/reload-view';
import type {HarnessConversationCommand} from '../../../../buildr-harness-web/src/conversation';
import {useLayoutEffect,createContext,useContext,useState,useRef,useCallback,type ReactNode} from 'react';
import {readOptionalPreference,writeOptionalPreference} from '../../lib/optional-preferences';
import {agentConversationsApi} from './api/agent-conversations-api';
import type {CatalogModel,ConnectionView,ConversationView} from './types';
import {applyAssociationResult} from './conversation-associations';
export type TextConversationActionInput={workspaceId:string;cwd:string;text:string};
export type TextConversationActionResult={status:'started';conversation:ConversationView}|{status:'recovering';reason:'existing-submission'|'submission-unknown';conversation?:ConversationView;message:string}|{status:'unavailable'|'failed'|'busy';message:string};
export type ConversationCommand=HarnessConversationCommand;
type PanelView = 'conversation' | 'history';
type PanelState = { open: boolean; full: boolean; view: PanelView };
type SessionPanelState = { open?: boolean; full?: boolean; view?: PanelView; pathname?: string; search?: string; hash?: string };

const PANEL_OPEN_KEY = 'buildr.harness-panel-open';
const PANEL_FULL_KEY = 'buildr.harness-panel-full';
const PANEL_VIEW_KEY = 'buildr.harness-panel-view';

const panelProfile = () => (typeof document === 'undefined' ? 'local' : document.querySelector('meta[name="buildr-web-profile"]')?.getAttribute('content') || 'local');
const panelSessionStateKey = () => `buildr.harness-panel-session:${panelProfile()}`;

function isCatalogEntry() {
  return window.location.pathname === '/' && new URLSearchParams(window.location.search).get('catalog') === '1';
}

function readSessionPanelState(): SessionPanelState {
  try {
    const parsed = JSON.parse(sessionStorage.getItem(panelSessionStateKey()) || 'null');
    if (!parsed || typeof parsed !== 'object') return {};
    return {
      search: parsed.search, hash: parsed.hash,
      ...(typeof parsed.pathname === 'string' ? { pathname: parsed.pathname } : {}),
      ...(typeof parsed.open === 'boolean' ? { open: parsed.open } : {}),
      ...(typeof parsed.full === 'boolean' ? { full: parsed.full } : {}),
      ...(parsed.view === 'conversation' || parsed.view === 'history' ? { view: parsed.view } : {}),
    };
  } catch {
    return {};
  }
}

function writeSessionPanelState(state: PanelState): void {
  try {
    sessionStorage.setItem(panelSessionStateKey(), JSON.stringify({...state, pathname: window.location.pathname, search: window.location.search, hash: window.location.hash}));
  } catch { /* In-memory state stays intact if sessionStorage is unavailable. */ }
}

function readInitialPanelState(): PanelState {
  const session = readSessionPanelState();
  const profile = panelProfile();
  const openRaw = readOptionalPreference(PANEL_OPEN_KEY);
  const fullRaw = readOptionalPreference(PANEL_FULL_KEY);
  const viewRaw = readOptionalPreference(PANEL_VIEW_KEY);
  const catalogEntry = isCatalogEntry();
  // The desktop may load the current URL as a new navigation rather than a reload.
  const agentEntry = catalogEntry && new URLSearchParams(window.location.search).get('mode') === 'agent';
  const conversationEntry = window.location.pathname === '/' && !catalogEntry;
  const legacyFull = readOptionalPreference(`buildr.agent-conversation.full:${profile}`);
  const explicitOpen = session.open ?? (openRaw === 'true' ? true : openRaw === 'false' ? false : undefined);
  const rawFull = session.full ?? (fullRaw === 'true' ? true : fullRaw === 'false' ? false : legacyFull === null ? conversationEntry : legacyFull === 'true');
  // A saved workbench mode applies to its own page, not unrelated engineering deep links.
  const samePage = session.pathname === window.location.pathname &&
    (session.search ?? '') === window.location.search && (session.hash ?? '') === window.location.hash;
  const full = agentEntry || (!catalogEntry && explicitOpen !== false && rawFull && (conversationEntry || samePage));
  const open = full || (explicitOpen ?? false);
  const candidateView: PanelView = session.view ?? (viewRaw === 'history' || (viewRaw === null && readOptionalPreference(`buildr.agent-conversation.focus-history:${profile}`) === 'true') ? 'history' : 'conversation');
  return { open, full, view: open && full && candidateView === 'history' ? 'history' : 'conversation' };
}

function useIntegration(){
 const initialPanel=useRef<PanelState|null>(null);
 if(!initialPanel.current)initialPanel.current=readInitialPanelState();
 const [open,setOpenState]=useState(initialPanel.current.open);
 const [full,setFullState]=useState(initialPanel.current.full);
 // Harness renders the live history state. Its echo is a snapshot for remounts
 // and mode switches, not a reason to render the entire host again.
 const viewRef=useRef(initialPanel.current.view);
 const savedHistory=useReloadView('agent:history',():boolean=>agentHistory.current);
 const agentHistory=useRef(full ? initialPanel.current.view==='history' : savedHistory===true);
 const location=useLocation();
 useLayoutEffect(()=>{
  if (window.location.pathname === location.pathname && window.location.search === location.search)
   writeSessionPanelState({open,full,view:viewRef.current});
 },[location,open,full]);
 const openRef=useRef(open);
 const fullRef=useRef(full);
 const persistPanel=useCallback((next:PanelState)=>{
  writeOptionalPreference(PANEL_OPEN_KEY,String(next.open));
  writeOptionalPreference(PANEL_FULL_KEY,String(next.full));
  writeOptionalPreference(PANEL_VIEW_KEY,next.view);
  writeSessionPanelState(next);
 },[]);
 const setView=useCallback((value:PanelView|((current:PanelView)=>PanelView))=>{
  const resolved=typeof value==='function'?value(viewRef.current):value;
  const next:PanelView=openRef.current&&fullRef.current&&resolved==='history'?'history':'conversation';
  viewRef.current=next;
  if(fullRef.current)agentHistory.current=next==='history';
  persistPanel({open:openRef.current,full:fullRef.current,view:next});
 },[persistPanel]);
 const setFull=useCallback((value:boolean|((current:boolean)=>boolean))=>{
  const nextFull=typeof value==='function'?value(fullRef.current):value;
  const nextOpen=nextFull?true:openRef.current;
  const nextView:PanelView=nextFull&&nextOpen?viewRef.current:'conversation';
  openRef.current=nextOpen;
  fullRef.current=nextFull;
  viewRef.current=nextView;
  setOpenState(nextOpen);
  setFullState(nextFull);
  persistPanel({open:nextOpen,full:nextFull,view:nextView});
 },[persistPanel]);
 const restoreAgentMode=useCallback(()=>{
  setFull(true);
  setView(agentHistory.current?'history':'conversation');
 },[setFull,setView]);
 const setOpen=useCallback((value:boolean|((current:boolean)=>boolean))=>{
  const nextOpen=typeof value==='function'?value(openRef.current):value;
  const nextFull=nextOpen?fullRef.current:false;
  const nextView:PanelView=nextOpen&&nextFull?viewRef.current:'conversation';
  openRef.current=nextOpen;
  fullRef.current=nextFull;
  viewRef.current=nextView;
  setOpenState(nextOpen);
  setFullState(nextFull);
  persistPanel({open:nextOpen,full:nextFull,view:nextView});
 },[persistPanel]);
 const [settings,setSettingsState]=useState(false);
 const [side,setSide]=useState<'left'|'right'>(()=>readOptionalPreference('buildr.agent-conversation-side')==='left'?'left':'right');
 const [width,setWidth]=useState<number>(()=>{const saved=Number(readOptionalPreference('buildr.agent-conversation-width'));return Number.isFinite(saved)&&saved>0?Math.min(800,Math.max(560,saved)):620;});
 const [conversation,setConversation]=useState<ConversationView|null>(null),[command,setCommand]=useState<ConversationCommand|null>(null),[sequence,setSequence]=useState(0);
 const [connections,setConnections]=useState<ConnectionView[]>([]);
 const [modelCatalog,setModelCatalog]=useState<CatalogModel[]>([]),[modelCatalogReady,setModelCatalogReady]=useState(false),[modelCatalogError,setModelCatalogError]=useState('');
 const pending=useRef(new Map<string,{resolve:(result:TextConversationActionResult)=>void;timer:ReturnType<typeof setTimeout>}>());
 const dispatchCommand=useCallback((value:ConversationCommand)=>{setCommand(value);setSequence(value=>value+1);},[]);
 const issue=useCallback((value:ConversationCommand)=>{dispatchCommand(value);setOpen(true);},[dispatchCommand,setOpen]);
 const refreshModelCatalog=useCallback(async()=>{try{const [result,ready]=await Promise.all([agentConversationsApi.modelCatalog(),agentConversationsApi.connections().catch(()=>({connections:[]}))]);setConnections(ready.connections);setModelCatalog(result.models);setModelCatalogReady(result.hasSnapshot??true);setModelCatalogError(result.diagnostic??'');}catch(error){setModelCatalogError(error instanceof Error?error.message:'模型读取失败。');}},[]);
 const openConversation=useCallback(async(workspaceId:string,conversationId:string,options?:{preserveVisibility?:boolean;preserveHistoryView?:boolean;preserveSurface?:boolean})=>{if(!fullRef.current)setView('conversation');issue({action:'open',workspaceId,conversationId,...(options?.preserveSurface?{preserveSurface:true}:{})});},[issue,setView]);
 const newConversation=useCallback((options?:{scope?:{workspaceId:string;taskId?:string}|null})=>{if(!fullRef.current)setView('conversation');setOpen(true);if(options?.scope?.workspaceId)issue({action:'new',...options.scope});else issue({action:'new'});},[issue,setOpen,setView]);
 const startTextConversation=useCallback((input:TextConversationActionInput)=>new Promise<TextConversationActionResult>(resolve=>{
   if(pending.current.size){resolve({status:'busy',message:'原工程操作尚未确认，请勿重复提交。'});return;}
   const requestId=crypto.randomUUID();const timer=setTimeout(()=>{pending.current.delete(requestId);setOpen(true);resolve({status:'recovering',reason:'submission-unknown',message:'Harness 的处理结果尚未确认，请到原对话核对，不要重复提交。'});},60000);pending.current.set(requestId,{resolve,timer});dispatchCommand({action:'start-text',input,requestId});
 }),[dispatchCommand,setOpen]);
 const reply=useCallback((id:string,result:TextConversationActionResult)=>{const request=pending.current.get(id);if(!request)return;clearTimeout(request.timer);pending.current.delete(id);if(result.status==='started'||result.status==='recovering')setOpen(true);request.resolve(result);},[setOpen]);
 const apply=useCallback((value:ConversationView,observedRevision:string)=>setConversation(current=>applyAssociationResult(current,value,observedRevision)),[]);
 const openHistory=useCallback((_workspaceId?:string|null)=>{setView('history');issue({action:'history'});},[issue,setView]);
 return {side,setSide,width,setWidth,connections,locateParticipation:async(workspaceId:string,conversationId:string,_runId:string)=>openConversation(workspaceId,conversationId),api:agentConversationsApi,open,setOpen,full,setFull,viewRef,restoreAgentMode,setView,settings,setSettings:(value:boolean)=>{setSettingsState(value);if(value)dispatchCommand({action:'settings'});},openQuotaSettings:()=>{setSettingsState(true);dispatchCommand({action:'quota'});},conversation,setConversation,scope:conversation?{workspaceId:conversation.workspaceId,conversationId:conversation.id}:null,command,sequence,issue,reply,newConversation,openConversation,openHistory,openGlobal:()=>{setOpen(true);},toggle:()=>setOpen(value=>!value),toggleView:(next:'conversation'|'history')=>{if(next==='history')openHistory();else{setView(next);setOpen(value=>!value);}},apply,modelCatalog,modelCatalogReady,modelCatalogError,refreshModelCatalog,startTextConversation};
}
export type AgentConversationsContextValue=ReturnType<typeof useIntegration>;
const Context=createContext<AgentConversationsContextValue|null>(null);
export function AgentConversationsProvider({children}:{children:ReactNode}){const value=useIntegration();return <Context.Provider value={value}>{children}</Context.Provider>;}
export function useOptionalAgentConversations(){return useContext(Context);}
export function useAgentConversations(){const value=useOptionalAgentConversations();if(!value)throw new Error('Development Harness integration is not mounted');return value;}
export const useAgentConversationShell=useAgentConversations;

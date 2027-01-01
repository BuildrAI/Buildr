import {ComputerSettings} from './ComputerSettings.tsx';
import { useGoogleAccountRefresh } from './useGoogleAccountRefresh.ts';
import {HarnessSystemPromptSettings} from './HarnessSystemPromptSettings.tsx';
import {ProgrammaticAccessSettings} from './ProgrammaticAccessSettings.tsx';
import {ModelLoginPages} from './model-login-pages.ts';
import {AgentProgramUpdates} from './AgentProgramUpdates.tsx';
import {useCallback,useEffect,useLayoutEffect,useRef,useState,type ReactNode} from 'react';
import {saveModelDefault,type SharedModelDefaultPreference,type modelDefaults} from './conversation-preferences.ts';
import {Alert,App,Button,Select,Tag} from 'antd';
import {DesktopOutlined,ApiOutlined,ArrowLeftOutlined,CloseOutlined,FileTextOutlined,InfoCircleOutlined,SlidersOutlined} from '@ant-design/icons';
import './focus-settings.css';
import {DrawerShell} from '../../components/DrawerShell.tsx';
import {useAgentConversations} from './AgentConversationsContext.tsx';
import {AgentProgramPreparation,type ProgramPreparationStatus} from './AgentProgramPreparation.tsx';
import {ModelsOverview,type BackgroundTaskBanner} from './ModelsOverview.tsx';
import {ModelModalShell} from './ModelModalShell.tsx';
import {SupplierDetailModal} from './SupplierDetailModal.tsx';
import type {ModalAsyncTask} from './model-modal-guard.ts';
import {AccountModelManager,type AccountSelection} from './AccountModelManager.tsx';
import {ModelPreferenceQueue,previewModelPreferences,type ModelPreferenceChange} from './model-preference-queue.ts';
import {MagpieQuotaPanel} from './MagpieQuotaPanel.tsx';
import {Tabs} from 'antd';
import './agent-model-setup.css';
import {modelSourceViews,newModelSourceProvider} from './account-model-view.ts';
import {DEFAULT_CUSTOM_MODELS_PATH} from './custom-provider-model.ts';
import {compatibleExecutorsForSource} from './provider-status.ts';
import {ProviderConnectionDrawer,type ProviderConnectionInitial,type ProviderConnectionInput,type ProviderWizardCallbacks} from './ProviderConnectionDrawer.tsx';
import type {DirectSupplierOption,OnboardingCategory} from './provider-presets.ts';
import type {CustomProviderModelInput,CustomProviderProtocol} from './custom-provider-model.ts';
import type {ModelAccount,ConnectionView,ModelProviderView} from './types.ts';
const waiting=(value:{state:string}|undefined)=>!!value&&['initializing','waiting-browser','checking'].includes(value.state);
type SettingsMode='computer'|'accounts'|'programmatic'|'system-prompt'|'about';
const SETTINGS_NAV_ITEMS:Array<{key:SettingsMode;label:string;icon:ReactNode}>=[
 {key:'accounts',label:'模型',icon:<SlidersOutlined aria-hidden="true"/>},
 {key:'programmatic',label:'程序接入',icon:<ApiOutlined aria-hidden="true"/>},
 {key:'computer',label:'自动操作电脑',icon:<DesktopOutlined aria-hidden="true"/>},
 {key:'system-prompt',label:'系统提示词',icon:<FileTextOutlined aria-hidden="true"/>},
];
function providerAccount(accounts:ModelAccount[],provider:ModelProviderView){
 return accounts.find(account=>provider.connectionId
  ?account.connectionId===provider.connectionId
  :provider.linked?account.id===provider.id||account.provider===provider.id
  :account.provider===provider.id&&!account.connectionId);
}
export function AgentConnectionSettings({productSettings=false,destination,firstSetup=false,modelsPage=false,headerActionsTarget,defaults=[],currentDefault,onDefault,inMain=false,about,navigationWidth}: {productSettings?:boolean;destination?:{accountId?:string;connectionId?:string;components?:boolean};firstSetup?:boolean;modelsPage?:boolean;headerActionsTarget?:HTMLElement|null;defaults?:ReturnType<typeof modelDefaults>;currentDefault?:SharedModelDefaultPreference|null;onDefault?(value:SharedModelDefaultPreference):void;inMain?:boolean;about?:ReactNode;navigationWidth?:number}={}){
 const sections = (about ? [...SETTINGS_NAV_ITEMS, {key:'about' as const,label:'关于 Buildr',icon:<InfoCircleOutlined aria-hidden="true"/>}] : SETTINGS_NAV_ITEMS).filter(item=>!productSettings||item.key!=='accounts');
 const context=useAgentConversations(),{message}=App.useApp();
 const visible=modelsPage||context.settings;
 const [programGeneration,setProgramGeneration]=useState(0),[startProgram,setStartProgram]=useState(false);
 const [mode,setMode]=useState<SettingsMode>(productSettings?'programmatic':'accounts');
 const [components,setComponents]=useState(!!destination?.components);
 const [showDisabled,setShowDisabled]=useState(false);
 const [accounts,setAccounts]=useState<ModelAccount[]>([]),[providers,setProviders]=useState<ModelProviderView[]>([]),[selection,setSelection]=useState<AccountSelection>({sourceId:'all',tab:'quota'});
 const [accountsLoaded,setAccountsLoaded]=useState(false);
 const applied=useRef<typeof destination>(undefined);
 useEffect(()=>{
   if(!destination||applied.current===destination)return;
   const targeted=!!(destination.accountId||destination.connectionId);
   if(targeted&&!destination.components&&!accountsLoaded)return;
   applied.current=destination;
   const account=destination.accountId?accounts.find(a=>a.id===destination.accountId)
     :destination.connectionId?accounts.find(a=>a.connectionId===destination.connectionId):undefined;
   setComponents(!!destination.components||(targeted&&!account));
   if(account?.sourceEnabled===false)setShowDisabled(true);
   setSelection({sourceId:account?.id??'all',tab:'quota'});
 },[destination,accounts,accountsLoaded]);
 const returnButton=useRef<HTMLButtonElement>(null);
 useLayoutEffect(()=>{if(inMain&&visible)returnButton.current?.focus();},[inMain,visible]);
 const setSettings=context.setSettings;
 const back=useCallback(()=>{setSettings(false);requestAnimationFrame(() => document.getElementById('agent-focus-settings-entry')?.focus());},[setSettings]);
 const [providerEditing,setProviderEditing]=useState<ProviderConnectionInitial|null>(null);
 const [providerCategory,setProviderCategory]=useState<OnboardingCategory|undefined>(undefined);
 const [selectedSupplierId,setSelectedSupplierId]=useState<string|undefined>(undefined);
 useLayoutEffect(()=>{
  if(!inMain||!visible)return;
  const hasVisibleOverlay=()=>Array.from(document.querySelectorAll<HTMLElement>('.ant-modal-wrap, .ant-drawer-open, .ant-select-dropdown, .ant-dropdown, .ant-popover')).some(node=>{
   if(node.closest('[hidden], .ant-select-dropdown-hidden, .ant-dropdown-hidden, .ant-popover-hidden'))return false;
   const style=getComputedStyle(node);
   if(style.display==='none'||style.visibility==='hidden'||style.pointerEvents==='none')return false;
   const rect=node.getBoundingClientRect();
   return rect.width>0&&rect.height>0;
  });
  const onKeyDown=(event:KeyboardEvent)=>{
   if(event.key!=='Escape'||event.defaultPrevented||providerEditing)return;
   if(hasVisibleOverlay())return;
   event.preventDefault();
   back();
  };
  window.addEventListener('keydown',onKeyDown);
  return()=>window.removeEventListener('keydown',onKeyDown);
 },[inMain,visible,providerEditing,back]);
 const [busy,setBusy]=useState(false),[error,setError]=useState(''),[program,setProgram]=useState<string|null>(null),[pendingLogin,setPendingLogin]=useState<string|null>(null),[preparing,setPreparing]=useState<Record<string,boolean>>({});
 const [googleRefreshFailed,setGoogleRefreshFailed]=useState(false);
 const [refreshingIds,setRefreshingIds]=useState<string[]>([]);
 const [magpieQuotaRefresh,setMagpieQuotaRefresh]=useState<Record<string,number>>({});
 const [backgroundMeta,setBackgroundMeta]=useState<Record<string,{kind:'login'|'executor'|'magpie';label:string;targetId?:string;connectionId?:string}>>({});
 const backgroundMetaRef=useRef(backgroundMeta);backgroundMetaRef.current=backgroundMeta;
 const lastInlinePrepIdRef=useRef<string|undefined>(undefined);
 const prepReporterRef=useRef<((task:ModalAsyncTask|null)=>void)|null>(null);
 const checking=useRef(new Set<string>());
 const gate=useRef(false),readGeneration=useRef(0);
 const accountRead=useRef<AbortController|null>(null);
 const accountsRef=useRef(accounts);
 const update=(account:ModelAccount)=>{const previous=accountsRef.current;const next=previous.some(value=>value.id===account.id)?previous.map(value=>value.id===account.id?account:value):[...previous,account];accountsRef.current=next;setAccounts(next);};
 const refresh=useCallback(async()=>{
  const controller=accountRead.current;
  if(!controller)return;
  const generation=++readGeneration.current;
  const result=await context.api.modelAccounts(controller.signal,true).catch(error=>{
   if(!controller.signal.aborted)throw error;
  });
  if(!result)return;
  if(controller.signal.aborted||generation!==readGeneration.current)return;
  setAccountsLoaded(true);setAccounts(result.accounts);accountsRef.current=result.accounts;setProviders(result.providers);
  void context.refreshModelCatalog().catch(()=>{});
 },[context.api,context.refreshModelCatalog]);
 useGoogleAccountRefresh(visible&&mode==='accounts',context.api,
  ()=>{setGoogleRefreshFailed(false);void refresh().catch(()=>{});},()=>setGoogleRefreshFailed(true));
 const act=async(operation:()=>Promise<void>):Promise<boolean>=>{if(gate.current)return false;gate.current=true;setBusy(true);setError('');try{await operation();await refresh();return true;}catch(failure){setError(failure instanceof Error?failure.message:'操作未完成。');await refresh().catch(()=>{});return false;}finally{gate.current=false;setBusy(false);}};
 const revisions=context.connections.map(connection=>connection.id+':'+connection.revision).join(',');
 useEffect(()=>{
  if(!visible||productSettings)return;
  const controller=new AbortController();
  accountRead.current=controller;
  return()=>{accountRead.current=null;controller.abort();};
 },[visible]);
 useEffect(()=>{if(!visible)setProviderEditing(null);},[visible]);
 useEffect(()=>{
  if(!visible||productSettings)return;
  const controller=accountRead.current;
  void refresh().catch(failure=>{if(controller&&!controller.signal.aborted&&mode==='accounts'){setAccountsLoaded(true);setError(failure instanceof Error?failure.message:'供应商读取失败。');}});
 },[visible,mode,revisions,refresh]);
 const active=[...context.connections.filter(connection=>waiting(connection.loginAttempt)).map(connection=>'native:'+connection.id+':'+connection.loginAttempt!.id),...accounts.filter(account=>!account.connectionId&&waiting(account.loginAttempt)).map(account=>account.id+':'+account.loginAttempt!.id)].join(',');
 useEffect(()=>{if(!visible||productSettings||!active)return;const controller=new AbortController();let reading=false;const timer=setInterval(()=>{if(reading)return;reading=true;void (async()=>{const updates=await Promise.all(active.split(',').map(async key=>{const parts=key.split(':');if(parts[0]==='native'){const connection=await context.api.loginAttempt(parts[1],parts[2],controller.signal);return{kind:'native' as const,connection,settled:!waiting(connection.loginAttempt)};}const account=await context.api.modelLoginAttempt(parts[0],parts[1],controller.signal);return{kind:'standalone' as const,account,settled:!waiting(account.loginAttempt)};}));if(controller.signal.aborted)return;const settled=updates.some(item=>item.settled);try{await refresh();if(settled)void context.refreshConnections().catch(()=>{});}finally{for(const item of updates){if(item.kind==='native')context.updateConnection(item.connection);else update(item.account);}}})().catch(failure=>{if(!controller.signal.aborted)setError(failure instanceof Error?failure.message:'登录观察失败。');}).finally(()=>{reading=false;});},750);return()=>{controller.abort();clearInterval(timer);};},[visible,active,context.api,context.updateConnection,context.refreshConnections,refresh]);
 const loginPages=useRef<ModelLoginPages|null>(null);
 if(!loginPages.current)loginPages.current=new ModelLoginPages(()=>window.open('about:blank','_blank'));
 useEffect(()=>{loginPages.current!.observe(accounts);},[accounts]);
 useEffect(()=>()=>loginPages.current!.close(),[]);
 const onPending=useCallback((id:string,value:boolean)=>setPreparing(previous=>previous[id]===value?previous:{...previous,[id]:value}),[]);
 const firstLogin=useRef<string|null>(null);
 const nativeLogin=async(connection:ConnectionView)=>{context.updateConnection(await context.api.login(connection));};
 useEffect(()=>{if(!pendingLogin||preparing[pendingLogin]||busy)return;const connection=context.connections.find(connection=>connection.id===pendingLogin);if(connection?.enabled&&connection.configPath){setPendingLogin(null);setProgram(null);void act(()=>nativeLogin(connection));}},[pendingLogin,preparing,revisions,busy]);
 function login(id:string){if(gate.current)return;const inOnboarding=Boolean(modelsPage&&providerEditing);const account=accountsRef.current.find(account=>account.id===id);const reserved=account&&!account.connectionId?loginPages.current!.reserve(id):undefined;void act(async()=>{
  let account=accountsRef.current.find(account=>account.id===id);
  if(!account){const provider=providers.some(item=>item.id===id&&item.linked)?id:newModelSourceProvider(id);if(!provider)throw new Error('供应商已变化，请刷新后重试。');account=await context.api.addModelAccount(provider);update(account);if(!inOnboarding)setSelection(current=>({...current,sourceId:account!.id}));}
  if(firstSetup&&!account.models.length&&!currentDefault)firstLogin.current=account.id;
  if(account.connectionId){const connection=context.connections.find(connection=>connection.id===account!.connectionId);if(!connection)throw new Error('请重新读取执行器列表。');if(!(connection.enabled||connection.executable)||!connection.configPath){if(inOnboarding)throw new Error(`请先在当前弹窗内完成 ${connection.label||connection.id} 执行器准备后再登录。`);setSelection({sourceId:account.id,tab:'quota'});setPendingLogin(connection.id);setStartProgram(true);setProgramGeneration(value=>value+1);setProgram(connection.id);return;}const target=connection.enabled?connection:await context.api.connect(connection.id,connection.revision);if(target!==connection)context.updateConnection(target);await nativeLogin(target);}
  else {const result=await context.api.modelAccountAction(account,'login-attempts');reserved?.bind(result.loginAttempt?.id);update(result);}
 }).then(success=>{if(!success)reserved?.close();});}
 function configureKey(id:string,key:string){return act(async()=>{let account=accounts.find(item=>item.id===id);if(!account){const provider=newModelSourceProvider(id),declared=provider?providers.find(item=>item.id===provider):undefined;if(!provider||(declared&&declared.authentication?.type!=='api-key'))throw new Error('供应商已变化，请刷新后重试。');account=await context.api.addModelAccount(provider);update(account);setSelection(current=>({...current,sourceId:account!.id}));}const configured=await context.api.configureModelAccount(account,key);update(configured);setSelection(current=>({...current,sourceId:configured.id}));});}
 async function saveProvider(input:ProviderConnectionInput):Promise<void>{
  let account:ModelAccount|undefined,startLogin=false;
  let failureMessage='';
  const saved=await act(async()=>{
   try{
    if(input.kind==='magpie'){
     const existing=input.accountId?await context.api.modelAccount(input.accountId):undefined;
     if(existing&&existing.provider!=='magpie')throw new Error('供应商已变化，请刷新后重试。');
     account=existing?await context.api.configureCustomModelAccount(existing,{label:'Magpie',baseUrl:input.baseUrl!,protocol:'responses',useApiKey:false,prepareLocalGateway:input.prepareLocalGateway}):await context.api.addMagpie(input);
     if(firstSetup&&!existing&&!currentDefault)firstLogin.current=account.id;
     update(account);setSelection({sourceId:account.id,tab:'models'});return;
    }
    if(input.kind==='custom'){
     const custom={label:input.label,baseUrl:input.baseUrl!,protocol:input.protocol!,modelsPath:input.modelsPath??DEFAULT_CUSTOM_MODELS_PATH,useApiKey:Boolean(input.useApiKey),...(input.apiKey?{apiKey:input.apiKey}:{})};
     const existing=input.accountId?await context.api.modelAccount(input.accountId):undefined;
     const endpoint=(url:string)=>url.trim().replace(/\/+$/,'');
     if((!existing||endpoint(existing.custom?.baseUrl??'')!==endpoint(custom.baseUrl)||existing.custom?.protocol!==custom.protocol)&&accountsRef.current.some(item=>item.id!==existing?.id&&item.provider==='custom'&&item.custom&&
       endpoint(item.custom.baseUrl)===endpoint(custom.baseUrl)&&item.custom.protocol===custom.protocol)){
       throw new Error('该端点与协议已接入，请编辑已有供应商。');
     }
     if(existing&&!existing.custom)throw new Error('供应商已变化，请刷新后重试。');
     account=existing
       ?await context.api.configureCustomModelAccount(existing,{...custom,models:existing.custom?.models??[]})
       :await context.api.addCustomModelAccount({...custom,models:[]});
     if(!account)throw new Error('供应商未创建。');
     update(account);
     setSelection({sourceId:account.id,tab:'models'});
     return;
    }
    const provider=providers.find(item=>item.id===input.kind);
    if(!provider)throw new Error('供应商已变化，请刷新后重试。');
    if(provider.connectionId)throw new Error('请从执行器管理检查连接后重试。');
    let existing=providerAccount(accountsRef.current,provider);
    if(!existing){existing=await context.api.addModelAccount(provider.id);update(existing);}
    if(provider.authentication?.type==='api-key'){
     if(!input.apiKey)throw new Error('请输入 API Key。');
     account=await context.api.configureModelAccount(existing,input.apiKey);
    }else{
     account=existing;
     startLogin=account.status!=='ready'||!account.enabled;
    }
    update(account);
    setSelection({sourceId:account.id,tab:'quota'});
   }catch(failure){
    failureMessage=failure instanceof Error?failure.message:'';
    throw failure;
   }
  });
  if(!saved)throw new Error(failureMessage||'供应商配置未完成。');
  setProviderEditing(null);
  if(account&&startLogin)login(account.id);
 }
 async function deleteProvider(id:string):Promise<void>{
  const account=accountsRef.current.find(item=>item.id===id);
  if(!account)throw new Error('供应商已变化，请刷新后重试。');
  const deleted=await act(async()=>{await context.api.deleteModelAccount(account);if(!account.connectionId)void context.refreshConnections().catch(()=>{});});
  if(!deleted)throw new Error('供应商删除未完成。');
  setSelection(current=>current.sourceId===id?{sourceId:'all',tab:current.tab}:current);
  message.success(`已删除「${account.label}」；仍在使用它的对话会在下次发送时要求重新选择模型。`);
 }
 async function runManagedAuthTransition(id:string,switchAccount:boolean):Promise<void>{
  const account=accountsRef.current.find(item=>item.id===id);
  const connection=account?.connectionId?context.connections.find(item=>item.id===account.connectionId):undefined;
  if(!connection)throw new Error('执行器状态已变化，请刷新后重试。');
  let failureMessage='';
  const poll=connection.hostKeyringAuth||switchAccount?setInterval(()=>{void context.refreshConnections().catch(()=>{});},400):undefined;
  const done=await act(async()=>{
   try{
    const updated=(connection.hostKeyringAuth||switchAccount)&&context.api.logoutConnection
      ?await context.api.logoutConnection(connection,switchAccount)
      :await context.api.disconnect(connection);
    context.updateConnection(updated);
   }catch(failure){
    failureMessage=failure instanceof Error?failure.message:'';
    await context.refreshConnections().catch(()=>{});
    throw failure;
   }
  }).finally(()=>{if(poll)clearInterval(poll);});
  if(!done)throw new Error(failureMessage||(switchAccount?'切换账号未完成。':'退出登录未完成。'));
  message.success(switchAccount?`已退出原账号，请完成「${connection.label}」新账号官方登录。`:`已退出「${connection.label}」登录。`);
 }
 async function logoutManaged(id:string):Promise<void>{return runManagedAuthTransition(id,false);}
 async function switchManagedAccount(id:string):Promise<void>{return runManagedAuthTransition(id,true);}
 async function managedAccountImpact(id:string){
  const account=accountsRef.current.find(item=>item.id===id);
  if(!account?.connectionId||!context.api.connectionAccountImpact)return {activeConversations:[],references:0};
  return context.api.connectionAccountImpact(account.connectionId);
 }
 function check(id:string){for(const account of accounts.filter(item=>id==='all'?(item.enabled&&item.sourceEnabled!==false):id===item.id)){if(checking.current.has(account.id))continue;checking.current.add(account.id);setRefreshingIds([...checking.current]);const conn=account.connectionId?context.connections.find(item=>item.id===account.connectionId):undefined;const preCheck=id!=='all'&&conn&&conn.sendGate?.state==='paused'?context.api.check(conn).then(value=>context.updateConnection(value)).catch(()=>{}):Promise.resolve();void preCheck.then(()=>context.api.modelAccountAction(account,'check')).then(value=>{update(value);if(value.id==='native-antigravity')setGoogleRefreshFailed(false);if(value.provider==='magpie')setMagpieQuotaRefresh(current=>({...current,[value.id]:(current[value.id]??0)+1}));}).then(()=>Promise.allSettled([context.refreshModelCatalog(),...(conn?[context.refreshConnections()]:[])])).catch(()=>setError('部分供应商刷新失败，已保留已有信息。')).finally(()=>{checking.current.delete(account.id);setRefreshingIds([...checking.current]);});}}
 function disconnect(id:string){const account=accounts.find(account=>account.id===id);if(account)void act(async()=>{update(await context.api.modelAccountAction(account,'disconnect'));if(!account.connectionId)void context.refreshConnections().catch(()=>{});});}
 function cancel(id:string){const account=accounts.find(account=>account.id===id);if(!account)return;void act(async()=>{if(account.connectionId){const connection=context.connections.find(connection=>connection.id===account.connectionId);if(connection?.loginAttempt)context.updateConnection(await context.api.cancelLogin(connection,connection.loginAttempt.id));}else update(await context.api.cancelModelLogin(account));});}
 async function saveCustomModels(id:string,models:CustomProviderModelInput[]):Promise<void>{
  const account=accountsRef.current.find(item=>item.id===id);
  if(!account?.custom)throw new Error('供应商已变化，请刷新后重试。');
  const saved=await act(async()=>{
   update(await context.api.configureCustomModelAccount(account,{label:account.label,baseUrl:account.custom!.baseUrl,protocol:account.custom!.protocol,modelsPath:account.custom!.modelsPath,useApiKey:account.custom!.useApiKey,models}));
  });
  if(!saved)throw new Error('模型列表未保存。');
 }
 async function saveCustomEndpoint(id:string,input:{label:string;baseUrl:string;protocol:CustomProviderProtocol;modelsPath:string;useApiKey:boolean;apiKey?:string;models:CustomProviderModelInput[]}):Promise<void>{
  const account=accountsRef.current.find(item=>item.id===id);
  if(!account?.custom)throw new Error('供应商已变化，请刷新后重试。');
  let failureMessage='';
  const saved=await act(async()=>{
   try{
    update(await context.api.configureCustomModelAccount(account,{...input,...(input.apiKey?{apiKey:input.apiKey}:{})}));
   }catch(failure){
    failureMessage=failure instanceof Error?failure.message:'';
    throw failure;
   }
  });
  if(!saved)throw new Error(failureMessage||'端点参数保存未完成。');
  message.success('已保存连接参数。');
 }
 function editProvider(id:string){
  const account=accountsRef.current.find(item=>item.id===id);
  if(!account?.custom)return;
  setProviderEditing({kind:account.provider==='magpie'?'magpie':'custom',accountId:account.id,label:account.label,baseUrl:account.custom.baseUrl,protocol:account.custom.protocol,modelsPath:account.custom.modelsPath??DEFAULT_CUSTOM_MODELS_PATH,useApiKey:account.custom.useApiKey,credentialConfigured:account.credentialConfigured});
 }
  const [preferenceQueue]=useState(()=>new ModelPreferenceQueue());
  const [pendingPreferences,setPendingPreferences]=useState<ModelPreferenceChange[][]>([]);
  function changes(values:ModelPreferenceChange[]){
   for(const account of accountsRef.current){
    const batch=values.filter(value=>value.sourceId===account.id);
    if(!batch.length)continue;
    setPendingPreferences(previous=>[...previous,batch]);
    const rows=batch.map(({modelId,enabled,contextWindow,preferredExecutor})=>({id:modelId,enabled,contextWindow,preferredExecutor}));
    void preferenceQueue.enqueue(account,rows,async(observed,prefs)=>{
     try{
      const saved=await context.api.modelPreferences(observed,prefs);
      const current=accountsRef.current.find(item=>item.id===observed.id);
      if(current&&(current.revision===observed.revision||current.revision===saved.revision)){
       ++readGeneration.current;
       update(saved);
      }else{
       await refresh().catch(()=>{});
      }
      void context.refreshModelCatalog().catch(()=>{});
      return saved;
     }catch(failure){
      await refresh().catch(()=>{});
      message.error(failure instanceof Error?failure.message:'模型设置未能确认，请刷新后查看。');
      throw failure;
     }
    }).then(()=>setPendingPreferences(previous=>previous.filter(value=>value!==batch)));
   }
  }
  const recommendation=firstSetup&&!defaults.length&&!currentDefault?accounts.find(account=>
    (!firstLogin.current||account.id===firstLogin.current)&&account.enabled&&account.sourceEnabled!==false&&account.status==='ready'&&
    account.models.length>0&&!account.models.some(model=>model.enabled)&&
    (account.provider==='magpie'||['codex','antigravity'].includes(account.connectionId??''))):undefined;
  const recommendedId=context.connections.find(c=>c.id===recommendation?.connectionId)?.models.find(m=>m.isDefault)?.id;
  const proposed=recommendation?.models.find(model=>model.id===recommendedId)??recommendation?.models[0];
  function enableRecommended(){
    if(!recommendation||!proposed)return;
    firstLogin.current=null;
    changes([{sourceId:recommendation.id,modelId:proposed.id,enabled:true}]);
  }
  useEffect(()=>{
    if(recommendation&&recommendation.id===firstLogin.current&&proposed&&!busy&&!pendingPreferences.length)enableRecommended();
  },[recommendation,proposed,busy,pendingPreferences.length]);
  const sources=modelSourceViews(previewModelPreferences(accounts,pendingPreferences),context.connections,true,modelsPage);
  const configuredProviderIds=providers.filter(provider=>Boolean(providerAccount(accounts,provider))).map(provider=>provider.id);
 const setSourceEnabled=(id:string,enabled:boolean)=>{void act(async()=>{await preferenceQueue.settled;let current=accountsRef.current.find(a=>a.id===id);if(!current){const provider=newModelSourceProvider(id);if(!provider)throw new Error('供应商已变化，请刷新后重试。');current=await context.api.addModelAccount(provider);}else current=await context.api.modelAccount(id);update(await context.api.modelSourceEnabled(current,enabled));if(!current.connectionId)void context.refreshConnections().catch(()=>{});if(!enabled)setSelection({sourceId:'all',tab:selection.tab});});};
 const activeSectionLabel=sections.find(item=>item.key===mode)?.label??'设置';
 const selectedSource=sources.find(source=>source.id===selection.sourceId&&(showDisabled||source.sourceEnabled!==false));
 const selectedSourceLabel=selectedSource?.providerLabel||'全部供应商';
 const crumbLabel=mode==='accounts'?`${activeSectionLabel} / ${selectedSourceLabel}`:activeSectionLabel;
 const componentId=accounts.find(account=>account.id===selection.sourceId)?.connectionId;
 function showAccount(id:string){
   setComponents(false);if(accountsRef.current.find(a=>a.id===id)?.sourceEnabled===false)setShowDisabled(true);setSelection({sourceId:id,tab:'quota'});
 }
 function pickSupplier(option?:DirectSupplierOption){
  setProviderCategory(undefined);
  setSelectedSupplierId(option?.id);
  setProviderEditing({kind:option?.flow==='magpie'?'magpie':'custom',label:'',baseUrl:'',protocol:'chat-completions',modelsPath:DEFAULT_CUSTOM_MODELS_PATH,useApiKey:false});
 }
 async function saveDefaultPreference(value:SharedModelDefaultPreference){
  if(saveModelDefault(value))onDefault?.(value);
  else message.error('无法保存本地默认模型偏好。');
  if(context.api.saveModelDefaults){
   await context.api.saveModelDefaults({
    modelAccountId:value.modelAccountId!,
    modelAccountIdentity:value.modelAccountIdentity!,
    model:value.model!,
    ...(value.connectionId?{connectionId:value.connectionId}:{}),
    ...(value.executorOverride!==undefined?{executorOverride:value.executorOverride}:{}),
   }).catch(()=>{message.warning('本地默认模型已更新，但服务端同步未完成。');});
  }
 }
 function setProviderExecutor(sourceId:string,connectionId:string|null){
  const account=accountsRef.current.find(item=>item.id===sourceId);
  if(!account||!context.api.setModelExecutorPreference)return;
  void act(async()=>{
   const updated=await context.api.setModelExecutorPreference(account,connectionId);
   update(updated);
   void context.refreshModelCatalog().catch(()=>{});
   message.success(connectionId?'已保存该供应商的默认执行器偏好。':'已恢复为自动推荐执行器。');
  });
 }
 function prepareExecutor(connectionId:string){
  setProviderEditing(null);
  setSelectedSupplierId(undefined);
  setComponents(true);
  setStartProgram(true);
  setProgramGeneration(value=>value+1);
  setProgram(connectionId);
 }
 async function enableModelsForWizard(account:ModelAccount,modelIds:string[],options:{preferredExecutor?:string;setAsDefault?:boolean}){
  let latest=account;
  if(options.preferredExecutor&&context.api.setModelExecutorPreference&&latest.sharing?.kind!=='executor-exclusive'){
   latest=await context.api.setModelExecutorPreference(latest,options.preferredExecutor).catch(()=>latest);
   update(latest);
  }
  const prefs=modelIds.map(id=>({id,enabled:true}));
  if(prefs.length){
   latest=await context.api.modelPreferences(latest,prefs);
   update(latest);
  }
  await refresh();
  setSelection({sourceId:'all',tab:'models'});
  if(options.setAsDefault&&modelIds[0]){
   const routeId=options.preferredExecutor||context.connections.find(c=>c.enabled&&c.configPath)?.id||'codex';
   await saveDefaultPreference({
    version:1,
    connectionId:routeId,
    modelAccountId:latest.id,
    modelAccountIdentity:latest.identity,
    model:modelIds[0],
    executorOverride:false,
   });
  }
 }
 const handleModalBackground=useCallback((task:ModalAsyncTask,targetId?:string)=>{
  const kind=task.kind==='login'?'login':task.kind==='magpie-prepare'?'magpie':'executor';
  const connectionId=kind==='executor'?lastInlinePrepIdRef.current:undefined;
  const key=`${kind}:${connectionId??targetId??'global'}`;
  setBackgroundMeta(prev=>({...prev,[key]:{kind,label:task.label,targetId,connectionId}}));
 },[]);
 const bgKeys=Object.entries(backgroundMeta).filter(([,meta])=>meta.kind==='executor'||meta.kind==='magpie').map(([k])=>k).join(',');
 useEffect(()=>{
  if(!visible||!bgKeys)return;
  const controller=new AbortController();
  const poll=async()=>{
   const entries=Object.entries(backgroundMetaRef.current).filter(([,meta])=>meta.kind==='executor'||meta.kind==='magpie');
   const settledKeys:string[]=[];
   await Promise.all(entries.map(async([key,meta])=>{
    if(meta.kind==='magpie'){
     const status=await context.api.magpiePrepareStatus().catch(()=>null);
     if(status&&['idle','ready','failed'].includes(status.phase))settledKeys.push(key);
    }else if(meta.kind==='executor'&&meta.connectionId){
     const current=await context.api.currentPreparation(meta.connectionId,controller.signal).catch(()=>null);
     const st=current?.attempt?.state;
     if(!st||!['discovering','installing','connecting','waiting-login'].includes(st)){
      settledKeys.push(key);
      void context.refreshConnections().catch(()=>{});
     }
    }
   }));
   if(controller.signal.aborted||!settledKeys.length)return;
   setBackgroundMeta(prev=>{
    const next={...prev};
    for(const key of settledKeys)delete next[key];
    return next;
   });
  };
  const timer=setInterval(()=>{void poll();},1500);
  return()=>{controller.abort();clearInterval(timer);};
 },[visible,bgKeys,context.api,context.refreshConnections]);
 const renderInlinePreparation=useCallback((connectionId:string,onStatus:(task:ModalAsyncTask|null)=>void)=>{
  const item=context.connections.find(c=>c.id===connectionId);
  if(!item)return <Alert type="warning" showIcon message="未找到对应执行器信息，请刷新后重试。"/>;
  lastInlinePrepIdRef.current=item.id;
  prepReporterRef.current=onStatus;
  const handleStatus=(status:ProgramPreparationStatus)=>{
   onPending(status.connectionId,status.pending);
   if(status.pending){
    lastInlinePrepIdRef.current=status.connectionId;
    onStatus({
     kind:'executor-install',
     label:`准备 ${item.label || item.id} 执行器`,
     description:status.message||'正在下载并准备执行器程序…',
     canBackground:true,
     canCancel:status.canCancel,
     cancelLabel:'取消准备',
     onCancel:status.canCancel?()=>status.cancel():undefined,
    });
   }else{
    onStatus(null);
   }
  };
  return <AgentProgramPreparation visible={visible} key={`inline-${item.id}`} connection={item} autoStart onPending={onPending} onStatusChange={handleStatus}/>;
 },[context.connections,onPending,visible]);
 const activeBackgroundTasks=Object.entries(backgroundMeta).reduce<BackgroundTaskBanner[]>((acc,[key,meta])=>{
  if(meta.kind==='login'){
   const byId=accounts.find(a=>a.id===meta.targetId);
   const matched=byId??accounts.find(a=>{
    const conn=a.connectionId?context.connections.find(c=>c.id===a.connectionId):undefined;
    return Boolean(waiting(conn?.loginAttempt)||waiting(a.loginAttempt));
   });
   const conn=matched?.connectionId?context.connections.find(c=>c.id===matched.connectionId):undefined;
   const stillPending=Boolean(waiting(conn?.loginAttempt)||waiting(matched?.loginAttempt));
   if(!stillPending||!matched)return acc;
   acc.push({id:key,label:`${matched.label||'账号'}登录`,onResume:()=>showAccount(matched.id)});
  }else if(meta.kind==='executor'){
   acc.push({id:key,label:meta.label,onResume:()=>{
    if(meta.connectionId){setProgram(meta.connectionId);setStartProgram(false);}
    setComponents(true);
   }});
  }else{
   acc.push({id:key,label:meta.label,onResume:()=>{const magpie=accountsRef.current.find(a=>a.provider==='magpie');if(magpie)editProvider(magpie.id);else pickSupplier({id:'magpie',label:'Magpie',subtitle:'',keywords:'',flow:'magpie',providerId:'magpie'});}});
  }
  return acc;
 },[]);
 const wizardCallbacks:ProviderWizardCallbacks={
  accounts,
  connections:context.connections,
  onStartLogin:async(providerId)=>{
   const provider=providers.find(item=>item.id===providerId);
   if(!provider)throw new Error('供应商已变化，请刷新后重试。');
   let account=providerAccount(accountsRef.current,provider);
   if(!account){
    account=await context.api.addModelAccount(provider.id);
    update(account);
   }
   login(account.id);
   return account;
  },
  onCancelLogin:account=>cancel(account.id),
  onPrepareExecutor:prepareExecutor,
  renderExecutorPreparation:renderInlinePreparation,
  onEnableModels:enableModelsForWizard,
  onProbeMagpie:url=>context.api.probeMagpie(url),
  onMagpiePrepareStatus:()=>context.api.magpiePrepareStatus(),
  onConnectMagpie:async({baseUrl,prepareLocalGateway})=>{
   const existing=accountsRef.current.find(item=>item.provider==='magpie');
   const account=existing
    ?await context.api.configureCustomModelAccount(existing,{label:'Magpie',baseUrl:baseUrl||existing.custom?.baseUrl||'http://127.0.0.1:3425/v1',protocol:'responses',useApiKey:false,prepareLocalGateway})
    :await context.api.addMagpie({baseUrl,prepareLocalGateway});
   update(account);
   await refresh();
   return account;
  },
  onOpenMagpieSettings:async(account)=>{await context.api.openModelSettings(account);},
  onRefreshAccount:async(account)=>{
   const refreshed=await context.api.modelAccountAction(account,'check');
   update(refreshed);
   await refresh();
   return refreshed;
  },
  onTestCustom:input=>context.api.testCustomModels(input),
  onSaveOfficialApiKey:async({providerId,apiKey})=>{
   const provider=providers.find(item=>item.id===providerId);
   if(!provider)throw new Error('供应商已变化，请刷新后重试。');
   let account=providerAccount(accountsRef.current,provider);
   if(!account){account=await context.api.addModelAccount(provider.id);update(account);}
   const configured=await context.api.configureModelAccount(account,apiKey);
   update(configured);
   await refresh();
   return configured;
  },
  onSaveCustomWizard:async(input)=>{
   const payload={
    label:input.label,
    baseUrl:input.baseUrl,
    protocol:input.protocol,
    modelsPath:input.modelsPath,
    useApiKey:input.useApiKey,
    ...(input.apiKey?{apiKey:input.apiKey}:{}),
    models:input.models,
   };
   const existing=input.accountId?await context.api.modelAccount(input.accountId):undefined;
   const saved=existing
    ?await context.api.configureCustomModelAccount(existing,payload)
    :await context.api.addCustomModelAccount(payload);
   update(saved);
   if(input.enabledModelIds.length){
    await enableModelsForWizard(saved,input.enabledModelIds,{preferredExecutor:input.preferredExecutor,setAsDefault:input.setAsDefault});
   }else{
    await refresh();
   }
  },
 };
 const detailExecutorBar=selectedSource&&(()=>{
  const isFixed=Boolean(selectedSource.sharing?.kind==='executor-exclusive'||selectedSource.exclusiveReason||selectedSource.provider==='antigravity');
  const compat=compatibleExecutorsForSource(selectedSource,context.connections);
  const ready=compat.filter(item=>item.ready);
  return <div className="setup-wizard-card" style={{marginBottom:14}}>
   <div className="setup-wizard-row" style={{alignItems:'center'}}>
    <div>
     <strong>默认执行器偏好</strong>
     <p>{isFixed?(selectedSource.exclusiveReason||'受官方授权限制，此账号仅支持使用固定执行器。'):'全局默认模型和本供应商的新对话将优先使用此执行器。'}</p>
    </div>
    {isFixed?<Tag>Antigravity（固定）</Tag>:ready.length===0?<Button size="small" type="primary" onClick={()=>prepareExecutor(compat[0]?.id??'codex')}>安装执行器</Button>:<Select size="small" aria-label={`${selectedSource.providerLabel} 默认执行器偏好`} style={{minWidth:180}} disabled={busy||selectedSource.sourceEnabled===false} value={selectedSource.preferredExecutor??'__auto__'} options={[{value:'__auto__',label:`自动推荐（${ready[0]?.label??'—'}）`},...compat.map(item=>({value:item.id,label:`${item.label}${item.ready?'':'（未准备）'}`,disabled:!item.ready}))]} onChange={value=>setProviderExecutor(selectedSource.id,value==='__auto__'?null:value)}/>}
   </div>
  </div>;
 })();
 const runtimePanel=<AgentProgramUpdates scope="settings" active={visible} onlyConnection={components?undefined:componentId} connections={context.connections} accounts={accounts} preparationId={program} onPrepare={id=>{setStartProgram(true);setProgramGeneration(value=>value+1);setProgram(id);}} onManageAccount={(accountId,startLogin)=>{showAccount(accountId);if(startLogin)login(accountId);}} onDetails={(id,open)=>{if(open&&program!==id){setStartProgram(false);setProgram(id);}else if(!open&&program===id)setProgram(null);}} renderPreparation={id=>{const item=context.connections.find(item=>item.id===id);return item&&<AgentProgramPreparation visible={visible} key={id+programGeneration} connection={item} onPending={onPending} autoStart={program===id&&startProgram}/>;}}/>;
 const renderContent=(hideModeTabs:boolean)=><section className="ams-setup">
 {!hideModeTabs&&<Tabs activeKey={mode} onChange={value=>setMode(value as SettingsMode)} items={sections}/>}
 {mode==='about'?about:mode==='programmatic'?<div className="ams-notifications"><ProgrammaticAccessSettings/></div>:
 mode==='computer'?<div className="ams-notifications"><ComputerSettings/></div>:
 mode==='system-prompt'?<div className="ams-notifications"><HarnessSystemPromptSettings/></div>:
 <div className="ams-accounts">
 {error&&<Alert type="warning" showIcon message={error} style={{marginBottom:16}}/>}
 {googleRefreshFailed&&<Alert type="warning" showIcon message="Google AI 刷新未完成，已保留上次观察。"/>}
 <AccountModelManager advanced={mode==='accounts'&&<>{detailExecutorBar}{componentId&&<details key={componentId} open={program===componentId||undefined}>
   <summary>高级设置 · 执行器管理</summary>
   {runtimePanel}
 </details>}</>} showDisabled={showDisabled} onShowDisabled={setShowDisabled} onSourceEnabled={setSourceEnabled} refreshingIds={refreshingIds} detailOnly={modelsPage} sources={sources.map(({program:_,...source})=>source)} selection={selection} busy={busy} onSelect={setSelection} onRefresh={check} onLogin={login} onDisconnect={disconnect} onPrepare={login} onCancelLogin={cancel} onConfigureKey={async(id,key)=>{if(!await configureKey(id,key))throw new Error('API Key 配置未完成。');}} onAddProvider={()=>pickSupplier()} onEditProvider={editProvider} renderMagpieQuota={id=>{const account=accounts.find(item=>item.id===id);return account&&<MagpieQuotaPanel key={id} accountId={id} revision={account.revision} enabled={account.enabled&&account.sourceEnabled!==false} refreshToken={magpieQuotaRefresh[id]??0} read={context.api.modelGatewayQuota}/>;}} onOpenProvider={id=>void act(async()=>{const account=await context.api.modelAccount(id);await context.api.openModelSettings(account);})} onDeleteProvider={deleteProvider} onDeleteUsage={async id=>(await context.api.modelAccountUsage(id)).references} onLogoutManaged={logoutManaged} onSwitchManagedAccount={switchManagedAccount} onManagedAccountImpact={managedAccountImpact} onCustomModels={saveCustomModels} onCustomDiscover={input=>context.api.discoverCustomModels({baseUrl:input.baseUrl,protocol:input.protocol,modelsPath:input.modelsPath,useApiKey:input.useApiKey,...(input.accountId?{accountId:input.accountId}:{}),...(input.apiKey?{apiKey:input.apiKey}:{})})} onEnable={values=>changes(values)} onContext={(sourceId,modelId,contextWindow)=>changes([{sourceId,modelId,contextWindow}])}/>
 </div>}
 </section>;
  const activeDetailSource=modelsPage&&!components&&selection.sourceId!=='all'?sources.find(item=>item.id===selection.sourceId):undefined;
  const anyPreparing=Object.values(preparing).some(Boolean);
  const componentsAsyncTask:ModalAsyncTask|null=anyPreparing?{
   kind:'executor-install',
   label:'正在准备执行器',
   description:'执行器程序下载或连接正在进行中。',
   canBackground:true,
   canCancel:false,
  }:null;
  return <>{modelsPage?<section className="agent-conversation-settings model-account-settings models-page-section">
   {error&&!activeDetailSource&&<Alert type="warning" showIcon message={error} style={{marginBottom:14}}/>}
   {googleRefreshFailed&&<Alert type="warning" showIcon message="Google AI 刷新未完成，已保留上次观察。" style={{marginBottom:14}}/>}
   {proposed&&<Button type="primary" style={{marginBottom:12}} disabled={busy||!!pendingPreferences.length} onClick={enableRecommended}>启用推荐模型 {proposed.id}</Button>}
   <ModelsOverview
    sources={sources}
    connections={context.connections}
    defaults={defaults}
    current={currentDefault}
    disabled={busy}
    showDisabled={showDisabled}
    refreshing={refreshingIds.length>0}
    backgroundTasks={activeBackgroundTasks}
    headerActionsTarget={headerActionsTarget}
    onDefault={value=>{void saveDefaultPreference(value);}}
    onSelect={next=>showAccount(next.sourceId)}
    onAdd={()=>pickSupplier()}
    onPickSupplier={pickSupplier}
    onRefresh={target=>check(target??'all')}
    onShowDisabled={setShowDisabled}
    onSourceEnabled={setSourceEnabled}
    onComponents={()=>setComponents(true)}
   />
   {activeDetailSource&&<SupplierDetailModal
    key={activeDetailSource.id}
    open
    source={activeDetailSource}
    connections={context.connections}
    defaults={defaults}
    currentDefault={currentDefault}
    busy={busy}
    refreshing={refreshingIds.includes(activeDetailSource.id)}
    error={error||undefined}
    renderMagpieQuota={id=>{const account=accounts.find(item=>item.id===id);return account&&<MagpieQuotaPanel key={id} accountId={id} revision={account.revision} enabled={account.enabled&&account.sourceEnabled!==false} refreshToken={magpieQuotaRefresh[id]??0} read={context.api.modelGatewayQuota}/>;}}
    renderExecutorPreparation={renderInlinePreparation}
    onBackgroundTask={task=>handleModalBackground(task,activeDetailSource.id)}
    onClose={()=>setSelection({sourceId:'all',tab:'models'})}
    onDefault={value=>{void saveDefaultPreference(value);}}
    onProviderExecutor={setProviderExecutor}
    onSaveModelSettings={(sourceId,modelId,patch)=>changes([{sourceId,modelId,...patch}])}
    onEnableModels={values=>changes(values)}
    onRefresh={target=>check(target)}
    onLogin={login}
    onCancelLogin={cancel}
    onDisconnect={disconnect}
    onDeleteProvider={deleteProvider}
    onConfigureKey={async(id,key)=>{if(!await configureKey(id,key))throw new Error('API Key 配置未完成。');}}
    onOpenMagpieWizard={id=>{setSelection({sourceId:'all',tab:'models'});editProvider(id);}}
    onOpenProvider={id=>void act(async()=>{const account=await context.api.modelAccount(id);await context.api.openModelSettings(account);})}
    onSourceEnabled={setSourceEnabled}
    onCustomModels={saveCustomModels}
    onCustomDiscover={input=>context.api.discoverCustomModels({baseUrl:input.baseUrl,protocol:input.protocol,modelsPath:input.modelsPath,useApiKey:input.useApiKey,...(input.accountId?{accountId:input.accountId}:{}),...(input.apiKey?{apiKey:input.apiKey}:{})})}
    onTestCustom={input=>context.api.testCustomModels(input)}
    onSaveCustomEndpoint={saveCustomEndpoint}
    onSwitchManagedAccount={id=>void switchManagedAccount(id)}
    onLogoutManaged={id=>void logoutManaged(id)}
   />}
   {components&&<ModelModalShell
    open
    width="min(760px, calc(100vw - 32px))"
    title="执行器管理"
    subtitle="检查、安装或更新 Codex、DSH、Claude Code 与 Antigravity 等本机执行器"
    asyncTask={componentsAsyncTask}
    closeAriaLabel="关闭执行器管理"
    onBackgroundTask={task=>handleModalBackground(task,'components')}
    onClose={()=>{setComponents(false);setStartProgram(false);setProgram(null);}}
    footer={<><span/><Button onClick={()=>{setComponents(false);setStartProgram(false);setProgram(null);}}>关闭</Button></>}
   >
    {runtimePanel}
   </ModelModalShell>}
  </section>:inMain ? (visible&&<section className="ac-focus-settings agent-conversation-settings model-account-settings" id="agent-focus-settings" aria-label="设置">
  <aside className="ac-focus-settings-nav" aria-label="设置分类" style={{flexBasis:navigationWidth}}>
   <button ref={returnButton} type="button" className="ac-focus-settings-nav-item ac-focus-settings-back" onClick={back}>
    <ArrowLeftOutlined aria-hidden="true"/>返回应用
   </button>
   <nav className="ac-focus-settings-nav-list">
    {sections.map(item=><button key={item.key} type="button" className={`ac-focus-settings-nav-item${mode===item.key?' is-active':''}`} aria-current={mode===item.key?'page':undefined} onClick={()=>setMode(item.key)}>{item.icon}<span className="ac-focus-settings-nav-label">{item.label}</span></button>)}
   </nav>
  </aside>
  <div className="ac-focus-settings-main">
   <header className="ac-focus-settings-topbar">
    <span className="ac-focus-settings-crumb">{crumbLabel}</span>
    <Button type="text" className="ac-focus-settings-close" aria-label="关闭设置" title="关闭设置" icon={<CloseOutlined aria-hidden="true"/>} onClick={back}/>
   </header>
   <div className={`ac-focus-settings-scroll${mode==='accounts'?' is-master-detail':''}`}>
    <div className={`ac-focus-settings-body${mode==='accounts'?' is-accounts':mode==='system-prompt'?' is-system-prompt':''}`}>
     {renderContent(true)}
    </div>
   </div>
  </div>
 </section>) : <DrawerShell open={visible} title="设置" onClose={()=>context.setSettings(false)} closeAriaLabel="关闭设置" width="min(800px,100vw)" rootClassName="agent-conversation-settings model-account-settings">{renderContent(false)}</DrawerShell>}
 {providerEditing&&<ProviderConnectionDrawer key={providerEditing.accountId??selectedSupplierId??providerEditing.kind} open initial={providerEditing} initialCategory={providerCategory} initialSupplierId={selectedSupplierId} providers={providers} wizard={modelsPage?wizardCallbacks:undefined} onBackgroundTask={task=>handleModalBackground(task,providerEditing.accountId??selectedSupplierId??providerEditing.kind)} onExisting={modelsPage?id=>{
   const provider=providers.find(p=>p.id===id);
   const account=provider&&providerAccount(accounts,provider);
   setProviderEditing(null);
   setSelectedSupplierId(undefined);
   if(account)showAccount(account.id);else setComponents(true);
 }:undefined} connections={context.connections} configuredProviders={configuredProviderIds} busy={busy} onClose={()=>{setProviderEditing(null);setProviderCategory(undefined);setSelectedSupplierId(undefined);}} onSave={saveProvider}/>}
 </>;
}

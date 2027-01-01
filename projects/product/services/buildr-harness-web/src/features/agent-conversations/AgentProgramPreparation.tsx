import {DownloadStatus} from './DownloadStatus.tsx';
import { useEffect, useRef, useState } from 'react';
import { Alert, Button, Select, Spin } from 'antd';
import { useAgentConversations } from './AgentConversationsContext.tsx';
import type { ConnectionView, PreparationView } from './types.ts';

const active = (attempt?: PreparationView) => Boolean(attempt && ['discovering','installing','connecting','waiting-login'].includes(attempt.state));
export interface ProgramPreparationStatus {
  connectionId: string;
  pending: boolean;
  canCancel: boolean;
  message: string;
  cancel(): Promise<void>;
}
export function AgentProgramPreparation({connection,onPending,onStatusChange,autoStart=false,visible}:{visible:boolean;connection:ConnectionView;onPending:(id:string,pending:boolean)=>void;onStatusChange?:(status:ProgramPreparationStatus)=>void;autoStart?:boolean}) {
  const context = useAgentConversations();
  const [attempt,setAttempt] = useState<PreparationView>();
  const [path,setPath] = useState(''), [busy,setBusy] = useState(false), [error,setError] = useState('');
  const [initialObserved,setInitialObserved] = useState(false);
  const autoStarted=useRef(false);
  const epoch = useRef(0), mounted = useRef(true);
  const pending = active(attempt), catalog = attempt?.catalog;
  const accept = (value:PreparationView) => {setAttempt(value);context.updateConnection(value.connection);};
  useEffect(() => {mounted.current=true; return () => {mounted.current=false;epoch.current++;};},[]);
  useEffect(() => {onPending(connection.id,pending);return () => onPending(connection.id,false);},[pending,connection.id,onPending]);
  useEffect(() => {
    if(!visible)return;
    const controller=new AbortController(),observedEpoch=epoch.current;
    void context.api.currentPreparation(connection.id,controller.signal).then(value=>{
      if(controller.signal.aborted||epoch.current!==observedEpoch)return;
      if(value.attempt){setAttempt(value.attempt);context.updateConnection(value.attempt.connection);if(active(value.attempt))autoStarted.current=true;}
      setInitialObserved(true);
    }).catch(failure=>{if(!controller.signal.aborted)setError(failure instanceof Error?failure.message:'读取准备状态失败。');});
    return()=>controller.abort();
  },[visible,connection.id,context.api,context.updateConnection]);
  useEffect(() => {
    if (!visible || !attempt || !active(attempt)) return;
    const controller = new AbortController(), observedEpoch=epoch.current; let reading=false;
    const timer=setInterval(() => {
      if(reading)return;reading=true;
      void context.api.preparation(connection.id,attempt.id,controller.signal).then(value => {
        if(!controller.signal.aborted&&observedEpoch===epoch.current){setAttempt(value);context.updateConnection(value.connection);}
      }).catch(failure => {if(!controller.signal.aborted){setError(failure instanceof Error?failure.message:'读取准备状态失败。');clearInterval(timer);}}).finally(()=>{reading=false;});
    },1200);
    return()=>{clearInterval(timer);controller.abort();};
  },[visible,attempt?.id,attempt?.state,connection.id,context.api,context.updateConnection]);
  const prepare=async(install=false)=>{
    if(busy)return;const requestEpoch=++epoch.current;setBusy(true);setError('');
    try{
      const value=await context.api.prepareConnection(connection,install?{install:true}:path?{executable:path}:{});
      if(mounted.current&&epoch.current===requestEpoch)accept(value);
    }catch(failure){if(mounted.current&&epoch.current===requestEpoch)setError(failure instanceof Error?failure.message:'准备未完成。');}
    finally{if(mounted.current)setBusy(false);}
  };
  useEffect(()=>{if(autoStart&&initialObserved&&!autoStarted.current){autoStarted.current=true;void prepare();}},[autoStart,initialObserved]);
  const cancel=async()=>{
    if(!attempt||busy)return;++epoch.current;setBusy(true);setError('');
    try{const value=await context.api.cancelPreparation(connection.id,attempt.id);if(mounted.current)accept(value);}
    catch(failure){if(mounted.current)setError(failure instanceof Error?failure.message:'取消未完成。');}
    finally{if(mounted.current)setBusy(false);}
  };
  const cancelRef=useRef(cancel);cancelRef.current=cancel;
  const onStatusChangeRef=useRef(onStatusChange);onStatusChangeRef.current=onStatusChange;
  useEffect(()=>{
    if(!onStatusChangeRef.current)return;
    onStatusChangeRef.current({connectionId:connection.id,pending,canCancel:pending&&Boolean(attempt),message:attempt?.message||'正在准备执行器…',cancel:()=>cancelRef.current()});
  },[connection.id,pending,attempt?.id,attempt?.message]);
  const desktopNpm=connection.id!=='antigravity'&&typeof document!=='undefined'&&document.querySelector('meta[name="buildr-web-profile"]')?.getAttribute('content')==='desktop';
  const localChoice=attempt?.state==='selection-required'&&catalog?.candidates.some(item=>item.source==='path'&&!item.version&&!item.compatible);
  const needsAction=attempt&&['selection-required','installation-required','failed','cancelled'].includes(attempt.state);
  if(connection.enabled&&connection.configPath&&!pending&&!busy&&!needsAction)return error
    ? <div className="ac-program-preparation" data-testid="agent-program-preparation"><Alert type="warning" showIcon message={error}/></div>
    : null;
  return <div className="ac-program-preparation" data-testid="agent-program-preparation">
    <div className="ac-prepare-steps" aria-label="接入准备流程"><span>检查程序</span><span>准备连接</span><span>程序就绪</span></div>
    {error&&<Alert type="warning" showIcon message={error}/>}
    {attempt&&<div className="ac-preparation-status" role="status" data-state={attempt.state}>{pending&&<Spin size="small"/>}<DownloadStatus message={attempt.message}/></div>}
    {desktopNpm&&attempt&&['installation-required','installing','failed','cancelled','selection-required'].includes(attempt.state)&&<div className="ac-download-hint">在顶部菜单“智能体 → 下载源”切换来源。{pending?'切换后请取消本次准备，再重新安装。':'下次安装生效。'}</div>}
    {localChoice&&<Button type="primary" disabled={busy||(!catalog?.installation.canInstall&&!catalog?.candidates.some(item=>item.compatible))} onClick={()=>void prepare(true)}>由 Buildr 独立管理（推荐）</Button>}
    {localChoice&&catalog?.installation.diagnostic&&<p>{catalog.installation.diagnostic}</p>}
    {catalog&&catalog.candidates.length>0&&<div className="ac-program-choices"><label htmlFor={`agent-program-selection-${connection.id}`}>程序来源</label><Select id={`agent-program-selection-${connection.id}`} aria-label="选择接入程序" value={path||undefined} placeholder={connection.executable||'选择发现的兼容程序'} disabled={pending||busy||Boolean(connection.executable)} onChange={setPath} options={catalog.candidates.map(item=>({value:item.executable,label:`${item.label}${item.version?' · '+item.version:''}${item.source==='path'&&!item.version?' · '+item.executable:item.compatible?'':'（不可用）'}`,disabled:!item.compatible&&!(item.source==='path'&&!item.version&&!item.diagnostic)}))}/>{catalog.candidates.map(item=><div className="ac-program-detail" key={item.executable}><strong>{item.label}{item.version?' · '+item.version:''}</strong><code>{item.executable}</code>{item.diagnostic&&<p>{item.diagnostic}</p>}</div>)}</div>}
    {attempt?.state==='installation-required'&&catalog&&<div className="ac-install-guidance"><p>{catalog.installation.guidance||`Buildr 会准备独立 ${connection.label} 程序，不依赖或修改桌面应用。`}</p><div className="ac-account-actions"><Button href={catalog.installation.url} data-harness-web-link target="_blank" rel="noopener noreferrer">查看官方安装说明</Button>{catalog.installation.canInstall&&<Button disabled={busy} onClick={()=>void prepare(true)}>准备独立程序 · {catalog.installation.version}</Button>}</div>{catalog.installation.diagnostic&&<p>{catalog.installation.diagnostic}</p>}</div>}
    <div className="ac-account-actions"><Button type="primary" aria-label="准备并连接" loading={busy||pending} disabled={!initialObserved||pending||(attempt?.state==='selection-required'&&!path)} onClick={()=>void prepare()}>{attempt?.state==='selection-required'?'使用所选程序并连接':attempt?.state==='installation-required'?'安装后重新检查':'准备并连接'}</Button>{pending&&<Button disabled={busy} onClick={()=>void cancel()}>取消准备</Button>}</div>

  </div>;
}

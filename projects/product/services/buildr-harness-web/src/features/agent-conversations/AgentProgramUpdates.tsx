import {DownloadStatus} from './DownloadStatus.tsx';
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { Alert, App, Button, Tag } from 'antd';
import { RobotOutlined, SyncOutlined } from '@ant-design/icons';
import { agentConversationsApi } from './api/agent-conversations-api.ts';
import type { ConnectionView, ModelAccount, ProgramUpdatesView } from './types.ts';
import {agentProgramView,programUpgradeRunning} from './agent-program-view.ts';
import './agent-program-updates.css';

type Program = ProgramUpdatesView['programs'][number];
type Props = {
  onlyConnection?:string; active: boolean; checkRequest?: number; scope?: 'global' | 'settings'; connections?: ConnectionView[]; accounts?: ModelAccount[];
  preparationId?: string | null; onPrepare?(id: string): void; onManageAccount?(accountId: string, startLogin?: boolean): void; onDetails?(id: string, open: boolean): void; renderPreparation?(id: string): ReactNode;
};
/** Shared current facts and explicit upgrade actions; preparation stays with its owner. */
export function AgentProgramUpdates({ onlyConnection, active, checkRequest = 0, scope = 'settings', connections, accounts, preparationId, onPrepare, onManageAccount, onDetails, renderPreparation }: Props) {
  const {modal} = App.useApp();
  const [snapshot, setSnapshot] = useState<ProgramUpdatesView>();
  const [busy, setBusy] = useState<string | null>(null), [error, setError] = useState('');
  const generation = useRef(0), gate = useRef(false), mounted = useRef(true);
  const check = useCallback(async (connectionId?: string) => {
    if (gate.current) return;
    gate.current = true; const observed = ++generation.current;
    setBusy(connectionId ?? '*'); setError('');
    try { const result = await agentConversationsApi.checkProgramUpdates(connectionId); if (mounted.current && observed === generation.current) setSnapshot(result); }
    catch (failure) { if (mounted.current && observed === generation.current) setError(failure instanceof Error ? failure.message : '检查未完成，请重试。'); }
    finally { gate.current = false; if (mounted.current) setBusy(null); }
  }, []);
  const upgrading = snapshot?.programs.some(programUpgradeRunning) ?? false;
  const revisions = connections?.map(item=>item.id+':'+item.revision).join(',');
  useEffect(() => {
    if (!active) return;
    const controller = new AbortController();
    const read = async () => {
      if (gate.current) return;
      const observed = ++generation.current;
      try { const result = await agentConversationsApi.programUpdates(controller.signal); if (!controller.signal.aborted && observed === generation.current) setSnapshot(result); }
      catch (failure) { if (!controller.signal.aborted && observed === generation.current) setError(failure instanceof Error ? failure.message : '读取更新状态失败。'); }
    };
    void read(); const timer = setInterval(() => { if (document.visibilityState === 'visible') void read(); }, upgrading ? 1000 : 5000);
    return () => { controller.abort(); clearInterval(timer); };
  }, [active, upgrading, revisions]);
  useEffect(() => { if (active && checkRequest > 0) void check(); }, [active, checkRequest, check]);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const install = async (program: Program) => {
    if (gate.current || !program.latestVersion) return;
    gate.current = true; const observed = ++generation.current; setBusy(program.connectionId);setError('');
    try {
      const job = await agentConversationsApi.upgradeProgram(program.connectionId,{expectedRevision:program.revision,expectedVersion:program.latestVersion});
      if (mounted.current && observed === generation.current) setSnapshot(previous=>previous&&({...previous,programs:previous.programs.map(item=>item.connectionId===program.connectionId?{...item,upgrade:job}:item)}));
    } catch(failure) { if(mounted.current)setError(failure instanceof Error?failure.message:'更新未开始，请重新检查。'); }
    finally { gate.current=false;if(mounted.current)setBusy(null); }
  };
  const update = (program: Program) => {
    if (program.identityState==='changed') modal.confirm({title:`重新核对 ${program.label}`,content:'受管程序文件已被外部更新改变。将从官方清单重新下载并校验当前最新版本，关闭该程序的运行进程后替换；账号、配置和对话记录保留。',okText:'重新核对并安装',cancelText:'取消',onOk:()=>install(program)});
    else if (!program.managed) modal.confirm({title:`更新 ${program.label}`,content:'将安装 Buildr 独立程序，并在当前工作结束后切换和重启。原桌面应用不变，已有配置和对话记录保留。',okText:'更新并切换',cancelText:'取消',onOk:()=>install(program)});
    else void install(program);
  };
  return <section className="ac-program-updates" id={`agent-program-updates-${scope}`} aria-label="执行器管理与更新">
    <div className="ac-program-updates-heading"><div><h2>{scope==='settings'?'执行器管理':'执行器'}</h2>{scope==='settings'&&<p className="ac-program-updates-note">管理执行器安装、版本与更新；供应商接入和默认模型在“模型”总览中维护。</p>}</div><Button icon={<SyncOutlined />} loading={busy === '*'} disabled={busy !== null} onClick={() => void check(onlyConnection)}>检查更新</Button></div>
    {error && <Alert type="warning" showIcon message={error} />}
    {!snapshot && !error && <p role="status">正在读取程序信息…</p>}
    {snapshot?.programs.filter(item=>!onlyConnection||item.connectionId===onlyConnection).map(program => {
      const connection=connections?.find(item=>item.id===program.connectionId);
      const linkedAccount=scope==='settings'?accounts?.find(item=>item.connectionId===program.connectionId):undefined;
      const job=program.upgrade,{pending,completed,version,canUpdate,failure,prepared,identityChanged,repairRequired,updateLabel}=agentProgramView(program,connection);
      const programReady=prepared||Boolean(connection?.executable&&connection?.configPath);
      return <article className="ac-program-update" key={program.connectionId} data-program={program.connectionId} data-update-status={program.status} data-upgrade-state={job?.state}>
        <div className="ac-program-update-row"><div className="ac-program-update-summary"><span className="ac-program-update-icon" aria-hidden="true"><RobotOutlined/></span><div className="ac-program-update-identity"><div className="ac-program-update-title"><strong>{program.label}</strong><span className="ac-program-update-version">{version??(program.executable?'版本待检查':'')}</span><Tag color={repairRequired?'warning':prepared?'success':'default'}>{repairRequired?'待修复':prepared?'已就绪':programReady?'程序已准备':'未接入'}</Tag>{linkedAccount&&programReady&&<Tag color={linkedAccount.status==='ready'?'processing':linkedAccount.status==='expired'||linkedAccount.status==='failed'?'warning':'default'}>{linkedAccount.status==='ready'?(linkedAccount.quota?.planLabel||'账号已登录'):linkedAccount.status==='expired'?'登录已过期':linkedAccount.accountLabel==='身份不可确认'?'身份不可确认':'待登录账号'}</Tag>}</div><div className="ac-program-update-state" data-warning={repairRequired||failure||['unknown','stale'].includes(program.status)} role="status">{busy==='*'||busy===program.connectionId?'正在检查更新…':updateLabel}{program.status==='available'&&program.versionKind!=='package'&&version&&!completed&&<span> · {program.latestVersion}</span>}</div></div></div>
          <div className="ac-program-update-actions">{pending?<Button size="small" loading disabled>更新中</Button>:canUpdate?<Button size="small" type="primary" loading={busy===program.connectionId} disabled={busy!==null} aria-label={`${repairRequired?'修复':identityChanged?'重新核对并安装':'更新'} ${program.label}`} onClick={()=>update(program)}>{repairRequired?'修复':identityChanged?'重新核对并安装':failure?'重试更新':program.status==='latest'&&!program.managed?'改用独立程序':'更新'}</Button>:!programReady&&onPrepare?<Button size="small" type="primary" disabled={busy!==null} onClick={()=>onPrepare(program.connectionId)}>接入</Button>:null}{linkedAccount&&programReady&&!pending&&onManageAccount&&(linkedAccount.status==='ready'?<Button size="small" type="link" disabled={busy!==null} onClick={()=>onManageAccount(linkedAccount.id,false)}>账号与模型</Button>:<Button size="small" type={canUpdate?'default':'primary'} disabled={busy!==null} onClick={()=>onManageAccount(linkedAccount.id,linkedAccount.status!=='failed')}>{linkedAccount.status==='expired'?'重新登录':linkedAccount.status==='failed'?'核对账号':'登录账号'}</Button>)}<Button type="text" size="small" icon={<SyncOutlined/>} disabled={!program.executable||pending||busy!==null} aria-label={`检查 ${program.label} 更新`} onClick={()=>void check(program.connectionId)}/></div>
        </div>
        <details className="ac-program-update-details" open={onDetails?preparationId===program.connectionId:undefined}><summary onClick={onDetails?event=>{event.preventDefault();onDetails(program.connectionId,preparationId!==program.connectionId);}:undefined}>程序详情</summary>
          <div className="ac-program-update-detail-body">
          {job&&(pending||failure)&&<div role="status"><DownloadStatus message={job.message}/></div>}{program.diagnostic&&<Alert type="warning" showIcon message={program.diagnostic}/>}
          <dl className="ac-program-update-facts">
            {program.executable&&<><dt>程序来源</dt><dd>{program.managed?'Buildr 独立安装 · 由 Buildr 管理':'系统已有执行器 · 由用户维护'}</dd><dt>程序位置</dt><dd><code className="ac-program-update-path">{program.executable}</code></dd></>}
            {program.versionKind==='package'&&<><dt>配套包</dt><dd>{program.packageName}{program.currentReleaseVersion&&<> · {program.currentReleaseVersion}</>}{program.latestVersion&&program.latestVersion!==program.currentReleaseVersion&&<> → {program.latestVersion}</>}</dd></>}
            {program.checkedAt&&<><dt>检查时间</dt><dd>{new Date(program.checkedAt).toLocaleString()}</dd></>}
          </dl>
          {program.compatible===false&&!repairRequired&&<Alert type="warning" showIcon message="当前程序不在已声明的兼容范围内。"/>}
          {program.releaseSource&&<div className="ac-program-update-links"><a href={program.releaseSource} data-harness-web-link target="_blank" rel="noopener noreferrer">查看版本来源</a></div>}
          <details><summary>查看检查与更新日志</summary>
            {program.checkedAt&&<p>{new Date(program.checkedAt).toLocaleString()} · {updateLabel}</p>}
            {program.diagnostic&&<p>{program.diagnostic}</p>}
            {job&&<p>{job.state} · {job.message}</p>}
            {!program.checkedAt&&!program.diagnostic&&!job&&<p>暂无检查或更新记录。</p>}
          </details>
          {renderPreparation?.(program.connectionId)}
          </div>
        </details>
      </article>;
    })}
  </section>;
}

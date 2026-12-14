import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {realpathSync,existsSync} from 'node:fs';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {request} from 'node:https';
import {openState} from './state.mjs';
import {executeNextTeamRun} from '../../../src/modules/task/application/team-run-worker.ts';

const state=openState(process.argv[2]);
const {config,db,folder,scope,runs}=state;
const {root,workerId,targets,repositoryId,baseCommit}=config;
const git=async(args,signal)=>(await promisify(execFile)('git',args,{cwd:root,timeout:15000,signal,windowsHide:true,maxBuffer:256*1024,env:{...process.env,GIT_TERMINAL_PROMPT:'0'}})).stdout.trim();
async function verify(run,signal){
  if(run.repositoryId!==repositoryId||run.baseCommit!==baseCommit||!state.machine().enabled)
    return {status:'failed',summary:'项目或执行机授权发生变化'};
  const current=state.task(run.taskId);
  if(current?.status!=='active'||current.revision!==run.taskRevision||state.accounts.taskRole(run,run.requestedBy)!=='owner')
    return {status:'failed',summary:'任务或负责人已变更，请重新提交'};
  try{
    if(realpathSync(await git(['rev-parse','--show-toplevel'],signal))!==realpathSync(root))throw Error();
    const version=await git(['show',baseCommit+':projects/product/.node-version'],signal);
    if(version!==process.versions.node)return {status:'failed',summary:'运行版本与项目 Node 版本不一致'};
    await git(['show','--no-ext-diff','--no-textconv','--no-notes','--check','--format=',baseCommit],signal);
    return {status:'completed',candidateCommit:baseCommit,summary:'Git 提交格式检查通过 · Node.js '+version+' 与声明一致'};
  }catch{return {status:'failed',summary:'请核对仓库路径、提交和 git show --check 结果'}}
}

// Only the machine operator can register service URLs. No redirects, bodies or credentials.
function checkService(item){
  const url=new URL(item.url);
  if(url.protocol!=='https:'||url.username||url.password||url.search||url.hash)throw Error('仅允许已登记的 HTTPS 服务');
  return new Promise(resolve=>{
    const report={name:item.name,dns:false,connected:false,tls:false};
    const req=request(url,{method:'HEAD',agent:false,rejectUnauthorized:true,signal:AbortSignal.timeout(6000)},res=>{
      res.resume();resolve({...report,code:res.statusCode});
    });
    req.on('socket',socket=>{
      socket.on('lookup',error=>{report.dns=!error});
      socket.on('connect',()=>{report.connected=true});
      socket.on('secureConnect',()=>{report.tls=socket.authorized});
    });
    req.on('error',e=>resolve({...report,error:e.code||'连接失败'}));
    req.end();
  });
}
const beat=()=>db.prepare('UPDATE machines SET last_seen=?, version=? WHERE id=?').run(Date.now(),process.version,workerId);
beat();
const timer=setInterval(beat,3000);
try{
  while(!existsSync(join(folder,'stop-worker'))){
    runs.observeExpired();
    if(state.machine().enabled){
      if(db.prepare('UPDATE machines SET requested=0 WHERE id=? AND requested=1').run(workerId).changes){
        const result=[];
        try{
          const sha=await git(['rev-parse','--verify',baseCommit+'^{commit}']);
          result.push({name:repositoryId,commit:sha===baseCommit?'本地提交可读':'提交不符'});
        }catch{result.push({name:repositoryId,commit:'提交不可读'})}
        for(const item of targets){
          try{result.push(await checkService(item))}catch{result.push({name:item.name,error:'地址不符合要求'})}
        }
        db.prepare('UPDATE machines SET report=? WHERE id=?').run(JSON.stringify({at:Date.now(),result}),workerId);
      }
      await executeNextTeamRun(runs,scope,verify);
    }
    await delay(800);
  }
}finally{clearInterval(timer);db.prepare('UPDATE machines SET last_seen=0 WHERE id=?').run(workerId);state.close()}

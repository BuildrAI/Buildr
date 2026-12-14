import http from 'node:http';
import https from 'node:https';
import {BlockList,isIPv4} from 'node:net';
import {X509Certificate} from 'node:crypto';
import {join} from 'node:path';
import {readFileSync,existsSync} from 'node:fs';
import {openState} from './state.mjs';

const state=openState(process.argv[2]);
const {accounts,db,history,scope,folder,config}=state;
const {workspaceId,projectId,repositoryId,baseCommit,workerId,lan,admin}=config;
const stop=join(folder,'stop-web');
const allow=new BlockList();
if(!isIPv4(lan.ip)||lan.ip==='0.0.0.0'||lan.ip.startsWith('127.')||!lan.networks.length)throw Error('请配置独立的局域网地址和来源网段');
for(const entry of lan.networks){
  const [net,bits]=entry.split('/');
  if(!isIPv4(net)||!Number.isInteger(+bits)||+bits<1||+bits>32)throw Error('网段无效');
  allow.addSubnet(net,+bits);
}
const tls={key:readFileSync(join(folder,'server.key')),cert:readFileSync(join(folder,'server.crt')),minVersion:'TLSv1.2'};
const cert=new X509Certificate(tls.cert);
if(!cert.checkIP(lan.ip)||Date.parse(cert.validTo)<=Date.now()||Date.parse(cert.validFrom)>Date.now())throw Error('证书有效期或 IP 错误');
const address='https://'+lan.ip+':'+lan.port;
const files=new Map([['/','index.html'],['/app.js','app.js'],['/app.css','app.css']].map(([route,file])=>[route,readFileSync(new URL(file,import.meta.url))]));
const attempts=new Map();
let authBusy=0;
function requireThat(ok,status=403,msg='没有该操作权限'){
  if(!ok)throw Object.assign(new Error(msg),{status});
}
function snapshot(user,local){
  const manager=local && user.username===admin;
  const member=state.member(user.id);
  const machine=state.machine();
  const info={username:user.username,manager,projectId,member,workerId,online:Date.now()-machine.last_seen<15000,enabled:!!machine.enabled};
  if(!manager&&!member)return {username:user.username,member:false,manager:false};
  const tasks=state.tasks().map(t=>({...t,owner:db.prepare('SELECT username FROM pilot_accounts a JOIN pilot_task_owners o ON a.id=o.account_id WHERE workspace_id=? AND project_id=? AND task_id=? AND disabled=0').get(workspaceId,projectId,t.taskId)?.username}));
  const visible=new Set(tasks.map(t=>t.taskId));
  const runs=history.prepare('SELECT task_id AS taskId,status,attempt,run_id AS runId,base_commit AS baseCommit,summary,updated_at AS stamp FROM team_runs WHERE workspace_id=? AND project_id=? ORDER BY created_at DESC LIMIT 100').all(workspaceId,projectId).filter(r=>visible.has(r.taskId));
  const result={...info,tasks,runs,repositoryId,baseCommit};
  if(manager)Object.assign(result,{
    address,networks:lan.networks,expires:cert.validTo,fingerprint:cert.fingerprint256,
    machine,targets:config.targets,events:db.prepare('SELECT * FROM events ORDER BY rowid DESC LIMIT 15').all(),
    people:db.prepare('SELECT id,username,disabled FROM pilot_accounts WHERE username<>? ORDER BY username').all(admin).map(u=>({...u,member:state.member(u.id)}))
  });
  return result;
}
function handler(local){
  const origin=local?'http://127.0.0.1:'+config.localPort:address;
  const name=local?'buildr-local-admin':'__Host-buildr-lan';
  return async(req,res)=>{
    res.setHeader('Cache-Control','no-store');
    res.setHeader('Content-Security-Policy',"default-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'; object-src 'none'");
    res.setHeader('X-Content-Type-Options','nosniff');
    const reply=(value,status=200)=>{res.writeHead(status,{'Content-Type':'application/json;charset=utf-8'});res.end(JSON.stringify(value))};
    const cookie=token=>res.setHeader('Set-Cookie',name+'='+token+'; HttpOnly; SameSite=Strict; Path=/; Max-Age='+(token?28800:0)+(local?'':'; Secure'));
    try{
      const ip=req.socket.remoteAddress;
      requireThat(local?ip==='127.0.0.1':allow.check(ip));
      requireThat(req.headers.host===new URL(origin).host);
      requireThat(req.headers['sec-fetch-site']!=='cross-site'||(req.url==='/'&&req.method==='GET'));
      if(req.method==='GET'&&files.has(req.url)){
        res.setHeader('Content-Type',(req.url==='/'?'text/html':req.url==='/app.js'?'text/javascript':'text/css')+';charset=utf-8');
        return res.end(files.get(req.url));
      }
      requireThat(req.url==='/api'&&req.method==='POST',404,'未知入口');
      requireThat(req.headers.origin===origin&&req.headers['content-type']==='application/json');
      let body='';
      for await(const chunk of req){body+=chunk.toString('latin1');requireThat(body.length<=8192,413,'请求过大')}
      let input;
      try{input=JSON.parse(Buffer.from(body,'latin1').toString())}catch{requireThat(false,400,'无效请求')}
      requireThat(input&&typeof input.action==='string',400,'无效请求');
      const {action,username,password,id,taskId}=input;
      const token=(req.headers.cookie||'').split(/;\s*/).find(c=>c.startsWith(name+'='))?.slice(name.length+1)||'';
      if(action==='create')requireThat(local&&accounts.authenticate(token)?.username===admin);
      if(action==='login'||action==='create'){
        requireThat(typeof username==='string'&&typeof password==='string'&&password.length<=1024,400,'账号或密码格式不正确');
        requireThat(authBusy<2,429,'认证繁忙，请稍后再试');
      }
      if(action==='login'){
        const now=Date.now();
        for(const [key,value] of attempts)if(value.until<=now)attempts.delete(key);
        const window=attempts.get(ip)||{count:0,until:now+60000};
        attempts.set(ip,window);
        requireThat(++window.count<=10,429,'尝试次数过多，请一分钟后再试');
        authBusy++;
        let session;
        try{ session=await accounts.login(username,password) }finally{authBusy--}
        if(!session||(!local&&session.account.username===admin)){
          if(session)accounts.logout(session.token);
          requireThat(false,401,'登录失败，请确认账号和入口');
        }
        accounts.logout(token);cookie(session.token);
        state.log(session.account.username,'登录',local?'本机':'局域网');
        return reply(snapshot(session.account,local));
      }
      if(action==='logout'){accounts.logout(token);cookie('');return reply({})}
      const user=accounts.authenticate(token);
      requireThat(user && (local||user.username!==admin),401,'请先登录');
      if(action==='state')return reply(snapshot(user,local));
      if(action==='run'||action==='retry'){
        requireThat(typeof taskId==='string'&&state.task(taskId)?.status==='active',409,'任务不可用');
        const target={...scope,taskId};
        requireThat(accounts.taskRole(target,user.id)==='owner');
        requireThat(state.machine().enabled,409,'执行机已停用');
        if(action==='run'){
          requireThat(typeof input.requestId==='string'&&/^[a-f0-9-]{36}$/.test(input.requestId),400,'请求编号无效');
          const accepted=await state.app.start(token,target,{runId:input.requestId,repositoryId,baseCommit,expectedTaskRevision:input.revision});
          requireThat(accepted.status==='accepted',409,'任务已变化或已有执行，请刷新');
        }else{
          requireThat(typeof input.runId==='string'&&Number.isSafeInteger(input.attempt),400,'无效尝试');
          requireThat(await state.app.retry(token,target,input),409,'执行状态已变化');
        }
      }else{
        requireThat(local&&user.username===admin);
        if(action==='create'){
          requireThat(password.length>=12&&password.trim().length>=12,400,'密码请至少使用 12 个字符');
          authBusy++;
          try{requireThat(await accounts.provision(username,password),409,'用户名已存在')}finally{authBusy--}
        }else if(action==='worker'||action==='check'){
          if(action==='worker'){
            requireThat(typeof input.enabled==='boolean',400,'状态无效');
            db.prepare('UPDATE machines SET enabled=? WHERE id=?').run(Number(input.enabled),workerId);
          }else db.prepare('UPDATE machines SET requested=1 WHERE id=? AND enabled=1').run(workerId);
        }else{
          requireThat(typeof id==='string'&&db.prepare('SELECT id FROM pilot_accounts WHERE id=? AND disabled=0 AND username<>?').get(id,admin));
          if(action==='grant')accounts.grantProjectMembership(scope,id);
          else if(action==='revoke')accounts.revokeProjectMembership(scope,id);
          else if(action==='disable'){
            accounts.disable(id);accounts.revokeProjectMembership(scope,id);
            db.prepare('DELETE FROM pilot_sessions WHERE account_id=?').run(id);
          }else if(action==='assign'){
            requireThat(typeof taskId==='string'&&state.task(taskId)&&accounts.assignTaskOwner({...scope,taskId},id),409,'请选择项目成员和有效任务');
          }else requireThat(false,400,'不支持此操作');
        }
      }
      const subject=action==='create'?username:['worker','check'].includes(action)?workerId:
        [taskId,typeof id==='string'&&db.prepare('SELECT username FROM pilot_accounts WHERE id=?').get(id)?.username].filter(Boolean).join(' / ');
      state.log(user.username,action,String(subject).slice(0,350));
      return reply(snapshot(user,local));
    }catch(e){reply({error:e.status?e.message:e instanceof TypeError?'请检查用户名和密码长度':'请求未完成'},e.status||400)}
  };
}
const local=http.createServer(handler(true));
const office=https.createServer(tls,handler(false));
office.prependListener('connection',socket=>{if(!allow.check(socket.remoteAddress))socket.destroy()});
for(const server of [local,office]){server.requestTimeout=15000;server.headersTimeout=10000;server.maxConnections=128}
local.listen(config.localPort,'127.0.0.1');
office.listen(lan.port,lan.ip,()=>console.log('Ready',address));
const timer=setInterval(()=>{
  if(!existsSync(stop))return;
  clearInterval(timer);
  Promise.all([local,office].map(s=>new Promise(done=>s.close(done)))).then(()=>state.close());
},800);

const $=id=>document.getElementById(id);
const escape=value=>String(value??'').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
const when=n=>n?new Date(n).toLocaleString('zh-CN',{hour12:false}):'尚未连接';
const statuses={queued:'等待执行',running:'执行中',completed:'已完成',failed:'失败',recovery_required:'待恢复'};
const actions={grant:'加入项目',revoke:'移出项目',disable:'停用账号',run:'提交验证',retry:'重试',assign:'分配负责人',check:'检测连接',create:'创建账号',worker:'切换执行机'};
const btn=(key,id='',text=actions[key])=>'<button data-action="'+key+'" data-id="'+escape(id)+'">'+text+'</button>';
const tag=(s,ok)=>'<span class="tag '+(ok?'':'warn')+'">'+escape(s)+'</span>';
let state={},tab='项目任务',busy=false;
$('entry').textContent=location.protocol==='https:'?'公司内网 · 员工入口':'本机 · 管理入口';
async function api(action,params={}){
  if(busy)return;
  busy=true;
  $('error').textContent='';
  try{
    const res=await fetch('/api',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({action,...params})});
    const result=await res.json();
    if(res.status===401){state={};render();if(action==='state')return}
    if(!res.ok)throw Error(result.error);
    state=result;
    if(action==='logout'||action==='login')tab='项目任务';
    render();
  }catch(e){$('error').textContent=e.message}
  finally{busy=false}
}
function taskView(){
  const members=(state.people||[]).filter(p=>p.member);
  return '<h1>'+escape(state.projectId)+' · 项目任务</h1><div class="muted">项目内独立任务 · '+escape(state.repositoryId)+' · 固定提交</div><code>'+escape(state.baseCommit)+'</code>'+
    (state.tasks.map((t,i)=>{
      const run=state.runs.find(r=>r.taskId===t.taskId);
      const owned=t.owner===state.username&&t.status==='active'&&state.enabled;
      const canRun=owned&&(!run||['completed','failed'].includes(run.status));
      return '<section class="panel"><div class="row"><div class="grow"><h2>'+escape(t.title)+'</h2>'+escape(t.taskId)+' · 负责人 '+escape(t.owner||'待分配')+'</div>'+
        tag(t.status==='active'?'进行中':t.status,t.status==='active')+(canRun?btn('run',i):'')+
        (owned&&run?.status==='recovery_required'?btn('retry',i):'')+'</div>'+
        (state.manager?'<div class="row"><select aria-label="项目成员" id="owner'+i+'"><option value="">选择项目成员</option>'+members.map(p=>'<option value="'+escape(p.id)+'">'+escape(p.username)+'</option>').join('')+'</select>'+btn('assign',i)+'</div>':'')+
        (run?'<p>'+statuses[run.status]+' · 第 '+run.attempt+' 次尝试 · '+when(run.stamp)+'</p>'+escape(run.summary):'<p>尚无执行记录</p>')+'</section>';
    }).join('')||'<p>当前项目暂无独立任务。</p>')+'<p class="muted">验证范围为固定提交的 Git 格式与 Node 版本。执行机离线时任务保留在队列中。</p>';
}
function peopleView(){
  return '<h1>成员与权限</h1><section class="panel"><form id="newUser" class="row"><input name="username" required placeholder="用户名" autocomplete="off"><input name="password" type="password" autocomplete="new-password" minlength="12" required placeholder="初始密码（至少 12 位）"><button class="primary">创建账号</button></form><p>新账号需加入项目后才能查看任务。只有指定的负责人能提交验证。</p>'+
    state.people.map(p=>'<div class="row"><div class="grow">'+escape(p.username)+'</div>'+tag(p.disabled?'已停用':p.member?'项目成员':'未加入',p.member)+
    (p.disabled?'':btn(p.member?'revoke':'grant',p.id)+btn('disable',p.id))+'</div>').join('')+'</section>';
}
function networkView(){
  const m=state.machine, report=m.report?JSON.parse(m.report):null;
  return '<h1>内网接入</h1><section class="panel"><h2>'+escape(state.address)+'</h2>允许访问 '+escape(state.networks.join('、'))+'<p>证书有效期至 '+escape(state.expires)+'</p>公钥证书 SHA-256<code>'+escape(state.fingerprint)+'</code>本机账号管理仅对回环地址开放。网段、证书和检测目标由服务器配置文件管理。</section>'+
    '<section class="panel"><div class="row"><h2 class="grow">'+escape(m.id)+' · '+escape(m.version)+'</h2>'+tag(state.online?'在线':'离线',state.online)+btn('worker','',m.enabled?'停用执行机':'启用执行机')+'</div>'+
    '<p>最近心跳 '+when(m.last_seen)+' · 并发 1 · '+escape(state.projectId)+' / '+escape(state.repositoryId)+'</p>'+
    '<div class="row"><div class="grow">已登记的服务<br>'+state.targets.map(t=>escape(t.name)+' · '+escape(t.url)).join('<br>')+'</div>'+(state.enabled?btn('check','','检测连接'):'')+'</div>'+
    (m.requested?'等待执行机检测':report?'<p>上次检测 '+when(report.at)+'</p>'+report.result.map(r=>'<div class="row"><div class="grow">'+escape(r.name)+'</div>'+escape(r.commit||['DNS '+(r.dns?'成功':'未确认'),'TCP '+(r.connected?'成功':'未确认'),'TLS '+(r.tls?'有效':'未确认'),r.code?'HTTP '+r.code:r.error].join(' · '))+'</div>').join(''):'尚无检测结果')+
    '<p class="muted">检测仅验证连通性，未验证可用账号或业务权限。</p></section>';
}
function render(){
  const logged=!!state.username;
  $('identity').textContent=logged?state.username+(state.manager?' · 管理员':''):'';
  $('logout').hidden=!logged;$('login').hidden=logged;
  $('tabs').replaceChildren();$('view').replaceChildren();
  if(!logged)return;
  if(!state.member&&!state.manager){$('view').textContent='尚未加入项目，请联系管理员。';return}
  const pages={'项目任务':taskView,'执行记录':()=>'<h1>最近 100 条执行记录</h1>'+ (state.runs.map(r=>'<section class="panel"><h2>'+escape(r.taskId)+' · '+statuses[r.status]+'</h2>'+when(r.stamp)+' · 尝试 '+r.attempt+'<code>'+escape(r.baseCommit)+'</code>'+escape(r.summary)+'</section>').join('')||'暂无记录')};
  if(state.manager)Object.assign(pages,{'成员与权限':peopleView,'内网与执行机':networkView,'操作记录':()=>'<h1>最近操作</h1><section class="panel">'+state.events.map(e=>'<div class="row">'+when(e.at)+' · '+escape(e.actor)+' · '+escape(actions[e.action]||e.action)+'<div class="grow">'+escape(e.subject)+'</div></div>').join('')+'</section>'});
  $('tabs').innerHTML=Object.keys(pages).map(k=>'<button class="'+(tab===k?'active':'')+'" data-tab="'+k+'">'+k+'</button>').join('')+btn('state','','刷新');
  $('view').innerHTML='<div class="row">'+tag(state.enabled?(state.online?'执行机在线':'执行机离线'):'执行机已停用',state.enabled&&state.online)+escape(state.workerId)+'</div>'+pages[tab]();
}
document.addEventListener('submit',e=>{
  e.preventDefault();
  const fields=Object.fromEntries(new FormData(e.target));
  e.target.elements.password.value='';
  api(e.target.id==='login'?'login':'create',fields);
});
$('logout').onclick=()=>api('logout');
document.addEventListener('click',e=>{
  const {action,id,tab:next}=e.target.dataset;
  if(next){tab=next;api('state');return}
  if(!action)return;
  if(['disable','revoke','worker'].includes(action)&&!confirm('确认'+actions[action]+'？'))return;
  if(action==='worker')return api(action,{enabled:!state.enabled});
  if(['run','retry','assign'].includes(action)){
    const {taskId,revision}=state.tasks[Number(id)];
    if(action==='assign')return api(action,{taskId,id:$('owner'+id).value});
    if(action==='retry'){
      const {runId,attempt}=state.runs.find(r=>r.taskId===taskId);
      return api(action,{taskId,runId,attempt});
    }
    const requestId=Array.from(crypto.getRandomValues(new Uint8Array(18)),b=>b.toString(16).padStart(2,'0')).join('');
    return api(action,{taskId,revision,requestId});
  }
  api(action,{id});
});
setInterval(()=>{if(state.runs&&tab!=='成员与权限'&&!document.activeElement.matches('select,input')&&(tab==='内网与执行机'||state.runs.some(r=>['queued','running'].includes(r.status))))api('state')},4000);
api('state');

import { createCodexModelProvider } from "../../src/model-access/providers/codex.ts";
import { createHash } from 'node:crypto';
import { antigravityModelVariant } from '../../src/domain/antigravity-model.ts';
import { createCustomModelProvider } from '../../src/model-access/providers/custom.ts';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createModelAccess } from '../../src/model-access/application.ts';
import { readRetiredGoogleAiProxySources } from '../../src/model-access/retire-google-ai-proxy.ts';
import { translateRequest, translateResponse, type OpaqueReasoning } from '../../src/model-access/protocols.ts';
import type { ModelOffering, ModelProvider, ProviderInferenceInput, ProtocolJson } from '../../src/model-access/contracts.ts';
import { createOpenAIApiModelProvider } from '../../src/model-access/providers/openai-api.ts';

const model={id:'source-model',label:'真实来源模型',images:true,tools:true,contextWindow:32000};
const noOpaque:OpaqueReasoning={encode(value){return JSON.stringify(value);},decode(value){return JSON.parse(value);}};
function provider(infer:(input:ProviderInferenceInput)=>Promise<Response>,protocol:'responses'|'chat-completions'|'anthropic-messages'='chat-completions'):ModelProvider {
  return {id:'fixture',label:'Fixture',async open(){return {protocol,async inspect(){return {status:'ready',label:'套餐账号',models:[model],quota:{available:false,observedAt:new Date().toISOString()}};},async beginLogin(update){update({state:'waiting-browser',url:'https://auth.example.com/?state=secret-login-state'});},async cancelLogin(){},infer,async close(){}};}};
}
const chat=(message:ProtocolJson)=>Response.json({choices:[{message,finish_reason:message.tool_calls?'tool_calls':'stop'}],usage:{prompt_tokens:12,completion_tokens:4}});

test('stopping a round aborts only its model calls and rejects late calls until an explicit next round',async()=>{
 const root=await mkdtemp(join(tmpdir(),'buildr-stop-model-')),active=new Map<string,AbortSignal>();let calls=0;
 const access=createModelAccess({root,providers:[provider(async input=>{calls++;active.set(input.context.conversationId,input.signal);return new Promise<Response>((_,reject)=>input.signal.addEventListener('abort',()=>reject(Error('cancelled')),{once:true}));})]});
 try{
  const added=await access.accounts.add({provider:'fixture'}),account=await checkEnabled(access,added.id);
  const leaseInput={accountId:account.id,modelId:model.id,agentId:'dsh',conversationId:'one',runId:'r1'};
  const one=await access.leases.create(leaseInput),two=await access.leases.create({...leaseInput,conversationId:'two',runId:'r2'});
  const request=(lease:typeof one)=>fetch(lease.baseUrl+'/chat/completions',{method:'POST',headers:{Authorization:'Bearer '+lease.apiKey,'Content-Type':'application/json'},body:JSON.stringify({model:lease.model,messages:[],stream:true})});
  const first=request(one),other=request(two);
  for(let i=0;i<100&&active.size<2;i++)await new Promise(r=>setTimeout(r,5));assert.equal(active.size,2);
  access.leases.stopRun('one','r1');await first;
  assert.equal(active.get('one')?.aborted,true);assert.equal(active.get('two')?.aborted,false);
  const late=await request(one);assert.equal(late.status,409);assert.equal((await late.json()).error.code,'model_run_stopped');assert.equal(calls,2);
  const same=await access.leases.create(leaseInput);assert.equal((await request(same)).status,409,'reopening the stopped round cannot remove its stop intent');
  access.leases.stopRun('two','r2');await other;
  access.leases.updateRun(one.identity,'r3');const next=request(one);for(let i=0;i<100&&calls<3;i++)await new Promise(r=>setTimeout(r,5));assert.equal(calls,3);
  const oldSignal=active.get('one');access.leases.updateRun(one.identity,'r4');const newer=request(one);for(let i=0;i<100&&calls<4;i++)await new Promise(r=>setTimeout(r,5));assert.equal(calls,4);
  access.leases.stopRun('one','r3');await next;assert.equal(oldSignal?.aborted,true);assert.equal(active.get('one')?.aborted,false,'late stop of an old round must not cancel a newer model call');
  access.leases.stopRun('one','r4');await newer;
 }finally{await access.close();await rm(root,{recursive:true,force:true});}
});

for(const downstream of ['responses','chat/completions'])test('abnormal tool arguments abort upstream through the real gateway; downstream='+downstream,async()=>{
 const root=await mkdtemp(join(tmpdir(),'buildr-stream-flood-'));let aborted=false;
 const access=createModelAccess({root,providers:[provider(async input=>{input.signal.addEventListener('abort',()=>{aborted=true;},{once:true});let sent=0;const body=new ReadableStream<Uint8Array>({pull(c){if(sent++>500){c.close();return;}c.enqueue(new TextEncoder().encode('data: '+JSON.stringify({type:'response.function_call_arguments.delta',item_id:'call',delta:' '.repeat(128)})+'\n\n'));}},{highWaterMark:0});return new Response(body,{headers:{'content-type':'text/event-stream'}});},'responses')]});
 try{
  const added=await access.accounts.add({provider:'fixture'}),account=await checkEnabled(access,added.id),lease=await access.leases.create({accountId:account.id,modelId:model.id,agentId:'dsh',conversationId:'one',runId:'run'});
  const response=await fetch(lease.baseUrl+'/'+downstream,{method:'POST',headers:{Authorization:'Bearer '+lease.apiKey,'Content-Type':'application/json'},body:JSON.stringify({model:lease.model,stream:true,...(downstream==='responses'?{input:[]}:{messages:[]})})});const text=await response.text();
  assert.equal(aborted,true);assert.ok(text.includes('model_tool_arguments_stalled'));assert.ok(!text.includes('response.completed'));assert.match(access.leases.streamFailure('one','run')!,/异常空白/);
 }finally{await access.close();await rm(root,{recursive:true,force:true});}
});

test('fresh quota exhaustion rejects new leases and retained gateway calls, without affecting another account',async()=>{
 const root=await mkdtemp(join(tmpdir(),'buildr-model-quota-'));let exhausted:string|undefined,calls=0,stale=false;
 const source:ModelProvider={id:'fixture',label:'Fixture',async open({accountId}){return{protocol:'chat-completions',inspect:async()=>({status:'ready',models:[model],quota:{available:true,observedAt:new Date().toISOString(),remainingPercent:exhausted===accountId?0:50,stale}}),beginLogin:async()=>{},cancelLogin:async()=>{},infer:async()=>{calls++;return chat({content:'ok'});},close:async()=>{}};}};
 const access=createModelAccess({root,providers:[source]});
 try{
  const account=await access.accounts.add({provider:'fixture'});await checkEnabled(access,account.id);
  const other=await access.accounts.add({provider:'fixture'});await checkEnabled(access,other.id);
  const input={accountId:account.id,modelId:model.id,agentId:'codex',conversationId:'one',runId:'one'},lease=await access.leases.create(input);
  exhausted=account.id;await access.accounts.check(account.id);
  await assert.rejects(access.leases.create({...input,conversationId:'two'}),{code:'model_quota_exhausted'});
  const response=await fetch(lease.baseUrl+'/chat/completions',{method:'POST',headers:{Authorization:'Bearer '+lease.apiKey,'Content-Type':'application/json'},body:JSON.stringify({model:lease.model,messages:[]})});
  assert.equal(response.status,429);assert.equal((await response.json()).error.code,'model_quota_exhausted');assert.equal(calls,0);
  assert.ok(await access.leases.create({...input,accountId:other.id}));
  stale=true;await access.accounts.check(account.id);assert.ok(await access.leases.create({...input,conversationId:'stale-observation'}));
 }finally{await access.close();await rm(root,{recursive:true,force:true});}
});

test('retiring model gateway observes successor account state without writing stale metadata',async()=>{
  const root=await mkdtemp(join(tmpdir(),'buildr-model-retiring-'));
  const source=provider(async()=>chat({role:'assistant',content:'ok'}));
  const old=createModelAccess({root,providers:[source]});let current:ReturnType<typeof createModelAccess>|undefined;
  try{
    const added=await old.accounts.add({provider:'fixture'}),ready=await checkEnabled(old,added.id);
    const lease=await old.leases.create({accountId:ready.id,modelId:model.id,agentId:'codex',conversationId:'one',runId:'one'});
    old.freezeMetadata();current=createModelAccess({root,providers:[source]});
    await current.accounts.disconnect(ready.id,{expectedRevision:ready.revision});
    const metadata=await readFile(join(root,'accounts.json'),'utf8');
    assert.equal(old.accounts.read(ready.id).enabled,false);
    await assert.rejects(old.accounts.preferences(ready.id,{expectedRevision:old.accounts.read(ready.id).revision,models:[{id:model.id,enabled:true}]}),{code:'model_owner_transferred'});
    const response=await fetch(lease.baseUrl+'/chat/completions',{method:'POST',headers:{Authorization:'Bearer '+lease.apiKey,'Content-Type':'application/json'},body:JSON.stringify({model:lease.model,messages:[{role:'user',content:'test'}]})});
    assert.equal(response.status,409);await response.body?.cancel();
    assert.equal(await readFile(join(root,'accounts.json'),'utf8'),metadata);
  }finally{await old.close();await current?.close();await rm(root,{recursive:true,force:true});}
});
function frames(values:unknown[]){return new Response(values.map(value=>'data: '+JSON.stringify(value)+'\n\n').join('')+'data: [DONE]\n\n',{headers:{'Content-Type':'text/event-stream'}});}

test('gateway preserves a bounded HTTP failure before streaming without exposing credentials or HTML',async()=>{
  const root=await mkdtemp(join(tmpdir(),'buildr-model-error-'));let mode='json';
  const failures: ProtocolJson[] = [];
  const access=createModelAccess({root,diagnostics:event=>failures.push(event),providers:[provider(async()=>mode==='json'?Response.json({error:{code:'model_devin_quota_or_rate_limit',message:'Devin · 请求响应：HTTP 429 Authorization: Bearer private-token'}},{status:429}):new Response('<html>private upstream body</html>',{status:503}))]});
  try{
    const added=await access.accounts.add({provider:'fixture'}),ready=await checkEnabled(access,added.id);
    const lease=await access.leases.create({accountId:ready.id,modelId:model.id,agentId:'codex',conversationId:'one',runId:'one'});
    const request=()=>fetch(lease.baseUrl+'/responses',{method:'POST',headers:{Authorization:'Bearer '+lease.apiKey,'Content-Type':'application/json'},body:JSON.stringify({model:lease.model,input:'test',stream:true})});
    const response=await request();assert.equal(response.status,429);const result=await response.json();
    assert.equal(result.error.code,'model_devin_quota_or_rate_limit');assert.match(result.error.message,/请求响应.*429/);assert.ok(!JSON.stringify(result).includes('private-token'));
    mode='html';const other=await request();assert.equal(other.status,503);assert.ok(!(await other.text()).includes('private upstream body'));
    assert.deepEqual(failures.map(({phase,httpStatus,upstreamHttpStatus,conversationId,runId})=>({phase,httpStatus,upstreamHttpStatus,conversationId,runId})),[
      {phase:'provider-response',httpStatus:429,upstreamHttpStatus:429,conversationId:'one',runId:'one'},
      {phase:'provider-response',httpStatus:503,upstreamHttpStatus:503,conversationId:'one',runId:'one'},
    ]);
    assert.notEqual(failures[0]?.requestId,failures[1]?.requestId);
    assert.doesNotMatch(JSON.stringify(failures),/private-token|private upstream body/);
  }finally{await access.close();await rm(root,{recursive:true,force:true});}
});

test('Messages keeps parallel tool results adjacent to their call before follow-up text', () => {
  const body = translateRequest({messages:[
    {role:'user',content:'Read both files'},
    {role:'assistant',content:[
      {type:'tool_use',id:'first',name:'read',input:{}},
      {type:'tool_use',id:'second',name:'read',input:{}},
    ]},
    {role:'user',content:[
      {type:'tool_result',tool_use_id:'second',content:'second output'},
      {type:'tool_result',tool_use_id:'first',content:'first output'},
      {type:'text',text:'Follow-up context'},
    ]},
  ]},'anthropic-messages','chat-completions',noOpaque);
  const messages = body.messages as ProtocolJson[];
  assert.deepEqual(messages.map(message=>message.role),['user','assistant','tool','tool','user']);
  assert.deepEqual(messages.slice(2,4).map(message=>message.tool_call_id),['second','first']);
  assert.equal(messages[4]?.content,'Follow-up context');
});

test('account checks only rotate revisions for material changes in that account',async()=>{
  const root=await mkdtemp(join(tmpdir(),'buildr-model-revisions-')),models=new Map<string,ModelOffering[]>();let tick=0;
  const ordered:ModelOffering={id:'ordered-model',label:'Ordered',images:false,tools:true,reasoningEfforts:[{id:'high',label:'高'},{id:'low',label:'低'}],defaultServiceTier:'standard',serviceTiers:[
    {id:'standard',label:'标准',reasoningEfforts:[{id:'high',label:'高'},{id:'medium',label:'中'}],defaultReasoningEffort:'medium'},
    {id:'fast',label:'快速',reasoningEfforts:[{id:'low',label:'低'}],defaultReasoningEffort:'low'},
  ]};
  const source:ModelProvider={id:'fixture',label:'Fixture',async open({accountId}){return{protocol:'chat-completions',async inspect(){return{status:'ready',models:structuredClone(models.get(accountId)??[model]),quota:{available:true,observedAt:new Date(Date.UTC(2026,9,25,0,0,tick++)).toISOString()}};},async beginLogin(){},async cancelLogin(){},async infer(){return Response.json({});},async close(){}};}};
  const access=createModelAccess({root,providers:[source]});
  try{
    const first=await access.accounts.add({provider:'fixture'}),second=await access.accounts.add({provider:'fixture'});
    models.set(first.id,[model,ordered]);
    for(const account of [first,second]){const checked=await access.accounts.check(account.id);await access.accounts.preferences(account.id,{expectedRevision:checked.revision,models:checked.models.map(model=>({id:model.id,enabled:true}))});}
    const firstBefore=access.accounts.read(first.id),secondBefore=access.accounts.read(second.id);
    models.set(first.id,[{...ordered,reasoningEfforts:[...ordered.reasoningEfforts!].reverse(),serviceTiers:[...ordered.serviceTiers!].reverse().map(tier=>({...tier,reasoningEfforts:[...tier.reasoningEfforts!].reverse()}))},model]);
    await access.accounts.check(first.id);await access.accounts.check(second.id);
    assert.equal(access.accounts.read(first.id).revision,firstBefore.revision,'quota, time and returned ordering alone must not rotate the revision');
    assert.equal(access.accounts.read(second.id).revision,secondBefore.revision,'other accounts keep their own revision');
    models.set(first.id,[model,{id:'new-model',label:'New model',images:false,tools:true}]);
    await access.accounts.check(first.id);
    assert.notEqual(access.accounts.read(first.id).revision,firstBefore.revision,'material catalog changes rotate the account revision');
    assert.equal(access.accounts.read(second.id).revision,secondBefore.revision,'another account is unaffected');
    const lease=await access.leases.create({accountId:second.id,modelId:model.id,expectedRevision:secondBefore.revision,agentId:'qoder',conversationId:'conversation',runId:'run'});
    assert.equal(lease.accountId,second.id);
  }finally{await access.close();await rm(root,{recursive:true,force:true});}
});

test('private metadata survives restart; stale account writes and unbound models are rejected',async()=>{
  const root=await mkdtemp(join(tmpdir(),'buildr-model-access-'));let called=0;
  const source=provider(async()=>{called++;return chat({content:'ok'});});
  let access=createModelAccess({root,providers:[source]});
  try {
    const added=await access.accounts.add({provider:'fixture'});const ready=await checkEnabled(access,added.id,{expectedRevision:added.revision});
    assert.equal(ready.status,'ready');assert.equal(ready.quota?.available,false);assert.equal(access.catalog.list().models[0].accountId,added.id);
    await assert.rejects(checkEnabled(access,added.id,{expectedRevision:added.revision}),/已变化/);
    const input={accountId:ready.id,modelId:model.id,agentId:'codex',conversationId:'conversation-a',runId:'run-a'};
    const lease=await access.leases.create(input),same=await access.leases.create({...input,runId:'run-b'});assert.equal(lease.identity,same.identity);assert.equal(lease.apiKey,same.apiKey);
    const headers={'Authorization':'Bearer '+lease.apiKey,'Content-Type':'application/json'};
    assert.equal((await fetch(lease.baseUrl+'/chat/completions',{method:'POST',headers,body:JSON.stringify({model:'foreign-model',messages:[]})})).status,403);
    assert.equal(called,0);
    assert.equal((await fetch(lease.baseUrl+'/chat/completions',{method:'POST',headers:{...headers,Authorization:'Bearer invalid'},body:'{}'})).status,401);
    const response=await fetch(lease.baseUrl+'/responses',{method:'POST',headers,body:JSON.stringify({model:lease.model,input:'hello'})});assert.equal(response.status,200);assert.equal((await response.json()).output[0].content[0].text,'ok');assert.equal(called,1);
    const stored=await readFile(join(root,'accounts.json'),'utf8');assert.ok(!stored.includes(lease.apiKey));
    await access.close();access=createModelAccess({root,providers:[source]});assert.equal(access.accounts.read(ready.id).accountLabel,'套餐账号');
    const again=await access.leases.create(input);assert.equal(again.identity,lease.identity);assert.notEqual(again.apiKey,lease.apiKey);
  } finally {await access.close();await rm(root,{recursive:true,force:true});}
});

test('browser login URL is transient and cancelling invalidates its accurate attempt',async()=>{
  const root=await mkdtemp(join(tmpdir(),'buildr-model-login-')),access=createModelAccess({root,providers:[provider(async()=>chat({content:'ok'}))]});
  try {
    const row=await access.accounts.add({provider:'fixture'});const login=await access.accounts.login(row.id,{expectedRevision:row.revision});
    let attempt=access.accounts.read(row.id);for(let i=0;i<100&&!attempt.loginAttempt?.url;i++){await new Promise(resolve=>setTimeout(resolve,5));attempt=access.accounts.read(row.id);}
    assert.equal(attempt.loginAttempt?.state,'waiting-browser');assert.ok(attempt.loginAttempt?.url?.startsWith('https://auth.example.com'));
    assert.ok(!(await readFile(join(root,'accounts.json'),'utf8')).includes('secret-login-state'));
    const cancelled=await access.accounts.cancelLogin(row.id,login.loginAttempt!.id,{expectedRevision:attempt.revision});assert.equal(cancelled.loginAttempt?.state,'cancelled');assert.equal(cancelled.loginAttempt?.url,undefined);
  } finally {await access.close();await rm(root,{recursive:true,force:true});}
});

test('Responses tool output returns to the exact source call; signed reasoning is private and source bound',async()=>{
  const root=await mkdtemp(join(tmpdir(),'buildr-model-tool-'));const inputs:ProviderInferenceInput[]=[];
  const source=provider(async input=>{inputs.push(input);return chat({content:'before',reasoning_content:'private reasoning',reasoning_signature:'signed-by-source',tool_calls:[{id:'call-source',type:'function',function:{name:'read_file',arguments:'{"path":"a.txt"}'}}]});});
  const access=createModelAccess({root,providers:[source]});
  try {
    const added=await access.accounts.add({provider:'fixture'}),ready=await checkEnabled(access,added.id);const lease=await access.leases.create({accountId:ready.id,modelId:model.id,agentId:'codex',conversationId:'a',runId:'1'});
    const request=async(body:ProtocolJson,key=lease.apiKey)=>await fetch(lease.baseUrl+'/responses',{method:'POST',headers:{Authorization:'Bearer '+key,'Content-Type':'application/json'},body:JSON.stringify({model:lease.model,...body})});
    const response=await (await request({input:'read'})).json();const reasoning=response.output.find((item:ProtocolJson)=>item.type==='reasoning');assert.ok(reasoning.encrypted_content.startsWith('buildr-v1.'));assert.ok(!reasoning.encrypted_content.includes('private reasoning'));assert.deepEqual(reasoning.summary,[{type:'summary_text',text:'private reasoning'}]);
    const tool=response.output.find((item:ProtocolJson)=>item.type==='function_call');assert.equal(tool.call_id,'call-source');
    await request({input:[...response.output,{type:'function_call_output',call_id:'call-source',output:'file result'}]});
    const messages=inputs[1].body.messages as ProtocolJson[];assert.ok(messages.some(item=>item.tool_call_id==='call-source'&&item.content==='file result'));assert.ok(messages.some(item=>item.reasoning_signature==='signed-by-source'));
    const other=await access.leases.create({accountId:ready.id,modelId:model.id,agentId:'codex',conversationId:'b',runId:'2'});
    const foreign=await fetch(other.baseUrl+'/responses',{method:'POST',headers:{Authorization:'Bearer '+other.apiKey,'Content-Type':'application/json'},body:JSON.stringify({model:other.model,input:[reasoning]})});assert.equal(foreign.status,400);assert.equal(inputs.length,2);
  } finally {await access.close();await rm(root,{recursive:true,force:true});}
});

test('Responses clients receive readable reasoning summaries while opaque replay stays source bound',async()=>{
  const root=await mkdtemp(join(tmpdir(),'buildr-model-reasoning-summary-'));
  const inputs:ProtocolJson[]=[];
  const source=provider(async input=>{inputs.push(input.body);return chat({content:'done',reasoning_content:'先确认目录，再回答。',reasoning_signature:'signed'});});
  const access=createModelAccess({root,providers:[source]});
  try {
    const added=await access.accounts.add({provider:'fixture'}),ready=await checkEnabled(access,added.id);
    const lease=await access.leases.create({accountId:ready.id,modelId:model.id,agentId:'dsh',conversationId:'summary',runId:'1'});
    const response=await (await fetch(lease.baseUrl+'/responses',{method:'POST',headers:{Authorization:'Bearer '+lease.apiKey,'Content-Type':'application/json'},body:JSON.stringify({model:lease.model,input:'check'})})).json();
    const reasoning=response.output.find((item:ProtocolJson)=>item.type==='reasoning');
    assert.deepEqual(reasoning.summary,[{type:'summary_text',text:'先确认目录，再回答。'}]);
    assert.ok(reasoning.encrypted_content.startsWith('buildr-v1.')&&!reasoning.encrypted_content.includes('先确认目录'));
    const replay=await fetch(lease.baseUrl+'/responses',{method:'POST',headers:{Authorization:'Bearer '+lease.apiKey,'Content-Type':'application/json'},body:JSON.stringify({model:lease.model,input:[reasoning]})});
    assert.equal(replay.status,200);await replay.arrayBuffer();
    const messages=inputs.at(-1)!.messages as ProtocolJson[];
    assert.ok(messages.some(message=>message.reasoning_content==='先确认目录，再回答。'&&message.reasoning_signature==='signed'));
    const streamed=await translateResponse(frames([{choices:[{delta:{reasoning_content:'先确认'}}]},{choices:[{delta:{content:'ok'},finish_reason:'stop'}]}]),'chat-completions','responses',{model:'route',stream:true,request:{},opaque:noOpaque,signal:new AbortController().signal});
    const events=(await streamed.text()).split('\n').filter(line=>line.startsWith('data: ')).map(line=>JSON.parse(line.slice(6)));
    const done=events.find(item=>item.type==='response.output_item.done'&&item.item.type==='reasoning');
    assert.deepEqual(done.item.summary,[{type:'summary_text',text:'先确认'}]);
  } finally {await access.close();await rm(root,{recursive:true,force:true});}
});

test('cross-protocol streams preserve content order and never complete a truncated upstream',async()=>{
  const upstream=frames([
    {choices:[{delta:{content:'first'}}]},
    {choices:[{delta:{tool_calls:[{index:0,id:'call-1',function:{name:'shell',arguments:'{"command":'}}]}}]},
    {choices:[{delta:{tool_calls:[{index:0,function:{arguments:'"pwd"}'}}]}}]},
    {choices:[{delta:{content:'last'},finish_reason:'tool_calls'}]},
  ]);
  const response=await translateResponse(upstream,'chat-completions','responses',{model:'route',stream:true,request:{},opaque:noOpaque,signal:new AbortController().signal});
  const output=await response.text();const final=output.split('\n').filter(line=>line.startsWith('data: ')).map(line=>JSON.parse(line.slice(6))).find(item=>item.type==='response.completed');
  assert.deepEqual(final.response.output.map((item:ProtocolJson)=>item.type),['message','function_call','message']);assert.equal(final.response.output[1].arguments,'{"command":"pwd"}');
  const truncated=await translateResponse(frames([{choices:[{delta:{content:'partial'}}]}]),'chat-completions','responses',{model:'route',stream:true,request:{},opaque:noOpaque,signal:new AbortController().signal});const text=await truncated.text();assert.ok(text.includes('response.failed'));assert.ok(!text.includes('response.completed'));
});

test('streamed parallel tools and a delayed reasoning signature replay as the same signed assistant turn',async()=>{
  const root=await mkdtemp(join(tmpdir(),'buildr-model-signed-turn-'));const inputs:ProviderInferenceInput[]=[];
  const source=provider(async input=>{
    inputs.push(input);
    if(inputs.length>1)return chat({content:'checked'});
    return frames([
      {choices:[{delta:{reasoning_content:'private thought'}}]},
      {choices:[{delta:{content:'reading files'}}]},
      {choices:[{delta:{tool_calls:[{index:0,id:'read-a',function:{name:'read',arguments:'{"path":"a"}'}},{index:1,id:'read-b',function:{name:'read',arguments:'{"path":"b"}'}}]}}]},
      {choices:[{delta:{reasoning_signature:'signed-turn'},finish_reason:'tool_calls'}]},
    ]);
  });
  const access=createModelAccess({root,providers:[source]});
  try{
    const added=await access.accounts.add({provider:'fixture'}),ready=await checkEnabled(access,added.id),lease=await access.leases.create({accountId:ready.id,modelId:model.id,agentId:'dsh',conversationId:'signed',runId:'1'});
    const request=async(body:ProtocolJson)=>fetch(lease.baseUrl+'/responses',{method:'POST',headers:{Authorization:'Bearer '+lease.apiKey,'Content-Type':'application/json'},body:JSON.stringify({model:lease.model,...body})});
    const response=await request({input:'inspect',stream:true});const events=(await response.text()).split('\n').filter(line=>line.startsWith('data: ')).map(line=>JSON.parse(line.slice(6)));
    const output=events.find(event=>event.type==='response.completed').response.output as ProtocolJson[];
    const replay=await request({input:[{role:'user',content:'inspect'},...output,...['read-a','read-b'].map(call_id=>({type:'function_call_output',call_id,output:'value '+call_id}))]});
    assert.equal(replay.status,200);await replay.arrayBuffer();
    const messages=inputs[1].body.messages as ProtocolJson[];
    assert.deepEqual(messages.map(message=>message.role),['user','assistant','tool','tool']);
    assert.deepEqual(messages[1],{role:'assistant',content:'reading files',tool_calls:['a','b'].map(path=>({id:'read-'+path,type:'function',function:{name:'read',arguments:JSON.stringify({path})}})),reasoning_content:'private thought',reasoning_signature:'signed-turn'});
    assert.deepEqual(messages.slice(2).map(message=>[message.tool_call_id,message.content]),[['read-a','value read-a'],['read-b','value read-b']]);
  }finally{await access.close();await rm(root,{recursive:true,force:true});}
});

test('corrupt model metadata does not prevent construction or overwrite retained facts',async()=>{
  const root=await mkdtemp(join(tmpdir(),'buildr-model-corrupt-'));await writeFile(join(root,'accounts.json'),'not json');const access=createModelAccess({root,providers:[]});
  try {assert.throws(()=>access.accounts.list(),/不可读取/);assert.equal(await readFile(join(root,'accounts.json'),'utf8'),'not json');} finally {await access.close();await rm(root,{recursive:true,force:true});}
});

test('disconnect aborts only its owned inference and revokes its local credentials',async()=>{
  const root=await mkdtemp(join(tmpdir(),'buildr-model-cancel-'));let aborted=false;
  const source=provider(async input=>new Response(new ReadableStream({start(controller){controller.enqueue(new TextEncoder().encode('data: {"choices":[{"delta":{"content":"started"}}]}\n\n'));input.signal.addEventListener('abort',()=>{aborted=true;controller.close();},{once:true});}}),{headers:{'Content-Type':'text/event-stream'}}));
  const access=createModelAccess({root,providers:[source]});
  try {const added=await access.accounts.add({provider:'fixture'}),ready=await checkEnabled(access,added.id),lease=await access.leases.create({accountId:ready.id,modelId:model.id,agentId:'qoder',conversationId:'a',runId:'1'});const response=await fetch(lease.baseUrl+'/chat/completions',{method:'POST',headers:{Authorization:'Bearer '+lease.apiKey,'Content-Type':'application/json'},body:JSON.stringify({model:lease.model,messages:[],stream:true})});const reader=response.body!.getReader();await reader.read();await access.accounts.disconnect(ready.id,{expectedRevision:ready.revision});assert.equal(aborted,true);await reader.cancel().catch(()=>{});assert.equal((await fetch(lease.baseUrl+'/models',{headers:{Authorization:'Bearer '+lease.apiKey}})).status,401);} finally {await access.close();await rm(root,{recursive:true,force:true});}
});

test('new login rotates credential generation and rejects the previous source binding',async()=>{
  const root=await mkdtemp(join(tmpdir(),'buildr-model-generation-'));const access=createModelAccess({root,providers:[provider(async()=>chat({content:'ok'}))]});
  try {const row=await access.accounts.add({provider:'fixture'}),ready=await checkEnabled(access,row.id);const input={accountId:row.id,modelId:model.id,agentId:'codex',conversationId:'a',runId:'1',expectedIdentity:ready.identity};const lease=await access.leases.create(input);
    const login=await access.accounts.login(row.id,{expectedRevision:ready.revision});assert.notEqual(login.identity,ready.identity);
    await checkEnabled(access,row.id);
    await assert.rejects(access.leases.create(input),/来源已变化/);
    assert.equal((await fetch(lease.baseUrl+'/models',{headers:{Authorization:'Bearer '+lease.apiKey}})).status,401);
    const fresh=await access.leases.create({...input,expectedIdentity:login.identity});assert.notEqual(fresh.identity,lease.identity);
  }finally{await access.close();await rm(root,{recursive:true,force:true});}
});

test('disconnect and reconnect create a new access generation without accepting cached credentials',async()=>{
  const root=await mkdtemp(join(tmpdir(),'buildr-model-reconnect-'));const access=createModelAccess({root,providers:[provider(async()=>chat({content:'ok'}))]});
  try{const added=await access.accounts.add({provider:'fixture'}),ready=await checkEnabled(access,added.id);const input={accountId:added.id,modelId:model.id,agentId:'dsh',conversationId:'a',runId:'1'};const old=await access.leases.create({...input,expectedIdentity:ready.identity});const disconnected=await access.accounts.disconnect(added.id,{expectedRevision:ready.revision});assert.notEqual(disconnected.identity,ready.identity);const restored=await checkEnabled(access,added.id,{expectedRevision:disconnected.revision});assert.equal(restored.status,'ready');const fresh=await access.leases.create({...input,expectedIdentity:restored.identity});assert.notEqual(fresh.identity,old.identity);assert.notEqual(fresh.apiKey,old.apiKey);await assert.rejects(access.leases.create({...input,expectedIdentity:ready.identity}),/来源已变化/);assert.equal((await fetch(old.baseUrl+'/models',{headers:{Authorization:'Bearer '+old.apiKey}})).status,401);}finally{await access.close();await rm(root,{recursive:true,force:true});}
});

test('Messages cross-protocol stream closes each content block before opening the next',async()=>{
  const source=frames([{choices:[{delta:{reasoning_content:'think'}}]},{choices:[{delta:{reasoning_signature:'signature'}}]},{choices:[{delta:{tool_calls:[{index:0,id:'call-a',function:{name:'one',arguments:'{"a":'}}]}}]},{choices:[{delta:{tool_calls:[{index:1,id:'call-b',function:{name:'two',arguments:'{}'}}]}}]},{choices:[{delta:{tool_calls:[{index:0,function:{arguments:'1}'}}]}}]},{choices:[{delta:{content:'after tools'},finish_reason:'tool_calls'}]}]);
  const response=await translateResponse(source,'chat-completions','anthropic-messages',{model:'m',stream:true,request:{},opaque:noOpaque,signal:new AbortController().signal});
  const events=(await response.text()).split('\n').filter(line=>line.startsWith('data: ')).map(line=>JSON.parse(line.slice(6)));let open:number|undefined;
  for(const event of events){if(event.type==='content_block_start'){assert.equal(open,undefined);open=event.index;}if(event.type==='content_block_delta')assert.equal(event.index,open);if(event.type==='content_block_stop'){assert.equal(event.index,open);open=undefined;}}
  assert.equal(open,undefined);assert.ok(events.some(event=>event.type==='message_stop'));assert.deepEqual(events.filter(event=>event.type==='content_block_start').map(event=>event.content_block.type),['thinking','tool_use','tool_use','text']);
});

test('Messages effort and tool selection survive translation including signature-only replies',async()=>{
  for(const [type,expected]of [['auto','auto'],['none','none'],['any','required']]) {const body=translateRequest({messages:[],tool_choice:{type,disable_parallel_tool_use:true},output_config:{effort:'high'}},'anthropic-messages','chat-completions',noOpaque);assert.equal(body.tool_choice,expected);assert.equal(body.reasoning_effort,'high');assert.equal(body.parallel_tool_calls,false);}
  const result=await translateResponse(chat({content:'ok',reasoning_signature:'only-signature'}),'chat-completions','responses',{model:'m',stream:false,request:{},opaque:noOpaque,signal:new AbortController().signal});const data=await result.json();const reasoning=data.output.find((item:ProtocolJson)=>item.type==='reasoning');assert.equal(JSON.parse(reasoning.encrypted_content).signature,'only-signature');assert.deepEqual(reasoning.summary,[],'签名型推理没有可读文本，摘要必须为空');
});

test('Codex namespace tools flatten reversibly through Chat requests, streamed calls and history',async()=>{
  const request:ProtocolJson={model:'m',stream:true,tools:[{type:'namespace',name:'multi_agent_v1',description:'Agent tools',tools:[{type:'function',name:'wait_agent',description:'Wait for exact targets',parameters:{type:'object',properties:{targets:{type:'array',items:{type:'string'}}},required:['targets']}}]}],tool_choice:{type:'function',namespace:'multi_agent_v1',name:'wait_agent'},input:'inspect agent'};
  const translated=translateRequest(request,'responses','chat-completions',noOpaque);const tools=translated.tools as ProtocolJson[];
  assert.equal((tools[0].function as ProtocolJson).name,'multi_agent_v1__wait_agent');assert.equal(((translated.tool_choice as ProtocolJson).function as ProtocolJson).name,'multi_agent_v1__wait_agent');
  const upstream=frames([{choices:[{delta:{tool_calls:[{index:0,id:'call-namespace',function:{name:'multi_agent_v1__wait_agent',arguments:'{"targets":'}}]}}]},{choices:[{delta:{tool_calls:[{index:0,function:{arguments:'["missing"]}'}}]},finish_reason:'tool_calls'}]}]);
  const response=await translateResponse(upstream,'chat-completions','responses',{model:'m',stream:true,request,opaque:noOpaque,signal:new AbortController().signal});
  const events=(await response.text()).split('\n').filter(line=>line.startsWith('data: ')).map(line=>JSON.parse(line.slice(6)));const call=events.find(item=>item.type==='response.completed').response.output[0];
  assert.equal(call.name,'wait_agent');assert.equal(call.namespace,'multi_agent_v1');assert.equal(call.call_id,'call-namespace');
  assert.equal(events.find(item=>item.type==='response.output_item.added').item.namespace,'multi_agent_v1');
  const replay=translateRequest({...request,input:[call,{type:'function_call_output',call_id:'call-namespace',output:'agent not found'}]},'responses','chat-completions',noOpaque);const messages=replay.messages as ProtocolJson[];
  assert.equal((((messages[0].tool_calls as ProtocolJson[])[0]).function as ProtocolJson).name,'multi_agent_v1__wait_agent');assert.equal(messages[1].tool_call_id,'call-namespace');
});

test('long namespace names and custom tool formats keep deterministic names and restored identities',async()=>{
  const namespace='namespace_'.repeat(8),name='apply_patch';const request:ProtocolJson={input:'patch',tools:[{type:'namespace',name:namespace,tools:[{type:'custom',name,description:'Apply patch',format:{type:'grammar',syntax:'lark',definition:'start: "patch"'}}]}]};
  const converted=translateRequest(request,'responses','chat-completions',noOpaque),fn=(converted.tools as ProtocolJson[])[0].function as ProtocolJson;
  assert.ok(String(fn.name).length<=64);assert.ok(String(fn.description).includes('grammar'));assert.equal(((translateRequest(request,'responses','chat-completions',noOpaque).tools as ProtocolJson[])[0].function as ProtocolJson).name,fn.name);
  const response=await translateResponse(chat({tool_calls:[{id:'patch-call',type:'function',function:{name:fn.name,arguments:JSON.stringify({input:'*** Begin Patch\n*** End Patch'})}}]}),'chat-completions','responses',{model:'m',stream:false,request,opaque:noOpaque,signal:new AbortController().signal});const call=(await response.json()).output[0];assert.equal(call.type,'custom_tool_call');assert.equal(call.name,name);assert.equal(call.namespace,namespace);assert.equal(call.input,'*** Begin Patch\n*** End Patch');
});

test('login remains checking until model discovery completes and cancelled discovery cannot revive it',async()=>{
  for(const cancelled of [false,true]) {
    const root=await mkdtemp(join(tmpdir(),'buildr-login-discovery-'));let release!:()=>void,started=false;const gate=new Promise<void>(resolve=>{release=resolve;});const updates:string[]=[];
    const source:ModelProvider={id:'delayed',label:'Delayed',async open(){return {protocol:'chat-completions',async beginLogin(update){update({state:'completed'});},async cancelLogin(){},async inspect(){started=true;await gate;return {status:'ready',models:[model]};},async infer(){return chat({content:'ok'});},async close(){}};}};
    const access=createModelAccess({root,providers:[source],changed(row){updates.push(row.loginAttempt?.state??'');if(row.loginAttempt?.state==='completed'){assert.equal(row.status,'ready');assert.equal(row.models.length,1);}}});
    try {const row=await access.accounts.add({provider:'delayed'}),login=await access.accounts.login(row.id,{expectedRevision:row.revision});for(let i=0;i<100&&!started;i++)await new Promise(resolve=>setTimeout(resolve,5));assert.equal(started,true);assert.equal(access.accounts.read(row.id).loginAttempt?.state,'checking');assert.ok(!updates.includes('completed'));
      if(cancelled){const current=access.accounts.read(row.id);await access.accounts.cancelLogin(row.id,login.loginAttempt!.id,{expectedRevision:current.revision});}
      release();for(let i=0;i<100&&access.accounts.read(row.id).loginAttempt?.state==='checking';i++)await new Promise(resolve=>setTimeout(resolve,5));await new Promise(resolve=>setTimeout(resolve,10));const final=access.accounts.read(row.id);assert.equal(final.loginAttempt?.state,cancelled?'cancelled':'completed');assert.equal(final.models.length,cancelled?0:1);
    } finally {release();await access.close();await rm(root,{recursive:true,force:true});}
  }
});

async function checkEnabled(application:any,id:string,input:any={}){const row=await application.accounts.check(id,input);const disabled=row.models.filter((model:any)=>model.enabled===false);return disabled.length?await application.accounts.preferences(id,{expectedRevision:row.revision,models:disabled.map((model:any)=>({id:model.id,enabled:true}))}):row;}

test('ChatGPT API account uses a private key, fixed upstream and revokes old leases on key replacement', {timeout:10000}, async()=>{
  const root = await mkdtemp(join(tmpdir(), 'buildr-openai-api-account-'));
  const valid = new Set(['sk-old']);
  const upstream: Array<{url:string;authorization:string|null;body?:ProtocolJson}> = [];
  const mock: typeof fetch = async (url, init = {}) => {
    const target = String(url), authorization = new Headers(init.headers).get('authorization');
    if (target === 'https://api.openai.com/v1/models') {
      upstream.push({url:target,authorization});
      if (!authorization || !valid.has(authorization.replace(/^Bearer /,''))) return new Response('private', {status:401});
      return Response.json({data:[{id:'gpt-5'},{id:'text-embedding-3-small'}]});
    }
    if (target === 'https://api.openai.com/v1/responses') {
      const body = JSON.parse(String(init.body)) as ProtocolJson;
      upstream.push({url:target,authorization,body});
      return Response.json({id:'resp_fixture',object:'response',status:'completed',model:'gpt-5',output:[{type:'message',role:'assistant',content:[{type:'output_text',text:'api answer'}]}],usage:{input_tokens:2,output_tokens:2,total_tokens:4}});
    }
    throw new Error('unexpected_test_network');
  };
  const access = createModelAccess({root,providers:[createOpenAIApiModelProvider({fetch:mock})]});
  try {
    const added = await access.accounts.add({provider:'openai'});
    assert.equal(added.authType,'api-key'); assert.equal(added.modeLabel,'API Key'); assert.equal(added.group?.label,'ChatGPT'); assert.equal(added.credentialConfigured,false);
    const configured = await access.accounts.configure(added.id,{expectedRevision:added.revision,apiKey:'sk-old'});
    assert.equal(configured.status,'ready'); assert.equal(configured.credentialConfigured,true); assert.deepEqual(configured.models.map(model=>model.id),['gpt-5']);
    assert.equal(JSON.stringify(access.accounts.list()).includes('sk-old'),false);
    assert.equal((await readFile(join(root,'accounts.json'),'utf8')).includes('sk-old'),false);
    if (process.platform !== 'win32') assert.equal((await stat(join(root,'accounts',added.id,'model-api-key.json'))).mode & 0o777,0o600);
    const enabled = await access.accounts.preferences(added.id,{expectedRevision:configured.revision,models:[{id:'gpt-5',enabled:true}]});
    const input={accountId:added.id,modelId:'gpt-5',agentId:'codex',conversationId:'api-chat',runId:'run-one'};
    const lease = await access.leases.create(input);
    const response = await fetch(lease.baseUrl+'/responses',{method:'POST',headers:{authorization:'Bearer '+lease.apiKey,'content-type':'application/json'},body:JSON.stringify({model:lease.model,input:'hello'})});
    assert.equal(response.status,200); assert.equal((await response.json()).output[0].content[0].text,'api answer');
    assert.equal(upstream.at(-1)?.url,'https://api.openai.com/v1/responses'); assert.equal(upstream.at(-1)?.authorization,'Bearer sk-old'); assert.equal(upstream.at(-1)?.body?.store,false);
    await assert.rejects(access.accounts.configure(added.id,{expectedRevision:enabled.revision,apiKey:'sk-invalid'}),{code:'model_openai_api_key_invalid'});
    assert.equal(access.accounts.read(added.id).identity,enabled.identity);
    access.freezeMetadata();
    await assert.rejects(access.accounts.configure(added.id,{expectedRevision:enabled.revision,apiKey:'sk-after-freeze'}),{code:'model_access_closed'});
    access.freezeMetadata(false);
    valid.add('sk-new');
    const replaced = await access.accounts.configure(added.id,{expectedRevision:enabled.revision,apiKey:'sk-new'});
    assert.notEqual(replaced.identity,enabled.identity);
    const stale = await fetch(lease.baseUrl+'/responses',{method:'POST',headers:{authorization:'Bearer '+lease.apiKey,'content-type':'application/json'},body:JSON.stringify({model:lease.model,input:'late'})});
    assert.equal(stale.status,401);
  } finally { await access.close(); await rm(root,{recursive:true,force:true}); }
});

test('ChatGPT API streams tools and cancellation through the gateway for multiple executors', {timeout:10000}, async()=>{
  const root = await mkdtemp(join(tmpdir(), 'buildr-openai-api-gateway-'));
  const upstream: Array<{url:string;body:ProtocolJson}> = [];
  let cancelStarted!:()=>void;
  const cancelReady = new Promise<void>(resolve=>{cancelStarted=resolve;});
  let cancelled = false;
  const sse = (events:unknown[])=>new Response(events.map(event=>'data: '+JSON.stringify(event)+'\n\n').join(''),{headers:{'content-type':'text/event-stream'}});
  const mock: typeof fetch = async (url, init = {}) => {
    const target=String(url);
    if(target==='https://api.openai.com/v1/models')return Response.json({data:[{id:'gpt-5'}]});
    if(target!=='https://api.openai.com/v1/responses')throw new Error('unexpected_test_network');
    const body=JSON.parse(String(init.body)) as ProtocolJson;
    upstream.push({url:target,body});
    if(JSON.stringify(body).includes('cancel-request')){
      return new Response(new ReadableStream<Uint8Array>({
        start(controller){
          cancelStarted();
          init.signal?.addEventListener('abort',()=>{cancelled=true;controller.close();},{once:true});
        },
      }),{headers:{'content-type':'text/event-stream'}});
    }
    return sse([
      {type:'response.output_text.delta',delta:'checking'},
      {type:'response.output_item.added',output_index:1,item:{id:'call_1',type:'function_call',call_id:'call_1',name:'read_file',arguments:''}},
      {type:'response.function_call_arguments.delta',item_id:'call_1',output_index:1,delta:'{"path":"README.md"}'},
      {type:'response.function_call_arguments.done',item_id:'call_1',arguments:'{"path":"README.md"}'},
      {type:'response.completed',response:{status:'completed',output:[],usage:{input_tokens:3,output_tokens:2}}},
    ]);
  };
  const access=createModelAccess({root,providers:[createOpenAIApiModelProvider({fetch:mock})]});
  try{
    const added=await access.accounts.add({provider:'openai'});
    const configured=await access.accounts.configure(added.id,{expectedRevision:added.revision,apiKey:'sk-gateway'});
    const enabled=await access.accounts.preferences(added.id,{expectedRevision:configured.revision,models:[{id:'gpt-5',enabled:true}]});
    const leaseInput={accountId:enabled.id,modelId:'gpt-5'};
    const codex=await access.leases.create({...leaseInput,agentId:'codex',conversationId:'tool-chat',runId:'tool-run'});
    const qoder=await access.leases.create({...leaseInput,agentId:'qoder',conversationId:'qoder-chat',runId:'qoder-run'});
    const tool={type:'function',name:'read_file',description:'Read a file',parameters:{type:'object',properties:{path:{type:'string'}},required:['path']}};
    const responses=await fetch(codex.baseUrl+'/responses',{method:'POST',headers:{authorization:'Bearer '+codex.apiKey,'content-type':'application/json'},body:JSON.stringify({model:codex.model,stream:true,input:'inspect',tools:[tool]})});
    const responsesText=await responses.text();
    assert.equal(responses.status,200);assert.match(responsesText,/read_file/);assert.match(responsesText,/README\.md/);assert.match(responsesText,/response\.completed/);
    const chat=await fetch(qoder.baseUrl+'/chat/completions',{method:'POST',headers:{authorization:'Bearer '+qoder.apiKey,'content-type':'application/json'},body:JSON.stringify({model:qoder.model,stream:true,messages:[{role:'user',content:'inspect'}],tools:[{type:'function',function:{name:'read_file',description:'Read a file',parameters:tool.parameters}}]})});
    const chatText=await chat.text();
    assert.equal(chat.status,200);assert.match(chatText,/read_file/);assert.match(chatText,/README\.md/);assert.match(chatText,/\[DONE\]/);
    assert.ok(upstream.length>=2);assert.ok(upstream.every(row=>row.url==='https://api.openai.com/v1/responses'));assert.ok(upstream.every(row=>String(row.body.model)==='gpt-5'));assert.ok(upstream.some(row=>JSON.stringify(row.body).includes('read_file')));
    const cancelLease=await access.leases.create({...leaseInput,agentId:'codex',conversationId:'cancel-chat',runId:'cancel-run'});
    const pending=fetch(cancelLease.baseUrl+'/responses',{method:'POST',headers:{authorization:'Bearer '+cancelLease.apiKey,'content-type':'application/json'},body:JSON.stringify({model:cancelLease.model,stream:true,input:'cancel-request'})});
    await cancelReady;access.leases.stopRun('cancel-chat','cancel-run');
    await pending.catch(()=>undefined);
    for(let i=0;i<100&&!cancelled;i++)await new Promise(resolve=>setTimeout(resolve,5));
    assert.equal(cancelled,true);
    const late=await fetch(cancelLease.baseUrl+'/responses',{method:'POST',headers:{authorization:'Bearer '+cancelLease.apiKey,'content-type':'application/json'},body:JSON.stringify({model:cancelLease.model,stream:true,input:'cancel-request'})});
    assert.equal(late.status,409);
  }finally{await access.close();await rm(root,{recursive:true,force:true});}
});

test('ChatGPT subscription and API-key sources remain usable at the same time', {timeout:10000}, async()=>{
  const root=await mkdtemp(join(tmpdir(),'buildr-chatgpt-parallel-sources-'));
  const group={id:'chatgpt',label:'ChatGPT'};
  const subscription:ModelProvider={...provider(async()=>chat({content:'subscription answer'})),id:'subscription',label:'ChatGPT',authentication:{type:'oauth',label:'订阅'},group,modeLabel:'订阅'};
  const mock:typeof fetch=async(url,init={})=>{
    const target=String(url);
    if(target==='https://api.openai.com/v1/models')return Response.json({data:[{id:'gpt-5'}]});
    if(target==='https://api.openai.com/v1/responses')return Response.json({id:'resp_parallel',status:'completed',output:[{type:'message',role:'assistant',content:[{type:'output_text',text:'api answer'}]}]});
    throw new Error('unexpected_test_network');
  };
  const access=createModelAccess({root,providers:[subscription,createOpenAIApiModelProvider({fetch:mock})]});
  try{
    const subscriptionAdded=await access.accounts.add({provider:'subscription'});
    const subscriptionReady=await checkEnabled(access,subscriptionAdded.id);
    await access.accounts.preferences(subscriptionAdded.id,{expectedRevision:subscriptionReady.revision,models:[{id:model.id,enabled:true}]});
    const apiAdded=await access.accounts.add({provider:'openai'});
    const apiConfigured=await access.accounts.configure(apiAdded.id,{expectedRevision:apiAdded.revision,apiKey:'sk-parallel'});
    await access.accounts.preferences(apiAdded.id,{expectedRevision:apiConfigured.revision,models:[{id:'gpt-5',enabled:true}]});
    const available=access.catalog.list().models.filter(item=>item.available);
    assert.deepEqual(new Set(available.map(item=>item.accountId)),new Set([subscriptionAdded.id,apiAdded.id]));
    assert.equal(access.accounts.read(subscriptionAdded.id).status,'ready');
    assert.equal(access.accounts.read(apiAdded.id).status,'ready');
    const subscriptionLease=await access.leases.create({accountId:subscriptionAdded.id,modelId:model.id,agentId:'codex',conversationId:'subscription-chat',runId:'subscription-run'});
    const apiLease=await access.leases.create({accountId:apiAdded.id,modelId:'gpt-5',agentId:'qoder',conversationId:'api-chat',runId:'api-run'});
    const [subscriptionResponse,apiResponse]=await Promise.all([
      fetch(subscriptionLease.baseUrl+'/responses',{method:'POST',headers:{authorization:'Bearer '+subscriptionLease.apiKey,'content-type':'application/json'},body:JSON.stringify({model:subscriptionLease.model,input:'hello'})}),
      fetch(apiLease.baseUrl+'/responses',{method:'POST',headers:{authorization:'Bearer '+apiLease.apiKey,'content-type':'application/json'},body:JSON.stringify({model:apiLease.model,input:'hello'})}),
    ]);
    assert.equal(subscriptionResponse.status,200);assert.equal(apiResponse.status,200);
    assert.equal((await subscriptionResponse.text()).includes('subscription answer'),true);
    assert.equal((await apiResponse.text()).includes('api answer'),true);
  }finally{await access.close();await rm(root,{recursive:true,force:true});}
});

test('single generation uses the selected account without tools or persistent conversation and rejects stale identity',async()=>{
 const root=await mkdtemp(join(tmpdir(),'buildr-model-generate-'));const inputs:ProviderInferenceInput[]=[];
 const access=createModelAccess({root,providers:[provider(async input=>{inputs.push(input);return chat({content:'{"commitMessage":"ok"}'});})]});
 try{
  const added=await access.accounts.add({provider:'fixture'}),ready=await checkEnabled(access,added.id);
  const input={accountId:ready.id,modelId:model.id,expectedIdentity:ready.identity,expectedRevision:ready.revision,agentId:'commit-message',conversationId:'temporary-1',runId:'run-1',prompt:'only supplied material',signal:new AbortController().signal};
  let sample: import('../../src/contracts.ts').TurnTimings | undefined;
  assert.equal(await access.generate({...input, onUsage: u => { sample = u.timings; }}),'{"commitMessage":"ok"}');
  assert.ok(sample && sample.gatewayArrivalMs! >= 0 && sample.gatewayReadyMs! >= 0 && sample.providerReturnMs! >= 0);
  assert.ok(sample.gatewayMs! >= sample.providerReturnMs!);
  assert.equal(sample.providerFirstTextMs, undefined);
  assert.deepEqual(inputs[0].body.tools,[]);assert.deepEqual(inputs[0].body.messages,[{role:'user',content:'only supplied material'}]);assert.equal(inputs[0].modelId,model.id);
  await assert.rejects(access.generate({...input,expectedIdentity:'other'}),/来源已变化/);assert.equal(inputs.length,1);
  await access.generate({...input,conversationId:'temporary-2',runId:'run-2'});assert.equal(inputs[1].context.conversationId,'temporary-2');
 }finally{await access.close();await rm(root,{recursive:true,force:true});}
});

test('single generation honors explicit reasoning in the selected tier and rejects unsupported effort before inference',async()=>{
 const root=await mkdtemp(join(tmpdir(),'buildr-model-generate-reasoning-')),inputs:ProviderInferenceInput[]=[];
 const offering:ModelOffering={...model,reasoningEfforts:[{id:'high',label:'高'},{id:'low',label:'低'}],defaultServiceTier:'standard',serviceTiers:[
  {id:'standard',label:'标准',reasoningEfforts:[{id:'persistent',label:'Keep working on long-running tasks'},{id:'high',label:'高'},{id:'low',label:'低'}]},
  {id:'fast',label:'快速',reasoningEfforts:[{id:'medium',label:'中'}]}]};
 const source:ModelProvider={id:'fixture',label:'Fixture',async open(){return{protocol:'chat-completions',async inspect(){return{status:'ready',models:[offering]};},async beginLogin(){},async cancelLogin(){},async infer(input){inputs.push(input);return chat({content:'ok'});},async close(){}};}};
 const access=createModelAccess({root,providers:[source]});
 try{
  const added=await access.accounts.add({provider:'fixture'}),ready=await checkEnabled(access,added.id);
  const base={accountId:ready.id,modelId:model.id,expectedIdentity:ready.identity,expectedRevision:ready.revision,agentId:'commit-message',conversationId:'temporary-reasoning',runId:'run-reasoning',prompt:'given material',signal:new AbortController().signal};
  await access.generate({...base,serviceTier:'standard',reasoningEffort:'high'});assert.equal(inputs.at(-1)!.body.reasoning_effort,'high');assert.deepEqual(inputs.at(-1)!.body.tools,[]);
  await access.generate({...base,serviceTier:'standard',reasoningEffort:'persistent'});assert.equal(inputs.at(-1)!.body.reasoning_effort,'persistent');
  await access.generate({...base,serviceTier:'standard'});assert.equal(inputs.at(-1)!.body.reasoning_effort,'low','omitting effort keeps the existing minimum-cost default, not the previous explicit choice');
  await access.generate({...base,serviceTier:'fast',reasoningEffort:'medium'});assert.equal(inputs.at(-1)!.body.reasoning_effort,'medium');
  const before=inputs.length;
  for(const [serviceTier,reasoningEffort] of [['fast','persistent'],['fast','high'],['standard','medium'],['standard','invented']]) await assert.rejects(access.generate({...base,serviceTier,reasoningEffort}),{code:'model_reasoning_effort_invalid'});
  assert.equal(inputs.length,before,'invalid tier reasoning must not reach the provider');
 }finally{await access.close();await rm(root,{recursive:true,force:true});}
});

test('single generation rejects unsolicited tool calls and abort propagates to only that request',async()=>{
 const root=await mkdtemp(join(tmpdir(),'buildr-model-generate-cancel-'));let started!:()=>void;const start=new Promise<void>(resolve=>{started=resolve;});let signal:AbortSignal|undefined;
 let mode='tool';const access=createModelAccess({root,providers:[provider(async input=>{
  if(mode==='tool')return chat({tool_calls:[{id:'x',type:'function',function:{name:'write_file',arguments:'{}'}}]});
  signal=input.signal;started();return new Promise<Response>((_,reject)=>input.signal.addEventListener('abort',()=>reject(Error('cancelled')),{once:true}));
 })]});
 try{
  const added=await access.accounts.add({provider:'fixture'}),ready=await checkEnabled(access,added.id);
  const controller=new AbortController(),input={accountId:ready.id,modelId:model.id,expectedIdentity:ready.identity,expectedRevision:ready.revision,agentId:'commit-message',conversationId:'one',runId:'one',prompt:'given',signal:controller.signal};
  await assert.rejects(access.generate(input),/纯文本/);mode='wait';const pending=access.generate({...input,conversationId:'two'});await start;controller.abort();await assert.rejects(pending);
  for(let i=0;i<20&&!signal?.aborted;i++)await new Promise(resolve=>setTimeout(resolve,5));assert.equal(signal?.aborted,true);
 }finally{await access.close();await rm(root,{recursive:true,force:true});}
});

test('incomplete checks retain usable observations; confirmed logout and identity changes do not',async()=>{
  const root=await mkdtemp(join(tmpdir(),'buildr-model-check-'));
  let state:'ready'|'failed'|'expired'|'not-authenticated'|'throw'='ready',identity='account-a',checks=0,incomplete=true;
  const source:ModelProvider={id:'fixture',label:'Fixture',async open(){return{
    protocol:'chat-completions',async inspect(){checks++;if(state==='throw')throw new Error('timeout');return{status:state,incomplete:state==='failed'&&incomplete,identity,models:state==='ready'?[model]:[],...(state==='failed'?{diagnostic:'inspection_unfinished'}:{})};},
    async beginLogin(){},async cancelLogin(){},async infer(){return Response.json({});},async close(){},
  };}};
  let clock=Date.now();
  const access=createModelAccess({root,providers:[source],now:()=>new Date(clock)});
  try{
    const added=await access.accounts.add({provider:'fixture'});await checkEnabled(access,added.id);
    const before=access.accounts.read(added.id);
    for(let i=0;i<5;i++)access.catalog.list();
    assert.equal(checks,1,'cached reads must not issue inspections or invalidate models');
    for(const incomplete of ['throw','failed'] as const){
      clock+=1000;state=incomplete;const result=await access.accounts.check(added.id);
      assert.equal(result.status,'ready');assert.equal(result.revision,before.revision);
      assert.equal(result.checkedAt,new Date(clock).toISOString());
      assert.equal(access.accounts.read(added.id).checkedAt,result.checkedAt);
      assert.equal(result.observedAt,before.observedAt);assert.ok(result.diagnostic);
      assert.equal(access.catalog.list().models[0].available,true);
    }
    state='ready';assert.equal((await access.accounts.check(added.id)).diagnostic,undefined);
    for(const confirmed of ['expired','not-authenticated'] as const){
      state=confirmed;assert.equal((await access.accounts.check(added.id)).status,confirmed);
      assert.equal(access.catalog.list().models[0].available,false);
      state='ready';await access.accounts.check(added.id);
    }
    state='failed';incomplete=false;
    assert.equal((await access.accounts.check(added.id)).status,'failed','confirmed failure must remain unavailable');
    assert.equal(access.catalog.list().models[0].available,false);
    state='ready';await access.accounts.check(added.id);incomplete=true;
    identity='account-b';state='failed';
    assert.equal((await access.accounts.check(added.id)).status,'failed');
    assert.deepEqual(access.catalog.list().models,[],'a different identity must not inherit the previous account catalog');
  }finally{await access.close();await rm(root,{recursive:true,force:true});}
});

test('native decimal balances survive account persistence and failed observations without rotating selection revision', async () => {
  const root = await mkdtemp(join(tmpdir(), 'buildr-wallet-observation-'));
  let fail = false;
  const balances = [{currency:'CNY',total:'123.45',toppedUp:'120.00',granted:'3.45'}];
  const source: ModelProvider = {id:'wallet',label:'Wallet',async open(){return {
    protocol:'chat-completions',async inspect(){return {status:'ready',models:[model],quota:{available:!fail,observedAt:new Date().toISOString(),...(fail?{}:{balances})}};},
    async beginLogin(){},async cancelLogin(){},async infer(){return Response.json({});},async close(){},
  };}};
  let access = createModelAccess({root,providers:[source]});
  try {
    const added = await access.accounts.add({provider:'wallet'}), ready = await access.accounts.check(added.id);
    assert.deepEqual(ready.quota?.balances, balances);
    fail = true;
    const failed = await access.accounts.check(added.id);
    assert.equal(failed.status, 'ready'); assert.equal(failed.revision,ready.revision);
    assert.equal(failed.quota?.stale,true); assert.deepEqual(failed.quota?.balances,balances);
    await access.close(); access = createModelAccess({root,providers:[source]});
    assert.deepEqual(access.accounts.read(added.id).quota?.balances,balances);
  } finally { await access.close(); await rm(root,{recursive:true,force:true}); }
});

test('gateway bounds actual output to provider capability without overwriting native request defaults',async()=>{
 const root=await mkdtemp(join(tmpdir(),'buildr-output-capability-'));const seen:ProtocolJson[]=[];
 const source=provider(async input=>{seen.push(structuredClone(input.body));return chat({role:'assistant',content:'ok'});});
 const originalOpen=source.open;source.open=async input=>{const runtime=await originalOpen(input),inspect=runtime.inspect;runtime.inspect=async()=>{const value=await inspect();return {...value,models:value.models.map(model=>({...model,maxOutputTokens:2048}))};};return runtime;};
 const access=createModelAccess({root,providers:[source]});
 try{
  const added=await access.accounts.add({provider:'fixture'}),account=await checkEnabled(access,added.id),lease=await access.leases.create({accountId:account.id,modelId:model.id,agentId:'dsh',conversationId:'one',runId:'run'});
  for(const max_tokens of [128000,512,undefined]){
   const response=await fetch(lease.baseUrl+'/chat/completions',{method:'POST',headers:{authorization:'Bearer '+lease.apiKey,'content-type':'application/json'},body:JSON.stringify({model:lease.model,messages:[],...(max_tokens?{max_tokens}:{})})});assert.equal(response.status,200);await response.text();
  }
  assert.deepEqual(seen.map(body=>body.max_tokens),[2048,512,undefined]);assert.equal(lease.offering.maxOutputTokens,2048);
 }finally{await access.close();await rm(root,{recursive:true,force:true});}
});

test('legacy custom account keeps its identity and model preferences after reading the catalog', async () => {
  const root = await mkdtemp(join(tmpdir(), 'buildr-model-legacy-catalog-'));
  const baseUrl = 'https://gateway.example.com/v1';
  const legacyIdentity = createHash('sha256').update(`custom:chat-completions:${baseUrl}:anonymous`).digest('hex');
  const requests:string[]=[];
  const provider = createCustomModelProvider({fetch:async input => {requests.push(String(input));return Response.json({data:[{id:'manual-model'}]});}});
  const accountId = 'existing-custom';
  await writeFile(join(root,'accounts.json'),JSON.stringify({
    version:1, accounts:[{id:accountId,provider:'custom',label:'现有网关',identity:legacyIdentity,revision:'old',enabled:true,status:'ready',
      custom:{baseUrl,protocol:'chat-completions',useApiKey:false,models:[{id:'manual-model'}]},
      models:[{id:'manual-model',label:'旧模型',images:false,tools:true}]}],
    preferences:{[accountId]:{'manual-model':{enabled:true,contextWindow:16000}}},
  }),{mode:0o600});
  const access=createModelAccess({root,providers:[provider]});
  try {
    const refreshed=await access.accounts.check(accountId);
    assert.equal(refreshed.identity,legacyIdentity);
    assert.equal(refreshed.models[0]?.enabled,true);
    assert.equal(refreshed.models[0]?.contextWindow,16000);
    await assert.rejects(access.accounts.add({provider:'custom',custom:{label:'重复网关',baseUrl,protocol:'chat-completions',useApiKey:false}}),/已接入/);
    await access.accounts.discoverCustom({accountId,baseUrl,protocol:'chat-completions',modelsPath:'/catalog',useApiKey:false});
    assert.equal(requests.at(-1),baseUrl+'/catalog');
    const configuration={label:'现有网关',baseUrl,protocol:'chat-completions' as const,useApiKey:false};
    const removed=await access.accounts.configureCustom(accountId,{...configuration,expectedRevision:refreshed.revision,models:[]});
    assert.equal(removed.identity,legacyIdentity);
    assert.deepEqual(removed.models,[]);
    const restored=await access.accounts.configureCustom(accountId,{...configuration,expectedRevision:removed.revision,models:[{id:'manual-model'}]});
    assert.equal(restored.models[0]?.contextWindow,16000);
    assert.equal(restored.models[0]?.enabled,true);
  } finally {await access.close();await rm(root,{recursive:true,force:true});}
});

test('legacy duplicate accounts of a singleton source are retired with their private roots',async()=>{
  const root=await mkdtemp(join(tmpdir(),'buildr-model-singleton-'));
  const singleton:ModelProvider={id:'singleton-fixture',label:'Singleton',singleton:true,async open(){return{protocol:'chat-completions',inspect:async()=>({status:'ready',models:[model]}),beginLogin:async()=>{},cancelLogin:async()=>{},infer:async()=>chat({content:'ok'}),close:async()=>{}};}};
  const account=(id:string,status:'ready'|'failed',models:ModelOffering[])=>({id,identity:'identity-'+id,provider:'singleton-fixture',label:'Singleton',revision:'revision-'+id,enabled:true,status,models});
  try{
    await mkdir(root,{recursive:true,mode:0o700});
    for(const id of ['legacy-ready','legacy-invalid'])await mkdir(join(root,'accounts',id),{recursive:true,mode:0o700});
    await writeFile(join(root,'accounts.json'),JSON.stringify({version:1,accounts:[account('legacy-invalid','failed',[]),account('legacy-ready','ready',[model])],preferences:{'legacy-invalid':{'stale-model':{enabled:true}},'legacy-ready':{}}})+'\n',{mode:0o600});
    const access=createModelAccess({root,providers:[singleton]});
    try{
      assert.deepEqual(access.accounts.list({includeDisabled:true}).accounts.map(item=>item.id),['legacy-ready']);
      await assert.rejects(stat(join(root,'accounts','legacy-invalid')),{code:'ENOENT'});
      assert.ok((await stat(join(root,'accounts','legacy-ready'))).isDirectory());
      const stored=JSON.parse(await readFile(join(root,'accounts.json'),'utf8')) as {accounts:Array<{id:string}>;preferences:Record<string,unknown>};
      assert.deepEqual(stored.accounts.map(item=>item.id),['legacy-ready']);
      assert.equal(stored.preferences['legacy-invalid'],undefined);
    }finally{await access.close();}
  }finally{await rm(root,{recursive:true,force:true});}
});

test('deleting an independent source removes its private credentials and keeps other accounts',async()=>{
  const root=await mkdtemp(join(tmpdir(),'buildr-model-delete-'));
  const access=createModelAccess({root,providers:[provider(async()=>chat({content:'ok'}))]});
  try{
    const target=await access.accounts.add({provider:'fixture'}),other=await access.accounts.add({provider:'fixture'});
    const targetRoot=join(root,'accounts',target.id),otherRoot=join(root,'accounts',other.id);
    await mkdir(targetRoot,{recursive:true,mode:0o700});await mkdir(otherRoot,{recursive:true,mode:0o700});
    await writeFile(join(targetRoot,'model-api-key.json'),'{"apiKey":"private-target"}\n',{mode:0o600});
    await writeFile(join(otherRoot,'model-api-key.json'),'{"apiKey":"private-other"}\n',{mode:0o600});
    await assert.rejects(access.accounts.remove(target.id,{expectedRevision:'stale'}),{code:'model_revision_conflict'});
    const remaining=await access.accounts.remove(target.id,{expectedRevision:target.revision});
    assert.ok(!remaining.accounts.some(account=>account.id===target.id));
    assert.ok(remaining.accounts.some(account=>account.id===other.id));
    await assert.rejects(stat(targetRoot),{code:'ENOENT'});
    assert.equal(JSON.parse(await readFile(join(otherRoot,'model-api-key.json'),'utf8')).apiKey,'private-other');
    assert.throws(()=>access.accounts.read(target.id),{code:'model_account_missing'});
  }finally{await access.close();await rm(root,{recursive:true,force:true});}
});

test('deleting a source with an active model request is rejected until the run stops',async()=>{
  const root=await mkdtemp(join(tmpdir(),'buildr-model-delete-active-'));let release:(()=>void)|undefined;
  const access=createModelAccess({root,providers:[provider(async input=>{await new Promise<void>(resolve=>{release=resolve;input.signal.addEventListener('abort',()=>resolve(),{once:true});});return chat({content:'ok'});})]});
  try{
    const added=await access.accounts.add({provider:'fixture'}),ready=await checkEnabled(access,added.id);
    const lease=await access.leases.create({accountId:ready.id,modelId:model.id,agentId:'codex',conversationId:'active',runId:'run'});
    const response=fetch(lease.baseUrl+'/chat/completions',{method:'POST',headers:{Authorization:'Bearer '+lease.apiKey,'Content-Type':'application/json'},body:JSON.stringify({model:lease.model,messages:[]})});
    for(let i=0;i<100&&!release;i++)await new Promise(resolve=>setTimeout(resolve,5));
    assert.ok(release);
    await assert.rejects(access.accounts.remove(ready.id,{expectedRevision:ready.revision}),{code:'model_account_in_use'});
    assert.equal(access.accounts.read(ready.id).id,ready.id);
    release();await response;
    const remaining=await access.accounts.remove(ready.id,{expectedRevision:ready.revision});
    assert.equal(remaining.accounts.length,0);
  }finally{await access.close();await rm(root,{recursive:true,force:true});}
});

test('agent-managed accounts cannot be deleted from the model source list',async()=>{
  const root=await mkdtemp(join(tmpdir(),'buildr-model-delete-managed-'));
  const managed:ModelProvider={id:'managed-fixture',label:'Managed',connectionId:'fixture',async open(){return{protocol:'chat-completions',inspect:async()=>({status:'ready',models:[model]}),beginLogin:async()=>{},cancelLogin:async()=>{},infer:async()=>chat({content:'ok'}),close:async()=>{}};}};
  const access=createModelAccess({root,providers:[managed]});
  try{
    await access.ensureLinked();
    const account=access.accounts.read('managed-fixture');
    await assert.rejects(access.accounts.remove(account.id,{expectedRevision:account.revision}),{code:'model_managed_account'});
    assert.equal(access.accounts.read(account.id).id,account.id);
    const providers=access.accounts.list().providers;
    assert.deepEqual(providers.map(item=>[item.id,item.connectionId,item.linked]),[['managed-fixture','fixture',undefined]]);
  }finally{await access.close();await rm(root,{recursive:true,force:true});}
});

test('deleted linked sources stay suppressed until an explicit re-add clears the marker',async()=>{
  const root=await mkdtemp(join(tmpdir(),'buildr-model-delete-linked-'));
  const linked:ModelProvider={id:'linked-fixture',label:'Linked',linked:true,async open(){return{protocol:'chat-completions',inspect:async()=>({status:'ready',models:[model]}),beginLogin:async()=>{},cancelLogin:async()=>{},infer:async()=>chat({content:'ok'}),close:async()=>{}};}};
  const access=createModelAccess({root,providers:[linked]});
  try{
    await access.ensureLinked();
    const account=access.accounts.read('linked-fixture');
    const accountRoot=join(root,'accounts','linked-fixture');
    await mkdir(accountRoot,{recursive:true,mode:0o700});await writeFile(join(accountRoot,'model-credential.json'),'{}\n',{mode:0o600});
    await access.accounts.remove(account.id,{expectedRevision:account.revision});
    assert.ok(!access.accounts.list({includeDisabled:true}).accounts.some(item=>item.id==='linked-fixture'));
    await access.ensureLinked();
    assert.throws(()=>access.accounts.read('linked-fixture'),{code:'model_account_missing'});
    const providers=access.accounts.list().providers;
    assert.deepEqual(providers.map(item=>[item.id,item.connectionId,item.linked]),[['linked-fixture',undefined,true]]);
    const readded=await access.accounts.add({provider:'linked-fixture'});
    assert.equal(readded.id,'linked-fixture');
    assert.equal(readded.status,'not-authenticated');
    assert.ok(access.accounts.list({includeDisabled:true}).accounts.some(item=>item.id==='linked-fixture'));
  }finally{await access.close();await rm(root,{recursive:true,force:true});}
});

test('retirement removes the proxy provider and only its mapped legacy custom sources', async () => {
  const dataRoot = await mkdtemp(join(tmpdir(), 'buildr-retire-google-ai-'));
  const agentServiceRoot = join(dataRoot, 'agent-service');
  const root = join(agentServiceRoot, 'model-access');
  const rows = [
    { id: 'google-ai-subscription', provider: 'google-ai-subscription', label: 'Google AI', revision: 'old-1', identity: 'google-ai', status: 'ready', enabled: true, models: [model] },
    { id: 'legacy-gemini', provider: 'custom', label: 'Antigravity · Gemini', revision: 'old-2', identity: 'legacy-gemini', status: 'ready', enabled: true, models: [model], custom: { protocol: 'chat-completions', baseUrl: 'http://127.0.0.1:53850/v1', useApiKey: true, models: [] } },
    { id: 'legacy-claude', provider: 'custom', label: 'Antigravity · Claude', revision: 'old-3', identity: 'legacy-claude', status: 'ready', enabled: true, models: [model], custom: { protocol: 'anthropic-messages', baseUrl: 'http://127.0.0.1:53850/v1', useApiKey: true, models: [] } },
    { id: 'unmatched', provider: 'custom', label: 'Other local', revision: 'old-4', identity: 'unmatched', status: 'ready', enabled: true, models: [model], custom: { protocol: 'chat-completions', baseUrl: 'http://127.0.0.1:53851/v1', useApiKey: true, models: [] } },
    { id: 'unrelated', provider: 'custom', label: 'Remote', revision: 'old-5', identity: 'unrelated', status: 'ready', enabled: true, models: [model], custom: { protocol: 'responses', baseUrl: 'https://gateway.example.com/v1', useApiKey: true, models: [] } },
  ];
  await mkdir(root, { recursive: true, mode: 0o700 });
  await writeFile(join(root, 'accounts.json'), JSON.stringify({ version: 1, accounts: rows }) + '\n');
  for (const row of rows) {
    const directory = join(root, 'accounts', row.id);
    await mkdir(directory, { recursive: true, mode: 0o700 });
    await writeFile(join(directory, 'model-credential.json'), '{}\n', { mode: 0o600 });
  }
  await mkdir(join(dataRoot, 'CLIProxyAPI'), { recursive: true, mode: 0o700 });
  await writeFile(join(dataRoot, 'CLIProxyAPI', 'buildr-quota.json'), JSON.stringify({
    baseUrl: 'http://127.0.0.1:53850/v1',
    accounts: { 'legacy-gemini': 'gemini', 'legacy-claude': 'claude', unmatched: 'gemini' },
  }) + '\n');
  const access = createModelAccess({
    root,
    providers: [{ ...provider(async () => chat({ role: 'assistant', content: 'ok' })), id: 'custom' }],
    retire: readRetiredGoogleAiProxySources(agentServiceRoot),
  });
  try {
    const accounts = access.accounts.list({ includeDisabled: true }).accounts;
    assert.deepEqual(accounts.map(account => account.id).sort(), ['unmatched', 'unrelated']);
    for (const id of ['google-ai-subscription', 'legacy-gemini', 'legacy-claude']) {
      await assert.rejects(stat(join(root, 'accounts', id)), { code: 'ENOENT' });
    }
    for (const id of ['unmatched', 'unrelated']) {
      assert.equal((await stat(join(root, 'accounts', id))).isDirectory(), true);
    }
  } finally {
    await access.close();
    await rm(dataRoot, { recursive: true, force: true });
  }
});

test('legacy variant preference migration preserves disabled state, inherits enabled contextWindow, and enables new series by default', async () => {
  const root = await mkdtemp(join(tmpdir(), 'buildr-model-variant-prefs-'));
  const observedModels: ModelOffering[] = [
    {
      id: 'gemini-4-neon',
      label: 'Gemini 4 Neon',
      images: true,
      tools: true,
      reasoningEfforts: [
        { id: 'low', label: 'Low' },
        { id: 'medium', label: 'Medium' },
        { id: 'high', label: 'High' },
        { id: 'xhigh', label: 'Extra' },
      ],
      defaultReasoningEffort: 'medium',
    },
    {
      id: 'gpt-oss-120b',
      label: 'GPT-OSS 120B',
      images: true,
      tools: true,
      reasoningEfforts: [{ id: 'medium', label: 'Medium' }],
      defaultReasoningEffort: 'medium',
    },
    {
      id: 'gemini-5-krypton',
      label: 'Gemini 5 Krypton',
      images: true,
      tools: true,
      reasoningEfforts: [{ id: 'high', label: 'High' }],
      defaultReasoningEffort: 'high',
    },
  ];
  const variantProvider: ModelProvider = {
    id: 'variant-fixture',
    label: 'Variant Fixture',
    singleton: true,
    enableDiscoveredModelsByDefault: true,
    legacyModelVariant: antigravityModelVariant,
    async open() {
      return {
        protocol: 'gemini',
        async inspect() {
          return {
            status: 'ready',
            identity: 'variant-identity',
            label: 'Variant Account',
            models: observedModels,
            quota: { available: false, observedAt: new Date().toISOString() },
          };
        },
        async beginLogin() {},
        async cancelLogin() {},
        async infer() {
          return chat({ role: 'assistant', content: 'ok' });
        },
        async close() {},
      };
    },
  };
  await mkdir(root, { recursive: true, mode: 0o700 });
  await writeFile(
    join(root, 'accounts.json'),
    JSON.stringify({
      version: 1,
      accounts: [
        {
          id: 'variant-fixture',
          provider: 'variant-fixture',
          label: 'Variant Fixture',
          identity: 'variant-identity',
          revision: 'old',
          enabled: true,
          status: 'ready',
          models: [],
        },
      ],
      preferences: {
        'variant-fixture': {
          'gemini-4-neon-high': { enabled: false, contextWindow: 900000 },
          'gemini-4-neon-low': { enabled: true, contextWindow: 650000 },
          'gemini-4-neon-medium': { enabled: true, contextWindow: 500000 },
          'gpt-oss-120b-medium': { enabled: false, contextWindow: 600000 },
        },
      },
    }) + '\n',
    { mode: 0o600 },
  );
  const access = createModelAccess({ root, providers: [variantProvider] });
  try {
    const checked = await access.accounts.check('variant-fixture');
    const byId = Object.fromEntries(checked.models.map(item => [item.id, item]));
    assert.equal(byId['gemini-4-neon']?.enabled, true);
    assert.equal(byId['gemini-4-neon']?.contextWindow, 650000);
    assert.equal(byId['gpt-oss-120b']?.enabled, false);
    assert.equal(byId['gpt-oss-120b']?.contextWindow, 600000);
    assert.equal(byId['gemini-5-krypton']?.enabled, true);
    assert.equal(byId['gemini-5-krypton']?.contextWindow, undefined);
  } finally {
    await access.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('同一受限租约按轮观测首个上游请求，不把空白、推理或上一轮算作首段正文', async t => {
  const root = await mkdtemp(join(tmpdir(), 'buildr-restricted-metrics-'));
  const access = createModelAccess({ root, providers: [provider(async ({ body, context }) => {
    assert.deepEqual(body.tools, []);
    return frames([
      { type: 'response.reasoning_text.delta', delta: 'private' },
      { type: 'response.output_text.delta', delta: context.runId === 'one' ? '正文' : ' ' },
      { type: 'response.completed', response: { status: 'completed', output: [] } },
    ]);
  }, 'responses')] });
  t.after(async () => { await access.close(); await rm(root, { recursive: true, force: true }); });
  const account = await checkEnabled(access, (await access.accounts.add({provider:'fixture'})).id);
  const input = { accountId: account.id, modelId: model.id, agentId: 'codex', conversationId: 'restricted', textOnly: true };
  async function observe(runId: string) {
    const timings: import('../../src/contracts.ts').TurnTimings = {};
    const lease = await access.leases.create({ ...input, runId }, timings);
    const response = await fetch(lease.baseUrl + '/responses', {
      method: 'POST', headers: { Authorization: 'Bearer ' + lease.apiKey, 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: lease.model, stream: true, input: [], tools: [{type:'web_search'}] }),
    });
    assert.match(await response.text(), /response.completed/);
    assert.ok(timings.gatewayMs! >= timings.providerReturnMs! && timings.gatewayReadyMs! >= 0);
    assert.ok(Object.values(timings).every(v => Number.isSafeInteger(v) && v >= 0));
    return { id: lease.identity, timings };
  }
  const a = await observe('one'), saved = { ...a.timings }, b = await observe('two');
  assert.equal(a.id, b.id);
  assert.ok(a.timings.providerFirstTextMs! >= a.timings.providerReturnMs!);
  assert.equal(b.timings.providerFirstTextMs, undefined);
  assert.deepEqual(a.timings, saved);
});

test('Codex discussion keeps its gateway when plan runs out and stops at the overage cap', async () => {
  const root = await mkdtemp(join(tmpdir(), 'buildr-codex-overage-'));
  let allowed = true, capped = false, calls = 0;
  const source = createCodexModelProvider({owner:{
    inspect: async () => ({status:'ready'}), identity: async () => 'codex:fixture',
    async request(path) {
      if (path.startsWith('/codex/models')) return Response.json({models:[{slug:model.id}]});
      if (path === '/wham/usage') return Response.json({
        rate_limit:{allowed, limit_reached:!allowed, primary_window:{used_percent:allowed ? 99 : 100}},
        credits:{has_credits:true, unlimited:false, overage_limit_reached:capped, balance:'73515.1851900000'},
        spend_control:{reached:false},
      });
      assert.equal(path, '/codex/responses');
      calls++;
      return new Response('data: {"type":"response.completed","response":{"id":"resp_test","status":"completed","output":[]}}\n\n', {headers:{'content-type':'text/event-stream'}});
    },
  }});
  const access = createModelAccess({root,providers:[source]});
  try {
    await access.ensureLinked();
    await checkEnabled(access, source.id);
    const input = {accountId:source.id, modelId:model.id, agentId:'codex', conversationId:'discussion', runId:'one'};
    const lease = await access.leases.create(input);
    const send = async () => {
      const response = await fetch(lease.baseUrl+'/responses', {method:'POST',
        headers:{Authorization:'Bearer '+lease.apiKey,'Content-Type':'application/json'},
        body:JSON.stringify({model:lease.model,input:'test',stream:true})});
      await response.text();
      return response.status;
    };
    assert.equal(await send(), 200);
    allowed = false;
    await access.accounts.check(source.id);
    assert.equal(await send(), 200);
    assert.ok(await access.leases.create({...input,conversationId:'new'}));
    capped = true;
    await access.accounts.check(source.id);
    assert.equal(await send(), 429);
    assert.equal(calls, 2);
  } finally { await access.close(); await rm(root,{recursive:true,force:true}); }
});

test('受限流拒绝写入可关联的私有时间记录，不保存事件原值和正文', async t => {
  const root = await mkdtemp(join(tmpdir(), 'buildr-rejection-'));
  const { executionLog } = await import('../../src/storage/execution-log.ts');
  const access = createModelAccess({root, diagnostics:executionLog(root,'fixture'), providers:[provider(async () =>
    frames([{type:'response.privateToken',delta:'privateBody'}]), 'responses')]});
  t.after(async () => { await access.close(); await rm(root,{recursive:true,force:true}); });
  const account = await checkEnabled(access, (await access.accounts.add({provider:'fixture'})).id);
  const lease = await access.leases.create({accountId:account.id,modelId:model.id,agentId:'codex',conversationId:'restricted',runId:'one',textOnly:true});
  try {
    const response = await fetch(lease.baseUrl+'/responses', {method:'POST', headers:{Authorization:'Bearer '+lease.apiKey,'Content-Type':'application/json'},
      body:JSON.stringify({model:lease.model,stream:true,input:[]})});
    assert.doesNotMatch(await response.text(), /privateBody/);
  } catch (error) { assert.ok(error instanceof TypeError); }
  const raw = await readFile(join(root,'diagnostics',`lifecycle-${process.pid}-fixture.jsonl`),'utf8');
  assert.doesNotMatch(raw,/privateToken|privateBody/);
  assert.ok(!raw.includes(lease.apiKey));
  const rows = raw.trim().split('\n').map(line=>JSON.parse(line));
  const rejected = rows.filter(row=>row.event==='restricted-stream-rejected');
  assert.equal(rejected.length,1);
  const [row] = rejected;
  assert.equal(row.eventType,'unknown'); assert.equal(row.reason,'event-type');
  assert.ok(Number.isFinite(Date.parse(row.time)) && row.durationMs >= 0 && row.requestId);
  assert.ok(rows.some(r=>r.requestId===row.requestId && r.code==='model_restricted_output'));
});

test('受限 Codex 429 同一请求恢复，普通会话不重发，耗尽额度不重试', async t => {
  const root = await mkdtemp(join(tmpdir(), 'buildr-restricted-429-'));
  const events: any[] = [];
  const calls: string[] = [];
  const source = createCodexModelProvider({owner:{
    inspect: async () => ({status:'ready'}), identity: async () => 'codex:fixture',
    async request(path, init) {
      if (path.startsWith('/codex/models')) return Response.json({models:[{slug:model.id}]});
      if (path === '/wham/usage') return Response.json({rate_limit:{allowed:true}});
      assert.equal(path, '/codex/responses');
      calls.push(String(init?.body));
      if (calls.length === 3) return frames([{type:'response.completed',response:{status:'completed',output:[]}}]);
      return Response.json({error:{code:calls.length > 3 ? 'insufficient_quota' : 'rate_limit_exceeded',
        message:'private account details tokens per minute'}},{status:429,headers:{'retry-after':'1'}});
    },
  }});
  const access = createModelAccess({root, providers:[source], diagnostics:e=>events.push(e)});
  t.after(async()=>{await access.close(); await rm(root,{recursive:true,force:true});});
  await access.ensureLinked();
  await checkEnabled(access,source.id);
  async function send(textOnly:boolean,runId:string) {
    const lease = await access.leases.create({accountId:source.id,modelId:model.id,agentId:'codex',
      conversationId:textOnly?'restricted':'discussion',runId,textOnly});
    const response = await fetch(lease.baseUrl+'/responses',{method:'POST',
      headers:{Authorization:'Bearer '+lease.apiKey,'Content-Type':'application/json'},
      body:JSON.stringify({model:lease.model,input:'test',stream:true})});
    assert.doesNotMatch(await response.text(),/private account/);
    return response.status;
  }
  assert.equal(await send(false,'ordinary'),429);
  assert.equal(calls.length,1);
  assert.equal(await send(true,'limited'),200);
  assert.equal(calls[1],calls[2]);
  assert.equal(await send(true,'quota'),429);
  assert.equal(calls.length,4);
  assert.deepEqual(events.filter(e=>e.event==='restricted-rate-limit').map(e=>[e.reason,e.status]),
    [['tokens','retry'],['quota','stop']]);
  assert.doesNotMatch(JSON.stringify(events),/private account/);
});

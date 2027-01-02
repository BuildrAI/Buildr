import test from 'node:test';
import assert from 'node:assert/strict';
import { restrictedSessions } from '../../src/application/restricted-sessions.ts';

test('稳定会话跨空闲窗口复用，临时会话释放，每次租约都传递缓存键',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  const keys:string[]=[];
  const released:string[]=[];
  let starts=0;
  const pool=restrictedSessions({leases:{
    create:async (input:any)=>{keys.push(input.promptCacheKey);return {identity:input.conversationId,model:'model',offering:{images:true}};},
    release:(id:string)=>released.push(id),
  }} as any, {runtime:async(_:string, options:any)=>{assert.equal(options.models[0].vision,true);assert.equal(options.models[0].tools,false);starts++;return {restrictedTurn:async()=>'ok'};},releaseGatewayRuntime:async()=>{}} as any);
  t.after(()=>pool.close());
  const call=(key:string,keepWarm:boolean,promptCacheKey:string)=>pool.generate('codex','account',{
    key,keepWarm,promptCacheKey,identity:'self',model:'model',run:crypto.randomUUID(),prompt:'test',signal:new AbortController().signal,
  });
  const a='a'.repeat(32),b='b'.repeat(32);
  await call('answer',true,a);
  await call('temporary',false,b);
  assert.equal(released.length,1);
  for (let n=0;n<15;n++) await call('other'+n,true,b);
  t.mock.timers.tick(7*86400000);
  assert.equal(released.length,1);
  await call('answer',true,b);
  await call('decision',true,a);
  assert.equal(starts,18);
  assert.match(keys[0]!,/^[a-f0-9]{32}$/);
  assert.equal(keys[1],b);
  assert.equal(keys[0],keys.at(-2));
  assert.notEqual(keys[0],keys.at(-1));
});

test('不支持逐轮选模时替换绑定释放旧线程，其他角色不受影响',async t=>{
  const released:string[]=[];
  const pool=restrictedSessions({leases:{
    create:async(i:any)=>({identity:i.modelId,model:i.modelId,offering:{}}),
    release:(id:string)=>released.push(id),
  }} as any,{runtime:async()=>({restrictedTurn:async()=>'ok'}),releaseGatewayRuntime:async()=>{}} as any);
  t.after(()=>pool.close());
  const call=(slot:string,key:string)=>pool.generate('codex','account',{residentSlot:slot,key,keepWarm:true,
    identity:'self',model:key,run:crypto.randomUUID(),prompt:'test',signal:new AbortController().signal});
  await call('answer','a');
  await call('decision','b');
  await call('answer','c');
  await call('answer','c');
  assert.deepEqual(released,['a']);
});

test('同一角色按轮选模，拒绝向不同设置的运行轮追加，租约撤销后重开', async t=>{
  let starts=0, token='first';
  const active=Promise.withResolvers<void>(), finish=Promise.withResolvers<void>();
  const pool=restrictedSessions({leases:{
    create:async(i:any)=>({identity:'bound',apiKey:token,model:i.modelId,offering:{},turnCatalog:[{id:'a'},{id:'b'}]}),
    release:()=>{},
  }} as any,{runtime:async()=>{
    starts++;
    return {restrictedTurn:async(i:any)=>{
      if(i.run==='first'){active.resolve();await finish.promise;}
      return i.model;
    }};
  },releaseGatewayRuntime:async()=>{}} as any);
  t.after(()=>pool.close());
  const call=(model:string,run:string,steerRun?:string,effort='low')=>pool.generate('codex','account',{
    key:'answer',residentSlot:'answer',turnModel:true,keepWarm:true,identity:'self',model,run,steerRun,effort,
    prompt:'test',signal:new AbortController().signal});
  const first=call('a','first');
  await active.promise;
  assert.equal(await call('b','steer','first'),'not-active');
  assert.equal(await call('a','steer','first','high'),'not-active');
  assert.equal(await call('a','steer','first'),'a');
  await assert.rejects(call('b','concurrent'),{code:'agent_session_busy'});
  finish.resolve();
  assert.equal(await first,'a');
  assert.equal(await call('b','second'),'b');
  assert.equal(await call('a','third'),'a');
  assert.equal(starts,1);
  token='rotated';
  await call('a','fourth');
  assert.equal(starts,2);
});

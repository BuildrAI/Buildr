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

import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {address, verify} from '../runtime.ts';

test('只允许目标端口的本机 HTTP 根地址', () => {
  assert.equal(address('http://127.0.0.1:4468/', 4468), 'http://127.0.0.1:4468');
  for (const value of ['file:///tmp', 'https://example.org', 'http://127.0.0.1:4458',
    'http://guest@127.0.0.1:4468', 'http://127.0.0.1:4468/other', 'http://127.0.0.1:4468/?redirect=x']) {
    assert.throws(() => address(value, 4468));
  }
});

test('核验实际回执，不能仅凭本地记录复用旧实例', async context => {
  const data = await mkdtemp(path.join(tmpdir(), 'buildr-desktop-'));
  context.after(() => rm(data, {recursive: true}));
  const target = {source: '/checkout/buildr', data, port: 4468};
  const instance = {
    url: 'http://127.0.0.1:4468', pid: 23, secret: 'test-only',
    webProfile: {profile: 'development', dataRoot: data},
    productIdentity: {sourceRoot: target.source, channel: 'development', runtime: {role: 'development'}},
  };
  await writeFile(path.join(data, 'instance.json'), JSON.stringify(instance));
  const probe = (changes: object) => verify(target, async (url, options) => {
    assert.equal(url, instance.url + '/api/v1/health');
    assert.equal(options?.redirect, 'error');
    assert.equal(new Headers(options?.headers).get('x-buildr-instance'), instance.secret);
    return Response.json({schemaVersion: 'buildr.local-app-health/v1', status: 'ready', ...instance, ...changes});
  });
  assert.deepEqual(await probe({}), {origin: instance.url, pid: instance.pid, idle: false});
  assert.equal((await probe({agentRuntime: {busy: false, accepting: true}})).idle, true);
  assert.equal((await probe({agentRuntime: {busy: true, accepting: true}})).idle, false);
  for (const changes of [{pid: 24}, {status: 'starting'}, {restartInProgress: true},
    {webProfile: {...instance.webProfile, dataRoot: '/other'}},
    {productIdentity: {...instance.productIdentity, sourceRoot: '/other'}}]) {
    await assert.rejects(probe(changes), /身份或状态/);
  }
  await assert.rejects(verify({...target, source: '/other'}, async () => {
    assert.fail('不得向错误实例发送凭据');
  }), /其他检出/);
});

test('独立应用只复用同一安装，拒绝异源记录和换代后的错误回执', async context => {
  const data = await mkdtemp(path.join(tmpdir(), 'buildr-candidate-'));
  context.after(() => rm(data, {recursive: true}));
  const target = {source: '/bundle/product', data, desktopId: 'expected'};
  const record = {
    url: 'http://127.0.0.1:51515', pid: 123, secret: 'fixture',
    webProfile: {profile: 'desktop', dataRoot: data},
    productIdentity: {sourceRoot: target.source, channel: 'desktop', runtime: {role: 'desktop'}, installationIdentity: target.desktopId},
  };
  await writeFile(path.join(data, 'instance.json'), JSON.stringify(record));
  await assert.rejects(verify({...target,desktopId:'other'},async()=>assert.fail('不得发送凭据')), /来源/);
  const probe = (installationIdentity:string,desktopSession='a'.repeat(64)) => verify(target,async()=>Response.json({
    ...record, desktopSession, schemaVersion:'buildr.local-app-health/v1',status:'ready',productIdentity:{...record.productIdentity,installationIdentity},
  }));
  await assert.rejects(probe('expected',''), /不支持/);
  assert.equal((await probe('expected')).pid,123);
  await assert.rejects(probe('other'), /身份/);
});

import {rangeSize} from '../npm-progress.ts';
test('只接受单字节探测返回的有效总量',()=>{
  assert.equal(rangeSize(206,'bytes 0-0/147801584'),147801584);
  assert.equal(rangeSize(200,'bytes 0-0/100'),0);
  assert.equal(rangeSize(206,'bytes 0-0/*'),0);
  assert.equal(rangeSize(206,null),0);
});
import {requestExit} from '../update.ts';
test('更新只退出当前已核验、明确空闲的桌面实例', async t=>{
 const data=await mkdtemp(path.join(tmpdir(),'desktop-update-'));t.after(()=>rm(data,{recursive:true}));
 const target={source:'/product',data,desktopId:'id'};
 const current={origin:'http://127.0.0.1:51515',token:'a'.repeat(64)};
 const record={url:current.origin,pid:52,secret:'private',webProfile:{profile:'desktop',dataRoot:data},productIdentity:{installationIdentity:'id',channel:'desktop',runtime:{role:'desktop'},sourceRoot:target.source}};
 await writeFile(path.join(data,'instance.json'),JSON.stringify(record));
 let calls=0;
 const attempt=(busy?:boolean,token=current.token)=>requestExit(target,current,async(url,opts)=>{
 if(opts?.method==='POST'){calls++;assert.equal(url,current.origin+'/api/v1/app/quit-instance');assert.equal(new Headers(opts.headers).get('x-buildr-instance'),'private');return new Response(null,{status:202});}
 return Response.json({...record,schemaVersion:'buildr.local-app-health/v1',status:'ready',desktopSession:token,agentRuntime:{busy,accepting:true}});
 });
 await assert.rejects(attempt());await assert.rejects(attempt(true));await assert.rejects(attempt(false,'b'.repeat(64)));assert.equal(calls,0);assert.equal(await attempt(false),52);assert.equal(calls,1);
});

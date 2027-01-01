import {test} from 'node:test';
import assert from 'node:assert/strict';
import {newer,selectRelease} from '../../src/application/computer-release.ts';
import {validateOperation} from '../../src/process/operations.ts';
import {createAgentServiceHttpContribution} from '../../src/interfaces/http/agent-service-http.ts';

const digest='sha256:'+'b'.repeat(64);
function fixture(version:string){
  return {tag_name:'cua-driver-rs-v'+version,draft:false,assets:[{name:'cua-driver-rs-'+version+'-darwin-arm64.tar.gz',digest,size:1024}]};
}
test('driver releases select numeric stable tags and never silently downgrade or change architecture',()=>{
  const data=[fixture('0.9.5'),fixture('0.10.1'),fixture('0.11.0-nightly'),{...fixture('0.12.0'),draft:true}];
  assert.equal(selectRelease(data,'arm64').latest,'0.10.1');
  assert.throws(()=>selectRelease(data,'x86_64'));
  assert.equal(newer('0.10.1',''),true);
  assert.equal(newer('0.10.1','0.10.1'),false);
  assert.equal(newer('0.9.5','0.10.1'),false);
  for(const invalid of [{digest:''},{size:-1},{size:999999999}]){
    const bad=fixture('0.10.2');
    Object.assign(bad.assets[0]!,invalid);
    assert.throws(()=>selectRelease([...data,bad],'arm64'));
  }
});
test('computer installer requires authenticated local write and a closed release identity',async()=>{
  const input={current:'',latest:'0.10.1',digest};
  validateOperation('computer.install',[input]);
  assert.throws(()=>validateOperation('computer.install',[{...input,url:'file:///unexpected'}]));
  assert.throws(()=>validateOperation('computer.install',[{current:'',latest:'0.10.1'}]));
  let called=0;
  const http=createAgentServiceHttpContribution(()=>({computer:{
    check:async()=>({...input,checkedAt:'now',available:true}),
    install:async(data:unknown)=>{assert.deepEqual(data,input);called++;
      return {version:'cua-driver 0.10.1',accessibility:false,screenRecording:false,enabled:false,revision:'initial',diagnostic:''};}
  }} as any));
  const route=(action:string,body:unknown,allowed=true)=>http.handleTopLevel({
    request:{method:'POST'},pathname:'/api/v1/app/agent-service/computer/'+action,searchParams:new URLSearchParams(),
    authorizeWrite(){if(!allowed)throw Error('unauthorized');},readJsonBody:async()=>body
  });
  await assert.rejects(route('install',input,false),/unauthorized/);
  await assert.rejects(route('check',{},false),/unauthorized/);
  assert.equal((await route('install',{...input,app:'/tmp'})).status,400);
  assert.equal((await route('check',{})).body.available,true);
  assert.equal(called,0);
  assert.equal((await route('install',input)).body.enabled,false);
  assert.equal(called,1);
});

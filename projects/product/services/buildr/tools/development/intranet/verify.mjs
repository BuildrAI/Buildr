// Acceptance against a newly provisioned installation. Reads passwords from stdin only.
import { readFileSync } from 'node:fs';
import { join,dirname } from 'node:path';
import { request } from 'node:https';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import assert from 'node:assert/strict';
const file=process.argv[2], {lan,baseCommit}=JSON.parse(readFileSync(file,'utf8'));
const ca=readFileSync(join(dirname(file),'server.crt'));
const origin='https://'+lan.ip+':'+lan.port;
const passwords=JSON.parse(readFileSync(0,'utf8'));
function client(){
  let cookie='';
  return (action,fields={},status=200,site=origin)=>new Promise((resolve,reject)=>{
    const req=request(origin+'/api',{ca,method:'POST',signal:AbortSignal.timeout(10000),
      headers:{origin:site,cookie,'content-type':'application/json'}},res=>{
      let body='';
      res.setEncoding('utf8');
      res.on('data',chunk=>body+=chunk);
      res.on('end',()=>{
        try{
          assert.equal(res.statusCode,status,action+' HTTP '+res.statusCode);
          if(res.headers['set-cookie']){
            const set=res.headers['set-cookie'][0];
            assert.match(set,/; Secure/);assert.match(set,/HttpOnly/);
            cookie=set.split(';')[0];
          }
          resolve(JSON.parse(body));
        }catch(err){reject(err)}
      });
    });
    req.on('error',reject);
    req.end(JSON.stringify({action,...fields}));
  });
}
const owner=client(),member=client();
const login=(call,username)=>call('login',{username,password:passwords[username]});
await member('state',{},401);
await member('state',{},403,'https://other.invalid');
await member('login',{username:'lan-admin',password:'not-an-admin-password'},401);
try{
  const first=await login(owner,'lan-owner');
  const second=await login(member,'lan-member');
  assert.ok(!first.manager&&!second.manager&&first.online&&first.enabled);
  assert.equal(second.people,undefined);
  const task=first.tasks.find(t=>t.taskId===process.argv[3]&&t.owner===first.username);
  assert.ok(task);
  const input={taskId:task.taskId,revision:task.revision,requestId:randomUUID()};
  await member('run',input,403);
  await member('assign',{taskId:task.taskId},403);
  await owner('worker',{enabled:false},403);
  await owner('run',{...input,revision:'stale'},409);
  console.log('PASS authentication, origin, permissions and revision checks');
  await owner('run',input);
  await owner('logout');
  await owner('state',{},401);
  for(let i=0;i<40;i++){
    const result=(await member('state')).runs.find(r=>r.runId===input.requestId);
    if(result?.status==='completed'){
      assert.equal(result.baseCommit,baseCommit);assert.equal(result.attempt,1);
      console.log('PASS owner offline; member sees',result.status,result.baseCommit,result.summary);
      break;
    }
    if(i===39||result?.status==='failed')throw Error('Run did not complete: '+result?.status);
    await delay(500);
  }
}finally{await owner('logout');await member('logout')}

import assert from 'node:assert/strict';
import test from 'node:test';
import { createApiClient } from '../src/api/client.ts';
import { LocalSessionAdapter } from '../src/api/LocalSessionAdapter.ts';

test('DELETE without a body still requires the same local write session', async t => {
  const requests = [];
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    requests.push({ url, init });
    return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { 'content-type': 'application/json' } });
  });
  let headersRead = 0;
  const client = createApiClient({
    getWorkspaceId: () => 'space-a',
    sessionAdapter: { writeHeaders() { headersRead++; return { 'x-buildr-session': 'local-session' }; } },
  });
  await client('/api/v1/workbench/preferences/pinned-task/task-a', { method: 'DELETE' });
  assert.equal(headersRead, 1);
  assert.equal(requests[0].url, '/api/v1/workspaces/space-a/workbench/preferences/pinned-task/task-a');
  assert.equal(requests[0].init.headers.get('x-buildr-session'), 'local-session');
  await client('/api/v1/tasks');
  assert.equal(requests[1].init.cache, 'no-store', 'live reads bypass the browser cache lock before reaching the server');
  assert.equal(headersRead, 1, 'read operations do not acquire a write session');
});

test('missing write session fails before any preference deletion request', async t => {
  let requests = 0;
  t.mock.method(globalThis, 'fetch', async () => { requests++; throw new Error('must not fetch'); });
  const client = createApiClient({
    getWorkspaceId: () => 'space-a',
    sessionAdapter: { writeHeaders() { throw new Error('session expired'); } },
  });
  await assert.rejects(client('/api/v1/workbench/preferences/planned-task/task-a', { method: 'DELETE' }), /session expired/);
  assert.equal(requests, 0);
});

test('session_forbidden write failures refresh the session once and retry with the new token', async t => {
  const requests = [];
  let first = true;
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    requests.push({ url, init });
    if (first) {
      first = false;
      return new Response(JSON.stringify({ error: { code: 'session_forbidden', message: 'Buildr Web session 已失效，请刷新页面。' } }), { status: 403 });
    }
    return new Response(JSON.stringify({ ok: true }), { status: 200 });
  });
  let refreshes = 0;
  let token = 'stale-session';
  const client = createApiClient({
    getWorkspaceId: () => 'space-a',
    sessionAdapter: {
      writeHeaders() { return { 'x-buildr-session': token }; },
      async refreshSession() { refreshes++; token = 'fresh-session'; return true; },
    },
  });
  await client('/api/v1/tasks/task-a', { method: 'PATCH', body: '{}' });
  assert.equal(refreshes, 1);
  assert.equal(requests.length, 2);
  assert.equal(requests[0].init.headers.get('x-buildr-session'), 'stale-session');
  assert.equal(requests[1].init.headers.get('x-buildr-session'), 'fresh-session');
});

test('session_forbidden retry shares one refresh across concurrent writes and never retries twice', async t => {
  const requests = [];
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    requests.push({ url, token: init.headers.get('x-buildr-session') });
    return new Response(JSON.stringify({ error: { code: 'session_forbidden', message: 'stale' } }), { status: 403 });
  });
  let refreshes = 0;
  const sessionAdapter = {
    writeHeaders() { return { 'x-buildr-session': 'token' }; },
    async refreshSession() { refreshes++; return true; },
  };
  const client = createApiClient({ getWorkspaceId: () => 'space-a', sessionAdapter });
  const [first, second] = await Promise.allSettled([
    client('/api/v1/tasks/task-a', { method: 'PATCH', body: '{}' }),
    client('/api/v1/tasks/task-b', { method: 'PATCH', body: '{}' }),
  ]);
  assert.equal(first.status, 'rejected');
  assert.equal(second.status, 'rejected');
  assert.equal(requests.length, 4, 'each write attempts at most one retry after refreshing');
  assert.equal(refreshes, 2, 'adapters dedupe refreshes themselves; the client only awaits its own refresh');
});

test('non-session write failures and failed refreshes keep the original error', async t => {
  let requests = 0;
  t.mock.method(globalThis, 'fetch', async () => {
    requests++;
    return new Response(JSON.stringify({ error: { code: 'task_conflict', message: '冲突' } }), { status: 409 });
  });
  let refreshes = 0;
  const client = createApiClient({
    getWorkspaceId: () => 'space-a',
    sessionAdapter: {
      writeHeaders() { return { 'x-buildr-session': 'token' }; },
      async refreshSession() { refreshes++; return false; },
    },
  });
  await assert.rejects(client('/api/v1/tasks/task-a', { method: 'PATCH', body: '{}' }), error => error.code === 'task_conflict' && error.status === 409);
  assert.equal(requests, 1);
  assert.equal(refreshes, 0, 'non-session errors never attempt a refresh');
});

test('a missing local session refreshes before the first write attempt', async t => {
  const requests = [];
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    requests.push({ url, init });
    return new Response(JSON.stringify({ ok: true }), { status: 200 });
  });
  let token = null;
  const sessionError = () => { const error = new Error('Buildr Web session 已失效，请刷新页面。'); error.code = 'session_forbidden'; return error; };
  const client = createApiClient({
    getWorkspaceId: () => 'space-a',
    sessionAdapter: {
      writeHeaders() {
        if (!token) throw sessionError();
        return { 'x-buildr-session': token };
      },
      async refreshSession() { token = 'recovered-session'; return true; },
    },
  });
  await client('/api/v1/tasks/task-a', { method: 'DELETE' });
  assert.equal(requests.length, 1, 'refresh happens before any write request is sent');
  assert.equal(requests[0].init.headers.get('x-buildr-session'), 'recovered-session');
});

test('read errors retain HTTP status and code so unavailable sources are distinguished from transient failures', async t => {
  let status = 404;
  t.mock.method(globalThis, 'fetch', async () => new Response(JSON.stringify({ error: { code: 'task_file_checkout_unavailable', message: '所选来源不可用' } }), { status }));
  const client = createApiClient({ getWorkspaceId: () => 'space-a', sessionAdapter: { writeHeaders() { throw Error('read must not acquire a write session'); } } });
  await assert.rejects(client('/api/v1/tasks/one/file-diff'), error => error.status === 404 && error.code === 'task_file_checkout_unavailable');
  status = 503;
  await assert.rejects(client('/api/v1/tasks/one/file-diff'), error => error.status === 503 && error.code === 'task_file_checkout_unavailable');
});

test('安装资源位置保持本机全局路径，技能打开仍使用当前工作空间及写会话', async t => {
  const requests=[];
  t.mock.method(globalThis,'fetch',async(url,init)=>{requests.push({url,init});return new Response('{"requested":true}',{status:200});});
  const client=createApiClient({getWorkspaceId:()=> 'space-a',sessionAdapter:{writeHeaders:()=>({'x-buildr-session':'token'})}});
  await client('/api/v1/installation/resources');
  await client('/api/v1/installation/resources/open',{method:'POST',body:'{"resourceSet":"set"}'});
  await client('/api/v1/agent-assets/skills/demo/open',{method:'POST',body:'{}'});
  assert.deepEqual(requests.map(r=>r.url),['/api/v1/installation/resources','/api/v1/installation/resources/open','/api/v1/workspaces/space-a/agent-assets/skills/demo/open']);
  assert.equal(requests[1].init.headers.get('x-buildr-session'),'token');assert.equal(requests[2].init.headers.get('x-buildr-session'),'token');
});

test('authenticated reads with an explicit old header refresh the actual retry instead of repeating the stale header',async t=>{
 const previous=globalThis.fetch;t.after(()=>{globalThis.fetch=previous;});let token='old',refreshes=0;const seen=[];
 globalThis.fetch=async(_url,init)=>{seen.push(init.headers.get('x-buildr-session'));return new Response(JSON.stringify(seen.length===1?{error:{code:'session_forbidden'}}:{ok:true}),{status:seen.length===1?403:200});};
 const api=createApiClient({getWorkspaceId:()=>null,sessionAdapter:{writeHeaders:()=>({'x-buildr-session':token}),refreshSession:async()=>{refreshes++;token='fresh';return true;}}});
 assert.deepEqual(await api('/api/v1/app/agent-service/pending-requests',{headers:{'x-buildr-session':'old'}}),{ok:true});assert.deepEqual(seen,['old','fresh']);assert.equal(refreshes,1);
});

test('cancelled session refresh cannot resend a restart request', async t => {
  const controller = new AbortController();
  let requests = 0;
  t.mock.method(globalThis, 'fetch', async () => {
    requests++;
    return new Response(JSON.stringify({ error: { code: 'session_forbidden' } }), { status: 403 });
  });
  const api = createApiClient({ getWorkspaceId: () => null, sessionAdapter: {
    writeHeaders: () => ({ 'x-buildr-session': 'old' }),
    refreshSession: async signal => { assert.equal(signal, controller.signal); controller.abort(); return true; },
  } });
  await assert.rejects(api('/api/v1/app/restart', { method: 'POST', body: '{}', signal: controller.signal }), error => error.name === 'AbortError');
  assert.equal(requests, 1);
});

test('internal HTTP error keeps a safe correlation reference without retrying mutation',async t=>{
 let calls=0;const requestId='11111111-2222-3333-4444-555555555555';
 t.mock.method(globalThis,'fetch',async()=>{calls++;return new Response(JSON.stringify({error:{code:'internal_error',message:'Buildr Web 处理请求失败。',details:{requestId}}}),{status:500});});
 const client=createApiClient({getWorkspaceId:()=>null,sessionAdapter:{writeHeaders:()=>({})}});
 await assert.rejects(client('/api/v1/app/agent-service/conversations/id/requests/q/reply',{method:'POST',body:'{}'}),error=>error.status===500&&error.message.includes(requestId));assert.equal(calls,1);
});

test('LocalSessionAdapter refreshes from root entry and synchronizes tokens across instances sharing one document', async t => {
  const meta = { content: 'token-1', getAttribute(name) { return name === 'content' ? this.content : null; }, setAttribute(name, value) { if (name === 'content') this.content = value; } };
  const doc = { querySelector(selector) { return selector === 'meta[name="buildr-session"]' ? meta : null; } };
  const previousWindow = globalThis.window;
  t.after(() => { if (previousWindow === undefined) delete globalThis.window; else globalThis.window = previousWindow; });
  globalThis.window = { location: { href: 'http://127.0.0.1:1234/workspaces/space-a/overview' } };

  let served = 'token-2';
  const fetchedUrls = [];
  t.mock.method(globalThis, 'fetch', async url => {
    fetchedUrls.push(url);
    return new Response(`<!doctype html><html><head><meta name="buildr-session" content="${served}" /></head></html>`, { status: 200 });
  });

  const primary = new LocalSessionAdapter(undefined, doc);
  const secondary = new LocalSessionAdapter(undefined, doc);
  assert.equal(await primary.refreshSession(), true);
  assert.deepEqual(fetchedUrls, ['http://127.0.0.1:1234/']);
  assert.equal(primary.writeHeaders()['x-buildr-session'], 'token-2');
  assert.equal(secondary.writeHeaders()['x-buildr-session'], 'token-2');

  served = 'token-3';
  assert.equal(await secondary.refreshSession(), true);
  assert.equal(primary.writeHeaders()['x-buildr-session'], 'token-3');
  assert.equal(secondary.writeHeaders()['x-buildr-session'], 'token-3');
});

test('V2 消息与回执跟随原助手，不受当前工作空间切换影响', async t => {
  const base = '/api/v1/agent-bot-v2/instances';
  const bot = `${base}/19e398dc-91bc-4775-95c9-31bf182ae8b4/assistant`;
  let current = 'space-a';
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    calls.push(url);
    assert.equal(init.headers.get('x-buildr-session'), 'session');
    return Response.json({});
  });
  const client = createApiClient({
    getWorkspaceId: () => current,
    sessionAdapter: { writeHeaders: () => ({ 'x-buildr-session': 'session' }) },
  });
  const read = { headers: { 'x-buildr-session': '' } };
  await client(base, read);
  await client(`${base}?alerts=1`, read);
  await client(`${bot}/messages`, { method: 'POST', body: '{}' });
  current = 'space-b';
  await client(`${bot}/receipt?id=original`, read);
  await client('/api/v1/tasks', read);
  assert.deepEqual(calls, [base, `${base}?alerts=1`, `${bot}/messages`, `${bot}/receipt?id=original`, '/api/v1/workspaces/space-b/tasks']);
});

test('formal task backlinks keep their application endpoint inside a workspace', async t => {
  const url = '/api/v1/development-workbench/formal-task-links?workspaceId=other&taskId=shared';
  t.mock.method(globalThis, 'fetch', async (resource, init) => {
    assert.equal(resource, url);
    assert.equal(init.headers.get('x-buildr-session'), 'session');
    return Response.json({ tasks: [] });
  });
  const client = createApiClient({
    getWorkspaceId: () => 'current',
    sessionAdapter: { writeHeaders: () => ({ 'x-buildr-session': 'session' }) },
  });
  assert.deepEqual(await client(url, { headers: { 'x-buildr-session': '' } }), { tasks: [] });
});

test('切换和空网关响应只重试读取，持续 30 秒合并提示，恢复后清除', async t=>{
  const {createApiClient: standalone}=await import('../../buildr-harness-web/src/http.ts');
  const adapter={sessionAdapter:{writeHeaders:()=>({'x-buildr-session':'private-token'})},getWorkspaceId:()=>null};
  const notices=new Set();let diagnostics='';
  const oldDocument=globalThis.document,oldStorage=Object.getOwnPropertyDescriptor(globalThis,'sessionStorage');
  globalThis.document={body:{append(item){notices.add(item)}},createElement(){return {style:{},setAttribute(){},remove(){notices.delete(this)}}}};
  Object.defineProperty(globalThis,'sessionStorage',{configurable:true,value:{getItem:()=>diagnostics||null,setItem:(_,v)=>diagnostics=v}});
  t.after(()=>{globalThis.document=oldDocument;if(oldStorage)Object.defineProperty(globalThis,'sessionStorage',oldStorage);else delete globalThis.sessionStorage;});
  t.mock.timers.enable({apis:['setTimeout']});
  let ready=false,calls=0;
  t.mock.method(globalThis,'fetch',async()=>{
    if(ready)return Response.json({ok:true});
    switch(++calls%4){case 0:throw TypeError('Failed to fetch');case 1:return Response.json({error:{code:'app_shutting_down'}},{status:503});default:return new Response(null,{status:calls%2?502:503});}
  });
  const responses=[createApiClient(adapter),standalone(adapter)].map(api=>api('/api/v1/development-workbench/tasks/private-data'));
  const flush=()=>new Promise(resolve=>setImmediate(resolve));await flush();
  for(const delay of [500,1000,2000,4000,5000,5000,5000,5000,2499]){t.mock.timers.tick(delay);await flush();}
  assert.equal(notices.size,0);assert.equal(calls,18);
  t.mock.timers.tick(1);await flush();assert.equal(notices.size,1);
  ready=true;t.mock.timers.tick(5000);assert.deepEqual(await Promise.all(responses),[{ok:true},{ok:true}]);
  assert.equal(notices.size,0);assert.doesNotMatch(diagnostics,/private|Failed to fetch/);assert.match(diagnostics,/restored/);
});
test('退出、审批、停止等写入和业务拒绝不按网络故障重放',async t=>{
  const api=createApiClient({sessionAdapter:{writeHeaders:()=>({})},getWorkspaceId:()=>null});let calls=0,status=502;
  t.mock.method(globalThis,'fetch',async()=>{calls++;return new Response(null,{status});});
  for(const path of ['stop','reply','restart','quit'])await assert.rejects(api('/api/v1/app/'+path,{method:'POST'}),{status:502});
  for(status of [403,409])await assert.rejects(api('/read'),{status});
  assert.equal(calls,6);
});

test('新实例就绪唤醒等待中的读取；主动退出取消退避且不再请求',async t=>{
  const {lifecycle,safeRead}=await import('../../buildr-harness-web/src/network.ts?isolated');
  let calls=0;
  const read=async()=>{if(++calls!==2)throw TypeError();return 'ready';};
  const first=safeRead(read);await new Promise(resolve=>setImmediate(resolve));
  lifecycle('restart');lifecycle('ready');assert.equal(await first,'ready');
  const next=safeRead(read);await new Promise(resolve=>setImmediate(resolve));
  lifecycle('quit');await assert.rejects(next,{name:'AbortError'});
  await assert.rejects(safeRead(read),{name:'AbortError'});assert.equal(calls,3);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, stat, readFile, mkdir, writeFile, chmod } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { createDevinModelProvider } from '../../src/model-access/providers/devin.ts';
import { createCodexModelProvider, codexBody } from '../../src/model-access/providers/codex.ts';
import { createDefaultModelProviders } from '../../src/model-access/providers/index.ts';
import { createCodexExecutor } from '../../src/executors/codex/index.ts';
import { createDeepSeekModelProvider } from '../../src/model-access/providers/deepseek.ts';
import { fields, allBytes, text, integer, stringField, bytesField, intField, connectFrame, splitFrames } from '../../src/model-access/providers/devin-codec.ts';
import { PrivateAccount } from '../../src/model-access/providers/private-account.ts';
import type { ModelProviderRuntime, ProviderInferenceInput } from '../../src/model-access/contracts.ts';
import type { LoginObservation } from '../../src/contracts.ts';
import { translateRequest, translateResponse } from '../../src/model-access/protocols.ts';

const sourceContext = { accountId: 'account', agentId: 'dsh', conversationId: 'one', runId: 'run', requestId: 'request' };
const input = (body: Record<string, unknown>, modelId = 'test', signal = new AbortController().signal): ProviderInferenceInput => ({ body, modelId, signal, context: sourceContext });
const opaque = { encode(value: Record<string, unknown>) { return 'buildr-v1.' + Buffer.from(JSON.stringify(value)).toString('base64url'); }, decode(value: string) { return JSON.parse(Buffer.from(value.slice(10), 'base64url').toString('utf8')) as Record<string, unknown>; } };
function modelFixture(): Buffer {
  return Buffer.concat(['low', 'high'].map((effort, index) => bytesField(1, Buffer.concat([stringField(1, `Test ${effort}`), intField(5, 1), stringField(22, `test-${effort}`), bytesField(23, Buffer.concat([intField(4, 16000), intField(13, 4000), stringField(23, 'test')])), ...(index === 1 ? [intField(31, 1)] : [])]))));
}
function statusFixture(): Buffer {
  const plan = Buffer.concat([stringField(2, 'Pro'), bytesField(33, intField(2, 1))]);
  return Buffer.concat([bytesField(1, Buffer.concat([stringField(7, 'test@example.invalid'), bytesField(13, Buffer.concat([bytesField(1, plan), intField(14, 80), intField(15, 60), intField(18, 1800000000)]))])), bytesField(2, plan)]);
}
function responseFrames(chunks: Buffer[], trailer = '{}'): Buffer { return Buffer.concat([...chunks.map(value => connectFrame(value)), connectFrame(Buffer.from(trailer), true, false)]); }
async function login(runtime: ModelProviderRuntime, provider: 'devin' | 'codex' = 'devin'): Promise<LoginObservation[]> {
  const observations: LoginObservation[] = []; let waiting!: (url: string) => void;
  const urlPromise = new Promise<string>(resolve => { waiting = resolve; });
  const pending = runtime.beginLogin(value => { observations.push(value); if (value.state === 'waiting-browser' && value.url) waiting(value.url); });
  const authorization = new URL(await urlPromise), challenge = authorization.searchParams.get('code_challenge'); assert.equal(challenge?.length, 43);
  assert.equal(authorization.hostname, provider === 'devin' ? 'app.devin.ai' : 'auth.openai.com');
  const callback = new URL(authorization.searchParams.get('redirect_uri')!); callback.hostname = '127.0.0.1';
  callback.search = new URLSearchParams({ code: 'test-authorization-code', state: authorization.searchParams.get('state')! }).toString();
  const invalid = new URL(callback); invalid.searchParams.set('state', 'wrong'); assert.equal((await fetch(invalid)).status, 400);
  assert.equal((await fetch(callback)).status, 200); await pending; assert.equal(observations.at(-1)?.state, 'completed'); return observations;
}
async function devinFixture(t: test.TestContext, chat: (init: RequestInit) => Response | Promise<Response>) {
  const root = await mkdtemp(join(tmpdir(), 'buildr-devin-source-')); let exchanges = 0;
  const mock: typeof fetch = async (url, init = {}) => {
    const target = String(url);
    if (target === 'https://api.devin.ai/auth/cli/token') {
      const body = JSON.parse(String(init.body)); assert.equal(body.code, 'test-authorization-code'); assert.equal(body.code_verifier.length, 43); exchanges++; return Response.json({ token: 'private-test-token' });
    }
    if (target.endsWith('/GetCliModelConfigs')) return new Response(new Uint8Array(modelFixture()));
    if (target.endsWith('/GetUserStatus')) return new Response(new Uint8Array(statusFixture()));
    if (target.endsWith('/GetChatMessage')) return chat(init);
    throw new Error('unexpected_test_network');
  };
  const runtime = await createDevinModelProvider({ fetch: mock, callbackPort: 0 }).open({ accountId: 'account', configRoot: root, environment: {} });
  t.after(async () => { await runtime.close(); await rm(root, { recursive: true, force: true }); });
  assert.equal((await runtime.inspect()).status, 'not-authenticated'); await login(runtime); assert.equal(exchanges, 1);
  return { runtime, root };
}

test('Devin login uses real PKCE callback; dynamic catalog and observed quota never expose credentials', { timeout: 10000 }, async t => {
  const { runtime, root } = await devinFixture(t, () => { throw new Error('must not infer'); });
  const view = await runtime.inspect(); assert.equal(view.status, 'ready'); assert.equal(view.models.length, 1);
  assert.deepEqual(view.models[0]?.reasoningEfforts?.map(value => value.id), ['low', 'high']); assert.equal(view.models[0]?.defaultReasoningEffort, 'high');
  assert.deepEqual(view.quota?.windows?.map(window=>window.remainingPercent),[80,60]);assert.equal(view.quota?.planLabel,'Pro');assert.equal(view.quota?.remainingPercent, 60); assert.equal(view.quota?.resetsAt, '2027-01-15T08:00:00.000Z'); assert.ok(!JSON.stringify(view).includes('private-test-token'));
  if (process.platform !== 'win32') assert.equal((await stat(join(root, 'model-credential.json'))).mode & 0o777, 0o600);
});

test('Devin maps images, thinking, tool schemas/results and isolated conversation identity to protobuf', { timeout: 10000 }, async t => {
  const requests: Buffer[] = [];
  const { runtime } = await devinFixture(t, init => {
    const frame = splitFrames(new Uint8Array(init.body as Uint8Array)).frames[0]!; requests.push(frame.payload);
    const tool = Buffer.concat([stringField(1, 'call-one'), stringField(2, 'read_file'), stringField(3, '{"path":')]);
    const toolTail = Buffer.concat([stringField(1, 'call-one'), stringField(3, '{"path":"a.ts"}')]);
    const deltas = [stringField(9, 'checking'), bytesField(6, tool), bytesField(6, toolTail), intField(5, 10)];
    return new Response(new Uint8Array(responseFrames(deltas)));
  });
  const body = { messages: [{ role: 'system', content: 'instructions' }, { role: 'user', content: [{ type: 'text', text: 'inspect' }, { type: 'image_url', image_url: { url: 'data:image/png;base64,aGVsbG8=' } }] }, { role: 'assistant', content: null, reasoning_content: 'prior thought', reasoning_signature: Buffer.from([0, 255]).toString('base64'), tool_calls: [{ id: 'previous', type: 'function', function: { name: 'read_file', arguments: '{"path":"old"}' } }] }, { role: 'tool', tool_call_id: 'previous', content: 'prior result' }], tools: [{ type: 'function', function: { name: 'read_file', parameters: { type: 'object', properties: { path: { type: 'string' } } } } }], reasoning_effort: 'low' };
  const result = await (await runtime.infer(input(body))).json();
  assert.equal(result.choices[0].finish_reason, 'tool_calls'); assert.equal(result.choices[0].message.tool_calls[0].function.arguments, '{"path":"a.ts"}'); assert.equal(result.choices[0].message.reasoning_content, 'checking');
  const request = fields(requests[0]!); assert.equal(text(request, 21), 'test-low'); assert.equal(text(request, 2), 'instructions');
  const prompts = allBytes(request, 3).map(fields); assert.equal(prompts.length, 3); assert.equal(integer(prompts[0]!, 2), 1);
  const image = fields(allBytes(prompts[0]!, 10)[0]!); assert.equal(text(image, 1), 'aGVsbG8=');
  assert.deepEqual(allBytes(prompts[1]!, 12)[0], Buffer.from([0, 255])); assert.equal(text(prompts[2]!, 7), 'previous');
  const tool = fields(allBytes(request, 10)[0]!); assert.equal(text(tool, 1), 'read_file'); assert.deepEqual(JSON.parse(text(tool, 3)!), body.tools[0]!.function.parameters);
  const other = input(body); other.context = { ...sourceContext, conversationId: 'two' }; await (await runtime.infer(other)).json();
  assert.notEqual(text(request, 16), text(fields(requests[1]!), 16));
});

test('Devin streaming converts cumulative tool parameters to deltas and fails truncated or error trailers', { timeout: 10000 }, async t => {
  let mode: 'ok' | 'truncated' | 'error' = 'ok';
  const { runtime } = await devinFixture(t, () => {
    const chunks = [stringField(9, 'thinking'), bytesField(10, Buffer.from([0, 255])), bytesField(10, Buffer.from([128, 1])), bytesField(6, Buffer.concat([stringField(1, 'call'), stringField(2, 'tool'), stringField(3, '{"x":')])), bytesField(6, Buffer.concat([stringField(1, 'call'), stringField(3, '{"x":1}')])), intField(5, 10)];
    const bytes = mode === 'truncated' ? connectFrame(chunks[0]!) : responseFrames(chunks, mode === 'error' ? '{"error":{"code":"resource_exhausted","message":"quota"}}' : '{}');
    return new Response(new Uint8Array(bytes));
  });
  const body = { messages: [{ role: 'user', content: 'test' }], stream: true };
  const stream = await (await runtime.infer(input(body))).text(); const events = stream.split('\n\n').filter(value => value.startsWith('data: {')).map(value => JSON.parse(value.slice(6)));
  const args = events.flatMap(event => event.choices[0].delta.tool_calls ?? []).map(call => call.function.arguments ?? '').join(''); assert.equal(args, '{"x":1}'); assert.ok(stream.includes('[DONE]'));
  const signatures = events.flatMap(event => event.choices[0].delta.reasoning_signature ?? []); assert.deepEqual(signatures, [Buffer.from([0, 255, 128, 1]).toString('base64')]);
  assert.ok(events.findIndex(event => event.choices[0].delta.reasoning_signature) < events.findIndex(event => event.choices[0].delta.tool_calls));
  mode = 'truncated'; await assert.rejects(() => runtime.infer(input({ ...body, stream: false })).then(response => response.json()), /stream_truncated/);
  mode = 'error'; await assert.rejects(() => runtime.infer(input({ ...body, stream: false })).then(response => response.json()), error => (error as {code?:string}).code === 'model_devin_stream_failed' && /resource_exhausted: quota/.test((error as Error).message));
});

test('Devin rejects before opening a response stream when only metadata precedes a permanent denial', {timeout:10000},async t=>{
  let message='Unable to process request due to an MCP configuration issue.';
  const {runtime}=await devinFixture(t,()=>new Response(new Uint8Array(responseFrames([Buffer.alloc(0)],JSON.stringify({error:{code:'permission_denied',message}})))));
  const infer=()=>runtime.infer(input({messages:[{role:'user',content:'inspect'}],stream:true}));
  await assert.rejects(infer,error=>(error as {status?:number}).status===400&&/permission_denied.*MCP configuration/.test((error as Error).message));
  message='Your request was blocked by our content policy.';
  await assert.rejects(infer,{status:400,code:'model_devin_request_rejected'});
  message='This account is not allowed to use the model.';
  await assert.rejects(infer,{status:403,code:'model_devin_stream_failed'});
});

test('Devin tool continuation failure keeps partial output, upstream code and stage across Responses streaming', { timeout: 10000 }, async t => {
  let calls = 0;
  const { runtime } = await devinFixture(t, () => {
    calls++;
    return new Response(new Uint8Array(calls === 1 ? responseFrames([
      bytesField(6, Buffer.concat([stringField(1, 'read-call'), stringField(2, 'read_file'), stringField(3, '{}')])), intField(5, 10),
    ]) : responseFrames([stringField(3, 'partial answer')], JSON.stringify({error:{code:'permission_denied',message:'Unable to process request due to an MCP configuration issue. private-test-token Authorization: Bearer secret-value'}}))));
  });
  const request = {model:'consumer-route',input:[{role:'user',content:'inspect'}],tools:[{type:'function',name:'read_file',parameters:{type:'object'}}]};
  const first = await runtime.infer(input(translateRequest(request,'responses','chat-completions',opaque)));
  const result = await (await translateResponse(first,'chat-completions','responses',{model:'consumer-route',stream:false,request,opaque,signal:new AbortController().signal})).json();
  const next = {...request,stream:true,input:[...request.input,...result.output,{type:'function_call_output',call_id:'read-call',output:'file result'}]};
  const response = await runtime.infer(input(translateRequest(next,'responses','chat-completions',opaque)));
  const stream = await (await translateResponse(response,'chat-completions','responses',{model:'consumer-route',stream:true,request:next,opaque,signal:new AbortController().signal})).text();
  assert.match(stream,/partial answer/); assert.match(stream,/response.failed/); assert.match(stream,/model_devin_stream_failed/);
  assert.match(stream,/permission_denied/); assert.match(stream,/MCP configuration issue/); assert.match(stream,/工具结果接续/);
  assert.ok(!stream.includes('response.completed')); assert.ok(!stream.includes('private-test-token')); assert.ok(!stream.includes('secret-value'));
  assert.equal(calls,2,'failure must not replay the tool continuation');
});

test('Devin caller cancellation aborts the real fetch signal and prevents completed output', { timeout: 10000 }, async t => {
  let aborted = false;
  const { runtime } = await devinFixture(t, init => new Response(new ReadableStream({ start(controller) { controller.enqueue(new Uint8Array(connectFrame(stringField(3, 'hello')))); init.signal!.addEventListener('abort', () => { aborted = true; controller.error(new Error('upstream_aborted')); }); } })));
  const controller = new AbortController(); const response = await runtime.infer(input({ messages: [{ role: 'user', content: 'test' }], stream: true }, 'test', controller.signal));
  const reader = response.body!.getReader(); assert.equal((await reader.read()).done, false); controller.abort();
  await assert.rejects(async () => { while (!(await reader.read()).done) {} }); assert.equal(aborted, true);
});

test('private account compare-and-set preserves a newer login instead of stale refresh overwrite', async t => {
  const root = await mkdtemp(join(tmpdir(), 'buildr-account-vault-')); t.after(() => rm(root, { recursive: true, force: true }));
  const account = new PrivateAccount(root); const first = await account.save({ accessToken: 'first' });
  const next = await account.save({ accessToken: 'new-login' }, first.revision);
  await assert.rejects(() => account.save({ accessToken: 'stale-refresh' }, first.revision), /credential_changed/);
  assert.equal((await account.read())?.revision, next.revision); assert.ok((await readFile(join(root, 'model-credential.json'), 'utf8')).includes('new-login'));
});

test('Codex explicit login, dynamic catalog and Responses negotiation work without desktop credentials', { timeout: 10000 }, async t => {
  const root = await mkdtemp(join(tmpdir(), 'buildr-codex-source-')); const requests: Record<string, unknown>[] = [];
  const claims = Buffer.from(JSON.stringify({ 'https://api.openai.com/auth': { chatgpt_account_id: 'upstream-account' } })).toString('base64url');
  const mock: typeof fetch = async (url, init = {}) => {
    const target = String(url);
    if (target.endsWith('/oauth/token')) { const params = new URLSearchParams(String(init.body)); assert.equal(params.get('code'), 'test-authorization-code'); assert.equal(createHash('sha256').update(params.get('code_verifier')!).digest('base64url').length, 43); return Response.json({ access_token: 'private-codex-token', refresh_token: 'private-refresh', id_token: `header.${claims}.signature`, expires_in: 3600 }); }
    if (target.includes('/codex/models')) return Response.json({ models: [{ slug: 'gpt-test', display_name: 'GPT Test', context_window: 100000, max_context_window:1000000, input_modalities: ['text', 'image'], supported_reasoning_levels: [{ effort: 'high', description: 'High' }] }] });
    if (target.endsWith('/wham/usage')) return Response.json({ rate_limit: { primary_window: { used_percent: 25 } } });
    if (target.endsWith('/codex/responses')) { assert.equal(new Headers(init.headers).get('chatgpt-account-id'), 'upstream-account'); requests.push(JSON.parse(String(init.body))); return new Response('event: response.completed\ndata: {"type":"response.completed","response":{"id":"resp","status":"completed","output":[{"type":"message","content":[{"type":"output_text","text":"ok"}]}]}}\n\n', { headers: { 'content-type': 'text/event-stream' } }); }
    throw new Error('unexpected_test_network');
  };
  const runtime = await createCodexModelProvider({ fetch: mock, callbackPort: 0 }).open({ accountId: 'account', configRoot: root, environment: {} });
  t.after(async () => { await runtime.close(); await rm(root, { recursive: true, force: true }); });
  await login(runtime, 'codex'); const view = await runtime.inspect(); assert.equal(view.quota?.remainingPercent, 75);assert.equal(view.models[0]?.contextWindow,100000);assert.equal(view.models[0]?.reportedContextWindow,1000000); assert.equal(view.models[0]?.maxOutputTokens, undefined);
  const translated = translateRequest({ system: 'system', messages: [{ role: 'user', content: 'hello' }], max_tokens: 4096, tools: [{ name: 'read_file', input_schema: { type: 'object' } }], tool_choice: { type: 'auto' } }, 'anthropic-messages', 'responses', opaque);
  const result = await (await runtime.infer(input(translated, 'gpt-test'))).json();
  assert.equal(result.status, 'completed'); assert.equal(requests[0]!.instructions, 'system'); assert.equal(requests[0]!.max_output_tokens, undefined); assert.equal(requests[0]!.store, false); assert.equal(requests[0]!.stream, true);
  assert.deepEqual(requests[0]!.tools, [{ type: 'function', name: 'read_file', description: undefined, parameters: { type: 'object' } }].map(value => JSON.parse(JSON.stringify(value))));
  assert.ok(!JSON.stringify(view).includes('private-codex-token'));
});

test('Codex exposes only reported speed tiers, keeps reasoning and sends priority then clears standard',async t=>{
  const root=await mkdtemp(join(tmpdir(),'buildr-codex-tiers-'));
  const sent:Record<string,unknown>[]=[];
  const runtime=await createCodexModelProvider({owner:{
    inspect:async()=>({status:'ready'}),identity:async()=> 'fixture',
    request:async(path,init={})=>{
      if(path.includes('/codex/models'))return Response.json({models:[
        {slug:'sol',supported_reasoning_levels:[{effort:'high'}],default_reasoning_level:'high',additional_speed_tiers:['fast'],service_tiers:[{id:'priority',name:'Fast',description:'increased usage'}]},
        {slug:'legacy',additional_speed_tiers:['fast']},
        {slug:'plain'},
      ]});
      if(path==='/wham/usage')return Response.json({});
      assert.equal(path,'/codex/responses');sent.push(JSON.parse(String(init.body)));
      return new Response('data: {"type":"response.completed","response":{"status":"completed","output":[]}}\n\n',{headers:{'content-type':'text/event-stream'}});
    }
  }}).open({accountId:'native-codex',configRoot:root,environment:{}});
  t.after(async()=>{await runtime.close();await rm(root,{recursive:true,force:true});});
  const view=await runtime.inspect(),sol=view.models.find(model=>model.id==='sol')!;
  assert.deepEqual(sol.serviceTiers?.map(tier=>tier.id),['default','priority']);
  assert.equal(sol.defaultServiceTier,'default');
  assert.deepEqual(sol.serviceTiers?.[1].reasoningEfforts,[{id:'high',label:'high'}]);
  assert.equal(sol.serviceTiers?.[1].defaultReasoningEffort,'high');
  assert.equal(view.models.find(model=>model.id==='plain')?.serviceTiers,undefined);
  assert.deepEqual(view.models.find(model=>model.id==='legacy')?.serviceTiers?.map(tier=>tier.id),['default','priority']);
  for(const tier of ['priority','default']){
    const response=await runtime.infer(input({input:'work',stream:true,service_tier:tier,reasoning:{effort:'high'}},'sol'));
    assert.equal(response.status,200);await response.text();
  }
  assert.equal(sent[0].service_tier,'priority');assert.equal(sent[1].service_tier,undefined);
  assert.deepEqual(sent[0].reasoning,{effort:'high'});
  assert.equal((await runtime.infer(input({input:'work',service_tier:'priority'},'plain'))).status,400);
  assert.equal(sent.length,2,'unsupported model is rejected before inference');
  assert.equal(sent[0].prompt_cache_key,undefined);
  const cached=input({input:[{role:'user',content:[{type:'input_text',text:'prior\n\nwork'},{type:'input_image',image_url:'fixture'}]}],stream:true},'sol');
  await (await runtime.infer({...cached, context:{...cached.context,promptCacheKey:'a'.repeat(32)}})).text();
  assert.equal(sent[2].prompt_cache_key,'a'.repeat(32));
  assert.deepEqual(sent[2].input,[{role:'user',content:[{type:'input_text',text:'prior'}]},{role:'user',content:[{type:'input_text',text:'work'},{type:'input_image',image_url:'fixture'}]}]);
  const context={...cached.context,conversationId:'restricted:fixture',promptCacheKey:'b'.repeat(32)};
  await (await runtime.infer({...cached,context})).text();
  assert.equal(sent[3].prompt_cache_key,context.promptCacheKey);
  assert.deepEqual(sent[3].input,cached.body.input);
});

test('native Codex headerless Responses streams complete a Chat tool loop through the real translators', async t => {
  const root = await mkdtemp(join(tmpdir(), 'buildr-codex-owner-stream-')), requests: Record<string, unknown>[] = [];
  const runtime = await createCodexModelProvider({ owner: {
    async inspect() { return { status: 'ready' }; }, async identity() { return 'native-codex-fixture'; },
    async request(path, init = {}) {
      if (path.startsWith('/codex/models')) return Response.json({ models: [{ slug: 'gpt-test' }] });
      if (path === '/wham/usage') return Response.json({});
      assert.equal(path, '/codex/responses'); const body = JSON.parse(String(init.body)); requests.push(body); assert.equal(body.stream, true);
      const call = { id: 'fc-read', type: 'function_call', call_id: 'call-read', name: 'read_file', arguments: '{"path":"a.ts"}' };
      const output = requests.length === 1 ? [call] : [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'file checked' }] }];
      const events = requests.length === 1 ? [{ type: 'response.output_item.added', output_index: 0, item: { ...call, arguments: '' } }, { type: 'response.function_call_arguments.delta', item_id: call.id, output_index: 0, delta: call.arguments }] : [{ type: 'response.output_text.delta', output_index: 0, delta: 'file checked' }];
      const bytes = new TextEncoder().encode([...events, { type: 'response.completed', response: { id: 'response-' + requests.length, status: 'completed', output } }].map(event => 'data: ' + JSON.stringify(event) + '\n\n').join(''));
      const response = new Response(new ReadableStream<Uint8Array>({ start(controller) { controller.enqueue(bytes.slice(0, 19)); controller.enqueue(bytes.slice(19)); controller.close(); } }));
      assert.equal(response.headers.get('content-type'), null, 'the owner fixture must reproduce a missing header, not string Response text/plain');
      return response;
    },
  } }).open({ accountId: 'account', configRoot: root, environment: {} });
  t.after(async () => { await runtime.close(); await rm(root, { recursive: true, force: true }); });
  const request = { model: 'consumer-route', stream: true, messages: [{ role: 'user', content: 'inspect file' }], tools: [{ type: 'function', function: { name: 'read_file', parameters: { type: 'object' } } }] };
  const consume = async (body: Record<string, unknown>, stream = false) => {
    const response = await runtime.infer(input(translateRequest(body, 'chat-completions', 'responses', opaque), 'gpt-test'));
    return translateResponse(response, 'responses', 'chat-completions', { model: 'consumer-route', stream, request: body, opaque, signal: new AbortController().signal });
  };
  const first = await (await consume(request)).json(), message = first.choices[0].message;
  assert.deepEqual(message.tool_calls, [{ id: 'call-read', type: 'function', function: { name: 'read_file', arguments: '{"path":"a.ts"}' } }]);
  assert.equal(first.choices[0].finish_reason, 'tool_calls');
  const final = await (await consume({ ...request, messages: [...request.messages, message, { role: 'tool', tool_call_id: 'call-read', content: 'actual fixture file result' }] }, true)).text();
  const events = final.split('\n\n').filter(frame => frame.startsWith('data: {')).map(frame => JSON.parse(frame.slice(6)));
  assert.equal(events.map(event => event.choices[0].delta.content ?? '').join(''), 'file checked');
  assert.equal(events.at(-1).choices[0].finish_reason, 'stop'); assert.match(final, /\[DONE\]/);
  assert.ok((requests[1].input as Record<string, unknown>[]).some(item => item.type === 'function_call_output' && item.call_id === 'call-read' && item.output === 'actual fixture file result'));
  assert.equal(requests.length, 2);
});

test('native Codex stream header normalization preserves bytes, declared headers, cancellation and HTTP failures', async t => {
  const root = await mkdtemp(join(tmpdir(), 'buildr-codex-owner-stream-boundaries-'));
  const bytes = new TextEncoder().encode('event: response.completed\r\ndata: {"type":"response.completed","response":{"status":"completed","output":[]}}\r\n\r\n');
  let mode: 'headerless' | 'declared' | 'cancel' | 'error' = 'headerless', cancelled = false, failedBodyCancelled = false;
  const runtime = await createCodexModelProvider({ owner: {
    async inspect() { return { status: 'ready' }; }, async identity() { return 'native-codex-fixture'; },
    async request(path) {
      if (path.startsWith('/codex/models')) return Response.json({ models: [{ slug: 'gpt-test' }] });
      if (path === '/wham/usage') return Response.json({});
      assert.equal(path, '/codex/responses');
      if (mode === 'error') return new Response(new ReadableStream({ cancel() { failedBodyCancelled = true; } }), { status: 429 });
      return new Response(new ReadableStream<Uint8Array>({ start(controller) { controller.enqueue(bytes); if (mode !== 'cancel') controller.close(); }, cancel() { cancelled = true; } }), { headers: { 'x-owner-header': 'preserved', ...(mode === 'declared' ? { 'content-type': 'text/event-stream; charset=utf-8' } : {}) } });
    },
  } }).open({ accountId: 'account', configRoot: root, environment: {} });
  t.after(async () => { await runtime.close(); await rm(root, { recursive: true, force: true }); });
  const infer = () => runtime.infer(input({ input: 'test', stream: true }, 'gpt-test'));
  const normalized = await infer(); assert.equal(normalized.headers.get('content-type'), 'text/event-stream'); assert.equal(normalized.headers.get('x-owner-header'), 'preserved');
  assert.deepEqual(new Uint8Array(await normalized.arrayBuffer()), bytes);
  mode = 'declared'; const declared = await infer(); assert.equal(declared.headers.get('content-type'), 'text/event-stream; charset=utf-8'); assert.deepEqual(new Uint8Array(await declared.arrayBuffer()), bytes);
  mode = 'cancel'; const ongoing = await infer(), reader = ongoing.body!.getReader(); await reader.read(); await reader.cancel(); assert.equal(cancelled, true);
  mode = 'error'; const failure = await infer(); assert.equal(failure.status, 429); assert.match(failure.headers.get('content-type')!, /application\/json/); assert.deepEqual(await failure.json(), { error: { code: 'model_codex_upstream_failed' } }); assert.equal(failedBodyCancelled, true);
});

test('Codex Responses consumer completes a two-turn Devin tool loop through the real protocol translators', { timeout: 10000 }, async t => {
  const captured: Buffer[] = [];
  const { runtime } = await devinFixture(t, init => {
    captured.push(splitFrames(new Uint8Array(init.body as Uint8Array)).frames[0]!.payload);
    return new Response(new Uint8Array(responseFrames(captured.length === 1 ? [bytesField(6, Buffer.concat([stringField(1, 'read-call'), stringField(2, 'read_file'), stringField(3, '{"path":"a.ts"}')])), intField(5, 10)] : [stringField(3, 'done'), intField(5, 1)])));
  });
  const request = { model: 'consumer-route', input: [{ role: 'user', content: 'inspect file' }], tools: [{ type: 'function', name: 'read_file', parameters: { type: 'object', properties: { path: { type: 'string' } } } }] };
  const body = translateRequest(request, 'responses', 'chat-completions', opaque);
  const first = await runtime.infer(input(body));
  const exposed = await (await translateResponse(first, 'chat-completions', 'responses', { model: 'consumer-route', stream: false, request, opaque, signal: new AbortController().signal })).json();
  const call = exposed.output.find((value: Record<string, unknown>) => value.type === 'function_call'); assert.equal(call.call_id, 'read-call'); assert.equal(call.name, 'read_file');
  const next = { ...request, input: [...request.input, ...exposed.output, { type: 'function_call_output', call_id: call.call_id, output: 'file contents' }] };
  const secondInput = input(translateRequest(next, 'responses', 'chat-completions', opaque)); secondInput.context = { ...sourceContext, requestId: 'request-two' };
  const second = await runtime.infer(secondInput);
  const final = await (await translateResponse(second, 'chat-completions', 'responses', { model: 'consumer-route', stream: false, request: next, opaque, signal: new AbortController().signal })).json();
  assert.equal(final.output[0].content[0].text, 'done');
  const prompts = allBytes(fields(captured[1]!), 3).map(fields), result = prompts.find(value => integer(value, 2) === 4)!;
  assert.equal(text(result, 7), 'read-call'); assert.equal(text(result, 3), 'file contents'); assert.equal(text(fields(captured[0]!), 16), text(fields(captured[1]!), 16)); assert.notEqual(text(fields(captured[0]!), 22), text(fields(captured[1]!), 22));
});

test('Devin usage reports cache-read and cache-write tokens inside OpenAI prompt_tokens', { timeout: 10000 }, async t => {
  const usage = bytesField(7, Buffer.concat([intField(2, 23), intField(3, 37), intField(4, 5), intField(5, 448)]));
  const { runtime } = await devinFixture(t, () => new Response(new Uint8Array(responseFrames([Buffer.concat([stringField(3, 'ok'), usage, intField(5, 2)])]))));
  const result = await (await runtime.infer(input({ messages: [{ role: 'user', content: 'hi' }], stream: false }, 'test'))).json() as { usage: Record<string, unknown> };
  assert.deepEqual(result.usage, { prompt_tokens: 476, completion_tokens: 37, total_tokens: 513, prompt_tokens_details: { cached_tokens: 448 }, prompt_cache_write_tokens: 5 });
});

test('DeepSeek source delegates native login and raw inference to its sole owner', async () => {
  const requests: Array<{ url: string; init: RequestInit }> = []; let closed = false, logged = false;
  const runtime = await createDeepSeekModelProvider({ ownerFactory: () => ({
    async inspect() { return { status: logged ? 'ready' : 'not-authenticated', label: 'DeepSeek account' }; },
    async beginLogin(update) { update({ state: 'waiting-browser', url: 'https://accounts.deepseek.com/login' }); logged = true; update({ state: 'completed' }); }, async cancelLogin() {},
    async request(url, init = {}) { requests.push({ url, init }); return url.endsWith('/models') ? Response.json({ data: [{ id: 'deepseek-test', name: 'DeepSeek test', effort: {supported_levels:['low','high','max'],default_level:'high'}, api_capabilities: { anthropic_messages: {} }, context_window: 100000, max_output_tokens: 5000, input_modalities: ['text', 'image'] }] }) : Response.json({ type: 'message', content: [{ type: 'text', text: 'ok' }] }); }, async close() { closed = true; },
  }) }).open({ accountId: 'account', configRoot: '/unused-private-test-profile', environment: {} });
  const events: LoginObservation[] = []; await runtime.beginLogin(value => events.push(value)); assert.equal(events.at(-1)?.state, 'completed');
  const view = await runtime.inspect(); assert.equal(view.quota?.available, false); assert.equal(view.models[0]?.images, true); assert.deepEqual(view.models[0]?.reasoningEfforts?.map(effort=>effort.id),['low','high','max']); assert.equal(view.models[0]?.defaultReasoningEffort,'high');
  const body = { messages: [{ role: 'user', content: 'test' }], max_tokens: 100 }; await runtime.infer(input(body, 'deepseek-test'));
  assert.equal(requests.at(-1)?.url, 'https://api.deepseek.com/anthropic/v1/messages'); assert.deepEqual(JSON.parse(String(requests.at(-1)?.init.body)), { ...body, model: 'deepseek-test' });
  assert.equal(new Headers(requests.at(-1)?.init.headers).has('x-dsh-auth-token'), false); await runtime.close(); assert.equal(closed, true);
});

test('createDefaultModelProviders and CodexRuntime upgrade subscription catalog client_version from prepared and bound versions', { timeout: 15000 }, async t => {
  const root = await mkdtemp(join(tmpdir(), 'buildr-codex-client-version-integration-'));
  const binDir = join(root, 'bin');
  const codexScript = join(binDir, 'codex');
  await mkdir(binDir, { recursive: true });
  await writeFile(codexScript, `#!/usr/bin/env node
import { createInterface } from 'node:readline';
if (process.argv.includes('--version')) { console.log('codex 0.173.0'); process.exit(0); }
const rl = createInterface({ input: process.stdin });
const reply = (id, result) => process.stdout.write(JSON.stringify({ id, result }) + '\\n');
rl.on('line', line => {
  const msg = JSON.parse(line);
  if (msg.method === 'initialize') { reply(msg.id, { userAgent: 'fixture' }); return; }
  if (msg.method === 'initialized') return;
  if (msg.method === 'getAuthStatus') { reply(msg.id, { authToken: 'fixture-codex-token' }); return; }
  reply(msg.id, {});
});
`);
  await chmod(codexScript, 0o755);

  const codexConfigRoot = join(root, 'runtime-config');
  await mkdir(join(codexConfigRoot, 'codex-home'), { recursive: true });
  await writeFile(join(codexConfigRoot, 'codex-home', 'auth.json'), JSON.stringify({ tokens: { account_id: 'acct-integration' } }));

  const codexRuntime = await createCodexExecutor().open({
    connectionId: 'codex',
    configRoot: codexConfigRoot,
    executable: codexScript,
    environment: { PATH: process.env.PATH ?? '' },
  });
  t.after(async () => { await codexRuntime.close(); await rm(root, { recursive: true, force: true }); });

  const requestedUrls: Array<{ url: string; userAgent: string | null }> = [];
  t.mock.method(globalThis, 'fetch', async (url: unknown, init: RequestInit = {}) => {
    requestedUrls.push({ url: String(url), userAgent: new Headers(init.headers).get('user-agent') });
    if (String(url).includes('/codex/models')) return Response.json({ models: [{ slug: 'gpt-6.2-astra', display_name: 'GPT-6.2-Astra' }] });
    if (String(url).endsWith('/wham/usage')) return Response.json({});
    throw new Error('unexpected_test_network');
  });

  await assert.rejects(() => codexRuntime.requestModel!('/codex/models?client_version=0.163.0&extra=1'), /codex_model_target_invalid/);
  await assert.rejects(() => codexRuntime.requestModel!('/codex/models?client_version=1.0.0'), /codex_model_target_invalid/);
  await assert.rejects(() => codexRuntime.requestModel!('/codex/other'), /codex_model_target_invalid/);

  const upgradedResponse = await codexRuntime.requestModel!('/codex/models?client_version=0.163.0');
  assert.equal(upgradedResponse.status, 200);
  assert.equal(requestedUrls.at(-1)?.url, 'https://chatgpt.com/backend-api/codex/models?client_version=0.173.0');
  assert.equal(requestedUrls.at(-1)?.userAgent, 'codex_cli_rs/0.173.0');

  const requestedPaths: string[] = [];
  const providers = createDefaultModelProviders({
    connections: {
      descriptor: id => id === 'codex' ? { id } : undefined,
      get: () => ({ id: 'codex', provider: 'codex', label: 'Codex', revision: 'rev', status: 'ready', enabled: true, models: [], capabilities: { text: true, images: true, approval: true, questions: true, stop: true, resume: true, maxInputBytes: 1000 } }),
      bindingData: id => id === 'codex' ? { observedVersion: '0.171.0' } : undefined,
      useProgram: async (_id, work) => work(),
      runtime: async () => ({
        bindingIdentity: 'codex-fixture',
        capabilities: { text: true, images: true, approval: true, questions: true, stop: true, resume: true, maxInputBytes: 1000 },
        inspectAccount: async () => ({ status: 'ready' as const }),
        models: async () => [],
        modelIdentity: async () => 'codex:acct-default',
        requestModel: async path => {
          requestedPaths.push(path);
          if (path.startsWith('/codex/models')) return Response.json({ models: [{ slug: 'gpt-6.2-sol' }] });
          return Response.json({});
        },
        beginLogin: async () => {},
        cancelLogin: async () => {},
        createContext: async () => ({ id: 'c' }),
        resumeContext: async () => {},
        readHistory: async () => [],
        send: async () => {},
        observe: async () => ({ status: 'idle' as const, tools: [] }),
        reply: async () => {},
        stop: async () => ({ status: 'stopped' as const, tools: [] }),
        close: async () => {},
      }),
    },
    programManager: {
      discover: async () => ({ candidates: [], installation: { label: 'Codex', version: '0.174.0', url: 'https://example.invalid', canInstall: false } }),
      install: async () => '',
      preparedVersion: async provider => provider === 'codex' ? '0.174.0' : undefined,
    },
    readAccountIdentity: () => undefined,
    now: () => new Date().toISOString(),
  });

  const nativeProvider = providers.find(p => p.id === 'native-codex')!;
  const standaloneProvider = providers.find(p => p.id === 'codex')!;
  const nativeRuntime = await nativeProvider.open({ accountId: 'native-codex', configRoot: join(root, 'native-acc'), environment: {} });
  const standaloneRuntime = await standaloneProvider.open({ accountId: 'codex', configRoot: join(root, 'standalone-acc'), environment: {} });
  t.after(async () => { await nativeRuntime.close(); await standaloneRuntime.close(); });

  const nativeObserved = await nativeRuntime.inspect();
  assert.equal(nativeObserved.status, 'ready');
  assert.equal(nativeObserved.models[0]?.id, 'gpt-6.2-sol');
  assert.equal(requestedPaths[0], '/codex/models?client_version=0.174.0');

  const account = new PrivateAccount(join(root, 'standalone-acc'));
  await account.save({ accessToken: 'tok', refreshToken: 'ref', accountId: 'acct-stand', expiresAt: Date.now() + 3_600_000 });
  const standaloneObserved = await standaloneRuntime.inspect();
  assert.equal(standaloneObserved.status, 'ready');
  assert.equal(standaloneObserved.models[0]?.id, 'gpt-6.2-astra');
  assert.equal(requestedUrls.find(entry => entry.url.includes('client_version=0.174.0'))?.userAgent, 'codex_cli_rs/0.174.0');
});

test('CodexRuntime avoids unconditional token refresh, serializes concurrent refreshes across runtimes, and adopts fresher disk tokens', { timeout: 15000 }, async t => {
  const root = await mkdtemp(join(tmpdir(), 'buildr-codex-token-sync-'));
  const fakeJwt = (expSeconds: number, jti: string) => {
    const b64 = (v: unknown) => Buffer.from(JSON.stringify(v)).toString('base64url');
    return `${b64({ alg: 'RS256', typ: 'JWT' })}.${b64({ sub: 'user-1', exp: expSeconds, jti })}.sig`;
  };
  const nowSec = Math.floor(Date.now() / 1000);
  const validJwt = fakeJwt(nowSec + 3600, 'valid-1');
  const expiringJwt = fakeJwt(nowSec + 10, 'expiring-1');
  const refreshedJwt = fakeJwt(nowSec + 7200, 'refreshed-1');
  const rotatedDiskJwt = fakeJwt(nowSec + 10800, 'rotated-disk-1');

  const codexScript = join(root, 'fake-codex-sync.mjs');
  await writeFile(codexScript, `#!/usr/bin/env node
import { createInterface } from 'node:readline';
import { readFileSync, writeFileSync, appendFileSync } from 'node:fs';
import { join } from 'node:path';
if (process.argv.includes('--version')) { console.log('codex 0.173.0'); process.exit(0); }
const codexHome = process.env.CODEX_HOME;
const authFile = join(codexHome, 'auth.json');
const logFile = join(codexHome, 'rpc-log.jsonl');
const rl = createInterface({ input: process.stdin });
const reply = (id, result) => process.stdout.write(JSON.stringify({ id, result }) + '\\n');
rl.on('line', line => {
  const msg = JSON.parse(line);
  if (msg.method === 'initialize') { reply(msg.id, { userAgent: 'fixture' }); return; }
  if (msg.method === 'initialized') return;
  if (msg.method === 'getAuthStatus') {
    const refresh = Boolean(msg.params?.refreshToken);
    appendFileSync(logFile, JSON.stringify({ refreshToken: refresh }) + '\\n');
    const auth = JSON.parse(readFileSync(authFile, 'utf8'));
    if (refresh && auth.failRefresh) {
      process.stdout.write(JSON.stringify({id: msg.id, error: {message: 'private-token'}}) + '\\n');
      return;
    }
    if (refresh) {
      setTimeout(() => {
        auth.tokens.access_token = ${JSON.stringify(refreshedJwt)};
        writeFileSync(authFile, JSON.stringify(auth));
        reply(msg.id, { authToken: auth.tokens.access_token });
      }, 60);
      return;
    }
    reply(msg.id, { authToken: auth.tokens?.access_token ?? null });
    return;
  }
  reply(msg.id, {});
});
`);
  await chmod(codexScript, 0o755);

  const codexConfigRoot = join(root, 'runtime-config');
  const codexHome = join(codexConfigRoot, 'codex-home');
  await mkdir(codexHome, { recursive: true });
  const authFile = join(codexHome, 'auth.json');
  const logFile = join(codexHome, 'rpc-log.jsonl');
  await writeFile(authFile, JSON.stringify({ tokens: { account_id: 'acct-sync', access_token: validJwt } }));

  const runtime1 = await createCodexExecutor().open({ connectionId: 'codex', configRoot: codexConfigRoot, executable: codexScript, environment: { PATH: process.env.PATH ?? '' } });
  const runtime2 = await createCodexExecutor().open({ connectionId: 'codex', configRoot: codexConfigRoot, executable: codexScript, environment: { PATH: process.env.PATH ?? '' } });
  t.after(async () => { await runtime1.close(); await runtime2.close(); await rm(root, { recursive: true, force: true }); });

  const sentTokens: string[] = [];
  let rejectToken: string | undefined;
  t.mock.method(globalThis, 'fetch', async (url: unknown, init: RequestInit = {}) => {
    const bearer = new Headers(init.headers).get('authorization') ?? '';
    sentTokens.push(bearer);
    if (rejectToken && bearer === 'Bearer ' + rejectToken) {
      await writeFile(authFile, JSON.stringify({ tokens: { account_id: 'acct-sync', access_token: rotatedDiskJwt } }));
      rejectToken = undefined;
      return new Response(null, { status: 401 });
    }
    if (String(url).includes('/codex/models')) return Response.json({ models: [{ slug: 'gpt-6.2-astra' }] });
    if (String(url).endsWith('/wham/usage')) return Response.json({});
    throw new Error('unexpected_test_network');
  });

  // 1. Valid tokens never trigger refreshToken: true even under concurrent requests
  await Promise.all([
    runtime1.requestModel!('/codex/models?client_version=0.173.0'),
    runtime1.requestModel!('/wham/usage'),
  ]);
  const callsAfterValid = (await readFile(logFile, 'utf8')).trim().split('\n').map(line => JSON.parse(line) as { refreshToken: boolean });
  assert.equal(callsAfterValid.filter(c => c.refreshToken).length, 0);
  assert.deepEqual(sentTokens.slice(-2), [`Bearer ${validJwt}`, `Bearer ${validJwt}`]);

  // 2. Expiring tokens serialize across runtimes via auth.json refresh lock so only one RPC refresh executes
  await writeFile(logFile, '');
  await writeFile(authFile, JSON.stringify({ tokens: { account_id: 'acct-sync', access_token: expiringJwt } }));
  const [res1, res2] = await Promise.all([
    runtime1.requestModel!('/wham/usage'),
    runtime2.requestModel!('/wham/usage'),
  ]);
  assert.equal(res1.status, 200);
  assert.equal(res2.status, 200);
  const callsAfterExpiring = (await readFile(logFile, 'utf8')).trim().split('\n').map(line => JSON.parse(line) as { refreshToken: boolean });
  assert.equal(callsAfterExpiring.filter(c => c.refreshToken).length, 1);
  assert.deepEqual(sentTokens.slice(-2), [`Bearer ${refreshedJwt}`, `Bearer ${refreshedJwt}`]);

  // 3. On 401 when another process rotated auth.json, runtime adopts fresher disk token and retries without refreshing
  await writeFile(logFile, '');
  rejectToken = refreshedJwt;
  const recovered = await runtime1.requestModel!('/codex/models?client_version=0.173.0');
  assert.equal(recovered.status, 200);
  const callsAfterRecovery = (await readFile(logFile, 'utf8')).trim().split('\n').map(line => JSON.parse(line) as { refreshToken: boolean });
  assert.equal(callsAfterRecovery.filter(c => c.refreshToken).length, 0);
  assert.equal(sentTokens.at(-1), `Bearer ${rotatedDiskJwt}`);

  await writeFile(authFile, JSON.stringify({failRefresh:true,tokens:{account_id:'acct-sync',access_token:expiringJwt}}));
  await assert.rejects(runtime1.requestModel!('/codex/models?client_version=0.173.0'), {message:'model_codex_refresh_program'});
});

test('Codex refresh errors keep HTTP status and do not expire credentials on network or service failure', async t => {
  const root=await mkdtemp(join(tmpdir(),'buildr-codex-refresh-failure-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const vault=new PrivateAccount(root);
  const stored=await vault.save({accessToken:'private-token',refreshToken:'private-refresh',expiresAt:1});
  for(const status of [400,401,429,503]) {
    const runtime=await createCodexModelProvider({fetch:async()=>new Response('private-token',{status})}).open({accountId:'account',configRoot:root,environment:{}});
    try {
      const observation=await runtime.inspect();
      assert.equal(observation.diagnostic,`model_codex_refresh_http_${status}`);
      assert.equal(observation.status,status===401?'expired':'failed');
      assert.equal((await vault.read())?.revision,stored.revision);
    } finally { await runtime.close(); }
  }
});

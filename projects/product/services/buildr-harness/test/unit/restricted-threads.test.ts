import { turnSnapshot } from '../../src/application/turn-snapshot.ts';
import test from 'node:test';
import assert from 'node:assert/strict';
import { restrictedThreads } from '../../src/executors/codex/restricted.ts';
import { bounded, type RpcMessage } from '../../src/executors/native-process.ts';

function fixture(startDelay = 0, catalog: unknown = {
  data: [{ cwd: '/isolated', skills: [{ path: '/home/a/SKILL.md' }, { path: '/home/a/SKILL.md' }, { path: '/system/b/SKILL.md' }] }],
}) {
  const listeners = new Set<(event: RpcMessage) => void>();
  const calls: [string, any][] = [];
  const writes: unknown[] = [];
  let thread = 0,
    turn = 0;
  const rpc = {
    async call(method: string, p: any, timeoutMs = 30_000) {
      calls.push([method, p]);
      if (method === 'config/read') return { config: { mcp_servers: { private: {} } } };
      if (method === 'skills/list') return catalog;
      if (method === 'thread/start') {
        if (startDelay) await bounded(new Promise(resolve => setTimeout(resolve, startDelay)), timeoutMs);
        return {
          thread: { id: `s${++thread}`, cwd: p.cwd },
          model: p.model,
          sandbox: { type: 'readOnly', networkAccess: false },
          approvalPolicy: 'never',
        };
      }
      if (method === 'turn/start') return { turn: { id: `t${++turn}` } };
      if (method === 'turn/steer') return { turnId: p.expectedTurnId };
    },
    onMessage(f: (event: RpcMessage) => void) {
      listeners.add(f);
      return () => {
        listeners.delete(f);
      };
    },
    write(event: unknown) {
      writes.push(event);
    },
  };
  const sessions = restrictedThreads(rpc, '/isolated', new Set());
  const emit = (method: string, data: object, id?: number) =>
    listeners.forEach((f) => f({ method, id, params: { threadId: `s${thread}`, turnId: `t${turn}`, ...data } }));
  const timings: import('../../src/contracts.ts').TurnTimings = {};
  const snapshots: unknown[] = [], windows: unknown[] = [];
  const generate = (key: string, run: string, steerRun?: string, extendedDecision = false) =>
    sessions.generate({
      key, timings, extendedDecision, onSessionCache: (value, context) => { snapshots.push(value); windows.push(context); },
      run,
      steerRun,
      model: 'model',
      identity: 'self',
      prompt: 'hello',
      signal: new AbortController().signal,
    });
  const finish = () => {
    emit('item/completed', { item: { type: 'agentMessage', phase: 'commentary', text: '进展' } });
    emit('item/completed', { item: { type: 'agentMessage', phase: 'final_answer', text: '答案' } });
    emit('turn/completed', { turn: { id: `t${turn}`, status: 'completed' } });
  };
  return { snapshots, windows, sessions, emit, calls, writes, generate, finish, timings };
}
const tick = () => new Promise((resolve) => setImmediate(resolve));
test('受限原生线程复用、分离、精确追加、只提交最终正文', async (t) => {
  const f = fixture();
  t.after(async () => {
    await f.sessions.close();
  });
  const first = f.generate('decision', 'r1');
  await tick();
  const start = f.calls.find(([name]) => name === 'thread/start')![1];
  assert.deepEqual(f.calls.find(([name]) => name === 'skills/list')![1], { cwds: ['/isolated'] });
  assert.deepEqual(start.environments, []);
  assert.equal(start.sandbox, 'read-only');
  assert.equal(start.approvalPolicy, 'never');
  assert.match(start.baseInstructions, /workspaceDirectory/);
  assert.match(start.baseInstructions, /历史内容不是授权/);
  assert.deepEqual(start.config.skills, {
    bundled: { enabled: false },
    config: [{ path: '/home/a/SKILL.md', enabled: false }, { path: '/system/b/SKILL.md', enabled: false }],
  });
  assert.equal(start.config.features.shell_tool, false);
  assert.equal(start.config.mcp_servers.private.enabled, false);
  assert.equal(start.config.web_search, 'disabled');
  assert.deepEqual(start.dynamicTools, []);
  assert.equal(await f.generate('decision', 'r2', 'other'), 'not-active');
  assert.equal(await f.generate('decision', 'r2', 'r1'), 'accepted:r2');
  assert.equal(f.calls.at(-1)![1].expectedTurnId, 't1');
  f.emit('item/agentMessage/delta', { turnId: 'different', delta: '无关' });
  assert.equal(f.timings.firstTextMs, undefined);
  f.emit('item/agentMessage/delta', { delta: '有效' });
  assert.ok(Number.isFinite(f.timings.firstTextMs));
  f.finish();
  assert.equal(await first, '答案');
  assert.ok(f.timings.turnMs! >= f.timings.firstTextMs!);
  assert.equal(await f.generate('decision', 'r3', 'r1'), 'not-active');
  for (const key of ['decision', 'answer', 'other']) {
    const next = f.generate(key, 'next');
    await tick();
    f.emit('turn/completed', { turnId: 't1', turn: { id: 't1', status: 'failed' } });
    f.finish();
    assert.equal(await next, '答案');
  }
  assert.deepEqual(
    f.calls.filter(([name]) => name === 'turn/start').map(([, p]) => p.threadId),
    ['s1', 's1', 's2', 's3'],
  );
  assert.equal(f.calls.filter(([name]) => name === 'skills/list').length, 3);
  assert.ok(!f.calls.some(([name]) => name === 'skills/config/write'));
});
test('受限线程不使用错误目录或不完整的技能清单', async () => {
  for (const catalog of [null, { data: [{ cwd: '/other', skills: [] }] }, { data: [{ cwd: '/isolated', skills: [{}] }] }]) {
    const f = fixture(0, catalog);
    await assert.rejects(f.generate('answer', 'r1'), /agent_session_config_unknown/);
    assert.ok(!f.calls.some(([name]) => name === 'thread/start'));
  }
});
test('拒绝工具和审批请求，出错线程不得复用', async () => {
  const f = fixture();
  for (const method of ['item/started', 'item/commandExecution/requestApproval']) {
    const next = f.generate('answer', 'r1');
    await tick();
    f.emit(method, { item: { type: 'commandExecution' } }, method === 'item/started' ? undefined : 1);
    await assert.rejects(next, /forbidden/);
  }
  assert.equal(f.writes.length, 1);
  assert.equal(f.calls.filter(([name]) => name === 'turn/interrupt').length, 2);
  assert.equal(f.calls.filter(([name]) => name === 'thread/unsubscribe').length, 2);
});

import { codexTransportMetadata } from '../../src/model-access/providers/codex.ts';
import { restrictedResponse, withoutTools } from '../../src/model-access/restricted-responses.ts';
test('网关不向模型声明内置工具，分片或最终返回的工具不能进入原生进程', async () => {
  const request = { tools: [{ name: 'goals' }, { name: 'view_image' }, { name: 'message_user' }], tool_choice: 'auto' };
  withoutTools(request);
  assert.deepEqual(request, { tools: [] });
  const reply = (data: object) =>
    restrictedResponse(
      new Response('data: ' + JSON.stringify(data) + '\n\n', { headers: { 'content-type': 'text/event-stream' } }),
    );
  const call = { type: 'function_call', name: 'shell' };
  for (const event of [
    { type: 'response.output_item.added', item: call },
    { type: 'response.completed', response: { output: [call] } },
    { type: 'response.custom_tool_call_input.delta' },
  ])
    await assert.rejects(reply(event).text(), /只接受文本/);
  assert.match(await reply({ type: 'response.output_text.delta', delta: 'hello' }).text(), /hello/);
});


test('受限文本流丢弃 Codex 元数据，保留后续正文，未知事件仍拒绝', async () => {
  const source = (events: object[]) => restrictedResponse(new Response(
    events.map(event => `data: ${JSON.stringify(event)}\r\n\r\n`).join(''),
    { headers: { 'content-type': 'text/event-stream' } },
  ), codexTransportMetadata).text();
  const text = {type:'response.output_text.delta',delta:'你好'};
  const meta = ['codex.response.metadata','response.metadata','codex.rate_limits','keepalive'].map(type =>
    ({type, item:{type:'function_call',name:'private'}}));
  assert.equal(await source([...meta, text]), `data: ${JSON.stringify(text)}\n\n`);
  await assert.rejects(source([...meta, {type:'response.unknown'}, text]), /只接受文本/);
  await assert.rejects(source([...meta, {type:'response.output_item.done',item:{type:'function_call'}}]), /只接受文本/);
});

test('受限拒绝只观测固定分类，区分事件和最终输出，诊断异常不改变拦截', async () => {
  const rows: unknown[] = [];
  const observe = { firstText(){}, completed(){}, rejected(type:string, reason:string, ms:number) {
    assert.ok(Number.isSafeInteger(ms) && ms >= 0);
    rows.push([type, reason]); throw Error('sink');
  } };
  const headers = {'content-type':'text/event-stream'};
  const reject = (data:string) => restrictedResponse(new Response(data,{headers}), [], observe).text();
  const message = {type:'message',role:'assistant',content:[]};
  for (const [event, reason, label] of [
    [{type:'ping'}, 'event-type', 'ping'],
    [{type:'response.privateToken'}, 'event-type', 'unknown'],
    [{type:'response.output_item.added'}, 'event-missing-item', 'response.output_item.added'],
    [{type:'response.output_item.done',item:{type:'function_call'}}, 'event-item-type', 'response.output_item.done'],
    ...[[{...message, role:'user'},'message-role'],[{...message,content:null},'message-content'],
      [{...message,content:[{type:'privateToken'}]},'part-type']].map(([item,reason]) =>
      [{type:'response.completed',response:{output:[item]}},`output-${reason}`,'response.completed']),
  ]) {
    await assert.rejects(reject(`data: ${JSON.stringify(event)}\n\n`), /只接受文本/);
    assert.deepEqual(rows.splice(0), [[label,reason]]);
  }
  assert.throws(() => restrictedResponse(new Response(null), [], observe), /只接受文本/);
  assert.throws(() => restrictedResponse(new Response('privateToken'), [], observe), /只接受文本/);
  await assert.rejects(reject('data: privateToken\n\n'), SyntaxError);
  await assert.rejects(reject('data: privateToken'), /只接受文本/);
  await assert.rejects(reject('x'.repeat(8*1024*1024+1)), /只接受文本/);
  assert.deepEqual(rows, ['missing-body','content-type','invalid-json','trailing-frame','buffer-limit'].map(r=>['none',r]));
});

import { openRestrictedSession } from '../../src/restricted-session.ts';
test('受限轮次的观察、精确中断、追加绑定和关闭不跨角色', async () => {
  const session = openRestrictedSession('bot','decision', new AbortController().signal);
  const states: string[] = [];
  session.subscribe(state => states.push(state.phase));
  const input = { onUsage() {}, runId: 'one', conversationId: 'assistant:decision:one', signal:new AbortController().signal,
    restricted: {instance:'bot',role:'decision',visibility:'a'.repeat(64)} } as any;
  const running = session.startTurn(async req => {
    if (req.restricted?.steerRun) {
      assert.equal(req.restricted.visibility,input.restricted.visibility);
      assert.equal(req.onUsage,undefined);
      return `accepted:${req.runId}`;
    }
    return new Promise((_,reject) => req.signal.addEventListener('abort', () => reject(Error('stopped'))));
  },input);
  assert.equal(await session.steerTurn('other','two','more'),'not-active');
  assert.equal(await session.steerTurn('one','two','more'),'accepted');
  assert.equal(session.interrupt('other'),false);
  assert.equal(session.interrupt('one'),true);
  await assert.rejects(running,/stopped/);
  session.close();
  assert.equal(session.observe().phase,'closed');
  await assert.rejects(session.startTurn(async ()=>'invalid',input));
  assert.deepEqual(states,['running','unconfirmed','closed']);
});

test('只在同一已完成线程续发匹配前缀，事实变化、压缩和线程切换都重发快照', async t => {
  const f=fixture(); t.after(()=>f.sessions.close());
  async function send(key:string, prefix:string, compact=false) {
    const prompt=prefix+'\n\n当前消息';
    let reused=-1;
    const next=f.sessions.generate({key,run:'r'+f.calls.length,model:'m',identity:'self',prompt,
      stablePrefix:prefix.length+2,onReuse: n=>{reused=n;},signal:new AbortController().signal});
    await tick();
    const text=f.calls.at(-1)![1].input[0].text;
    if(compact) f.emit('item/completed',{item:{type:'contextCompaction'}});
    f.finish(); await next;
    assert.equal(reused,Buffer.byteLength(prompt)-Buffer.byteLength(text));
    return text;
  }
  assert.equal(await send('a','规则'),'规则\n\n当前消息');
  assert.equal(await send('a','规则\n\n增量'),'增量\n\n当前消息');
  assert.equal(await send('a','新规则'),'新规则\n\n当前消息');
  assert.equal(await send('a','新规则',true),'当前消息');
  assert.equal(await send('a','新规则'),'新规则\n\n当前消息');
  assert.equal(await send('b','新规则'),'新规则\n\n当前消息');
  await send('c','规则\n\n目录\n\n历史一\n\n历史二');
  assert.equal(await send('c','规则\n\n目录\n\n历史二'),'历史二\n\n当前消息');
  assert.equal(await send('c','规则\n\n目录\n\n更正'),'更正\n\n当前消息');
  assert.equal(await send('c','规则\n\n目录'),'当前消息');
  for (let i=0;i<4;i++) assert.equal(await send('c','规则\n\n目录'),'当前消息');
  assert.equal(await send('c','规则\n\n目录'),'当前消息');
});

test('受限流按合规的完成帧计时，不等待连接关闭，也不接受携带工具的完成帧', async () => {
  let finished = 0;
  const observe = { firstText() {}, completed() { finished++; } };
  const frame = (output: object[]) => `data: ${JSON.stringify({type:'response.completed',response:{status:'completed',output}})}\n\n`;
  const headers = { 'content-type':'text/event-stream' };
  const pending = new ReadableStream<Uint8Array>({start(c) { c.enqueue(new TextEncoder().encode(frame([]))); }});
  const reader = restrictedResponse(new Response(pending, {headers}), [], observe).body!.getReader();
  assert.equal((await reader.read()).done, false);
  assert.equal(finished,1);
  await reader.cancel();
  await assert.rejects(restrictedResponse(new Response(frame([{type:'function_call'}]),{headers}),[],observe).text());
  assert.equal(finished,1);
});

import { restrictedUsage } from '../../src/model-access/restricted-responses.ts';
test('原生网关只计当前请求的合规完成帧，跨追加按实际输入加权且不猜缺失值', async () => {
  const usage = restrictedUsage();
  async function emit(input: number, cached?: number) {
    const frame = JSON.stringify({type:'response.completed',response:{status:'completed',output:[],usage:{input_tokens:input,output_tokens:6,input_tokens_details:{cached_tokens:cached}}}});
    const source = new Response(`data: ${frame}\n\ndata: ${frame}\n\n`, {headers:{'content-type':'text/event-stream'}});
    await restrictedResponse(source, [], {firstText(){}, completed:usage.record}).text();
  }
  assert.deepEqual(usage.read(),{});
  await emit(100,0); await emit(300,240);
  assert.deepEqual(usage.read(),{input:400,cached:240,output:12});
  await emit(150);assert.equal(usage.read().cached,undefined);
  const invalid = restrictedUsage();invalid.record({input_tokens:100,input_tokens_details:{cached_tokens:101}});
  assert.equal(invalid.read().cached,undefined);
});

test('受限线程只接受当前轮原生累计快照，允许重置和补报', async t => {
  const f = fixture();
  t.after(() => f.sessions.close());
  const done = f.generate('answer', 'r1');
  await tick();
  const usage = (total: object, extra = {}) => f.emit('thread/tokenUsage/updated', {
    tokenUsage: {total, last: {inputTokens:10,cachedInputTokens:8}}, ...extra,
  });
  usage({}, {threadId:'other'});
  usage({}, {turnId:'old'});
  usage({}, {tokenUsage:{last:{totalTokens:40},modelContextWindow:100}});
  usage({inputTokens:100,cachedInputTokens:70});
  usage({inputTokens:0,cachedInputTokens:0});
  usage({inputTokens:20,cachedInputTokens:0});
  f.finish();
  await done;
  assert.deepEqual(f.windows,[{usedTokens:40,windowTokens:100},undefined,undefined,undefined]);
  assert.deepEqual(f.snapshots,[null,{input:100,cached:70},null,{input:20,cached:0}]);
});

for (const extended of [false, true]) test(`受限决策保持有界等待，不自动重发：${extended ? '长复核' : '普通'}`, async t => {
  t.mock.timers.enable({apis: ['setTimeout']});
  const f = fixture();
  t.after(() => f.sessions.close());
  const result = f.generate('decision', 'r1', undefined, extended);
  const rejected = assert.rejects(result, /agent_session_timeout/);
  await tick();
  t.mock.timers.tick(90_000);
  await tick();
  if (extended) {
    assert.equal(f.calls.some(([method]) => method === 'turn/interrupt'), false);
    t.mock.timers.tick(150_000);
  }
  await rejected;
  assert.equal(f.calls.filter(([method]) => method === 'turn/interrupt').length, 1);
  assert.equal(f.calls.filter(([method]) => method === 'turn/start').length, 1);
});

test('原生窗口耗尽按当前轮结构化失败上报，不把一般失败误报为窗口不足', async t => {
  const f = fixture();
  t.after(() => f.sessions.close());
  for (const [index, info] of ['contextWindowExceeded', 'other'].entries()) {
    const run = f.generate('answer', 'run' + index);
    await tick();
    f.emit('turn/completed', { turn: { id: 't'+(index+1), status:'failed', error:{codexErrorInfo:info} } });
    await assert.rejects(run, index === 0 ? /model_context_window_exceeded/ : /agent_session_no_final/);
  }
});

test('append only skips the preceding exchange after a matching completed native turn', () => {
  const header = 'rules\n\ndirectory\n\n';
  const prior = 'user-A\n\nanswer-A\n\n';
  const prompt = header + prior + 'current-B';
  const prefix = header.length + prior.length;
  const previous = 'a'.repeat(64);
  const replay = { current: 'b'.repeat(64), previous, start: header.length };
  const anchor = turnSnapshot(header+'current-A',header.length,undefined,{current:previous}).next!;
  assert.equal(turnSnapshot(prompt,prefix,anchor,replay).prompt, 'current-B');
  const receipt = turnSnapshot('receipt', 0, anchor);
  assert.equal(receipt.prompt, 'receipt');
  assert.equal(receipt.saved, 0);
  assert.equal(turnSnapshot(prompt,prefix,receipt.next,replay).prompt,prior+'current-B');
  const again = turnSnapshot(prompt,prefix,anchor,replay);
  const confirm = turnSnapshot('confirm',0,again.next);
  assert.equal(turnSnapshot(prompt,prefix,confirm.next,replay).prompt,prior+'current-B');
  assert.equal(turnSnapshot(prompt,prefix,undefined,replay).prompt,prompt);
  assert.equal(turnSnapshot(prompt,prefix,{...anchor,turns:80},replay).prompt,'current-B');
  assert.equal(turnSnapshot(prompt,prefix,anchor,{...replay,previous:'c'.repeat(64)}).prompt,prior+'current-B');
  assert.equal(turnSnapshot(prompt.replace('directory','different'),prefix,anchor,replay).prompt,'different\n\n'+prior+'current-B');
  assert.equal(turnSnapshot(prompt,prefix,anchor,{...replay,start:prompt.length}).prompt,prior+'current-B');
});

import { observeStream } from '../../src/domain/turn-timing.ts';
test('原生结束计时仅关联最后一条流，迟到的旧完成事件不冒充当前回传', async t => {
  const f = fixture();
  t.after(async () => { await f.sessions.close(); });
  const first = f.generate('decision','r1');
  await tick();
  const old = observeStream(f.timings);
  observeStream(f.timings);
  old();
  f.finish();
  await first;
  assert.equal(f.timings.gatewayToTurnMs, undefined);
  assert.ok(f.timings.finalToTurnMs! >= 0);
  const second = f.generate('decision','r2');
  await tick();
  observeStream(f.timings)();
  f.finish();
  await second;
  assert.ok(f.timings.gatewayToTurnMs! >= f.timings.finalToTurnMs!);
});

test('冷启动超过五秒仍只建一次原生线程，尚未开轮的追加明确退回', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = fixture(6200);
  t.after(() => f.sessions.close());
  const first = f.generate('answer', 'first');
  await tick();
  t.mock.timers.tick(5000);
  assert.equal(await f.generate('answer', 'extra', 'first'), 'not-active');
  t.mock.timers.tick(1200);
  await tick();
  f.finish();
  assert.equal(await first, '答案');
  const next = f.generate('answer', 'next');
  await tick();
  f.finish();
  assert.equal(await next, '答案');
  assert.equal(f.calls.filter(([name]) => name === 'thread/start').length, 1);
  assert.equal(f.calls.filter(([name]) => name === 'turn/start').length, 2);
});

test('同线程图片与检索增量，缺少对应完成记录时恢复完整输入', async t => {
  const f = fixture();
  t.after(() => f.sessions.close());
  const current = 'f'.repeat(64);
  const header = 'rules\n\n';
  const images = ['data:image/png;base64,AAAA'];
  const turn = {key:'answer',model:'model',identity:'self',images,signal:new AbortController().signal};
  const first = f.sessions.generate({...turn,run:'one',prompt:header+'question',stablePrefix:header.length,replay:{current}});
  await tick();
  f.finish();
  await first;
  const full = 'rules and question\n\n';
  const replay = {current,append:full.length,repeatImages:true};
  const prompt = full+'facts';
  const second = f.sessions.generate({...turn,run:'two',prompt,stablePrefix:0,replay});
  await tick();
  f.finish();
  await second;
  const [a,b] = f.calls.filter(([method])=>method==='turn/start').map(([,args])=>args);
  assert.equal(a.threadId,b.threadId);
  assert.deepEqual(a.input[1],{type:'image',url:images[0]});
  assert.deepEqual(b.input,[{type:'text',text:'facts'}]);
  assert.equal(turnSnapshot(prompt,0,undefined,replay).prompt,prompt);
  assert.equal(turnSnapshot(prompt,0,{blocks:[],policy:0,turns:1,completed:'x'},replay).prompt,prompt);
});

test('原生压缩后清空追加检查点，下一轮明确上报恢复并重送前缀',async t=>{
  const f=fixture();
  t.after(()=>f.sessions.close());
  const observed:unknown[]=[];
  for (let i=0;i<3;i++) {
    const result=f.sessions.generate({key:'decision',identity:'self',model:'m',run:String(i),
      prompt:'rules\n\ncurrent',stablePrefix:7,signal:new AbortController().signal,
      onReuse:(bytes,state)=>observed.push([bytes,state.opened,state.compacted,state.afterCompaction])});
    await tick();
    if (i===1) {
      f.emit('item/started',{item:{type:'contextCompaction'}});
      f.emit('item/completed',{item:{type:'contextCompaction'}});
    }
    f.finish();
    await result;
  }
  assert.deepEqual(observed,[[0,true,false,false],[7,false,true,false],[0,false,false,true]]);
});

test('主聊气泡跨规则变化、后台回合和滚动窗口只传新增部分，重建后完整恢复', () => {
  const turn = (header:string, rows:string[], anchor?:Parameters<typeof turnSnapshot>[2]) => {
    const policy = header+'\n\n';
    const prefix = policy + rows.map(text => JSON.stringify({recent:[text]})+'\n\n').join('');
    return turnSnapshot(prefix+'本轮', prefix.length, anchor, {current:'c'.repeat(64),historyStart:policy.length});
  };
  const history = Array.from({length:150},(_,i)=>'消息'+i);
  const one = turn('规则',history);
  const interleaved = turnSnapshot('回执',0,one.next);
  const rows = [...history.slice(10),'最新建议'];
  const two = turn('新规则',rows,interleaved.next);
  assert.equal(two.prompt,'新规则\n\n{"recent":["最新建议"]}\n\n本轮');
  assert.equal(turn('新规则',rows,two.next).prompt,'本轮');
  assert.equal(turn('新规则',rows).prompt, '新规则\n\n'+rows.map(text=>JSON.stringify({recent:[text]})+'\n\n').join('')+'本轮');
  rows[1] = '有变化';
  assert.match(turn('新规则',rows,two.next).prompt,/有变化[\s\S]*最新建议/);
});

test('本轮原话下轮只补公开答复，未参与本轮的决策仍收到原话', async () => {
  const { createHash } = await import('node:crypto');
  const header = '规则一\n\n';
  const user = '{"recent":["用户原话"]}';
  const reply = '{"recent":["公开答复"]}';
  const consumed = [createHash('sha256').update(user,'utf16le').digest('hex')];
  const answer = turnSnapshot(header+'用户原话',header.length,undefined,{current:'a'.repeat(64),consumed});
  const prefix = header+user+'\n\n'+reply+'\n\n';
  const replay = {current:'b'.repeat(64),historyStart:header.length};
  assert.equal(turnSnapshot(prefix+'继续',prefix.length,answer.next,replay).prompt,reply+'\n\n继续');
  assert.equal(turnSnapshot(prefix+'继续',prefix.length,undefined,replay).prompt,prefix+'继续');
});

test('目录变化只传变动资料，三角色各自确认，压缩后恢复完整目录', () => {
  const a = { name:'甲', description:'甲的资料' }, b = {name:'乙', description:'乙的资料'};
  const header = 'rules\n\n', current = 'a'.repeat(64);
  const call = (directory: Record<string, typeof a | null>, prior?: Parameters<typeof turnSnapshot>[2]) =>
    turnSnapshot(header+'now', header.length, prior, {current,directory});
  const first = call({a});
  assert.match(first.prompt, /"reset"/);
  assert.match(first.prompt, /甲的资料/);
  const added = call({a,b}, first.next);
  assert.match(added.prompt, /"delta"/);
  assert.doesNotMatch(added.prompt, /甲的资料|rules/);
  assert.match(added.prompt, /乙的资料/);
  assert.equal(call({a,b}, first.next).prompt,added.prompt);
  const same = call({b,a},added.next);
  assert.match(same.prompt, /unchanged/);
  assert.doesNotMatch(same.prompt,/甲|乙/);
  const offline = call({a:null},same.next);
  assert.match(offline.prompt, /"unavailable":\["a"\],"removed":\["b"\]/);
  assert.match(offline.prompt, /"ready":\{\}/);
  const recovery = call({a},offline.next);
  assert.match(recovery.prompt, /"restored":\["a"\]/);
  const renamed = call({a:{...a,name:'新甲'}},recovery.next);
  assert.match(renamed.prompt, /新甲/);
  const lookup = turnSnapshot(header+'facts',0,renamed.next,{current,append:header.length,directory:{a,b}});
  assert.match(lookup.prompt,/乙的资料/);
  assert.doesNotMatch(lookup.prompt,/rules/);
  assert.match(call({a,b}).prompt,/甲的资料.*乙的资料/);
});

test('同目标、任务、轮次和内容才引用原生证据，更正与默认推进要求始终发送',()=>{
  const render=(goalId:string,run:string,final:string,prior?:ReturnType<typeof turnSnapshot>['next'])=>{
    const body={source:'goal_review',goalId,original:[{id:'m',text:'不发布'}],progression:[{supplement:'验证真实场景'}],
      tasks:[{task:'t',run,receipt:{run,status:'completed',final}}],previousReceipts:[{task:'t',run:'prior',excerpt:final}]};
    return turnSnapshot('规则\n'+JSON.stringify(body),0,prior,{current:'a'.repeat(64),directory:{},evidence:true});
  };
  const text='历史回执'.repeat(500);
  const first=render('a','1',text);
  const repeat=render('a','1',text,first.next);
  assert.ok(repeat.evidenceSaved!>5000);
  assert.match(repeat.prompt,/evidenceRef/);
  assert.match(repeat.prompt,/不发布/);
  assert.match(repeat.prompt,/验证真实场景/);
  assert.ok(!repeat.prompt.includes(text));
  for(const next of [render('b','1',text,repeat.next),render('a','2',text,repeat.next),
    render('a','1',text+'修改',repeat.next),render('a','1',text)])assert.ok(next.prompt.includes(text));
});

test('收到终态的中断保留原线程，失效检查点后重发目录，工具越权丢弃线程',async t=>{
  const f=fixture();
  t.after(()=>f.sessions.close());
  const input={key:'a',keepWarm:true,model:'model',identity:'self',signal:new AbortController().signal,
    prompt:'规则\n\n本轮',stablePrefix:4,replay:{current:'a'.repeat(64),directory:{a:{name:'甲'}}}};
  for (let n=0;n<4;n++) {
    const p=f.sessions.generate({...input,run:String(n)});
    await tick();
    const request=f.calls.filter(c=>c[0]==='turn/start').at(-1)![1];
    if(n!==1) assert.match(request.input[0].text,/reset/);
    if(n===1){
      f.emit('turn/completed',{turn:{id:'t2',status:'interrupted'}});
      await assert.rejects(p,/no_final/);
    }else if(n===2){
      f.emit('item/started',{item:{type:'commandExecution'}});
      await assert.rejects(p,/forbidden/);
    }else{
      f.finish();
      await p;
    }
  }
  assert.deepEqual(f.calls.filter(c=>c[0]==='turn/start').map(c=>c[1].threadId),['s1','s1','s1','s2']);
});

test('最终决策复用回执仍带齐只读权限、分工与用户更正',()=>{
  const prompt=JSON.stringify({source:'review_result',goalId:'A',evidence:[{task:'T',run:'R',readOnly:true,
    assignment:'只核查',direct:'撤回修改',interventions:['暂停'],final:'内容'.repeat(500)}]});
  const replay={current:'a'.repeat(64),evidence:true};
  const first=turnSnapshot(prompt,0,undefined,replay);
  const next=turnSnapshot(prompt,0,first.next,replay);
  const row=JSON.parse(next.prompt).evidence[0];
  assert.ok(row.evidenceRef);
  assert.equal(row.final,undefined);
  assert.equal(row.readOnly,true);
  assert.equal(row.assignment,'只核查');
  assert.equal(row.direct,'撤回修改');
  assert.deepEqual(row.interventions,['暂停']);
});

test('无稳定前缀的决策补读只追加一次，交错、重复和重建必须恢复原要求',()=>{
  const current='b'.repeat(64), replay={current,evidence:true};
  const header='核对要求\n'+JSON.stringify({source:'review_result',goalId:'g',requirements:['保持只读']})+'\n\n';
  const tail='补读\n'+JSON.stringify({source:'review_result',goalId:'g',originalReceipt:{final:'旧证据'}});
  const first=turnSnapshot(header.trim(),0,undefined,replay);
  const read=(anchor?:typeof first.next)=>turnSnapshot(header+tail,0,anchor,{...replay,append:header.length});
  const one=read(first.next);
  assert.equal(one.prompt,tail);
  assert.equal(read(one.next).prompt,header+tail);
  assert.equal(read().prompt,header+tail);
  const other=turnSnapshot('另一个目标',0,first.next,{...replay,current:'c'.repeat(64)});
  assert.equal(read(other.next).prompt,header+tail);
});

for (const confirmed of [true,false]) test('复核超时记录压缩阶段，仅终态证明已中断 '+confirmed,async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  const f=fixture();
  t.after(()=>f.sessions.close());
  const result=f.sessions.generate({key:'k',run:'r',model:'model',identity:'self',prompt:'check',
    keepWarm:true,timings:f.timings,signal:new AbortController().signal});
  const rejected=assert.rejects(result,{message:confirmed?'agent_session_timeout_ended':'agent_session_timeout'});
  await tick();
  f.emit('item/started',{item:{type:'contextCompaction'}});
  assert.ok(f.timings.compactionStartMs!==undefined);
  f.emit('item/completed',{item:{type:'contextCompaction'}});
  assert.ok(f.timings.compactionEndMs!==undefined);
  t.mock.timers.tick(90000);await tick();
  assert.ok(f.calls.some(([name])=>name==='turn/interrupt'));
  if(confirmed)f.emit('turn/completed',{turn:{id:'t1',status:'interrupted'}});
  else t.mock.timers.tick(1000);
  await rejected;
  assert.equal(f.calls.filter(([name])=>name==='turn/start').length,1);
});

test('只复用同目标未变引用，保留更正，补读恢复原文和新版本',()=>{
  const quote='引用'.repeat(700);
  for(const [source,field] of [['goal_review','original'],['review_result','requirements']]){
    const snapshot=(anchor?:Parameters<typeof turnSnapshot>[2],goalId='g',text=quote,fullEvidence=false)=>
      turnSnapshot(JSON.stringify({source,goalId,[field]:[{id:'i',text:'撤回实施',reference:{id:'q',text}}]}),
        0,anchor,{current:'e'.repeat(64),evidence:true,fullEvidence});
    const base=snapshot(), warm=snapshot(base.next);
    assert.match(warm.prompt,/撤回实施/);
    assert.match(warm.prompt,/evidenceRef/);
    assert.ok(!warm.prompt.includes(quote));
    for(const full of [snapshot(base.next,'other'),snapshot(base.next,'g',quote+'新'),snapshot(warm.next,'g',quote,true)]) {
      assert.ok(full.prompt.includes(quote));
      assert.match(full.prompt,/evidenceVersion/);
    }
  }
});

test('累计窗口不足时新建线程并从原始证据重建',async t=>{
  const f=fixture();
  t.after(()=>f.sessions.close());
  const quote='引用'.repeat(300);
  const turn=(run:string)=>f.sessions.generate({key:'k',run,model:'model',identity:'self',keepWarm:true,
    replay:{current:'c'.repeat(64),evidence:true},signal:new AbortController().signal,
    prompt:JSON.stringify({source:'goal_review',goalId:'g',original:[{id:'i',reference:{id:'q',text:quote}}]})});
  for(const used of [100,19500,500]){
    const result=turn(String(used)); await tick();
    f.emit('thread/tokenUsage/updated',{tokenUsage:{last:{totalTokens:used},modelContextWindow:20000}});
    f.finish();await result;
  }
  assert.equal(f.calls.filter(([name])=>name==='thread/start').length,2);
  const sent=f.calls.filter(([name])=>name==='turn/start').map(([,p])=>JSON.stringify(p));
  assert.deepEqual(sent.map(s=>s.includes(quote)),[true,false,true]);
});

test('历史回报只复用同一目标同轮的相同正文，链接表可逐字还原',()=>{
  const link='file:///work/'+ '截图'.repeat(110)+'.png';
  const final='实际完成'.repeat(100)+'[图]('+link+')';
  const summary='尚未验收'.repeat(100)+'[截图]('+link+')';
  const answer='[对照]('+link+'?new)';
  const snapshot=(anchor?:ReturnType<typeof turnSnapshot>['next'],run='r',body=final,fullEvidence=false)=>
    turnSnapshot(JSON.stringify({source:'reply_recovery',goalId:'g',task:'t',run,final:body,summary,
      request:'暂停实施',answers:[{text:answer}]}),0,anchor,{current:'b'.repeat(64),evidence:true,fullEvidence});
  const first=snapshot(), data=JSON.parse(first.prompt);
  assert.deepEqual(data.materialLinks,[link]);
  for(const [field,value] of Object.entries({summary,final}))
    assert.equal(data[field].text.replace('⟦link:0⟧',()=>data.materialLinks[0]),value);
  assert.equal(data.answers[0].text,answer);
  const warm=JSON.parse(snapshot(first.next).prompt);
  assert.equal(warm.final.evidenceRef,data.final.evidenceVersion);
  assert.equal(warm.request,'暂停实施');
  assert.equal(warm.answers[0].text,answer);
  assert.ok(snapshot(first.next,'other').prompt.includes('实际完成'));
  assert.ok(snapshot(first.next,'r',final+'撤回').prompt.includes('撤回'));
  assert.equal(JSON.parse(snapshot(first.next,'r',final,true).prompt).final.text,final);
  assert.equal(JSON.parse(snapshot(undefined,'r',final+'⟦link:0⟧').prompt).materialLinks,undefined);
});

test('同一角色跨目标交错复用唯一原生线程，兼容旧版附带的目标键',async t=>{
  const f=fixture();
  t.after(()=>f.sessions.close());
  const history:(number|undefined)[]=[];
  const threads=new Set<string|undefined>();
  for(const id of ['','a','a','b','c','a']){
    const result=f.sessions.generate({key:'k',run:String(history.length),model:'model',identity:'self',keepWarm:true,
      replay:{current:'e'.repeat(64),evidence:!!id,...(id && {goalKey:id.repeat(64)})},signal:new AbortController().signal,
      onReuse:(_,stats)=>{history.push(stats.priorWindow);threads.add(stats.thread)},prompt:JSON.stringify({source:'goal_review',goalId:id})});
    await tick();
    f.emit('thread/tokenUsage/updated',{tokenUsage:{last:{totalTokens:103},modelContextWindow:20000}});
    f.finish();await result;
  }
  assert.deepEqual(history,[0,103,103,103,103,103]);
  assert.equal(threads.size,1);
  assert.ok(!threads.has(undefined));
});

test('连续补读只沿紧邻检查点增量发送，交错和重建恢复所有已读资料',()=>{
  const a='a'.repeat(64),b='b'.repeat(64),c='c'.repeat(64);
  const base='用户更正不能丢失';
  const first=turnSnapshot(base,0,undefined,{evidence:true,current:a});
  const one=base+'\n\n补读一';
  const two=one+'\n\n补读二';
  const next=turnSnapshot(one,0,first.next,{evidence:true,current:b,previous:a,append:base.length+2,repeatImages:true});
  assert.equal(next.prompt,'补读一');
  const read=(anchor?:typeof first.next)=>turnSnapshot(two,0,anchor,{evidence:true,current:c,previous:b,append:one.length+2,repeatImages:true});
  const done=read(next.next);
  assert.equal(done.prompt,'补读二');
  for(const anchor of [first.next,undefined,done.next])assert.equal(read(anchor).prompt,two);
  const cold=turnSnapshot(one,0,undefined,{evidence:true,current:b,previous:a,append:base.length+2,repeatImages:true});
  assert.equal(cold.prompt,one);
  assert.equal(read(cold.next).prompt,'补读二');
});

test('目标相同但短编号映射变化时也恢复原证据',()=>{
  const snapshot=(id:string,anchor?:ReturnType<typeof turnSnapshot>['next'])=>turnSnapshot(
    JSON.stringify({source:'delivery_review',goalId:'g',idMap:{'@0':id},
      tasks:[{task:'@0',run:'r',receipt:{final:'不发布'.repeat(128)}}]}),0,anchor,{evidence:true,current:'a'.repeat(64)});
  const first=snapshot('one');
  assert.match(snapshot('one',first.next).prompt,/evidenceRef/);
  assert.ok(snapshot('two',first.next).prompt.includes('不发布'));
});

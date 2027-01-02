const archiveChecks = ['deliveryIntegration', 'worktreesBranches', 'instancesResources', 'conflictsAcceptance', 'operationResults'];
import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { EventEmitter, on } from 'node:events';
import { randomUUID } from 'node:crypto';
import { realpathSync, existsSync, mkdtempSync, readFileSync, rmSync, symlinkSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { botSessions } from '../../src/modules/workbench/application/bot-sessions.ts';
import { createDevelopmentWorkbench } from '../../src/modules/workbench/application/development-workbench.ts';
import { developmentWorkbenchHttp } from '../../src/modules/workbench/interfaces/development-workbench.ts';
import { botInstances } from '../../src/modules/workbench/application/bot-instances.ts';
import { botInstancesHttp } from '../../src/modules/workbench/interfaces/bot-instances.ts';

function setup(t: TestContext) {
  const root = mkdtempSync(path.join(tmpdir(), 'bot-v2-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const build = (where: () => string) => {
    const goals = createDevelopmentWorkbench(where);
    return {
      goals,
      assistant: createBotV2(randomUUID(),
        where,
        goals,
        () => [],
        async () => {
          throw Error('offline');
        },
      ),
    };
  };
  const reopen = () => botInstances(() => root, build);
  return { root, bots: reopen(), reopen };
}
const message = (text: string, id = randomUUID()) => ({
  id,
  text,
  mode: 'chat' as const,
  scopes: [],
  assistant: { model: 'a::m', identity: 'identity' },
});

test('V2 实例重启后消息及工作台不串用', (t) => {
  const { bots, reopen, root } = setup(t);
  const a = randomUUID(),
    b = randomUUID(),
    id = randomUUID();
  assert.throws(() => bots.open(a));
  assert.throws(() => bots.create('../'));
  bots.create(a);
  bots.create(b);
  bots.create(a);
  const link = randomUUID();
  symlinkSync(root, path.join(root, 'agent-bot-v2', link), 'dir');
  assert.throws(() => bots.open(link));
  assert.deepEqual(bots.list(), [a, b].sort());
  const goal = bots.open(a).goals.create({ title: '独立目标', expected: '只在 A 展示' });
  for (const [app, text] of [
    [bots.open(a), '甲'],
    [bots.open(b), '乙'],
  ] as const)
    app.assistant.accept(message(text, id));
  bots.stop();
  const restored = reopen();
  assert.equal(restored.open(a).goals.read(goal.id).title, '独立目标');
  assert.throws(() => restored.open(b).goals.read(goal.id));
  for (const [app, text] of [
    [restored.open(a), '甲'],
    [restored.open(b), '乙'],
  ] as const) {
    assert.deepEqual(
      app.assistant.view().messages.map((m) => m.text),
      [text],
    );
  }
});

test('独立工作台不再接收无实例助手读写，也不创建助手库', async t => {
  const { root, bots } = setup(t);
  const workbench = developmentWorkbenchHttp(createDevelopmentWorkbench(() => root));
  for (const [method, action] of [['GET', 'state'], ['POST', 'messages']] as const) {
    const ctx = {
      request: { method }, pathname: '/api/v1/development-workbench/assistant/' + action,
      searchParams: new URLSearchParams(), authorizeRead() {}, authorizeWrite() {},
      readJsonBody: async () => { throw Error('旧入口不应受理消息'); },
    };
    assert.equal(await workbench.handleTopLevel(ctx), null);
    assert.equal(await botInstancesHttp(bots).handleTopLevel(ctx), null);
  }
  assert.deepEqual(bots.list(), []);
  assert.equal(existsSync(path.join(root, 'assistant.sqlite')), false);
});

test('V2 HTTP 无授权不创建，陌生实例不回退，受理回执只属于原实例', async (t) => {
  const { bots } = setup(t);
  const api = botInstancesHttp(bots);
  const a = randomUUID(),
    b = randomUUID(),
    input = message('测试');
  const call = (suffix: string, body?: unknown, allowed = true) =>
    api.handleTopLevel({
      request: { method: body ? 'POST' : 'GET' },
      pathname: '/api/v1/agent-bot-v2/instances' + suffix,
      searchParams: new URLSearchParams({ id: input.id }),
      authorizeRead() {},
      authorizeWrite() {
        if (!allowed) throw Error('拒绝');
      },
      readJsonBody: async () => body,
    });
  await assert.rejects(call('', { id: a }, false), /拒绝/);
  assert.deepEqual(bots.list(), []);
  await assert.rejects(call(`/${a}/assistant/state`));
  for (const id of [a, b]) await call('', { id });
  const goal = { title: '手工目标', expected: '不能创建' };
  await assert.rejects(call(`/${a}/tasks`, goal, false), /拒绝/);
  await assert.rejects(call(`/${a}/tasks`, goal), { status: 405 });
  assert.equal(bots.open(a).goals.list({ status: 'all' }).tasks.length, 0);
  assert.equal((await call(`/${a}/assistant/messages`, input))?.status, 202);
  for (const id of [a, b])
    assert.deepEqual((await call(`/${id}/assistant/receipt`))?.body, { id: input.id, accepted: id === a });
});

import { createBotV2 } from '../../src/modules/workbench/application/bot-v2.ts';
import { assistantStore } from '../../src/modules/workbench/persistence/assistant-store.ts';
import { setImmediate as turn } from 'node:timers/promises';

test('任务搜索的实例边界先于空间、归档和同名任务匹配，不能注入额外会话', async t => {
  const { root, bots } = setup(t), f = decisionFixture(t);
  const a = randomUUID(), b = randomUUID();
  const first = receiptFor(f).job, second = receiptFor(f).job;
  const store = (id: string) => assistantStore(() => path.join(root, 'agent-bot-v2', id));
  bots.create(a); bots.create(b);
  store(a).save({ ...first, archived: true });
  const original = { ...receiptFor(f).job, goal: '', discussion: {} };
  store(a).save(original);
  assert.deepEqual(store(a).jobs().map(j => j.id), [first.id], '讨论不进入执行集合');
  store(b).save(second);
  const search = (id: string, extra: Record<string, string> = {}) => botInstancesHttp(bots).handleTopLevel({
    request: { method: 'GET' }, pathname: `/api/v1/agent-bot-v2/instances/${id}/assistant/task-search`,
    searchParams: new URLSearchParams({ query: '校对', workspace: f.scope, ...extra }), authorizeRead() {},
  });
  assert.deepEqual((await search(a))?.body, [{ id: first.id }, { id: original.id }]);
  assert.deepEqual((await search(b))?.body, [{ id: second.id }]);
  assert.deepEqual((await search(a, { workspace: randomUUID() }))?.body, []);
  await assert.rejects(search(a, { conversation: second.conversation! }), /搜索条件无效/);
});

test('三角色原生快照忽略旧库调用记录，替换而不累加，跨实例隔离且重启保留', async t => {
  const { root, bots, reopen } = setup(t);
  const a = randomUUID(), b = randomUUID();
  bots.create(a);
  bots.create(b);
  const directory = (id: string) => path.join(root, 'agent-bot-v2', id);
  const file = (id: string) => path.join(directory(id), 'assistant.sqlite');
  const query = (id: string, authorizeRead = () => {}) => botInstancesHttp(bots).handleTopLevel({
    request: { method: 'GET' }, pathname: `/api/v1/agent-bot-v2/instances/${id}/assistant/cache-totals`,
    searchParams: new URLSearchParams(), authorizeRead,
  });
  const empty = null;
  await assert.rejects(query(a, () => { throw Error('denied'); }), /denied/);
  assert.deepEqual((await query(b))?.body, { answer: empty, decision: empty });
  assert.equal(existsSync(file(b)), false);

  const db = new DatabaseSync(file(a));
  try {
    db.exec('CREATE TABLE assistant_metrics(at INTEGER NOT NULL, body TEXT NOT NULL)');
    db.prepare('INSERT INTO assistant_metrics VALUES (?,?)').run(Date.now() - 8 * 86400000,
      JSON.stringify({ kind: 'call', role: 'check', usage: { input: 7448, cached: 0, nativeReusedBytes: 32000 } }));
  } finally { db.close(); }
  const before = readFileSync(file(a));
  const old = { answer: empty, decision: empty };
  assert.deepEqual((await query(a))?.body, old);
  assert.deepEqual(readFileSync(file(a)), before);

  const writer = assistantStore(() => directory(a), 'answer');
  writer.recordMetric({ kind: 'clear', role: 'answer' });
  assert.equal(bots.open(a).assistant.diagnostics('7d').check!.calls, 0);
  assert.deepEqual((await query(a))?.body, old);
  writer.recordMetric({ kind: 'call', role: 'answer', usage: { input: 100, cached: 10 } });
  writer.recordMetric({ kind: 'call', role: 'answer', usage: { input: 200 } });
  const planner = assistantStore(() => directory(a), 'decision');
  planner.recordMetric({ kind: 'call', role: 'decision', usage: { input: 2552, cached: 1000 } });
  planner.recordMetric({ kind: 'call', role: 'check', usage: { input: 5, cached: 6 } });
  assert.deepEqual((await query(a))?.body, old);
  const context = {usedTokens: 30, windowTokens: 100};
  writer.recordMetric({kind:'call',role:'answer',usage:{sessionCache:null,sessionWindow:context}});
  planner.recordMetric({kind:'call',role:'decision',usage:{sessionCache:null,sessionWindow:{...context, usedTokens:99}}});
  assert.deepEqual((await query(a))?.body, {...old, context});
  for (const cached of [90, 90, 10]) writer.recordMetric({ kind: 'call', role: 'answer', usage: { sessionCache: {input:100,cached} } });
  planner.recordMetric({kind:'call',role:'decision',usage:{sessionCache:{input:200,cached:0}}});
  planner.recordMetric({kind:'call',role:'check',usage:{sessionCache:{input:300,cached:250}}});
  const expected = {answer:{input:100,cached:10},decision:{input:200,cached:0},check:{input:300,cached:250}};
  assert.deepEqual((await query(a))?.body, expected);
  assert.deepEqual(reopen().open(a).assistant.cacheTotals(), expected);
  assert.deepEqual((await query(b))?.body, { answer: empty, decision: empty });
});

async function until(condition: () => boolean) {
  const end = Date.now() + 8000;
  while (!condition() && Date.now() < end) await turn();
  assert.ok(condition(), '没有收到预期事件');
}
for (const behavior of ['queue', 'steer', 'ended', 'unknown', 'multiple', 'no-steer']) {
  test(`V2 独立答复、转述与原轮结算：${behavior}`, async (t) => {
    const { root } = setup(t),
      scope = randomUUID(),
      id = randomUUID();
    const goals = createDevelopmentWorkbench(() => root);
    const first = Promise.withResolvers<void>();
    const order: string[] = [];
    const selection = { model: 'a::m', identity: 'identity', connection: 'codex' };
    let original = '';
    const app = createBotV2(
      id,
      () => root,
      goals,
      () => [scope],
      async () =>
        ({
          catalog: async () => ({
            models: [
              {
                id: 'a::m',
                accountId: 'a',
                modelId: 'm',
                accountIdentity: 'identity',
                available: true,
                provider: behavior === 'queue' ? 'test' : 'native-codex',
              },
            ],
          }),
          connections: {
            list: async () => ({
              connections: [
                {
                  id: 'codex',
                  enabled: true,
                  configPath: 'fixture',
                  capabilities: {
                    text: true,
                    restrictedSessions: { providers: ['native-codex','test'], steer: !['queue','no-steer'].includes(behavior) },
                  },
                },
              ],
            }),
          },
          conversations: {},
          async generate(input: any) {
            assert.equal(input.restricted?.instance, id);
            if (input.conversationId.includes(':answer:')) {
              order.push('answer');
              return '完整答复';
            }
            if (input.restricted?.steerRun) {
              assert.equal(original, input.restricted.steerRun);
              assert.match(input.prompt, /修改要求/);
              if (behavior === 'multiple') assert.match(input.prompt,/继续修改要求/);
              order.push('append');
              if (behavior === 'unknown') throw Error('lost');
              return behavior === 'ended' ? 'not-active' : `accepted:${input.runId}`;
            }
            order.push('decision');
            if (!original) {
              original = input.runId;
              await first.promise;
            }
            return JSON.stringify({ actions: [], answerOnly: true, state: [] });
          },
        }) as any,
      () => ({ [scope]: 'scope' }),
    );
    t.after(() => {
      first.resolve();
      app.stop();
    });
    const send = (text: string) =>
      app.accept({ ...message(text), mode: 'auto', assistant: selection, executor: selection, scopes: [scope] });
    app.start();
    send('开始核对');
    await until(() => !!original);
    send('修改要求');
    await until(() => app.view().messages.filter((m) => m.role === 'assistant').length === 2);

    if (behavior === 'multiple') {
      send('继续修改要求');
      await until(() => app.view().messages.filter(m => m.role==='assistant').length === 3);
    }
    if (!['queue','no-steer'].includes(behavior)) await until(() => order.includes('append'));
    if (behavior === 'multiple') {
      send('截止后追加');
      await until(() => app.view().messages.filter(m => m.role==='assistant').length === 4);
      assert.equal(order.filter(v=>v==='append').length,1);
    }
    assert.deepEqual(order.slice(0, 3), ['answer', 'decision', 'answer']);
    first.resolve();
    await until(() => app.view().pending === 0);
    assert.equal(
      order.filter((v) => v === 'decision').length,
      ['ended', 'queue', 'no-steer','multiple'].includes(behavior) ? 2 : 1,
    );
    assert.equal(app.view().jobs.length, 0);
    assert.equal(
      app.view().messages.some((m) => m.text.includes('未确认')),
      behavior === 'unknown',
    );
    assert.equal(assistantStore(() => root, 'decision').inbox().events.length, 0);
  });
}

test('大量空闲 V2 只登记身份，重启不创建运行时', (t) => {
  const { root } = setup(t);
  let calls = 0;
  const bots = botInstances(
    () => root,
    () => {
      calls++;
      throw Error('idle');
    },
  );
  for (let i = 0; i < 100; i++) bots.create(randomUUID());
  bots.start();
  bots.stop();
  bots.start();
  bots.stop();
  assert.equal(calls, 0);
  assert.equal(bots.list().length, 100);
});

import { botCapacity, scheduledPort } from '../../src/modules/workbench/application/bot-capacity.ts';
test('共享账号为答复预留容量，原轮追加不抢名额，已撤回的等待不重放', async () => {
  const wait = Promise.withResolvers<void>();
  const seen: string[] = [];
  const limit = botCapacity();
  const generate = limit(async (input) => {
    seen.push(input.runId);
    if (input.runId.startsWith('slow')) await wait.promise;
    return 'ok';
  });
  const abort = new AbortController();
  const call = (runId: string, role = 'decision', signal = new AbortController().signal) =>
    generate({
      accountId: 'a',
      modelId: 'm',
      runId,
      conversationId: `assistant:${role}:${runId}`,
      agentId: 'fixture',
      prompt: 'test',
      signal,
      ...(runId === 'append'
        ? { restricted: { instance: randomUUID(), role: 'decision' as const, steerRun: 'slow0' } }
        : {}),
    });
  const slow = [0, 1, 2].map((n) => call('slow' + n));
  const cancelled = call('cancelled', 'decision', abort.signal);
  const queued = call('queued');
  abort.abort();
  await assert.rejects(cancelled);
  await call('answer', 'answer');
  await call('append');
  assert.deepEqual(seen, ['slow0', 'slow1', 'slow2', 'answer', 'append']);
  wait.resolve();
  await Promise.all([...slow, queued]);
  assert.equal(seen.at(-1), 'queued');
});

test('原轮追加检查点尚未核实，恢复不重发、不派发', async (t) => {
  const { root } = setup(t),
    store = assistantStore(() => root, 'answer');
  const where = () => root;
  let generated = 0;
  const app = createBotV2(
    randomUUID(),
    where,
    createDevelopmentWorkbench(where),
    () => [],
    async () =>
      ({
        generate: async () => {
          generated++;
          return '不应调用';
        },
      }) as any,
  );
  t.after(() => app.stop());
  app.accept(message('第一条'));
  app.accept(message('更正'));
  const { stamp, events } = store.inbox();
  const steering = randomUUID();
  for (const e of events) {
    e.steering = steering;
    e.answered = true;
  }
  assert.equal(
    store.batch(stamp, events, false, () => [], { text: '检查点' }),
    true,
  );
  app.start();
  await until(() => app.view().pending === 0);
  assert.equal(generated, 0);
  assert.equal(app.view().jobs.length, 0);
  assert.match(app.view().messages.at(-1)!.text, /追加轮次未能确认/);
});

import { assistantWindows } from '../../src/modules/workbench/application/assistant-window.ts';
test('诊断区分缺样、零值与嵌套的首段输出，排除模型正文', () => {
  const windows = assistantWindows();
  windows.record('answer', { timings: { generationMs: 12, firstTextMs: 0, providerFirstTextMs: 4, gatewayReadyMs: 0, gatewayMs: 7, providerReturnMs: -1, secret: '不得保留' } as any });
  windows.record('answer', { timings: { generationMs: 6 } });
  const stats = windows.diagnostics().answer!.stages;
  assert.deepEqual(stats.generationMs, { samples: 2, totalMs: 18, lastMs: 6 });
  assert.equal(stats.firstTextMs!.samples, 1);
  assert.equal(stats.firstTextMs!.lastMs, 0);
  assert.equal(stats.threadMs, undefined);
  assert.equal(stats.secret, undefined);
  assert.equal(stats.providerFirstTextMs!.lastMs, 4);
  assert.equal(stats.gatewayMs!.samples, 1);
  assert.equal(stats.gatewayReadyMs!.lastMs, 0);
  assert.equal(stats.providerReturnMs, undefined);
});

function routed(t: TestContext, answer: (text: string) => string, block?: Promise<void>) {
  const { root } = setup(t), scope = randomUUID(), calls: string[] = [];
  const pick = { model:'a::m', identity:'identity', connection:'generic' };
  const app = createBotV2(randomUUID(), () => root, createDevelopmentWorkbench(() => root), () => [scope], async () => ({
    catalog: async () => ({models:[{id:pick.model,accountId:'a',modelId:'m',accountIdentity:'identity',available:true,provider:'other'}]}),
    connections:{ list:async () => ({connections:[{id:pick.connection,enabled:true,configPath:'fixture',capabilities:{text:true,restrictedSessions:{providers:['other'],steer:false}}}]}) },
    conversations:{},
    async generate(input: any) {
      const role = input.conversationId.split(':')[1];
      calls.push(role);
      if (role === 'answer') return answer(input.prompt);
      await block;
      return JSON.stringify({actions:[],answerOnly:true,state:[]});
    },
  }) as any, () => ({ [scope]: 'scope' }));
  const send = (text: string, mode:'auto'|'chat'='auto') => app.accept({ ...message(text),mode,assistant:pick,
    ...(mode === 'auto' ? {scopes:[scope],executor:pick} : {}) });
  t.after(() => app.stop());
  return {app,calls,send,root};
}
for (const [title,raw,decision] of [
  ['那就取消吧','{"text":"取消预览特殊逻辑，保留展示。","needsDecision":true}',true],
  ['停止','{"text":"这是界面文案。","needsDecision":false}',false],
  ['纯问候','{"text":"早上好","needsDecision":false}',false],
  ['混合交办','{"text":"我来核对","needsDecision":true}',true],
  ['旧格式','早上好',true], ['缺少分流','{"text":"收到"}',true],
  ['错误类型','{"text":"收到","needsDecision":"false"}',true],
  ['矛盾字段','{"text":"收到","needsDecision":false,"actions":[]}',true],
  ['撤回「旧要求」','{"text":"收到","needsDecision":false}',false],
  ['恢复归档目标','{"text":"收到","needsDecision":false}',false],
] as const) test(`同轮分流：${title}`,async t => {
  const {app,calls,send,root} = routed(t, prompt => { assert.match(prompt,/needsDecision/); return raw; });
  send(title);
  await app.step();
  assert.deepEqual(calls,decision?['answer','decision']:['answer']);
  const v=app.view();
  assert.equal(v.pending,0);
  assert.equal(v.jobs.length,0);
  assert.equal(v.messages.filter(m=>m.role==='assistant').length,1);
  assert.doesNotMatch(v.messages.at(-1)!.text,/needsDecision/);
  for (const lane of ['answer','decision'] as const) assert.equal(assistantStore(()=>root,lane).inbox().events.length,0);
});
test('仅主聊拒绝转述；同批交办不能被单一免决策标志吞掉',async t => {
  const {app,calls,send}=routed(t,prompt=>JSON.stringify({text:'收到',needsDecision:!prompt.includes('needsDecision')}));
  send('只聊天','chat'); await app.step();
  assert.deepEqual(calls,['answer']);
  send('查一下'); send('早上好'); await app.step();
  assert.deepEqual(calls,['answer','answer','decision']);
});
test('旧决策仍运行时问候独立结算，不追加也不等决策',async t => {
  const gate=Promise.withResolvers<void>();
  const {app,calls,send}=routed(t,prompt=>JSON.stringify({text:'收到',needsDecision:!prompt.includes('早上好')}),gate.promise);
  t.after(()=>gate.resolve()); app.start(); send('检查说明');
  await until(()=>calls.includes('decision'));
  send('早上好'); await until(()=>app.view().messages.filter(m=>m.role==='assistant').length===2);
  assert.equal(app.view().pending,1);
  gate.resolve();await until(()=>!app.view().pending);
  assert.deepEqual(calls,['answer','decision','answer']);
});

for (const lane of ['answer','decision'] as const) test(`重启遇到未确认的${lane}请求：只结算原批，不重放，也不吞新输入`, async t => {
  const {root,send,calls,app}=routed(t,()=>'{"text":"新答复","needsDecision":false}');
  send('原请求');
  const out=assistantStore(()=>root,'answer');
  if(lane==='decision') {
    const {stamp,events}=out.inbox();events[0]!.answered=true;
    assert.ok(out.batch(stamp,events,false,()=>[],{text:'转述'}));
  }
  const store=assistantStore(()=>root,lane);
  const {stamp,events}=store.inbox();
  assert.ok(store.claimGeneration(stamp,events,randomUUID()));
  assert.equal(store.claimGeneration(stamp,events,randomUUID()),false);
  app.start(); await until(()=>!app.view().pending);
  assert.deepEqual(calls,[]);
  assert.match(app.view().messages.at(-1)!.text,/未确认/);
  send('新消息'); await until(()=>!app.view().pending);
  assert.deepEqual(calls,['answer']);
});
test('消息落盘后漏唤醒，查看当前实例能补偿，重复读取不会重放',async t=>{
  const {root,app,calls}=routed(t,()=>'正常答复');
  app.start(); await turn();
  const other=createBotV2(randomUUID(),()=>root,createDevelopmentWorkbench(()=>root),()=>[],async()=>{throw Error('offline');});
  other.accept(message('孤立事件'));
  assert.equal(app.view().pending,1);
  app.view(); app.view();
  await until(()=>!app.view().pending);
  assert.deepEqual(calls,['answer']);
});
test('模型超时没有失败回执时不自动补发', async t=>{
  const {send,app,calls}=routed(t,()=>{throw new DOMException('timeout','TimeoutError');});
  send('工作要求'); await app.step(); await app.step();
  assert.deepEqual(calls,['answer']);assert.equal(app.view().pending,0);
  assert.match(app.view().messages.at(-1)!.text,/未确认/);
});

import { planningPort } from '../../src/modules/workbench/application/bot-sessions.ts';
test('同批模型和连接并行准备，下一次读取不沿用旧身份',async()=>{
  const catalog=Promise.withResolvers<{models:never[]}>();let reads=0;
  const port=planningPort({catalog:()=>catalog.promise,connections:{list:async()=>{reads++;return {connections:[]};}}} as any);
  const promise=port.catalog();await turn();assert.equal(reads,1);
  catalog.resolve({models:[]});await promise;await port.connections.list();assert.equal(reads,1);
  await port.connections.list();assert.equal(reads,2);
});
test('同一账号前台连续排满仍能让后台推进，两个类别各自保序', async()=>{
  const gates = Array.from({length:4},()=>Promise.withResolvers<void>());
  const seen:string[]=[];
  const generate=botCapacity()(async req=>{
    seen.push(req.runId);
    if(req.runId.startsWith('hold')) await gates[Number(req.runId.slice(4))]!.promise;
    return 'ok';
  });
  const call=(runId:string,role='answer')=>generate({runId,accountId:'a',modelId:'m',agentId:'mock',prompt:'p',
    conversationId:`assistant:${role}:${runId}`,signal:new AbortController().signal});
  const active=gates.map((_,i)=>call('hold'+i));await turn();
  const queued=[call('work','decision'),...['1','2','3','4','5'].map(id=>call(id))];
  gates[0]!.resolve();await Promise.all(queued);
  assert.deepEqual(seen.slice(4),['1','2','3','work','4','5']);
  for(const gate of gates)gate.resolve();await Promise.all(active);
});

test('没有上下文的继续：已问过归属时不再补系统通知',async t=>{
  const {root}=setup(t),scope=randomUUID(),calls:string[]=[];
  const pick={model:'a::m',identity:'identity',connection:'generic'};
  const app=createBotV2(randomUUID(),()=>root,createDevelopmentWorkbench(()=>root),()=>[scope],async()=>({
    catalog:async()=>({models:[{id:pick.model,accountId:'a',modelId:'m',accountIdentity:'identity',available:true,provider:'other'}]}),
    connections:{list:async()=>({connections:[{id:pick.connection,enabled:true,configPath:'fixture',capabilities:{text:true,restrictedSessions:{providers:['other'],steer:false}}}]})},
    conversations:{},generate:async(req:any)=>{
      calls.push(req.conversationId.split(':')[1]);
      if(calls.length===1) return '{"text":"请问继续哪一项工作？","needsDecision":true}';
      if(calls.length===2){
        assert.deepEqual(Object.keys(req.restricted.replay.directory),[scope]);
        return '{"actions":[],"question":"请指明工作","state":[]}';
      }
      return '-';
    },
  }) as any);
  t.after(()=>app.stop());app.accept({...message('继续'),mode:'auto',scopes:[scope],assistant:pick,executor:pick});
  await app.step();assert.deepEqual(calls,['answer','decision','answer']);
  assert.deepEqual(app.view().messages.map(m=>m.role),['user','assistant']);assert.equal(app.view().pending,0);
});

for (const mode of ['chat', 'auto'] as const) {
  test(`V2 同范围附件复用原生会话，旧预览字段不改变普通输入的线程：${mode}`, async (t) => {
    const { root } = setup(t);
    const scope = randomUUID();
    const pick = { model: 'a::m', identity: 'identity', connection: 'runtime' };
    const requests: { role: string; visibility: string; prompt: string }[] = [];
    const app = createBotV2(
      randomUUID(), () => root, createDevelopmentWorkbench(() => root), () => [scope],
      async () => ({
        catalog: async () => ({ models: [{
          id: pick.model, accountId: 'a', modelId: 'm', accountIdentity: pick.identity, available: true, provider: 'example',
        }] }),
        connections: { list: async () => ({ connections: [{
          id: pick.connection, configPath: 'fixture', enabled: true,
          capabilities: { text: true, restrictedSessions: { providers: ['example'], steer: true } },
        }] }) },
        conversations: {},
        async generate({ restricted, prompt, onUsage }: any) {
          const cached = restricted.keepWarm ? (restricted.role === 'answer' ? 70 : 40) : 99;
          if (!prompt.includes('缺少全部用量')) {
            onUsage({input:10, cached:1, sessionCache:(!restricted.keepWarm && prompt.includes('临时不报用量')) || prompt.includes('仅网关统计') ? undefined : {input:100,cached}});
          }
          requests.push({ role: restricted.role, visibility: restricted.visibility, prompt });
          if (restricted.role === 'decision') return '{"actions":[],"state":[],"answerOnly":true}';
          return JSON.stringify({
            text: '已收到', needsDecision: true, readings: [{ title: '详情', markdown: '一次性阅读正文' }],
          });
        },
      }) as any,
    );
    t.after(() => app.stop());
    async function send(extra = {}) {
      app.accept({ ...message('请核对'), mode, scopes: [scope], assistant: pick, executor: pick, ...extra });
      await app.step();
      assert.equal(app.view().pending, 0);
    }
    await send();
    const original = app.view().messages.at(-1)!.id;
    const file = { name: 'a.txt', mimeType: 'text/plain', data: Buffer.from('仅本条附件原文').toString('base64') };
    const expected = {answer:{input:100,cached:70},decision:mode === 'auto' ? {input:100,cached:40} : null};
    assert.deepEqual(app.cacheTotals(),expected);
    await send({ files: [file] });
    await send({ files: [file] });
    assert.deepEqual(app.cacheTotals(),expected);
    await send({ files: [file], text: '临时不报用量' });
    assert.deepEqual(app.cacheTotals(),expected);
    await send({ recentReading: { message: original, index: 0 } });
    await send();
    assert.deepEqual(app.cacheTotals(),expected);
    for (const role of mode === 'auto' ? ['answer', 'decision'] : ['answer']) {
      const turns = requests.filter(r => r.role === role);
      assert.equal(turns.length, 6);
      assert.match(turns[1]!.prompt, /仅本条附件原文/);
      assert.doesNotMatch(turns[4]!.prompt, /一次性阅读正文|recentReading/);
      assert.equal(turns[4]!.visibility, turns[0]!.visibility);
      assert.doesNotMatch(turns[5]!.prompt, /仅本条附件原文|一次性阅读正文/);
      assert.equal(turns[0]!.visibility, turns[5]!.visibility);
      assert.equal(new Set(turns.map(r => r.visibility)).size, 1);
    }
    for (const text of ['仅网关统计','缺少全部用量']) {
      await send({text});
      assert.deepEqual(app.cacheTotals(),{answer:null,decision:null});
    }
  });
}

test('生成名额等待与 Harness 处理时间分别计量，只在原用量回调上附加', async () => {
  const windows = assistantWindows();
  const generate = botCapacity()(async request => {
    request.onUsage?.({ timings: { harnessMs: 9, gatewayArrivalMs: 3, providerReturnMs: 1 } });
    return 'ok';
  });
  await generate({ accountId: 'a', modelId: 'm', runId: 'r', agentId: 'test', conversationId: 'assistant:answer:r',
    prompt: 'p', signal: new AbortController().signal, onUsage: u => windows.record('answer', u) });
  const result = windows.diagnostics().answer!;
  assert.equal(result.calls, 1);
  assert.equal(result.stages.capacityMs!.samples, 1);
  assert.equal(result.stages.harnessMs!.lastMs, 9);
  assert.equal(result.stages.gatewayArrivalMs!.lastMs, 3);
  assert.equal(result.stages.providerReturnMs!.lastMs, 1);
});

test('无关在办事项不影响精简答复，稳定部分不包含当前原文', async t => {
  const { root } = setup(t), scope = randomUUID(), goals = createDevelopmentWorkbench(() => root);
  const pick = { model:'a::m', identity:'identity', connection:'runtime' };
  const calls: { prefix:string; turn:string }[] = [];
  const long = '条件和依据。'.repeat(500);
  const detail = { title: '条件对比', markdown: long };
  const app = createBotV2(randomUUID(), () => root, goals, () => [scope], async () => ({
    catalog:async () => ({models:[{id:pick.model, accountId:'a', modelId:'m', accountIdentity:pick.identity, available:true, provider:'example'}]}),
    connections:{list:async () => ({connections:[{id:pick.connection, enabled:true, configPath:'fixture',
      capabilities:{text:true, images:true, restrictedSessions:{providers:['example'],steer:true,images:true}}}]})},
    conversations:{},
    generate:async ({prompt,restricted}:any) => {
      assert.equal(restricted.role,'answer');
      calls.push({prefix:prompt.slice(0,restricted.stablePrefix), turn:prompt.slice(restricted.stablePrefix)});
      if (calls.length === 2) return JSON.stringify({ text: long, needsDecision: false });
      return JSON.stringify({ text: '已知事实', needsDecision: false, readings: [detail] });
    },
  }) as any, () => ({[scope]: "测试空间"}));
  t.after(() => app.stop());
  const send = async (text:string) => {
    app.accept({ ...message(text), mode:'auto', scopes:[], routing:'task', assistant:pick, executor:pick });
    await app.step();
  };
  await send('甲问候');
  assert.deepEqual(app.view().messages.at(-1)?.readings, [detail]);
  await send('乙问候');
  assert.equal(app.view().messages.at(-1)?.text, long, '长正文不触发截断或重新生成');
  goals.create({title:'在办事项', expected:'需要检查的内容', workspaceIds:[scope], status:'active'});
  await send('询问已有进度');
  assert.equal(calls.length,3);
  for (const {prefix} of calls) {
    assert.match(prefix, /简单问题自然简答.*复杂答复结论先行.*分级标题.*列表.*简表/);
    assert.match(prefix, /默认只用气泡回答.*连续追问.*独立阅读价值.*可预览文档/);
    assert.match(prefix, /"needsDecision":true\}.*决定附文后才追加 "readings":\[\{"title":.*"markdown"/);
    assert.doesNotMatch(prefix, /sourceTask/);
  }
  assert.match(calls[0]!.prefix,/needsDecision/);
  assert.doesNotMatch(calls[0]!.prefix,/甲问候/);
  assert.match(calls[0]!.turn,/甲问候/);
  assert.ok(calls[1]!.prefix.startsWith(calls[0]!.prefix));
  assert.match(calls[1]!.prefix,/甲问候/);
  assert.match(calls[1]!.turn,/乙问候/);
  assert.doesNotMatch(calls[2]!.prefix,/在办事项/);
  assert.doesNotMatch(calls[2]!.turn,/在办事项/);
  assert.ok(calls[2]!.prefix.startsWith(calls[0]!.prefix));
});

test('V2 活动可按需附带同一实例的公开状态，旧客户端只收到变化标志', async t => {
  const { bots } = setup(t), api = botInstancesHttp(bots);
  const a = randomUUID(), b = randomUUID();
  bots.create(a); bots.create(b);
  const assistant = bots.open(a).assistant;
  const revision = assistant.view().activityRevision;
  const { EventEmitter } = await import('node:events');
  const socket = new EventEmitter();
  const query = async (include: boolean, authorizeRead = () => {}) => (await api.handleTopLevel({
    pathname: `/api/v1/agent-bot-v2/instances/${a}/assistant/activity`,
    request: { method: 'GET', socket }, authorizeRead,
    searchParams: new URLSearchParams({ revision, ...(include ? { includeState: '1' } : {}) }),
  }))?.body;
  await assert.rejects(query(true, () => { throw Error('拒绝'); }), /拒绝/);
  const pending = query(true);
  bots.open(b).assistant.accept(message('乙消息'));
  assistant.accept(message('甲消息'));
  assert.deepEqual(await pending, { changed: true, state: assistant.view() });
  assert.deepEqual(await query(false), { changed: true });
  assert.equal(socket.listenerCount('close'), 0);
  assert.deepEqual(assistant.view().messages.map(m => m.text), ['甲消息']);
  let authorized = true;
  const revoked = query(true, () => { if (!authorized) throw Error('已失效'); });
  authorized = false;
  await assert.rejects(revoked, /已失效/);
  assert.equal(socket.listenerCount('close'), 0);
  bots.stop();
});

import type { AssistantPort, Job } from '../../src/modules/workbench/application/assistant-contract.ts';

function decisionFixture(t: TestContext, spaces = 1, limit = botCapacity(), writeReport = false, assistantSpace = false,
  answer = '{"text":"我会核对。","needsDecision":true}') {
  const { root } = setup(t), scope = randomUUID(), id = randomUUID();
  const scopes = [...(spaces ? [scope] : []), ...Array.from({length: spaces - 1}, () => randomUUID()), ...(assistantSpace ? [id] : [])];
  const goals = createDevelopmentWorkbench(() => root, undefined, () => realpathSync(root));
  const store = assistantStore(() => root, 'execution');
  const pick = { model: 'a::m', identity: 'identity', connection: 'runtime' };
  const calls: Parameters<AssistantPort['generate']>[0][] = [];
  const stages: typeof calls = [];
  const routing: {route:string; confirm:string | string[]} = { route: '{"review":true}', confirm: '{"adopt":true}' };
  const port = {
    catalog: async () => ({ models: [{id:pick.model, accountId:'a', modelId:'m', accountIdentity:pick.identity, available:true, provider:'example'}] }),
    connections: { list: async () => ({ connections: [{id:pick.connection, enabled:true, configPath:'fixture',
      capabilities:{text:true, images:true, restrictedSessions:{providers:['example'],steer:true,images:true}}}] }) },
    conversations: {},
    generate: async () => JSON.stringify({standalone:1, title:'菜单核查', work:'只读核查菜单并给出结论'}),
  } as unknown as AssistantPort;
  const app = createBotV2(id, () => root, goals, () => scopes, async () => scheduledPort({...port,
    async generate(request) {
      stages.push(request);
      if (request.prompt.includes('"source":"receipt_route"')) return routing.route;
      if (request.prompt.includes('"source":"review_result"')) return Array.isArray(routing.confirm) ? routing.confirm.shift()! : routing.confirm;
      calls.push(request);
      if (request.restricted?.role === 'answer' && !request.imageDataUrls?.length && !(writeReport && request.prompt.includes('goal_report')) && !request.prompt.includes('"source":"release_summary"')) return answer;
      return port.generate(request);
    },
  }, limit), () => Object.fromEntries(scopes.map((s,i) => [s,'空间'+i])));
  t.after(() => app.stop());
  const input = {...message('核对菜单，不修改。'), mode:'auto' as const, routing:'task' as const, assistant:pick, executor:pick};
  return {app, store, goals, pick, input, scope, scopes, calls, stages, routing, port, root};
}

test('同一助手由聊天切换到任务并引用用户消息，复用答复线程且不传递旧授权', async t => {
  const f = decisionFixture(t);
  const first = {...f.input,mode:'chat' as const};
  f.app.accept(first);
  await f.app.step();
  f.app.accept({...first,id:randomUUID(),replyTo:first.id});
  await f.app.step();
  f.app.accept({...f.input,id:randomUUID()});
  await f.app.step();
  const answers = f.stages.filter(r=>r.restricted?.role==='answer');
  assert.equal(answers.length,3);
  assert.ok(answers.every(r=>r.restricted?.keepWarm && r.restricted.visibility===answers[0]!.restricted?.visibility));
});

test('引用设计答复说那就取消吧：决策前主聊已答复，按设计修改排队而非停止', async t => {
  const {app, store, input, scope, calls, port} = decisionFixture(t);
  app.accept({...input, mode:'chat', executor:undefined, text:'无需为预览设计特殊逻辑'});
  await app.step();
  const prior = app.view().messages.at(-1)!;
  const id = randomUUID();
  port.generate = async () => {
    const reply = app.view().messages.at(-1)!;
    assert.equal(reply.role, 'assistant');
    assert.equal(reply.id, `answer:${id}`);
    assert.equal(store.jobs().length, 0);
    return JSON.stringify({actions:[{kind:'new',scope,title:'预览',expected:'保留展示',brief:'移除预览特殊逻辑'}], instructionIds:[id]});
  };
  app.accept({...input,id,replyTo:prior.id,text:'那就取消吧'});
  await app.step();
  assert.deepEqual(calls.slice(-2).map(r => r.restricted?.role), ['answer','decision']);
  assert.equal(store.jobs()[0]?.phase, 'queued');
  assert.equal(store.jobs()[0]?.assignment, '移除预览特殊逻辑');
});

test('V2 单项分工只需一次决策，原话原样交给所选执行模型并保留为有效要求', async t => {
  const {app, store, goals, pick, input, scope, calls} = decisionFixture(t);
  app.accept(input);
  await app.step();
  assert.deepEqual(calls.map(r => r.restricted?.role), ['answer','decision']);
  assert.match(calls[1]!.prompt, /standalone/);
  assert.match(calls[1]!.prompt, /分工和预期保留用户明确要求，不自定方案、验证清单或验收条件/);
  assert.match(calls[1]!.prompt, /work 同时作为分工和预期，遵守 brief 规则/);
  assert.match(calls[1]!.prompt, /我会核对/);
  assert.equal(app.view().pending, 0);
  const jobs = store.jobs();
  assert.equal(jobs.length, 1);
  const job = jobs[0]!;
  assert.equal(job.phase, 'queued');
  assert.equal(job.scope, scope);
  assert.deepEqual(job.selection, pick);
  assert.deepEqual(job.sources, [input.id]);
  assert.ok(job.prompt.includes(input.text));
  assert.equal(goals.read(job.goal).expected, job.assignment);
  assert.equal(job.prompt.split(job.assignment!).length, 2, '快捷分工不在目标背景中重复预期');
  assert.equal(Object.hasOwn(app.view().jobs[0]!, 'promptGoalDigest'), false);
  assert.deepEqual(store.instructions(job.goal), [input.text]);
});

test('多个空间只接受明确身份，任务和目标绑定仍由宿主核对', async t => {
  const {app, input, port, scopes, store, goals} = decisionFixture(t, 2);
  const old = goals.create({title:'已有工作',expected:'保持原样',workspaceIds:scopes,status:'active'});
  port.generate = async () => JSON.stringify({standalone:scopes[1], title:'菜单核查', work:'只读核查菜单'});
  app.accept(input);
  await app.step();
  assert.equal(store.jobs()[0]!.scope, scopes[1]);
  assert.notEqual(store.jobs()[0]!.goal, old.id);
  assert.equal(goals.read(old.id).revision, old.revision);
});

for (const example of ['ambiguous', 'foreign', 'mixed', 'missing', 'pinned', 'batch'] as const) {
  test(`独立分工不能绕过完整决定或扩大范围：${example}`, async t => {
    const {app, goals, input, port, store, scope} = decisionFixture(t, example === 'ambiguous' ? 2 : 1);
    const old = goals.create({title:'旧目标',expected:'不改变',workspaceIds:[scope],status:'active'});
    port.generate = async () => JSON.stringify({standalone:example === 'foreign' ? randomUUID() : 1,
      title:'核查',work:example === 'missing' ? '' : '检查', ...(example === 'mixed' ? {actions:[]} : {})});
    app.accept({...input, ...(example === 'pinned' ? {goal:old.id, goalRevision:old.revision} : {})});
    if (example === 'batch') app.accept({...input, id:randomUUID()});
    await app.step();
    assert.equal(store.jobs().length,0);
    assert.equal(goals.list({status:'open'}).tasks.length,1);
    assert.equal(goals.read(old.id).revision,old.revision);
  });
}

function receiptFor(f:ReturnType<typeof decisionFixture>, index = 0, existing?:ReturnType<typeof f.goals.read>) {
  const goal = existing ?? f.goals.create({title:'图纸'+index,expected:'核对图纸',status:'active',workspaceIds:[f.scope]});
  const conversation: string = randomUUID(), run=randomUUID(), revision=randomUUID();
  const job: Job = { id:randomUUID(), version:0, title:'校对'+index, goal:goal.id, scope:f.scope, goalRevision:goal.revision,
    selection:f.pick, assistant:f.pick, review:false, sources:[], request:randomUUID(), prompt:'核对图纸', phase:'checking',
    requests:[], links:[], attempts:0, closings:0, failures:0, updated:Date.now(), lastSequence:0, conversation,run,revision };
  const view = { id:conversation, workspaceId:f.scope,revision,requests:[],entries:[],run:{id:run,status:'completed',accepted:true,tools:[]} };
  const collect=(files:string[]=[], bound=false)=>f.store.collect(job,{task:job.id, goal:goal.id,scope:f.scope,conversation,run,
    assignment:job.title,status:'completed',sources:[],requests:bound?[job.request]:[],final:'已核对',steps:[],files});
  return {job,goal,view,collect};
}

test('仅主聊按引用目标回顾：不捎带同空间其他目标，已移除的空间不能继续读回执', async t => {
  const f = decisionFixture(t, 2);
  const a = receiptFor(f), b = receiptFor(f, 1);
  for (const r of [a, b]) {
    r.job.phase = 'blocked';
    assert.ok(r.collect());
  }
  const ask = () => f.app.accept({...f.input, id:randomUUID(), mode:'chat', text:'完整回顾',
    goal:a.goal.id, goalRevision:a.goal.revision});
  ask();
  await f.app.step();
  const snapshot = () => JSON.parse(f.calls.at(-1)!.prompt.split('\n').at(-1)!);
  assert.deepEqual(snapshot().receipts.map((r: any) => r.run), [a.job.run]);
  assert.doesNotMatch(f.calls.at(-1)!.prompt, new RegExp(b.job.run!));
  ask();
  f.scopes.shift();
  await f.app.step();
  assert.deepEqual(snapshot().receipts, []);
  assert.deepEqual(f.calls.map(c => c.restricted?.role), ['answer', 'answer']);
  assert.equal(f.store.get(a.job.id).phase, 'blocked');
});

for (const independent of [true,false]) test(`生成中插入回执：${independent?'独立分工照常保存':'不使用涉及原目标的过期决定'}`,async t=>{
  const f=decisionFixture(t), receipt=receiptFor(f);
  f.port.generate=async()=>{
    assert.ok(receipt.collect());
    return JSON.stringify(independent ? {standalone:1,title:'菜单',work:'核查菜单'} : {
      actions:[{kind:'new', goal:receipt.goal.id, scope:f.scope, title:'图纸',expected:'核对图纸',brief:'补查'}],
      state:[{goal:receipt.goal.id,revision:receipt.goal.revision,next:'active'}],
    });
  };
  f.app.accept(f.input);
  await f.app.step();
  const queued=f.store.jobs().filter(j=>j.phase==='queued');
  assert.equal(queued.length,independent?1:0);
  if(independent){
    assert.notEqual(queued[0]!.goal,receipt.goal.id);
    assert.equal(f.app.view().pending,0);
  }
  assert.equal(f.store.receipts([receipt.job.id]).length,1);
  assert.equal(f.goals.read(receipt.goal.id).revision,receipt.goal.revision);
  assert.equal(f.calls.length,2);
});

test('同账号的后台复核和汇报不能占满转述、答复名额；连续交办也给复核机会', async () => {
  const capacity=botCapacity(), seen:string[]=[];
  const gates=Array.from({length:4},()=>Promise.withResolvers<void>());
  const invoke:AssistantPort['generate']=async req=>{
    seen.push(req.runId);
    if(req.runId.startsWith('hold'))await gates[Number(req.runId.slice(4))]!.promise;
    return 'ok';
  };
  const call=(runId:string, role='decision', receipt=false)=>capacity(invoke,receipt?'receipt':'user')({runId,
    accountId:'a',modelId:'m',agentId:'fixture',conversationId:`assistant:${role}:${runId}`,prompt:'',signal:new AbortController().signal});
  const held=[call('hold0','decision',true),call('hold1','answer',true)];
  const queued=call('report','answer',true);
  held.push(call('hold2'),call('hold3','answer'));
  await turn();
  assert.deepEqual(seen,['hold0','hold1','hold2','hold3']);
  const work=['1','2','3','4','5'].map(id=>call(id));
  gates[0]!.resolve();
  await Promise.all([...work,queued]);
  assert.deepEqual(seen.slice(4),['1','2','3','report','4','5']);
  for(const gate of gates)gate.resolve();
  await Promise.all(held);
});

test('复核尚未结束时前台可答复并完成交办，积压回执仍按序推进',async t=>{
  const f=decisionFixture(t), gate=Promise.withResolvers<void>();
  const receipts=Array.from({length:6},(_,i)=>receiptFor(f,i));
  for(const r of receipts)assert.ok(r.collect());
  const reads = new Map<string, (typeof receipts)[number]['view']>(receipts.map(r => [r.view.id, r.view]));
  let sends=0;
  f.port.conversations={read:async (_:string,id:string)=>reads.get(id),readDraft:async()=>{
    sends++; throw Error('isolated execution');
  }} as unknown as AssistantPort['conversations'];
  let checks=0;
  const generate=f.port.generate;
  f.port.generate=async request=>{
    if(!request.prompt.includes('goal_review'))return generate(request);
    checks++;
    await gate.promise;
    return JSON.stringify({verdict:'deliver',retention:'idle',summary:'已核对',notify:false,missingRequired:[]});
  };
  t.after(()=>gate.resolve());
  f.app.start();
  await until(()=>checks===1);
  f.app.accept(f.input);
  await until(()=>f.app.view().messages.some(m=>m.id==='answer:'+f.input.id));
  await until(()=>f.app.view().jobs.some(j=>j.title==='菜单核查'));
  assert.equal(checks,1);
  const decisions=f.calls.filter(r=>r.restricted?.role==='decision');
  assert.ok(decisions.length>=2);
  assert.ok(!decisions[1]!.prompt.includes('goal_review'));
  assert.notEqual(decisions[0]!.restricted!.visibility,decisions[1]!.restricted!.visibility);
  gate.resolve();
  await until(()=>receipts.every(r=>f.store.get(r.job.id).phase==='delivered'));
  assert.equal(f.store.jobs().length,receipts.length+1);
  assert.equal(sends,1);
  assert.ok(checks <= receipts.length+1, 'queued stale reviews must not spend a model turn');
});

for (const same of [true,false]) test(`复核等待期间新回执只使原目标的证据过期：${same?'同目标':'另一目标'}`, async t=>{
  const f=decisionFixture(t), a=receiptFor(f), b=receiptFor(f,1,same?a.goal:undefined);
  assert.ok(a.collect());
  f.port.conversations={read:async ()=>a.view} as unknown as AssistantPort['conversations'];
  let checks=0;
  f.port.generate=async ()=>{
    checks++;
    assert.ok(b.collect());
    return JSON.stringify({verdict:'deliver',retention:'idle',summary:'已核对',notify:false,missingRequired:[]});
  };
  await f.app.step();
  assert.equal(checks,1);
  assert.equal(f.store.get(a.job.id).phase,same?'checking':'delivered');
  assert.equal(f.store.get(b.job.id).phase,'checking');
  assert.equal(f.store.receipts([a.job.id,b.job.id]).length,2);
});

test('停止实例后不启动排队的回执复核，原始证据仍可读', async t=>{
  const f=decisionFixture(t), gate=Promise.withResolvers<void>();
  const receipts=Array.from({length:5},(_,i)=>receiptFor(f,i));
  for(const r of receipts)assert.ok(r.collect());
  f.port.conversations={read:async (_:string,id:string)=>receipts.find(r=>r.view.id===id)!.view} as unknown as AssistantPort['conversations'];
  let calls=0;
  f.port.generate=async request=>{
    calls++;
    await gate.promise;
    request.signal.throwIfAborted();
    return '';
  };
  const stepping=f.app.step();
  await until(()=>calls===1);
  f.app.stop();
  gate.resolve();
  await stepping;
  assert.equal(calls,1);
  assert.equal(f.store.receipts(receipts.map(r=>r.job.id)).length,receipts.length);
});

// Exercise live job subscriptions: the visibility writes made by archiveGoal
// notify the same app before the last version check, not just after step().
for (const race of ['自身通知', '外部变更', '主聊新输入'])
  test(`V2 双任务收尾通知：${race}`, async (t) => {
    const external = race !== '自身通知';
    const f = decisionFixture(t),
      a = receiptFor(f),
      b = receiptFor(f, 1, a.goal);
    const reviews = randomUUID(),
      events = new EventEmitter();
    const input = { ...message('核对两份图纸并归档'), assistant: f.pick };
    f.app.accept(input);
    await f.app.step();
    const views = new Map<string, typeof a.view & { archived: boolean; hidden: boolean }>(
      [a, b].map(r => [r.view.id, { ...r.view, archived: false, hidden: false }]),
    );
    for (const r of [a, b]) {
      r.job.sources = [input.id];
      r.job.lifecycle = { id: reviews, mode: 'finish', archiveRequested: true, userRequested: true, run: r.job.run };
      assert.ok(r.collect());
    }
    let checks = 0;
    let answeredDuringArchive = false;
    const writes: boolean[] = [];
    f.port.subscribe = (async (_scope: string, id: string) => {
      const end = new AbortController();
      return { events: on(events, id, { signal: end.signal }), close: () => end.abort() };
    }) as unknown as AssistantPort['subscribe'];
    f.port.conversations = {
      read: async (_scope: string, id: string) => structuredClone(views.get(id)),
      update: async (
        _scope: string,
        id: string,
        change: { expectedRevision: string; archived: boolean; hidden: boolean },
      ) => {
        const v = views.get(id)!;
        assert.equal(v.revision, change.expectedRevision);
        writes.push(change.archived);
        Object.assign(v, { archived: change.archived, hidden: change.hidden, revision: randomUUID() });
        const response = structuredClone(v);
        events.emit(id, {});
        await turn();
        if (id === b.view.id && change.archived) {
          if (race === '外部变更') views.get(a.view.id)!.revision = randomUUID();
          if (race === '主聊新输入') {
            const follow = { ...message('还有一处需要核对'), assistant: f.pick };
            f.app.accept(follow);
            await until(() =>
              f.app.view().messages.some((m) => m.id === 'answer:' + follow.id && m.role === 'assistant'),
            );
            answeredDuringArchive = true;
          }
        }
        return response;
      },
    } as unknown as AssistantPort['conversations'];
    f.port.generate = async () => {
      if (++checks > 1) throw Object.assign(Error('重复复核'), { status: 409 });
      await until(() => events.listenerCount(b.view.id) > 0);
      return JSON.stringify({
        verdict: 'deliver',
        summary: '两项已完成',
        archiveReady: true,
        missingRequired: [],
        coverage: [...archiveChecks, 'expected', input.id].map((key) => ({ key, status: 'met', basis: '两份回报均已核对' })),
      });
    };
    f.app.start();
    await until(() => f.store.jobs().every((j) => j.phase !== 'checking') || checks > 1);
    assert.equal(checks, 1, JSON.stringify(writes));
    assert.equal(answeredDuringArchive, race === '主聊新输入');
    assert.equal(f.goals.read(a.goal.id).status, external ? 'active' : 'completed');
    assert.equal(f.store.jobs().filter((j) => j.archived).length, external ? 0 : 2);
    if (external) {
      assert.equal(
        f.store.jobs().every((j) => j.phase === 'blocked'),
        true,
      );
      assert.equal(writes.filter(Boolean).length, 2);
    } else assert.deepEqual(writes, [true, true]);
  });

test('V2 核对连接中断明确区分复核与汇报，保留执行结果', async (t) => {
  const f = decisionFixture(t),
    r = receiptFor(f);
  assert.ok(r.collect());
  f.port.conversations = { read: async () => r.view } as unknown as AssistantPort['conversations'];
  f.port.generate = async () => {
    throw Object.assign(Error('生成连接中断，未确认结果，不自动重发。'), {
      code: 'agent_operation_result_unknown',
      status: 409,
    });
  };
  await f.app.step();
  assert.equal(f.store.get(r.job.id).phase, 'blocked');
  assert.ok(f.store.receipt(r.job, r.view.run.id));
  const note = f.app.view().messages.at(-1)!;
  assert.equal(f.app.view().jobs[0]?.reviewInterrupted,true);
  assert.match(note.text, /复核.*(中断|未确认)/);
  assert.doesNotMatch(note.text, /暂时无法整理答复/);
  assert.equal(note.role, 'notice');
});

const screenshot = {
  name: 'screen.png',
  mimeType: 'image/png',
  data: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNgaGAAAAEEAIFw9selAAAAAElFTkSuQmCC',
};

test('V2 后台复核未结束时接收带图交办，关闭只等待前台答复，重启后按序转述', async (t) => {
  const f = decisionFixture(t),
    r = receiptFor(f);
  const answer = Promise.withResolvers<void>(),
    review = Promise.withResolvers<void>();
  t.after(() => {
    answer.resolve();
    review.resolve();
  });
  const list = f.port.catalog;
  f.port.catalog = async () => ({ models: (await list()).models.map((m) => ({ ...m, images: true })) });
  f.port.conversations = { read: async () => r.view } as unknown as AssistantPort['conversations'];
  assert.ok(r.collect());
  f.port.generate = async (req) => {
    if (req.prompt.includes('goal_review')) {
      await review.promise;
      return JSON.stringify({ verdict: 'deliver', retention: 'idle', summary: '已核对' });
    }
    if (req.conversationId.startsWith('assistant:answer:')) {
      await answer.promise;
      req.signal.throwIfAborted();
      return JSON.stringify({ text: '收到图片', needsDecision: true });
    }
    return JSON.stringify({ actions: [], answerOnly: true, state: [] });
  };
  f.app.start();
  await until(() => f.app.view().activity === 'check');
  f.app.accept({ ...f.input, text: '查一下这张图', files: [screenshot] });
  await until(() => f.calls.some((c) => !!c.imageDataUrls?.length));
  assert.equal(f.app.view().messages.at(-1)?.role, 'user');
  const draining = f.app.drain(500);
  answer.resolve();
  await draining;
  assert.equal(f.app.view().messages.at(-1)?.text, '收到图片');
  assert.equal(f.app.view().pending, 1);
  assert.equal(f.calls.length, 2);
  f.app.stop();
  review.resolve();
  await turn();
  f.app.start();
  await until(() => !f.app.view().pending);
  assert.equal(
    f.calls.filter((c) => c.imageDataUrls?.length && c.conversationId.startsWith('assistant:answer:')).length,
    1,
  );
  assert.equal(
    f.calls.filter((c) => c.imageDataUrls?.length && c.conversationId.startsWith('assistant:decision:')).length,
    1,
  );
});

test('V2 已送出的生成超过关闭期限：通知未确认，重启不重发，下一条仍可答复', async (t) => {
  const f = decisionFixture(t);
  f.port.generate = async (req) => {
    await new Promise<void>((resolve) => req.signal.addEventListener('abort', () => resolve(), { once: true }));
    req.signal.throwIfAborted();
    return '未送达';
  };
  f.app.start();
  const list = f.port.catalog;
  f.port.catalog = async () => ({ models: (await list()).models.map((m) => ({ ...m, images: true })) });
  f.app.accept({ ...message('看图'), assistant: f.pick, files: [screenshot] });
  await until(() => f.calls.length === 1);
  await f.app.drain(5);
  f.app.stop();
  await turn();
  assert.match(f.app.view().messages.at(-1)!.text, /答复.*未确认/);
  f.port.generate = async () => '接续正常';
  f.app.start();
  f.app.accept({ ...message('还在吗'), assistant: f.pick });
  await until(() => !f.app.view().pending);
  assert.equal(f.calls.length, 2);
  assert.equal(f.app.view().messages.at(-1)?.role, 'assistant');
});

test('V2 关闭时仍在等待账号容量，下一宿主接续待答复输入且只请求一次', async (t) => {
  const limit = botCapacity(),
    f = decisionFixture(t, 1, limit);
  const lease = Promise.withResolvers<void>();
  let occupied = 0;
  const hold = limit(async () => {
    occupied++;
    await lease.promise;
    return '占用';
  });
  const blockers = Array.from({ length: 4 }, () =>
    hold({
      accountId: 'a',
      modelId: 'm',
      runId: randomUUID(),
      conversationId: 'assistant:answer:' + randomUUID(),
      agentId: 'test',
      prompt: 'hold',
      signal: new AbortController().signal,
    }),
  );
  try {
    await until(() => occupied === 4);
    f.app.start();
    f.app.accept({ ...message('保留这条消息'), assistant: f.pick });
    await until(() => f.app.view().activity === 'answer');
    await turn();
    await f.app.drain(5);
    f.app.stop();
    await turn();
    assert.equal(f.calls.length, 0);
    assert.equal(f.app.view().pending, 1);
    assert.deepEqual(
      f.app.view().messages.map((m) => m.role),
      ['user'],
    );
  } finally {
    lease.resolve();
    await Promise.all(blockers);
  }
  f.app.start();
  await until(() => !f.app.view().pending);
  assert.equal(f.calls.length, 1);
  assert.equal(f.app.view().messages.at(-1)?.role, 'assistant');
});

test('列表摘要隔离实例，仅返回提醒序号，不启动助手或返回正文', t => {
  const {root, bots} = setup(t);
  const a = randomUUID(), b = randomUUID();
  bots.create(a); bots.create(b);
  const store = assistantStore(() => path.join(root, 'agent-bot-v2', a));
  assert.deepEqual(bots.alertHeads([a,b]), {[a]:0,[b]:0});
  store.restoreResult('1', 'goal', '确认', true);
  assert.equal(bots.alertHeads([a])[a], 0);
  store.restoreResult('2', 'goal', '异常', false);
  store.restoreResult('3', 'goal', '确认', true);
  assert.deepEqual(bots.alertHeads([a,b]), {[a]:2,[b]:0});
  assert.equal(bots.alertHeads([a])[a], 2);
});

for (const invalid of [false,true]) test(`同批独立要求按原话归属，交叉标识先纠错再办理：${invalid}`, async t=>{
  const f=decisionFixture(t);
  const a={...f.input,text:'只核对苹果数量'}, b={...f.input,id:randomUUID(),text:'另查下次船期'};
  let rounds=0;
  f.port.generate=async request=>{
    rounds++;
    if(rounds>1) assert.match(request.prompt,/previousFailure.*不可重复/);
    return JSON.stringify({decisions:[
      {events:[invalid && rounds===1?a.id:b.id],title:'航运',scope:f.scope,work:'核对船期'},
      {events:[a.id],title:'库存',scope:f.scope,work:'核对苹果'},
    ]});
  };
  f.app.accept(a); f.app.accept(b); await f.app.step();
  if(invalid){assert.equal(f.store.jobs().length,0);assert.equal(f.app.view().pending,2);await f.app.step()}
  const jobs=f.store.jobs();
  assert.deepEqual(jobs.map(j=>j.sources),[[a.id],[b.id]]);
  assert.notEqual(jobs[0]!.goal,jobs[1]!.goal);
  assert.doesNotMatch(jobs[0]!.prompt,/船期/);
  assert.doesNotMatch(jobs[1]!.prompt,/苹果/);
  assert.deepEqual(jobs.map(j=>f.store.instructions(j.goal)),[[a.text],[b.text]]);
  assert.equal(f.app.view().pending,0);
});

for (const joined of [true, false]) test(`两份相容回执按目标关联决定，按实际轮次统计用量：${joined ? '合并' : '未合并'}`,async t=>{
  const f=decisionFixture(t), a=receiptFor(f), b=receiptFor(f,1);
  for(const r of [a,b]) assert.ok(r.collect());
  f.port.conversations={read:async(_:string,id:string)=>id===a.view.id?a.view:b.view} as unknown as AssistantPort['conversations'];
  const gate=Promise.withResolvers<void>();
  let checks=0,steers=0;
  f.port.generate=async request=>{
    if(request.restricted?.steerRun){
      steers++; assert.match(request.prompt,new RegExp(b.goal.id));
      setImmediate(gate.resolve);return joined ? 'accepted:'+request.runId : 'not-active';
    }
    checks++;
    await gate.promise;
    request.onUsage?.({ input: 100, cached: 72 });
    if (!joined) return JSON.stringify({verdict:'deliver',retention:checks===1?'keep':'idle',summary:'已核对'});
    return JSON.stringify({decisions:[b,a].map(r=>({goalId:r.goal.id,result:{verdict:'deliver',retention:r===a?'keep':'idle',summary:r.goal.id}}))});
  };
  const safety=setTimeout(gate.resolve,8000);t.after(()=>clearTimeout(safety));
  await f.app.step();
  const calls = joined ? 1 : 2;
  assert.deepEqual([checks,steers],[calls,1]);
  assert.equal(f.app.cacheTotals().decision, null);
  assert.deepEqual(f.store.jobs().map(j=>j.delivery),['keep','idle']);
});

test('补办遗漏安全判断时不派发，带错误纠正后只接续原执行一次',async t=>{
  const f=decisionFixture(t), r=receiptFor(f);
  r.job.sources=[f.input.id];
  f.app.accept({...f.input,mode:"chat"});
  await f.app.step();
  assert.ok(r.collect());
  f.port.conversations={read:async()=>r.view} as unknown as AssistantPort['conversations'];
  let calls=0;
  f.port.generate=async request=>{
    if(++calls===2) assert.match(request.prompt,/缺少 safe/);
    return JSON.stringify({verdict:'follow',task:r.job.id,summary:'还缺统计',brief:'只读补查件数',safe:calls===2?true:undefined});
  };
  await f.app.step();
  assert.equal(f.store.jobs()[0]?.phase,'checking');
  await f.app.step();
  assert.deepEqual(f.store.jobs().map(j=>[j.phase,j.conversation,j.attempts]),[['queued',r.view.id,1]]);
  assert.equal(calls,2);
});

test('V2 一次判断交付公开摘要与本轮原文，后续答复和交办都能接上且不重复发布', async t => {
  const f = decisionFixture(t), r = receiptFor(f);
  assert.ok(r.collect());
  f.port.conversations = { read: async () => r.view } as unknown as AssistantPort['conversations'];
  const summary = '目标尺寸已经核实。\n\n## 尺寸对比\n\n|项目|宽度|\n|---|---|\n|面板|**320**|\n\n- 仅核实宽度。';
  f.port.generate = async () => JSON.stringify({verdict:'deliver',retention:'idle',summary,publish:'result',
    readings:[{title:'校对说明',sourceTask:r.job.id}]});
  await f.app.step();
  await f.app.step();
  assert.equal(f.calls.length,1);
  assert.match(f.calls[0]!.prompt, /复杂答复结论先行.*分级标题.*列表.*简表/);
  assert.equal(f.store.get(r.job.id).phase,'delivered');
  const m = f.store.view().messages.at(-1)!;
  assert.equal(m.text,summary);
  assert.deepEqual(m.readings,[{title:'校对说明',markdown:'已核对'}]);
  assert.equal(f.store.reportHistory(r.goal.id,[r.job.id]).length,1);
  f.app.accept({...f.input,text:'另外查一下新菜单'});
  f.port.generate = async () => JSON.stringify({standalone:1,title:'菜单',work:'查看新菜单'});
  await f.app.step();
  for(const c of f.calls.slice(1)) assert.ok(c.prompt.includes(JSON.stringify(summary).slice(1, -1)));
  assert.equal(f.calls.length,3);
  assert.equal(f.store.view().messages.filter(m=>m.text===summary).length,1);
});

for (const variant of ['private','foreign','path','generated','stale']) test(`V2 不把无效回执摘要或预览当成公开答复：${variant}`,async t=>{
  const f=decisionFixture(t), r=receiptFor(f);
  assert.ok(r.collect());
  f.port.conversations={read:async()=>r.view} as unknown as AssistantPort['conversations'];
  f.port.generate=async()=>{
    if(variant==='stale')r.view.revision=randomUUID();
    const ref=variant==='foreign'?{sourceTask:randomUUID()}:variant==='path'?{path:'/not-in-receipt'}:{markdown:'不应重写'};
    return JSON.stringify({verdict:'deliver',summary:'不应直接发布',retention:'idle',
      ...(variant==='private'?{}:{publish:'result',readings:variant==='stale'?undefined:[{title:'详情',...ref}]})});
  };
  await f.app.step();
  assert.ok(!f.store.view().messages.some(m=>m.text==='不应直接发布'||m.readings?.length));
  assert.equal(f.calls.length,variant==='stale'?1:2);
});

for (const mode of ['milestone','silent','denied']) test(`V2 自主补办不按步骤播报，关键成果只说一次且不作交付：${mode}`,async t=>{
  const f=decisionFixture(t),r=receiptFor(f);
  f.app.accept({...f.input,mode:'chat'});await f.app.step();
  r.job.sources=[f.input.id];assert.ok(r.collect());
  f.port.conversations={read:async()=>r.view} as unknown as AssistantPort['conversations'];
  const summary='尺寸已核清，仍缺材料核验。';
  f.port.generate=async()=>JSON.stringify({verdict:'follow',task:r.job.id,summary,safe:mode!=='denied',brief:'核验材料',
    publish:mode==='silent'?undefined:'milestone'});
  await f.app.step();
  const job=f.store.get(r.job.id);
  assert.equal(job.phase,mode==='denied'?'blocked':'queued');
  if(mode!=='denied'){
    assert.equal(job.lastReport,undefined);
    assert.equal(f.store.reportHistory(r.goal.id,[r.job.id]).length,0);
    const shown = f.store.disclosures(r.goal.id, [r.job.id]);
    assert.deepEqual(shown.map(item => [item.run, item.message.text]), mode === 'milestone' ? [[r.job.run, summary]] : []);
    const run=randomUUID();r.view.run.id=run;
    assert.ok(f.store.collect({...job,run,phase:'checking',priorRequest:undefined},{task:job.id,goal:job.goal,scope:f.scope,
      conversation:r.view.id,run,assignment:'核验材料',status:'completed',sources:job.sources,requests:[],steps:[],files:[],final:'材料待核清'}));
    await f.app.step();
    assert.equal(f.store.get(job.id).attempts,2);
    assert.equal(f.calls.at(-1)!.prompt.includes(`"publicProgress":["${summary}"]`),mode==='milestone');
    assert.equal(f.store.reportHistory(r.goal.id,[r.job.id]).length,0);
  }
  assert.equal(f.store.view().messages.filter(m=>m.text===summary).length,mode==='milestone'?1:0);
});

test('同范围新状态只更新尾部，不改写已公开历史，答复和交办均不沿用旧版本', async t=>{
  const f=decisionFixture(t);
  const g=f.goals.create({title:'图纸',expected:'复核',status:'active',workspaceIds:[f.scope]});
  f.port.generate=async()=>JSON.stringify({actions:[],state:[],answerOnly:true});
  f.app.accept({...f.input,goal:g.id,goalRevision:g.revision});await f.app.step();
  f.goals.update(g.id,{expectedRevision:g.revision,progress:'校对进入第二阶段'});
  f.app.accept({...f.input,id:randomUUID(),goal:g.id,goalRevision:f.goals.read(g.id).revision,text:'再看看进度'});await f.app.step();
  assert.equal(f.calls.length,4);
  for(const i of [0,1]){
    const a=f.calls[i]!,b=f.calls[i+2]!;
    assert.ok(b.prompt.startsWith(a.prompt.slice(0,a.restricted!.stablePrefix)));
    assert.ok(b.prompt.slice(b.restricted!.stablePrefix).includes('校对进入第二阶段'));
    assert.ok(!b.prompt.slice(0,b.restricted!.stablePrefix).includes('校对进入第二阶段'));
  }
});

test('V2 增量直答的新增证据必须对应本任务原文和用户气泡，否则回到整理路径',async t=>{
  for(const valid of [true,false]){
    const f=decisionFixture(t), r=receiptFor(f);
    assert.ok(r.collect());
    f.port.conversations={read:async()=>r.view} as unknown as AssistantPort['conversations'];
    f.port.generate=async()=>JSON.stringify({verdict:'deliver',summary:'尺寸已核清。',publish:'result',retention:'keep'});
    await f.app.step();
    const job=f.store.get(r.job.id),run=randomUUID();r.view.run.id=run;
    assert.ok(f.store.collect({...job,run,phase:'checking'},{task:job.id,goal:job.goal,scope:f.scope,
      conversation:r.view.id,run,assignment:'复核颜色',status:'completed',sources:[],requests:[],steps:[],files:[],final:'新增颜色为蓝色'}));
    f.port.generate=async()=>JSON.stringify({verdict:'deliver',summary:'新增颜色为蓝色。',publish:'result',retention:'keep',
      anchors:[{task:valid?job.id:randomUUID(),anchor:'蓝色'}]});
    await f.app.step();
    assert.deepEqual(f.calls.map(c=>c.restricted?.role),valid?['decision','decision']:['decision','decision','answer','answer']);
    assert.doesNotMatch(f.calls[0]!.prompt, /回执重列旧表/);
    for (const call of f.calls.slice(1)) {
      assert.match(call.prompt, /直接发布的 summary 和另行整理的正文/);
      assert.match(call.prompt, /回执重列旧表时只取变化值/);
      assert.ok(call.prompt.includes('尺寸已核清。'));
    }
    assert.equal(f.store.view().messages.some(m=>m.text==='新增颜色为蓝色。'),valid);
  }
});

test('旧版已排队的静置复核不会重放或变为受阻',async t=>{
  const f=decisionFixture(t),r=receiptFor(f);
  r.job.lifecycle={id:randomUUID(),mode:'idle',run:r.job.run};
  r.job.idleReview=true;
  assert.ok(r.collect());
  const before=f.store.get(r.job.id);
  await f.app.step();
  assert.deepEqual(f.store.get(r.job.id),before);
  assert.equal(f.calls.length,0);
});

for (const allowed of [true, false]) test(`V2 明确归档后仅保留当前可见的最终公开气泡：${allowed}`,async t=>{
  const f=decisionFixture(t,2),r=receiptFor(f);
  f.app.accept({...f.input,mode:'chat'});await f.app.step();
  r.job.sources=[f.input.id]; r.job.lifecycle={id:randomUUID(),mode:'archive',userRequested:true,run:r.job.run}; assert.ok(r.collect());
  const view={...r.view,archived:false,hidden:false};
  f.port.conversations={read:async()=>structuredClone(view),update:async()=>{
    Object.assign(view,{revision:randomUUID(),archived:true,hidden:true});return structuredClone(view);
  }} as unknown as AssistantPort['conversations'];
  const summary='苹果库存为 87 件。';
  f.port.generate=async()=>JSON.stringify({verdict:'deliver',summary,publish:'result',archiveReady:true,
    readings:[{title:'不带入预览标题',sourceTask:r.job.id}],
    coverage:[...archiveChecks, 'expected',f.input.id].map(key=>({key,status:'met',basis:'已核实'}))});
  await f.app.step();
  assert.equal(f.goals.read(r.goal.id).status,'completed');
  assert.ok(f.store.get(r.job.id).archived);
  if (!allowed) f.scopes.shift();
  f.port.generate=async()=>JSON.stringify({actions:[],state:[],answerOnly:true});
  f.app.accept({...f.input,id:randomUUID(),text:'还有多少件？'});
  await f.app.step();
  assert.deepEqual(f.calls.slice(-2).map(c=>c.restricted?.role),['answer','decision']);
  for(const c of f.calls.slice(-2)){
    assert.equal(c.prompt.includes(summary),allowed);
    for(const privateValue of [r.job.id,r.goal.id,'不带入预览标题',r.view.run.id]) assert.ok(!c.prompt.includes(privateValue));
  }
  assert.equal(f.goals.read(r.goal.id).status,'completed');
  assert.equal(f.store.jobs().length,1);
});

test('侧栏隔离各助手，可见讨论只返回标识、标题和交办布尔状态', t => {
  const {root,bots} = setup(t);
  const f = decisionFixture(t), a = randomUUID(), b = randomUUID();
  bots.create(a); bots.create(b);
  const store = assistantStore(() => path.join(root, 'agent-bot-v2', a));
  const {job} = receiptFor(f);
  assistantStore(() => root).save({...job, discussion:{}});
  store.save(job);
  store.save({...receiptFor(f,1).job, discussion:{}, archived:true});
  const expected = Array.from({length:6}, (_,i) => {
    const {job} = receiptFor(f,i+2);
    const handedOff = i % 2 === 0;
    store.save({...job, discussion:handedOff ? {handedOff:randomUUID()} : {}});
    return {id:job.id, title:job.title, handedOff};
  });
  assert.deepEqual(bots.discussions([a,b]), {[a]:expected.reverse(), [b]:[]});
});

test('V2 已有目标交办保存时无关目标回执不吞掉分工',async t=>{
  const f=decisionFixture(t), other=receiptFor(f);
  const goal=f.goals.create({title:'菜单',expected:'调整菜单',status:'active',workspaceIds:[f.scope]});
  f.port.generate=async()=>{
    assert.ok(other.collect());
    return JSON.stringify({actions:[{kind:'new',goal:goal.id,scope:f.scope,title:'菜单',expected:'调整菜单',brief:'调整菜单'}],
      instructionIds:[f.input.id],state:[{goal:goal.id,revision:goal.revision,next:'active'}]});
  };
  f.app.accept({...f.input,goal:goal.id,goalRevision:goal.revision});
  await f.app.step();
  assert.equal(f.store.jobs().filter(j=>j.goal===goal.id && j.phase==='queued').length,1);
  assert.equal(f.app.view().pending,0);
});

import { payload, fitHistory, fitPrompt } from '../../src/modules/workbench/application/assistant-context.ts';
import { answerBatch } from '../../src/modules/workbench/application/assistant-reply.ts';
import { decideBatch } from '../../src/modules/workbench/application/assistant-planner.ts';

test('最终协议超限只移除最早的可选历史，不删要求或引用',()=>{
  const data={recent:['旧'.repeat(100),'新'],current:'完整要求',reference:'明确引用'};
  const result=fitHistory(data,100,()=>JSON.stringify(data));
  assert.deepEqual(JSON.parse(result),{recent:['新'],current:'完整要求',reference:'明确引用'});
});

test('按实际超额缩减过期回执和无关任务摘要，保留当前目标和可见任务', () => {
  const data = {recent:[], selectedGoal:'focus', goals:[{id:'focus'},{id:'other'}],
    tasks:[{id:'a',goal:'focus',last:'当前进度'}, {id:'b',goal:'other',last:'无关进度'.repeat(80)}],
    receipts:[{goal:'focus',currentRun:true,final:'当前回执'}, {goal:'other',currentRun:false,final:'历史回执'}]};
  const ctx = {data,jobs:new Map(),revisions:new Map()} as unknown as Parameters<typeof fitPrompt>[0];
  const compose = () => JSON.stringify(data);
  const prompt = fitPrompt(ctx,Buffer.byteLength(compose())-150,compose);
  assert.match(prompt,/当前进度/);
  assert.match(prompt,/当前回执/);
  assert.doesNotMatch(prompt,/历史回执|无关进度/);
  assert.equal(data.tasks.length,2);
  assert.equal(data.goals.length,2);
});

for(const changed of [false,true]) test(`返回后未应用的分工重启时核对依据，不重发：变化=${changed}`,async t=>{
  const f=decisionFixture(t), names={[f.scope]:'测试'}, root=()=>f.root;
  const port={...f.port,instance:randomUUID()};
  f.app.accept(f.input);
  await answerBatch(assistantStore(root,'answer'),f.goals,{...port,generate:async()=>'{"text":"核对菜单。","needsDecision":true}'},names,{});
  const store=assistantStore(root,'decision');
  let calls=0;
  port.generate=async()=>{
    calls++;
    return JSON.stringify({actions:[{kind:'new',scope:f.scope,title:'菜单',expected:'核对',brief:'只核对'}],instructionIds:[f.input.id]});
  };
  const run=(s:typeof store)=>decideBatch(s,f.goals,port,f.app.restore,f.app.control,names,{});
  await run({...store,batch:()=>false});
  assert.ok(store.returnedDecision(store.inbox().events[0]!));
  if(changed) names[f.scope]='空间已变化';
  await run(assistantStore(root,'decision'));
  assert.equal(calls,1);
  assert.equal(f.store.jobs().length,changed?0:1);
  assert.equal(f.app.view().pending,0);
});

test('不同目标引用共用答复队列，前一轮结束立即启动下一轮',async t=>{
  const f=decisionFixture(t),refs:string[]=[];
  const hold=Promise.withResolvers<void>();
  let started=0;
  const app=createBotV2(randomUUID(),()=>f.root,f.goals,()=>[f.scope],async()=>scheduledPort({...f.port,
    async generate(request){
      if(request.restricted?.role!=='answer')return JSON.stringify({actions:[],answerOnly:true,state:[]});
      const n=++started;
      if(n===1)await hold.promise;
      return JSON.stringify({text:`答复${n}`,needsDecision:true});
    }},botCapacity()));
  t.after(()=>{hold.resolve();app.stop()});
  for(const title of ['甲','乙']){
    const g=f.goals.create({title,expected:title,status:'active',workspaceIds:[f.scope]});
    const id=randomUUID();refs.push(`answer:${id}`);
    f.app.accept({...f.input,id,goal:g.id,goalRevision:g.revision,mode:'chat',executor:undefined,text:title});
    await f.app.step();
  }
  app.start();
  const send=(replyTo:string)=>app.accept({...f.input,id:randomUUID(),text:'可以',replyTo});
  send(refs[0]!);await until(()=>started===1);send(refs[1]!);
  await new Promise(resolve=>setTimeout(resolve,100));
  assert.equal(started,1);
  assert.equal(app.view().messages.at(-1)?.role,'user');
  hold.resolve();await until(()=>!app.view().pending);
  assert.deepEqual(app.view().messages.filter(m=>m.role==='assistant').slice(-2).map(m=>m.text),['答复1','答复2']);
});

for (const invalid of [false,true]) test(`确认分工仍校验目标与空间：越界=${invalid}`,async t=>{
  const f=decisionFixture(t);
  const g=f.goals.create({title:'对话标题栏',expected:'改白',status:'active',workspaceIds:[f.scope]});
  f.app.accept({...f.input,goal:g.id,goalRevision:g.revision,mode:'chat',executor:undefined});
  await f.app.step();
  const replyTo=f.app.view().messages.at(-1)!.id;
  f.port.generate=async()=>JSON.stringify({confirmedGoal:g.id,task:'',scope:invalid?randomUUID():f.scope,work:'改白，其他不动'});
  f.app.accept({...f.input,id:randomUUID(),replyTo,text:'可以'});
  await f.app.step();
  assert.equal(f.store.jobs().length,invalid?0:1);
  if(!invalid)assert.equal(f.store.jobs()[0]!.goal,g.id);
});

test('V2 补查受阻：答复接续进展，单段解释不覆盖后台证据', async t => {
  const f = decisionFixture(t, 1, botCapacity(), true), r = receiptFor(f);
  f.app.accept({...f.input, mode:'chat'}); await f.app.step();
  r.job.sources = [f.input.id]; assert.ok(r.collect());
  f.port.conversations = {read:async()=>r.view} as unknown as AssistantPort['conversations'];
  const summary = '尺寸已核对，颜色待核实。';
  f.port.generate = async()=>JSON.stringify({verdict:'follow',task:r.job.id,summary,safe:true,brief:'核实颜色',publish:'milestone'});
  await f.app.step();
  const job = f.store.get(r.job.id), run = randomUUID(); r.view.run.id = run;
  assert.ok(f.store.collect({...job,run,phase:'checking',priorRequest:undefined},{task:job.id,goal:job.goal,scope:f.scope,
    conversation:r.view.id,run,assignment:'核实颜色',status:'completed',sources:job.sources,requests:[],steps:[],files:[],final:'缺色卡'}));
  const text = '还缺色卡，暂时无法确认颜色。';
  f.port.generate = async req => JSON.stringify(req.restricted?.role === 'answer' ? {text} :
    {verdict:'wait',summary:'未取得色卡',missingRequired:['颜色证据'],needsUser:false});
  await f.app.step();
  assert.ok(f.calls.at(-1)!.prompt.includes(`"publicProgress":["${summary}"]`));
  assert.equal(f.store.view().messages.at(-1)?.text,text);
  assert.match(f.store.get(job.id).detail!,/颜色证据/);
  assert.equal(f.store.get(job.id).lastReport,undefined);
});

for (const retention of ['idle', 'acceptance', 'keep']) test(`V2 显式收尾复核历史待验收：${retention}`, async t => {
  const f = decisionFixture(t);
  const manual = retention !== 'idle';
  const expected = retention === 'keep' ? '暂时保留' : manual ? '交付单层顶栏，等我确认效果再归档' : '按确认的原型交付单层顶栏';
  const base = f.goals.create({title:'单层顶栏', expected, status:'active', workspaceIds:[f.scope]});
  const goal = f.goals.update(base.id, {expectedRevision:base.revision, attention:{kind:'acceptance', reason:'请体验新版'}});
  const input = {...message('查一下已经完成的目标，可以收尾归档了'), assistant:f.pick};
  f.app.accept(input);
  await f.app.step();
  const r = receiptFor(f, 0, goal);
  r.job.sources = [input.id];
  r.job.lifecycle = {id:randomUUID(), mode:'finish', archiveRequested:true, userRequested:true, run:r.job.run};
  assert.ok(r.collect());
  const view = {...r.view, archived:false, hidden:false};
  f.port.conversations = {
    read:async () => structuredClone(view),
    update:async () => structuredClone(Object.assign(view, {revision:randomUUID(), archived:true, hidden:true})),
  } as unknown as AssistantPort['conversations'];
  f.port.generate = async () => JSON.stringify({
    verdict:'deliver', publish:'result', summary:'新版顶栏已交付，验证通过。', missingRequired:[],
    retention, archiveReady:!manual,
    coverage:[...archiveChecks, 'expected','attention',input.id].map(key => ({key,status:manual && key==='attention' ? 'open' : 'met',
      basis:manual && key==='attention' ? expected : '按原型交付，已验证，无其他要求'})),
  });
  await f.app.step();
  const prompt = f.calls.find(c => c.prompt.includes('goal_review'))!.prompt;
  assert.ok(prompt.includes(input.text) && prompt.includes(expected) && prompt.includes('请体验新版'));
  assert.ok(prompt.includes('已在收尾批次内'));
  await f.app.step();
  const saved = f.goals.read(goal.id);
  assert.equal(saved.status, manual ? 'active' : 'completed');
  assert.equal(saved.attention?.kind ?? saved.delivery, manual ? retention : undefined);
  assert.equal(f.store.get(r.job.id).phase, 'delivered');
  assert.equal(view.archived, !manual);
});

for (const mode of ['empty','missing','readonly','error','archive','stale','recheck']) test(`V2 正式管理：${mode}`, async t => {
  const f = decisionFixture(t,mode==='empty'?0:1,botCapacity(),false,true);
  const r = mode==='empty' ? undefined : receiptFor(f);
  const view = {...r?.view, archived:false, hidden:false};
  if (r) {
    Object.assign(r.job,mode==='recheck'?{phase:'blocked',checkedRun:r.job.run,goalSummary:'旧复核未派发'}:
      {phase:'delivered',checkedRun:r.job.run,closeout:'recorded',closedRevision:r.goal.revision});
    assert.ok(r.collect());
  }
  const input = {...f.input,text:mode==='readonly'?'只查目标状态':'查一下已经完成的目标，可以收尾归档了'};
  const conversation=randomUUID(),run=randomUUID(),revision=randomUUID();
  const scope=f.scopes.at(-1)!;
  const managerView={id:conversation,workspaceId:scope,revision,requests:[],entries:[],run:{id:run,status:'completed',accepted:true,tools:[]}};
  f.port.conversations = {
    read:async(s:string)=>structuredClone(s===scope?managerView:view),
    update:async()=>structuredClone(Object.assign(view,{revision:randomUUID(),archived:true,hidden:true})),
  } as unknown as AssistantPort['conversations'];
  f.port.generate = async req => {
    if (!req.prompt.includes('goal_review')) return JSON.stringify({management:mode==='readonly'?'inspect':'closeout'});
    const evidence = JSON.parse(req.prompt.split('\n').at(-1)!);
    if (evidence.goalId===r?.goal.id) return JSON.stringify({verdict:'deliver',publish:'result',summary:'图纸核查完成。',retention:'idle',archiveReady:true,
      missingRequired:[],coverage:[...archiveChecks,'expected',input.id].map(key=>({key,status:'met',basis:'已核对图纸'}))});
    if (!evidence.managementResult && mode!=='readonly') return JSON.stringify({verdict:'submit',safe:true,summary:'原话授权逐项核查'});
    return JSON.stringify({verdict:'deliver',publish:'result',summary:evidence.managementResult??'只读检查完成',retention:'idle',missingRequired:[]});
  };
  f.app.accept(input);
  await f.app.step();
  const job=f.store.jobs().find(j=>j.scope===scope)!;
  assert.equal(job.phase,'queued');
  assert.equal(job.management?.rows.some(row=>row.id===job.goal)??false,false);
  if(mode==='recheck') {
    const row=JSON.parse(job.prompt.split('宿主只读快照（本页）：\n').at(-1)!.split('\n')[0]!)[0];
    assert.equal(row.tasks[0].phase,'blocked');
    assert.equal(row.tasks[0].goalRevision,row.revision);
    assert.equal(row.tasks[0].receiptStatus,'completed');
    assert.equal(row.tasks[0].pendingRequests,0);
    assert.equal(row.tasks[0].dispatchUnconfirmed,false);
    assert.match(job.prompt,/申请宿主重新复核/);
  }
  if(mode==='stale') f.goals.update(r!.goal.id,{expectedRevision:r!.goal.revision,progress:'变更'});
  Object.assign(job,{conversation,run,revision,phase:'checking'});
  assert.ok(f.store.collect(job,{task:job.id,goal:job.goal,scope,conversation,run,assignment:job.title,
    status:mode==='error'?'failed':'completed',sources:job.sources,requests:[job.request],steps:[],files:[],
    final:JSON.stringify({results:!r||mode==='missing'?[]:[{index:0,action:'archive',reason:'完成'}]})}));
  for(let i=0;i<5;i++) await f.app.step();
  assert.equal(view.archived,mode==='archive'||mode==='recheck');
  assert.equal(f.store.get(job.id).phase,['error','missing'].includes(mode)?'blocked':'delivered');
  if(mode==='archive') {
    assert.equal(f.goals.read(r!.goal.id).status,'completed');
    const history = f.app.view().messages.find(m => m.role === 'notice' && m.goal === r!.goal.id && m.text.includes('已完成并归档'));
    assert.equal(history?.visible, false);
    assert.equal(history?.noticeSummary, undefined);
    assert.equal(f.app.view().messages.filter(m=>m.role==='assistant' && m.id!==`answer:${input.id}`).length,1);
  }
});

test('V2 答复承诺核查后，空决策不得静默结束', async t=>{
  const f=routed(t,()=>JSON.stringify({text:'我会逐一核对。',needsDecision:true,promisedWork:true}));
  f.send('核对工作台所有目标');
  await f.app.step();
  assert.ok(f.app.view().messages.some(e=>e.text.includes('没有派发执行')));
});

for (const mode of ['ok','repeat','external','mixed']) test(`决策有界只读检索：${mode}`, async t => {
  const f = decisionFixture(t);
  let count = 0;
  f.port.generate = async () => {
    count++;
    if (count === 2 && mode === 'ok') return '{"lookupAnswer":"当前结果未显示该交付。"}';
    return JSON.stringify({lookup:[{kind:mode === 'external'?'shell':'workspaces',query:'空间'},
      {kind:'deliveries',query:'新闻'}], ...(mode === 'mixed' ? {actions:[]} : {})});
  };
  f.app.accept(f.input);
  await f.app.step();
  assert.equal(count, mode === 'external' || mode === 'mixed' ? 1 : 2);
  assert.equal(f.store.jobs().length,0);
  if(mode==='ok') assert.equal(f.app.view().messages.at(-1)?.text,'当前结果未显示该交付。');
  if (count === 2) {
    const data = JSON.parse(f.calls.at(-1)!.prompt.split('\n').at(-1)!);
    const [first, second] = f.calls.filter(c=>c.restricted?.role==='decision');
    assert.ok(second?.restricted?.keepWarm);
    assert.equal(second.restricted.visibility,first?.restricted?.visibility);
    assert.equal(second.restricted.replay?.current,first?.restricted?.replay?.current);
    assert.ok(second.restricted.replay?.append);
    assert.equal(data.lookupResults[0].results[0].id,f.scope);
    assert.deepEqual(data.lookupResults[1].results,[]);
  }
});

test('依赖满足后增派另一现场，保留前置回执',async t=>{
  const f=decisionFixture(t,2);
  f.port.generate=async()=>JSON.stringify({standalone:f.scope,title:'调查',work:'先核实来源'});
  f.app.accept({...f.input,text:'先查空间0，再根据结果查空间1'});
  await f.app.step();
  const job=f.store.jobs()[0]!;
  const conversation=randomUUID(),run=randomUUID(),revision=randomUUID();
  Object.assign(job,{conversation,run,revision,phase:'checking'});
  f.port.conversations={read:async()=>({id:conversation,revision,workspaceId:f.scope,requests:[],entries:[],run:{id:run,status:'completed',tools:[]}})} as unknown as AssistantPort['conversations'];
  assert.ok(f.store.collect(job,{task:job.id,goal:job.goal,scope:f.scope,conversation,run,assignment:job.title,status:'completed',sources:job.sources,requests:[job.request],steps:[],files:[],final:'来源为甲'}));
  f.port.generate=async()=>JSON.stringify({verdict:'add',scope:f.scopes[1],task:job.id,summary:'来源已查明',brief:'核实甲在本空间的结果',safe:true});
  await f.app.step();
  const next=f.store.jobs().find(j=>j.id!==job.id)!;
  assert.ok(next,JSON.stringify([f.calls.length,f.store.jobs().map(j=>[j.phase,j.detail,j.reviewError])]));
  assert.equal(next.scope,f.scopes[1]);
  assert.equal(next.goal,job.goal);
  assert.equal(f.store.get(job.id).waitingFor,next.id);
  assert.equal(f.store.receipt(job,run)?.final,'来源为甲');
});

test('助手实例独立起始目录、规则和技能，不跟随替换目录', t=>{
  const {bots,root}=setup(t);
  const a=randomUUID(),b=randomUUID();
  assert.equal(bots.workspace(a),undefined);
  bots.create(a); bots.create(b);
  const home=bots.workspace(a)!;
  assert.notEqual(home,bots.workspace(b));
  assert.match(readFileSync(path.join(home,'AGENTS.md'),'utf8'),/不得|不直接/);
  for(const name of ['research','goal-review']) assert.ok(existsSync(path.join(home,'.agents','skills',name,'SKILL.md')));
  rmSync(home,{recursive:true});
  symlinkSync(root,home,'dir');
  assert.throws(()=>bots.workspace(a),/身份冲突/);
});

test('正式管理按容量分页，同一目标各页不重不漏',async t=>{
  const f=decisionFixture(t,1,botCapacity(),false,true);
  for(let i=0;i<10;i++) f.goals.create({title:`目标${i}`,expected:'验'.repeat(2000),status:'active',workspaceIds:[f.scope]});
  f.port.generate=async()=>'{"management":"closeout"}';
  f.app.accept({...f.input,text:'已完成的目标收尾归档'});
  await f.app.step();
  const jobs=f.store.jobs();
  assert.ok(jobs.length>1);
  assert.equal(new Set(jobs.map(j=>j.goal)).size,1);
  const ids=jobs.flatMap(j=>j.management!.rows.map(r=>r.id));
  assert.equal(ids.length,10);
  assert.equal(new Set(ids).size,10);
});

test('管理决策返回前插入其他目标回执：只派发一次，使用新快照',async t=>{
  const f=decisionFixture(t,1,botCapacity(),false,true);
  const r=receiptFor(f);
  let calls=0;
  f.port.generate=async()=>{
    calls++;
    assert.ok(r.collect());
    return '{"management":"closeout"}';
  };
  f.app.accept({...f.input,text:'检查完成的目标并归档'});
  await f.app.step();
  assert.equal(calls,1);
  const managers=f.store.jobs().filter(j=>j.management);
  assert.equal(managers.length,1);
  assert.equal(managers[0]!.management!.rows[0]!.tasks[0]!.run,r.job.run);
  assert.equal(f.app.view().pending,0);
});

test('三现场回执矛盾只续派指定任务，不提前交付',async t=>{
  const f=decisionFixture(t,3);
  f.port.generate=async()=>JSON.stringify({actions:f.scopes.map(scope=>({kind:'new',scope,title:'对照数量',expected:'解释三地差异',brief:'核实本地数量'})),instructionIds:[f.input.id]});
  f.app.accept({...f.input,text:'对照三个空间的数量'});
  await f.app.step();
  const jobs=f.store.jobs();
  assert.equal(jobs.length,3);
  const goal=f.goals.read(jobs[0]!.goal);
  const views=jobs.map((job,i)=>{
    const conversation=randomUUID(),run=randomUUID(),revision=randomUUID();
    Object.assign(job,{conversation,run,revision,phase:'checking'});
    assert.ok(f.store.collect(job,{task:job.id,goal:goal.id,scope:job.scope,conversation,run,
      assignment:job.title,status:'completed',sources:job.sources,requests:[job.request],steps:[],files:[],final:i===1?'数量 7':'数量 5'}));
    return {id:conversation,workspaceId:job.scope,revision,requests:[],entries:[],run:{id:run,status:'completed',accepted:true,tools:[]}};
  });
  f.port.conversations={read:async (s:string)=>views.find(r=>r.workspaceId===s)} as unknown as AssistantPort['conversations'];
  f.port.generate=async request=>{
    assert.match(request.prompt,/数量 7/);assert.match(request.prompt,/数量 5/);
    return JSON.stringify({verdict:'follow',task:jobs[1]!.id,summary:'第二处数量不一致',brief:'核对差异',safe:true});
  };
  await f.app.step();
  assert.deepEqual(f.store.jobs().filter(j=>j.phase==='queued').map(j=>j.scope),[f.scopes[1]]);
  assert.equal(f.goals.read(goal.id).delivery,undefined);
});

for (const mode of ['authorized','decision','implicit','unsafe','unconfirmed']) test(`显式归档仅允许在原授权内补证，不代验：${mode}`, async t=>{
  const f=decisionFixture(t);
  const base=f.goals.create({title:'问题卡片',expected:'调整展示',status:'active',workspaceIds:[f.scope]});
  const goal=f.goals.update(base.id,{expectedRevision:base.revision,attention:{kind:mode==='decision'?'decision':'acceptance',reason:'待核对效果'}});
  const input={...message('检查已完成的目标并归档'),assistant:f.pick};
  f.app.accept(input);
  await f.app.step();
  const r=receiptFor(f,0,goal);
  r.job.sources=[input.id];
  r.job.lifecycle={id:randomUUID(),mode:'archive',userRequested:mode!=='implicit',run:mode==='unconfirmed'?randomUUID():r.job.run};
  assert.ok(r.collect());
  f.port.conversations={read:async()=>structuredClone(r.view)} as unknown as AssistantPort['conversations'];
  f.port.generate=async()=>JSON.stringify({verdict:'follow',task:r.job.id,safe:mode!=='unsafe',authorizedCheck:true,summary:'需核对原验证',brief:'仅核实原验证记录'});
  await f.app.step();
  const next=f.store.get(r.job.id);
  assert.equal(next.phase==='queued',mode==='authorized');
  if(mode==='authorized') {
    assert.equal(next.conversation,r.view.id);
    assert.equal(next.lifecycle?.request,next.request);
    assert.match(next.prompt,/不代替用户验收/);
  }
  assert.deepEqual(f.goals.read(goal.id).attention,goal.attention);
});

import { collectCloseouts } from '../../src/modules/workbench/persistence/closeout-batch.ts';
test('管理汇总只传递本批次已核实的阻塞原因，不另发答复',t=>{
  const db=new DatabaseSync(':memory:');
  t.after(()=>db.close());
  db.exec('CREATE TABLE pending_closeouts(source TEXT,body TEXT); CREATE TABLE jobs(id TEXT,body TEXT); CREATE TABLE messages(id TEXT,body TEXT)');
  const targets=['current','stale','otherRun'].map(goal=>({goal,title:goal,tasks:[goal]}));
  db.prepare('INSERT INTO pending_closeouts VALUES(?,?)').run('source',JSON.stringify({source:'source',manager:'manager',targets,retained:[]}));
  for(const {goal} of targets){
    db.prepare('INSERT INTO jobs VALUES(?,?)').run(goal,JSON.stringify({goal,sources:['source'],phase:'blocked',run:'run',checkedRun:goal==='otherRun'?'old':'run',goalSummary:goal+'需决定是否保留记录',summaryMessage:goal}));
    db.prepare('INSERT INTO messages VALUES(?,?)').run(goal,JSON.stringify({task:goal,visible:false,quoteId:goal==='stale'?'old':'source'}));
  }
  const reports:string[]=[];
  for(let i=0;i<2;i++) collectCloseouts(db,(_,e)=>{assert.equal(e.visible,false);reports.push(e.text)});
  assert.equal(reports.length,1);
  assert.match(reports[0]!,/current需决定是否保留记录/);
  assert.doesNotMatch(reports[0]!,/(stale|otherRun)需决定/);
});

import { prepareCloseouts } from '../../src/modules/workbench/application/bot-management.ts';
for (const scenario of ['verified','manual','approval','missingProof','stale','unbound','old']) test(`历史内部待决须经原现场补证：${scenario}`, async t=>{
  const f=decisionFixture(t);
  const base=f.goals.create({title:'弹窗',expected:'居中',status:'active',workspaceIds:[f.scope]});
  const goal=f.goals.update(base.id,{expectedRevision:base.revision,attention:{kind:'decision',reason:'是否清理临时记录'}},undefined,scenario==='manual'?undefined:randomUUID());
  const input={...message('检查完成目标并归档'),assistant:f.pick,scopes:[f.scope]};
  f.app.accept(input);await f.app.step();
  const r=receiptFor(f,0,goal);
  r.job.phase='blocked';assert.ok(r.collect());
  const job=f.store.get(r.job.id);
  const manager:Job={...job,goal:randomUUID(),id:randomUUID(),management:{source:input.id,count:1,request:randomUUID(),rows:[{id:goal.id,revision:goal.revision,title:goal.title,tasks:[job]}]}};
  const event=f.store.events([input.id])[0]!;
  const {updates,batch}=prepareCloseouts(f.store,f.goals,[f.scope],manager,event,[{index:0,action:'verify',reason:'查临时记录',internalOnly:scenario!=='approval'}]);
  if(scenario==='manual'||scenario==='approval'){assert.equal(updates.length,0);return;}
  assert.ok(updates.length,batch.retained.join());const review=updates[0]!;
  assert.equal(review.lifecycle?.internalReview,goal.revision);
  f.store.save(review);
  const view={...r.view,archived:false,hidden:false};
  f.port.conversations={read:async()=>structuredClone(view),update:async()=>structuredClone(Object.assign(view,{revision:randomUUID(),archived:true,hidden:true}))} as unknown as AssistantPort['conversations'];
  const decide=()=>JSON.stringify({verdict:'deliver',retention:'idle',publish:'result',archiveReady:true,missingRequired:[],summary:'无遗留',
    resolvedBlocker:{kind:'external',internalOnly:true,revision:goal.revision-Number(scenario==='stale'),quote:scenario==='missingProof'?'未找到':scenario==='old'?'已核对':'仅受管诊断，无业务取舍'},
    coverage:[...archiveChecks,'expected','attention',input.id].map(key=>({key,status:'met',basis:'核实无遗留'}))});
  if(scenario!=='old'){
    f.port.generate=async()=>JSON.stringify({verdict:'follow',safe:true,authorizedCheck:true,internalOnly:true,task:job.id,summary:'需核对',brief:'只读核对诊断'});
    await f.app.step();
    const next=f.store.get(job.id);assert.equal(next.phase,'queued',next.detail);
    assert.equal(next.conversation,job.conversation);assert.equal(f.goals.read(goal.id).attention?.kind,'decision');
    const run=randomUUID();view.run.id=run;
    assert.ok(f.store.collect({...next,run,phase:'checking',priorRequest:undefined},{task:job.id,scope:f.scope,goal:goal.id,conversation:view.id,run,assignment:'只读核查',status:'completed',sources:next.sources,requests:scenario==='unbound'?[]:[next.request],files:[],steps:[],final:'仅受管诊断，无业务取舍',receivedAt:new Date(Date.parse(goal.updatedAt)+1000).toISOString()}));
  }
  f.port.generate=async()=>decide();await f.app.step();await f.app.step();
  assert.equal(view.archived,scenario==='verified',f.store.get(job.id).detail);
  assert.equal(f.goals.read(goal.id).status,scenario==='verified'?'completed':'active');
});

for (const scenario of ['confirmed','noted','fresh','pending','revision','unbound','partial','changed','stale','wrong-message','assistant','blocked'] as const)
  test(`V2 当前成果验收：${scenario}`, async t => {
    const f = decisionFixture(t);
    const base = f.goals.create({title:'弹窗',expected:'调整布局与恢复行为',status:'active',workspaceIds:[f.scope]});
    const goal = f.goals.update(base.id,{expectedRevision:base.revision,attention:{kind:'acceptance',reason:'请核对效果'}});
    const rows = [0,1].map(i => receiptFor(f,i,goal));
    for (const r of rows) {
      Object.assign(r.job,{phase:'delivered',checkedRun:r.job.run,closeout:'recorded',closedRevision:goal.revision});
      assert.ok(r.collect());
    }
    f.port.conversations = {read:async (_:string,id:string) => structuredClone(rows.find(r=>r.view.id===id)!.view)} as unknown as AssistantPort['conversations'];
    const text = scenario==='noted' ? '知道了' : scenario==='partial' ? '只确认布局' : '我看了，可以';
    const input = {...f.input,text,goal:goal.id,goalRevision:goal.revision};
    const fresh = scenario==='fresh' || scenario==='pending';
    const state = {goal:goal.id,revision:goal.revision,next:scenario==='noted'?'acceptance':'active',message:scenario==='unbound'?undefined:input.id};
    f.port.generate = async () => JSON.stringify({actions:[],state:[state],lifecycles:[{goal:goal.id,mode:'finish',finishTasks:fresh?rows.map(r=>r.job.id):[]}]});
    f.app.accept(input);
    await f.app.step();
    assert.equal(f.goals.read(goal.id).attention?.kind,'acceptance');
    assert.equal(f.store.get(rows[0]!.job.id).lifecycle?.id,input.id);
    if (scenario==='revision') f.goals.update(goal.id,{expectedRevision:goal.revision,expected:'改用另一方案'});
    if (fresh) for (const r of rows) {
      const j = f.store.get(r.job.id), run = randomUUID();
      assert.equal(j.phase,'queued');
      r.view.run.id = run;
      Object.assign(j,{phase:'checking',run,priorRequest:scenario==='pending'?j.priorRequest:undefined,revision:r.view.revision});
      assert.ok(f.store.collect(j,{task:j.id,goal:goal.id,scope:f.scope,conversation:r.view.id,run,
        assignment:j.title,status:'completed',sources:j.sources,requests:[j.request],final:'仅核对，成果未改动，无阻塞',steps:[],files:[]}));
    }
    f.port.generate = async () => JSON.stringify({
      verdict:scenario==='blocked'?'wait':'deliver',publish:'result',summary:'核对两项成果',retention:'idle',missingRequired:[],
      acceptance:scenario==='assistant'?undefined:{message:scenario==='wrong-message'?randomUUID():input.id,
        revision:goal.revision+Number(scenario==='stale'),scope:scenario==='partial'?'layout':'all',unchanged:scenario!=='changed'},
      coverage:['expected','attention',input.id].map(key=>({key,status:'met',basis:'两项成果与展示一致'})),
    });
    await f.app.step();
    await f.app.step();
    const saved = f.goals.read(goal.id), ok = scenario==='confirmed' || scenario==='fresh';
    assert.equal(saved.status,ok?'completed':'active');
    assert.equal(saved.attention?.kind,ok?undefined:'acceptance');
    assert.equal(!!saved.deliveryFact,ok);
    assert.equal(f.goals.list({status:'completed'}).tasks.length,Number(ok));
    for (const row of rows) {
      const job = f.store.get(row.job.id);
      if (scenario!=='revision' && scenario!=='pending') assert.equal(job.phase,scenario==='blocked'?'blocked':'delivered');
      assert.ok(!('idleSince' in job));
      if (ok) assert.equal(job.closedRevision,saved.revision);
    }
  });

test('推进要求跨助手实例共享但按工作空间隔离，清空不恢复旧版写入权', t => {
  const {root} = setup(t);
  const a = randomUUID(), b = randomUUID();
  const app = createDevelopmentWorkbench(() => root, undefined, () => root,
    () => [a,b].map(id => ({ id, name: '同名空间' })));
  const bot = createDevelopmentWorkbench(() => path.join(root, 'another-bot'), undefined, undefined, undefined, () => root);
  const initial = app.workspaceProgression(a);
  assert.equal(initial.supplement, '');
  assert.equal(initial.baseRequirements.length, 4);
  assert.throws(() => app.workspaceProgression(randomUUID()));
  assert.throws(() => app.workspaceProgression(a, { revision: 0, supplement: 'x', baseRequirements: [] }));
  assert.throws(() => app.workspaceProgression(a, { revision: 0, supplement: 'x'.repeat(2001) }));
  const change = { revision: initial.revision, supplement: '  真实场景验证  ' };
  const saved = app.workspaceProgression(a, change);
  assert.equal(bot.readProgression(a).supplement, '真实场景验证');
  assert.equal(bot.readProgression(b).supplement, '');
  assert.throws(() => app.workspaceProgression(a, change), { status: 409 });
  assert.equal(app.workspaceProgression(a).revision, saved.revision);
  const cleared = app.workspaceProgression(a, { revision: saved.revision, supplement: '  ' });
  assert.deepEqual(cleared.baseRequirements, initial.baseRequirements);
  assert.throws(() => app.workspaceProgression(a, change), { status: 409 });
  assert.equal(bot.readProgression(a).supplement, '');
});

for (const scenario of ['ready','retained','manual','missing','uncovered','changed','follow'] as const)
  test(`默认推进目标参与实际派发、复核和待交付登记：${scenario}`, async t => {
    const f = decisionFixture(t, 2);
    const shared = createDevelopmentWorkbench(() => f.root, undefined, () => f.root,
      () => f.scopes.map(id => ({id, name:'项目'})));
    const supplement = '确认开发版实际生效，验证真实场景';
    shared.workspaceProgression(f.scope, {revision:0,supplement});
    shared.workspaceProgression(f.scopes[1]!, {revision:0,supplement:'不同空间的要求'});
    const retained = scenario === 'retained' || scenario === 'manual';
    const passed = scenario === 'ready' || retained;
    const prior = retained ? f.goals.create({title:'图纸',expected:'核对图纸',status:'active',workspaceIds:[f.scope]}) : undefined;
    const r = receiptFor(f,0,prior && f.goals.update(prior.id,{expectedRevision:prior.revision,progress:'旧缺口'},
      'keep',scenario === 'manual' ? undefined : randomUUID()));
    f.app.accept({...f.input, mode:'chat'});
    await f.app.step();
    f.calls.length = 0;
    r.job.sources = [f.input.id];
    assert.ok(r.collect());
    f.port.conversations = { read: async () => r.view } as unknown as AssistantPort['conversations'];
    f.port.generate = async ({prompt}) => {
      const data = JSON.parse(prompt.split('\n').at(-1)!);
      if (scenario === 'changed') shared.workspaceProgression(f.scope, {revision:1,supplement:'补充新验证'});
      if (scenario === 'follow') return JSON.stringify({verdict:'follow',safe:true,task:r.job.id,
        summary:'尚缺实景验证',brief:'补测并回报',missingRequired:['实景验证']});
      return JSON.stringify({verdict:'deliver',retention:'ready',summary:'本轮修改与验证均已完成。',publish:'result',
        missingRequired:scenario === 'missing' ? ['实景验证'] : [],
        coverage:data.coverageKeys.filter((key:string) => scenario !== 'uncovered' || key === 'expected')
          .map((key:string) => ({key,status:'met',basis:'已核对本地运行结果和工程收尾'}))});
    };
    await f.app.step();
    const evidence = JSON.parse(f.calls[0]!.prompt.split('\n').at(-1)!);
    assert.deepEqual(evidence.progression,[{scope:f.scope,revision:1,supplement}]);
    assert.ok(evidence.coverageKeys.includes('progression[0]'));
    const job = f.store.get(r.job.id);
    if (scenario === 'follow') {
      assert.equal(job.phase,'queued');
      assert.ok(job.prompt.includes(supplement));
      assert.ok(!job.prompt.includes('不同空间的要求'));
    }
    if (passed) await f.app.step();
    const goal = f.goals.read(r.goal.id);
    assert.equal(goal.delivery,passed ? 'ready' : undefined);
    if (retained) {
      assert.equal(goal.deliveryPlan?.spaces[0]?.keep,true);
      assert.equal(goal.progress === '旧缺口',scenario === 'manual');
      assert.equal(goal.deliveryFact,undefined);
    }
    assert.equal(goal.status, 'active');
    assert.equal(goal.attention, undefined);
    assert.equal(f.goals.list({status:'ready'}).tasks.length,Number(passed));
    assert.equal(f.goals.list({status:'delivered'}).tasks.length,0);
    assert.ok(!('idleSince' in f.store.get(r.job.id)));
    if (!passed) assert.notEqual(job.phase,'delivered');
    else assert.equal(f.goals.update(goal.id,{expectedRevision:goal.revision,expected:'追加检查'}).delivery,undefined);
  });


test('首次执行只发送目的空间要求，后续清空恢复内置要求', async t => {
  const f = decisionFixture(t, 2);
  const shared = createDevelopmentWorkbench(() => f.root, undefined, () => f.root,
    () => f.scopes.map(id => ({id, name:'项目'})));
  shared.workspaceProgression(f.scope, {revision:0,supplement:'执行本地实景验证'});
  shared.workspaceProgression(f.scopes[1]!, {revision:0,supplement:'其他工作空间的要求'});
  f.port.generate = async () => JSON.stringify({standalone:f.scope, title:'项目核查', work:'核查当前项目'});
  f.app.accept(f.input);
  await f.app.step();
  const first = f.store.jobs()[0]!;
  assert.equal(first.scope, f.scope);
  assert.match(first.prompt, /执行本地实景验证/);
  assert.doesNotMatch(first.prompt, /其他工作空间的要求/);
  shared.workspaceProgression(f.scope, {revision:1,supplement:''});
  f.app.accept({...f.input, id:randomUUID(),text:'另一项检查'});
  await f.app.step();
  const second = f.store.jobs().find(j => j.id !== first.id)!;
  assert.match(second.prompt, /集成和推送/);
  assert.doesNotMatch(second.prompt, /执行本地实景验证|其他工作空间的要求/);
});

import { mkdirSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { deliveryRepository, parsePublication } from '../../src/modules/workbench/infrastructure/delivery-events.ts';
import { goalDelivery } from '../../src/modules/workbench/application/goal-delivery.ts';

function deliveryFixture(root: string) {
  const cwd=path.join(root,'repo');
  mkdirSync(cwd);
  const git=(...args:string[])=>execFileSync('git',['-c','user.name=Test','-c','user.email=test@example.invalid','-c','commit.gpgSign=false',...args],{cwd,encoding:'utf8'}).trim();
  git('init','-q');

  const source='projects/product/services/buildr/src/work.ts';

  const commit=(content:string, subject="test change")=>{
    mkdirSync(path.dirname(path.join(cwd,source)),{recursive:true});
    writeFileSync(path.join(cwd,source),content);
    git('add','--',source);git('commit','-qm',subject+'\n\nBuildr-Task: example');
    return git('rev-parse','HEAD');
  };
  const base=commit('old'), head=commit('new');
  const repo=deliveryRepository(cwd)!;
  const version='1.2.3';
  const record={schema:'buildr.delivery-event/v1',repositoryId:repo.repositoryId,tag:'prod-'+version,commit:head,version,
    method:'CI',evidence:'正式环境流水线 42 已通过回读',verified:true,publishedAt:'2026-12-30T01:02:03Z',platforms:['web']};
  const dir=path.join(cwd,'.git','buildr','delivery-events');
  mkdirSync(dir,{recursive:true});
  const emit=(overrides:object={})=>writeFileSync(path.join(dir,record.tag+'.json'),JSON.stringify({...record,...overrides}));
  const task={complete:true,commits:[{hash:head,repositoryId:repo.repositoryId}]};
  return {repo,record,task,emit,commit,base,cwd,source};
}

test('通用发布证据：核验空间回读和提交归属，同文件后续改动交给助手判断',t=>{
  const f=deliveryFixture(setup(t).root);
  const read=(extra:object)=>parsePublication(JSON.stringify({...f.record,...extra}),f.record.tag+'.json',f.repo.repositoryId);
  for(const extra of [{schema:''},{verified:false},{repositoryId:'other'},{method:''},{evidence:''},{tag:'prod-*'}])
    assert.equal(read(extra),undefined);
  const tasks=[{...f.task,workspaceId:randomUUID(),taskId:'example'}];
  assert.deepEqual(f.repo.history(read({})!,tasks).missing,[]);
  assert.match(f.repo.history(read({commit:f.base})!,tasks).missing.join(),/未包含/);
  const later=f.commit('new + more','继续改进');
  const history=f.repo.history(read({commit:later})!,tasks);
  assert.deepEqual(history.entries?.map(c=>[c.subject,c.task]),[['继续改进',false],['test change',true]]);
  assert.match(f.repo.history(read({})!,[{...tasks[0]!,commits:[...f.task.commits,{...f.task.commits[0]!,hash:later}]}]).missing.join(),/未包含/);
});

for(const scenario of ['ordinary','release','keep','acceptance','newWork','gap','wait','retry','badPeer','archive','shared','upgrade','resume','direct','veto','revert','incomplete'] as const)
  test(`交付整体复核：${scenario}`,async t=>{
    const f=decisionFixture(t), r=receiptFor(f), d=deliveryFixture(f.root);
    let complete=scenario!=='retry';
    const evidence=goalDelivery(()=>d.cwd,()=>({...d.task,complete}));
    Object.assign(f.goals.deliveryEvidence,evidence);
    r.job.links=[{workspaceId:f.scope,taskId:'example'}];
    const discussion = scenario==='archive' || scenario==='shared' ? receiptFor(f,1,r.goal) : undefined;
    const thread = discussion && {...discussion.view,archived:false,hidden:false};
    if (discussion) {
      f.store.save({...discussion.job,phase:'delivered',discussion:{handedOff:randomUUID()}});
      f.goals.canArchiveSession=(_,id)=>scenario!=='shared' || id!==discussion.view.id;
    }
    const collect=(row:typeof r)=>f.store.collect(row.job,{task:row.job.id,goal:row.goal.id,scope:f.scope,
      conversation:row.view.id,run:row.view.run.id,assignment:'核查',status:'completed',sources:[],requests:[row.job.request],
      final:'已核对',steps:[],files:[]});
    assert.ok(collect(r));
    const view={...r.view,archived:false,hidden:false};
    const second=scenario==='badPeer'?receiptFor(f,1):undefined;
    if(second) assert.ok(collect(second));
    let reviews=0, writes=0;
    f.port.conversations={read:async (_:string,id:string)=>{
      if (second?.view.id===id) throw Error('独立目标不可读');
      return structuredClone(thread?.id===id ? thread : view);
    },update:async(_:string,id:string)=>{
      writes++;
      return structuredClone(Object.assign(thread?.id===id ? thread : view,{revision:randomUUID(),archived:true,hidden:true}));
    }} as unknown as AssistantPort['conversations'];
    const current=()=>f.goals.read(r.goal.id);
    f.port.generate=async ({prompt})=>{
      const data=JSON.parse(prompt.split('\n').at(-1)!);
      if(data.publication) {
        reviews++;
        if (scenario==='revert' && data.commitHistory.entries[0].subject==='撤回图纸改动')
          return JSON.stringify({verdict:'wait',summary:'本版已撤回图纸改动'});
        assert.equal(data.publication.commit,d.record.commit);
        if(scenario==='newWork') f.goals.update(r.goal.id,{expectedRevision:current().revision,expected:'追加工作'});
        if(scenario==='wait') return JSON.stringify({verdict:'wait',summary:'仍需升级验证',missingRequired:['升级验证']});
      }
      return JSON.stringify({verdict:'deliver',summary:'已逐项核对',publish:'result',archiveReady:true,missingRequired:[],
        retention:data.publication||data.lifecycle||scenario==='ordinary'?'idle':'ready',
        deliveryConditions:[{scope:f.scope,remaining:['正式环境发布'],upgradeRequired:scenario==='upgrade',needsAcceptance:scenario==='acceptance',keep:scenario==='keep'}],
        coverage:data.coverageKeys.map((key:string)=>({key,status:'met',basis:'逐项完整核对'}))});
    };
    await f.app.step();
    if(scenario==='ordinary') {
      assert.equal(current().status,'completed');assert.equal(writes,0);assert.ok(current().deliveryFact?.at);return;
    }
    assert.equal(current().delivery,'ready');
    assert.equal(current().deliveryPlan?.tasks[0]?.commits[0]?.hash,d.record.commit);
    const revision=current().revision;
    const progressBefore=current().progress;
    const later=scenario==='direct' ? d.commit('new + more','同文件追加功能') :
      scenario==='revert' ? d.commit('old','撤回图纸改动\n\nThis reverts commit '+d.record.commit+'.') : undefined;
    if (scenario==='direct' || scenario==='incomplete') {
      f.routing.route=JSON.stringify({verdict:'deliver',summary:'发布包含已验证的图纸改动',retention:'idle',missingRequired:[],
        coverage:(scenario==='direct'?['publication','deliveryPlan.spaces[0].remaining[0]','expected']:[])
          .map(key=>({key,status:'met',basis:'图纸核对已通过，发布包含实施提交'}))});
    }
    if (scenario==='veto') f.routing.confirm=JSON.stringify({verdict:'wait',summary:'回执与发布条件不一致'});
    d.emit({verified:false});await f.app.step();assert.equal(current().revision,revision);
    if (scenario==='resume') {
      const j=f.store.get(r.job.id);
      f.goals.reviewedDelivery(r.goal.id,revision,{releaseJobs:[{id:j.id,version:j.version,run:j.run,request:j.request}],
        summary:'已完成',fact:{at:new Date().toISOString(),version:d.record.version,method:'GitHub Pre-release',keep:true}});
      await f.app.step();
      assert.equal(f.store.get(j.id).closedRevision,current().revision);
      assert.equal(f.store.get(j.id).delivery,'keep');assert.equal(writes,0);assert.equal(reviews,0);return;
    }
    if (scenario==='archive') {
      t.mock.timers.enable({apis:['setTimeout']});
      f.app.start();
      await until(()=>!f.app.deletionBusy());
      d.emit({});
      t.mock.timers.tick(60000);
      await until(()=>!!f.store.get(r.job.id).sealed);
      f.app.stop();
    } else {
      d.emit(scenario==='gap'?{commit:d.base}:later?{commit:later}:{});
      await f.app.step();
    }
    if(scenario==='retry') {
      assert.ok(current().deliveryPlan?.retryAt);complete=true;
      t.mock.timers.enable({apis:['Date'],now:Date.now()});t.mock.timers.tick(301000);await f.app.step();
    }
    const saved=current();
    if(scenario==='veto'||scenario==='revert'||scenario==='incomplete') {
      assert.equal(saved.delivery,'ready');
      assert.match(saved.deliveryPlan!.gap!,/不一致|撤回图纸|依据尚不完整/);
    } else if(scenario==='gap') {
      assert.equal(saved.delivery,'ready');
      assert.equal(saved.progress,progressBefore);
      assert.equal(saved.deliveryPlan?.gap,undefined);
      assert.ok(saved.deliveryPlan?.checked);
    } else if(scenario==='wait'||scenario==='upgrade') {
      assert.equal(saved.delivery,'ready');assert.match(saved.deliveryPlan!.gap!,/仍需升级验证|升级验收证据/);
    } else if(scenario==='newWork') {
      assert.equal(saved.expected,'追加工作');assert.equal(saved.delivery,undefined);
    } else if(scenario==='acceptance') {
      assert.equal(saved.attention?.kind,'acceptance');assert.equal(saved.status,'active');
    } else {
      assert.equal(saved.status,'completed');assert.equal(saved.deliveryFact?.version,d.record.version);
      assert.equal(saved.deliveryFact?.publication?.commit,later??d.record.commit);
    }
    for(let i=0;i<4;i++)await f.app.step();
    assert.equal(current().revision,saved.revision);
    const direct=scenario==='direct'||scenario==='incomplete';
    assert.equal(reviews,scenario==='gap'||direct?0:1);
    const turns=f.stages.map(call=>JSON.parse(call.prompt.split('\n').at(-1)!)).filter(data=>data.publication);
    const expectedTurns = scenario==='gap' ? [] : direct ? ['receipt_route'] :
      scenario==='newWork' ? ['receipt_route','goal_review'] : ['receipt_route','goal_review','review_result'];
    assert.deepEqual(turns.map(data=>data.source),expectedTurns);
    if (expectedTurns.length===3) {
      const sessions = f.stages.filter(call=>JSON.parse(call.prompt.split('\n').at(-1)!).publication)
        .map(call=>call.restricted?.visibility);
      assert.equal(sessions[0],sessions[2]);
      assert.notEqual(sessions[0],sessions[1]);
    }
    for (const data of turns) {
      assert.equal(data.publication.commit,later??d.record.commit);
      assert.equal(data.deliveryPlan.tasks[0].commits[0].hash,d.record.commit);
      assert.equal(data.tasks[0].receipt.final,'已核对');
      assert.equal(data.commitHistory.entries[0].hash,data.publication.commit);
      if (scenario==='revert') assert.deepEqual(data.commitHistory.entries[0].references,[d.record.commit]);
      assert.ok(!data.publication.inputs);
    }
    // A still-linked unavailable task prevents session archival, not completion.
    assert.equal(writes,scenario==='archive'?2:0, f.store.get(r.job.id).detail);
    if (discussion) {
      assert.equal(thread?.archived,scenario==='archive');
      assert.equal(view.archived,scenario==='archive');
      assert.equal(!!f.store.get(discussion.job.id).sealed,scenario==='archive');
    }
    if(scenario==='archive') assert.ok(f.store.get(r.job.id).sealed);
  });

import { planStore } from '../../src/modules/workbench/persistence/plan-store.ts';
test('删除：名称、范围及额外成果逐项确认，冻结后可跨重启续清，零助手不重建', async t=>{
  const {root}=setup(t), owner=randomUUID(), name='独立助手';
  let fail=true;
  const port = {conversations:{retireAssistant:async (_id:string,input:{expected?:string})=>{
    if (input.expected && fail) throw Error('中断');
    return {ids:[],revision:'test',committed:!!input.expected,active:0,attachments:0,retained:0};
  }}} as unknown as import('../../src/modules/workbench/application/assistant-contract.ts').AssistantPort;
  const start=()=>botInstances(()=>root,(where,id)=>{
    const goals=createDevelopmentWorkbench(where);
    return {goals,assistant:createBotV2(id,where,goals,()=>[],async()=>port)};
  },async()=>port);
  let bots=start();bots.create(owner);
  const prior=bots.open(owner),dir=bots.workspace(owner)!;
  prior.assistant.accept(message('等待处理'));
  prior.goals.create({title:'旧目标',expected:'不能恢复'});
  const plans=planStore(()=>root), settings={name:'例行',instruction:'执行',zone:'UTC',mode:'due' as const,notify:'never' as const,schedule:{kind:'once' as const,at:Date.now()+600000}};
  for(const key of [owner,null]) plans.create(randomUUID(),key,settings,Date.now());
  const preview=async()=>{
    const item=await bots.deletion(owner,{action:'preview',name});
    assert.equal(item.state,'preview');return item;
  };
  const confirm=(ticket:string,extras?:string[],confirmation=name)=>bots.deletion(owner,{action:'confirm',ticket,name,confirmation,extras});
  const first=await preview();assert.equal(first.goals,1);assert.equal(first.plans,1);
  await assert.rejects(confirm(first.ticket,[],'错误'));
  writeFileSync(path.join(dir,'成果.txt'),'我的文件');
  await assert.rejects(confirm(first.ticket),/变化/);
  const next=await preview();assert.deepEqual(next.extras,['workspace/成果.txt']);
  await assert.rejects(confirm(next.ticket),/额外/);
  assert.ok(existsSync(dir));
  await assert.rejects(confirm((await preview()).ticket,next.extras),/中断/);
  assert.equal(bots.status(owner).state,'pending');assert.throws(()=>prior.assistant.accept(message('迟到')));
  fail=false;bots=start();assert.deepEqual(bots.list(),[]);assert.throws(()=>bots.create(owner));
  assert.equal((await confirm((await preview()).ticket,next.extras)).state,'deleted');
  assert.equal(existsSync(dir),false);assert.deepEqual(plans.list().map(plan=>plan.owner),[null]);
  bots=start();bots.start();assert.deepEqual(bots.list(),[]);assert.equal(bots.records()[0]?.state,'deleted');
  assert.throws(()=>bots.create(owner));assert.throws(()=>bots.open(owner));bots.create(randomUUID());assert.equal(bots.list().length,1);bots.stop();
});

test('复核只读本轮回执点选的资料，拒绝越界与链接，不重复传入分工', async t => {
  const f = decisionFixture(t), r = receiptFor(f);
  const dir = path.join(realpathSync(f.root), '.buildr/local/artifacts');
  mkdirSync(dir,{recursive:true});
  const file = path.join(dir,'check.md'), other = path.join(realpathSync(f.root),'private.txt');
  writeFileSync(file,'本项原始证据');
  writeFileSync(other,'无关资料');
  symlinkSync(other,path.join(dir,'alias.txt'));
  assert.equal(f.goals.readReceiptArtifact(f.scope,other,false), undefined);
  assert.throws(() => f.goals.readReceiptArtifact(f.scope,path.join(dir,'alias.txt'),false));
  assert.ok(r.collect([file]));
  f.port.conversations = {read:async()=>r.view} as unknown as AssistantPort['conversations'];
  let calls = 0;
  f.port.generate = async request => {
    const data = JSON.parse(request.prompt.split('\n').at(-1)!);
    assert.doesNotMatch(request.prompt,/无关资料/);
    assert.ok(request.restricted?.keepWarm);
    if (++calls === 1) {
      assert.equal(data.tasks[0].receipt.assignment,undefined);
      assert.doesNotMatch(request.prompt,/本项原始证据/);
      return JSON.stringify({readArtifact:{task:r.job.id,index:0}});
    }
    assert.equal(data.tasks,undefined);
    assert.ok(request.restricted?.replay?.append);
    assert.equal(data.artifact.text,'本项原始证据');
    return JSON.stringify({verdict:'deliver',summary:'已核对',retention:'keep',publish:'result'});
  };
  await f.app.step();
  assert.equal(calls,2);
  assert.equal(f.store.get(r.job.id).phase,'delivered');
});

for (const conflict of ['standalone','new','mixed','control']) test('答复限只读，决策不能扩大范围，纠正后只核查一次：'+conflict, async t => {
  const f = decisionFixture(t,1,botCapacity(),false,false,
    JSON.stringify({text:'我会只读核查。',needsDecision:true,promisedWork:true,reviewOnly:true}));
  const check = {kind:'review',scope:f.scope,title:'核查',expected:'现状',brief:'只读核对菜单'};
  let attempts = 0;
  f.port.generate = async req => {
    const data = JSON.parse(req.prompt.split('\n').at(-1)!);
    assert.equal(data.reviewOnly,true);
    assert.ok(req.restricted?.stablePrefix);
    const live = req.prompt.slice(req.restricted.stablePrefix);
    assert.match(live, /本批只读/);
    assert.ok(live.includes(f.input.id));
    if (attempts) assert.match(live, /previousFailure/);
    if (++attempts === 1) {
      if (conflict === 'standalone') return JSON.stringify({standalone:1,title:'修改',work:'修改菜单'});
      if (conflict === 'control') return JSON.stringify({control:{action:'cancel'}, actions:[]});
      return JSON.stringify({actions:[...(conflict === 'mixed' ? [check] : []),{...check,kind:'new'}]});
    }
    assert.match(data.previousFailure,/只读/);
    return JSON.stringify({actions:[check],instructionIds:[f.input.id]});
  };
  f.app.accept(f.input);
  await f.app.step();
  assert.equal(f.store.jobs().length,0);
  assert.equal(f.goals.list().tasks.length,0);
  await f.app.step();
  assert.equal(attempts,2);
  assert.deepEqual(f.store.jobs().map(j=>[j.review,j.phase]),[[true,'queued']]);
  assert.equal(f.calls.filter(c=>c.restricted?.role==='answer').length,1);
});

test('活跃目标没有执行中任务时，答复收到明确的空运行清单',async t=>{
  const f=decisionFixture(t);
  const goal=f.goals.create({title:'核查',expected:'查证',status:'active',workspaceIds:[f.scope]});
  f.app.accept({...f.input,goal:goal.id,goalRevision:goal.revision,text:'核查还在跑吗？'});
  await f.app.step();
  assert.deepEqual(JSON.parse(f.calls[0]!.prompt.split('\n').at(-1)!).visibleRunningTasks,[]);
});

test('同通道排队时单独记录会话等待，不混入账号容量和 Harness 时间', async t => {
  const f=decisionFixture(t);
  const abort=new AbortController(), hold=Promise.withResolvers<void>();
  const bound=botSessions(randomUUID(),f.store,abort.signal).bind({...f.port,
    generate:botCapacity()(async request=>{
      if(request.runId==='first') await hold.promise;
      request.onUsage?.({timings:{harnessMs:17}});
      return 'ok';
    })});
  const w=assistantWindows();
  const send=(runId:string)=>bound.generate({accountId:'a',agentId:'test',modelId:'m',runId,
    conversationId:'assistant:decision:'+runId,prompt:'p',signal:abort.signal,
    onUsage:u=>w.record(runId==='first'?'check':'decision',u)});
  const first=send('first'),second=send('second');
  await new Promise(resolve=>setTimeout(resolve,35));
  hold.resolve();
  await Promise.all([first,second]);
  const stages=w.diagnostics().decision!.stages;
  assert.ok(stages.sessionWaitMs!.lastMs>=25);
  assert.equal(stages.sessionWaitMs!.samples,1);
  assert.equal(stages.capacityMs!.samples,1);
  assert.equal(stages.harnessMs!.lastMs,17);
  abort.abort();
});

test('复核生成截止时间从账号准入后起算，排队不占用模型预算', async t => {
  const f = decisionFixture(t);
  const limit = botCapacity();
  const hold = Promise.withResolvers<void>();
  const occupied = limit(async () => { await hold.promise; return 'busy'; }, 'receipt');
  const input = {accountId:'a',agentId:'test',modelId:'m',runId:'r',prompt:'p',
    conversationId:'assistant:decision:r',signal:new AbortController().signal};
  const blockers = [occupied(input), occupied(input)];
  const started = Promise.withResolvers<void>();
  const port = scheduledPort({...f.port, generate: async request => {
    started.resolve();
    return new Promise((_, reject) => request.signal.addEventListener('abort', () => reject(request.signal.reason)));
  }}, limit);
  const signal = port.turnSignal!('r', 25);
  const review = port.generateBackground!({...input, signal});
  await new Promise(resolve => setTimeout(resolve, 40));
  assert.equal(signal.aborted, false);
  hold.resolve();
  await Promise.all(blockers);
  await started.promise;
  const keepAlive = setTimeout(() => {}, 1000);
  try { await assert.rejects(review, {name:'TimeoutError'}); }
  finally { clearTimeout(keepAlive); }
});


test('三个常驻原生会话按权限复用，复核建议必须回到原决策确认', async t => {
  const f = decisionFixture(t);
  f.app.accept(f.input);
  await f.app.step();
  const [answer, decision] = f.stages;
  const key = (req: NonNullable<typeof answer>) => [req.restricted?.role, req.restricted?.visibility].join('/');
  // Keep the unrelated foreground job from executing in this isolated test.
  const queued = f.store.jobs()[0]!;
  queued.paused = true;
  f.store.save(queued);
  const reads = new Map();
  f.port.conversations = { read: async (_:string,id:string) => reads.get(id) } as unknown as AssistantPort['conversations'];
  f.port.generate = async () => JSON.stringify({verdict:'deliver',retention:'keep',summary:'已核对',publish:'result'});
  for (let i=0;i<2;i++) {
    const r = receiptFor(f,i);
    reads.set(r.view.id,r.view);
    assert.ok(r.collect());
    await f.app.step();
    const [audit, confirmation] = f.stages.slice(-2);
    assert.ok(!f.stages.some(s=>s.prompt.includes('"source":"receipt_route"')));
    assert.match(audit!.prompt, /"source":"goal_review"/);
    assert.match(confirmation!.prompt, /"source":"review_result"/);
    assert.equal(key(confirmation!),key(decision!));
    assert.notEqual(key(audit!),key(decision!));
    assert.equal(key(audit!),key(f.stages[2]!));
    assert.ok(confirmation!.prompt.includes(r.goal.id));
    for (const turn of [audit!, confirmation!]) {
      assert.match(turn.prompt, /按项目规则完成代码提交、集成和推送/);
      assert.match(turn.prompt, /逐项判断/);
    }
    assert.match(confirmation!.prompt, /"readOnly":false/);
    assert.equal(f.store.get(r.job.id).delivery,'keep');
  }
  assert.ok(f.stages.every(r=>r.restricted?.keepWarm));
  assert.equal(new Set(f.stages.map(key)).size,3);
  assert.notEqual(key(answer!),key(decision!));
});

test('收尾决策共享历史摘录并按任务与运行补读原文，退回疑点后重新确认',async t=>{
  const f = decisionFixture(t), r = receiptFor(f);
  const events: number[] = [];
  const unsubscribe=f.goals.onEvidenceChange(event=>{ if (event.kind==='goal') events.push(event.revision); });
  const saved=f.goals.update(r.goal.id,{expectedRevision:1,progress:'等待复验'},undefined,randomUUID());
  const updated=f.goals.update(r.goal.id,{expectedRevision:saved.revision,progress:'实测切换保留当前页'});
  unsubscribe();
  assert.deepEqual(events,[updated.revision]);
  const run = randomUUID();
  const final = '前'.repeat(900)+'导航切换验证完成'+'后'.repeat(500);
  assert.ok(f.store.collect(r.job,{task:r.job.id,goal:r.goal.id,scope:f.scope,conversation:r.view.id,run,
    assignment:'早期实施',status:'completed',sources:[],requests:[],final,steps:[],files:[]}));
  r.job.version = f.store.get(r.job.id).version;
  assert.ok(r.collect());
  f.port.conversations = {read:async()=>r.view} as unknown as AssistantPort['conversations'];
  f.port.generate = async ({prompt}) => JSON.stringify({verdict:'deliver',retention:'ready',summary:'工程成果待交付',publish:'result',
    missingRequired:[], coverage:JSON.parse(prompt.split('\n').at(-1)!).coverageKeys.map((key:string)=>({key,status:'met',basis:'已核对导航切换及工程收尾'}))});
  f.routing.confirm = [JSON.stringify({readReceipt:{task:r.job.id,run}}),
    '{"verdict":"wait","summary":"核实切换依据"}','{"adopt":true}'];
  await f.app.step();
  const data = f.stages.map(s=>JSON.parse(s.prompt.split('\n').at(-1)!));
  const checks = data.filter(d=>d.source==='goal_review');
  const confirmations = data.filter(d=>d.source==='review_result');
  assert.equal(confirmations.length,3);
  for (const turn of [...checks,confirmations[0],confirmations[2]]) {
    assert.equal(turn.progress,updated.progress);
    assert.equal(turn.progressSource,'workbench');
    assert.equal(turn.revision,updated.revision);
    assert.equal(turn.progressOnly,true);
  }
  assert.deepEqual(confirmations[0].previousReceipts,checks[0].previousReceipts);
  assert.ok(!confirmations[0].previousReceipts[0].excerpt.includes('导航切换验证完成'));
  assert.equal(confirmations[1].originalReceipt.final,final);
  assert.equal(checks[1].doubt,'核实切换依据');
  assert.equal(checks[1].originalReceipt.final,final);
  assert.equal(f.store.get(r.job.id).delivery,'ready');
  assert.equal(f.goals.read(r.goal.id).delivery,'ready');
  assert.equal(f.goals.read(r.goal.id).status,'active');
});

test('决策退回的验证缺口只在补证建议获确认后接续原任务',async t=>{
  const f = decisionFixture(t), r = receiptFor(f);
  assert.ok(r.collect());
  f.port.conversations = {read:async()=>r.view} as unknown as AssistantPort['conversations'];
  f.port.generate = async ({prompt}) => JSON.stringify(JSON.parse(prompt.split('\n').at(-1)!).doubt
    ? {verdict:'follow',safe:true,task:r.job.id,summary:'需补查',brief:'只核查切换结果',missingRequired:['切换结果']}
    : {verdict:'deliver',retention:'keep',summary:'未核准的结论',publish:'result'});
  f.routing.confirm = ['{"verdict":"wait","summary":"缺切换结果"}','{"adopt":true}'];
  await f.app.step();
  assert.equal(f.store.get(r.job.id).phase,'queued');
  assert.ok(!f.app.view().messages.some(m=>m.text.includes('未核准的结论')));
});

test('最终决策可以拒绝复核建议，禁止复核直接发布或补办',async t=>{
  const f = decisionFixture(t), r = receiptFor(f);
  assert.ok(r.collect());
  f.port.conversations = {read:async()=>r.view} as unknown as AssistantPort['conversations'];
  f.port.generate = async () => JSON.stringify({verdict:'deliver',retention:'keep',summary:'这条不得发布',publish:'result'});
  f.routing.confirm = '{"verdict":"wait","summary":"待核对依据"}';
  await f.app.step();
  assert.ok(f.stages.some(s=>s.prompt.includes('"source":"review_result"')));
  const blocked = f.store.get(r.job.id);
  assert.notEqual(blocked.phase,'delivered');
  assert.equal(f.stages.filter(s=>s.prompt.includes('"source":"review_result"')).length,2);
  assert.ok(blocked.reviewBlocked?.resumeCondition?.watches?.length);
  assert.ok(!f.app.view().messages.some(m=>m.text.includes('这条不得发布')));
});

test('答复首轮立即启动，五秒时只追加一次并一次性转述，余项不再等窗口', async t => {
  const f = decisionFixture(t);
  const hold = Promise.withResolvers<void>();
  const seen: string[] = [];
  const app = createBotV2(randomUUID(),()=>f.root,f.goals,()=>[f.scope],async()=>scheduledPort({...f.port,
    async generate(request) {
      if (request.restricted?.steerRun) {
        seen.push('steer');
        assert.match(request.prompt,/第二条.*第三条/);
        return 'accepted:'+request.runId;
      }
      if (request.restricted?.role==='decision') {
        const raw=JSON.parse(request.prompt.split('\n').at(-1)!);
        seen.push(raw.current.map((r:any)=>r.text).join(','));
        return JSON.stringify({answerOnly:true,actions:[],state:[]});
      }
      seen.push('answer');
      if (seen.length === 1) await hold.promise;
      return JSON.stringify({text:'好的',needsDecision:true});
    }},botCapacity()));
  t.after(()=>{hold.resolve();app.stop()});
  const send=(text:string)=>app.accept({...f.input,id:randomUUID(),text});
  app.start();
  send('第一条');
  await until(()=>seen.length===1);
  const start=Date.now();
  send('第二条');send('第三条');
  await until(()=>seen.includes('steer'));
  assert.ok(Date.now()-start>4500);
  send('第四条');
  const end=Date.now();
  hold.resolve();
  await until(()=>!app.view().pending);
  assert.ok(Date.now()-end<4000);
  assert.equal(seen.filter(x=>x==='steer').length,1);
  assert.equal(seen.filter(x=>x==='answer').length,2);
  assert.ok(seen.some(x=>x.startsWith('第一条,第二条,第三条')),JSON.stringify(seen));
});

for (const complete of [true, false]) test('单次只读回执按证据完整性直接决定或独立核查：'+complete, async t => {
  const f = decisionFixture(t);
  f.app.accept(f.input);
  await f.app.step();
  const job = f.store.jobs()[0]!;
  const conversation = randomUUID(), run = randomUUID(), revision = randomUUID();
  Object.assign(job, {review:true, phase:'checking', conversation, run, revision});
  const final = complete ? '已核查菜单。'.repeat(170)+'共有三项' : '尚未确认菜单数量';
  assert.ok(f.store.collect(job, {task:job.id, goal:job.goal!, scope:f.scope, conversation, run,
    assignment:job.title, status:'completed', sources:job.sources, requests:[job.request], final, steps:[], files:[]}));
  f.port.conversations = { read:async()=>({id:conversation,workspaceId:f.scope,revision,requests:[],entries:[],
    run:{id:run,status:'completed',accepted:true,tools:[]}}) } as unknown as AssistantPort['conversations'];
  f.routing.route = complete ? JSON.stringify({verdict:'deliver',summary:'共有三项',publish:'result',retention:'idle',missingRequired:[]}) : '{"review":true}';
  f.port.generate = async () => JSON.stringify({verdict:'wait',needsUser:true,summary:'请确认范围'});
  const count = f.stages.length;
  await f.app.step();
  const turns = f.stages.slice(count);
  assert.match(turns[0]!.prompt, /"source":"receipt_route"/);
  assert.ok(turns[0]!.prompt.includes(final));
  const route = JSON.parse(turns[0]!.prompt.split('\n').at(-1)!);
  assert.match(route.publicAnswer, /我会核对/);
  assert.equal(turns[0]!.restricted?.replay?.historyStart, undefined);
  assert.ok(turns.every(r => !r.prompt.includes('"recent":[')));
  assert.equal(turns.some(r=>r.prompt.includes('"source":"goal_review"')), !complete);
  assert.equal(turns.some(r=>r.prompt.includes('"source":"review_result"')), !complete);
  assert.equal(f.store.get(job.id).phase==='delivered',complete);
});

test('用量表按助手、模型和档位统计，保留缺报与原生压缩，明细只投影诊断字段', async t => {
  const {bots,root,reopen} = setup(t);
  const id=randomUUID(), other=randomUUID();
  bots.create(id);
  bots.create(other);
  const writer = assistantStore(()=>path.join(root,'agent-bot-v2',id),'decision');
  const win = assistantWindows(writer);
  win.record('decision',{input:100,cached:80,output:10,mode:'resident',model:'m',tier:'priority',
    native:{opened:true,compacted:true,afterCompaction:false},timings:{generationMs:100}});
  win.record('decision',{input:300,cached:0,output:20,mode:'resident',model:'m',tier:'priority',
    native:{opened:false,compacted:false,afterCompaction:true},timings:{generationMs:300}});
  win.record('check',{input:25,model:'m',tier:'default'});
  win.record('answer',{failure:'limited'});
  writer.recordMetric({kind:'window',role:'check',reason:'budget',compact:true});
  const query = (key:string,range='today',authorizeRead=()=>{}) => botInstancesHttp(bots).handleTopLevel({
    request:{method:'GET'},pathname:`/api/v1/agent-bot-v2/instances/${key}/assistant/usage`,
    searchParams:new URLSearchParams({range}),authorizeRead,
  });
  await assert.rejects(query(id,'today',()=>{throw Error('denied');}),/denied/);
  await assert.rejects(query(id,'all'),/最近七天/);
  assert.equal(reopen().open(other).assistant.usageReport('7d').total.calls,0);
  const report=reopen().open(id).assistant.usageReport('1h');
  assert.deepEqual(JSON.parse(JSON.stringify((await query(id,'1h'))?.body)).total,JSON.parse(JSON.stringify(report.total)));
  assert.equal(report.total.calls,3);
  assert.equal(report.total.input,425);
  assert.equal(report.total.uncached,320);
  assert.equal(report.total.hitRate,0.2);
  assert.equal(report.total.cacheMissing,1);
  assert.equal(report.total.limited,1);
  assert.equal(report.total.medianMs,200);
  assert.equal(report.total.p95Ms,300);
  assert.equal(report.total.compacted,1);
  assert.equal(report.total.opened,1);
  assert.equal(report.total.afterCompaction,1);
  assert.equal(report.recent[2]?.cached,0);
  assert.equal(report.recent[1]?.cached,undefined);
});

test('引用缺少 scopes 的任务回报并跨空间核对，两条回执只使用三个常驻原生会话', async t => {
  const f = decisionFixture(t, 2);
  const source = randomUUID();
  f.store.recordMetric({ kind: 'clear', role: 'answer' });
  const db = new DatabaseSync(path.join(f.root, 'assistant.sqlite'));
  try {
    db.prepare('INSERT INTO messages(id, body) VALUES (?, ?)').run(source, JSON.stringify({
      id: source, at: Date.now(), role: 'assistant', goal: randomUUID(), task: randomUUID(), text: '核查建议',
    }));
  } finally { db.close(); }
  const reads = new Map();
  f.port.conversations = { read: async (_:string,id:string) => reads.get(id) } as unknown as AssistantPort['conversations'];
  let target = f.scope;
  f.port.generate = async r => r.prompt.includes('goal_review')
    ? JSON.stringify({verdict:'deliver',retention:'keep',summary:'已核对',publish:'result'})
    : JSON.stringify({actions:[{kind:'review',scope:target,goal:'',task:'',title:'菜单核查',expected:'说明菜单',taskTitle:'核查菜单',brief:'只读核查菜单并给出结论'}]});
  const origins: string[] = [];
  for (const scope of f.scopes) {
    target = scope;
    const id = randomUUID();
    f.app.accept({...f.input, id, routing: undefined, scopes: [scope], replyTo:source});
    await f.app.step();
    origins.push(id);
    for (const job of f.store.jobs()) if (!job.paused) { job.paused = true; f.store.save(job); }
  }
  for (const [i,scope] of f.scopes.entries()) {
    const receipt = receiptFor({...f,scope}, i);
    receipt.job.sources = [origins[i]!];
    reads.set(receipt.view.id, receipt.view);
    assert.ok(receipt.collect());
  }
  await f.app.step();
  const keys = new Map<string, Set<string>>();
  for (const r of f.stages) {
    assert.ok(r.restricted?.keepWarm && r.restricted.visibility);
    const role = r.prompt.includes('"source":"goal_review"') ? 'check' : r.restricted.role;
    if (!keys.has(role)) keys.set(role,new Set());
    keys.get(role)!.add(r.restricted.role + '/' + r.restricted.visibility);
  }
  assert.equal(f.stages.filter(r=>r.prompt.includes('"source":"goal_review"')).length,2);
  assert.equal(f.stages.filter(r=>r.prompt.includes('"source":"review_result"')).length,2);
  assert.equal(keys.size,3);
  assert.equal(new Set([...keys.values()].flatMap(s=>[...s])).size,3);
});

test('目录排序和移除空间均复用原线程，快照排除已移除项', async t => {
  const f = decisionFixture(t,2);
  for (let i=0;i<3;i++) {
    if (i === 1) f.scopes.reverse();
    if (i === 2) f.scopes.pop();
    f.app.accept({...f.input,id:randomUUID(),mode:'chat'});
    await f.app.step();
  }
  const [a,b,c] = f.stages.map(r=>r.restricted!.visibility);
  assert.equal(a,b);
  assert.equal(a,c);
  assert.deepEqual(Object.keys(f.stages[2]!.restricted!.replay!.directory!),f.scopes);
});

test('新建线程的身份变化只记录原因，不持久化目录、账号和连接标识', t => {
  const { root } = setup(t);
  const store = assistantStore(() => root, 'answer');
  const win = assistantWindows(store);
  const identity = { account:'private-account', directory:'private-directory', selection:'private-route' };
  const record = (opened = true) => win.record('answer', {
    mode:'resident', native:{opened, compacted:false, afterCompaction:false},
  }, {...identity});
  record();
  record(false);
  record();
  identity.directory += '2';
  record();
  identity.account += '2';
  record();
  identity.selection += '2';
  record();
  const reasons: unknown[] = [];
  store.readMetrics(0,Date.now(),e=>{
    assert.doesNotMatch(JSON.stringify(e),/private-/);
    if (e.kind === 'call') reasons.push(e.usage.opening);
  });
  assert.deepEqual(reasons,['first',undefined,'reopened','reopened','account','selection']);
});

test('主聊增量跨越完成未归档、连续纯交流和异步气泡，答复与决策独立补齐', async t => {
  const f = decisionFixture(t);
  f.port.generate = async () => JSON.stringify({actions:[], state:[], answerOnly:true});
  for (let i=0; i<4; i++) {
    f.app.accept({...f.input, id:randomUUID(), mode:'chat', text:'交流第'+i+'轮'});
    await f.app.step();
  }
  const r = receiptFor(f);
  r.job.phase = 'delivered';
  f.goals.update(r.goal.id, {expectedRevision:r.goal.revision, status:'completed', result:{summary:'审查完成'}});
  assert.ok(r.collect());
  const report = '检查记录'.repeat(1600) + '建议修复阻塞后的自动推进';
  const db = new DatabaseSync(path.join(f.root,'assistant.sqlite'));
  try {
    for (const [text,role,visible] of [['不可见的后台日志','notice',false],['公开提醒','notice',true],[report,'assistant',true]]) {
      const id = randomUUID();
      db.prepare('INSERT INTO messages(id,body) VALUES (?,?)').run(id, JSON.stringify({
        id, at:Date.now(), role, visible, text, task:r.job.id, goal:r.goal.id,
      }));
    }
  } finally { db.close(); }
  f.app.accept({...f.input,id:randomUUID(),text:'按你的建议修改'});
  await f.app.step();
  const turns = f.calls.slice(-2);
  assert.deepEqual(turns.map(c=>c.restricted?.role),['answer','decision']);
  for (const {prompt,restricted} of turns) {
    assert.ok(restricted?.replay?.historyStart);
    assert.equal(restricted.replay.consumed?.length,restricted.role === 'answer' ? 1 : 2);
    let last = -1;
    for (const text of ['交流第0轮','交流第1轮','交流第2轮','交流第3轮','公开提醒',report,'按你的建议修改']) {
      const index = prompt.indexOf(text);
      assert.ok(index > last, text.slice(-20));
      last = index;
    }
    for (const hidden of ['不可见的后台日志',r.goal.id,r.job.id,r.job.run!]) assert.ok(!prompt.includes(hidden));
  }
});

test('冷启动完整恢复长报告，决策首次参与时补齐超过恢复预算的跨页增量', async () => {
  const {assistantWindows,publicHistory} = await import('../../src/modules/workbench/application/assistant-window.ts');
  const windows = assistantWindows();
  const rows = Array.from({length:115},(_,index)=>({
    id:String(index), seq:index, at:index, role:index===1 ? 'user' as const : 'assistant' as const,
    text:index===2 ? '超长报告'.repeat(4000) : '新消息'.repeat(50),
  }));
  const store = {history:(before:number,after:number)=>rows.slice(after,before).reverse().slice(0,100)};
  const recover = (role:'answer'|'decision', before:number) =>
    publicHistory(windows,role,store,[],[],before,200000).map(m=>m.text);
  assert.deepEqual(recover('answer',3),rows.slice(1,3).map(row=>row.text));
  assert.deepEqual(recover('decision',115),rows.slice(1).map(row=>row.text));
  assert.deepEqual(recover('answer',115),recover('decision',115));
});

test('登记仍在但身份不可读仅作停用；移除后旧路径不能恢复旧身份', async () => {
  const {assistantDirectory} = await import('../../src/modules/workbench/application/bot-workspaces.ts');
  const read = assistantDirectory();
  const a = { rootPath:'/not-for-model',status:'ready',workspace:{id:'a',name:'甲'} };
  const missing = {rootPath:a.rootPath,status:'unavailable',workspace:null};
  assert.equal(read([a]).a!.name,'甲');
  assert.equal(read([missing]).a,null);
  assert.equal(read([a]).a!.name,'甲');
  assert.equal(Object.keys(read([])).length,0);
  assert.equal(Object.keys(read([missing])).length,0);
  assert.doesNotMatch(JSON.stringify(read([a])),/not-for-model/);
});

test('决策生成期间移除目标空间，禁止用旧目录创建任务，恢复后新消息可派发', async t => {
  const f = decisionFixture(t,2);
  const target = f.scopes[1]!;
  let active = false;
  f.port.generate = async () => {
    if (!active) f.scopes.splice(1);
    return JSON.stringify({standalone:target, title:'盘点资料',work:'只读盘点指定空间资料'});
  };
  f.app.accept(f.input);
  await f.app.step();
  assert.equal(f.store.jobs().length,0);
  f.scopes.push(target);
  active = true;
  f.app.accept({...f.input,id:randomUUID()});
  await f.app.step();
  assert.deepEqual(f.store.jobs().map(j=>j.scope),[target]);
});

test('工作助手缺少原生能力时明确提示且不尝试单次生成', async t => {
  const f = decisionFixture(t);
  f.port.connections = { list: async () => ({connections:[{id:f.pick.connection, enabled:true,
    configPath:'fixture', capabilities:{text:true}}]}) } as AssistantPort['connections'];
  f.app.accept(f.input);
  await f.app.step();
  assert.equal(f.stages.length, 0);
  assert.match(f.app.view().messages.at(-1)!.text, /常驻/);
});

test('前缀复用只比较同线程连续两次完整观测，压缩、重开和缺报不算零', () => {
  const w = assistantWindows();
  function sample(thread:string, opened:boolean, cached?:number, compacted=false) {
    w.record('answer', {input:opened ? 100 : 200, cached, native:{thread, opened, compacted, afterCompaction:false}});
  }
  sample('a', true, 0);
  sample('a', false, 80);
  sample('a', false, 150, true);
  sample('b', true, 0);
  sample('b', false);
  const s = w.diagnostics().answer!;
  assert.equal(s.prefixSamples, 1);
  assert.equal(s.prefixReuse, 0.8);
  assert.equal(s.uncached, 370);
});

test('历史索引保留每个任务的最新摘要、未反馈和失败回执，不移动覆盖索引',async () => {
  const {receiptHistory}=await import('../../src/modules/workbench/application/assistant-window.ts');
  const row={task:'a',run:'1',excerpt:'证据'.repeat(500),status:'completed',feedback:'已说明'.repeat(140)};
  const rows=[row,{...row,run:'2'},{...row,task:'b'},{...row,run:'3',feedback:undefined},{...row,run:'4',status:'failed'}];
  const projected=receiptHistory(rows);
  assert.deepEqual(projected.map(r=>r.run),rows.map(r=>r.run));
  for (const i of [0,2,3,4]) assert.deepEqual(projected[i],rows[i]);
  assert.equal(projected[1]?.truncated,true);
  assert.ok(projected[1]!.excerpt.length < 250);
  assert.equal(receiptHistory(rows,true)[1]!.feedback,row.feedback);
});

for (const mode of ['exact','older','ambiguous'] as const) test('复核补读历史后，最终决策共享原文且不能把缺证当完成 '+mode,async t=>{
  const f = decisionFixture(t), r = receiptFor(f);
  const run = randomUUID(), task = r.job.id;
  const final = '前'.repeat(900)+'目标甲的验收项已逐个核实'+'后'.repeat(600);
  for (let i=0;i<(mode==='exact'?1:14);i++) {
    assert.ok(f.store.collect(r.job,{task,goal:r.goal.id,scope:f.scope,conversation:r.view.id,run:i?randomUUID():run,
      assignment:'核实旧证据',status:'completed',sources:[],requests:[],final:i?'其他记录':final,steps:[],files:[]}));
    r.job.version=f.store.get(task).version;
  }
  assert.ok(r.collect());
  f.port.conversations = {read:async()=>r.view} as unknown as AssistantPort['conversations'];
  f.port.generate = async ({prompt})=>{
    const data=JSON.parse(prompt.split('\n').at(-1)!);
    if(!data.originalReceipt) return JSON.stringify({readReceipt:mode==='exact'?{task,run}:
      {task,query:mode==='older'?'验收项已逐个核实':'其他记录'}});
    return JSON.stringify({verdict:'deliver',retention:'ready',summary:'核对图纸，已完成工程收尾',publish:'result',
      missingRequired:[],coverage:(data.coverageKeys ?? ['expected']).map((key:string)=>({key,status:'met',basis:'已核实'}))});
  };
  await f.app.step();
  const data=f.stages.map(s=>JSON.parse(s.prompt.split('\n').at(-1)!));
  const checks=data.filter(d=>d.source==='goal_review'), decision=data.find(d=>d.source==='review_result');
  assert.equal(checks.length,2);
  assert.equal(checks[0].previousReceipts.length,mode==='exact'?1:12);
  assert.ok(!JSON.stringify(checks[0]).includes('验收项已逐个核实'));
  assert.deepEqual(checks[1].originalReceipt,decision.originalReceipt);
  if(mode==='ambiguous') {
    assert.equal(decision.originalReceipt.unavailable,true);
    assert.notEqual(f.store.get(task).delivery,'ready');
  } else {
    assert.equal(decision.originalReceipt.final,final);
    assert.equal(f.store.get(task).delivery,'ready');
  }
});

test('工作台按任务和运行精确补读，拒绝越界且不把超预算原文截成完整结果',async t=>{
  const {lookup}=await import('../../src/modules/workbench/application/bot-lookup.ts');
  const f=decisionFixture(t), r=receiptFor(f);
  assert.ok(r.collect());
  const read=(query:string, scopes:string[], budget=3000)=>lookup({lookup:[{kind:'receipts',query}]},
    f.store,f.goals,scopes,{},budget).facts[0]!.results as any[];
  const key=r.job.id+'/'+r.job.run;
  assert.equal(read(key,f.scopes)[0].final,'已核对');
  assert.deepEqual(read(key,[]),[]);
  assert.deepEqual(read(r.job.id+'/'+randomUUID(),f.scopes),[]);
});

test('未复用前缀区分无样本、缓存超出上轮输入和缺报',async t=>{
  const {usageReport}=await import('../../src/modules/workbench/application/assistant-usage.ts');
  const f=decisionFixture(t), w=assistantWindows(f.store);
  const native={thread:'same',opened:false,compacted:false,afterCompaction:false};
  w.record('answer',{input:100,cached:0,native});
  assert.equal(usageReport(f.store,'1h').total.unreusedPrefix,null);
  w.record('answer',{input:300,cached:200,native});
  w.record('answer',{input:400,native});
  w.record('answer',{input:500,cached:100,native:{...native,compacted:true}});
  const report=usageReport(f.store,'1h');
  assert.equal(report.total.meanUnreusedPrefix,0);
  assert.equal(report.total.prefixSamples,1);
  assert.deepEqual(report.recent.map(row=>row.unreusedPrefix),[undefined,undefined,0,undefined]);
});

test('上下文统计按上轮输入加权，区分新建成本、增长与分段字节',async t=>{
  const {usageReport}=await import('../../src/modules/workbench/application/assistant-usage.ts');
  const f=decisionFixture(t), w=assistantWindows(f.store);
  for(const [input,cached] of [[100,0],[300,90],[400,150]] as const) w.record('decision',{input,cached,
    native:{thread:'same',priorWindow:input===400?325:undefined,opened:!cached,compacted:false,afterCompaction:false,sections:{current:42},evidenceSaved:50}});
  const total=usageReport(f.store,'1h').total;
  const report=usageReport(f.store,'1h');
  assert.deepEqual(report.recent.map(row=>row.unreusedPrefix),[150,10,undefined]);
  assert.equal(total.unreusedPrefix,160);
  assert.equal(report.groups[0]?.meanUnreusedPrefix,80);
  assert.equal(w.diagnostics('1h').decision?.unreusedPrefix,160);
  assert.equal(total.prefixReuse,0.6);
  assert.equal(total.prefixSamples,2);
  assert.equal(total.inputGrowth,300);
  assert.equal(total.coldUncached,100);
  assert.equal(total.sections.current,126);
  assert.equal(f.store.lastCall('decision')?.native?.sectionTokenEstimates?.current,75);
  assert.equal(total.evidenceSaved,150);
  assert.equal(f.store.lastCall('decision')?.historyInput,325);
  assert.equal(f.store.lastCall('decision')?.newInput,75);
});

for (const scenario of ['verified','archive','missing','wait','stale'] as const)
  test(`指令核查交付：无发布权限和本地仓库仍按核查回执判断 ${scenario}`,async t=>{
    const f=decisionFixture(t), r=receiptFor(f);
    const current=()=>f.goals.read(r.goal.id);
    const source=randomUUID(), run=randomUUID(), conversation=randomUUID(), revision=randomUUID();
    const final='生产查询技能回读部署 42，线上图纸可用';
    f.app.accept({...f.input,mode:'chat'});
    await f.app.step();
    r.job.sources=[f.input.id];
    const probeView={...r.view,id:conversation,revision,run:{...r.view.run,id:run}};
    const original={...r.view,archived:false,hidden:false};
    const probe={...probeView,archived:false,hidden:false};
    const view=(id:string)=>id===conversation?probe:original;
    f.port.conversations={read:async (_:string,id:string)=>structuredClone(view(id)),
      update:async (_:string,id:string)=>structuredClone(Object.assign(view(id),{revision:randomUUID(),archived:true,hidden:true}))} as unknown as AssistantPort['conversations'];
    f.port.generate=async ({prompt})=>{
      const data=JSON.parse(prompt.split('\n').at(-1)!);
      if(!data.coverageKeys) return JSON.stringify({deliveryChecks:[{goal:r.goal.id,scope:f.scope,brief:'核查图纸生产上线'}]});
      if(data.publication && scenario==='wait') return JSON.stringify({verdict:'wait',summary:'无法确认线上版本'});
      return JSON.stringify({verdict:'deliver',summary:'已逐项核对',publish:'result',archiveReady:true,missingRequired:[],
        retention:data.lifecycle || (data.publication && scenario==='archive')?'idle':data.publication?'keep':'ready',
        version:'42',proofs:data.tasks.filter((task:any)=>task.deliveryCheck).map((task:any)=>({task:task.task,run,quote:scenario==='missing'?'用户说已发布':final})),
        coverage:data.coverageKeys.map((key:string)=>({key,status:'met',basis:'逐项核对'}))});
    };
    assert.ok(f.store.collect(r.job,{task:r.job.id,goal:r.goal.id,scope:f.scope,conversation:r.view.id,run:r.job.run!,
      assignment:r.job.title,status:'completed',sources:r.job.sources,requests:[r.job.request],final:'实施完成',steps:[],files:[]}));
    await f.app.step();
    assert.equal(current().delivery,'ready');
    const before=current().revision;
    f.app.accept({...f.input,id:source,goal:r.goal.id,goalRevision:before,text:'图纸已上线，帮我核查交付'});
    await f.app.step();
    const job=f.store.jobs().find(j=>j.deliveryCheck);
    assert.ok(job,JSON.stringify(f.store.inbox().events.map(e=>e.lastError)));
    assert.equal(current().revision,before);
    assert.ok(job.review);
    assert.match(job.prompt,/禁止发布/);
    assert.equal(f.store.get(r.job.id).run,r.job.run);
    if(scenario==='stale') f.goals.update(r.goal.id,{expectedRevision:before,expected:'追加要求'});
    assert.ok(f.store.collect({...job,run,conversation,revision,phase:'checking'},{task:job.id,goal:r.goal.id,scope:f.scope,
      conversation,run,assignment:job.assignment!,status:'completed',sources:[source],requests:[job.request],final,steps:[],files:[]}));
    await f.app.step();
    if(scenario==='stale') {assert.equal(current().expected,'追加要求');assert.equal(current().status,'active');return;}
    if(scenario==='verified' || scenario==='archive') {
      assert.equal(current().status,'completed',JSON.stringify(current().deliveryPlan));
      assert.equal(current().deliveryFact?.publication?.source,source);
      assert.equal(current().deliveryFact?.version,'42');
      assert.ok(f.store.get(r.job.id).reviewBasis?.covered.includes(source));
    } else {
      assert.equal(current().delivery,'ready');
      assert.ok(current().deliveryPlan?.gap);
    }
    assert.equal(f.store.get(job.id).phase,'delivered');
    for(let i=0;i<4;i++) await f.app.step();
    assert.equal(probe.archived,scenario==='archive');
    assert.equal(original.archived,scenario==='archive');
  });

test('指令核查交付：按主聊点名的多个目标分别核查，不转发其他目标线索',async t=>{
  const f=decisionFixture(t);
  const rows=[0,1,2].map(i=>receiptFor(f,i));
  f.port.conversations={read:async (_:string,id:string)=>structuredClone(rows.find(r=>r.view.id===id)!.view)} as unknown as AssistantPort['conversations'];
  f.port.generate=async ({prompt})=>{
    const data=JSON.parse(prompt.split('\n').at(-1)!);
    if(data.coverageKeys) return JSON.stringify({verdict:'deliver',summary:'实施完成',publish:'result',archiveReady:true,
      missingRequired:[],retention:'ready',coverage:data.coverageKeys.map((key:string)=>({key,status:'met',basis:'核对通过'}))});
    if(!data.lookupResults) return JSON.stringify({lookup:[{kind:'goals',query:'图纸'}]});
    return JSON.stringify({deliveryChecks:rows.slice(0,2).map((r,i)=>({goal:r.goal.id,scope:f.scope,brief:'核查流水线编号'+i}))});
  };
  for(const r of rows) {
    assert.ok(f.store.collect(r.job,{task:r.job.id,goal:r.goal.id,scope:f.scope,conversation:r.view.id,run:r.job.run!,
      assignment:r.job.title,status:'completed',sources:[],requests:[r.job.request],final:'核对通过',steps:[],files:[]}));
    await f.app.step();
  }
  f.app.accept({...f.input,catalog:true,text:'图纸0和图纸1已上线，分别核查流水线编号0和流水线编号1'});
  await f.app.step();
  const jobs=f.store.jobs().filter(j=>j.deliveryCheck);
  assert.equal(jobs.length,2,JSON.stringify(f.store.inbox().events.map(e=>e.lastError)));
  for(const i of [0,1]) {
    const job=jobs.find(j=>j.goal===rows[i]!.goal.id)!;
    assert.ok(job.review && job.prompt.includes('流水线编号'+i));
    assert.ok(!job.prompt.includes('流水线编号'+(1-i)));
  }
  assert.equal(f.goals.read(rows[2]!.goal.id).delivery,'ready');
});

test('宿主刷新按同角色最新调用恢复统计，不跨失败、压缩或原生线程', t => {
  const { root } = setup(t);
  const store = assistantStore(() => root, 'answer');
  const sample = (thread: string, input: number, compacted = false) => {
    assistantWindows(store).record('answer', {input, cached: 75,
      native: {thread, opened:false, compacted, afterCompaction:false}});
    return store.lastCall('answer')?.previousInput;
  };
  assert.equal(sample('a',100), undefined);
  assistantWindows(store).record('decision', {input:500,cached:0});
  assert.equal(sample('a',200), 100);
  assert.equal(store.lastCall('answer')?.prefixReuse, 0.75);
  assistantWindows(store).record('answer', {failure:'timeout'});
  assert.equal(sample('a',300), undefined);
  assert.equal(sample('b',400), undefined);
  assert.equal(sample('b',500,true), undefined);
  assert.equal(sample('b',600), undefined);
  assert.equal(sample('b',700), 600);
});

test('连续上下文只复用本轮可见的同身份同原文引用', () => {
  const reference = {role:'assistant',id:randomUUID(),text:'背景'.repeat(200)};
  const current = [{text:'按上面方案做',reference}];
  const build = (recent:unknown[]) => payload({recent,current,scopes:[]} as any,true,[]);
  assert.equal(build([reference]).split(reference.text).length,2);
  for (const recent of [[],[{...reference,id:randomUUID()}],[{...reference,text:'后来已更正'}],[{...reference,role:'user'}]])
    assert.ok(build(recent).includes(reference.text));
  assert.equal(reference.text.length,400);
});

test('后台失败保留可区分的有限分类', async () => {
  const {generationFailure} = await import('../../src/modules/workbench/application/assistant-contract.ts');
  assert.equal(generationFailure({status:409,staleReview:true}),'staleReview');
  assert.equal(generationFailure({status:409}),'conflict');
  assert.equal(generationFailure({name:'Handoff'}),'handoff');
  assert.equal(generationFailure({status:429}),'limited');
  assert.equal(generationFailure({code:'sensitive'}),'other');
});

test('确认模型可补读完整复核材料，不必另派任务',async t=>{
  const f=decisionFixture(t), r=receiptFor(f);
  assert.ok(r.collect());
  f.port.conversations={read:async()=>r.view} as unknown as AssistantPort['conversations'];
  f.port.generate=async ({prompt})=> JSON.stringify({verdict:'deliver',retention:'ready',summary:'已完成',publish:'result',
    missingRequired:[],coverage:JSON.parse(prompt.split('\n').at(-1)!).coverageKeys.map((key:string)=>({key,status:'met',basis:'已核对'}))});
  f.routing.confirm=['{"readReview":"full"}','{"adopt":true}'];
  await f.app.step();
  const turns=f.stages.filter(s=>s.prompt.includes('"source":"review_result"'));
  assert.equal(turns.length,2);
  assert.match(turns[1].prompt,/本轮已恢复原始要求/);
  assert.equal(f.store.get(r.job.id).delivery,'ready');
});

test('分项复核与确认共享范围，独立建议达标不提前交付整体', async t => {
  const f = decisionFixture(t), advice = receiptFor(f), impl = receiptFor(f,1,advice.goal);
  advice.job.review = true;
  impl.job.phase = 'running';
  impl.job.paused = true;
  f.store.save(impl.job);
  assert.ok(advice.collect([],true));
  f.port.conversations = {read:async()=>advice.view} as unknown as AssistantPort['conversations'];
  f.port.generate = async () => JSON.stringify({verdict:'deliver', retention:'idle', summary:'已核对',publish:'result'});
  await f.app.step();
  const turns = f.stages.map(s=>JSON.parse(s.prompt.split('\n').at(-1)!)).filter(d=>['review_result','goal_review'].includes(d.source));
  assert.equal(turns.length,2);
  for (const turn of turns) {
    assert.equal(turn.reviewScope,'assignment');
    assert.equal(turn.focus,advice.job.id);
    assert.equal(turn.siblings[0].task,impl.job.id);
  }
  assert.equal(f.store.get(advice.job.id).taskDelivery?.run,advice.job.run);
  assert.equal(f.store.get(impl.job.id).phase,'running');
  assert.ok(!f.goals.read(advice.goal.id).delivery);
});

test('分项受阻登记同轮尚未到达的关联回执，补齐后只恢复一次整体核对', async t => {
  const f = decisionFixture(t), a = receiptFor(f), b = receiptFor(f,1,a.goal);
  b.job.phase = 'running';
  b.job.paused = true;
  f.store.save(b.job);
  assert.ok(a.collect([],true));
  f.port.conversations = {read:async(_:string,id:string)=>id===a.view.id?a.view:b.view} as unknown as AssistantPort['conversations'];
  f.port.generate = async ({prompt}) => {
    const data = JSON.parse(prompt.split('\n').at(-1)!);
    if (data.reviewScope === 'assignment') return JSON.stringify({verdict:'wait',summary:'需要关联证明',dependsOn:b.job.id,missingRequired:['关联证明']});
    return JSON.stringify({verdict:'deliver',retention:'ready',summary:'已核对',publish:'result',missingRequired:[],
      coverage:data.coverageKeys.map((key:string)=>({key,status:'met',basis:'联合核对完成'}))});
  };
  await f.app.step();
  const blocked=f.store.get(a.job.id);
  assert.equal(blocked.reviewBlocked?.kind,'verification');
  assert.ok(blocked.reviewBlocked?.resumeCondition?.watches?.some(w=>w.kind==='peer-receipt' && w.taskId===b.job.id && !w.baselineRun));
  b.job.version=f.store.get(b.job.id).version;
  b.job.paused=false;
  b.job.phase='delivered';
  b.job.checkedRun=b.job.run;
  assert.ok(b.collect([],true));
  await f.app.step();
  assert.equal(f.goals.read(a.goal.id).delivery,'ready');
  const count=f.stages.length;
  await f.app.step();
  assert.equal(f.stages.length,count);
});

test('两份旧受阻回执整体复核，只保留待环境任务，新版就绪才唤醒', async t=>{
  const f=decisionFixture(t), a=receiptFor(f), b=receiptFor(f,1,a.goal);
  let current=false;
  f.goals.desktopStatus=()=>({current,generation:current?'new':'old',deferred:!current});
  b.job.review=true;
  for(const r of [a,b]) { r.job.recheckRun=r.job.run; assert.ok(r.collect([],true)); }
  f.port.conversations={read:async(_:string,id:string)=>id===a.view.id?a.view:b.view} as unknown as AssistantPort['conversations'];
  f.port.generate=async ({prompt})=>{
    const data=JSON.parse(prompt.split('\n').at(-1)!);
    return JSON.stringify({verdict:'wait',summary:'仍需实测刷新',missingRequired:['原生刷新'],task:a.job.id,satisfiedTasks:[b.job.id],
      blockedKind:current?'verification':'external',...(!current && {resumeCondition:{kind:'desktop-ready',summary:'等待新版加载'}})});
  };
  await f.app.step();
  assert.equal(f.store.get(b.job.id).phase,'delivered');
  assert.equal(f.store.get(b.job.id).taskDelivery?.run,b.job.run);
  assert.equal(f.store.get(a.job.id).reviewBlocked?.resumeCondition?.kind,'desktop-ready');
  const before=f.stages.length;
  await f.app.step();
  assert.equal(f.stages.length,before);
  current=true;
  await f.app.step();
  assert.ok(f.stages.length>before);
  assert.equal(f.store.get(a.job.id).reviewBlocked?.kind,'verification');
  assert.ok(!f.goals.read(a.goal.id).delivery);
  assert.equal(f.store.get(b.job.id).phase,'delivered');
});

for (const mark of ['none', 'owner', 'other'] as const)
test(`只读评估触发重审，桌面缺口回到单项已结算的实施任务，换代后只补验一次：${mark}`, async t=>{
  const f=decisionFixture(t), impl=receiptFor(f), advice=receiptFor(f,1,impl.goal);
  if (mark !== 'none') createDevelopmentWorkbench(() => f.root, undefined, () => f.root,
    () => f.scopes.map(id => ({id, name:'项目'}))).workspaceProgression(f.scope, {revision:0,supplement:'验证原生刷新'});
  let current=false;
  f.goals.desktopStatus=()=>({generation:current?'new':'old',current,deferred:!current});
  Object.assign(impl.job,{attempts:2,phase:'delivered',checkedRun:impl.job.run,taskDelivery:{run:impl.job.run}});
  Object.assign(advice.job,{review:true,recheckRun:advice.job.run});
  for(const r of [impl,advice]) assert.ok(r.collect([],true));
  f.port.conversations={read:async(_:string,id:string)=>id===impl.view.id?impl.view:advice.view} as unknown as AssistantPort['conversations'];
  f.port.generate=async ({prompt})=>{
    const data=JSON.parse(prompt.split('\n').at(-1)!);
    const gap={task:impl.job.id,summary:'待补验刷新',missingRequired:['原生刷新']};
    if (!current) return JSON.stringify({...gap,verdict:'wait',satisfiedTasks:[advice.job.id],
      blockedKind:'external',resumeCondition:{kind:'desktop-ready',summary:'新版就绪后复验'}});
    return JSON.stringify({...gap,verdict:'follow',safe:true,authorizedCheck:true,brief:'核实三个页面实际刷新',
      coverage:data.coverageKeys.map((key:string)=>({key,status:key===(mark==='none'?'expected':'progression[0]')?'open':'met',
        ...(key==='progression[0]' && {repairTask:mark==='owner'?impl.job.id:advice.job.id}),basis:'缺原生刷新'}))});
  };
  await f.app.step();
  const waiting=f.store.get(impl.job.id);
  assert.equal(waiting.phase,'blocked');
  assert.equal(waiting.reviewBlocked?.resumeCondition?.kind,'desktop-ready');
  assert.equal(f.store.get(advice.job.id).phase,'delivered');
  assert.equal(f.store.get(advice.job.id).reviewBlocked,undefined);
  assert.equal(f.app.view().jobs.find(j=>j.id===impl.job.id)?.canRecheck,true);
  await f.app.step();
  assert.equal(f.store.get(impl.job.id).version,waiting.version);
  current=true;
  await f.app.step();
  const next=f.store.get(impl.job.id);
  if (mark === 'other') {
    assert.equal(next.phase,'blocked');
    assert.equal(next.run,waiting.run);
    return;
  }
  assert.equal(next.phase,'queued',next.detail);
  assert.equal(next.attempts,2);
  assert.equal(next.desktopWake,undefined);
  assert.match(next.prompt,/仅只读补验已就绪资源/);
  assert.equal(f.store.get(advice.job.id).phase,'delivered');
});

for (const withdrawn of [false,true]) test(`资源就绪只唤醒原任务读验证，派发前资源撤回：${withdrawn}`,async t=>{
  const f=decisionFixture(t), r=receiptFor(f);
  let ready=false;
  f.goals.reviewSignals=()=>[{key:'sample',label:'样本可用',ready}];
  r.job.attempts=2;
  r.job.actions=Array.from({length:8},(_,i)=>({key:String(i),basis:'old',task:r.job.id,run:r.job.run,
    scope:f.scope,action:'follow',brief:'原路径',reason:'缺少样本'}));
  assert.ok(r.collect([],true));
  f.port.conversations={read:async()=>r.view} as unknown as AssistantPort['conversations'];
  f.port.generate=async({prompt})=>{
    const data=JSON.parse(prompt.split('\n').at(-1)!);
    const gap={task:r.job.id,summary:'补验',missingRequired:['缺少样本']};
    if(!ready) return JSON.stringify({...gap,verdict:'wait',blockedKind:'verification',
      resumeCondition:{kind:'external-condition',signal:'sample',summary:'等待样本'}});
    assert.equal(data.tasks[0].signalRecheck,'sample');
    if(withdrawn) ready=false;
    return JSON.stringify({...gap,verdict:'follow',safe:true,authorizedCheck:true,brief:'只读核实样本',
      coverage:data.coverageKeys.map((key:string)=>({key,status:'open',basis:'缺少实测'}))});
  };
  await f.app.step();
  const blocked=f.store.get(r.job.id);
  assert.equal(blocked.phase,'blocked');
  await f.app.step();
  assert.equal(f.store.get(r.job.id).version,blocked.version);
  ready=true;
  await f.app.step();
  const next=f.store.get(r.job.id);
  assert.equal(next.phase,withdrawn?'blocked':'queued',next.detail);
  assert.equal(next.attempts,2);
  assert.equal(next.signalWake,undefined);
  assert.equal(next.actions?.length,withdrawn?undefined:1);
  if(!withdrawn) assert.match(next.prompt,/仅只读补验/);
});

for (const behavior of ['advance','readonly','unsafe','unknown','no-gap','approval','override'] as const)
  test(`复核建议等待，决策按原授权重新安排：${behavior}`, async t => {
    const f = decisionFixture(t), r = receiptFor(f);
    r.job.review = behavior === 'readonly';
    r.job.attempts = 2; // persisted before the action history was introduced
    assert.ok(r.collect([],true));
    f.port.conversations = { read:async()=>r.view } as unknown as AssistantPort['conversations'];
    f.port.generate = async () => JSON.stringify({verdict:'wait', summary:'当前条件不足', task:r.job.id,
      missingRequired:['核实实际尺寸'], needsUser:behavior === 'approval', blockedKind:'verification'});
    f.routing.confirm = JSON.stringify({
      verdict:behavior === 'override' ? 'deliver' : 'follow', task:behavior === 'unknown' ? randomUUID() : r.job.id,
      summary:'仍有未核实的尺寸要求', safe:behavior !== 'unsafe', brief:'核实尺寸，保留原成果',
      missingRequired:['核实实际尺寸'],coverage:[{key:'expected',status:behavior === 'no-gap' ? 'met':'open',basis:'缺少尺寸'}],
    });
    await f.app.step();
    const job = f.store.get(r.job.id);
    assert.equal(f.goals.read(r.goal.id).delivery,undefined);
    assert.equal(job.run,r.job.run);
    if (behavior === 'advance' || behavior === 'readonly') {
      assert.equal(job.phase,'queued',job.detail);
      assert.equal(job.attempts,3);
      assert.equal(job.actions?.[0]?.run,r.job.run);
      assert.equal(job.actions?.[0]?.reason,'仍有未核实的尺寸要求');
      assert.equal(job.review,r.job.review);
      assert.equal(Object.hasOwn(f.app.view().jobs[0]!,'actions'),false);
      if (job.review) assert.match(job.prompt,/只读，不修改/);
      assert.doesNotMatch(job.prompt,/隔离样本|可编辑计划/);
      assert.equal(f.stages.filter(x=>x.prompt.includes('"source":"goal_review"')).length,1);
    } else {
      assert.notEqual(job.phase,'queued');
      assert.equal(job.request,r.job.request);
      assert.equal(job.actions,undefined);
    }
  });

test('资源重评排队后条件撤回，重启也不能越过派发前检查',async t=>{
  const f=decisionFixture(t),r=receiptFor(f);
  r.job.recheckRun=r.job.run;
  r.job.signalWake={run:r.job.run!,key:'local'};
  let ready=true, sends=0;
  f.goals.reviewSignals=()=>[{key:'local',label:'本地依赖',ready}];
  assert.ok(r.collect([],true));
  f.port.conversations={read:async()=>r.view,send:async()=>{sends++;throw Error('stale')}} as unknown as AssistantPort['conversations'];
  f.port.generate=async()=>JSON.stringify({verdict:'follow',summary:'缺实测',brief:'补齐实测',safe:true,task:r.job.id,
    authorizedCheck:true, missingRequired:['实测'],coverage:[{key:'expected',status:'open',basis:'缺实测'}]});
  await f.app.step();
  const queued=f.store.get(r.job.id);
  assert.equal(queued.phase,'queued',queued.detail);
  assert.equal(queued.reviewBasis?.resource?.kind,'signal');
  ready=false;
  f.app.stop();
  const reboot=createBotV2(randomUUID(),()=>f.root,f.goals,()=>[f.scope],async()=>f.port,()=>({[f.scope]:'空间0'}));
  t.after(()=>reboot.stop());
  await reboot.step();
  const after=f.store.get(r.job.id);
  assert.equal(sends,0);
  assert.equal(after.request,r.job.request);
  assert.equal(after.actions,undefined);
  assert.equal(after.phase,'checking');
  assert.match(after.detail!,/资源已变化/);
  assert.deepEqual(after.signalWake,{run:r.job.run,key:'local'});
  await reboot.step();
  assert.equal(sends,0);
  assert.equal(f.store.get(r.job.id).phase,'blocked');
  assert.equal(f.store.get(r.job.id).actions,undefined);
});

test('发版通知汇总：多目标独立核查并补齐二次复核规则，结束后仅发一条 AI 总结且归档静默', async t => {
  const f = decisionFixture(t);
  const d = deliveryFixture(f.root);
  const r1 = receiptFor(f, 0);
  const r2 = receiptFor(f, 1);
  Object.assign(f.goals.deliveryEvidence, goalDelivery(() => d.cwd, () => ({ ...d.task, complete: true })));
  f.goals.canArchiveSession = () => true;
  r1.job.links = [{ workspaceId: f.scope, taskId: 'example-1' }];
  r2.job.links = [{ workspaceId: f.scope, taskId: 'example-2' }];
  const views = new Map([
    [r1.view.id, { ...r1.view, archived: false, hidden: false }],
    [r2.view.id, { ...r2.view, archived: false, hidden: false }],
  ]);
  for (const r of [r1, r2]) {
    assert.ok(f.store.collect(r.job, {
      task: r.job.id, goal: r.goal.id, scope: f.scope, conversation: r.view.id, run: r.view.run.id,
      assignment: '核查', status: 'completed', sources: [], requests: [r.job.request], final: '已核对', steps: [], files: [],
    }));
  }
  f.port.conversations = {
    read: async (_: string, id: string) => structuredClone(views.get(id)!),
    update: async (_: string, id: string) => structuredClone(Object.assign(views.get(id)!, { revision: randomUUID(), archived: true, hidden: true })),
  } as unknown as AssistantPort['conversations'];
  const summaryCalls: any[] = [];
  f.port.generate = async ({ prompt }) => {
    const data = JSON.parse(prompt.split('\n').at(-1)!);
    if (data.source === 'release_summary') {
      summaryCalls.push(data);
      return JSON.stringify({ text: 'v1.0.0 两个目标均已完成发布核查。' });
    }
    return JSON.stringify({
      verdict: 'deliver', summary: '已逐项核对', publish: 'result', archiveReady: true, missingRequired: [],
      retention: data.publication || data.lifecycle ? 'idle' : 'ready',
      deliveryConditions: [{ scope: f.scope, remaining: ['正式环境发布'], upgradeRequired: false, needsAcceptance: false, keep: false }],
      coverage: data.coverageKeys.map((key: string) => ({ key, status: 'met', basis: '逐项完整核对' })),
    });
  };
  await f.app.step();
  assert.equal(f.goals.read(r1.goal.id).delivery, 'ready');
  assert.equal(f.goals.read(r2.goal.id).delivery, 'ready');
  const beforeReleaseAssistantCount = f.app.view().messages.filter(m => m.role === 'assistant' && m.visible !== false).length;

  d.emit({});
  await f.app.step();
  assert.equal(f.goals.read(r1.goal.id).status, 'completed');
  assert.equal(f.goals.read(r2.goal.id).status, 'completed');
  // Secondary review must receive both release decision rules and full evidence.
  const confirmCalls = f.stages
    .map(call => ({ prompt: call.prompt, data: JSON.parse(call.prompt.split('\n').at(-1)!) }))
    .filter(item => item.data.source === 'review_result' && item.data.publication);
  assert.equal(confirmCalls.length, 2);
  for (const call of confirmCalls) {
    assert.match(call.prompt, /upgradeRequired/);
    assert.match(call.prompt, /deliveryPlan/);
    assert.equal(call.data.publication.commit, d.record.commit);
    assert.ok(call.data.commitHistory);
    assert.ok(call.data.deliveryPlan);
    assert.ok(call.data.tasks.length);
  }
  // No per-goal visible release notices before batch summary.
  assert.equal(f.app.view().messages.filter(m => m.visible !== false && m.role === 'notice' && m.text.includes(d.record.tag)).length, 0);
  // Waiting for sessionOnly archival before sending the single summary.
  assert.equal(summaryCalls.length, 0);

  // Trigger sessionOnly closeout and archival.
  for (let i = 0; i < 4; i++) await f.app.step();
  assert.equal(views.get(r1.view.id)!.archived, true, f.store.get(r1.job.id).detail);
  assert.equal(views.get(r2.view.id)!.archived, true, f.store.get(r2.job.id).detail);
  assert.equal(summaryCalls.length, 1);
  assert.equal(summaryCalls[0].entries.length, 2);
  assert.equal(summaryCalls[0].entries.every((e: any) => e.sessionOutcome === 'archived'), true);
  const visibleAssistant = f.app.view().messages.filter(m => m.role === 'assistant' && m.visible !== false && m.text.includes('两个目标均已完成发布核查'));
  assert.equal(visibleAssistant.length, 1);
  assert.equal(visibleAssistant[0]!.goal, undefined);
  // Silent archival records stay hidden, no duplicate visible assistant bubbles.
  assert.equal(f.app.view().messages.filter(m => m.role === 'notice' && m.text.includes('已完成并归档')).every(m => m.visible === false), true);
  assert.equal(f.app.view().messages.filter(m => m.role === 'assistant' && m.visible !== false).length, beforeReleaseAssistantCount + 1);
});

test('发版通知汇总：发布已完成但后续会话归档失败时区分结果，不误报未完成', async t => {
  const f = decisionFixture(t);
  const d = deliveryFixture(f.root);
  const r = receiptFor(f, 0);
  Object.assign(f.goals.deliveryEvidence, goalDelivery(() => d.cwd, () => ({ ...d.task, complete: true })));
  f.goals.canArchiveSession = () => true;
  r.job.links = [{ workspaceId: f.scope, taskId: 'example' }];
  const view = { ...r.view, archived: false, hidden: false };
  assert.ok(f.store.collect(r.job, {
    task: r.job.id, goal: r.goal.id, scope: f.scope, conversation: r.view.id, run: r.view.run.id,
    assignment: '核查', status: 'completed', sources: [], requests: [r.job.request], final: '已核对', steps: [], files: [],
  }));
  let allowArchive = true;
  f.port.conversations = {
    read: async () => structuredClone(view),
    update: async () => {
      if (!allowArchive) throw Object.assign(Error('会话忙'), { code: 'agent_busy' });
      return structuredClone(Object.assign(view, { revision: randomUUID(), archived: true, hidden: true }));
    },
  } as unknown as AssistantPort['conversations'];
  const summaryCalls: any[] = [];
  f.port.generate = async ({ prompt }) => {
    const data = JSON.parse(prompt.split('\n').at(-1)!);
    if (data.source === 'release_summary') {
      summaryCalls.push(data);
      return JSON.stringify({ text: '目标已完成发布，仅会话归档失败。' });
    }
    return JSON.stringify({
      verdict: 'deliver', summary: '已核实上线', publish: 'result', archiveReady: true, missingRequired: [],
      retention: data.publication || data.lifecycle ? 'idle' : 'ready',
      deliveryConditions: [{ scope: f.scope, remaining: ['正式环境发布'], upgradeRequired: false, needsAcceptance: false, keep: false }],
      coverage: data.coverageKeys.map((key: string) => ({ key, status: 'met', basis: '已核对' })),
    });
  };
  await f.app.step();
  d.emit({});
  await f.app.step();
  assert.equal(f.goals.read(r.goal.id).status, 'completed');
  allowArchive = false;
  for (let i = 0; i < 4; i++) await f.app.step();
  assert.equal(f.goals.read(r.goal.id).status, 'completed');
  assert.equal(summaryCalls.length, 1);
  assert.equal(summaryCalls[0].entries[0].goalStatus, 'completed');
  assert.equal(summaryCalls[0].entries[0].sessionOutcome, 'issue');
  assert.equal(f.store.get(r.job.id).phase,'delivered');
  assert.ok(f.store.get(r.job.id).archiveIssue);
  assert.match(summaryCalls[0].entries[0].sessionIssue, /目标已完成，但关联会话暂未归档。/);
  assert.doesNotMatch(summaryCalls[0].entries[0].sessionIssue, /未确认目标已完成/);
});

test('发版通知汇总：需用户决定的目标即时反馈，不等待同批其他目标', async t => {
  const f = decisionFixture(t);
  const d = deliveryFixture(f.root);
  const r1 = receiptFor(f, 0);
  const r2 = receiptFor(f, 1);
  Object.assign(f.goals.deliveryEvidence, goalDelivery(() => d.cwd, () => ({ ...d.task, complete: true })));
  f.goals.canArchiveSession = () => true;
  r1.job.links = [{ workspaceId: f.scope, taskId: 'example-1' }];
  r2.job.links = [{ workspaceId: f.scope, taskId: 'example-2' }];
  const views = new Map([
    [r1.view.id, { ...r1.view, archived: false, hidden: false }],
    [r2.view.id, { ...r2.view, archived: false, hidden: false }],
  ]);
  for (const r of [r1, r2]) {
    assert.ok(f.store.collect(r.job, {
      task: r.job.id, goal: r.goal.id, scope: f.scope, conversation: r.view.id, run: r.view.run.id,
      assignment: '核查', status: 'completed', sources: [], requests: [r.job.request], final: '已核对', steps: [], files: [],
    }));
  }
  f.port.conversations = {
    read: async (_: string, id: string) => structuredClone(views.get(id)!),
    update: async (_: string, id: string) => structuredClone(Object.assign(views.get(id)!, { revision: randomUUID(), archived: true, hidden: true })),
  } as unknown as AssistantPort['conversations'];
  const summaryCalls: any[] = [];
  f.port.generate = async ({ prompt }) => {
    const data = JSON.parse(prompt.split('\n').at(-1)!);
    if (data.source === 'release_summary') {
      summaryCalls.push(data);
      return JSON.stringify({ text: '汇总：目标2完成，目标1待决定已提醒。' });
    }
    if (data.publication && data.goalId === r1.goal.id) {
      return JSON.stringify({ verdict: 'wait', needsUser: true, summary: '需用户确认是否放行例外' });
    }
    return JSON.stringify({
      verdict: 'deliver', summary: '已核实上线', publish: 'result', archiveReady: true, missingRequired: [],
      retention: data.publication || data.lifecycle ? 'idle' : 'ready',
      deliveryConditions: [{ scope: f.scope, remaining: ['正式环境发布'], upgradeRequired: false, needsAcceptance: false, keep: false }],
      coverage: data.coverageKeys.map((key: string) => ({ key, status: 'met', basis: '已核对' })),
    });
  };
  await f.app.step();
  d.emit({});
  await f.app.step();
  const immediate = f.app.view().messages.filter(m => m.visible !== false && m.role === 'notice' && m.goal === r1.goal.id && m.text.includes('需用户确认是否放行例外'));
  assert.equal(immediate.length, 1);
  assert.equal(immediate[0]!.informational, false);
  assert.match(immediate[0]!.text, /^需要你决定：.*已纳入但无法完成最终核对.*在主聊直接回复/);
  // Goal 2 completes and archives, then AI summary includes both with immediateNotified marked.
  for (let i = 0; i < 4; i++) await f.app.step();
  assert.equal(summaryCalls.length, 1);
  assert.equal(summaryCalls[0].actionRequired, true);
  assert.equal(summaryCalls[0].newActionRequired, false);
  assert.deepEqual(summaryCalls[0].actionRequiredGoals, [r1.goal.title]);
  assert.deepEqual(summaryCalls[0].alreadyNotifiedTitles, [r1.goal.title]);
  const g1 = summaryCalls[0].entries.find((e: any) => e.title === r1.goal.title);
  assert.equal(g1.immediateNotified, true);
  assert.equal(g1.summary, undefined);
  assert.equal(g1.gap, undefined);
  assert.equal(g1.attention, 'decision');
  assert.equal(g1.inclusion, 'included');
});

test('发版通知汇总：无需用户决定的真正阻塞即时反馈，汇总显式列出仍待交付目标', async t => {
  const f = decisionFixture(t);
  const d = deliveryFixture(f.root);
  const r1 = receiptFor(f, 0);
  const r2 = receiptFor(f, 1);
  Object.assign(f.goals.deliveryEvidence, goalDelivery(() => d.cwd, () => ({ ...d.task, complete: true })));
  f.goals.canArchiveSession = () => true;
  r1.job.links = [{ workspaceId: f.scope, taskId: 'example-1' }];
  r2.job.links = [{ workspaceId: f.scope, taskId: 'example-2' }];
  const views = new Map([
    [r1.view.id, { ...r1.view, archived: false, hidden: false }],
    [r2.view.id, { ...r2.view, archived: false, hidden: false }],
  ]);
  for (const r of [r1, r2]) {
    assert.ok(f.store.collect(r.job, {
      task: r.job.id, goal: r.goal.id, scope: f.scope, conversation: r.view.id, run: r.view.run.id,
      assignment: '核查', status: 'completed', sources: [], requests: [r.job.request], final: '已核对', steps: [], files: [],
    }));
  }
  f.port.conversations = {
    read: async (_: string, id: string) => structuredClone(views.get(id)!),
    update: async (_: string, id: string) => structuredClone(Object.assign(views.get(id)!, { revision: randomUUID(), archived: true, hidden: true })),
  } as unknown as AssistantPort['conversations'];
  const summaryCalls: any[] = [];
  f.port.generate = async ({ prompt }) => {
    const data = JSON.parse(prompt.split('\n').at(-1)!);
    if (data.source === 'release_summary') {
      summaryCalls.push(data);
      return JSON.stringify({ text: '汇总：目标2已完成，目标1仍待交付（阻塞已即时提醒）。' });
    }
    if (data.publication && data.goalId === r1.goal.id) {
      return JSON.stringify({ verdict: 'wait', blocked: true, summary: '发布提交已撤销目标改动' });
    }
    return JSON.stringify({
      verdict: 'deliver', summary: '已核实上线', publish: 'result', archiveReady: true, missingRequired: [],
      retention: data.publication || data.lifecycle ? 'idle' : 'ready',
      deliveryConditions: [{ scope: f.scope, remaining: ['正式环境发布'], upgradeRequired: false, needsAcceptance: false, keep: false }],
      coverage: data.coverageKeys.map((key: string) => ({ key, status: 'met', basis: '已核对' })),
    });
  };
  await f.app.step();
  d.emit({});
  await f.app.step();
  // Genuine non-user-decision blocker must surface immediately before sibling finishes archiving.
  const immediate = f.app.view().messages.filter(m => m.visible !== false && m.role === 'notice' && m.goal === r1.goal.id && m.text.includes('发布提交已撤销目标改动'));
  assert.equal(immediate.length, 1);
  assert.equal(immediate[0]!.informational, true);
  assert.match(immediate[0]!.text, /^无需你处理。.*已纳入但无法完成最终核对.*仍待交付/);
  assert.equal(f.goals.read(r1.goal.id).delivery, 'ready');
  assert.equal(f.goals.read(r1.goal.id).attention, undefined);
  assert.equal(summaryCalls.length, 0);

  for (let i = 0; i < 4; i++) await f.app.step();
  assert.equal(summaryCalls.length, 1);
  assert.equal(summaryCalls[0].actionRequired, false);
  assert.equal(summaryCalls[0].newActionRequired, false);
  assert.deepEqual(summaryCalls[0].alreadyNotifiedTitles, [r1.goal.title]);
  assert.deepEqual(summaryCalls[0].pendingDeliveryGoals, [r1.goal.title]);
  const g1 = summaryCalls[0].entries.find((e: any) => e.title === r1.goal.title);
  assert.equal(g1.outcome, 'gap');
  assert.equal(g1.delivery, 'ready');
  assert.equal(g1.inclusion, 'included');
  assert.equal(g1.immediateNotified, true);
  assert.equal(g1.summary, undefined);
  assert.equal(g1.gap, undefined);
});

test('发版通知汇总：普通待补查仍待交付不即时播报，随 AI 汇总显式列出', async t => {
  const f = decisionFixture(t);
  const d = deliveryFixture(f.root);
  const r1 = receiptFor(f, 0);
  const r2 = receiptFor(f, 1);
  Object.assign(f.goals.deliveryEvidence, goalDelivery(() => d.cwd, () => ({ ...d.task, complete: true })));
  f.goals.canArchiveSession = () => true;
  r1.job.links = [{ workspaceId: f.scope, taskId: 'example-1' }];
  r2.job.links = [{ workspaceId: f.scope, taskId: 'example-2' }];
  const views = new Map([
    [r1.view.id, { ...r1.view, archived: false, hidden: false }],
    [r2.view.id, { ...r2.view, archived: false, hidden: false }],
  ]);
  for (const r of [r1, r2]) {
    assert.ok(f.store.collect(r.job, {
      task: r.job.id, goal: r.goal.id, scope: f.scope, conversation: r.view.id, run: r.view.run.id,
      assignment: '核查', status: 'completed', sources: [], requests: [r.job.request], final: '已核对', steps: [], files: [],
    }));
  }
  f.port.conversations = {
    read: async (_: string, id: string) => structuredClone(views.get(id)!),
    update: async (_: string, id: string) => structuredClone(Object.assign(views.get(id)!, { revision: randomUUID(), archived: true, hidden: true })),
  } as unknown as AssistantPort['conversations'];
  const summaryCalls: any[] = [];
  f.port.generate = async ({ prompt }) => {
    const data = JSON.parse(prompt.split('\n').at(-1)!);
    if (data.source === 'release_summary') {
      summaryCalls.push(data);
      return JSON.stringify({ text: '汇总：目标2已完成，目标1仍待交付（待补齐升级证据）。' });
    }
    if (data.publication && data.goalId === r1.goal.id) {
      return JSON.stringify({ verdict: 'wait', summary: '尚缺升级验收证据，待后续补查' });
    }
    return JSON.stringify({
      verdict: 'deliver', summary: '已核实上线', publish: 'result', archiveReady: true, missingRequired: [],
      retention: data.publication || data.lifecycle ? 'idle' : 'ready',
      deliveryConditions: [{ scope: f.scope, remaining: ['正式环境发布'], upgradeRequired: false, needsAcceptance: false, keep: false }],
      coverage: data.coverageKeys.map((key: string) => ({ key, status: 'met', basis: '已核对' })),
    });
  };
  await f.app.step();
  d.emit({});
  await f.app.step();
  assert.equal(f.app.view().messages.filter(m => m.visible !== false && m.role === 'notice' && m.goal === r1.goal.id).length, 0);
  for (let i = 0; i < 4; i++) await f.app.step();
  assert.equal(summaryCalls.length, 1);
  assert.deepEqual(summaryCalls[0].pendingDeliveryGoals, [r1.goal.title]);
  const g1 = summaryCalls[0].entries.find((e: any) => e.title === r1.goal.title);
  assert.equal(g1.outcome, 'retry');
  assert.equal(g1.delivery, 'ready');
  assert.equal(g1.immediateNotified, undefined);
});

test('发版通知汇总：同一目标重试仅措辞变化不重复补报，转为完成或阻塞仍正常通知', async t => {
  const f = decisionFixture(t);
  const d = deliveryFixture(f.root);
  const r = receiptFor(f, 0);
  Object.assign(f.goals.deliveryEvidence, goalDelivery(() => d.cwd, () => ({ ...d.task, complete: true })));
  f.goals.canArchiveSession = () => true;
  r.job.links = [{ workspaceId: f.scope, taskId: 'example' }];
  const view = { ...r.view, archived: false, hidden: false };
  assert.ok(f.store.collect(r.job, {
    task: r.job.id, goal: r.goal.id, scope: f.scope, conversation: r.view.id, run: r.view.run.id,
    assignment: '核查', status: 'completed', sources: [], requests: [r.job.request], final: '已核对', steps: [], files: [],
  }));
  f.port.conversations = {
    read: async () => structuredClone(view),
    update: async () => structuredClone(Object.assign(view, { revision: randomUUID(), archived: true, hidden: true })),
  } as unknown as AssistantPort['conversations'];
  const summaryCalls: any[] = [];
  let releaseAttempt = 0;
  f.port.generate = async ({ prompt }) => {
    const data = JSON.parse(prompt.split('\n').at(-1)!);
    if (data.source === 'release_summary') {
      summaryCalls.push(data);
      return JSON.stringify({ text: '发版汇总 #' + summaryCalls.length });
    }
    if (data.publication) {
      releaseAttempt++;
      if (releaseAttempt === 1) return JSON.stringify({ verdict: 'wait', summary: '尚缺升级验收证据（第1次表述）' });
      if (releaseAttempt === 2) return JSON.stringify({ verdict: 'wait', observe:{afterSeconds:300,reason:'等待实际验收'}, summary: '仍缺少升级验收记录，暂无新增回执（第2次换说法）' });
      return JSON.stringify({
        verdict: 'deliver', summary: '已补齐升级验收证据并完成发布核查', publish: 'result', archiveReady: true, missingRequired: [],
        retention: 'idle',
        deliveryConditions: [{ scope: f.scope, remaining: ['正式环境发布'], upgradeRequired: false, needsAcceptance: false, keep: false }],
        coverage: data.coverageKeys.map((key: string) => ({ key, status: 'met', basis: '已核对' })),
      });
    }
    return JSON.stringify({
      verdict: 'deliver', summary: '实施完成', publish: 'result', archiveReady: true, missingRequired: [],
      retention: 'ready',
      deliveryConditions: [{ scope: f.scope, remaining: ['正式环境发布'], upgradeRequired: false, needsAcceptance: false, keep: false }],
      coverage: data.coverageKeys.map((key: string) => ({ key, status: 'met', basis: '已核对' })),
    });
  };
  await f.app.step();
  d.emit({});
  await f.app.step();
  assert.equal(summaryCalls.length, 1);
  const firstPlan = f.goals.read(r.goal.id).deliveryPlan!;
  assert.ok(firstPlan.checkedEvidence);
  assert.equal(firstPlan.gap, '尚缺升级验收证据（第1次表述）');

  // No new evidence, no model turn. A new verification is independently observable.
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  t.mock.timers.tick(301_000);
  await f.app.step();
  assert.equal(releaseAttempt,1);
  assert.equal(f.goals.read(r.goal.id).deliveryPlan!.checkedEvidence,firstPlan.checkedEvidence);
  f.goals.readVerificationDigest=()=> 'new-report';
  await f.app.step();
  assert.equal(releaseAttempt,2);
  assert.ok(f.goals.read(r.goal.id).deliveryPlan!.observation);
  assert.equal(f.goals.read(r.goal.id).deliveryPlan!.gap, '仍缺少升级验收记录，暂无新增回执（第2次换说法）');
  assert.equal(summaryCalls.length, 2, '新证据对应独立核查结果');

  // Advance again; outcome genuinely transitions from retry -> complete.
  t.mock.timers.tick(301_000);
  await f.app.step();
  for (let i = 0; i < 4; i++) await f.app.step();
  assert.equal(f.goals.read(r.goal.id).status, 'completed');
  assert.equal(summaryCalls.length, 3, '实际结果变化为已完成应正常补报');
  assert.equal(summaryCalls[2].entries[0].goalStatus, 'completed');
});

test('发版通知汇总：未纳入、部分纳入与证据不足目标均静默跳过且保留内部证据，不阻塞已纳入目标', async t => {
  const f = decisionFixture(t);
  const d = deliveryFixture(f.root);
  const unshippedCommit = d.commit('unshipped', 'later change');
  const rExcluded = receiptFor(f, 0);
  const rUnknown = receiptFor(f, 1);
  const rPartial = receiptFor(f, 2);
  const rIncluded = receiptFor(f, 3);
  Object.assign(f.goals.deliveryEvidence, goalDelivery(() => d.cwd, ({ taskId }) => {
    if (taskId === 'excluded-task') return { complete: true, commits: [{ hash: unshippedCommit, repositoryId: d.repo.repositoryId }] };
    if (taskId === 'partial-task') return { complete: true, commits: [{ hash: d.record.commit, repositoryId: d.repo.repositoryId }, { hash: unshippedCommit, repositoryId: d.repo.repositoryId }] };
    if (taskId === 'included-task') return { complete: true, commits: [{ hash: d.record.commit, repositoryId: d.repo.repositoryId }] };
    return { complete: true, commits: [] };
  }));
  f.goals.canArchiveSession = () => true;
  rExcluded.job.links = [{ workspaceId: f.scope, taskId: 'excluded-task' }];
  rUnknown.job.links = [{ workspaceId: f.scope, taskId: 'unknown-task' }];
  rPartial.job.links = [{ workspaceId: f.scope, taskId: 'partial-task' }];
  rIncluded.job.links = [{ workspaceId: f.scope, taskId: 'included-task' }];
  const views = new Map([
    [rExcluded.view.id, { ...rExcluded.view, archived: false, hidden: false }],
    [rUnknown.view.id, { ...rUnknown.view, archived: false, hidden: false }],
    [rPartial.view.id, { ...rPartial.view, archived: false, hidden: false }],
    [rIncluded.view.id, { ...rIncluded.view, archived: false, hidden: false }],
  ]);
  for (const r of [rExcluded, rUnknown, rPartial, rIncluded]) {
    assert.ok(f.store.collect(r.job, {
      task: r.job.id, goal: r.goal.id, scope: f.scope, conversation: r.view.id, run: r.view.run.id,
      assignment: '核查', status: 'completed', sources: [], requests: [r.job.request], final: '已核对', steps: [], files: [],
    }));
  }
  f.port.conversations = {
    read: async (_: string, id: string) => structuredClone(views.get(id)!),
    update: async (_: string, id: string) => structuredClone(Object.assign(views.get(id)!, { revision: randomUUID(), archived: true, hidden: true })),
  } as unknown as AssistantPort['conversations'];
  const summaryCalls: any[] = [];
  const releaseReviews: string[] = [];
  f.port.generate = async ({ prompt }) => {
    const data = JSON.parse(prompt.split('\n').at(-1)!);
    if (data.source === 'release_summary') {
      summaryCalls.push(data);
      return JSON.stringify({ text: '已确认 1 个已纳入目标完成核查。' });
    }
    if (data.publication) {
      releaseReviews.push(data.goal?.title ?? '');
      return JSON.stringify({
        verdict: 'deliver', summary: '已确认纳入本次版本并完成核查', publish: 'result', archiveReady: true, missingRequired: [],
        retention: 'idle',
        deliveryConditions: [{ scope: f.scope, remaining: ['正式环境发布'], upgradeRequired: false, needsAcceptance: false, keep: false }],
        coverage: data.coverageKeys.map((key: string) => ({ key, status: 'met', basis: '已核对' })),
      });
    }
    return JSON.stringify({
      verdict: 'deliver', summary: '实施完成', publish: 'result', archiveReady: true, missingRequired: [],
      retention: 'ready',
      deliveryConditions: [{ scope: f.scope, remaining: ['正式环境发布'], upgradeRequired: false, needsAcceptance: false, keep: false }],
      coverage: data.coverageKeys.map((key: string) => ({ key, status: 'met', basis: '已核对' })),
    });
  };
  await f.app.step();
  const excludedProgressBefore = f.goals.read(rExcluded.goal.id).progress;
  const partialProgressBefore = f.goals.read(rPartial.goal.id).progress;
  const unknownProgressBefore = f.goals.read(rUnknown.goal.id).progress;
  d.emit({});
  await f.app.step();
  for (let i = 0; i < 6; i++) await f.app.step();

  // Only fully included goal enters AI release review and summary batch.
  for (const r of [rExcluded, rPartial, rUnknown]) {
    assert.equal(f.app.view().messages.filter(m => m.visible !== false && m.role === 'notice' && m.goal === r.goal.id).length, 0);
    assert.ok(f.goals.read(r.goal.id).deliveryPlan?.checked);
    assert.equal(f.goals.read(r.goal.id).deliveryPlan?.retryAt, undefined);
    assert.equal(releaseReviews.includes(r.goal.title), false);
  }
  assert.equal(f.goals.read(rExcluded.goal.id).progress, excludedProgressBefore);
  assert.equal(f.goals.read(rExcluded.goal.id).deliveryPlan?.inclusion, 'excluded');
  assert.equal(f.goals.read(rExcluded.goal.id).deliveryPlan?.gap, undefined);

  assert.equal(f.goals.read(rPartial.goal.id).progress, partialProgressBefore);
  assert.equal(f.goals.read(rPartial.goal.id).deliveryPlan?.inclusion, 'partial');
  assert.match(f.goals.read(rPartial.goal.id).deliveryPlan?.gap ?? '', /未包含 partial-task/);

  assert.equal(f.goals.read(rUnknown.goal.id).progress, unknownProgressBefore);
  assert.equal(f.goals.read(rUnknown.goal.id).deliveryPlan?.inclusion, 'unknown');
  assert.match(f.goals.read(rUnknown.goal.id).deliveryPlan?.gap ?? '', /缺少提交记录/);

  assert.equal(f.goals.read(rIncluded.goal.id).status, 'completed');
  assert.equal(summaryCalls.length, 1);
  assert.equal(summaryCalls[0].timedOut, false);
  assert.equal(summaryCalls[0].pendingGoals, undefined);
  assert.equal(summaryCalls[0].alreadyNotifiedTitles, undefined);
  assert.deepEqual(summaryCalls[0].entries.map((e: any) => e.title), [rIncluded.goal.title]);
  assert.equal(summaryCalls[0].entries[0].inclusion, 'included');
});

test('发版通知汇总：普通重试不冻结进展，完成后主聊与右侧结论保持一致', async t => {
  const f = decisionFixture(t);
  const d = deliveryFixture(f.root);
  const r = receiptFor(f, 0);
  Object.assign(f.goals.deliveryEvidence, goalDelivery(() => d.cwd, () => ({ ...d.task, complete: true })));
  f.goals.canArchiveSession = () => true;
  r.job.links = [{ workspaceId: f.scope, taskId: 'example' }];
  const view = { ...r.view, archived: false, hidden: false };
  assert.ok(f.store.collect(r.job, {
    task: r.job.id, goal: r.goal.id, scope: f.scope, conversation: r.view.id, run: r.view.run.id,
    assignment: '核查', status: 'completed', sources: [], requests: [r.job.request], final: '已核对', steps: [], files: [],
  }));
  f.port.conversations = {
    read: async () => structuredClone(view),
    update: async () => structuredClone(Object.assign(view, { revision: randomUUID(), archived: true, hidden: true })),
  } as unknown as AssistantPort['conversations'];
  let attempt = 0;
  f.port.generate = async ({ prompt }) => {
    const data = JSON.parse(prompt.split('\n').at(-1)!);
    if (data.source === 'release_summary') return JSON.stringify({ text: '汇总完成。' });
    if (data.publication) {
      attempt++;
      if (attempt === 1) return JSON.stringify({ verdict: 'wait', summary: '首轮待补齐验证' });
      return JSON.stringify({
        verdict: 'deliver', summary: '已满足原交付条件并确认上线', publish: 'result', archiveReady: true, missingRequired: [],
        retention: 'idle',
        deliveryConditions: [{ scope: f.scope, remaining: ['正式环境发布'], upgradeRequired: false, needsAcceptance: false, keep: false }],
        coverage: data.coverageKeys.map((key: string) => ({ key, status: 'met', basis: '已核对' })),
      });
    }
    return JSON.stringify({
      verdict: 'deliver', summary: '实施完成', publish: 'result', archiveReady: true, missingRequired: [],
      retention: 'ready',
      deliveryConditions: [{ scope: f.scope, remaining: ['正式环境发布'], upgradeRequired: false, needsAcceptance: false, keep: false }],
      coverage: data.coverageKeys.map((key: string) => ({ key, status: 'met', basis: '已核对' })),
    });
  };
  await f.app.step();
  d.emit({});
  await f.app.step();
  assert.equal(f.goals.read(r.goal.id).progress, '首轮待补齐验证');
  assert.ok(f.goals.read(r.goal.id).progressMessage, 'non-immediate retry must preserve progressMessage so progress is not frozen');

  f.goals.readVerificationDigest = () => 'new-verification-report';
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  t.mock.timers.tick(301_000);
  await f.app.step();
  for (let i = 0; i < 4; i++) await f.app.step();
  const done = f.goals.read(r.goal.id);
  assert.equal(done.status, 'completed');
  assert.equal(done.progress, '已满足原交付条件并确认上线');
  assert.equal(done.result?.summary, '已满足原交付条件并确认上线');
});

test('发版通知汇总：批次建立前已核查同版本的目标不再被误判为待核查或超时并重复播报', async t => {
  const f = decisionFixture(t);
  const d = deliveryFixture(f.root);
  const unshipped = d.commit('later', 'unshipped');
  const rPrechecked = receiptFor(f, 0);
  const rNew = receiptFor(f, 1);
  Object.assign(f.goals.deliveryEvidence, goalDelivery(() => d.cwd, ({ taskId }) => {
    if (taskId === 'prechecked-task') return { complete: true, commits: [{ hash: unshipped, repositoryId: d.repo.repositoryId }] };
    return { ...d.task, complete: true };
  }));
  f.goals.canArchiveSession = () => true;
  rPrechecked.job.links = [{ workspaceId: f.scope, taskId: 'prechecked-task' }];
  rNew.job.links = [{ workspaceId: f.scope, taskId: 'new-task' }];
  const views = new Map([
    [rPrechecked.view.id, { ...rPrechecked.view, archived: false, hidden: false }],
    [rNew.view.id, { ...rNew.view, archived: false, hidden: false }],
  ]);
  for (const r of [rPrechecked]) {
    assert.ok(f.store.collect(r.job, {
      task: r.job.id, goal: r.goal.id, scope: f.scope, conversation: r.view.id, run: r.view.run.id,
      assignment: '核查', status: 'completed', sources: [], requests: [r.job.request], final: '已核对', steps: [], files: [],
    }));
  }
  f.port.conversations = {
    read: async (_: string, id: string) => structuredClone(views.get(id)!),
    update: async (_: string, id: string) => structuredClone(Object.assign(views.get(id)!, { revision: randomUUID(), archived: true, hidden: true })),
  } as unknown as AssistantPort['conversations'];
  const summaryCalls: any[] = [];
  f.port.generate = async ({ prompt }) => {
    const data = JSON.parse(prompt.split('\n').at(-1)!);
    if (data.source === 'release_summary') {
      summaryCalls.push(data);
      return JSON.stringify({ text: '汇总：目标1已完成。' });
    }
    return JSON.stringify({
      verdict: 'deliver', summary: '已核实上线', publish: 'result', archiveReady: true, missingRequired: [],
      retention: data.publication || data.lifecycle ? 'idle' : 'ready',
      deliveryConditions: [{ scope: f.scope, remaining: ['正式环境发布'], upgradeRequired: false, needsAcceptance: false, keep: false }],
      coverage: data.coverageKeys.map((key: string) => ({ key, status: 'met', basis: '已核对' })),
    });
  };
  await f.app.step();
  d.emit({});
  await f.app.step();
  const preState = f.goals.read(rPrechecked.goal.id);
  assert.equal(preState.delivery, 'ready');
  assert.ok(preState.deliveryPlan?.checked, 'prechecked goal must record publication.identity');

  // Simulate pre-existing conclusion before the new batch row existed (clear pending_release_notices).
  const { DatabaseSync } = await import('node:sqlite');
  const directDb = new DatabaseSync(path.join(f.root, 'assistant.sqlite'));
  directDb.exec('DELETE FROM pending_release_notices');
  directDb.close();

  // Now rNew arrives and finishes checking the same publication while rPrechecked is still active+ready.
  assert.ok(f.store.collect(rNew.job, {
    task: rNew.job.id, goal: rNew.goal.id, scope: f.scope, conversation: rNew.view.id, run: rNew.view.run.id,
    assignment: '核查', status: 'completed', sources: [], requests: [rNew.job.request], final: '已核对', steps: [], files: [],
  }));
  for (let i = 0; i < 6; i++) await f.app.step();

  assert.equal(f.goals.read(rNew.goal.id).status, 'completed');
  assert.equal(summaryCalls.length, 1);
  assert.equal(summaryCalls[0].timedOut, false);
  assert.equal(summaryCalls[0].pendingGoals, undefined);
  assert.deepEqual(summaryCalls[0].entries.map((e: any) => e.title), [rNew.goal.title]);
});
for (const authorized of [true,false]) test('发布核查只能按仍然有效的原执行要求接续补证 '+authorized, async t=>{
  const f=decisionFixture(t), d=deliveryFixture(f.root), r=receiptFor(f);
  Object.assign(f.goals.deliveryEvidence,goalDelivery(()=>d.cwd,()=>({...d.task,complete:true})));
  const input={...f.input,scopes:[f.scope],text:'实施后在原任务补齐验证记录，不发布。'};
  f.store.accept(input,undefined,()=>{});
  const foreground=assistantStore(()=>f.root,'answer'); const {stamp,events}=foreground.inbox();
  assert.ok(foreground.batch(stamp,events,true,()=>[]));
  r.job.sources=[input.id];
  r.job.links=[{workspaceId:f.scope,taskId:'example'}];
  assert.ok(f.store.collect(r.job,{task:r.job.id,goal:r.goal.id,scope:f.scope,conversation:r.view.id,
    run:r.view.run.id,assignment:r.job.title,status:'completed',sources:[input.id],requests:[r.job.request],
    final:'实施完成',steps:[],files:[]}));
  f.port.conversations={read:async()=>structuredClone(r.view)} as unknown as AssistantPort['conversations'];
  let offered=false;
  f.port.generate=async ({prompt})=>{
    const data=JSON.parse(prompt.split('\n').at(-1)!);
    if(data.source==='release_summary') return JSON.stringify({text:'尚缺验证'});
    if(data.publication){
      offered=!!data.continuations?.length;
      return JSON.stringify({verdict:'follow',task:r.job.id,run:r.view.run.id,source:authorized?input.id:randomUUID(),
        brief:'补充现有验证记录',safe:true,summary:'缺验证',missingRequired:['验证记录'],
        coverage:data.coverageKeys.map((key:string)=>({key,status:key==='publication'?'open':'met',basis:'已核对'}))});
    }
    return JSON.stringify({verdict:'deliver',summary:'已实施',publish:'result',archiveReady:true,missingRequired:[],
      retention:'ready',coverage:data.coverageKeys.map((key:string)=>({key,status:'met',basis:'已核对'}))});
  };
  await f.app.step();
  assert.equal(f.goals.read(r.goal.id).delivery,'ready');
  d.emit({});
  await f.app.step();
  assert.ok(offered);
  const job=f.store.get(r.job.id);
  assert.equal(job.phase,authorized?'queued':'delivered',job.detail);
  assert.equal(!!job.reviewBasis?.publication,authorized);
  assert.equal(f.store.jobs().length,1);
  assert.equal(f.goals.read(r.goal.id).status,'active');
});
test('助手模型偏好随实例存储，历史任务的原执行组合不变',async t=>{
  const f=decisionFixture(t), r=receiptFor(f);
  r.collect([],true);
  const selected={...f.pick,model:'a::next'};
  const original=f.port.catalog;
  f.port.catalog=async()=>({models:[...(await original()).models,{...(await original()).models[0]!,id:selected.model,modelId:'next'}]});
  await f.app.selectAssistant(selected);
  assert.equal(assistantStore(()=>f.root,'execution').currentAssistant(f.pick).model,selected.model);
  assert.equal(f.store.get(r.job.id).selection.model,f.pick.model);
  f.port.conversations={read:async()=>structuredClone(r.view)} as unknown as AssistantPort['conversations'];
  f.port.generate=async()=>JSON.stringify({verdict:'wait',summary:'缺少依据'});
  await f.app.step();
  assert.ok(f.stages.length);
  assert.ok(f.stages.every(s=>s.modelId==='next'),JSON.stringify(f.stages.map(s=>s.modelId)));
});

test('原生观测按角色串联代次，同一证据仅统计决策入口，检索与纠错独立计数',async t=>{
  const {usageReport}=await import('../../src/modules/workbench/application/assistant-usage.ts');
  const f=decisionFixture(t), identity={account:'private',selection:'private'};
  const windows=assistantWindows(f.store);
  const native={thread:'old',owner:'one',opened:true,compacted:false,afterCompaction:false};
  windows.record('decision',{native,input:300,cached:0,evidenceKey:'abc',goal:'first',attempt:'receipt'},identity);
  const next=assistantWindows(f.store);
  next.record('decision',{native:{...native,owner:'two',thread:'new'},input:500,cached:100,
    evidenceKey:'abc',goal:'first',attempt:'observation'},identity);
  const report=usageReport(f.store,'1h');
  assert.equal(report.recent[0]?.previousOwner,'one');
  assert.equal(report.recent[0]?.previousThread,'old');
  assert.equal(report.recent[0]?.owner,'two');
  assert.equal(report.recent[0]?.prefixReuse,undefined);
  assert.doesNotMatch(JSON.stringify(report),/private|abc/);
  next.record('decision',{input:200,cached:150,evidenceKey:'abc',goal:'other',attempt:'receipt'});
  next.record('decision',{input:100,cached:80,attempt:'lookup',lookup:true});
  next.record('decision',{input:100,cached:80,attempt:'correction'});
  next.record('decision',{attempt:'retry',failure:'limited'});
  const {total}=usageReport(f.store,'1h');
  assert.deepEqual([total.repeatedInputs,total.repeatedUncached,total.observations,total.lookups,total.corrections,total.retries],
    [1,400,1,1,1,1]);
});

test('发布核查的限流仅重试生成，成功等待后无新证据不再唤醒',async t=>{
  const f=decisionFixture(t), d=deliveryFixture(f.root), r=receiptFor(f);
  Object.assign(f.goals.deliveryEvidence,goalDelivery(()=>d.cwd,()=>({...d.task,complete:true})));
  r.job.links=[{workspaceId:f.scope,taskId:'example'}];
  assert.ok(r.collect([],true));
  f.port.conversations={read:async()=>structuredClone(r.view)} as unknown as AssistantPort['conversations'];
  let calls=0;
  f.port.generate=async ({prompt})=>{
    const data=JSON.parse(prompt.split('\n').at(-1)!);
    if(data.source==='release_summary') return JSON.stringify({text:'暂待核查'});
    if(data.publication) {
      if (++calls===1) throw Object.assign(Error('limited'),{code:'model_rate_limited'});
      return JSON.stringify({verdict:'wait',summary:'暂缺证据'});
    }
    return JSON.stringify({verdict:'deliver',summary:'实施完成',publish:'result',retention:'ready',missingRequired:[],
      coverage:data.coverageKeys.map((key:string)=>({key,status:'met',basis:'已核实'}))});
  };
  await f.app.step();
  d.emit({});
  await f.app.step();
  assert.equal(f.goals.read(r.goal.id).deliveryPlan?.serviceRetries,1);
  t.mock.timers.enable({apis:['Date'],now:Date.now()});
  t.mock.timers.tick(31000);
  await f.app.step();
  assert.equal(calls,2);
  assert.equal(f.goals.read(r.goal.id).deliveryPlan?.retryAt,undefined);
  t.mock.timers.tick(601000);
  await f.app.step();
  assert.equal(calls,2);
  assert.equal(f.store.get(r.job.id).run,r.view.run.id);
});

test('恢复窗口随各自已完成的前台输入滚动，后台、过期和失败回调都不消费主聊', async () => {
  const {assistantWindows,publicHistory}=await import('../../src/modules/workbench/application/assistant-window.ts');
  const windows=assistantWindows();
  const rows=Array.from({length:13},(_,seq)=>({
    seq,at:seq,id:String(seq),role:seq%2 ? 'user' as const : 'assistant' as const,
    text:seq%2 ? '只核查，不部署 '+seq : '长报告'.repeat(2000)+seq,
  }));
  const read=(role:'answer'|'decision',before:number)=>publicHistory(windows,role,
    {history:(cursor,after)=>rows.slice(Math.max(1,after),cursor).reverse()},[],[],before,200000).map(row=>row.id);
  const usage={native:{thread:'a',opened:true,compacted:false,afterCompaction:false}};
  assert.deepEqual(read('answer',1),[]);
  assert.deepEqual(read('decision',1),[]);
  const pending=['1','2','3','4','5','6'];
  assert.deepEqual(read('answer',7),pending);
  windows.record('answer',usage); // background receipt
  windows.record('answer',usage,undefined,1); // older completion
  assert.deepEqual(read('answer',7),pending);
  windows.record('answer',{failure:'unconfirmed'},undefined,7);
  assert.deepEqual(read('answer',7),pending);
  windows.record('answer',usage,undefined,7);
  assert.deepEqual(read('answer',9),['7','8']);
  assert.deepEqual(read('decision',9),[...pending,'7','8']);
  windows.record('decision',{native:{...usage.native,thread:'d',compacted:true}},undefined,9);
  assert.deepEqual(read('decision',11),['9','10']);
  assert.deepEqual(read('answer',11),['7','8','9','10']);
  windows.clear();
  assert.deepEqual(read('answer',13),['11','12']);
});

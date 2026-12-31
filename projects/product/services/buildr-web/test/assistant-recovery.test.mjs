import test from 'node:test';
import assert from 'node:assert/strict';
import { recover } from '../src/features/workbench/assistant/recovery.ts';
import { readDraft, saveDraft } from '../src/features/workbench/assistant/draft.ts';
const immediate = async () => {};
const offline = () => {
  throw new TypeError('Failed to fetch');
};

test('送达后丢回执不再提交，确认未送达才重试', async () => {
  for (const accepted of [true, false]) {
    let sent = 0;
    await recover(
      async () => {
        if (++sent === 1) offline();
      },
      async () => accepted,
      immediate,
    );
    assert.equal(sent, accepted ? 1 : 2);
  }
});
test('持续失联只核对，不重放；明确拒绝直接报告', async () => {
  for (const error of [new TypeError('Failed to fetch'), Object.assign(Error('版本冲突'), { status: 409 })]) {
    let sent = 0,
      checks = 0;
    await assert.rejects(
      recover(
        async () => {
          sent++;
          throw error;
        },
        async () => {
          checks++;
          offline();
        },
        immediate,
      ),
    );
    assert.equal(sent, 1);
    assert.equal(checks, error.status ? 0 : 8);
  }
});
test('刷新保留发送身份和附件引用，按配置隔离，清空不复活', (t) => {
  const store = new Map();
  globalThis.sessionStorage = {
    getItem: (k) => store.get(k),
    setItem: (k, v) => store.set(k, v),
    removeItem: (k) => store.delete(k),
  };
  t.after(() => delete globalThis.sessionStorage);
  const value = {
    text: '未发送',
    review: false,
    files: [{ id: 'a', name: 'a.txt', size: 1, mimeType: 'text/plain' }],
    attempt: { id: 'i', key: 'k', snapshot: 's' },
  };
  assert.ok(saveDraft('dev', value));
  assert.deepEqual(readDraft('dev'), value);
  assert.equal(readDraft('local').text, '');
  assert.ok(saveDraft('dev', { text: '', files: [], review: false }));
  assert.equal(store.size, 0);
});

import { outage, trace, interrupted } from '../src/features/workbench/assistant/recovery.ts';
test('切换期间按来源静默 30 秒，恢复单独清除，明确业务拒绝立即显示', (t) => {
  let now = 0,
    state = '',
    model = '';
  t.mock.method(performance, 'now', () => now);
  const poll = outage('state', (v) => (state = v), '正在重连');
  const choices = outage('choices', (v) => (model = v), '模型断连');
  poll(new TypeError('Failed to fetch'));
  choices(Object.assign(Error('模型禁用'), { status: 403 }));
  now = 29999;
  poll(new TypeError());
  assert.equal(state, '');
  assert.equal(model, '模型禁用');
  now++;
  poll(new TypeError());
  assert.equal(state, '正在重连');
  poll();
  assert.equal(state, '');
  assert.equal(model, '模型禁用');
  choices();
  assert.equal(model, '');
  assert.ok(interrupted(Object.assign(Error(), { code: 'session_forbidden' })));
  assert.ok(!interrupted(Object.assign(Error(), { code: 'origin_forbidden' })));
});
test('诊断仅保留最近四十条无请求内容的事件', (t) => {
  let raw;
  globalThis.sessionStorage = { getItem: () => raw, setItem: (_, v) => (raw = v) };
  t.after(() => delete globalThis.sessionStorage);
  for (let i = 0; i < 60; i++) trace('choices', new TypeError('sensitive-name?token=secret'));
  trace('choices');
  const events = JSON.parse(raw);
  assert.equal(events.length, 40);
  assert.equal(events.at(-1).kind, 'restored');
  assert.doesNotMatch(raw, /secret|sensitive/);
});

import { deliver, queued } from '../src/features/workbench/assistant/outbox.ts';
function queueHarness() {
  let row = queued('stable', { text: '内容' }, [{ id: 'a' }, { id: 'b' }]);
  const calls = [];
  const api = {
    received: async () => false,
    upload: async (f) => {
      calls.push(f.id);
    },
    send: async (id) => {
      calls.push(id);
    },
  };
  const run = () =>
    deliver(
      structuredClone(row),
      async (prev, next) => {
        if (row?.version !== prev.version) return false;
        row = structuredClone(next);
        return true;
      },
      api,
    );
  return {
    api,
    calls,
    run,
    get row() {
      return row;
    },
    cancel() {
      row = undefined;
    },
  };
}
test('持久快照恢复：仅续传未完成附件，丢回执后只核对', async () => {
  const q = queueHarness();
  const upload = q.api.upload;
  q.api.upload = async (f) => {
    await upload(f);
    if (f.id === 'b') offline();
  };
  await q.run();
  assert.equal(q.row.phase, 'waiting');
  q.api.upload = upload;
  q.api.send = async (id) => {
    q.calls.push(id);
    offline();
  };
  await q.run();
  assert.equal(q.row.phase, 'waiting');
  q.api.received = async (id) => id === 'stable';
  await q.run();
  assert.equal(q.row, undefined);
  assert.deepEqual(q.calls, ['a', 'b', 'b', 'stable']);
});
test('上传期间取消后，旧执行不能恢复记录或提交', async () => {
  const q = queueHarness();
  q.api.upload = async () => q.cancel();
  await q.run();
  assert.equal(q.row, undefined);
  assert.deepEqual(q.calls, []);
});
test('未确认回执不重放，过期不投递，明确拒绝保留原件', async () => {
  const q = queueHarness();
  q.api.received = offline;
  await q.run();
  assert.equal(q.row.phase, 'waiting');
  q.row.until = 0;
  q.api.received = async () => false;
  await q.run();
  assert.equal(q.row.phase, 'failed');
  assert.deepEqual(q.calls, []);
  q.row.until = Date.now() + 10000;
  q.api.send = async () => {
    throw Error('目标版本变化');
  };
  await q.run();
  assert.equal(q.row.phase, 'failed');
  assert.equal(q.row.files.length, 2);
  assert.equal(q.row.error, '目标版本变化');
});

import { enqueueOrSend, outbox } from '../src/features/workbench/assistant/outbox.ts';

test('同页打开失败、连接关闭后可重新入队', async (t) => {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'indexedDB');
  t.after(() => original ? Object.defineProperty(globalThis, 'indexedDB', original) : delete globalThis.indexedDB);
  let opens = 0, writes = 0;
  globalThis.indexedDB = { open() {
    const n = ++opens;
    const req = { result: { close() {}, transaction() {
      if (n === 2 && writes) throw new DOMException('closed', 'InvalidStateError');
      const tx = { objectStore: () => ({ add() { writes++; } }) };
      setImmediate(() => tx.oncomplete());
      return tx;
    } } };
    queueMicrotask(() => n === 1 ? req.onerror() : req.onsuccess());
    return req;
  } };
  const box = outbox('test');
  for (const id of ['first', 'second']) await box.add(queued(id, { text: id }, []));
  assert.deepEqual([opens, writes], [3, 2]);
});

test('队列不可写保留附件和身份，丢回执后不重发', async () => {
  const item = queued('same', { text: 'test' }, [{ id: 'image' }]);
  const events = [];
  const api = {
    received: async id => events.includes('send:' + id),
    upload: async file => events.push(file.id),
    send: async id => { events.push('send:' + id); offline(); },
  };
  const failed = async () => { throw new DOMException('abort', 'QuotaExceededError'); };
  assert.equal(await enqueueOrSend(item, failed, api, () => events.push('draft')), false);
  assert.deepEqual(events, ['draft', 'image', 'send:same']);
  assert.equal(await enqueueOrSend(item, immediate, api, assert.fail), true);
  await assert.rejects(enqueueOrSend(item, async () => { throw new DOMException('', 'ConstraintError'); }, api, assert.fail), /已在待发/);
  await assert.rejects(enqueueOrSend(item, failed, { ...api, received: offline }, immediate, immediate), /无法确认消息是否送达/);
  assert.equal(events.length, 3);
});

import { nextPending } from '../src/features/workbench/assistant/outbox.ts';
import { snapshotFiles } from '../src/features/workbench/assistant/draft.ts';

test('原文件不再可读仍保留快照，部分损坏只标明对应附件', async () => {
  const file = new File(['content'], 'a.png', {type: 'image/png', lastModified: 123});
  const bad = new File(['bad'], 'b.png');
  bad.arrayBuffer = async () => { throw Error('removed'); };
  const {available, missing} = await snapshotFiles([bad, file].map(f => ({id: f.name, file:f, name:f.name})));
  file.arrayBuffer = bad.arrayBuffer;
  assert.deepEqual(missing, [{id:'b.png', name:'b.png'}]);
  const copy = available[0].file;
  assert.notEqual(copy, file);
  assert.deepEqual([await copy.text(), copy.type, copy.lastModified], ['content','image/png',123]);
});

test('上传退避允许无关文本先行，同目标、任务、引用与不明回执保持顺序', async () => {
  const q = queueHarness();
  q.row.body.goal = 'goal';
  q.row.body.task = 'task';
  q.api.upload = offline;
  await q.run();
  const text = queued('text', {text:'next'}, []);
  const rows = [q.row, ...[{goal:'goal'}, {task:'task'}, {replyTo:'stable'}].map((body,i) => queued('linked'+i, body, [])), text];
  assert.equal(nextPending(rows), text);
  assert.equal(nextPending(rows, q.row.retryUploadAt), q.row);
  q.row.attempted = true;
  assert.equal(nextPending(rows), q.row);
});

test('降级初查断连后恢复，已受理不再发，未受理只发一次', async () => {
  for (const accepted of [true,false]) {
    let reads=0, sends=0;
    await enqueueOrSend(queued('same', {text:'body'}, []), offline, {
      received: async () => ++reads === 1 ? offline() : accepted,
      send: async id => {assert.equal(id,'same'); sends++;},
    }, immediate, immediate);
    assert.equal(reads,2);
    assert.equal(sends,accepted ? 0 : 1);
  }
});

import { restoreFiles } from '../src/features/workbench/assistant/draft.ts';
test('主聊附件临时中断只重读缺件，不覆盖已恢复的文件，保留原序', async () => {
  const refs = ['first','second'].map(id => ({ id, name:'image.png', size:1, mimeType:'image/png' }));
  const calls = [];
  const result = await restoreFiles(refs, async pending => {
    calls.push(pending.map(r => r.id));
    if (calls.length === 2) throw Error('temporarily unavailable');
    const file = pending.at(-1);
    return {available:[{...file, file:new File(['x'],file.name)}], missing:pending.slice(0,-1)};
  });
  assert.deepEqual(calls, [['first','second'], ['first'], ['first']]);
  assert.deepEqual(result.available.map(f=>f.id), ['first','second']);
  assert.deepEqual(result.missing, []);
});
test('未恢复附件与正常草稿分开；刷新不再循环读取，移除后不复活', async t => {
  const storage = new Map();
  globalThis.sessionStorage = {getItem:k=>storage.get(k),setItem:(k,v)=>storage.set(k,v),removeItem:k=>storage.delete(k)};
  t.after(()=>delete globalThis.sessionStorage);
  const ref = {id:'lost',name:'image.png',size:1,mimeType:'image/png'};
  let reads = 0;
  const result = await restoreFiles([ref],async missing=>{reads++;return {available:[],missing};});
  assert.equal(reads,3);
  saveDraft('test',{text:'',review:false,files:[],unavailable:result.missing});
  for (let i=0;i<4;i++) {
    const draft=readDraft('test');
    assert.deepEqual(draft.files,[]);
    assert.deepEqual(draft.unavailable,[ref]);
  }
  saveDraft('test',{text:'',review:false,files:[]});
  assert.equal(storage.size,0);
});

test('V2 draft storage scopes keys, not recovered file identities', async () => {
  const ref = {id:'original', name:'notes.txt', size:1, mimeType:'text/plain'};
  const result = await restoreFiles([ref], async (_refs, suffix) => {
    assert.equal(suffix, ':v2:owner');
    return {available:[{...ref, file:new File(['x'],ref.name)}], missing:[]};
  }, ':v2:owner');
  assert.equal(await result.available[0].file.text(), 'x');
});

import {createLedger, discussionKey, openKey} from '../src/features/workbench/assistant/operations.ts';
test('在途不误报，旧记录不锁讨论，未知只保护相同交办，刷新恢复后按回执逐项解除', async t => {
  const data = new Map();
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'sessionStorage');
  Object.defineProperty(globalThis, 'sessionStorage', { configurable:true, value:{getItem:k=>data.get(k), setItem:(k,v)=>data.set(k,v)} });
  t.after(()=>{ if (previous) Object.defineProperty(globalThis,'sessionStorage',previous); else delete globalThis.sessionStorage; });
  const legacy = crypto.randomUUID(), id = crypto.randomUUID(), key = discussionKey('handoff', 'a');
  data.set('tab', JSON.stringify([legacy]));
  const ledger = createLedger('tab');
  assert.ok(ledger.begin(id, key));
  assert.deepEqual(ledger.snapshot(), ['']);
  assert.ok(!ledger.begin(crypto.randomUUID(), key));
  ledger.settle(id, false);
  const restored = createLedger('tab');
  assert.deepEqual(restored.snapshot(), ['', key]);
  assert.ok(!restored.begin(crypto.randomUUID(), key));
  for (const other of [discussionKey('ask','a'), discussionKey('handoff','b')]) {
    const next = crypto.randomUUID();
    assert.ok(restored.begin(next, other));
    restored.settle(next, true);
  }
  const signal = new AbortController().signal;
  await restored.reconcile(signal, async current => ({id:current===id ? legacy : id, confirmed:true}));
  assert.deepEqual(restored.snapshot(), ['',key]);
  let updated;
  const unsubscribe = restored.subscribe(()=>{updated=restored.snapshot();});
  await restored.reconcile(signal, async current => {
    if(current===legacy) throw new TypeError('offline');
    return {id:current, confirmed:true};
  });
  assert.deepEqual(updated,['']);
  await restored.reconcile(signal, async id => ({id,confirmed:false}));
  assert.deepEqual(restored.snapshot(),['']);
  await restored.reconcile(signal, async id => ({id,confirmed:true}));
  assert.deepEqual(updated,[]);
  assert.deepEqual(createLedger('tab').snapshot(),[]);
  unsubscribe();
});
test('新建讨论仅保护相同空间、引用、问题和附件，防重键不持久化正文', async () => {
  const original = await openKey('space','draft text',[]);
  assert.equal(original, await openKey('space',' draft text ',[]));
  assert.ok(!original.includes('draft text'));
  const quoted = await openKey('space','draft text',[],'source');
  assert.notEqual(quoted, original);
  assert.notEqual(quoted, await openKey('space','draft text',[],'another'));
  assert.equal(quoted, await openKey('space',' draft text ',[],'source'));
  assert.notEqual(original, await openKey('space','another',[]));
  assert.notEqual(original, await openKey('other','draft text',[]));
  assert.notEqual(original, await openKey('space','draft text',[{id:'image'}]));
});

test('新建讨论独立恢复空间、引用和附件，清空不影响主聊或其他助手', t => {
  const store = new Map();
  globalThis.sessionStorage = {
    getItem: key => store.get(key), setItem: (key, value) => store.set(key, value), removeItem: key => store.delete(key),
  };
  t.after(() => delete globalThis.sessionStorage);
  const empty = {text: '', files: [], review: false};
  const opening = {...empty, workspace: 'space-a', text: '引用主聊（仅作背景）：\n内容\n\n问题 ',
    files: [{id: 'one', name: 'one.txt', size: 1, mimeType: 'text/plain'}]};
  assert.ok(saveDraft('a', {...empty, text: '主聊'}));
  const quoteOnly = {...empty, reply: {id: 'one', summary: '原文'}, pendingDiscussionGoal: 'goal'};
  assert.ok(saveDraft('a', quoteOnly, 'discussion'));
  assert.deepEqual(readDraft('a', 'discussion'), quoteOnly);
  assert.ok(saveDraft('a', opening, 'discussion'));
  assert.deepEqual(readDraft('a', 'discussion'), opening);
  assert.deepEqual(readDraft('b', 'discussion'), empty);
  assert.ok(saveDraft('b', {...empty, text: '另一份'}, 'discussion'));
  assert.ok(saveDraft('a', empty, 'discussion'));
  assert.deepEqual(readDraft('a', 'discussion'), empty);
  assert.equal(readDraft('a').text, '主聊');
  assert.equal(readDraft('b', 'discussion').text, '另一份');
  globalThis.sessionStorage.setItem = () => { throw Error('quota'); };
  assert.equal(saveDraft('b', opening, 'discussion'), false);
  assert.equal(readDraft('b', 'discussion').text, '另一份');
});

import {receiptView} from '../src/features/workbench/assistant/operations.ts';
test('无回执只收起横幅：刷新保留独立期限、历史项、慢速核对及同项防重', async t => {
  const data = new Map();
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'sessionStorage');
  Object.defineProperty(globalThis, 'sessionStorage', { configurable:true, value:{getItem:k=>data.get(k), setItem:(k,v)=>data.set(k,v)} });
  t.after(()=>{ if (previous) Object.defineProperty(globalThis,'sessionStorage',previous); else delete globalThis.sessionStorage; });
  t.mock.timers.enable({apis:['Date'], now:100000});
  const legacy = crypto.randomUUID(), a = crypto.randomUUID(), b = crypto.randomUUID();
  const target = discussionKey('handoff', 'a');
  data.set('tab',JSON.stringify([legacy]));
  let ledger = createLedger('tab');
  const view = () => receiptView(ledger.items());
  assert.equal(view().count,0);
  assert.equal(ledger.items().length,1);
  ledger.begin(a,target,'discussion');
  assert.equal(view().count,0);
  ledger.settle(a,false);
  t.mock.timers.tick(20000);
  ledger.begin(b);
  ledger.settle(b,false);
  ledger = createLedger('tab');
  assert.deepEqual(view(), {count:2,next:10000,interval:3000});
  const signal = new AbortController().signal;
  await ledger.reconcile(signal, async id => ({id,confirmed:false,registered:id===b}));
  assert.deepEqual(ledger.items().map(item=>item.registered),[false,false,true]);
  t.mock.timers.tick(10000);
  assert.equal(view().count,1);
  t.mock.timers.tick(20000);
  assert.deepEqual(view(), {count:0,next:Infinity,interval:60000});
  await ledger.reconcile(signal, async () => {throw Error('offline');});
  assert.equal(ledger.items().length,3);
  assert.equal(view().count,0);
  assert.equal(ledger.begin(crypto.randomUUID(),target),false);
  await ledger.reconcile(signal,async id=>({id,confirmed:id===a}));
  assert.deepEqual(ledger.items().map(item=>item.id),[legacy,b]);
  assert.equal(ledger.begin(crypto.randomUUID(),target),true);
});

test('交办只在同标识明确封存后解除刷新锁，其他操作不受影响', async t => {
  const data = new Map();
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'sessionStorage');
  Object.defineProperty(globalThis, 'sessionStorage', { configurable:true, value:{getItem:k=>data.get(k), setItem:(k,v)=>data.set(k,v)} });
  t.after(()=>{ if (previous) Object.defineProperty(globalThis,'sessionStorage',previous); else delete globalThis.sessionStorage; });
  const id = crypto.randomUUID(), key = discussionKey('handoff','a'), ask = discussionKey('ask','a');
  const ledger = createLedger('tab'), signal = new AbortController().signal;
  ledger.begin(id,key,'discussion');
  let reads = 0;
  await ledger.reconcile(signal,async () => ++reads);
  assert.equal(reads,0);
  ledger.settle(id,false);
  const restored = createLedger('tab');
  const fenced = {id,confirmed:false,registered:false,fenced:true};
  for (const receipt of [undefined, {...fenced,id:crypto.randomUUID()}, {...fenced,registered:true}, {...fenced,fenced:undefined}]) {
    await restored.reconcile(signal,async () => receipt);
    assert.equal(restored.begin(crypto.randomUUID(),key),false);
  }
  const other = crypto.randomUUID();
  restored.begin(other,ask,'discussion');
  restored.settle(other,false);
  const calls = [];
  await restored.reconcile(signal,async (current,_,handoff) => {
    calls.push([current,handoff]);
    return {...fenced,id:current};
  });
  assert.deepEqual(calls,[[id,true],[other,false]]);
  assert.deepEqual(restored.snapshot(),[ask]);
  const reload = createLedger('tab');
  assert.deepEqual(reload.snapshot(),[ask]);
  assert.ok(reload.begin(crypto.randomUUID(),key,'discussion'));
  assert.ok(!reload.begin(crypto.randomUUID(),key,'discussion'));
});

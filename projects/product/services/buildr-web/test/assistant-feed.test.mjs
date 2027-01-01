import test from 'node:test';
import assert from 'node:assert/strict';
import { currentReviewNotice, alertsReader, inChat, readingBatch, mergeFeed, bridgeFeed, locateFeed, followFeed } from '../src/features/workbench/assistant/feed-pages.ts';
import { latestButtonVisible, atFeedBottom, alignFeed, alignUnread, observeFeedLayout, trackFeedScroll } from '../src/features/workbench/assistant/feed-scroll.ts';

const firstNewOutput = (page, tail) => readingBatch({tail, count:0}, page.messages, false, true).marker;
const page = (...ids) => ({ earlier: ids[0] !== 1, messages: ids.map((seq) => ({ seq })) });

test('recent polls preserve the displaced boundary, edited messages and end of history', () => {
  const next = page(4, 5, 6);
  next.messages[0].text = 'new';
  const merged = mergeFeed(page(1, 2, 3, 4, 5), next);
  assert.deepEqual(
    merged.messages.map((m) => m.seq),
    [1, 2, 3, 4, 5, 6],
  );
  assert.equal(merged.messages[3].text, 'new');
  assert.equal(merged.earlier, false);
});

test('resume across disjoint windows uses exclusive cursors and stops at overlap', async () => {
  const cursors = [];
  const latest = await bridgeFeed(page(8, 9), 3, async (before) => {
    cursors.push(before);
    return page(before - 2, before - 1);
  });
  assert.deepEqual(cursors, [8, 6, 4]);
  assert.deepEqual(mergeFeed(page(1, 2, 3), latest), page(1, 2, 3, 4, 5, 6, 7, 8, 9));
  await assert.rejects(
    bridgeFeed(page(8, 9), 3, async () => page(8, 9)),
    /游标/,
  );
});

test('manual, automatic and progress jumps use exact IDs across pages, not matching excerpts', async () => {
  const rows = Array.from({length: 301}, (_, i) => ({id:`m${i}`, seq:i+1, text:'同一段话'}));
  const read = async (before=302) => ({ earlier:before>101, messages:rows.slice(Math.max(0,before-101),before-1) });
  const latest = await read();
  const locate = async ({id,goal}) => rows.find(m=>m.id===(goal==='known'?'m7':id)) ?? null;
  for (const target of [{id:'m0'}, {goal:'known'}, {id:'m300'}]) {
    const found = await locateFeed(latest,target,locate,read);
    assert.equal(found.id,target.id ?? 'm7');
    assert.equal(found.page.messages.at(-1).seq,301);
    assert.equal(found.page.messages[0].seq,target.id==='m300'?202:target.id==='m0'?1:2);
  }
  assert.equal(await locateFeed(latest,{goal:'empty'},locate,read), null);
  assert.equal(await locateFeed(latest,{id:'missing'},locate,read), null);
  assert.equal(await locateFeed(latest,{id:'m0'},async()=>({id:'m0',seq:2}),read),null);
  assert.equal((await locateFeed(await read(101),{goal:'known'},async()=>rows.at(-1),read)).id,'m300');
});

function feedLayout(t) {
  const content = {};
  const observed = new Set();
  let resize;
  const original = globalThis.ResizeObserver;
  globalThis.ResizeObserver = class {
    constructor(callback) { resize = callback; }
    observe(element) { observed.add(element); }
    disconnect() { observed.clear(); }
  };
  t.after(() => {
    if (original) globalThis.ResizeObserver = original;
    else delete globalThis.ResizeObserver;
  });
  const view = {
    clientHeight: 825, scrollHeight: 825, top: 0,
    get scrollTop() { return this.top; },
    set scrollTop(value) { this.top = Math.min(value, this.scrollHeight - this.clientHeight); },
  };
  const position = { following: true, top: 0 };
  const stop = observeFeedLayout(view, content, position);
  assert.deepEqual(observed, new Set([view, content]));
  return { view, position, resize, scroll: () => trackFeedScroll(view, position), stop, observed };
}

test('refresh follows async messages, Markdown reflow, native anchoring and composer resize', t => {
  const { view, resize, scroll, stop, observed } = feedLayout(t);
  resize();
  view.scrollHeight = 10503;
  resize();
  assert.equal(view.scrollTop, 9678);
  view.scrollHeight = 26255;
  scroll(); // delayed scroll event for the first bottom write
  view.scrollTop = 25278; // browser kept the old reading anchor, 152px from the new bottom
  scroll();
  resize();
  assert.equal(view.scrollTop, 25430);
  view.clientHeight = 795;
  resize();
  assert.equal(view.scrollTop, 25460);
  stop();
  assert.equal(observed.size, 0);
});

test('reading and a near-bottom quote jump hold their position until scrolling back down', t => {
  const { view, position, resize, scroll } = feedLayout(t);
  view.scrollHeight = 5000;
  resize();
  view.scrollTop -= 300;
  assert.equal(scroll(), true);
  view.scrollHeight += 200;
  resize();
  assert.equal(view.scrollTop, 3875);
  position.following = false;
  position.top = view.scrollTop = 4350; // instant quote jump, only 25px from the bottom
  scroll();
  view.clientHeight -= 100;
  resize();
  assert.equal(view.scrollTop, 4350);
  view.scrollTop = view.scrollHeight;
  scroll();
  view.scrollHeight += 500;
  resize();
  assert.equal(view.scrollTop, 4975);
});

function fixture(t, snapshots = true) {
  t.mock.timers.enable({apis:['setTimeout']});
  const exit = new AbortController(), reads = [], waits = [];
  t.after(() => exit.abort());
  const poll = followFeed({signal:exit.signal, snapshots, visible:true, hidden:()=>false,
    read(snapshot) {
      const next = Promise.withResolvers();
      reads.push({snapshot,...next});
      return next.promise;
    },
    wait(revision, signal) {
      const next = Promise.withResolvers();
      waits.push({revision,signal,...next});
      return next.promise;
    },
  });
  return {poll,exit,reads,waits};
}

test('回执刷新与活动查询交错：只监听最后一次读到的状态，迟到的活动和读结果均无效', async t => {
  const {poll,reads,waits,exit} = fixture(t);
  const first = poll(); reads[0].resolve('first'); await first;
  const receipt = poll(undefined,true);
  const retry = poll(undefined,true);
  reads[2].resolve('accepted'); await retry;
  reads[1].resolve('old'); await receipt;
  assert.deepEqual(waits.map(w=>w.revision), ['first','accepted']);
  assert.ok(waits[0].signal.aborted);
  waits[0].resolve({changed:true,state:page(1)});
  waits[1].resolve({changed:true,state:page(1,2)});
  await Promise.resolve();
  assert.equal(reads.length,4);
  assert.deepEqual(reads[3].snapshot,page(1,2));
  reads[3].resolve('answered'); await Promise.resolve();
  assert.equal(waits.at(-1).revision,'answered');
  exit.abort();
  waits.at(-1).resolve({changed:true,state:page(1,2,3)});
  await Promise.resolve(); t.mock.timers.tick(5000);
  assert.equal(reads.length,4);
});

test('变化通知未带状态时补读，断联由定时查询接续而非重发消息', async t => {
  const {poll,reads,waits} = fixture(t);
  const init = poll(); reads[0].resolve('initial'); await init;
  waits[0].resolve({changed:true}); await Promise.resolve();
  assert.equal(reads[1].snapshot,undefined);
  reads[1].resolve('changed'); await Promise.resolve();
  waits[1].reject(Error('offline')); await Promise.resolve();
  t.mock.timers.tick(2001);
  assert.equal(reads.length,3);
  assert.equal(reads[2].snapshot,undefined);
  reads[2].resolve('reconnected'); await Promise.resolve();
  assert.equal(waits.at(-1).revision,'reconnected');
});

test('NEW starts at the first new assistant output, not user input or internal notices', () => {
  const feed = { messages: ['assistant', 'user', 'notice', 'assistant', 'assistant'].map(
    (role, i) => ({ role, seq: i + 1, id: `m${i + 1}` })) };
  assert.equal(firstNewOutput(feed, undefined), undefined);
  assert.equal(firstNewOutput(feed, 0), 'm1');
  assert.equal(firstNewOutput(feed, 1), 'm4');
  assert.equal(firstNewOutput(feed, 5), undefined);
});

test('主聊距底部 15px 时连续新增指令和回复不跳底，滚到底后恢复跟随', t => {
  const { view, resize, scroll } = feedLayout(t);
  view.scrollHeight = 3000;
  resize();
  view.scrollTop -= 120;
  scroll();
  view.scrollTop += 105;
  scroll();
  const readingTop = view.scrollTop;
  for (const height of [60, 200]) {
    view.scrollHeight += height;
    resize();
    assert.equal(view.scrollTop, readingTop);
  }
  view.scrollTop = view.scrollHeight;
  scroll();
  view.scrollHeight += 100;
  resize();
  assert.equal(atFeedBottom(view), true);
});

test('日常记录不打扰，确认只显示，异常与答复共用 NEW 和阅读提醒', () => {
  const notice = { role: 'notice', text: '已完成并归档 1 个执行会话，历史保留。', visible: true };
  const confirmation = { ...notice, confirmation: true, text: '已暂停跟进' };
  const failure = { ...notice, task: 't', text: '未确认目标归档。', id: 'failure', seq: 4 };
  const archived = { ...notice, task:'t', goal:'g', confirmation:true, noticeSummary:'已归档目标「甲」。' };
  assert.equal(inChat({ ...archived, role:'assistant' }), true);
  assert.equal(inChat({ ...archived, confirmation:false, noticeSummary:'部分失败' }), true);
  for (const event of [notice, archived, { role:'notice', text:'已受理 2 个目标收尾：甲、乙。' },
      { role:'notice', visible:false, text:'排队' }]) {
    assert.equal(inChat(event), false);
    assert.equal(alertsReader(event), false);
  }
  assert.equal(inChat(confirmation), true);
  assert.equal(alertsReader(confirmation), false);
  assert.equal(inChat(failure), true);
  assert.equal(alertsReader(failure), true);
  assert.equal(firstNewOutput({ messages:[{...notice,seq:2}, {...confirmation,seq:3}, failure] },1),'failure');
});

import { advance } from '../src/features/workbench/assistant/bot-unread.ts';
test('列表未读基线独立，连续消息不重新闪动，旧响应不倒退', () => {
  const baseline = advance(undefined, 10, undefined, 1);
  assert.equal(baseline.since, undefined);
  const first = advance(baseline, 11, undefined, 2);
  const more = advance(first, 13, undefined, 3);
  assert.equal(more.since, 2);
  const behind = advance(more, 0, 12, 4);
  assert.equal(behind.since, 2);
  const read = advance(behind, 0, 13, 5);
  assert.equal(read.since, undefined);
  assert.deepEqual(advance(read, 11, 10, 6), read);
  assert.equal(advance(read, 14, undefined, 7).since, 7);
  assert.equal(advance(undefined, 14, 10, 7).since, 7);
});

test('历史阅读只数本批提醒，连续消息固定 NEW，到底清零保留起点，下一批替换', () => {
  const reply = seq => ({ seq, id: `m${seq}`, role: 'assistant' });
  const rows = [reply(5)];
  const initial = readingBatch({ count: 0 }, rows, false, true);
  assert.equal(initial.marker, undefined);
  rows.push({seq:6,role:'user'}, {seq:7,role:'notice',visible:false},
    {seq:8,role:'notice',text:'已暂停',visible:true,confirmation:true});
  const silent = readingBatch(initial, rows, true, false);
  assert.deepEqual(silent, initial);
  rows.push(reply(9));
  const first = readingBatch(silent, rows, true, false);
  assert.deepEqual(first, {tail:5,marker:'m9',count:1});
  rows.unshift(reply(4));
  rows.push(reply(10), {seq:11,id:'error',role:'notice',visible:true,text:'失败'});
  const more = readingBatch(first, rows, true, false);
  assert.deepEqual(more, {tail:5,marker:'m9',count:3});
  assert.deepEqual(readingBatch(more, rows, true, true), more);
  const caught = readingBatch(more, rows, false, false);
  assert.deepEqual(caught, {tail:11,marker:'m9',count:0});
  rows.push(reply(12));
  const live = readingBatch(caught, rows, false, false);
  assert.deepEqual(live, {tail:12,marker:'m9',count:0});
  assert.deepEqual(readingBatch(live, rows, true, false), live);
  rows.push(reply(13));
  assert.deepEqual(readingBatch(live, rows, true, false), {tail:12,marker:'m13',count:1});
});

test('进入时对齐 NEW，异步排版不抢回底部；短内容已到底则继续跟随', () => {
  let top = 800;
  const view = { clientHeight: 400, scrollHeight: 1200, getBoundingClientRect: () => ({top:100}),
    get scrollTop() { return top; }, set scrollTop(value) { top = Math.max(0, Math.min(value, this.scrollHeight-this.clientHeight)); } };
  const marker = offset => ({getBoundingClientRect: () => ({top:100+offset-top})});
  const position = {following:true, top};
  alignUnread(view, marker(312), position);
  assert.deepEqual(position, {following:false,top:300});
  view.scrollHeight += 100;
  alignFeed(view, position);
  assert.equal(top, 300);
  alignUnread(view, marker(1200), position);
  assert.deepEqual(position, {following:true,top:900});
});


test('返回底部按钮在 16–48px 含边界保持显隐，不提前判为已读', () => {
  let visible = false;
  for (const [gap, expected] of [[0,false],[16,false],[30,false],[48,false],[48.5,true],
    [48,true],[30,true],[16,true],[15.5,false],[30,false],[60,true],[0,false]]) {
    visible = latestButtonVisible(gap, visible);
    assert.equal(visible, expected, `gap=${gap}`);
  }
  assert.equal(atFeedBottom({scrollHeight:1000,clientHeight:400,scrollTop:585}), false);
  assert.equal(atFeedBottom({scrollHeight:1000,clientHeight:400,scrollTop:599}), true);
});

test('较早分页的复核警告只在同一任务、同一轮、同一次中断时生效',()=>{
  const notice={role:'notice',id:'a',task:'task',reviewRun:'r'};
  const job={id:'task',run:'r',reviewAlert:'a',reviewInterrupted:true,phase:'blocked'};
  assert.equal(currentReviewNotice(notice,[job]),true);
  for(const patch of [{reviewAlert:'b'},{run:'new'},{phase:'checking'},{cancelled:true},{archived:true}])
    assert.ok(!currentReviewNotice(notice,[{...job,...patch}]));
  assert.ok(currentReviewNotice({...notice,reviewRun:undefined},[job]));
});

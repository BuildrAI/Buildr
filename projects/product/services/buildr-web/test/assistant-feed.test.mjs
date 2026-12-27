import test from 'node:test';
import assert from 'node:assert/strict';
import { mergeFeed, bridgeFeed, locateFeed } from '../src/features/workbench/assistant/feed-pages.ts';
import { observeFeedLayout, trackFeedScroll } from '../src/features/workbench/assistant/feed-scroll.ts';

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

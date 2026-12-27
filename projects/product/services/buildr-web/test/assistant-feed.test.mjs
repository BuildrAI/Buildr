import test from 'node:test';
import assert from 'node:assert/strict';
import { mergeFeed, bridgeFeed, locateFeed } from '../src/features/workbench/assistant/feed-pages.ts';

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

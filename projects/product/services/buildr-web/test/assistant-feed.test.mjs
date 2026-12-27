import test from 'node:test';
import assert from 'node:assert/strict';
import { mergeFeed, bridgeFeed } from '../src/features/workbench/assistant/feed-pages.ts';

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

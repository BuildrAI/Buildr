import test from 'node:test';
import assert from 'node:assert/strict';
import { moveBot, orderedBots, readOrder } from '../src/features/workbench/assistant/bot-order.ts';

test('助手按目标位置上下移动，不改动目录输入，失效目标不移动', () => {
  const ids = Object.freeze(['a', 'b', 'c']);
  assert.deepEqual(moveBot(ids, 'a', 'c'), ['b', 'c', 'a']);
  assert.deepEqual(moveBot(ids, 'c', 'a'), ['c', 'a', 'b']);
  for (const [from, to] of [['a','a'], ['x','b'], ['c','x']]) assert.equal(moveBot(ids, from, to), ids);
});

test('刷新恢复偏好，忽略重复和已移除助手，新助手按目录顺序追加', () => {
  const order = readOrder(JSON.stringify(['c','c','b','a']));
  assert.deepEqual(orderedBots(['a','b','c'], order), ['c','b','a']);
  assert.deepEqual(orderedBots(['a','c','d','a'], order), ['c','a','d']);
  for (const value of [null,'{','{}','[1]']) assert.deepEqual(readOrder(value), []);
});

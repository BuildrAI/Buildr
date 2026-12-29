import test from 'node:test';
import assert from 'node:assert/strict';
import { cacheCaption } from '../src/features/workbench/assistant/cache-caption.ts';

test('主聊仅展示答复与决策，按角色区分零、缺报和无效值', () => {
  assert.equal(cacheCaption(), '答复 --　决策 --');
  assert.equal(cacheCaption({ answer: { hitRate: 0 }, decision: { hitRate: null } }), '答复 0%　决策 --');
  assert.equal(cacheCaption({ answer: { hitRate: 0.916 }, decision: { hitRate: 1 }, check: { hitRate: 0.5 } }), '答复 92%　决策 100%');
  assert.equal(cacheCaption({ answer: { hitRate: -1 }, decision: { hitRate: NaN } }), '答复 --　决策 --');
});

test('按输入 Token 合并复核与交办，缺报不充零，区分有效零值', () => {
  assert.equal(cacheCaption({answer:{cacheMissing:3,reportedInput:0,cached:0}, decision:{reportedInput:100,cached:0}, check:{reportedInput:300,cached:240,cacheMissing:1}}),'答复 --　决策 60%（部分）');
  assert.equal(cacheCaption({answer:{reportedInput:10,cached:0},check:{reportedInput:10,cached:11}}),'答复 0%　决策 --');
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { cacheCaption, cacheRows } from '../src/features/workbench/assistant/cache-caption.ts';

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

test('双环、百分比和 Token 明细共用同一批报告，不混入未报告缓存的输入', () => {
  const rows = cacheRows({
    answer: { reportedInput: 1500, cached: 0 },
    decision: { reportedInput: 1000, cached: 0, cacheMissing: 1 },
    check: { reportedInput: 3000, cached: 2400 },
  });
  assert.deepEqual(rows, [
    { role: '答复', percent: 0, label: '0%', tokens: '0 / 1,500' },
    { role: '决策', percent: 60, label: '60%（部分）', tokens: '2,400 / 4,000' },
  ]);
  assert.equal(cacheRows({ answer: { reportedInput: 0, cached: 0, cacheMissing: 1 } })[0].percent, null);
  assert.equal(cacheRows({ check: { reportedInput: 17, cached: 17 } })[1].percent, 100);
  assert.equal(cacheRows({ answer: { hitRate: 0.75 } })[0].tokens, undefined);
});

test('无调用和缺报都不显示假零值，复核缺报也归入决策', () => {
  const [answer, decision] = cacheRows({
    answer: { calls: 0, reportedInput: 0, cached: 0 },
    decision: { calls: 0 },
    check: { calls: 1, cacheMissing: 1 },
  });
  assert.deepEqual([answer.label, answer.missing], ['--', '暂无调用']);
  assert.deepEqual([decision.label, decision.missing], ['--', '未报告用量']);
});

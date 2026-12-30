import test from 'node:test';
import assert from 'node:assert/strict';
import { cacheRows } from '../src/features/workbench/assistant/cache-caption.ts';

const empty = { calls: 0, reportedInput: 0, cached: 0, cacheMissing: 0 };
const sample = (reportedInput, cached) => ({ ...empty, calls: 1, reportedInput, cached });
const labels = totals => cacheRows(totals).map(row => row.label);

test('双环区分无调用与实际零命中，保留精确的核对数字', () => {
  const rows = cacheRows({ answer: empty, decision: sample(7448, 0) });
  assert.deepEqual(rows, [
    { role: '答复', percent: null, label: '暂无调用', tokens: undefined },
    { role: '决策', percent: 0, label: '0%', tokens: '缓存输入 / 已报告输入 Token：0 / 7,448' },
  ]);
});

test('展示各自累计的实报比例，部分缺报不进分母，全部缺报不当零', () => {
  assert.deepEqual(labels({
    answer: { ...empty, calls: 3, cacheMissing: 3 },
    decision: { ...sample(4000, 2400), calls: 3, cacheMissing: 1 },
  }), ['未报告用量', '60%（部分）']);
  assert.deepEqual(labels({
    answer: { ...sample(500, 0), calls: 2, cacheMissing: 1 }, decision: sample(3, 1),
  }), ['0%（部分）', '33.3%']);
});

test('很小的命中或未命中不能被舍入成全无或全中', () => {
  const totals = { answer: sample(10000, 1), decision: sample(10000, 9999) };
  assert.deepEqual(labels(totals), ['<0.1%', '>99.9%']);
  assert.equal(cacheRows(totals)[0].percent, 0.01);
  assert.deepEqual(labels({ answer: sample(1, 1), decision: sample(1000, 1) }), ['100%', '0.1%']);
});

test('加载、读取失败与异常数据不冒充调用结果，异常不影响另一角色', () => {
  assert.deepEqual(labels(), ['读取中', '读取中']);
  assert.deepEqual(labels(null), ['读取失败', '读取失败']);
  for (const answer of [sample(0, 0), sample(1, 2), sample(1, -1), sample(3, NaN), sample(9, undefined)]) {
    assert.deepEqual(labels({ answer, decision: sample(2, 1) }), ['数据异常', '50%']);
  }
});

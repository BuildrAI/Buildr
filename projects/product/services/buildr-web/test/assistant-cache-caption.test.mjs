import test from 'node:test';
import assert from 'node:assert/strict';
import { cacheRows } from '../src/features/workbench/assistant/cache-caption.ts';

const empty = null;
const sample = (input, cached) => ({ input, cached });
const labels = totals => cacheRows(totals).map(row => row.label);

test('缓存详情区分无调用与实际零命中，保留精确的核对数字', () => {
  const rows = cacheRows({ answer: empty, decision: sample(7448, 0) });
  assert.deepEqual(rows, [
    { role: '答复', percent: null, label: '暂无原生用量', tokens: undefined },
    { role: '决策', percent: 0, label: '0%', tokens: '缓存输入 / 已报告输入 Token：0 / 7,448' },
    { role: '复核', percent: null, label: '暂无原生用量', tokens: undefined },
  ]);
  assert.equal(cacheRows({answer:empty,decision:empty,check:sample(120,90)})[2].label,'75%');
});

test('不将网关历史汇总作为原生会话数据', () => {
  assert.deepEqual(labels({answer:{calls:3,reportedInput:100,cached:80,cacheMissing:0},decision:sample(3,1)}), ['数据异常','33.3%', '暂无原生用量']);
});

test('很小的命中或未命中不能被舍入成全无或全中', () => {
  const totals = { answer: sample(10000, 1), decision: sample(10000, 9999) };
  assert.deepEqual(labels(totals), ['<0.1%', '>99.9%', '暂无原生用量']);
  assert.equal(cacheRows(totals)[0].percent, 0.01);
  assert.deepEqual(labels({ answer: sample(1, 1), decision: sample(1000, 1) }), ['100%', '0.1%', '暂无原生用量']);
});

test('加载、读取失败与异常数据不冒充调用结果，异常不影响另一角色', () => {
  assert.deepEqual(labels(), ['读取中', '读取中', '读取中']);
  assert.deepEqual(labels(null), ['读取失败', '读取失败', '读取失败']);
  for (const answer of [sample(0, 0), sample(1, 2), sample(1, -1), sample(3, NaN), sample(9, undefined)]) {
    assert.deepEqual(labels({ answer, decision: sample(2, 1) }), ['数据异常', '50%', '暂无原生用量']);
  }
});

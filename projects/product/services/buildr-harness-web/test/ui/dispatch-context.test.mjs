import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseDispatchContext } from '../../src/features/agent-conversations/dispatch-context.ts';

test('parseDispatchContext splits structured assistant dispatch prompts into instruction and sections', () => {
  const text = [
    '补查鉴权超时日志',
    '',
    '---',
    '【Buildr 调度上下文 · 续办】',
    '### 用户原话',
    '顺便看下鉴权超时',
    '',
    '### 本轮边界',
    '仅限原任务和用户原有授权。',
  ].join('\n');
  const parsed = parseDispatchContext(text);
  assert.ok(parsed);
  assert.equal(parsed.instruction, '补查鉴权超时日志');
  assert.equal(parsed.kind, '续办');
  assert.deepEqual(parsed.sections, [
    { title: '用户原话', content: '顺便看下鉴权超时' },
    { title: '本轮边界', content: '仅限原任务和用户原有授权。' },
  ]);
});

test('parseDispatchContext returns null for ordinary direct user messages and legacy prompts', () => {
  assert.equal(parseDispatchContext('帮我看一下这个问题'), null);
  assert.equal(
    parseDispatchContext('来自 Buildr 助手。由你负责业务分析。\n本批用户原文：["你好"]'),
    null,
  );
  assert.equal(parseDispatchContext(''), null);
});

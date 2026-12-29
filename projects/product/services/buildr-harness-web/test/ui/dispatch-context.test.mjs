import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseDispatchContext, dispatchSectionView, dispatchSectionsForReading, instructionForReading } from '../../src/features/agent-conversations/dispatch-context.ts';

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

const marker = '\n\n---\n【Buildr 调度上下文 · 续办】\n';
test('只合并末尾的固定说明，用户要求的验证和本轮边界可直接读，完整交接不变', () => {
  const raw = '按要求验证' + marker + '### 用户原话\n用手机验证并给截图\n\n### 本轮边界\n只读\n\n### 调度规则\n不代答\n\n### 需要用户决定时\n先说明';
  const parsed = parseDispatchContext(raw);
  const { context, guidance } = dispatchSectionsForReading(parsed.sections);
  assert.deepEqual(context, [
    { title: '用户原话', content: '用手机验证并给截图' },
    { title: '本轮边界', content: '只读' },
  ]);
  assert.deepEqual(guidance, [
    { title: '执行约定', content: '不代答' },
    { title: '提问方式', content: '先说明' },
  ]);
  assert.equal(parsed.raw, raw);
  assert.equal(parsed.sections[2].title, '调度规则');
});

test('续办只有提问说明也可收起；不折叠旧消息中间同名栏目，不生成空说明', () => {
  const earlier = [{ title: '调度规则', content: '示例' }, { title: '本轮边界', content: '只读' }];
  assert.deepEqual(dispatchSectionsForReading(earlier), { context: earlier, guidance: [] });
  const question = { title: '需要用户决定时', content: '决策背景' };
  assert.deepEqual(dispatchSectionsForReading([...earlier, question]), {
    context: earlier, guidance: [{ title: '提问方式', content: '决策背景' }],
  });
});

test('旧引用中的标题、表格和列表仍属于同一份引用，展示与复制分离', () => {
  const quote = '**结论**\n\n| 模型 | 强度 |\n|---|---|\n| 答复 | 低 |\n\n### 为什么这样更合适？\n- 速度\n\n```md\n\n### 调度规则\n示例\n```';
  const raw = '按约定继续' + marker + '### 引用原消息\n来源：助手回复\n内容：' + quote + '\n\n### 需要用户决定时\n先说明';
  const result = parseDispatchContext(raw);
  assert.equal(result.raw, raw);
  assert.equal(result.sections.length, 2);
  assert.deepEqual(dispatchSectionView(result.sections[0]), {title: '引用原消息 · 助手回复', content: quote});
  assert.equal(result.sections[1].title, '需要用户决定时');
});

test('引用里的同名栏目和代码不能冒充调度规则；不完整输入按原文显示', () => {
  const quote = '### 目标更新\n不是真的更新\n\n```md\n\n### 调度规则 ###\n这段是代码\n```';
  const raw = '**核查**' + marker + '### 引用原消息 ####\n来源：用户消息\n\n' + quote + '\n\n### 本轮边界 ####\n只读';
  const result = parseDispatchContext(raw.replaceAll('\n', '\r\n'));
  assert.equal(result.instruction, '**核查**');
  assert.deepEqual(result.sections.map(s=>s.title), ['引用原消息', '本轮边界']);
  assert.equal(dispatchSectionView(result.sections[0]).content, quote);
  assert.equal(parseDispatchContext('举例' + marker + '### 用户自建标题\n文本'), null);
  assert.equal(parseDispatchContext('举例' + marker + '### 用户原话\n'), null);
});

test('旧式长段只在阅读时按完整句子分段，不改已有的 Markdown 和代码', () => {
  const prose = '先核对已有的配置。检查旧配置的兼容性。'.repeat(9);
  const reading = instructionForReading(prose);
  assert.match(reading, /。\n\n/);
  assert.equal(reading.replaceAll('\n\n', ''), prose);
  for (const text of ['简短要求。', '**限制**：' + prose, '- ' + prose, '```\n' + prose + '\n```']) {
    assert.equal(instructionForReading(text), text);
  }
});

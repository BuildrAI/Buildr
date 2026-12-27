import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_VISIBLE_MATERIALS,
  formatLocalMaterialMeta,
  hasActiveSessionPullRequest,
  normalizeTextForDedup,
  orderExecutionSessions,
  partitionWorkMaterials,
  prepareWorkbenchMarkdown,
  shouldCollapseExpectedByDefault,
  shouldShowNextStep,
} from '../src/features/workbench/development-workbench-presentation.ts';
import { executionSessionKey } from '../src/features/workbench/execution-session-pull-requests.ts';

test('formatLocalMaterialMeta suppresses redundant single-workspace and default markdown tags', () => {
  const names = { 'ws-1': '集鲜', 'ws-2': 'Buildr' };
  assert.equal(formatLocalMaterialMeta({ workspaceId: 'ws-1', format: 'markdown' }, ['ws-1'], names), '');
  assert.equal(formatLocalMaterialMeta({ workspaceId: 'ws-1', format: 'sql' }, ['ws-1'], names), 'SQL');
  assert.equal(formatLocalMaterialMeta({ workspaceId: 'ws-1', format: 'text' }, ['ws-1'], names), '文本');
  assert.equal(formatLocalMaterialMeta({ workspaceId: 'ws-2', format: 'markdown' }, ['ws-1'], names), 'Buildr');
  assert.equal(formatLocalMaterialMeta({ workspaceId: 'ws-2', format: 'sql' }, ['ws-1'], names), 'Buildr · SQL');
  assert.equal(formatLocalMaterialMeta({ workspaceId: 'ws-1', format: 'markdown' }, ['ws-1', 'ws-2'], names), '集鲜');
  assert.equal(formatLocalMaterialMeta({ workspaceId: 'ws-other-1234', format: 'text' }, [], names), 'ws-other · 文本');
});

test('partitionWorkMaterials keeps newest materials first within the default visible budget', () => {
  const materials = ['m1', 'm2', 'm3', 'm4'].map(id => ({ id }));
  const links = [{ label: 'l1' }, { label: 'l2' }];

  const small = partitionWorkMaterials(materials.slice(0, 2), links.slice(0, 1));
  assert.equal(small.total, 3);
  assert.equal(small.visible.length, 3);
  assert.equal(small.hidden.length, 0);
  assert.deepEqual(
    small.visible.map(entry => entry.kind === 'material' ? entry.item.id : entry.item.label),
    ['m2', 'm1', 'l1'],
  );

  const large = partitionWorkMaterials(materials, links, DEFAULT_VISIBLE_MATERIALS);
  assert.equal(large.total, 6);
  assert.deepEqual(
    large.visible.map(entry => entry.kind === 'material' ? entry.item.id : entry.item.label),
    ['m4', 'm3', 'm2'],
  );
  assert.deepEqual(
    large.hidden.map(entry => entry.kind === 'material' ? entry.item.id : entry.item.label),
    ['m1', 'l2', 'l1'],
  );
});

test('orderExecutionSessions prioritizes active PR follow-ups and latest sessions without dropping items', () => {
  const sessions = [
    { sessionId: 's1' },
    { sessionId: 's2', deviceId: 'desk' },
    { sessionId: 's3' },
    { sessionId: 's4' },
    { sessionId: 's5' },
  ];
  const pullRequests = new Map([
    [executionSessionKey({ sessionId: 's1' }), [{ statusLabel: '跟进中' }]],
    [executionSessionKey({ sessionId: 's2', deviceId: 'desk' }), [{ statusLabel: '跟进已暂停' }]],
  ]);

  assert.deepEqual(
    orderExecutionSessions(sessions, pullRequests).map(item => item.sessionId),
    ['s1', 's5', 's4', 's3', 's2'],
  );
  assert.equal(hasActiveSessionPullRequest(sessions, pullRequests), true);
  assert.equal(hasActiveSessionPullRequest(sessions.slice(1, 3), pullRequests), false);
});

test('shouldShowNextStep deduplicates against active attention reason and progress snapshots', () => {
  assert.equal(normalizeTextForDedup('  请用 QA 账号验证。 '), '请用 qa 账号验证');
  assert.equal(shouldShowNextStep({ status: 'active', nextStep: '   ' }), false);
  assert.equal(
    shouldShowNextStep({
      status: 'active',
      attention: { kind: 'acceptance', reason: '请用 QA 账号验证' },
      nextStep: '请用 QA 账号验证。',
    }),
    false,
  );
  assert.equal(
    shouldShowNextStep({
      status: 'active',
      progress: '已完成 QA 部署并验证',
      nextStep: '已完成 QA 部署并验证',
    }),
    false,
  );
  assert.equal(
    shouldShowNextStep({
      status: 'completed',
      attention: { kind: 'acceptance', reason: '请用 QA 账号验证' },
      nextStep: '请用 QA 账号验证',
    }),
    true,
  );
  assert.equal(
    shouldShowNextStep({
      status: 'active',
      attention: { kind: 'acceptance', reason: '请验收运营改价' },
      progress: '已完成部署',
      nextStep: '完成后归档并撤回旧微信开发版',
    }),
    true,
  );
});

test('shouldCollapseExpectedByDefault only collapses long expected text when primary body exists', () => {
  const longText = '1. 第一步核对接口\n2. 第二步核对账单\n3. 第三步核对扣款\n4. 第四步确认完成';
  assert.equal(shouldCollapseExpectedByDefault({ expected: '' }), false);
  assert.equal(shouldCollapseExpectedByDefault({ expected: longText }), false);
  assert.equal(shouldCollapseExpectedByDefault({ expected: '短目标', progress: '进行中' }), false);
  assert.equal(shouldCollapseExpectedByDefault({ expected: longText, progress: '进行中' }), true);
  assert.equal(shouldCollapseExpectedByDefault({ expected: 'a'.repeat(161), nextStep: '下一步' }), true);
});

test('prepareWorkbenchMarkdown keeps intentional plain line breaks while preserving Markdown blocks', () => {
  const mixed = [
    '当前口径：三类方案三每个订单仅一次客户提交。',
    '以下为此前版本验收背景。',
    '1. 登录后查询杂费字典。',
    '2. 改费提交后进入 `PENDING`。',
    '',
    '```ts',
    'const first = 1;',
    'const second = 2;',
    '```',
  ].join('\n');

  const prepared = prepareWorkbenchMarkdown(mixed);
  const lines = prepared.split('\n');
  assert.equal(lines[0], '当前口径：三类方案三每个订单仅一次客户提交。  ');
  assert.equal(lines[1], '以下为此前版本验收背景。');
  assert.equal(lines[2], '1. 登录后查询杂费字典。');
  assert.equal(lines[3], '2. 改费提交后进入 `PENDING`。');
  assert.equal(lines[6], 'const first = 1;');
  assert.equal(lines[7], 'const second = 2;');
});

import { briefLines, compactBrief, keyEvents, sameText } from '../src/features/workbench/assistant/goal-brief.ts';

test('目标短报提取独立事实和限制，不用开场白或重复句替代结果', () => {
  assert.deepEqual(briefLines('我会先检查界面。已修复列表返回定位。已修复列表返回定位。10 组检查通过。窄屏尚未验证。'), ['已修复列表返回定位。','窄屏尚未验证。']);
  assert.deepEqual(briefLines('已按要求处理。'), []);
  assert.deepEqual(briefLines('未完成发布，仍需授权。'), ['未完成发布，仍需授权。']);
  assert.deepEqual(briefLines('已安装 0.1.0-rc.68。是否恢复原列表？','decision'), ['是否恢复原列表？','已安装 0.1.0-rc.68。']);
  assert.deepEqual(briefLines('仅检查，不改代码。','requirement'), ['仅检查，不改代码。']);
  assert.deepEqual(briefLines('暂无','action'), []);
  assert.equal(compactBrief(briefLines('已修复定位。移动端未验证。')), '已修复定位。 移动端未验证。');
  assert.ok(sameText('核对清单。','核对清单'));
});

test('关键节点保留来源、要求和不同执行的相同结果，原始时间线不变', () => {
  const entries=['我会先检查。','我会先检查。已修复定位。','已通过验证。','已通过验证。','保留原布局','只是一条说明','尚未部署。','已通过验证。'].map((text,i)=>({text,id:String(i),role:i===4?'user':'assistant',task:i===3?'b':'a'}));
  assert.deepEqual(keyEvents(entries,'5').map(m=>m.id),['1','2','3','4','5','6']);
  assert.equal(entries.length,8);
});


test('目标反馈优先呈现最新意见，不让早期执行成果覆盖退回原因', () => {
  const progress = '已完成第一版。尚未测试离线。\n[已决策] 采用方案 A。\n[验收退回] 请补测离线。';
  assert.equal(compactBrief(briefLines(progress)), '[验收退回] 请补测离线。');
  assert.equal(briefLines(progress)[1], '尚未测试离线。');
});

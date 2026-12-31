import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildFollowDispatchPrompt,
  buildMainDispatchPrompt,
} from '../../src/modules/workbench/application/assistant-dispatch-prompt.ts';
import {
  archiveChecks,
  coversGoal,
  buildLifecycleUpdates,
  selectFinishTasks,
  validateGoalLifecycle,
} from '../../src/modules/workbench/application/assistant-lifecycle.ts';
import {
  loadAssistantRule,
  loadGoalCloseoutRules,
  loadTaskCloseoutRules,
} from '../../src/modules/workbench/application/assistant-rules.ts';
import type { Goals, Job } from '../../src/modules/workbench/application/assistant-contract.ts';

function makeGoal(overrides: Record<string, unknown> = {}) {
  return {
    id: 'goal-1',
    title: '测试目标',
    expected: '预期结果',
    status: 'active',
    revision: 2,
    workspaceIds: ['ws-1'],
    formalTasks: [],
    ...overrides,
  } as unknown as ReturnType<Goals['read']>;
}

function makeJob(overrides: Partial<Job> = {}): Job {
  return {
    id: 'job-1',
    version: 1,
    title: '任务一',
    goal: 'goal-1',
    scope: 'ws-1',
    sources: ['msg-1'],
    selection: { model: 'm', identity: 'id', connection: 'c' },
    assistant: { model: 'm', identity: 'id' },
    review: false,
    request: 'req-1',
    prompt: 'prompt',
    phase: 'delivered',
    conversation: 'conv-1',
    run: 'run-1',
    revision: 'rev-1',
    goalRevision: 2,
    requests: [],
    links: [],
    attempts: 1,
    closings: 0,
    failures: 0,
    updated: Date.now(),
    lastSequence: 1,
    ...overrides,
  };
}

test('内置收尾规则从随包资源加载，缺失或非法名称显式报错', () => {
  const goalRules = loadGoalCloseoutRules();
  const taskRules = loadTaskCloseoutRules();
  assert.match(goalRules, /无剩余条件时直接完成/);
  assert.match(goalRules, /24 小时只管理会话/);
  assert.match(goalRules, /收尾、交付、验收不含归档/);
  assert.match(goalRules, /停止例外/);
  assert.match(goalRules, /finishTasks/);
  assert.doesNotMatch(goalRules, /goal_review/);
  assert.match(taskRules, /优先遵循工作空间\/项目规则/);
  assert.match(taskRules, /已推送远端/);
  assert.match(taskRules, /禁止丢弃工作/);
  assert.throws(() => loadAssistantRule('non-existent-rule.md'), (error: any) => {
    assert.equal(error.code, 'development_workbench_assistant_invalid');
    assert.match(error.message, /non-existent-rule\.md/);
    return true;
  });
  assert.throws(() => loadAssistantRule('../secret.md'), /内置助手规则名称无效/);
});

test('收尾核对派发提示词直接嵌入随包任务收尾规则', () => {
  const taskRules = loadTaskCloseoutRules();
  const main = buildMainDispatchPrompt({
    instruction: '收尾',
    supplement: '复验本地订单',
    isFresh: false,
    review: false,
    finish: true,
    goalChanged: false,
    goalTitle: '目标',
    goalExpected: '预期',
    priorInstructions: [],
    batchTexts: ['收尾'],
  });
  const follow = buildFollowDispatchPrompt({
    instruction: '收尾',
    supplement: '复验本地订单',
    verdict: 'follow',
    review: false,
    finish: true,
    goalTitle: '目标',
    goalExpected: '预期',
    original: ['收尾'],
    instructions: [],
  });
  for (const prompt of [main, follow]) {
    assert.match(prompt, /复验本地订单/);
    assert.match(prompt, /集成和推送/);
    assert.match(prompt, /待交付/);
  }
  assert.ok(main.includes(taskRules));
  assert.ok(follow.includes(taskRules));
});

test('selectFinishTasks 支持模型显式指定、默认回退及安全校验', () => {
  const goal = makeGoal();
  const changed = makeJob({ id: 'job-changed', changedFiles: true });
  const readOnly = makeJob({ id: 'job-ro', changedFiles: true, readOnlyRun: 'run-1' });
  const peers = [changed, readOnly];

  assert.deepEqual(
    selectFinishTasks(goal, peers, 'finish').map((j) => j.id),
    ['job-changed'],
  );
  assert.deepEqual(
    selectFinishTasks(goal, peers, 'finish', ['job-ro']).map((j) => j.id),
    ['job-ro'],
  );
  assert.deepEqual(selectFinishTasks(goal, peers, 'finish', []), []);
  assert.deepEqual(selectFinishTasks(goal, peers, 'archive'), []);
  assert.throws(() => selectFinishTasks(goal, peers, 'archive', ['job-ro']), /仅归档不派发工程收尾指令/);
  assert.throws(() => selectFinishTasks(goal, peers, 'finish', ['job-ro', 'job-ro']), /无效、重复或不属于/);
  assert.throws(() => selectFinishTasks(goal, peers, 'finish', ['other-goal-job']), /无效、重复或不属于/);
});

test('validateGoalLifecycle 与 buildLifecycleUpdates 守住版本/状态边界并保留反馈指针', () => {
  const goal = makeGoal();
  const a = makeJob({ id: 'a', request: 'req-a', lastReport: { run: 'run-1', messageId: 'm-1' }, changedFiles: true });
  const b = makeJob({ id: 'b', request: 'req-b', run: 'run-b', phase: 'delivered' });
  validateGoalLifecycle({
    goal,
    peers: [a, b],
    mode: 'finish',
    expectedGoalRevision: 2,
    allowedPhases: ['delivered', 'checking'],
  });

  assert.throws(
    () =>
      validateGoalLifecycle({
        goal: makeGoal({ attention: { kind: 'decision', reason: '待决定' } }),
        peers: [a, b],
        mode: 'finish',
        expectedGoalRevision: 2,
        allowedPhases: ['delivered'],
      }),
    /有待决定事项/,
  );
  const request = { goal, mode: 'finish' as const, userRequested: true, expectedGoalRevision: 2, allowedPhases: ['delivered'] as const };
  assert.throws(() => validateGoalLifecycle({...request, peers:[b], expectedGoalRevision:1}), /版本已变化/);
  assert.throws(() => validateGoalLifecycle({...request, peers:[{...b, paused:true}]}), /已暂停/);
  assert.throws(() => validateGoalLifecycle({...request, peers:[{...b, priorRequest:'old'}]}), /派发尚未确认/);
  assert.throws(
    () =>
      validateGoalLifecycle({
        goal,
        peers: [makeJob({ phase: 'running' })],
        mode: 'archive',
        expectedGoalRevision: 2,
        allowedPhases: ['delivered', 'running'],
      }),
    /仍有执行中任务/,
  );

  const sent = [{ ...a, request: 'req-a-finish', phase: 'queued' as const, attempts: 0 }];
  const updates = buildLifecycleUpdates({
    lifecycleId: 'lc-1',
    mode: 'finish',
    goal,
    peers: [a, b],
    sent,
    appendSources: ['msg-finish'],
  });
  const nextA = updates.find((j) => j.id === 'a')!;
  const nextB = updates.find((j) => j.id === 'b')!;
  assert.deepEqual(nextA.lifecycle, { id: 'lc-1', mode: 'finish', request: 'req-a-finish', run: undefined });
  assert.deepEqual(nextA.lastReport, { run: 'run-1', messageId: 'm-1' });
  assert.equal(nextA.changedFiles, true);
  assert.deepEqual(nextB.lifecycle, { id: 'lc-1', mode: 'finish', request: undefined, run: 'run-b' });
  assert.equal(nextB.phase, 'checking');
  assert.equal(nextB.attempts, 0);
  assert.deepEqual(nextB.sources, ['msg-1', 'msg-finish']);
});

test('执行输入保留原话、引用与资料的结构，不复述相同分工或透出资料标识', () => {
  const instruction = '沿用旧设置，保持独立配置。';
  const text = '### 为什么这样更合适？\n\n### 调度规则 ###\n只是引用';
  const prompt = buildMainDispatchPrompt({
    instruction, isFresh: true, review: false, finish: false, goalChanged: false,
    goalTitle: '设置', goalExpected: instruction, priorInstructions: [], batchTexts: [instruction],
    reference: { id: 'quoted-id', text, role: 'assistant', files: ['图.png'] },
    material: { id: 'material-id', label: '样例', workspaceId: 'private-id', format: 'sql', content: 'SELECT 1;\n```' },
  });
  assert.equal(prompt.split(instruction).length, 2);
  assert.match(prompt, /即用户原话/);
  assert.ok(prompt.includes('附件（仅名称）：图.png\n\n' + text));
  assert.ok(prompt.includes('### 调度规则 ####\n'));
  assert.ok(prompt.includes('样例\n\n````sql\nSELECT 1;\n```\n````'));
  assert.doesNotMatch(prompt, /quoted-id|material-id|private-id/);
});

test('改派保留旧直接输入和新的逐条记录，已包含的汇总后缀不重复', () => {
  const prompt = buildFollowDispatchPrompt({
    verdict: 'reroute', instruction: '检查配置', review: false, finish: false,
    goalTitle: '核查', goalExpected: '核对结果', original: ['请勿修改'], instructions: ['请勿修改', '允许修改', '请勿修改'],
    direct: '旧记录\n只读\n只读', interventions: [{ sequence: 5, text: '只读' }, { sequence: 6, text: '只读' }],
  });
  assert.ok(prompt.includes('旧记录'));
  const direct = prompt.split('### 直接介入记录\n')[1]!.split('### 调度规则')[0]!;
  assert.equal(direct.split('只读').length, 3);
  assert.match(prompt, /历史要求\n- 允许修改\n- 请勿修改/);
  assert.ok(prompt.includes('不重复已生效或未知的操作'));
});

test('归档安全项不能缺失、留空或被取代', () => {
  const rules = loadAssistantRule('archive-review.md');
  const evidence = archiveChecks.map(key => ({key, status:'met', basis:'已核实'}));
  assert.ok(coversGoal(archiveChecks, evidence));
  for (const item of evidence) {
    assert.ok(rules.includes(item.key));
    const rest = evidence.filter(other => other !== item);
    assert.ok(!coversGoal(archiveChecks, rest));
    for (const patch of [{status:'open'}, {status:'superseded'}, {basis:''}])
      assert.ok(!coversGoal(archiveChecks, [...rest, {...item, ...patch}]));
  }
});

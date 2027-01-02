import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { resolveTaskModelPreference, sameModelSelection, type Selection } from '../../src/modules/workbench/domain/assistant.ts';
import { runMatchesSelection } from '../../src/modules/workbench/application/assistant-model.ts';
import { assistantStore } from '../../src/modules/workbench/persistence/assistant-store.ts';
import { decideBatch } from '../../src/modules/workbench/application/assistant-planner.ts';
import { advance } from '../../src/modules/workbench/application/assistant-execution.ts';
import { assistantCore } from '../../src/modules/workbench/application/assistant.ts';
import { createDevelopmentWorkbench } from '../../src/modules/workbench/application/development-workbench.ts';

const WS_ID = '11111111-1111-4111-8111-111111111111';

function makeTempDir(prefix: string) {
  return mkdtempSync(path.join(tmpdir(), prefix));
}

function sel(model: string, connection = 'codex', identity = 'id-1', effort = 'high'): Selection {
  return { model: `acc::${model}`, identity, connection, effort };
}

function catalogEntry(model: string, connection = 'codex', identity = 'id-1') {
  return {
    id: `acc::${model}`,
    modelId: model,
    label: model,
    accountId: 'acc',
    accountLabel: 'Test Account',
    accountIdentity: identity,
    provider: 'openai',
    available: true,
    enabled: true,
    contextWindow: 200000,
    reasoningEfforts: [
      { id: 'low', label: 'Low' },
      { id: 'medium', label: 'Medium' },
      { id: 'high', label: 'High' },
      { id: 'xhigh', label: 'XHigh' },
    ],
    executorCompatibility: [{ connectionId: connection, compatible: true }],
  };
}

function makePort(models: ReturnType<typeof catalogEntry>[], sent: Array<{ method: string; input: any }> = [], conversationState?: { view: any }) {
  const defaultView = {
    id: 'conv-1',
    workspaceId: WS_ID,
    revision: 'rev-1',
    assistantManaged: true,
    participants: [{ id: 'p-1', provider: 'codex', connectionId: 'codex', label: 'Codex', deliveredThrough: 1, contextId: 'ctx-1', model: 'a', modelAccountId: 'acc' }],
    run: {
      id: 'run-1',
      participantId: 'p-1',
      provider: 'codex',
      generation: 'g-1',
      status: 'completed',
      accepted: true,
      model: 'a',
      modelAccountId: 'acc',
      modelAccountIdentity: 'id-1',
      reasoningEffort: 'high',
      permissionMode: 'full-access',
      tools: [],
      startedAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    },
    entries: [{ id: 'e-1', sequence: 1, runId: 'run-1', kind: 'message', role: 'assistant', text: 'done', createdAt: new Date().toISOString() }],
    requests: [],
    taskLinks: [],
  };
  const currentView = () => conversationState?.view ?? defaultView;
  return {
    catalog: async () => ({ models: models as any }),
    connections: {
      list: async () => ({
        connections: [{
          id: 'codex',
          label: 'Codex',
          provider: 'codex',
          enabled: true,
          status: 'ready',
          configPath: '/tmp/codex',
          capabilities: { text: true, images: true },
          models: [],
        }],
      }),
    },
    generate: async () => '{}' as any,
    conversations: {
      update: async () => currentView(),
      titlesWithin: async () => [],
      searchWithin: async () => [],
      retireAssistant: async () => ({}),
      readDraft: async () => ({ id: 'draft', revision: 'd-1', images: [] }),
      startDraft: async (_scope: string, _id: string, input: any) => {
        sent.push({ method: 'startDraft', input });
        return { conversation: currentView() };
      },
      lookupDraft: async () => ({ found: false }),
      read: async () => currentView(),
      send: async (_scope: string, _id: string, input: any) => {
        sent.push({ method: 'send', input });
        return { conversation: currentView() };
      },
      lookupRequest: async () => ({ found: false }),
      supplement: async (_scope: string, _id: string, input: any) => {
        sent.push({ method: 'supplement', input });
        return { delivery: 'accepted', conversation: currentView() };
      },
      readRunFinalReply: async (_scope: string, _conv: string, runId: string) => ({ runId, finalReply: 'done' }),
      reply: async () => currentView(),
      stopAll: async () => currentView(),
      addDraftImage: async () => ({ id: 'draft', revision: 'd-1', images: [] }),
      addAttachment: async () => ({ id: 'att-1', revision: 'rev-1' }),
    },
  } as any;
}

test('resolveTaskModelPreference 按 seq 与 updatedAt 选择更晚一方且无记录时返回 undefined', () => {
  const a = sel('a');
  const b = sel('b');
  const c = sel('c');
  assert.equal(resolveTaskModelPreference(undefined, undefined), undefined);
  assert.equal(resolveTaskModelPreference({ selection: b, updatedAt: 100, seq: 1 }, undefined)?.source, 'config');
  assert.equal(resolveTaskModelPreference(undefined, { selection: c, updatedAt: 100, seq: 1 })?.source, 'manual');
  assert.equal(resolveTaskModelPreference(
    { selection: b, updatedAt: 999, seq: 1 },
    { selection: c, updatedAt: 100, seq: 2 },
  )?.preference.selection.model, 'acc::c');
  assert.equal(resolveTaskModelPreference(
    { selection: b, updatedAt: 100, seq: 3 },
    { selection: c, updatedAt: 999, seq: 2 },
  )?.preference.selection.model, 'acc::b');
  assert.equal(sameModelSelection(a, sel('a')), true);
  assert.equal(sameModelSelection(a, b), false);
});

test('SQLite 单调时钟完整复现示例：a -> 配置 b -> 手选 c -> 配置 b -> 手选 d，且不改动 job.version', () => {
  const dir = makeTempDir('buildr-resume-model-');
  try {
    const store = assistantStore(() => dir);
    const taskId = 'task-example-1';
    const a = sel('a');
    const b = sel('b');
    const c = sel('c');
    const d = sel('d');

    store.save({
      id: taskId,
      version: 0,
      title: '历史任务',
      goal: 'goal-1',
      goalRevision: 1,
      scope: WS_ID,
      sources: [],
      selection: a,
      assistant: a,
      review: false,
      request: 'req-1',
      prompt: 'initial',
      phase: 'delivered',
      requests: [],
      links: [],
      attempts: 1,
      closings: 0,
      failures: 0,
      updated: Date.now(),
      lastSequence: 1,
      conversation: 'conv-1',
      revision: 'rev-1',
      run: 'run-1',
    });
    const initialVersion = store.get(taskId).version;
    assert.equal(resolveTaskModelPreference(store.currentExecutor(), store.taskModel(taskId)), undefined);

    const cfg1 = store.selectExecutor(b);
    assert.equal(cfg1.seq, 1);
    assert.deepEqual(resolveTaskModelPreference(store.currentExecutor(), store.taskModel(taskId))?.preference.selection, b);

    const man1 = store.selectTaskModel(taskId, c);
    assert.equal(man1.seq, 2);
    assert.deepEqual(resolveTaskModelPreference(store.currentExecutor(), store.taskModel(taskId))?.preference.selection, c);

    const cfg2 = store.selectExecutor(b);
    assert.equal(cfg2.seq, 3);
    assert.deepEqual(resolveTaskModelPreference(store.currentExecutor(), store.taskModel(taskId))?.preference.selection, b);

    const man2 = store.selectTaskModel(taskId, d);
    assert.equal(man2.seq, 4);
    assert.deepEqual(resolveTaskModelPreference(store.currentExecutor(), store.taskModel(taskId))?.preference.selection, d);

    assert.equal(store.get(taskId).version, initialVersion);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('assistantCore selectExecutor/selectTaskModel 校验归属并在 view() 返回偏好', async () => {
  const dir = makeTempDir('buildr-resume-core-');
  const goalsDir = makeTempDir('buildr-resume-goals-');
  try {
    const goals = createDevelopmentWorkbench(() => goalsDir);
    const goal = goals.create({ title: '测试目标', expected: '完成测试', workspaceIds: [WS_ID], status: 'active' });
    const models = ['a', 'b', 'c', 'd'].map(m => catalogEntry(m));
    const port = makePort(models);
    const core = assistantCore(() => dir, goals, () => [WS_ID], async () => port, () => ({ [WS_ID]: 'Space 1' }));

    const store = assistantStore(() => dir);
    const taskId = '22222222-2222-4222-8222-222222222222';
    store.save({
      id: taskId,
      version: 0,
      title: '历史任务',
      goal: goal.id,
      goalRevision: goal.revision,
      scope: WS_ID,
      sources: [],
      selection: sel('a'),
      assistant: sel('a'),
      review: false,
      request: 'req-1',
      prompt: 'initial',
      phase: 'delivered',
      requests: [],
      links: [],
      attempts: 1,
      closings: 0,
      failures: 0,
      updated: Date.now(),
      lastSequence: 1,
      conversation: 'conv-1',
      revision: 'rev-1',
      run: 'run-1',
    });

    const r1 = await core.app.selectExecutor(sel('b'));
    assert.equal(r1.preference.seq, 1);
    const r2 = await core.app.selectTaskModel({
      task: taskId,
      scope: WS_ID,
      conversation: 'conv-1',
      selection: sel('c'),
    });
    assert.equal(r2.preference.seq, 2);

    const state = core.app.view();
    assert.equal(state.executorPreference?.selection.model, 'acc::b');
    assert.equal(state.executorPreference?.seq, 1);
    const job = state.jobs.find(j => j.id === taskId);
    assert.equal(job?.manualModelPreference?.selection.model, 'acc::c');
    assert.equal(job?.manualModelPreference?.seq, 2);

    await assert.rejects(
      () => core.app.selectTaskModel({ task: taskId, scope: WS_ID, conversation: 'wrong-conv', selection: sel('d') }),
      /任务归属或状态已变化/,
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
    rmSync(goalsDir, { recursive: true, force: true });
  }
});

test('assistant-planner 续办按配置与手动中更晚一方选模并清除过期 binding', async () => {
  const dir = makeTempDir('buildr-resume-planner-');
  const goalsDir = makeTempDir('buildr-resume-planner-goals-');
  try {
    const goals = createDevelopmentWorkbench(() => goalsDir);
    const goal = goals.create({ title: '测试目标', expected: '完成测试', workspaceIds: [WS_ID], status: 'active' });
    const models = ['a', 'b', 'c', 'd'].map(m => catalogEntry(m));
    const store = assistantStore(() => dir, 'decision');
    const answerStore = assistantStore(() => dir, 'answer');
    const taskId = '33333333-3333-4333-8333-333333333333';
    const baseSelection = sel('a');
    store.save({
      id: taskId,
      version: 0,
      title: '历史任务',
      goal: goal.id,
      goalRevision: goal.revision,
      scope: WS_ID,
      sources: [],
      selection: baseSelection,
      binding: { requested: { name: 'a' }, selection: baseSelection, accountId: 'acc', modelId: 'a', provider: 'openai' },
      assistant: baseSelection,
      review: false,
      request: 'req-1',
      prompt: 'initial',
      phase: 'delivered',
      requests: [],
      links: [],
      attempts: 1,
      closings: 0,
      failures: 0,
      updated: Date.now(),
      lastSequence: 1,
      conversation: 'conv-1',
      revision: 'rev-1',
      run: 'run-1',
    });

    const port = makePort(models);
    port.generate = async () => JSON.stringify({
      actions: [{
        kind: 'continue',
        goal: goal.id,
        task: taskId,
        scope: WS_ID,
        title: '测试目标',
        expected: '完成测试',
        brief: '续办新要求',
      }],
      instructionIds: [],
      state: [{ goal: goal.id, revision: goals.read(goal.id).revision, next: 'active' }],
    });

    const runStep = async (msgId: string) => {
      const currentGoal = goals.read(goal.id);
      store.accept({
        id: msgId,
        text: '继续处理 ' + msgId,
        mode: 'auto',
        scopes: [WS_ID],
        goal: goal.id,
        goalRevision: currentGoal.revision,
        task: taskId,
        assistant: sel('a'),
        executor: sel('a'),
      }, undefined, () => {});
      const inbox = answerStore.inbox();
      const targetEvent = inbox.events.find(e => e.id === msgId)!;
      targetEvent.answered = true;
      answerStore.batch(inbox.stamp, [targetEvent], false, () => [], { id: `answer:${msgId}`, role: 'notice', visible: false, text: '已接收' });
      await decideBatch(
        store,
        goals,
        port,
        async () => ({}),
        async () => ({ id: taskId }),
        { [WS_ID]: 'Space 1' },
        {},
      );
      return store.get(taskId);
    };

    // 1. 配置改为 b -> 续办用 b，旧 binding('a') 应被清除
    store.selectExecutor(sel('b'));
    let job = await runStep('msg-1');
    assert.equal(job.selection.model, 'acc::b');
    assert.equal(job.binding, undefined);

    job.phase = 'delivered';
    store.save(job);

    // 2. 手选 c -> 续办用 c
    store.selectTaskModel(taskId, sel('c'));
    job = await runStep('msg-2');
    assert.equal(job.selection.model, 'acc::c');
    job.phase = 'delivered';
    store.save(job);

    // 3. 再将配置设为 b，再手选 d -> 续办用 d
    store.selectExecutor(sel('b'));
    store.selectTaskModel(taskId, sel('d'));
    job = await runStep('msg-3');
    assert.equal(job.selection.model, 'acc::d');
  } finally {
    rmSync(dir, { recursive: true, force: true });
    rmSync(goalsDir, { recursive: true, force: true });
  }
});

test('runMatchesSelection 精确校验模型、账号、身份与连接', () => {
  const view = {
    participants: [{ id: 'p-1', connectionId: 'codex' }],
    run: {
      id: 'run-2',
      participantId: 'p-1',
      model: 'b',
      modelAccountId: 'acc',
      modelAccountIdentity: 'id-1',
    },
  } as any;
  assert.equal(runMatchesSelection(view, sel('b', 'codex', 'id-1')), true);
  assert.equal(runMatchesSelection(view, sel('c', 'codex', 'id-1')), false);
  assert.equal(runMatchesSelection(view, sel('b', 'antigravity', 'id-1')), false);
  assert.equal(runMatchesSelection(view, sel('b', 'codex', 'other-id')), false);
});

test('运行中修改配置不切换当前执行轮次，结束后按新偏好执行且旧 binding 不误阻塞', async () => {
  const dir = makeTempDir('buildr-resume-running-');
  const goalsDir = makeTempDir('buildr-resume-running-goals-');
  try {
    const goals = createDevelopmentWorkbench(() => goalsDir);
    const goal = goals.create({ title: '运行中测试', expected: '完成', workspaceIds: [WS_ID], status: 'active' });
    const models = ['a', 'b', 'c'].map(m => catalogEntry(m));
    const store = assistantStore(() => dir, 'execution');
    const taskId = '44444444-4444-4444-8444-444444444444';
    const sent: Array<{ method: string; input: any }> = [];
    const runningView = {
      id: 'conv-1',
      workspaceId: WS_ID,
      revision: 'rev-1',
      assistantManaged: true,
      participants: [{ id: 'p-1', provider: 'codex', connectionId: 'codex', label: 'Codex', deliveredThrough: 1, contextId: 'ctx-1', model: 'a', modelAccountId: 'acc' }],
      run: {
        id: 'run-1',
        participantId: 'p-1',
        provider: 'codex',
        generation: 'g-1',
        status: 'running',
        accepted: true,
        model: 'a',
        modelAccountId: 'acc',
        modelAccountIdentity: 'id-1',
        reasoningEffort: 'high',
        permissionMode: 'full-access',
        tools: [],
        startedAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      },
      entries: [{ id: 'e-1', sequence: 1, runId: 'run-1', kind: 'message', role: 'user', text: 'initial', createdAt: new Date().toISOString() }],
      requests: [],
      taskLinks: [],
    };
    const state = { view: runningView };
    const port = makePort(models, sent, state);
    store.save({
      id: taskId,
      version: 0,
      title: '运行中任务',
      goal: goal.id,
      goalRevision: goal.revision,
      scope: WS_ID,
      sources: [],
      selection: sel('b'),
      assistant: sel('a'),
      review: false,
      request: 'req-2',
      prompt: '补充指令',
      phase: 'queued',
      requests: [],
      links: [],
      attempts: 0,
      closings: 0,
      failures: 0,
      updated: Date.now(),
      lastSequence: 1,
      conversation: 'conv-1',
      revision: 'rev-1',
      run: 'run-1',
      priorRequest: 'req-1',
    });

    // 配置改为 b，但当前轮次仍在运行（model='a'）
    store.selectExecutor(sel('b'));
    await advance(
      { store, goals, port, scopes: () => [WS_ID], names: () => ({ [WS_ID]: 'Space 1' }), descriptions: () => ({}) } as any,
      store.get(taskId),
    );
    assert.equal(sent.length, 1);
    assert.equal(sent[0]!.method, 'supplement');
    assert.equal('model' in sent[0]!.input, false);

    // 模拟用户从任务会话按新偏好 c 启动并完成 run-2，原任务旧 binding='a' 不应误报阻塞
    state.view = {
      ...runningView,
      revision: 'rev-2',
      run: { ...runningView.run, id: 'run-2', status: 'completed', model: 'c' },
      entries: [
        ...runningView.entries,
        { id: 'e-2', sequence: 2, runId: 'run-2', kind: 'message', role: 'assistant', text: 'done with c', createdAt: new Date().toISOString() },
      ],
    };
    store.selectTaskModel(taskId, sel('c'));
    const job = store.get(taskId);
    job.binding = { requested: { name: 'a' }, selection: sel('a'), accountId: 'acc', modelId: 'a', provider: 'openai' };
    job.priorRequest = undefined;
    job.phase = 'running';
    store.save(job);
    // 第一次 advance 补收 run-1 回执，第二次 advance 观察 run-2 并解除旧 binding
    await advance(
      { store, goals, port, scopes: () => [WS_ID], names: () => ({ [WS_ID]: 'Space 1' }), descriptions: () => ({}) } as any,
      store.get(taskId),
    );
    await advance(
      { store, goals, port, scopes: () => [WS_ID], names: () => ({ [WS_ID]: 'Space 1' }), descriptions: () => ({}) } as any,
      store.get(taskId),
    );
    const updated = store.get(taskId);
    assert.equal(updated.binding, undefined);
    assert.equal(updated.selection.model, 'acc::c');
    assert.notEqual(updated.phase, 'blocked');
  } finally {
    rmSync(dir, { recursive: true, force: true });
    rmSync(goalsDir, { recursive: true, force: true });
  }
});

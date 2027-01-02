import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  backfillGoalRevisionWatch,
  buildBlockedOutcome,
  detectResumeEvidence,
} from '../../src/modules/workbench/application/assistant-blocked-review.ts';
import { createBotV2 } from '../../src/modules/workbench/application/bot-v2.ts';
import { reviewGoal } from '../../src/modules/workbench/application/assistant-goal-loop.ts';
import { createDevelopmentWorkbench } from '../../src/modules/workbench/application/development-workbench.ts';
import { assistantStore } from '../../src/modules/workbench/persistence/assistant-store.ts';
import type { ExecutionReceipt } from '../../src/modules/workbench/domain/assistant.ts';
import type { AssistantPort, Job } from '../../src/modules/workbench/application/assistant-contract.ts';

function sampleJob(overrides: Partial<Job> = {}): Job {
  return {
    id: 'job-1',
    version: 1,
    title: '实施修复',
    assignment: '实施修复',
    goal: 'goal-1',
    scope: 'ws-1',
    workspaceName: '主空间',
    sources: ['msg-1'],
    selection: { model: 'm1', identity: 'id-1', connection: 'conn-1' },
    assistant: { model: 'm1', identity: 'id-1' },
    review: false,
    request: 'req-1',
    prompt: 'prompt',
    phase: 'blocked',
    conversation: 'conv-1',
    run: 'run-1',
    revision: 'rev-1',
    goalRevision: 1,
    requests: [],
    links: [],
    attempts: 0,
    closings: 0,
    failures: 0,
    updated: Date.now(),
    lastSequence: 1,
    ...overrides,
  };
}

function sampleReceipt(job: Job, overrides: Partial<ExecutionReceipt> = {}): ExecutionReceipt {
  return {
    task: job.id,
    goal: job.goal,
    scope: job.scope,
    conversation: job.conversation!,
    run: job.run!,
    requests: [job.request],
    sources: job.sources,
    assignment: job.assignment ?? job.title,
    status: 'completed',
    final: '代码修复完成，单元测试通过。',
    steps: [],
    files: [],
    receivedAt: new Date().toISOString(),
    ...overrides,
  };
}

test('buildBlockedOutcome records structured kinds, defaults, and watches without text guessing', () => {
  const self = sampleJob();
  const peer = sampleJob({ id: 'job-2', title: '辅助调查', run: 'run-peer-1' });
  const outcome = buildBlockedOutcome({
    run: 'run-1',
    summary: '缺少两项真实运行验证',
    needsUser: false,
    blockedKind: 'verification',
    missingRequired: ['真实跨账号切换', '升级效果验证'],
    resumeCondition: { kind: 'new-evidence', summary: '补充真实环境验证报告后自动重评' },
    watchContext: {
      goal: { id: 'goal-1', revision: 2, formalTasks: [{ workspaceId: 'ws-1', taskId: 'task-a' }] },
      progression: [{ scope: 'ws-1', revision: 3 }],
      peers: [self, peer],
      self,
      readVerificationDigest: () => 'sha256-old',
    },
  });
  assert.equal(outcome.kind, 'verification');
  assert.deepEqual(outcome.missingRequired, ['真实跨账号切换', '升级效果验证']);
  assert.equal(outcome.resumeCondition?.kind, 'new-evidence');
  assert.deepEqual(outcome.resumeCondition?.watches, [
    { kind: 'goal-revision', goalId: 'goal-1', baselineRevision: 2 },
    { kind: 'progression-revision', scope: 'ws-1', baselineRevision: 3 },
    { kind: 'peer-receipt', taskId: 'job-2', baselineRun: 'run-peer-1' },
    { kind: 'formal-task-verification', workspaceId: 'ws-1', taskId: 'task-a', baselineDigest: 'sha256-old' },
  ]);

  const decisionOutcome = buildBlockedOutcome({
    run: 'run-1',
    summary: '请确认是否继续',
    needsUser: true,
    watchContext: {
      goal: { id: 'goal-1', revision: 2 },
      progression: [],
      peers: [self],
      self,
    },
  });
  assert.equal(decisionOutcome.kind, 'decision');
  assert.equal(decisionOutcome.resumeCondition, undefined);

  const backfilled = backfillGoalRevisionWatch(outcome, 'goal-1', 5);
  assert.equal(backfilled?.resumeCondition?.watches?.[0]?.kind, 'goal-revision');
  if (backfilled?.resumeCondition?.watches?.[0]?.kind === 'goal-revision') {
    assert.equal(backfilled.resumeCondition.watches[0].baselineRevision, 5);
  }
});

test('detectResumeEvidence ignores unchanged, self-written, decision, interrupted, and legacy jobs', () => {
  const self = sampleJob();
  const peer = sampleJob({ id: 'job-2', title: '关联分工', run: 'run-peer-1', request: 'req-2' });
  const outcome = buildBlockedOutcome({
    run: 'run-1',
    summary: '待补充验证',
    needsUser: false,
    missingRequired: ['端到端验证'],
    watchContext: {
      goal: { id: 'goal-1', revision: 2, formalTasks: [{ workspaceId: 'ws-1', taskId: 'task-a' }] },
      progression: [{ scope: 'ws-1', revision: 1 }],
      peers: [self, peer],
      self,
      readVerificationDigest: () => 'sha256-old',
    },
  });
  const blockedJob = sampleJob({ reviewBlocked: outcome, reviewBlockedRun: 'run-1', checkedRun: 'run-1' });
  const baseContext = {
    goal: { id: 'goal-1', revision: 2, status: 'active' },
    progressionRevision: () => 1,
    peers: [blockedJob, peer],
    getReceipt: (j: Job) => sampleReceipt(j),
    readVerificationDigest: () => 'sha256-old',
  };

  assert.equal(detectResumeEvidence(blockedJob, baseContext), undefined);
  assert.equal(detectResumeEvidence(sampleJob({ reviewBlockedRun: 'run-1', checkedRun: 'run-1' }), baseContext), undefined);
  assert.equal(
    detectResumeEvidence({ ...blockedJob, progressRevision: 3 }, { ...baseContext, goal: { ...baseContext.goal, revision: 3 } }),
    undefined,
  );
  assert.equal(
    detectResumeEvidence(blockedJob, { ...baseContext, goal: { ...baseContext.goal, attention: { kind: 'decision', reason: '待拍板' } } }),
    undefined,
  );
  assert.equal(
    detectResumeEvidence({ ...blockedJob, reviewInterrupted: true }, baseContext),
    undefined,
  );
  assert.match(
    detectResumeEvidence(blockedJob, { ...baseContext, goal: { ...baseContext.goal, revision: 3 } }) ?? '',
    /目标修订已更新/,
  );
  assert.match(
    detectResumeEvidence(blockedJob, { ...baseContext, progressionRevision: () => 2 }) ?? '',
    /工作空间推进要求已更新/,
  );
  const newPeer = sampleJob({ id: 'job-2', title: '关联分工', run: 'run-peer-2', request: 'req-2' });
  assert.match(
    detectResumeEvidence(blockedJob, { ...baseContext, peers: [blockedJob, newPeer] }) ?? '',
    /产生了新完成回执/,
  );
  assert.match(
    detectResumeEvidence(blockedJob, { ...baseContext, readVerificationDigest: () => 'sha256-new' }) ?? '',
    /验证报告已更新/,
  );
});

test('reviewGoal syncs multi-task blocked progress, preserves manual edits and interrupted progress, and bot reevaluates only on new evidence', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'buildr-blocked-review-'));
  const wsId = '11111111-1111-4111-8111-111111111111';
  let verificationDigest = 'sha256-v1';
  const modelCalls: string[] = [];
  let nextDecision: Record<string, unknown> = {
    verdict: 'wait',
    summary: '仍缺少真实环境升级验证与跨账号切换验证。',
    missingRequired: ['真实环境升级验证', '跨账号切换验证'],
    needsUser: false,
    blockedKind: 'verification',
    resumeCondition: { kind: 'new-evidence', summary: '补充真实环境验证报告后自动重评' },
  };

  try {
    const goals = createDevelopmentWorkbench(
      () => dir,
      ({ workspaceId, taskId }) => ({ workspaceName: workspaceId, title: taskId, status: 'active' }),
      (ws) => ws,
      () => [{ id: wsId, name: '主空间' }],
      () => dir,
      undefined,
      () => verificationDigest,
    );
    const created = goals.create({
      title: '验证阻塞推进',
      expected: '实现并完成真实验证',
      status: 'active',
      workspaceIds: [wsId],
    });
    const linked = goals.update(created.id, {
      expectedRevision: created.revision,
      addFormalTask: { workspaceId: wsId, taskId: 'task-verify' },
    });

    const store = assistantStore(() => dir, 'execution', created.id);
    const eventId = 'msg-origin';
    const userInput = {
      id: eventId,
      text: '实现并完成真实验证',
      mode: 'auto' as const,
      scopes: [wsId],
      goal: created.id,
      goalRevision: linked.revision,
      assistant: { model: 'm1', identity: 'id-1' },
      executor: { model: 'm1', identity: 'id-1', connection: 'conn-1' },
    };
    store.accept(userInput, undefined, () => {});

    const job1 = sampleJob({
      id: 'job-impl',
      version: 0,
      goal: created.id,
      scope: wsId,
      goalRevision: linked.revision,
      sources: [eventId],
      phase: 'checking',
      conversation: 'conv-1',
      run: 'run-1',
      revision: 'rev-1',
    });
    const job2 = sampleJob({
      id: 'job-aux',
      version: 0,
      title: '辅助核查',
      goal: created.id,
      scope: wsId,
      goalRevision: linked.revision,
      sources: [eventId],
      phase: 'delivered',
      conversation: 'conv-2',
      run: 'run-2',
      revision: 'rev-2',
      request: 'req-2',
      checkedRun: 'run-2',
    });
    store.save(job1);
    store.save(job2);
    store.collect(store.get('job-impl'), sampleReceipt(job1));
    store.collect(store.get('job-aux'), sampleReceipt(job2));
    // Mark the origin message answered so reviewGoal is not held by awaitingRelay.
    const answerStore = assistantStore(() => dir, 'answer');
    const inbox = answerStore.inbox();
    answerStore.batch(inbox.stamp, inbox.events, true, () => [], {
      role: 'notice',
      goal: created.id,
      text: '已收到，开始实施。',
    });

    const port: AssistantPort = {
      catalog: async () => ({
        models: [{
          id: 'm1',
          modelId: 'm1',
          label: 'M1',
          accountId: 'acc',
          accountIdentity: 'id-1',
          accountLabel: 'ACC',
          provider: 'test',
          available: true,
          enabled: true,
          contextWindow: 128000,
          images: false,
        }] as any,
      }),
      connections: {
        list: async () => ({
          connections: [{
            id: 'conn-1', provider: 'test', label: 'Fixture', revision: '1', status: 'ready', models: [],
            enabled: true,
            configPath: 'fixture',
            capabilities: { text: true, restrictedSessions:{providers:['test'],steer:false}, images: false, approval: false, questions: false, stop: false, resume: false, maxInputBytes: 128000 },
          }],
        }),
      },
      generate: async (input: any) => {
        modelCalls.push(input.prompt);
        if (input.prompt.includes('"source":"review_result"')) return '{"adopt":true}';
        if (input.prompt.includes('goal_report')) {
          return JSON.stringify({ text: String(nextDecision.summary) });
        }
        return JSON.stringify(nextDecision);
      },
      conversations: {
        read: async (scope: string, id: string) => ({
          id,
          workspaceId: scope,
          revision: id === 'conv-1' ? 'rev-1' : 'rev-2',
          archived: false,
          run: { id: id === 'conv-1' ? 'run-1' : 'run-2', status: 'completed', accepted: true, tools: [] },
          requests: [],
          entries: [],
        }) as any,
      } as any,
    };

    const host = {
      store,
      goals,
      port,
      scopes: () => [wsId],
      names: () => ({ [wsId]: '主空间' }),
      descriptions: () => ({}),
    };

    const latestJob1 = store.get('job-impl');
    await reviewGoal(host, latestJob1);

    const afterBlock = store.get('job-impl');
    const goalAfterBlock = goals.read(created.id);
    assert.equal(afterBlock.phase, 'blocked', `expected blocked, got ${afterBlock.phase}: detail=${afterBlock.detail} reviewError=${afterBlock.reviewError} failures=${afterBlock.failures}`);
    assert.equal(afterBlock.reviewBlockedRun, 'run-1');
    assert.equal(afterBlock.reviewBlocked?.kind, 'verification');
    assert.deepEqual(afterBlock.reviewBlocked?.missingRequired, ['真实环境升级验证', '跨账号切换验证']);
    assert.equal(afterBlock.reviewBlocked?.resumeCondition?.summary, '补充真实环境验证报告后自动重评');
    assert.match(goalAfterBlock.progress, /真实环境升级验证/);
    assert.match(goalAfterBlock.progress, /恢复条件：补充真实环境验证报告后自动重评/);
    // goal-revision watch baseline must match the saved revision (no self-trigger!)
    const goalWatch = afterBlock.reviewBlocked?.resumeCondition?.watches?.find((w) => w.kind === 'goal-revision');
    assert.equal(goalWatch?.kind, 'goal-revision');
    if (goalWatch?.kind === 'goal-revision') {
      assert.equal(goalWatch.baselineRevision, goalAfterBlock.revision);
    }

    const callsAfterBlock = modelCalls.length;
    const bot = createBotV2('bot-test', () => dir, goals, () => [wsId], async () => port, () => ({ [wsId]: '主空间' }));
    // Unchanged evidence -> step() must NOT re-evaluate or call the model
    await bot.step();
    assert.equal(store.get('job-impl').phase, 'blocked');
    assert.equal(modelCalls.length, callsAfterBlock);

    // New formal-task verification digest -> transitions to checking and re-evaluates!
    verificationDigest = 'sha256-v2';
    nextDecision = {
      verdict: 'wait',
      summary: '已收到新验证报告，仍需用户决定是否保留临时测试数据。',
      needsUser: true,
    };
    await bot.step();
    const afterReeval = store.get('job-impl');
    const goalAfterReeval = goals.read(created.id);
    assert.ok(modelCalls.length > callsAfterBlock, 'new evidence should trigger model review');
    assert.equal(afterReeval.phase, 'blocked');
    assert.equal(afterReeval.reviewBlocked?.kind, 'decision');
    assert.equal(goalAfterReeval.attention?.kind, 'decision');
    assert.match(goalAfterReeval.progress, /保留临时测试数据/);

    // Manual user progress edit must be preserved on later blocked review
    const manualGoal = goals.update(created.id, {
      expectedRevision: goalAfterReeval.revision,
      attention: null,
      progress: '用户手工维护的进展正文',
    });
    const recheckJob = {
      ...store.get('job-impl'),
      phase: 'checking' as const,
      goalRevision: manualGoal.revision,
      checkedRun: undefined,
      reviewBlockedRun: undefined,
      reviewBlocked: undefined,
      recheckRun: 'run-1',
    };
    store.save(recheckJob);
    nextDecision = {
      verdict: 'wait',
      summary: '仍有外部条件未就绪',
      needsUser: false,
      blockedKind: 'external',
      resumeCondition: { kind: 'external-condition', summary: '等待外部账号授权' },
    };
    await reviewGoal(host, store.get('job-impl'));
    assert.equal(goals.read(created.id).progress, '用户手工维护的进展正文');
    assert.equal(store.get('job-impl').reviewBlocked?.kind, 'external');

    // Review interruption must NOT overwrite existing progress or set reviewBlocked
    const interruptedJob = {
      ...store.get('job-impl'),
      phase: 'checking' as const,
      checkedRun: undefined,
      reviewBlockedRun: undefined,
      reviewBlocked: undefined,
      reviewInterrupted: undefined,
      recheckRun: 'run-1',
    };
    store.save(interruptedJob);
    const interruptedPort: AssistantPort = {
      ...port,
      generate: async () => {
        const err = new Error('aborted');
        err.name = 'AbortError';
        throw err;
      },
    };
    await reviewGoal({ ...host, port: interruptedPort }, store.get('job-impl'));
    const afterInterrupt = store.get('job-impl');
    assert.equal(afterInterrupt.reviewInterrupted, true);
    assert.equal(afterInterrupt.reviewBlocked, undefined);
    assert.equal(goals.read(created.id).progress, '用户手工维护的进展正文');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('开发桌面换代只读取同一数据目录下已安装且就绪的实况，非运行或旧回执不放行', async t => {
  const { mkdirSync, writeFileSync } = await import('node:fs');
  const dir = mkdtempSync(path.join(tmpdir(),'buildr-review-shell-'));
  t.after(()=>rmSync(dir,{force:true,recursive:true}));
  const goals=createDevelopmentWorkbench(()=>dir,undefined,scope=>scope==='ws-1'?dir:'other');
  assert.equal(goals.desktopStatus('ws-1'),undefined);
  const sourceRoot=path.join(dir,'buildr'), desktop=path.join(dir,'buildr-desktop','.dev');
  mkdirSync(desktop,{recursive:true});
  writeFileSync(path.join(dir,'development-source.json'),JSON.stringify({channel:'development',schemaVersion:'buildr.development-source/v1',sourceRoot,workspaceRoot:dir}));
  writeFileSync(path.join(desktop,'inputs.json'),JSON.stringify({buildId:'v2'}));
  const report=(fields:object)=>writeFileSync(path.join(desktop,'running.json'),JSON.stringify({
    data:dir, pid:process.pid, generation:'new', buildId:'v2', ready:true,...fields,
  }));
  for(const fields of [{data:sourceRoot},{pid:-1},{generation:''}]) {
    report(fields);
    assert.equal(goals.desktopStatus('ws-1'),undefined);
  }
  report({generation:'old',buildId:'v1',deferred:'busy-or-unsaved'});
  const self=sampleJob();
  const outcome=buildBlockedOutcome({run:self.run!, summary:'刷新未验证',needsUser:false,
    resumeCondition:{kind:'desktop-ready',summary:'待新版加载'},
    watchContext:{goal:{id:self.goal,revision:1},progression:[],peers:[self],self,desktop:goals.desktopStatus('ws-1')}});
  const check=()=>detectResumeEvidence({...self,reviewBlocked:outcome},{
    goal:{id:self.goal,revision:1,status:'active'},peers:[self],progressionRevision:()=>0,
    getReceipt:()=>undefined,desktopStatus:()=>goals.desktopStatus('ws-1'),
  });
  assert.equal(check(),undefined);
  report({ready:false});
  assert.equal(check(),undefined);
  report({buildId:'v1'});
  assert.equal(check(),undefined);
  report({});
  assert.equal(goals.desktopStatus('unrelated'),undefined);
  assert.match(check()??'',/重新核对实际场景/);
});

test('新增分工只唤醒未覆盖的同目标整体核对，不扩大分项依赖', () => {
  const self = sampleJob(), peer = sampleJob({id:'added',run:'new',phase:'delivered'});
  const outcome = buildBlockedOutcome({run:self.run!,summary:'等待',at:100,needsUser:false,
    watchContext:{goal:{id:self.goal,revision:1},progression:[],peers:[self],self}});
  const check = (other=peer, at=101, blocked=outcome) => detectResumeEvidence({...self,reviewBlocked:blocked},{
    goal:{id:self.goal,revision:1,status:'active'},peers:[self,other],progressionRevision:()=>0,
    getReceipt:j=>sampleReceipt(j,{receivedAt:new Date(at).toISOString()}),
  });
  assert.match(check() ?? '', /新增分工/);
  assert.equal(check(peer,99),undefined);
  assert.equal(check({...peer,goal:'elsewhere'}),undefined);
  assert.equal(check({...peer,phase:'running'}),undefined);
  assert.equal(check(peer,101,{...outcome,assignmentOnly:true}),undefined);
  assert.equal(check(peer,101,{...outcome,run:'stale'}),undefined);
});

test('不可观察条件降级到明确补证路径；只允许宿主已注册且尚未满足的资源', () => {
  const self=sampleJob();
  const build=(key:string,ready=false)=>buildBlockedOutcome({run:self.run!,summary:'等待资源',needsUser:false,
    resumeCondition:{kind:'external-condition',signal:key,summary:'等待条件后自动恢复'},
    watchContext:{goal:{id:self.goal,revision:1},progression:[],peers:[self],self,
      signals:[{key:'sample',label:'样本可用',ready}]}});
  for(const blocked of [build('unregistered'),build('sample',true)]) {
    assert.match(blocked.resumeCondition!.summary,/任务详情重新复核/);
    assert.ok(!blocked.resumeCondition!.watches!.some(w=>w.kind==='signal'));
  }
  const job={...self,reviewBlocked:build('sample')};
  const check=(ready:boolean,scope=self.scope)=>detectResumeEvidence({...job,scope},{
    goal:{id:self.goal,revision:1,status:'active'},peers:[job],progressionRevision:()=>0,getReceipt:()=>undefined,
    signals:[{key:'sample',label:'样本可用',ready}]});
  assert.equal(check(false),undefined);
  assert.equal(check(true,'other'),undefined);
  assert.match(check(true)??'',/样本可用/);
});

test('恢复事件注册表隔离不可用来源，取消订阅后不再通知',async()=>{
  const {reviewSignals}=await import('../../src/modules/workbench/application/review-signals.ts');
  const signals=reviewSignals();
  const emit=signals.register('resource','可补验',(scope, user)=>scope==='ws' && user==='a' ? false : undefined);
  signals.register('offline','离线',()=>{throw Error('offline')});
  assert.deepEqual(signals.snapshot('ws','b'),[]);
  assert.deepEqual(signals.snapshot('ws','a'),[{key:'resource',label:'可补验',ready:false}]);
  const seen:string[]=[];
  const stop=signals.subscribe(key=>seen.push(key));
  emit();
  stop();
  emit();
  assert.deepEqual(seen,['resource']);
});

test('agent_process_switching (503) defers review silently, releases turn checkpoint, and resumes cleanly without blocking or overwriting progress', async (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'buildr-review-switching-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const wsId = '11111111-1111-4111-8111-111111111111';
  const goals = createDevelopmentWorkbench(
    () => dir,
    ({ workspaceId, taskId }) => ({ workspaceName: workspaceId, title: taskId, status: 'active' }),
    (ws) => ws,
    () => [{ id: wsId, name: '主空间' }],
    () => dir,
  );
  const created = goals.create({
    title: '验证后台换代复核恢复',
    expected: '执行完成后正常复核',
    status: 'active',
    workspaceIds: [wsId],
  });
  const seeded = goals.update(created.id, {
    expectedRevision: created.revision,
    progress: '原任务已完成，等待核对。',
  });

  const store = assistantStore(() => dir, 'execution', created.id);
  const eventId = 'msg-switch-origin';
  store.accept({
    id: eventId,
    text: '执行完成后正常复核',
    mode: 'auto' as const,
    scopes: [wsId],
    goal: created.id,
    goalRevision: seeded.revision,
    assistant: { model: 'm1', identity: 'id-1' },
    executor: { model: 'm1', identity: 'id-1', connection: 'conn-1' },
  }, undefined, () => {});
  const answerStore = assistantStore(() => dir, 'answer');
  const inbox = answerStore.inbox();
  answerStore.batch(inbox.stamp, inbox.events, true, () => [], {
    role: 'notice',
    goal: created.id,
    text: '已收到。',
  });

  const job = sampleJob({
    id: 'job-switch',
    version: 0,
    goal: created.id,
    scope: wsId,
    goalRevision: seeded.revision,
    sources: [eventId],
    phase: 'checking',
    conversation: 'conv-1',
    run: 'run-1',
    revision: 'rev-1',
  });
  store.save(job);
  store.collect(store.get('job-switch'), sampleReceipt(job));
  const initialVersion = store.get('job-switch').version;
  const initialMsgCount = store.view().messages.length;

  const switchingError = () => Object.assign(
    new Error('执行后台正在采用新版，本次新操作尚未受理。'),
    { code: 'agent_process_switching', status: 503 },
  );

  let mode: 'catalog-switching' | 'generate-switching' | 'answer-switching' | 'ok' = 'catalog-switching';
  let calls = 0;
  const port: AssistantPort = {
    catalog: async () => {
      if (mode === 'catalog-switching') throw switchingError();
      return {
        models: [{
          id: 'm1', modelId: 'm1', label: 'M1', accountId: 'acc', accountIdentity: 'id-1',
          accountLabel: 'ACC', provider: 'test', available: true, enabled: true, contextWindow: 128000, images: false,
        }] as any,
      };
    },
    connections: {
      list: async () => ({
        connections: [{
          id: 'conn-1', provider: 'test', label: 'Fixture', revision: '1', status: 'ready', models: [],
          enabled: true, configPath: 'fixture',
          capabilities: { text: true, restrictedSessions: { providers: ['test'], steer: false }, images: false, approval: false, questions: false, stop: false, resume: false, maxInputBytes: 128000 },
        }],
      }),
    },
    generate: async (input: any) => {
      calls++;
      if (mode === 'generate-switching') throw switchingError();
      if (input.prompt.includes('goal_report')) {
        if (mode === 'answer-switching') throw switchingError();
        return JSON.stringify({ text: '已核对完成，可以待交付。' });
      }
      if (input.prompt.includes('"source":"review_result"')) return '{"adopt":true}';
      return JSON.stringify({
        verdict: 'deliver',
        retention: 'ready',
        summary: '原任务已完成，复核通过。',
        missingRequired: [],
        coverage: [
          { key: 'expected', status: 'met', basis: '原任务已完成并有回执' },
          { key: eventId, status: 'met', basis: '按要求完成' },
        ],
      });
    },
    conversations: {
      read: async (scope: string, id: string) => ({
        id,
        workspaceId: scope,
        revision: 'rev-1',
        archived: false,
        run: { id: 'run-1', status: 'completed', accepted: true, tools: [] },
        requests: [],
        entries: [],
      }) as any,
    } as any,
  };
  const host = {
    store,
    goals,
    port,
    scopes: () => [wsId],
    names: () => ({ [wsId]: '主空间' }),
    descriptions: () => ({}),
  };

  // Hit 503 during catalog() 4 times (> 3 failure threshold)
  for (let i = 0; i < 4; i++) {
    await reviewGoal(host, store.get('job-switch'));
  }
  let after = store.get('job-switch');
  assert.equal(after.phase, 'checking');
  assert.equal(after.failures, 0);
  assert.equal(after.version, initialVersion);
  assert.equal(after.reviewBlocked, undefined);
  assert.equal(after.reviewInterrupted, undefined);
  assert.equal(goals.read(created.id).progress, '原任务已完成，等待核对。');
  assert.equal(store.view().messages.length, initialMsgCount);

  // Hit 503 during generate() after checkpointTurn.claim(): must release goal_turns row!
  mode = 'generate-switching';
  await reviewGoal(host, store.get('job-switch'));
  after = store.get('job-switch');
  assert.equal(after.phase, 'checking');
  assert.equal(after.failures, 0);
  assert.equal(after.version, initialVersion);
  assert.equal(after.reviewBlocked, undefined);
  assert.equal(after.reviewInterrupted, undefined);

  // Hit 503 during reply writer (goal_report)
  mode = 'answer-switching';
  await reviewGoal(host, store.get('job-switch'));
  after = store.get('job-switch');
  assert.equal(after.phase, 'checking');
  assert.equal(after.failures, 0);
  assert.equal(after.version, initialVersion);
  assert.equal(after.reviewBlocked, undefined);
  assert.equal(after.pendingReply, undefined);
  assert.equal(store.view().messages.length, initialMsgCount);

  // Once backend accepts again, review resumes and delivers cleanly (no 409 from stale goal_turns!)
  mode = 'ok';
  await reviewGoal(host, store.get('job-switch'));
  after = store.get('job-switch');
  assert.equal(after.phase, 'delivered');
  assert.equal(after.delivery, 'ready');
  assert.equal(after.reviewBlocked, undefined);
  assert.equal(after.reviewInterrupted, undefined);
  assert.equal(goals.read(created.id).delivery, 'ready');
});

test('incomplete review failure (409) marks reviewInterrupted incomplete without faking reviewBlocked or overwriting progress', async (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'buildr-review-incomplete-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const wsId = '11111111-1111-4111-8111-111111111111';
  const goals = createDevelopmentWorkbench(
    () => dir,
    ({ workspaceId, taskId }) => ({ workspaceName: workspaceId, title: taskId, status: 'active' }),
    (ws) => ws,
    () => [{ id: wsId, name: '主空间' }],
    () => dir,
  );
  const created = goals.create({
    title: '验证未完成复核不伪造已核对受阻',
    expected: '执行完成后复核',
    status: 'active',
    workspaceIds: [wsId],
  });
  const seeded = goals.update(created.id, {
    expectedRevision: created.revision,
    progress: '原目标进展应保持不变。',
  });
  const store = assistantStore(() => dir, 'execution', created.id);
  const eventId = 'msg-incomplete-origin';
  store.accept({
    id: eventId,
    text: '执行完成后复核',
    mode: 'auto' as const,
    scopes: [wsId],
    goal: created.id,
    goalRevision: seeded.revision,
    assistant: { model: 'm1', identity: 'id-1' },
    executor: { model: 'm1', identity: 'id-1', connection: 'conn-1' },
  }, undefined, () => {});
  const answerStore = assistantStore(() => dir, 'answer');
  const inbox = answerStore.inbox();
  answerStore.batch(inbox.stamp, inbox.events, true, () => [], {
    role: 'notice',
    goal: created.id,
    text: '已收到。',
  });
  const job = sampleJob({
    id: 'job-incomplete',
    version: 0,
    goal: created.id,
    scope: wsId,
    goalRevision: seeded.revision,
    sources: [eventId],
    phase: 'checking',
    conversation: 'conv-1',
    run: 'run-1',
    revision: 'rev-1',
  });
  store.save(job);
  store.collect(store.get('job-incomplete'), sampleReceipt(job));

  const port: AssistantPort = {
    catalog: async () => ({
      models: [{
        id: 'm1', modelId: 'm1', label: 'M1', accountId: 'acc', accountIdentity: 'id-1',
        accountLabel: 'ACC', provider: 'test', available: true, enabled: true, contextWindow: 128000, images: false,
      }] as any,
    }),
    connections: {
      list: async () => ({
        connections: [{
          id: 'conn-1', provider: 'test', label: 'Fixture', revision: '1', status: 'ready', models: [],
          enabled: true, configPath: 'fixture',
          capabilities: { text: true, restrictedSessions: { providers: ['test'], steer: false }, images: false, approval: false, questions: false, stop: false, resume: false, maxInputBytes: 128000 },
        }],
      }),
    },
    generate: async () => {
      throw Object.assign(new Error('未取得最终决定。'), { code: 'development_workbench_assistant_invalid', status: 409 });
    },
    conversations: {
      read: async (scope: string, id: string) => ({
        id,
        workspaceId: scope,
        revision: 'rev-1',
        archived: false,
        run: { id: 'run-1', status: 'completed', accepted: true, tools: [] },
        requests: [],
        entries: [],
      }) as any,
    } as any,
  };
  await reviewGoal({
    store,
    goals,
    port,
    scopes: () => [wsId],
    names: () => ({ [wsId]: '主空间' }),
    descriptions: () => ({}),
  }, store.get('job-incomplete'));

  const after = store.get('job-incomplete');
  assert.equal(after.phase, 'blocked');
  assert.equal(after.reviewInterrupted, true);
  assert.equal(after.reviewFailure, 'incomplete');
  assert.equal(after.reviewBlocked, undefined);
  assert.equal(goals.read(created.id).progress, '原目标进展应保持不变。');
  const note = store.view().messages.at(-1)!;
  assert.match(note.text, /复核未完成/);
  assert.doesNotMatch(note.text, /暂时无法整理答复/);
  assert.ok(store.receipt(after, 'run-1'));
});

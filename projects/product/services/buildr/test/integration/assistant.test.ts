import { EventEmitter, on } from 'node:events';
import { createBotV2 } from '../../src/modules/workbench/application/bot-v2.ts';
import register, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createDevelopmentWorkbench } from '../../src/modules/workbench/application/development-workbench.ts';
import { assistantStore } from '../../src/modules/workbench/persistence/assistant-store.ts';
import { developmentWorkbenchHttp } from '../../src/modules/workbench/interfaces/development-workbench.ts';
import { loadTaskCloseoutRules } from '../../src/modules/workbench/application/assistant-rules.ts';

function test(name: string, run: (t: TestContext) => void | Promise<void>) {
  register('V2 · '+name, {timeout:8000}, run);
}
function fixture(t: TestContext, resolve?: Parameters<typeof createDevelopmentWorkbench>[1]) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'assistant-test-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const scope = randomUUID(),
    other = randomUUID();
  const goals = createDevelopmentWorkbench(() => root, resolve);
  const assistant = { model: 'a::m', identity: 'identity' };
  const input = (text = '核对说明', scopes = [scope]) => ({
    text,
    scopes,
    id: randomUUID(),
    mode: 'auto' as const,
    assistant,
    executor: { ...assistant, connection: 'codex' },
  });
  const action = (space = scope) => ({
    kind: 'new',
    scope: space,
    title: '完善说明',
    expected: '核对结论',
    brief: '检查文档差异',
  });
  const views = new Map<string, any>();
  const calls: any[] = [],
    prompts: string[] = [];
  const controls: any = { actions: [action()], verdict: 'deliver' };
  const c = {
    async update(_:string,id:string,body:any){
      const v=views.get(id);
      assert.equal(v.revision,body.expectedRevision);
      if(body.hidden && controls.fail===id)throw new Error('lost');
      controls.onVisibility?.(body.hidden);
      Object.assign(v,{hidden:body.hidden,archived:body.archived,revision:randomUUID()});
      if (controls.afterVisibility) await controls.afterVisibility(v);
      if (!body.archived && controls.lostRestore) throw new Error('lost restore response');
      return structuredClone(v);
    },
    async addDraftImage(_: string, id: string, body: any) {
      controls.uploads.push({ ...body, draftId: id });
      const owned = controls.uploads.filter((u: any) => !u.draftId || u.draftId === id);
      return {
        revision: `r${owned.length + 1}`,
        images: owned.map((_: unknown, i: number) => ({ id: `img${i}` })),
      };
    },
    async addAttachment(_: string, id: string, body: any) {
      controls.uploads.push(body);
      return { revision: `next${controls.uploads.length}`, id: `added${controls.uploads.length}` };
    },
    async readDraft() {
      return { revision: 'r1', images: [] };
    },
    async startDraft(workspaceId: string, id: string, body: any) {
      calls.push(body);
      const conversation = {
        workspaceId,
        id,
        revision: randomUUID(),
        requests: [],
        entries: [{ sequence: 1, role: 'user', kind: 'message', text: body.text }],
        participants:[{id:'p',connectionId:body.connectionId}],
        run: { model:body.model, modelAccountId:body.modelAccountId, modelAccountIdentity:body.modelAccountIdentity,
          id: randomUUID(), permissionMode: body.permissionMode, participantId: 'p', generation: 'g', tools: [], status: 'running', accepted: true },
      };
      views.set(id, conversation);
      if (controls.lost) throw new Error('connection lost');
      return { conversation };
    },
    async lookupDraft(_: string, id: string) {
      return { found: views.has(id), conversation: views.get(id) };
    },
    async read(_: string, id: string) {
      return structuredClone(views.get(id));
    },
    async readRunFinalReply(_: string, id: string, runId: string) {
      controls.reads?.push(runId);
      controls.onRead?.();
      if (controls.outage > 0) {
        controls.outage--;
        throw new Error('temporarily unavailable');
      }
      return { runId, finalReply: controls.finals?.[runId] ?? '已核对，见文档第 3 节' };
    },
    async lookupRequest(_: string, id: string, request: string) {
      if (!controls.receipt || controls.receipt !== request) return { found: false };
      return { found: true, conversation: views.get(id) };
    },
    async send(_: string, id: string, body: any) {
      calls.push(body);
      const conversation = views.get(id);
      conversation.revision = randomUUID();
      conversation.participants = [{id:'p',connectionId:body.connectionId}];
      conversation.run = { ...conversation.run, model:body.model, modelAccountId:body.modelAccountId,
        modelAccountIdentity:body.modelAccountIdentity, id: randomUUID(), status: controls.continuing ? 'running' : 'completed' };
      if (controls.closeoutResult) controls.finals = { [conversation.run.id]: controls.closeoutResult };
      if (controls.lostSend) throw new Error('connection lost');
      return { conversation };
    },
    async supplement(_: string, id: string, body: any) {
      calls.push(body);
      return { conversation: views.get(id), delivery: 'accepted' };
    },
    async reply(_: string, id: string, req: string, answer: any) {
      calls.push({ id, req, answer });
      const view = views.get(id);
      view.requests = view.requests.filter((r: any) => r.id !== req);
      view.revision = randomUUID();
      return structuredClone(view);
    },
    async stopAll(_: string, id: string, body: any) {
      calls.push({ id, ...body });
      if (controls.lostStop) throw new Error('lost stop receipt');
    },
  };
  const port: any = {
    get subscribe() { return controls.subscribe; },
    conversations: c,
    connections: { list: async () => ({ connections: (controls.connections ?? [{id:'codex',enabled:true,configPath:'fixture',capabilities:{text:true}}]).map((c:any)=>({...c,
      capabilities:{images:true,...c.capabilities, restrictedSessions:{providers:c.id==='other'?[]:[controls.provider ?? 'fixture'],images:true,steer:false}}})) }) },
    catalog: async () => ({
      models: [
        {
          id: 'a::m',
          modelId: 'm',
          accountId: 'a',
          accountIdentity: 'identity',
          available: true,
          serviceTiers: controls.tiers,
          provider: controls.provider ?? 'fixture', sharing: controls.sharing,
          inference: controls.inference,
          contextWindow: controls.window,
          images: controls.images,
        },
        ...(controls.models ?? []),
      ],
    }),
    async generate({ restricted, agentId, harnessId, conversationId, prompt, promptCacheKey, imageDataUrls, serviceTier, reasoningEffort, onUsage }: any) {
      if (conversationId.startsWith('assistant:decision:') && prompt.startsWith('仅识别用户是否明确指定')) {
        controls.turnPrompts?.push(prompt);
        return JSON.stringify({useModel:controls.turnModel ?? null});
      }
      if (prompt.includes('"source":"review_result"')) return '{"adopt":true}';
      if (prompt.includes('"source":"receipt_route"')) return '{"review":true}';
      if (controls.usage) onUsage(controls.usage.shift());
      controls.efforts?.push([conversationId.split(':')[1], reasoningEffort]);
      controls.observeActivity?.();
      if (controls.generatedAgents) assert.equal(harnessId, agentId);
      controls.generatedAgents?.push(agentId);
      controls.generatedTiers?.push(serviceTier);
      controls.imagesSeen?.push(imageDataUrls);
      controls.keys?.push([conversationId, promptCacheKey]);
      if (restricted?.replay?.directory) controls.lastDirectory = restricted.replay.directory;
      prompts.push(prompt);
      if (controls.findGoal && !prompt.includes('"source":"goal_report"') && conversationId.includes(':answer:') && !prompt.includes('"lookupResults"')) {
        assert.match(prompt, /"lookup"/);
        return JSON.stringify({lookup:[{kind:'goals',query:controls.findGoal}]});
      }
      if (controls.beforeGeneration) await controls.beforeGeneration(prompt);
      if (conversationId.includes(':answer:')) {
        if (prompt.includes('刚才对这条用户消息的调度未能继续')) {
          const data = JSON.parse(prompt.split('\n').at(-1)!);
          return controls.explanation ?? `三次未派发：${data.reason}`;
        }
        if (prompt.includes('"source":"goal_report"')) {
          const data = JSON.parse(prompt.split('\n').at(-1)!);
          controls.onReport?.(data);
          if (controls.write) return controls.write(data);
          if (data.mode === 'incremental') return JSON.stringify({
            text: [...data.tasks.map((j: any) => j.receipt.final), data.correction ?? data.update].filter(Boolean).join('\n\n'),
            items: data.tasks.map((j: any) => ({ task: j.task, anchor: j.receipt.final, text: j.receipt.final })),
            conclusion: data.correction ?? data.update,
          });
          return controls.report ?? data.actionResult?.reason ?? data.facts;
        }
        if (controls.operation) return JSON.stringify({text:'我会核对。',needsDecision:true,operation:controls.operation});
        return controls.chat ?? '我来核对范围。';
      }
      if (conversationId.includes(':decision:') && !prompt.includes('\"source\":\"goal_review\"')) {
        controls.interrupt?.();
        if (controls.decide) return JSON.stringify(controls.decide(JSON.parse(prompt.split('\n').at(-1)!)));
        if (controls.closeDiscussion) {
          const data = JSON.parse(prompt.split('\n').at(-1)!);
          assert.match(prompt, /本轮只核对结束深度讨论/);
          return JSON.stringify({closeDiscussion:controls.closeDiscussion === true ? data.discussions[0].id : controls.closeDiscussion});
        }
        const state = controls.state ?? (() => {
          const data = JSON.parse(prompt.split('\n').at(-1)!);
          const acted = new Set<string>();
          for (const item of controls.actions ?? []) if (item?.goal) acted.add(item.goal);
          for (const item of controls.actions ?? []) if (!item?.goal && data.selectedGoal) acted.add(data.selectedGoal);
          if (controls.owner) acted.add(controls.owner);
          if (controls.lifecycle?.goal) acted.add(controls.lifecycle.goal);
          for (const item of controls.lifecycles ?? []) if (item?.goal) acted.add(item.goal);
          return (data.goals ?? []).map((g: any) => ({
            goal: g.id, revision: g.revision, next: acted.has(g.id) ? 'active' : g.state,
          }));
        })();
        return JSON.stringify({
          state,
          answerOnly: controls.answerOnly,
          interactionGoal: controls.interactionGoal,
          control: controls.control,
          restore: controls.restore,
          lifecycle:controls.lifecycle,
          lifecycles:controls.lifecycles,
          question: controls.question,
          actions: controls.actions,
          instructionIds: controls.ids,
          instructionGoal: controls.owner,
          holdTasks: controls.hold,
        });
      }
      if (prompt.includes('"actionResult":')) return JSON.stringify({ verdict: 'wait', summary: '需要核对原授权。' });
      controls.onReview?.();
      const review = JSON.parse(prompt.split('\n').at(-1)!);
      return JSON.stringify({
        coverage: controls.coverage ? controls.coverage(review) : review.coverageKeys?.map(
          (key: string) => ({ key, status: 'met', basis: '已核对交付结果' }),
        ),
        // Legacy scenarios explicitly request preview; archive scenarios model a
        // user-bound request followed by an independent safety review.
        ...(!review.lifecycle && (controls.review?.verdict ?? controls.verdict) === 'deliver' && !controls.defaultDelivery
          ? {retention:'acceptance'} : {}),
        archiveMessageId: (controls.review?.verdict ?? controls.verdict) === 'archive' ? review.original.at(-1)?.id : undefined,
        verdict: controls.verdict,
        summary: controls.summary ?? '第 3 节有依据。',
        safe: true,
        brief: '补查原要求',
        ...controls.review,
        ...(review.lifecycle && (controls.review?.verdict ?? controls.verdict) === 'archive' ? {verdict:'deliver'} : {}),
      });
    },
  };
  const instance=randomUUID();
  const create = createBotV2.bind(undefined,instance);
  const open = () =>
    create(
      () => root,
      goals,
      () => [scope, other],
      async () => port,
      () => controls.names ?? { [scope]: 'Cindy', [other]: 'Buddy Cindy' },
    );
  const app = open();
  async function steps(n: number) {
    for (let i = 0; i < n; i++) await app.step();
    assert.equal(app.view().issue, '');
  }
  return { app, root, goals, input, action, scope, other, views, calls, prompts, controls, steps, open };
}
for (const decisionEffort of [undefined, 'medium']) {
  test(`主聊推理分工：${decisionEffort ?? '跟随答复'}，重开后复核和汇报沿用快照`, async t => {
    const {app, input, controls, calls, views, open} = fixture(t);
    controls.tiers = [{id:'default', reasoningEfforts:['low','medium','high'].map(id => ({id,label:id}))}];
    controls.efforts = [];
    const req = input();
    app.accept({...req, assistant:{...req.assistant, serviceTier:'default', effort:'low', decisionEffort},
      executor:{...req.executor, serviceTier:'default', effort:'high'}});
    app.stop();
    const restored = open();
    t.after(() => restored.stop());
    await restored.step();
    await restored.step();
    const decision = decisionEffort || 'low';
    assert.deepEqual(controls.efforts, [['answer','low'],['decision',decision]]);
    assert.equal(calls[0].reasoningEffort,'high');
    const view = [...views.values()][0];
    view.run.status = 'completed';
    view.revision = randomUUID();
    for (let i=0;i<5;i++) await restored.step();
    assert.deepEqual(controls.efforts.slice(2), [['decision',decision],['answer','low']]);
  });
}
test('主聊生成和任务派发使用各自选择的服务档位', async (t) => {
  const { app, input, controls, calls, steps } = fixture(t);
  controls.tiers = [{ id: 'default', label: '标准' }, { id: 'priority', label: '快速' }];
  controls.connections = [{ id: 'dsh', enabled: true, configPath: 'fixture', capabilities: { text: true } }];
  controls.generatedAgents = [];
  controls.generatedTiers = [];
  const req = input();
  app.accept({
    ...req,
    assistant: { ...req.assistant, connection: 'dsh', serviceTier: 'priority' },
    executor: { ...req.executor, serviceTier: 'default' },
  });
  await steps(2);
  assert.deepEqual([...new Set(controls.generatedTiers)], ['priority']);
  assert.deepEqual([...new Set(controls.generatedAgents)], ['dsh']);
  assert.equal(calls[0].connectionId, 'codex');
  assert.equal(calls[0].serviceTier, 'default');
});
for (const tier of ['priority', 'default']) {
  test(`任务 ${tier} 独立派发，修改偏好后原任务仍按快照续办`, async (t) => {
    const { app, input, controls, calls, steps, views, action, goals } = fixture(t);
    const other = tier === 'priority' ? 'default' : 'priority';
    controls.tiers = [{ id: 'default', label: '标准' }, { id: 'priority', label: '快速' }];
    controls.generatedTiers = [];
    const req = input();
    const assistant = { ...req.assistant, serviceTier: other };
    app.accept({ ...req, assistant, executor: { ...req.executor, serviceTier: tier } });
    await steps(2);
    const [job] = app.view().jobs;
    assert.equal(job.serviceTier, tier);
    assert.equal(calls[0].serviceTier, tier);
    const view = views.get(job.conversation!);
    view.run.status = 'completed';
    view.revision = randomUUID();
    await steps(5);
    controls.actions = [{ ...action(), kind: 'continue', goal: job.goal, task: job.id }];
    app.accept({ ...input('继续核对'), assistant, executor: { ...req.executor, serviceTier: other },
      task: job.id, goal: job.goal, goalRevision: goals.read(job.goal).revision });
    await steps(2);
    assert.equal(calls[1]?.serviceTier, tier);
    assert.deepEqual([...new Set(controls.generatedTiers)], [other]);
  });
}
test('同一目标跨空间：稳定收件、独立对话、直接续办和原始要求', async (t) => {
  const { app, scope, other, controls, action, input, steps, calls, goals } = fixture(t);
  controls.actions = [action(), action(other)];
  const req = input('在这两个空间分别检查', [scope, other]);
  app.accept(req);
  app.accept(req);
  assert.throws(() => app.accept({ ...req, text: '伪造更改' }), /不同内容/);
  await steps(2);
  const [a, b] = app.view().jobs;
  assert.equal(calls.length, 2, JSON.stringify(app.view()));
  assert.equal(a.goal, b.goal);
  assert.notEqual(a.conversation, b.conversation);
  assert.deepEqual(goals.read(a.goal).workspaceIds, [scope, other]);
  assert.equal(calls[0].permissionMode, 'full-access');
  assert.match(calls[0].text, /分别检查/);
  controls.actions = [{ ...action(), kind: 'continue', goal: a.goal, task: a.id }];
  app.accept({ ...input('补充要求'), goal: a.goal, goalRevision: goals.read(a.goal).revision, task: a.id });
  await steps(2);
  assert.equal(app.view().jobs.length, 2);
  assert.equal(calls[2]?.permissionMode, undefined);
  assert.equal(calls[2]?.sameRunOnly, true, JSON.stringify(app.view()));
  assert.equal(app.view().jobs[0].conversation, a.conversation);
  const renamed = goals.update(a.goal, { expectedRevision: goals.read(a.goal).revision, title: '两个空间的检查结果' });
  // Even a history page with no messages must identify each job's current goal.
  assert.deepEqual(app.view(1).jobs.map(j => [j.id, j.goal, j.goalTitle]), [
    [a.id, a.goal, renamed.title], [b.id, a.goal, renamed.title],
  ]);
});
test('助手界面：一个目标并行修改和只读评估，建议先报，占位提示与设计追问各续原任务', async t => {
  const { app, input, action, controls, steps, prompts, calls, views, goals } = fixture(t);
  const ask = (text: string) => ({ ...input(text, []), routing: 'task' as const });
  const request = ask('移除助手右栏放大工作区，更换深度讨论图标，精简模型和 Harness 信息。另请评估归档说明放哪、缓存命中率和上下文用量如何区分，只给建议和理由。');
  const goal = { ...action(), title: '优化助手界面', expected: request.text };
  const edit = { ...goal, taskTitle: '修改助手界面', brief: '移除放大，换讨论图标，精简模型和 Harness 信息' };
  const assess = { ...goal, kind: 'review', taskTitle: '评估信息展示', brief: '只读评估归档说明位置与两项用量的展示，给出建议及理由' };
  // The model is external. Check the actual decision instructions independently of the replayed actions.
  const checkPlan = (prompt: string) => {
    assert.match(prompt, /内部分析随实施.*调查结论.*专业判断.*设计建议.*独立成果/);
    assert.match(prompt, /依赖.*自主选择合办、并行或接续/);
    assert.match(prompt, /用户指定的独立验证必须另派/);
    assert.doesNotMatch(prompt, /优先分两项/);
    assert.doesNotMatch(prompt, /独立耗时宜并行|紧密相关的工作合办/);
  };
  controls.actions = [edit, assess];
  controls.ids = [request.id];
  app.accept(request);
  await steps(2);
  const initial = prompts.find(p => p.includes('standalone'))!;
  checkPlan(initial);
  assert.match(initial, /taskTitle/);
  const jobs = app.view().jobs;
  assert.equal(jobs.length, 2);
  const implementation = jobs.find(j => !j.review)!;
  const advice = jobs.find(j => j.review)!;
  assert.equal(implementation.goal, advice.goal);
  assert.notEqual(implementation.conversation, advice.conversation);
  assert.ok(jobs.every(j => j.phase === 'running'));
  const current = () => goals.read(implementation.goal);
  const editing = views.get(implementation.conversation!);
  const advising = views.get(advice.conversation!);
  assert.match(editing.entries[0].text, /仅执行本轮分工/);
  assert.match(advising.entries[0].text, /只读检查，不改动成果/);

  const recommendation = '归档说明放在归档入口旁，命中率用百分比、上下文用进度条，避免混淆。';
  controls.finals = { [advice.run!]: recommendation };
  controls.report = recommendation;
  advising.run.status = 'completed';
  await steps(4);
  const partial = prompts.find(p => p.includes('"source":"goal_review"'))!;
  assert.match(partial, /独立.*结论.*理由.*不等/);
  assert.equal(JSON.parse(partial.split('\n').at(-1)!).focus, advice.id);
  assert.equal(app.view().messages.at(-1)?.text, recommendation);
  assert.equal(current().status, 'active');
  assert.ok(!current().attention);
  assert.equal(editing.run.status, 'running');

  const supplement = async (task: string, brief: string) => {
    const next = { ...ask(brief), goal: current().id, goalRevision: current().revision };
    controls.ids = [next.id];
    controls.actions = [{ ...goal, kind: 'continue', goal: next.goal, task, brief }];
    app.accept(next);
    await steps(2);
  };
  await supplement(implementation.id, '调淡占位提示并优化文案');
  const full = prompts.findLast(p => p.includes('onlyContinue'))!;
  checkPlan(full);
  assert.match(full, /补充修改优先续办对应实施任务.*追问评估优先续办对应只读任务/);
  assert.match(full, /明确授权实施.*当前修改.*并发写入/);
  const { tasks } = JSON.parse(full.split('\n').at(-1)!);
  assert.equal(tasks.find((j: any) => j.id === advice.id).review, true);
  assert.equal(tasks.find((j: any) => j.id === implementation.id).assignment, edit.brief);
  assert.equal(calls[2].runId, implementation.run);
  assert.equal(calls[2].sameRunOnly, true);
  assert.match(calls[2].text, /调淡占位提示/);
  assert.equal(advising.run.id, advice.run);
  controls.continuing = true;
  await supplement(advice.id, '再评估窄屏下为什么适合进度条，不修改');
  assert.notEqual(advising.run.id, advice.run);
  assert.match(calls[3].text, /只读检查，不改动成果/);
  assert.equal(editing.run.id, implementation.run);
  assert.equal(calls.length, 4);
  assert.equal(app.view().jobs.length, 2);

  const followUp = advising.run.id;
  await supplement(implementation.id, '采纳用量建议，按百分比和进度条修改输入框');
  assert.equal(calls[4].runId, implementation.run);
  assert.equal(advising.run.id, followUp);
  assert.equal(app.view().jobs.length, 2);
  controls.finals[advising.run.id] = '窄屏进度条可以直观表达剩余空间。';
  controls.finals[editing.run.id] = '界面、占位提示和两项用量已修改并验证。';
  editing.run.status = advising.run.status = 'completed';
  await steps(6);
  const whole = JSON.parse(prompts.findLast(p => p.includes('"source":"goal_review"'))!.split('\n').at(-1)!);
  assert.equal(whole.focus, undefined);
  assert.deepEqual(new Set(whole.tasks.map((j: any) => j.task)), new Set([implementation.id, advice.id]));
  assert.equal(whole.previousReceipts.find((r: any) => r.run === advice.run)?.feedback, recommendation);
  assert.equal(current().attention?.kind, 'acceptance');
});
test('同一目标补充要求：续办调查与同步，另派一个任务合办两处小修复', async (t) => {
  const { app, input, controls, steps, calls, action, goals, prompts } = fixture(t);
  controls.actions = [{ ...action(), title: '竞拍异常', brief: '排查接口' }];
  app.accept(input('排查竞拍接口'));
  await steps(2);
  const [prior] = app.view().jobs;
  const goal = prior.goal;
  const investigation = '继续调查接口并修复同步，依赖接口时等上线再验证';
  const fixes = '合办出价高亮和独立投标适配';
  controls.actions = [
    { ...action(), goal, kind: 'continue', task: prior.id, brief: investigation },
    { ...action(), goal, taskTitle: '竞拍展示修复', brief: fixes },
  ];
  prompts.length = 0;
  app.accept({ ...input('继续排查接口，修复同步并按依赖验证，同时修好高亮和独立投标'),
    goal, goalRevision: goals.read(goal).revision });
  await steps(3);
  const plans = prompts.filter(p => p.includes('并行收益'));
  assert.equal(plans.length, 1);
  assert.match(plans[0], /actions.*依赖.*耗时.*续办和新建/s);
  assert.match(plans[0], /分工和预期保留用户明确要求，不自定方案、验证清单或验收条件/);
  assert.doesNotMatch(plans[0], /复杂条件和验证用/);
  const jobs = app.view().jobs;
  assert.equal(jobs.length, 2);
  assert.ok(jobs.every(job => job.goal === goal && job.scope === prior.scope));
  assert.equal(jobs.find(job => job.id === prior.id)?.conversation, prior.conversation);
  assert.notEqual(jobs.find(job => job.id !== prior.id)?.conversation, prior.conversation);
  assert.equal(calls.length, 3);
  assert.ok(calls.slice(1).find(call => call.sameRunOnly)?.text.includes(investigation));
  assert.match(calls.slice(1).find(call => call.sameRunOnly)!.text, /仅执行本轮分工/);
  assert.match(calls.slice(1).find(call => call.sameRunOnly)!.text, /### 用户原话\n继续排查接口，修复同步并按依赖验证/);
  assert.ok(calls.slice(1).find(call => !call.sameRunOnly)?.text.includes(fixes));
});
test('越界决定三次失败不派发', async (t) => {
  const { app, input, controls, steps, calls, action, other } = fixture(t);
  controls.actions = [action(other)];
  app.accept(input());
  await steps(4);
  assert.equal(app.view().jobs.length, 0);
  assert.equal(calls.length, 0);
  assert.match(app.view().messages.at(-1)!.text, /三次.*工作空间/);
  assert.equal(app.view().pending, 0);
});
test('首次提交回执丢失后重启按原请求对账，结果只交付一次', async (t) => {
  const { app, open, controls, steps, calls, input, views } = fixture(t);
  controls.lost = true;
  app.accept(input());
  await steps(2);
  assert.equal(app.view().jobs[0].phase, 'unknown');
  assert.equal(app.view().messages.at(-1)!.visible, true);
  const recovered = open();
  await recovered.step();
  const job = recovered.view().jobs[0];
  const view = views.get(job.conversation!);
  view.run.status = 'completed';
  view.revision = randomUUID();
  for (let i = 0; i < 6; i++) await recovered.step();
  assert.equal(recovered.view().jobs[0].phase, 'delivered');
  assert.equal(calls.length, 1);
  assert.equal(recovered.view().messages.filter((e) => e.text === '第 3 节有依据。').length, 1);
});
test('主聊按任务原位记录决策，换题失效，跨入口仅以接受的回执为准', async t => {
  const {app, scope, other, controls, action, input, steps, calls, views, open} = fixture(t);
  controls.actions = [action(), action(other)];
  app.accept(input('分别检查', [scope,other]));
  await steps(2);
  assert.match(calls[0].text,/决策背景：.*进展.*风险/);
  const before = app.view().messages.length;
  for (const v of views.values()) {
    const identity = {runId:v.run.id, participantId:'p', generation:'g'};
    v.requests = [{...identity,id:'same',kind:'question',title:'发布吗？',description:'发布后外部可见',workspaceId:v.workspaceId,conversationId:v.id}];
    const message = {...identity,role:'assistant',kind:'message',sequence:2,text:'决策背景：已检查'+v.workspaceId};
    v.entries.push(message,{...message,sequence:3,thinking:true,text:'决策背景：私有'},
      {...message,sequence:4,runId:'other',text:'决策背景：旧轮'});
    v.revision = randomUUID();
  }
  await steps(3);
  const [a,b] = app.view().jobs;
  for (const job of [a,b]) {
    assert.equal(job.questionTask,'完善说明');
    assert.equal(job.requests.length,1);
    assert.equal(job.requests[0].progress,'决策背景：已检查'+job.scope);
  }
  assert.equal(app.view().messages.length,before+2);
  const initial = app.view().messages.find(m => m.task === b.id && m.decision)!;
  assert.equal(initial.decision?.status,'pending');
  assert.equal(initial.visible,false);
  const v = views.get(a.conversation!);
  v.requests[0] = {...v.requests[0],id:'new',title:'改为内部发布？',description:''};
  v.revision = randomUUID();
  await assert.rejects(app.control({action:'reply',id:a.id,version:a.version,request:'same',answer:'旧'}),/已变化/);
  await steps(2);
  const updated = app.view().jobs.find(j => j.id === a.id)!;
  assert.equal(updated.requests[0].progress,undefined);
  await app.control({action:'reply',id:a.id,version:updated.version,request:'new',answer:'否'});
  assert.equal(calls.at(-1).id,a.conversation);
  assert.equal(app.view().jobs.find(j => j.id === a.id)!.requests.length,0);
  assert.deepEqual(app.view().jobs.find(j => j.id === b.id)!.requests,b.requests);
  const expired = app.view().messages.find(m => m.task === a.id && m.decision?.request.id === 'same')!;
  assert.equal(expired.decision?.status,'expired');
  assert.equal(expired.visible,true);
  const peer = views.get(b.conversation!);
  const reply = {id:'reply-same',role:'user',kind:'notice',sequence:5,runId:peer.run.id,participantId:'p',
    status:'unknown',createdAt:'2026-01-01T12:00:00Z',text:JSON.stringify({请求标识:'same',授权性质:'用户答复',回答:'仅内部'})};
  peer.entries.push(reply);
  peer.requests = [];
  peer.revision = randomUUID();
  await steps(2);
  assert.equal(app.view().messages.find(m => m.id === initial.id)?.decision?.status,'unknown');
  assert.equal(app.view().messages.find(m => m.id === initial.id)?.visible,false);
  reply.status = 'accepted'; peer.revision = randomUUID();
  await steps(2);
  const reopened = open().view().messages;
  const saved = reopened.find(m => m.id === initial.id)!;
  assert.equal(saved.seq,initial.seq);
  assert.equal(saved.decision?.answer,'仅内部');
  assert.equal(saved.decision?.answeredAt,reply.createdAt);
  assert.equal(saved.decision?.status,'answered');
  assert.equal(saved.visible,false);
  const confirmed = reopened.find(m => m.id === `confirm:${initial.id}`)!;
  assert.ok(confirmed);
  assert.ok(confirmed.seq > initial.seq);
  assert.equal(confirmed.role,'notice');
  assert.equal(confirmed.visible,true);
  assert.equal(confirmed.confirmation,true);
  assert.equal(confirmed.decision?.status,'answered');
  assert.equal(confirmed.decision?.answer,'仅内部');
  assert.equal(confirmed.decision?.answeredAt,reply.createdAt);
  assert.equal(reopened.at(-1)?.id, confirmed.id);
  assert.equal(reopened.length,before+4);
  await steps(2);
  assert.equal(open().view().messages.filter(m => m.id === `confirm:${initial.id}`).length,1);
});
test('审批仅允许原卡片，等待不扣次数，过期不答复', async (t) => {
  const { app, steps, calls, input, views } = fixture(t);
  app.accept(input());
  await steps(2);
  const view = [...views.values()][0];
  view.requests = [
    {
      id: 'q',
      kind: 'approval',
      title: '是否执行？',
      conversationId: view.id,
      workspaceId: view.workspaceId,
      participantId: 'p',
      generation: 'g',
      runId: view.run.id,
    },
  ];
  view.revision = randomUUID();
  await steps(4);
  const job = app.view().jobs[0];
  assert.equal(job.attempts, 0);
  assert.equal(job.phase, 'waiting');
  const reply = { action: 'reply' as const, id: job.id, version: job.version, request: 'q', answer: 'deny' };
  await app.control(reply);
  assert.equal(calls[1].answer.runId, view.run.id);
  view.revision = randomUUID();
  await assert.rejects(app.control(reply), /已变化/);
  assert.equal(calls.length, 2);
});
test('目标跟进阻止相同依据下重复补办，用户验收状态不由交付推断', async (t) => {
  const { app, input, steps, calls, controls, views, goals } = fixture(t);
  controls.verdict = 'follow';
  app.accept(input());
  await steps(2);
  const view = [...views.values()][0];
  view.run.status = 'completed';
  view.revision = randomUUID();
  await steps(14);
  const job = app.view().jobs[0];
  assert.equal(calls.length, 2);
  assert.deepEqual(calls.map(call => call.permissionMode), ['full-access', 'full-access']);
  assert.match(calls[0]!.text, /加载该工作空间的规则、技能等上下文，起始目录不是文件操作边界/);
  assert.match(calls[0]!.text, /其他工作空间的查看、调查、分析、总结或修改必须分别交给对应现场任务/);
  assert.doesNotMatch(calls[0]!.text, /仅在当前工作空间|仅做本空间|仅限当前空间/);
  for (const call of calls.slice(1)) {
    assert.doesNotMatch(call.text, /加载该工作空间的规则、技能等上下文/);
    assert.doesNotMatch(call.text, /仅在当前工作空间|仅做本空间|仅限当前空间/);
  }
  assert.equal(job.attempts, 1);
  assert.equal(goals.read(job.goal).status, 'active');
  assert.match(job.detail!, /相同证据/);
});
for (const mode of ['default', undefined]) {
  test(`已有任务续办保留明确权限，缺失使用完全访问：${mode ?? '旧记录'}`, async (t) => {
    const { app, input, steps, calls, controls, views } = fixture(t);
    controls.verdict = 'follow';
    app.accept(input());
    await steps(2);
    const view = [...views.values()][0];
    // Distinct follow-ups exercise permission inheritance through both sends.
    let turn = 0;
    controls.onReview = () => {
      turn++;
      controls.review = turn <= 2 ? {brief:'补查第'+turn+'项'} : {verdict:'wait'};
    };
    view.run.permissionMode = mode;
    view.run.status = 'completed';
    view.revision = randomUUID();
    await steps(14);
    assert.deepEqual(calls.map(call => call.permissionMode), ['full-access', mode ?? 'full-access', mode ?? 'full-access']);
  });
}

test('独占模型不能退回带工具的主聊；HTTP 写权限与普通阅读分离', async (t) => {
  const { app, input, steps, goals, controls, calls, prompts } = fixture(t);
  controls.inference = 'none';
  const http = developmentWorkbenchHttp(goals, undefined, app);
  const request = {
    pathname: '/api/v1/development-workbench/assistant/messages',
    request: { method: 'POST' },
    readJsonBody: async () => input(),
  };
  await assert.rejects(
    http.handleTopLevel({
      ...request,
      authorizeWrite() {
        throw Error('denied');
      },
    }),
    /denied/,
  );
  assert.equal(app.view().pending, 0);
  await http.handleTopLevel({ ...request, authorizeWrite() {} });
  await steps(2);
  assert.equal(calls.length + prompts.length, 0);
  assert.match(app.view().messages.at(-1)!.text, /无工具/);
});
test('执行绑定唯一；重复关联时事务回退', async (t) => {
  const { app, root, input, steps } = fixture(t);
  app.accept(input());
  await steps(2);
  const db = assistantStore(() => root);
  assert.throws(() => db.save({ ...db.jobs()[0], id: randomUUID(), version: 0 }), /UNIQUE/);
  assert.equal(db.jobs().length, 1);
});
test('派发前更正旧要求，无执行副作用；普通讨论不交给执行器', async (t) => {
  const { app, steps, input, calls } = fixture(t);
  app.accept(input());
  await steps(1);
  app.accept({ ...input('撤回，只讨论'), mode: 'chat' });
  await steps(3);
  assert.equal(calls.length, 0);
  assert.equal(app.view().jobs[0].phase, 'blocked');
});
test('九条短消息跨计算批次保留；最近背景不按三十条截断', async (t) => {
  const { app, steps, input, prompts } = fixture(t);
  for (let i = 0; i < 41; i++) app.accept({ ...input(`意见 ${i}`), mode: 'chat' });
  await steps(6);
  assert.equal(app.view().pending, 0);
  assert.equal(prompts.length, 6);
  assert.match(prompts.at(-1)!, /意见 0"/);
  assert.ok(prompts.at(-1)!.includes('意见 40'));
});
test('独立复核使用另一条对话；后续切换主聊不会改写原执行', async (t) => {
  const { app, input, steps, controls, action, goals } = fixture(t);
  app.accept(input());
  await steps(2);
  const first = app.view().jobs[0];
  controls.actions = [{ ...action(), kind: 'review', goal: first.goal }];
  app.accept({ ...input('另行复核'), mode: 'review', goal: first.goal, goalRevision: goals.read(first.goal).revision });
  await steps(2);
  const [a, b] = app.view().jobs;
  assert.equal(a.conversation, first.conversation);
  assert.notEqual(a.conversation, b.conversation);
  assert.equal(b.review, true);
});
test('暂停不停止原对话，取消只请求一次，必须观察原轮结束后才能归档', async (t) => {
  const { app, input, steps, calls, views, goals } = fixture(t);
  app.accept(input());
  await steps(2);
  const control = (action: 'pause' | 'resume' | 'cancel' | 'archive') => {
    const { id, version } = app.view().jobs[0];
    return app.control({ action, id, version });
  };
  await control('pause');
  await steps(2);
  assert.equal(calls.length, 1);
  await control('resume');
  await steps(1);
  await assert.rejects(control('archive'), /在途/);
  await control('cancel');
  await assert.rejects(control('cancel'), /待核对/);
  await steps(2);
  assert.equal(calls.length, 2);
  assert.ok(app.view().jobs[0].stopping);
  const v = [...views.values()][0];
  v.run.status = 'stopped';
  v.revision = randomUUID();
  await steps(1);
  // A stop receipt may settle after the last poll. New activity still blocks archival.
  v.revision = randomUUID();
  const original = v.run.id;
  v.run.id = randomUUID();
  await assert.rejects(control('archive'), /原对话已变化/);
  v.run.id = original;
  v.entries.push({ sequence: 2, kind: 'message', role: 'user', text: '还有补充' });
  await assert.rejects(control('archive'), /原对话已变化/);
  v.entries.pop();
  await control('archive');
  const job = app.view().jobs[0];
  assert.ok(job.cancelled && job.archived && job.conversation);
  assert.equal(goals.read(job.goal).status, 'active');
});
test('静置不复核也不归档，不以执行结束代替验收', async (t) => {
  const { app, input, steps, views, goals, controls } = fixture(t);
  controls.review = { retention: 'idle' };
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  app.accept(input());
  await steps(2);
  const view = [...views.values()][0];
  view.run.status = 'completed';
  view.revision = randomUUID();
  await steps(4);
  const job = app.view().jobs[0];
  assert.equal(goals.read(job.goal).delivery, 'idle');
  assert.equal(goals.read(job.goal).status, 'active');
  t.mock.timers.tick(86400001);
  await steps(2);
  assert.ok(!app.view().jobs[0].idleReview);
  assert.equal(views.size, 1);
  assert.equal(app.view().messages.filter((m) => m.text.includes('静置')).length, 0);
});
test('直接介入要求回流，正式任务绑定与工具变化不启动静置复核', async (t) => {
  const { app, input, steps, views, prompts, scope, controls } = fixture(t);
  controls.review = {retention:'idle'};
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  app.accept(input());
  await steps(2);
  const v = [...views.values()][0];
  v.entries.push({ kind: 'message', role: 'user', text: '保留历史', sequence: 2 }, { kind: 'tool', sequence: 3 });
  v.taskLinks = [{ workspaceId: scope, taskId: 'proof' }];
  v.revision = randomUUID();
  v.run.status = 'completed';
  await steps(4);
  assert.match(prompts.findLast(p=>p.includes('"source":"goal_review"'))!, /保留历史/);
  assert.deepEqual(app.view().jobs[0].links, v.taskLinks);
  t.mock.timers.tick(86400001);
  await steps(1);
  assert.ok(!app.view().jobs[0].idleReview);
});
test('自动收尾三次失败后停止，不能重复送达或冲掉目标状态', async (t) => {
  const { app, input, steps, views, goals } = fixture(t);
  app.accept(input());
  await steps(2);
  const v = [...views.values()][0];
  v.run.status = 'completed';
  v.revision = randomUUID();
  let count = 0;
  goals.update = () => {
    count++;
    throw Error('write failed');
  };
  await steps(9);
  assert.equal(count, 3);
  assert.match(app.view().messages.at(-1)!.text, /三次收尾/);
  assert.equal(app.view().messages.at(-1)!.visible, true);
  assert.equal(app.view().jobs[0].phase, 'delivered');
});

test('真实 Harness 无工具网关、首发草稿与附件回执贯通，不连接外部账号', async (t) => {
  const { createAgentService } = await import('@buildr-ai/buildr-harness');
  const { fake, connected } = await import('../../../buildr-harness/test/support/conversations-fixture.ts');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'assistant-harness-'));
  const ex = fake('codex', { images: true }),
    scope = randomUUID(),
    roles = new Set<string>();
  const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNgaGAAAAEEAIFw9selAAAAAElFTkSuQmCC';
  Object.assign(ex.executor.descriptor.capabilities, { permissionModes: ['default', 'full-access'],restrictedSessions:{providers:['fixture'],images:true,steer:false} });
  const open = ex.executor.open.bind(ex.executor);
  ex.executor.open = async options => {
    const runtime = await open(options);
    const gateway = options.gateway;
    if (gateway?.restrictedGeneration) runtime.restrictedTurn = async turn => {
      const role = JSON.parse(turn.key)[2];
      const response = await fetch(gateway.baseUrl+'/responses',{method:'POST',
        headers:{authorization:'Bearer '+gateway.apiKey,'content-type':'application/json'},
        body:JSON.stringify({model:turn.model,stream:true,input:[{role:'user',content:[
          {type:'input_text',text:role+' '+turn.prompt},
          ...(turn.images??[]).map(image_url=>({type:'input_image',image_url})),
        ]}]})});
      const stream = await response.text();
      assert.equal(response.status,200,stream);
      return JSON.parse(stream.split('data: ')[1]!).response.output[0].content[0].text;
    };
    return runtime;
  };
  let receivedImages = 0;
  const multiRoles: string[] = [];
  const service = createAgentService({
    dataRoot: path.join(root, 'profile'),
    executors: [ex.executor],
    resolveWorkspace(id) {
      assert.equal(id, scope);
      return { rootPath: root };
    },
    assertTask() {
      throw Error('no formal task needed');
    },
    modelProviders: [
      {
        id: 'fixture',
        label: 'Local model fixture',
        async open() {
          return {
            protocol: 'responses',
            async inspect() {
              return { status: 'ready', models: [{ id: 'local', label: 'Local', images: true, tools: true }] };
            },
            async beginLogin() {},
            async cancelLogin() {},
            async close() {},
            async infer({ body, context }) {
              assert.equal(context.agentId, 'codex');
              assert.equal((body.tools as unknown[] | undefined)?.length ?? 0, 0);
              assert.ok(!JSON.stringify(body).includes('ATTACHMENT_CONTENT'));
              const role = (body.input as any)[0].content[0].text.split(' ')[0];
              const review = JSON.stringify(body).includes('goal_review');
              if (review) assert.equal(role, 'decision');
              roles.add(role);
              const multi = JSON.stringify(body).split(png).length === 3;
              if (multi) multiRoles.push(role);
              else if (JSON.stringify(body).includes(png)) {
                assert.equal(role, 'answer');
                assert.ok(JSON.stringify(body).includes('data:image/png;base64,' + png));
                receivedImages++;
              }
              const content =
                JSON.stringify(body).includes('review_result') ? '{"adopt":true}' : role === 'answer'
                  ? '已收到'
                  : role === 'decision' && !review
                    ? JSON.stringify({
                        actions: [
                          {
                            kind: 'new',
                            title: '测试目标',
                            expected: '检查说明',
                            brief: '阅读材料',
                            scope,
                            fileNumbers: multi ? [1, 2] : [],
                          },
                        ],
                      })
                    : JSON.stringify({ verdict: 'deliver', summary: '已核对测试证据' });
              const event = {type:'response.completed',response:{id:'result',model:'local',status:'completed',
                output:[{type:'message',role:'assistant',content:[{type:'output_text',text:content}]}],
                usage:{input_tokens:200,...(review?{}:{output_tokens:23,input_tokens_details:{cached_tokens:role==='answer'?150:0}})}}};
              return new Response('data: '+JSON.stringify(event)+'\n\n',{headers:{'content-type':'text/event-stream'}});
            },
          };
        },
      },
    ],
  });
  t.after(async () => {
    await service.close();
    fs.rmSync(root, { recursive: true, force: true });
  });
  await connected(service, 'codex');
  const account = await service.models.accounts.add({ provider: 'fixture' });
  const checked = await service.models.accounts.check(account.id);
  await service.models.accounts.preferences(account.id, {
    expectedRevision: checked.revision,
    models: [{ id: 'local', enabled: true }],
  });
  const create = createBotV2.bind(undefined, randomUUID());
  const app = create(
    () => root,
    createDevelopmentWorkbench(() => root),
    () => [scope],
    async () => ({
      connections: { list: async () => service.connections.list() },
      catalog: () => service.models.catalog.list(),
      generate: service.models.generate,
      conversations:
        service.conversations as unknown as import('../../src/modules/workbench/application/assistant-contract.ts').AssistantPort['conversations'],
    }),
  );
  const model = (await app.choices()).models[0]!;
  assert.ok(model.chat && model.executors.some((e) => e.id === 'codex'));
  const assistant = { model: model.id, identity: model.identity, connection: 'codex' };
  app.accept({
    id: randomUUID(),
    text: '检查说明',
    mode: 'auto',
    assistant,
    executor: { ...assistant, connection: 'codex' },
    scopes: [scope],
    file: { name: 'note.txt', mimeType: 'text/plain', data: Buffer.from('ATTACHMENT_CONTENT').toString('base64') },
  });
  for (let i = 0; i < 60; i++) {
    await app.step();
    const state = app.view();
    if (state.jobs.some((j) => ['delivered', 'blocked'].includes(j.phase)) || (!state.jobs.length && !state.pending))
      break;
    await new Promise((r) => setTimeout(r, 10));
  }
  const state = app.view();
  assert.equal(state.jobs[0]?.phase, 'delivered', JSON.stringify(state.messages.map((e) => e.text)));
  assert.deepEqual([...roles], ['answer', 'decision']);
  const diag = app.diagnostics();
  assert.equal(diag.answer!.hitRate, 0.75);
  assert.equal(diag.answer!.output, 23 * diag.answer!.calls);
  assert.equal(diag.check!.outputMissing, 1);
  assert.equal(diag.decision!.hitRate, 0);
  assert.equal(diag.check!.hitRate, null);
  assert.equal(diag.check!.cacheMissing, 1);
  assert.doesNotMatch(JSON.stringify(diag), /检查说明|ATTACHMENT/);
  assert.equal(ex.sends.length, 1);
  const original = service.conversations.read(scope, state.jobs[0].conversation!);
  assert.equal(ex.sends[0].permissionMode, 'full-access');
  assert.equal(original.run?.permissionMode, 'full-access');
  assert.ok(original.entries.find((e) => e.role === 'user')?.attachments?.length);
  assert.equal(app.bindings()[0].conversation, original.id);
  app.accept({
    id: randomUUID(),
    text: '截图是什么？',
    mode: 'chat',
    scopes: [],
    assistant,
    readInChat: true,
    file: { name: 'p.png', mimeType: 'image/png', data: png },
  });
  await app.step();
  assert.equal(receivedImages, 1, JSON.stringify(app.view().messages.at(-1)));
  assert.equal(app.view().messages.at(-1)?.role, 'assistant');
  assert.equal(ex.sends.length, 1);
  const image = { name: 'p.png', mimeType: 'image/png', data: png };
  app.accept({
    id: randomUUID(),
    text: '为两张图新建检查任务',
    mode: 'auto',
    scopes: [scope],
    assistant,
    executor: { ...assistant, connection: 'codex' },
    files: [image, image],
  });
  for (let i = 0; i < 6 && ex.sends.length < 2; i++) await app.step();
  assert.deepEqual(multiRoles, ['answer', 'decision']);
  const job = app.view().jobs.find((j) => j.id !== state.jobs[0].id)!;
  assert.ok(job?.conversation, JSON.stringify(app.view().messages.at(-1)));
  const sent = service.conversations.read(scope, job.conversation).entries.find((e) => e.role === 'user');
  assert.equal(sent?.attachments?.length, 2);
  assert.ok(!JSON.stringify(app.view()).includes(png));
});

for (const background of [false, true]) {
  test(`${background ? '后台调度' : '单步推进'}：六个独立任务无需等待前四个结束，重复唤醒不重发`, async (t) => {
    const { app, input, controls, steps, calls, action } = fixture(t);
    controls.actions = Array.from({ length: 6 }, (_, i) => ({ ...action(), brief: `检查 ${i}` }));
    app.accept(input());
    if (background) {
      t.after(() => app.stop());
      app.start();
    }
    await steps(5);
    assert.equal(calls.length, 6);
    assert.equal(new Set(calls.map(call => call.clientRequestId)).size, 6);
    assert.equal(app.view().jobs.filter(job => job.phase === 'running').length, 6);
    await steps(2);
    assert.equal(calls.length, 6);
  });
}
test('跨批次撤回不能放行旧决定；附件只能在指定的一个空间内转交', async (t) => {
  const { app, input, scope, other, calls, steps } = fixture(t);
  assert.throws(
    () =>
      app.accept({ ...input('附件', [scope, other]), file: { name: 'a.txt', mimeType: 'text/plain', data: 'eA==' } }),
    /单一/,
  );
  for (let i = 0; i < 8; i++) app.accept(input(`检查 ${i}`));
  app.accept({ ...input('撤回，只讨论'), mode: 'chat' });
  await steps(5);
  assert.equal(calls.length, 0);
  assert.equal(app.view().pending, 0);
  assert.equal(app.view().messages.filter((m) => m.role === 'user').length, 9);
});

test('主聊大窗口也不预载无关目标，小窗口优先保留本条和指定目标', async t => {
  const {app, goals, scope, input, steps, prompts, controls} = fixture(t);
  controls.window = 475000;
  controls.actions = [];
  const selected = goals.create({title:'指定目标', expected:'保留关键要求', status:'active', workspaceIds:[scope],requestId:randomUUID()});
  for (let i=0; i<90; i++) {
    const g = goals.create({title:'背景'+i, expected:'背景'.repeat(115),status:'active',workspaceIds:[scope],requestId:randomUUID()});
    goals.update(g.id,{expectedRevision:g.revision,progress:'进展'.repeat(115)});
  }
  const ask = async (text:string, goal?:string) => {
    app.accept(goal ? {...input(text),goal,goalRevision:goals.read(goal).revision} : {...input(text,[]),routing:'task'});
    await steps(1);
  };
  await ask('完整现场');
  assert.ok(prompts.length);
  for (const prompt of prompts) assert.doesNotMatch(prompt,/背景[0-9]|保留关键要求/);
  controls.window = 22000;
  prompts.length = 0;
  await ask('短消息核查');
  assert.ok(prompts.length);
  for (const prompt of prompts) {
    assert.ok(Buffer.byteLength(prompt) <= 22000 - 5120);
    assert.match(prompt,/短消息核查/);
  }
  prompts.length = 0;
  await ask('核实关联资料',selected.id);
  assert.match(prompts[0]!,/保留关键要求/);
  assert.match(prompts[0]!,/核实关联资料/);
});

test('主聊必要输入超限在本地停止，原生会话报告超限时保留来源且不重试', async t => {
  const {app,input,steps,prompts,controls} = fixture(t);
  controls.window = 16000;
  app.accept(input('超长输入'.repeat(1000)));
  await steps(3);
  assert.equal(prompts.length,0);
  assert.match(app.view().messages.at(-1)!.text,/Buildr 本地输入预算/);
  controls.window = 475000;
  controls.beforeGeneration = () => { throw Object.assign(new Error('原生模型会话报告上下文窗口已满，未派发。'),
    {status:409,code:'model_context_window_exceeded'}); };
  app.accept(input('重新核查'));
  await steps(3);
  assert.equal(prompts.length,1);
  assert.match(app.view().messages.at(-1)!.text,/原生模型会话报告/);
});

test('500 与 500K：本地容量错误不重试，下一条直接回复且不执行', async (t) => {
  const { app, controls, input, steps, calls, prompts } = fixture(t);
  controls.window = 500;
  const small = (await app.choices()).models[0];
  assert.equal(small.chat, false);
  assert.match(small.issue!, /500 tokens/);
  app.accept({ ...input('你好', []), mode: 'chat' });
  await steps(1);
  assert.equal(app.view().pending, 0);
  assert.match(app.view().messages.at(-1)!.text, /500 tokens/);
  assert.equal(prompts.length, 0);
  controls.window = 500000;
  app.accept({ ...input('你好', []), mode: 'chat' });
  await steps(1);
  assert.equal(prompts.length, 1);
  assert.equal(app.view().messages.at(-1)?.role, 'assistant');
  assert.equal(calls.length, 0);
});
test('主聊只读这次明确提交的文本，不把附件原文带往下一轮或派发', async (t) => {
  const { app, input, steps, prompts, calls } = fixture(t);
  const file = { name: 'a.md', mimeType: 'text/markdown', data: Buffer.from('UNIQUE_TEXT').toString('base64') };
  const request = { ...input('总结', []), mode: 'chat' as const, file };
  assert.throws(() => app.accept(request));
  app.accept({ ...request, readInChat: true });
  await steps(1);
  assert.match(prompts[0], /UNIQUE_TEXT/);
  app.accept({ ...input('继续', []), mode: 'chat' });
  await steps(1);
  assert.doesNotMatch(prompts[1], /UNIQUE_TEXT/);
  app.accept({ ...input('图片', []), mode: 'chat', file: { ...file, mimeType: 'image/png' }, readInChat: true });
  await steps(1);
  assert.equal(app.view().pending, 0);
  assert.match(app.view().messages.at(-1)!.text, /不支持图片/);
  assert.equal(prompts.length, 2);
  assert.equal(calls.length, 0);
});

test('旧版单附件请求保持原有主聊与转交授权', async (t) => {
  const { app, input, steps, prompts, scope, other } = fixture(t);
  const file = { name: 'a.md', mimeType: 'text/markdown', data: Buffer.from('ALLOWED_NOTE').toString('base64') };
  const request = { ...input('阅读并核对'), readInChat: true as const, file };
  assert.throws(() => app.accept(request), /转交/);
  assert.throws(() => app.accept({ ...request, forwardFile: true, scopes: [scope, other] }), /单一/);
  assert.throws(() => app.accept({ ...request, forwardFile: true, mode: 'chat' }), /转交/);
  assert.equal(app.view().messages.length, 0);
  app.accept({ ...request, forwardFile: true });
  await steps(1);
  assert.match(prompts[0], /ALLOWED_NOTE/);
  assert.match(prompts[1], /ALLOWED_NOTE/);
  assert.equal(app.view().jobs[0].scope, scope);
});

test('主聊根据任务归属跨空间派发，续办只送达原对话，无需预选空间', async (t) => {
  const { input, scope, other, app, controls, action, steps, calls, goals } = fixture(t);
  const ask = (text: string) => ({ ...input(text, []), routing: 'task' as const });
  controls.actions = [];
  app.accept(ask('你好'));
  await steps(1);
  assert.equal(calls.length, 0);
  assert.equal(goals.list().tasks.length, 0);
  controls.actions = [action(scope), action(other)];
  const first = ask('请分别检查 Cindy 与 Buddy Cindy 的文档');
  app.accept(first);
  await steps(2);
  assert.equal(calls.length, 2);
  const [a, b] = app.view().jobs;
  assert.equal(a.goal, b.goal);
  assert.notEqual(a.conversation, b.conversation);
  const target = goals.read(a.goal);
  assert.deepEqual(target.workspaceIds, [scope, other]);
  controls.actions = [{ ...action(other), kind: 'continue', goal: b.goal, task: b.id }];
  app.accept({ ...ask('补充一条原要求'), task: b.id, goal: b.goal, goalRevision: target.revision });
  await steps(2);
  assert.equal(calls.length, 3);
  assert.equal(calls.at(-1).sameRunOnly, true);
  assert.equal(app.view().jobs[1].conversation, b.conversation);
  controls.names = { [scope]: '其他' };
  app.accept(first);
  await steps(2);
  assert.equal(calls.length, 3);
});

test('重名澄清由模型提出，未登记 ID 和伪造范围拒绝，引用目标可派发', async (t) => {
  const { input, scope, other, app, controls, action, steps, calls, goals } = fixture(t);
  const ask = (text: string) => ({ ...input(text, []), routing: 'task' as const });
  assert.throws(() => app.accept({ ...ask('读取文档'), scopes: [scope] }), /不接受/);
  controls.names = { [scope]: '资料台', [other]: '资料台' };
  controls.actions = [];
  app.accept(ask('检查资料台'));
  await steps(1);
  assert.equal(calls.length, 0);
  delete controls.names;
  controls.actions = [action(randomUUID())];
  app.accept(ask('只读取 Buddy Cindy 的进展'));
  await steps(3);
  assert.equal(calls.length, 0);
  controls.actions = [action(scope)];
  const g = goals.create({ title: '清点清单', expected: '核实出处', workspaceIds: [scope], requestId: 'one' });
  controls.actions = [{ ...action(scope), goal: g.id }];
  app.accept({ ...ask('检查清单'), goal: g.id, goalRevision: g.revision });
  await steps(2);
  assert.equal(calls.length, 1);
  assert.equal(app.view().jobs[0].goal, g.id);
});

async function parallelWork(t: TestContext, count = 2) {
  const f = fixture(t);
  f.controls.actions = Array.from({ length: count }, (_, i) => ({ ...f.action(), brief: `分工${i}` }));
  f.app.accept(f.input('分项核查三个问题'));
  await f.steps(2);
  const jobs = f.app.view().jobs;
  assert.equal(jobs.length, count);
  assert.ok(jobs.every((j) => j.goal === jobs[0].goal));
  const view = (index: number) => f.views.get(jobs[index].conversation!);
  const complete = (index: number) => {
    const v = view(index);
    v.run.status = 'completed';
    v.revision = randomUUID();
  };
  const reviews = () => f.prompts.filter((p) => p.includes('"source":"goal_review"')).map((p) => JSON.parse(p.split('\n').at(-1)!));
  return { ...f, jobs, complete, view, reviews, goal: () => f.goals.read(jobs[0].goal) };
}

test('选择器先交付、设置后交付：复核保留全部事实，重启后的主聊只展开抽屉与联合验证', async (t) => {
  const { app, input, action, steps, controls, views, open, goals, prompts, calls } = fixture(t);
  controls.actions = [
    { ...action(), taskTitle: '通用模型选择器', brief: '核对快速档与闪电间距' },
    { ...action(), taskTitle: '助手设置与输入框', brief: '右上角打开抽屉，右下角选模双向同步' },
  ];
  app.accept(input('核对快速模式；改造助手设置与选模交互'));
  await steps(2);
  const [a, b] = app.view().jobs;
  const first = '快速档发送 priority，闪电间距 10px。';
  const second = '右上角打开设置抽屉，可分别配置主聊和任务模型；右下角选模与设置双向同步。';
  controls.finals = { [a.run!]: first + '仅旧回执中的测试细节', [b.run!]: first + second };
  controls.report = first;
  views.get(a.conversation!).run.status = 'completed';
  await steps(4);
  assert.equal(app.view().messages.at(-1)?.text, first);
  const reboot = open();
  controls.summary = '完整内部摘要：选择器和设置均验证通过';
  controls.review = { retention: 'keep', update: '联合验证 116 项通过。' };
  const writes: any[] = [];
  controls.write = (data: any) => {
    writes.push(data);
    // A valid ID cannot legitimize a paraphrase of the first result.
    const item = writes.length === 1
      ? { task: b.id, text: '闪电间距已经调整为 10px。', anchor: '10px' }
      : { task: b.id, text: second, anchor: '设置抽屉' };
    return JSON.stringify({ text: second + '\n\n' + data.update, items: [item], conclusion: data.update,
      readings: [{ title: '设置说明', sourceTask: b.id }] });
  };
  views.get(b.conversation!).run.status = 'completed';
  for (let i = 0; i < 6; i++) await reboot.step();
  const review = JSON.parse(prompts.filter((p) => p.includes('"source":"goal_review"')).at(-1)!.split('\n').at(-1)!);
  assert.deepEqual(review.tasks.map((j: any) => j.receipt.run), [a.run, b.run]);
  assert.equal(review.tasks[0].feedback, first);
  assert.equal(writes.length, 2);
  assert.equal(writes[0].mode, 'incremental');
  assert.match(prompts.at(-1)!, /增量答复[\s\S]*同级加 readings/);
  assert.deepEqual(reboot.view().messages.at(-1)?.readings, [{ title: '设置说明', markdown: first + second }]);
  assert.deepEqual(writes[0].alreadySaid, [first]);
  assert.deepEqual(writes[0].tasks.map((j: any) => j.title), ['助手设置与输入框']);
  assert.match(writes[0].tasks[0].assignment, /双向同步/);
  assert.doesNotMatch(JSON.stringify(writes), /仅旧回执|完整内部摘要/);
  assert.deepEqual(reboot.view().messages.slice(-2).map((m) => m.text), [first, second + '\n\n联合验证 116 项通过。']);
  assert.equal(goals.read(a.goal).progress, controls.summary);
  assert.equal(goals.read(a.goal).delivery, 'keep');
  assert.equal(calls.length, 2);
  assert.ok(!('lastReport' in reboot.view().jobs[0]));
});

test('受阻时已展示不等于核实交付：重启后同一任务的新版本仅展开变化、落地和风险', async t => {
  const { app, input, action, controls, steps, views, open, root, goals, prompts, calls } = fixture(t);
  app.accept(input('评估容量并核对试运行结果'));
  await steps(2);
  const job = app.view().jobs[0]!;
  const view = views.get(job.conversation!);
  const first = job.run!;
  const detail = '首批容量为 30 件，建议分两箱。';
  const blocked = detail + '\n\n试运行记录尚未取得。';
  controls.finals = { [first]: detail + '装载上限仍待核实。' };
  controls.review = { verdict: 'wait', missingRequired: ['试运行记录'], needsUser: false };
  controls.write = () => JSON.stringify({ text: blocked });
  view.run.status = 'completed';
  await steps(4);
  const store = assistantStore(() => root);
  const [shown] = store.disclosures(job.goal, [job.id]);
  assert.equal(shown!.message.text, blocked);
  assert.equal(shown!.message.id, app.view().messages.at(-1)!.id);
  assert.equal(shown!.conversation, job.conversation);
  assert.equal(shown!.run, first);
  assert.ok(shown!.jobVersion > 0 && shown!.goalRevision > 0);
  assert.equal(store.disclosures(randomUUID(), [job.id]).length, 0);
  assert.equal(store.reportHistory(job.goal, [job.id]).length, 0);
  assert.equal(store.get(job.id).lastReport, undefined);
  app.stop();

  const reboot = open();
  t.after(() => reboot.stop());
  const change = '已按建议分箱。更正容量为 28 件，联合试运行通过，仍需防潮。';
  const reports: any[] = [];
  controls.actions = [{ ...action(), kind: 'continue', task: job.id, goal: job.goal, brief: '落实分箱并核实新批次' }];
  controls.review = { verdict: 'deliver', retention: 'acceptance', correction: '更正容量为 28 件' };
  controls.closeoutResult = change;
  controls.write = (data: any) => {
    reports.push(data);
    return JSON.stringify({ text: change, coverage: [] });
  };
  reboot.accept({ ...input('按建议分箱，复核更新后的容量和试运行记录'), task: job.id, goal: job.goal,
    goalRevision: goals.read(job.goal).revision });
  for (let i = 0; i < 7; i++) await reboot.step();
  const review = JSON.parse(prompts.findLast(p => p.includes('"source":"goal_review"'))!.split('\n').at(-1)!);
  assert.equal(review.previousReceipts[0].shown.text, blocked);
  assert.equal(review.previousReceipts[0].feedback, undefined);
  assert.match(review.previousReceipts[0].excerpt, /装载上限仍待核实/);
  assert.equal(review.tasks[0].receipt.final, change);
  assert.equal(reports.length, 1);
  assert.deepEqual(reports[0].alreadySaid, [blocked]);
  assert.equal(reboot.view().messages.at(-1)?.text, change);
  assert.deepEqual(store.reportHistory(job.goal, [job.id]).map(r => r.run), [view.run.id]);
  assert.deepEqual(store.disclosures(job.goal, [job.id]).map(r => r.run), [view.run.id, first]);
  assert.equal(calls.length, 2);
});

test('多项受阻说明只关联本轮正文实际引用的成果，不代替交付', async t => {
  const { jobs, complete, steps, controls, root } = await parallelWork(t, 3);
  const [a, b, c] = jobs;
  const text = '数量已核对，包装待确认。';
  controls.review = { verdict: 'wait', missingRequired: ['规格'] };
  controls.write = () => JSON.stringify({text, mentions:[
    {task:a.id, quote:'数量已核对'}, {task:b.id, quote:'包装待确认'},
    {task:c.id, quote:'颜色已验证'}, {task:randomUUID(), quote:text},
  ]});
  jobs.forEach((_, i) => complete(i));
  await steps(6);
  const store = assistantStore(() => root);
  const ids = jobs.map(j => j.id);
  assert.deepEqual(new Map(store.disclosures(a.goal, ids).map(d => [d.run, d.quote])),
    new Map([[a.run, '数量已核对'], [b.run, '包装待确认']]));
  assert.deepEqual(store.reportHistory(a.goal, ids), []);
});

test('同轮从受阻转为核实交付，不强求已展示成果提供新短语', async t => {
  const { app, root, input, controls, steps, views, calls } = fixture(t);
  const store = assistantStore(() => root);
  app.accept(input('只核对尺寸'));
  await steps(2);
  const first = app.view().jobs[0]!;
  const result = '直径 12 毫米。';
  controls.finals = { [first.run!]: result };
  controls.review = { verdict: 'wait', missingRequired: ['核对口径'] };
  controls.write = () => JSON.stringify({ text: result + '口径待核对。' });
  views.get(first.conversation!).run.status = 'completed';
  await steps(4);
  const blocked = app.view().jobs[0]!;
  assert.equal(blocked.phase, 'blocked');
  assert.equal(store.reportHistory(first.goal, [first.id]).length, 0);
  const final = '口径核对一致，原尺寸结论有效。';
  controls.review = { verdict: 'deliver', retention: 'keep', missingRequired: [] };
  controls.write = (data: any) => {
    controls.last = data;
    return final;
  };
  await app.control({id:first.id, version:blocked.version, action:'recheck'});
  await steps(5);
  assert.equal(controls.last.mode, 'result');
  assert.equal(controls.last.tasks[0].shown.text, result + '口径待核对。');
  assert.equal(app.view().messages.at(-1)?.text, final);
  assert.equal(store.disclosures(first.goal, [first.id]).length, 2);
  assert.equal(store.reportHistory(first.goal, [first.id]).length, 1);
  assert.equal(calls.length, 1);
});

test('已有分项反馈后进入待验收：不能静默，完整交付一次', async (t) => {
  const { jobs, app, complete, steps, controls, open, goal, reviews } = await parallelWork(t);
  complete(0);
  await steps(4);
  const before = app.view().messages;
  let writes = 0;
  controls.onReport = (data: any) => { writes++; controls.last = data; };
  controls.review = { notify: false, summary: '两边复核一致，无新结论' };
  complete(1);
  await steps(5);
  const reboot = open();
  await reboot.step();
  assert.equal(reboot.view().messages.length, before.length + 1);
  assert.equal(controls.last.mode, 'result');
  assert.equal(controls.last.stage, '待验收');
  assert.equal(controls.last.tasks.length, 2);
  assert.ok(controls.last.alreadySaid.length);
  assert.ok(reboot.view().jobs.every((j) => j.phase === 'delivered'));
  assert.equal(reviews().length, 2);
  assert.equal(goal().attention?.kind, 'acceptance');
  assert.equal(goal().progress, controls.review.summary);
  assert.equal(writes, 1);
  assert.equal(jobs.length, 2);
});

for (const first of ['silent', 'failed']) test(`首项未实际告知不能算作已反馈：${first}`, async (t) => {
  const { app, jobs, controls, complete, steps, reviews, goal } = await parallelWork(t);
  controls.review = { notify: first !== 'silent' };
  if (first === 'failed') controls.write = () => { throw Error('offline'); };
  complete(0);
  await steps(4);
  delete controls.write;
  let request: any;
  controls.onReport = (data: any) => { request = data; };
  controls.review = { notify: false };
  controls.report = '两项成果已核实';
  complete(1);
  await steps(4);
  assert.equal(reviews().at(-1).tasks[0].feedback, undefined);
  assert.equal(request.mode, 'result');
  assert.deepEqual(request.tasks.map((j: any) => j.task), jobs.map((j) => j.id));
  assert.equal(app.view().messages.at(-1)?.text, controls.report);
  assert.equal(goal().attention?.kind, 'acceptance');
});

test('同目标中间回报也去重；等待决定不被静默策略吞掉', async (t) => {
  const { app, jobs, complete, controls, steps, goal } = await parallelWork(t, 3);
  controls.report = '已检查接口';
  complete(0);
  await steps(3);
  const writes: any[] = [];
  controls.onReport = (data: any) => writes.push(data);
  controls.finals = { [jobs[1].run!]: '新增刷新恢复' };
  complete(1);
  await steps(3);
  assert.deepEqual(writes[0].alreadySaid, ['已检查接口']);
  assert.equal(app.view().messages.at(-1)?.text, '新增刷新恢复');
  controls.review = { verdict: 'wait', notify: false, summary: '需确认权限' };
  controls.report = '请确认权限';
  complete(2);
  await steps(4);
  assert.equal(writes[1].mode, 'issue');
  assert.equal(app.view().messages.at(-1)?.text, '请确认权限');
  assert.ok(!goal().attention);
});

test('整体交付后续办：已发答复只作背景，新轮明确更正且可主动完整回顾', async (t) => {
  const { app, controls, views, input, steps, action, goals, prompts, calls } = fixture(t);
  app.accept(input('确认两个入口是否都支持快速档'));
  await steps(2);
  const [job] = app.view().jobs;
  controls.report = '两个入口都支持快速档。';
  views.get(job.conversation!).run.status = 'completed';
  await steps(5);
  const goal = () => goals.read(job.goal);
  const before = controls.report;
  controls.actions = [{ ...action(), kind: 'continue', goal: job.goal, task: job.id, brief: '复查助手入口' }];
  controls.review = { correction: '更正：助手入口尚未接通。', notify: false };
  controls.onReport = (data: any) => { controls.last = data; };
  app.accept({ ...input('再查一下助手入口'), goal: job.goal, goalRevision: goal().revision, task: job.id });
  await steps(2);
  const next = views.get(job.conversation!).run.id;
  assert.notEqual(next, job.run);
  controls.finals = { [next]: '复查发现只接通普通对话' };
  controls.report = '复查发现只接通普通对话。更正：助手入口尚未接通。';
  await steps(5);
  assert.deepEqual(controls.last.alreadySaid, [before]);
  assert.equal(controls.last.tasks[0].receipt.run, next);
  assert.equal(controls.last.correction, controls.review.correction);
  assert.equal(controls.last.previousReceipts[0].feedback, before);
  assert.match(app.view().messages.at(-1)!.text, /只接通普通对话[\s\S]*更正：助手入口尚未接通/);
  // The web client sends an empty directory with routing:task, including
  // when it asks for a goal recap in the read-only chat lane.
  app.accept({ ...input('请完整总结已有成果', []), routing: 'task', mode: 'chat', goal: job.goal, goalRevision: goal().revision });
  await steps(2);
  assert.match(prompts.at(-1)!, /完整回顾/);
  assert.match(prompts.at(-1)!, /复查发现只接通普通对话/);
  const recap = JSON.parse(prompts.at(-1)!.split('\n').at(-1)!);
  assert.deepEqual(recap.receipts.map((r: any) => [r.run, r.currentRun]), [[next, true], [job.run, false]]);
  assert.equal(calls.length, 2);
});

test('增量整理漏项或伪造证据不发布，重试限一次且不重派', async (t) => {
  const { app, jobs, controls, steps, complete, goal, calls } = await parallelWork(t, 3);
  complete(0);
  await steps(3);
  let attempts = 0;
  controls.write = () => JSON.stringify({ items: ++attempts === 1 ? [] : jobs.slice(1, 2).map((j) => ({
    task: j.id, text: '未核实的推测', anchor: '未核实的推测',
  })) });
  controls.summary = '内部摘要不能直接展示';
  complete(1);
  await steps(6);
  assert.equal(attempts, 2);
  assert.equal(calls.length, 3);
  assert.match(app.view().messages.at(-1)!.text, /暂时无法整理答复/);
  assert.equal(app.view().messages.at(-1)!.role, 'notice');
  assert.equal(app.view().messages.at(-1)!.visible, true);
  assert.equal(app.view().messages.at(-1)!.readings, undefined);
  assert.doesNotMatch(JSON.stringify(app.view().messages), /未核实的推测|内部摘要不能直接展示/);
  assert.notEqual(goal().attention?.kind, 'acceptance');
});

test('增量重写前有新输入：不再生成、不发布也不登记旧反馈', async (t) => {
  const { app, root, jobs, input, controls, steps, complete } = await parallelWork(t);
  complete(0);
  await steps(4);
  let writes = 0;
  controls.write = () => {
    writes++;
    app.accept(input('先等等'));
    return '不完整答复';
  };
  complete(1);
  await steps(2);
  assert.equal(writes, 1);
  assert.equal(app.view().messages.at(-1)?.text, '先等等');
  assert.equal(assistantStore(() => root).get(jobs[1].id).lastReport, undefined);
  assert.deepEqual(assistantStore(() => root).disclosures(jobs[1].goal, [jobs[1].id]), []);
});

test('旧版单项内联答复重启后只作为去重背景，不再次展开旧回报', async (t) => {
  const { app, root, jobs, complete, steps, controls, open } = await parallelWork(t);
  controls.report = '首项已核对';
  complete(0);
  await steps(4);
  const store = assistantStore(() => root);
  const old = store.get(jobs[0].id);
  store.save({ ...old, lastReport: undefined, taskDelivery: { run: old.run!, feedback: controls.report } });
  const reboot = open();
  controls.review = { retention: 'keep' };
  controls.finals = { [jobs[1].run!]: '新增支持右侧抽屉' };
  controls.onReport = (data: any) => { controls.last = data; };
  complete(1);
  for (let i = 0; i < 4; i++) await reboot.step();
  assert.deepEqual(controls.last.alreadySaid, ['首项已核对']);
  assert.deepEqual(controls.last.tasks.map((j: any) => j.task), [jobs[1].id]);
  assert.equal(app.view().messages.at(-1)?.text, '新增支持右侧抽屉');
});

test('要求交付时完整总结：保留早到的已发结果和后续联合证据', async (t) => {
  const { app, controls, input, action, views, steps, goals, prompts } = fixture(t);
  controls.actions = [action(), { ...action(), brief: '核对设置' }];
  app.accept(input('分项核查，最后把两项结果完整总结给我'));
  await steps(2);
  const [a, b] = app.view().jobs;
  controls.finals = { [a.run!]: '已核对选择器', [b.run!]: '已核对设置' };
  controls.report = '第一项完成';
  views.get(a.conversation!).run.status = 'completed';
  await steps(3);
  controls.review = { recap: true, notify: false };
  controls.onReport = (data: any) => { controls.last = data; };
  controls.report = '已核对选择器与设置两项成果';
  views.get(b.conversation!).run.status = 'completed';
  await steps(5);
  assert.equal(controls.last.mode, 'recap');
  assert.doesNotMatch(prompts.at(-1)!, /回执重列旧表/);
  assert.match(prompts.at(-1)!, /不因已告知省略/);
  assert.deepEqual(controls.last.tasks.map((j: any) => j.receipt.final), Object.values(controls.finals));
  assert.equal(app.view().messages.at(-1)?.text, controls.report);
  assert.equal(goals.read(a.goal).attention?.kind, 'acceptance');
});

test('同一工作空间的另一个目标不继承已发结果', async (t) => {
  const { app, input, controls, views, steps } = fixture(t);
  const requests: any[] = [];
  controls.onReport = (data: any) => requests.push(data);
  for (const text of ['目标甲', '目标乙']) {
    app.accept(input(text));
    await steps(2);
    const job = app.view().jobs.at(-1)!;
    views.get(job.conversation!).run.status = 'completed';
    await steps(4);
  }
  assert.equal(requests.length, 2);
  assert.notEqual(requests[0].goalId, requests[1].goalId);
  assert.ok(requests.every((r) => r.mode === 'result' && !r.alreadySaid));
});

test('同目标错峰：第二项先反馈，重启不重报，第三项只问缺口，第一项仍能独立交付', async (t) => {
  const { jobs, complete, app, controls, steps, open, reviews, goal, calls } = await parallelWork(t, 3);
  const revision = goal().revision;
  controls.summary = '列表已修复';
  complete(1);
  await steps(4);
  assert.equal(reviews().length, 1);
  assert.equal(reviews()[0].focus, jobs[1].id);
  assert.deepEqual(app.view().jobs.map((j) => j.phase), ['running', 'delivered', 'running']);
  const feedback = app.view().messages.at(-1)!;
  assert.equal(feedback.text, '列表已修复');
  assert.equal(feedback.task, jobs[1].id);
  assert.equal(feedback.quote, '分项核查三个问题');
  const reboot = open();
  controls.verdict = 'wait';
  controls.summary = '请确认需要保留的目录';
  complete(2);
  for (let i = 0; i < 4; i++) await reboot.step();
  assert.equal(reboot.view().messages.at(-1)?.text, controls.summary);
  controls.verdict = 'deliver';
  controls.summary = '草稿可恢复';
  controls.finals = { [jobs[0].run!]: controls.summary };
  complete(0);
  for (let i = 0; i < 5; i++) await reboot.step();
  assert.deepEqual(reboot.view().jobs.map((j) => j.phase), ['delivered', 'delivered', 'blocked']);
  assert.equal(reboot.view().messages.filter((m) => m.text === '列表已修复').length, 1);
  assert.equal(reboot.view().messages.at(-1)?.text, '草稿可恢复');
  assert.equal(reviews().length, 3);
  assert.equal(goal().revision, revision);
  assert.ok(!goal().attention);
  assert.equal(calls.length, 3);
});

test('等待审批不挡补办；原轮只反馈一次，最后按全体证据核对再登记验收', async (t) => {
  const { app, jobs, controls, complete, view, steps, calls, goal, reviews } = await parallelWork(t);
  const slow = view(1);
  slow.requests = [{ id: 'approval', kind: 'approval', title: '是否继续？', runId: slow.run.id }];
  slow.revision = randomUUID();
  controls.verdict = 'follow';
  complete(0);
  await steps(3);
  assert.equal(calls.length, 3);
  assert.equal(app.view().jobs[0].attempts, 1);
  assert.equal(app.view().jobs[1].phase, 'waiting');
  assert.equal(app.view().messages.filter((m) => m.text === '第 3 节有依据。').length, 0);
  controls.verdict = 'deliver';
  controls.summary = '完成补查';
  await steps(4);
  assert.equal(app.view().jobs[0].phase, 'delivered');
  assert.ok(!goal().attention);
  controls.summary = '联合核对通过';
  controls.finals = { [jobs[1].run!]: controls.summary };
  slow.requests = [];
  complete(1);
  await steps(6);
  const last = reviews().at(-1);
  assert.equal(last.focus, undefined);
  assert.equal(last.tasks.length, 2);
  assert.equal(last.tasks[0].feedback, '完成补查');
  assert.equal(last.tasks[0].receipt.run, view(0).run.id);
  assert.equal(last.tasks[1].receipt.run, jobs[1].run);
  assert.equal(last.tasks[1].remaining, last.tasks[0].remaining + 1);
  assert.equal(goal().progress, '联合核对通过');
  assert.equal(goal().attention?.kind, 'acceptance');
  for (const text of ['完成补查', '联合核对通过']) assert.equal(app.view().messages.filter((m) => m.text === text).length, 1);
});

test('只有明确的依赖项等待：重启不空转，第三项静默通过，关联证据到达后唤醒', async (t) => {
  const { jobs, controls, complete, steps, open, reviews, calls, goal } = await parallelWork(t, 4);
  controls.review = { verdict: 'defer', dependsOn: jobs[1].id };
  complete(0);
  await steps(4);
  const reboot = open();
  controls.review = { verdict: 'deliver', notify: false };
  complete(2);
  for (let i = 0; i < 5; i++) await reboot.step();
  assert.deepEqual(reviews().map((e) => e.focus), [jobs[0].id, jobs[2].id]);
  assert.equal(reboot.view().jobs[0].attempts, 0);
  assert.equal(reboot.view().jobs[2].phase, 'delivered');
  assert.equal(reboot.view().messages.filter((m) => m.role === 'assistant').length, 1);
  complete(1);
  for (let i = 0; i < 5; i++) await reboot.step();
  assert.equal(reviews().at(-1).focus, jobs[0].id);
  assert.equal(reviews().at(-1).dependency.receipt.run, jobs[1].run);
  assert.equal(reboot.view().jobs[0].phase, 'delivered');
  assert.equal(calls.length, 4);
  assert.ok(!goal().attention);
});

test('同批一项失败不请求模型判定，也不阻挡另一项交付', async (t) => {
  const { app, jobs, complete, view, steps, calls, reviews, goal } = await parallelWork(t);
  complete(0);
  view(0).run.status = 'failed';
  complete(1);
  await steps(6);
  assert.equal(app.view().jobs[0].executionCompleted, false);
  assert.deepEqual(app.view().jobs.map((j) => j.phase), ['blocked', 'delivered']);
  assert.deepEqual(reviews().map((e) => e.focus), [jobs[1].id]);
  assert.equal(calls.length, 2);
  assert.ok(!goal().attention);
});

test('同时回报可以等待对应核对，拒绝循环依赖且不冻结其他任务', async (t) => {
  const { jobs, controls, complete, steps, app, calls, reviews, goal } = await parallelWork(t, 3);
  controls.review = { verdict: 'defer', dependsOn: jobs[1].id };
  complete(0);
  complete(1);
  await steps(2);
  assert.equal(reviews()[0].focus, jobs[0].id);
  assert.match(app.view().jobs[0].detail!, /等待关联任务/);
  controls.review = { verdict: 'defer', dependsOn: jobs[0].id };
  await steps(1);
  assert.equal(app.view().jobs[1].phase, 'blocked');
  assert.match(app.view().messages.at(-1)!.text, /相互等待/);
  controls.review = { verdict: 'wait', summary: '缺少依赖结论' };
  await steps(2);
  controls.review = undefined;
  complete(2);
  await steps(4);
  assert.equal(app.view().jobs[2].phase, 'delivered');
  assert.equal(calls.length, 3);
  assert.ok(!goal().attention);
});

test('局部决定不能操作同目标的其他任务；暂停不挡独立交付', async (t) => {
  const { jobs, controls, complete, steps, app, calls, goal, reviews } = await parallelWork(t, 3);
  await app.control({ id: jobs[2].id, version: jobs[2].version, action: 'pause' });
  controls.review = { verdict: 'follow', task: jobs[1].id };
  complete(0);
  await steps(4);
  assert.equal(calls.length, 3);
  assert.equal(app.view().jobs[0].phase, 'blocked');
  assert.equal(app.view().jobs[1].phase, 'running');
  controls.review = { verdict: 'deliver' };
  complete(1);
  await steps(4);
  assert.equal(app.view().jobs[1].phase, 'delivered');
  assert.equal(reviews().length, 2);
  assert.ok(!goal().attention);
});

test('其余任务取消后重新核对缺口，不以先前的单项交付直接登记验收', async (t) => {
  const { jobs, controls, complete, steps, app, views, goal, reviews } = await parallelWork(t);
  complete(0);
  await steps(4);
  const other = app.view().jobs[1];
  await app.control({ id: other.id, version: other.version, action: 'cancel' });
  const v = views.get(other.conversation!);
  v.run.status = 'stopped';
  v.revision = randomUUID();
  controls.verdict = 'wait';
  controls.summary = '仍缺第二项证据';
  await steps(6);
  assert.equal(reviews().length, 2);
  assert.equal(reviews()[0].focus, jobs[0].id);
  assert.equal(reviews()[1].withdrawn[0].phase, 'cancelled');
  assert.equal(app.view().messages.at(-1)?.text, controls.summary);
  assert.ok(!goal().attention);
});

test('错峰回报要求独立复核只派一次，等待不消耗次数，其他任务继续', async (t) => {
  const { jobs, controls, complete, steps, app, views, goal, reviews, calls, open } = await parallelWork(t);
  controls.review = { verdict: 'review', task: jobs[0].id, brief: '核对第一项' };
  complete(0);
  await steps(6);
  const reboot = open();
  for (let n = 0; n < 3; n++) await reboot.step();
  assert.equal(calls.length, 3);
  assert.equal(reviews().length, 1);
  assert.equal(app.view().jobs[0].attempts, 1);
  controls.review = undefined;
  complete(1);
  for (let n = 0; n < 3; n++) await reboot.step();
  assert.equal(reboot.view().jobs[1].phase, 'delivered');
  assert.ok(!goal().attention);
  const v = views.get(reboot.view().jobs[2].conversation!);
  v.run.status = 'completed';
  v.revision = randomUUID();
  controls.summary = '独立复核已返回，整体核对通过';
  for (let n = 0; n < 6; n++) await reboot.step();
  assert.equal(calls.length, 3);
  assert.equal(reviews().at(-1).tasks.length, 3);
  assert.equal(goal().attention?.kind, 'acceptance');
});

test('无关执行持续产生进度时单项答复仍可保存；撤回后旧答复不得发布', async (t) => {
  const { app, root, jobs, views, controls, complete, steps, goal } = await parallelWork(t, 3);
  const store = assistantStore(() => root);
  controls.onReport = () => {
    const running = store.get(jobs[2].id);
    const v = views.get(running.conversation!);
    running.revision = v.revision = randomUUID();
    store.save(running);
  };
  complete(0);
  await steps(3);
  assert.equal(app.view().jobs[0].phase, 'delivered');
  controls.summary = '过期答复';
  controls.onReport = () => {
    const v = views.get(jobs[1].conversation!);
    v.entries.push({ sequence: 2, role: 'user', kind: 'message', text: '撤回这个要求' });
    v.revision = randomUUID();
    delete controls.onReport;
  };
  complete(1);
  await steps(2);
  assert.equal(app.view().jobs[1].phase, 'checking');
  controls.summary = '收到撤回';
  controls.verdict = 'wait';
  await steps(4);
  assert.ok(!app.view().messages.some((m) => m.text === '过期答复'));
  assert.equal(app.view().messages.at(-1)?.text, '收到撤回');
  assert.ok(!goal().attention);
});

test('两空间分工交给目标决策综合核对，主聊只交付一次；追问复用原对话，只更新助手生成的进展', async (t) => {
  const { app, input, scope, other, action, controls, views, calls, goals, steps, prompts } = fixture(t);
  const ask = (text: string) => ({ ...input(text, []), routing: 'task' as const });
  controls.actions = [
    { ...action(scope), brief: '查行数' },
    { ...action(other), brief: '查大小' },
  ];
  app.accept(ask('核对 Cindy 和 Buddy Cindy 两边的资料'));
  await steps(2);
  for (const v of views.values()) {
    v.run.status = 'completed';
    v.revision = randomUUID();
    v.entries.push({ sequence: 2, kind: 'tool', runId: v.run.id, name: '查询', status: 'completed' });
  }
  await steps(4);
  const [a, b] = app.view().jobs;
  const goal = () => goals.read(a.goal);
  assert.equal(goal().attention?.kind, 'acceptance');
  assert.equal(goal().status, 'active');
  assert.ok(prompts.some((p) => p.includes('"assignment":"查大小"') && p.includes('"name":"查询"')));
  assert.equal(app.view().messages.filter((m) => m.role === 'assistant' && m.text.includes('第 3 节')).length, 1);
  assert.equal(goal().progress, '第 3 节有依据。');
  const reviews = prompts.filter((p) => p.includes('goal_review'));
  assert.equal(reviews.length, 1);
  for (const job of [a, b]) assert.ok(reviews[0].includes(job.run!));
  controls.actions = [{ ...action(scope), kind: 'continue', task: a.id, goal: a.goal }];
  controls.summary = '补查为一行。';
  app.accept(ask('刚才第一个任务再补查末行'));
  await steps(1);
  assert.ok(!goal().attention);
  await steps(5);
  const [next, sibling] = app.view().jobs;
  assert.equal(calls.length, 3);
  assert.equal(next.conversation, a.conversation);
  assert.notEqual(next.run, a.run);
  assert.equal(sibling.run, b.run);
  assert.match(goal().progress, /补查为一行。/);
  assert.equal(goal().attention?.kind, 'acceptance');
  const manual = goals.update(a.goal, { expectedRevision: goal().revision, progress: '我的记录' });
  app.accept({ ...ask('指定续办查字符数'), task: a.id, goal: a.goal, goalRevision: manual.revision });
  await steps(6);
  assert.equal(calls.length, 4);
  assert.equal(goal().progress, '我的记录');
});

test('决策可撤回待派发动作，未写空间名的下一项可独立新建', async (t) => {
  const { app, input, controls, steps, calls } = fixture(t);
  const ask = (text: string) => ({ ...input(text, []), routing: 'task' as const });
  app.accept(ask('只读检查 Cindy'));
  await steps(1);
  assert.equal(app.view().jobs[0].phase, 'queued');
  const next = controls.actions;
  controls.actions = [];
  controls.hold = [app.view().jobs[0].id];
  app.accept(ask('先别做了'));
  await steps(3);
  assert.equal(calls.length, 0);
  assert.equal(app.view().jobs.length, 1);
  assert.equal(app.view().jobs[0].phase, 'blocked');
  controls.actions = next;
  controls.hold = undefined;
  app.accept(ask('在 Cindy 开始另一项检查'));
  await steps(2);
  assert.equal(calls.length, 1);
  app.accept(ask('再开另一项任务'));
  await steps(3);
  assert.equal(calls.length, 2);
  assert.equal(app.view().jobs.length, 3);
});

test('同一空间的目标指令独立于滚动背景，恢复最新事实，答复和决策分别复用缓存前缀', async (t) => {
  const { app, goals, input, action, controls, scope, steps, open, prompts, calls } = fixture(t);
  const make = (title: string) =>
    goals.create({ title, expected: '完成核对', workspaceIds: [scope], requestId: title, status: 'active' });
  const a = make('甲目标'),
    b = make('乙目标');
  const ask = (goal: string, text: string) => ({ ...input(text), goal, goalRevision: goals.read(goal).revision });
  controls.actions = [];
  controls.keys = [];
  controls.window = 17000;
  for (const text of ['XK14：可以开发，不得发布', 'WV97：撤回开发，只读核对']) {
    const msg = ask(a.id, text);
    controls.ids = [msg.id];
    app.accept(msg);
    await steps(1);
  }
  controls.ids = [];
  for (let i = 0; i < 32; i++) {
    app.accept(ask(a.id, `背景${i}：` + '数据'.repeat(250)));
    await steps(1);
  }
  const g = goals.update(a.id, {
    expectedRevision: goals.read(a.id).revision,
    progress: '已初始化',
    nextStep: '查证资料',
    attention: { kind: 'decision', reason: '确定范围' },
  });
  const reboot = open();
  reboot.accept(ask(g.id, '现在进展？'));
  await reboot.step();
  const data = (n: number) => JSON.parse(prompts.at(n)!.split('\n').at(-1)!);
  for (const n of [-2, -1]) {
    const d = data(n);
    assert.deepEqual(d.instructions, ['XK14：可以开发，不得发布', 'WV97：撤回开发，只读核对']);
    assert.doesNotMatch(JSON.stringify(prompts.at(n)!.split('\n').filter(l=>l.startsWith('{"recent":'))), /XK14|背景0：/);
    assert.equal(d.goals[0].progress, '已初始化');
    assert.equal(d.goals[0].nextStep, '查证资料');
    assert.equal(d.goals[0].state, 'decision');
    assert.equal(d.goals[0].reason, '确定范围');
    assert.deepEqual(d.goals[0].next, ['decision', 'active']);
  }
  assert.equal(data(-1).publicAnswer, '我来核对范围。');
  assert.equal(data(-2).publicAnswer, undefined);
  const keys = controls.keys;
  assert.notEqual(keys[0][1], keys[1][1]);
  assert.equal(keys[0][1], keys.at(-2)[1]);
  assert.equal(keys[1][1], keys.at(-1)[1]);
  assert.notEqual(keys[0][0], keys.at(-2)[0]);
  controls.actions = [action()];
  app.accept(ask(b.id, '检查乙'));
  await steps(2);
  assert.equal(keys[0][1], keys.at(-2)[1]);
  for (const value of [...prompts.slice(-2), calls.at(-1).text])
    assert.doesNotMatch(value, /XK14|WV97|已初始化|甲目标/);
  controls.state = [{ goal: a.id, revision: goals.read(a.id).revision, next: 'decision' }];
  app.accept(ask(a.id, '重新核对甲'));
  await steps(2);
  assert.match(calls.at(-1).text, /XK14[\s\S]*WV97/);
  assert.match(calls.at(-1).text, /工作空间规则和技能/);
});
test('自然派发的唯一目标绑定原话，重启重用公开答复，不能将未选中的旧聊天当指令', async (t) => {
  const { app, input, controls, steps, open, prompts, goals } = fixture(t);
  app.accept({ ...input('闲聊标志K77', []), mode: 'chat' });
  await steps(1);
  const msg = input('目标只读Y77');
  controls.ids = [msg.id];
  app.accept(msg);
  await steps(2);
  const g = goals.read(app.view().jobs[0].goal);
  assert.equal(app.view().messages.find((m) => m.id === msg.id)?.goal, g.id);
  const next = { ...input('继续核对'), goal: g.id, goalRevision: g.revision };
  controls.actions = [{}];
  app.accept(next);
  await steps(1);
  const n = prompts.length;
  controls.actions = [];
  await open().step();
  assert.equal(prompts.length, n + 1);
  const d = JSON.parse(prompts.at(-1)!.split('\n').at(-1)!);
  assert.equal(d.publicAnswer, '我来核对范围。');
  assert.deepEqual(d.instructions, [msg.text]);
  assert.match(prompts.at(-1)!, /闲聊标志K77/);
  assert.doesNotMatch(JSON.stringify({...d, recent:undefined}), /K77/);
});
test('明确点名目标且没有派发也可更正；混合目标不群发原文', async (t) => {
  const { goals, app, input, scope, steps, controls, action, calls, prompts } = fixture(t);
  const g = goals.create({ title: '文档整理', expected: '核对', workspaceIds: [scope], requestId: 'docs' });
  const msg = { ...input('「文档整理」改为仅核对，不发布', []), routing: 'task' as const };
  controls.actions = [];
  controls.ids = [msg.id];
  controls.findGoal = '文档整理';
  controls.owner = g.id;
  app.accept(msg);
  await steps(1);
  delete controls.findGoal;
  const facts = JSON.parse(prompts[1]!.split('\n').at(-1)!).lookupResults;
  assert.deepEqual(facts[0].results.map((row:any) => [row.id,row.expected,row.expectedTruncated]), [[g.id,'核对',false]]);
  app.accept({ ...input('回忆要求'), goal: g.id, goalRevision: g.revision });
  await steps(1);
  assert.deepEqual(JSON.parse(prompts.at(-1)!.split('\n').at(-1)!).instructions, [msg.text]);
  controls.actions = [action(), { ...action(), title: '另一个目标' }];
  app.accept(input('两件事'));
  await steps(2);
  assert.equal(calls.length, 0);
  assert.equal(goals.list().tasks.length, 1);
  assert.match(app.view().messages.at(-1)!.text, /分开发送/);
});
test('旧批次已经完成时不再触碰工作台目标', (t) => {
  const { app, root, input } = fixture(t);
  app.accept(input());
  const store = assistantStore(() => root);
  const { stamp, events } = store.inbox();
  assert.ok(store.batch(stamp, events, true, () => []));
  assert.equal(
    store.batch(stamp, events, true, () => assert.fail('旧决策不得更新目标')),
    false,
  );
});

test('目标指令更正后重启，撤回不变成反向授权，原文仍可查', async (t) => {
  const { app, input, goals, scope, controls, steps, open, root, prompts } = fixture(t);
  const g = goals.create({ title: '检查甲', expected: '检查', workspaceIds: [scope], requestId: 'req' });
  const ask = (text: string) => ({ ...input(text), goal: g.id, goalRevision: g.revision });
  controls.actions = [];
  const first = ask('只读核对');
  controls.ids = [first.id];
  app.accept(first);
  await steps(1);
  const change = ask('撤回「只读核对」，改为只看文档');
  controls.ids = [change.id];
  app.accept(change);
  await steps(1);
  const store = assistantStore(() => root);
  assert.deepEqual(store.instructions(g.id), [first.text, change.text]);
  const next = open();
  const withdraw = ask('撤回「只看文档」');
  controls.ids = [withdraw.id];
  next.accept(withdraw);
  await next.step();
  assert.deepEqual(store.instructions(g.id), [first.text, change.text, withdraw.text]);
  assert.equal(store.events([first.id])[0].text, first.text);
  assert.match(prompts.at(-1)!, /撤回不代表反向授权/);
});

test('独立水位只读新增历史，压缩、身份变化和清空后重建', async () => {
  const { assistantWindows } = await import('../../src/modules/workbench/application/assistant-window.ts');
  const w = assistantWindows(),
    reads: number[] = [];
  const all = Array.from({ length: 220 }, (_, i) => ({
    seq: i + 1,
    id: String(i),
    role: 'user' as const,
    text: '文'.repeat(20),
    at: i,
  }));
  const read = (before: number, after: number) => {
    reads.push(after);
    return all
      .filter((e) => e.seq < before && e.seq >= after)
      .reverse()
      .slice(0, 100);
  };
  const view = (role: 'answer' | 'decision', id: string, n: number, size = 60000) =>
    w.recent(role, id, n, size, read, () => true);
  assert.equal(view('answer', 'A', 204).length, 203);
  assert.equal(view('answer', 'A', 206).length, 205);
  assert.equal(reads.at(-1), 204);
  assert.deepEqual(view('decision', 'A', 206), view('answer', 'A', 206));
  assert.equal(reads.at(-1), 0);
  assert.ok(view('answer', 'A', 207, 500).length < 6);
  assert.ok(w.diagnostics().answer!.compactions > 0);
  assert.equal(view('answer', 'A', 208).length, 207);
  view('answer', 'B', 209);
  assert.equal(reads.at(-1), 0);
  w.clear();
  view('answer', 'B', 210);
  assert.equal(reads.at(-1), 0);
});

test('同名多图与文本进入答复和决策，按编号选择原件，新建与续办逐次核对版本', async (t) => {
  const { app, input, controls, action, calls, steps, prompts, goals } = fixture(t);
  const png = (suffix: string) => ({
    name: 'same.png',
    mimeType: 'image/png',
    data: Buffer.from('89504e470d0a1a0a' + suffix, 'hex').toString('base64'),
  });
  const files = [
    png('01'),
    { name: 'note.md', mimeType: 'text/markdown', data: Buffer.from('PRIVATE_NOTE').toString('base64') },
    png('0203'),
  ];
  Object.assign(controls, {
    images: true,
    imagesSeen: [],
    uploads: [],
    actions: [{ ...action(), fileNumbers: [1, 3] }],
  });
  const req = { ...input('在 Cindy 按两张图片执行', []), routing: 'task' as const, files };
  app.accept(req);
  app.accept(req);
  assert.throws(() => app.accept({ ...req, files: [...files].reverse() }), /不同内容/);
  await steps(2);
  const urls = [files[0], files[2]].map((f) => 'data:image/png;base64,' + f.data);
  assert.deepEqual(controls.imagesSeen, [urls, urls]);
  for (const p of prompts.slice(0, 2)) assert.match(p, /PRIVATE_NOTE/);
  assert.deepEqual(
    controls.uploads.map((u: any) => u.expectedRevision),
    ['r1', 'r2'],
  );
  assert.deepEqual(
    controls.uploads.map((u: any) => Buffer.from(u.bytes).toString('base64')),
    [files[0].data, files[2].data],
  );
  assert.deepEqual(calls[0].attachmentIds, ['img0', 'img1']);
  assert.doesNotMatch(calls[0].text, /PRIVATE_NOTE/);
  const [job] = app.view().jobs;
  controls.actions = [{ ...action(), kind: 'continue', goal: job.goal, task: job.id, fileNumbers: [1, 2] }];
  controls.uploads = [];
  app.accept({
    ...input('继续核对这两张图', []),
    routing: 'task',
    goal: job.goal,
    goalRevision: goals.read(job.goal).revision,
    task: job.id,
    files: [files[0], files[2]],
  });
  await steps(2);
  assert.equal(controls.uploads[1].expectedRevision, 'next1');
  assert.deepEqual(calls[1].attachmentIds, ['added1', 'added2']);
  assert.equal(calls[1].sameRunOnly, true);
});

test('未指定空间时仍能读附件，越界编号或跨空间转交不能派发', async (t) => {
  const { app, input, controls, action, calls, steps, prompts, scope, other } = fixture(t);
  const files = [{ name: 'a.txt', mimeType: 'text/plain', data: Buffer.from('NOTE_CONTENT').toString('base64') }];
  assert.throws(() => app.accept({ ...input(), files: Array(9).fill(files[0]) }), /8 份/);
  controls.actions = [];
  app.accept({ ...input('总结', []), routing: 'task', files });
  await steps(1);
  assert.match(prompts[0], /NOTE_CONTENT/);
  assert.equal(prompts.length, 2);
  assert.match(prompts[1], /NOTE_CONTENT/);
  controls.actions = [{ ...action(), fileNumbers: [2] }];
  app.accept({ ...input(), files });
  await steps(3);
  controls.actions = [{ ...action(), fileNumbers: [1] }];
  app.accept({ ...input('检查', [scope, other]), files });
  await steps(3);
  assert.equal(calls.length, 0);
  assert.equal(app.view().jobs.length, 0);
});

test('Google 原生主聊按连接和目录声明看图，上传字节送入选定连接', async t=>{
  const {app,input,controls,steps}=fixture(t);
  const capabilities={text:true,images:false};
  Object.assign(controls,{images:true,imagesSeen:[],generatedAgents:[],provider:'native-antigravity',inference:'none',
    sharing:{kind:'executor-exclusive',executors:['antigravity']},connections:[{id:'antigravity',enabled:true,configPath:'fixture',modelPolicy:{native:{sourceProviders:['native-antigravity'],binding:'account-identity'}},capabilities}]});
  assert.equal((await app.choices()).models[0].images,false);
  capabilities.images=true;
  assert.equal((await app.choices()).models[0].images,true);
  const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNgaGAAAAEEAIFw9selAAAAAElFTkSuQmCC','base64');
  const id=randomUUID(), req=input('查看图片',[]);
  app.upload(id,'test.png','image/png',png,png.length);
  app.accept({...req,mode:'chat',assistant:{...req.assistant,connection:'antigravity'},attachmentIds:[id]});
  await steps(2);
  assert.deepEqual(controls.imagesSeen[0],['data:image/png;base64,'+png.toString('base64')]);
  assert.deepEqual([...new Set(controls.generatedAgents)],['antigravity']);
});

test('独立上传绑定一次：缩图和长文片段用于双通道，执行读取同一原件', async (t) => {
  const { app, input, controls, action, calls, steps, prompts } = fixture(t);
  const image = randomUUID(),
    doc = randomUUID();
  const png = Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), Buffer.alloc(5 * 1024 * 1024)]),
    preview = Buffer.from('ffd8ff00', 'hex');
  const upload = () => app.upload(image, '原图.png', 'image/png', Buffer.concat([png, preview]), png.length);
  upload();
  upload();
  assert.throws(() => app.upload(image, '不同.png', 'image/png', png, png.length), /不同内容/);
  const text = Buffer.from('HEAD_NOTE' + 'a'.repeat(120000) + 'UNREAD_END');
  app.upload(doc, '说明.md', 'text/markdown', text, text.length);
  const req = { ...input('核对图片'), attachmentIds: [image, doc] };
  assert.throws(() => app.accept({ ...req, attachmentIds: [image, randomUUID()] }), /不存在/);
  app.accept(req);
  app.accept(req);
  assert.throws(() => app.accept({ ...req, id: randomUUID() }), /其他消息/);
  app.discard(image);
  Object.assign(controls, { images: true, imagesSeen: [], uploads: [], actions: [{ ...action(), fileNumbers: [1] }] });
  await steps(2);
  assert.equal(calls.length, 1);
  assert.deepEqual(Buffer.from(controls.uploads[0].bytes), png);
  assert.deepEqual(controls.imagesSeen, Array(2).fill(['data:image/jpeg;base64,' + preview.toString('base64')]));
  for (const prompt of prompts.slice(0, 2)) {
    assert.match(prompt, /HEAD_NOTE/);
    assert.match(prompt, /仅开头片段/);
    assert.doesNotMatch(prompt, /UNREAD_END/);
  }
});
test('二进制附件支持20份、拒绝超量、重复和无效内容', async (t) => {
  const { app, input, steps, prompts } = fixture(t);
  const ids = Array.from({ length: 20 }, () => randomUUID());
  for (const id of ids) app.upload(id, 'a.txt', 'text/plain', Buffer.from('HELLO'), 5);
  assert.throws(() => app.upload(randomUUID(), 'a.png', 'image/png', Buffer.from('BAD'), 3));
  assert.throws(() => app.accept({ ...input(), attachmentIds: [...ids, randomUUID()] }));
  assert.throws(() => app.accept({ ...input(), attachmentIds: [ids[0], ids[0]] }));
  app.accept({ ...input('总结', []), routing: 'task', attachmentIds: ids });
  await steps(1);
  assert.equal(prompts[0].split('HELLO').length, 21);
});

test('助手二进制上传在读取前验证授权，33 MiB 文档原件不进入模型提示', async (t) => {
  const { goals, app, input, prompts, steps } = fixture(t);
  const http = developmentWorkbenchHttp(goals, undefined, app),
    id = randomUUID();
  const size = 33 * 1024 * 1024;
  let reads = 0;
  const request = {
    pathname: '/api/v1/development-workbench/assistant/attachments',
    request: {
      method: 'POST',
      headers: {
        'content-type': 'application/octet-stream',
        'x-attachment-name': 'sample.txt',
        'x-attachment-size': String(size),
        'x-attachment-id': id,
        'x-attachment-type': 'text/plain',
      },
    },
    readBinaryBody(limit: number) {
      reads++;
      assert.equal(limit, 100 * 1024 * 1024);
      return Buffer.alloc(size, 65);
    },
  };
  await assert.rejects(
    http.handleTopLevel({
      ...request,
      authorizeMutation() {
        throw Error('denied');
      },
    }),
    /denied/,
  );
  assert.equal(reads, 0);
  const result = await http.handleTopLevel({ ...request, authorizeMutation() {} });
  assert.deepEqual(result, { status: 201, body: { id } });
  app.accept({ ...input('总结', []), routing: 'task', attachmentIds: [id] });
  await steps(1);
  assert.match(prompts[0], /仅开头片段/);
  assert.ok(prompts[0].length < 100000);
});

test('参考与执行空间不同：双角色共享候选，只有实际任务收到原件', async (t) => {
  const { input, app, scope, other, controls, steps, prompts, calls, action, goals } = fixture(t);
  controls.names = { [scope]: 'Cindy', [other]: 'Buildr' };
  const goal = goals.create({
    title: '助手页面',
    expected: '调整会话',
    workspaceIds: [other],
    status: 'active',
    requestId: 'live',
  });
  controls.findGoal = '助手页面';
  controls.actions = [{ ...action(other), goal: goal.id, fileNumbers: [1] }];
  controls.uploads = [];
  app.accept({
    ...input('把助手的目标页改成截图这样（参考 Cindy Agent Bot）', []),
    routing: 'task',
    files: [{ name: 'example.txt', mimeType: 'text/plain', data: Buffer.from('示例').toString('base64') }],
  });
  await steps(2);
  assert.ok(!prompts[0].includes(goal.id));
  assert.equal(prompts.length,3);
  for (const prompt of prompts.slice(1)) {
    const ctx = JSON.parse(prompt.split('\n').at(-1)!);
    const snapshot = ctx.lookupResults ? JSON.parse(prompt.split('\n\n').at(-2)!.split('\n').at(-1)!) : ctx;
    assert.deepEqual(Object.fromEntries(Object.entries(controls.lastDirectory).map(([k,v]:any)=>[k,v.name])), controls.names);
    assert.ok(prompt.includes(goal.id));
    assert.match(prompt, /参考、对比/);
  }
  assert.equal(calls.length, 1);
  assert.equal(app.view().jobs[0].scope, other);
  assert.equal(controls.uploads.length, 1);
});

test('追加与首轮结果交错：两轮独立留存，重启目标复核及未点名追问能看到两份回报', async (t) => {
  const { input, app, scope, other, controls, steps, prompts, calls, action, views, root, open } = fixture(t);
  const ask = (text: string) => ({ ...input(text, []), routing: 'task' as const });
  controls.names = { [scope]: 'Cindy', [other]: 'Buildr' };
  controls.reads = [];
  app.accept(ask('检查引用交互'));
  await steps(2);
  const j = app.view().jobs[0],
    v = views.get(j.conversation!);
  controls.finals = { [j.run!]: 'R1：页面实际属于 Buildr' };
  controls.actions = [{ ...action(), kind: 'continue', goal: j.goal, task: j.id }];
  app.accept(ask('补充，核查图标'));
  v.run.status = 'completed';
  v.revision = randomUUID();
  for (let i = 0; i < 6 && calls.length < 2; i++) await steps(1);
  assert.equal(calls.length, 2);
  assert.notEqual(v.run.id, j.run);
  assert.ok(prompts.some((p) => p.includes('R1：页面实际属于 Buildr') && p.includes('补充，核查图标')));
  controls.finals[v.run.id] = 'R2：这里只是参考实现';
  controls.verdict = 'wait';
  controls.summary = '请核对实际归属';
  const reboot = open();
  for (let i = 0; i < 7; i++) await reboot.step();
  const rows = assistantStore(() => root).receipts([j.id]);
  assert.equal(rows.length, 2);
  assert.equal(rows[0].run, v.run.id);
  assert.equal(rows[1].run, j.run);
  assert.deepEqual(controls.reads, [j.run, v.run.id]);
  const review = prompts.find((p) => p.includes('goal_review') && p.includes('R2：'));
  assert.ok(review?.includes('R1：'));
  assert.equal(reboot.view().messages.filter((m) => m.text === controls.summary).length, 1);
  assert.equal(reboot.view().jobs[0].phase, 'blocked');
  controls.actions = [];
  reboot.accept(ask('为什么到 Cindy 了？'));
  await reboot.step();
  for (const prompt of prompts.slice(-2)) {
    assert.match(prompt, /R1：/);
    assert.match(prompt, /R2：/);
    assert.match(prompt, /请核对实际归属/);
  }
});

test('自动纠错另开执行且不转旧附件；原空间绑定、证据和目标保留，最终只交付一次', async (t) => {
  const { app, input, action, scope, other, views, steps, calls, controls, goals, prompts } = fixture(t);
  controls.names = { [scope]: 'Cindy', [other]: 'Buildr' };
  controls.uploads = [];
  controls.actions = [{ ...action(scope), fileNumbers: [1] }];
  app.accept({
    ...input('核对助手界面，参考 Cindy', []),
    routing: 'task',
    files: [{ name: 'a.txt', mimeType: 'text/plain', data: Buffer.from('PRIVATE_NOTE').toString('base64') }],
  });
  await steps(2);
  const j = app.view().jobs[0],
    v = views.get(j.conversation!);
  controls.finals = { [j.run!]: '未改动，实际在 Buildr' };
  controls.review = {
    verdict: 'reroute',
    scope: other,
    task: j.id,
    summary: '实际所属为 Buildr',
    brief: '只读核查助手',
  };
  v.run.status = 'completed';
  v.revision = randomUUID();
  await steps(5);
  const [old, next] = app.view().jobs;
  assert.equal(calls.length, 2);
  assert.equal(old.scope, scope);
  assert.deepEqual(goals.read(j.goal).workspaceIds, [other]);
  assert.equal(old.conversation, j.conversation);
  assert.equal(next.goal, j.goal);
  assert.equal(next.scope, other);
  assert.notEqual(next.conversation, old.conversation);
  assert.deepEqual(calls[1].attachmentIds, []);
  assert.doesNotMatch(calls[1].text, /PRIVATE_NOTE/);
  controls.review = undefined;
  controls.summary = '已核查两边的证据';
  const nv = views.get(next.conversation!);
  nv.run.status = 'completed';
  nv.revision = randomUUID();
  await steps(7);
  assert.match(prompts.at(-1)!, /实际在 Buildr/);
  assert.equal(goals.read(j.goal).attention?.kind, 'acceptance');
  assert.equal(app.view().messages.filter((m) => m.text === controls.summary).length, 1);
  controls.actions = [];
  app.accept({ ...input('刚才为什么改派？', []), routing: 'task' });
  await steps(1);
  for (const prompt of prompts.slice(-2)) {
    const ctx = JSON.parse(prompt.split('\n').at(-1)!);
    assert.ok(ctx.receipts.some((r: any) => r.task === old.id && r.superseded && r.final.includes('实际在 Buildr')));
    assert.ok(!ctx.tasks.some((r: any) => r.id === old.id));
  }
});

test('显式范围不能自动跨空间，回报不得作为用户授权', async (t) => {
  const { app, input, scope, other, views, steps, calls, controls, goals } = fixture(t);
  app.accept(input('仅查当前空间', [scope]));
  await steps(2);
  const j = app.view().jobs[0],
    v = views.get(j.conversation!);
  controls.review = { verdict: 'reroute', scope: other, task: j.id };
  v.run.status = 'completed';
  v.revision = randomUUID();
  await steps(6);
  assert.equal(calls.length, 1);
  assert.equal(app.view().jobs[0].phase, 'blocked');
  assert.deepEqual(goals.read(j.goal).workspaceIds, [scope]);
});

test('迟到回执重启后按原轮补查，等待不耗预算，不重发', async (t) => {
  const { app, input, views, steps, controls, open, root, calls } = fixture(t);
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  app.accept(input());
  await steps(2);
  const j = app.view().jobs[0],
    v = views.get(j.conversation!);
  v.run.status = 'completed';
  v.revision = randomUUID();
  controls.finals = { [j.run!]: '' };
  controls.reads = [];
  await steps(5);
  assert.equal(app.view().jobs[0].phase, 'waiting');
  assert.equal(app.view().jobs[0].attempts, 0);
  assert.deepEqual(controls.reads, [j.run]);
  assert.equal(assistantStore(() => root).receipts([j.id]).length, 0);
  const reboot = open();
  controls.finals[j.run!] = '迟到的结果';
  t.mock.timers.tick(31000);
  for (let n = 0; n < 6; n++) await reboot.step();
  assert.equal(reboot.view().jobs[0].phase, 'delivered');
  assert.equal(calls.length, 1);
  assert.deepEqual(controls.reads, [j.run, j.run]);
  assert.equal(assistantStore(() => root).receipts([j.id])[0].final, '迟到的结果');
});

test('同一轮追加只收一个最终回报，保留两次受理身份', async (t) => {
  const { app, input, steps, controls, action, goals, views, root } = fixture(t);
  app.accept(input());
  await steps(2);
  const j = app.view().jobs[0],
    view = views.get(j.conversation!);
  controls.actions = [{ ...action(), kind: 'continue', goal: j.goal, task: j.id }];
  app.accept({ ...input('也检查取消引用'), task: j.id, goal: j.goal, goalRevision: goals.read(j.goal).revision });
  await steps(2);
  view.run.status = 'completed';
  view.revision = randomUUID();
  await steps(6);
  const receipts = assistantStore(() => root).receipts([j.id]);
  assert.equal(receipts.length, 1);
  assert.equal(new Set(receipts[0].requests).size, 2);
  assert.equal(receipts[0].sources.length, 2);
});

test('目标决策期间用户撤回：旧补办不生效，已收回报不会丢失', async (t) => {
  const { app, input, steps, controls, calls, views, goals, root } = fixture(t);
  app.accept(input());
  await steps(2);
  const j = app.view().jobs[0],
    v = views.get(j.conversation!);
  v.run.status = 'completed';
  v.revision = randomUUID();
  controls.verdict = 'follow';
  controls.onReview = () => {
    controls.onReview = undefined;
    const event = { ...input('停止补办'), goal: j.goal, goalRevision: goals.read(j.goal).revision };
    controls.actions = [];
    controls.ids = [event.id];
    app.accept(event);
  };
  await steps(8);
  assert.equal(calls.length, 1);
  assert.equal(assistantStore(() => root).receipts([j.id]).length, 1);
  assert.equal(app.view().jobs[0].phase, 'blocked');
  assert.equal(app.view().jobs[0].attempts, 0);
});

test('轮询之间执行对话又结束两轮：按原轮核对，不把中间进度或其他轮次当交付', async (t) => {
  const { app, input, steps, views, root, controls, prompts } = fixture(t);
  app.accept(input());
  await steps(2);
  const j = app.view().jobs[0],
    v = views.get(j.conversation!);
  const middle = randomUUID(),
    last = randomUUID();
  controls.reads = [];
  controls.finals = { [j.run!]: '原答复', [middle]: '中间答复', [last]: '最新答复' };
  for (const id of [j.run, middle, middle, last])
    v.entries.push({
      sequence: v.entries.length + 1,
      runId: id,
      role: 'assistant',
      kind: 'message',
      text: '不能作为结果的进度',
    });
  v.run.id = last;
  v.run.status = 'completed';
  v.revision = randomUUID();
  await steps(8);
  assert.deepEqual(controls.reads, [j.run, middle, last]);
  const receipts = assistantStore(() => root).receipts([j.id]);
  assert.equal(receipts.length, 3);
  assert.deepEqual(receipts.find((r) => r.run === middle)?.requests, []);
  const prompt = prompts.at(-1)!;
  for (const text of Object.values(controls.finals) as string[]) assert.ok(prompt.includes(text));
  assert.doesNotMatch(prompt, /不能作为结果的进度/);
});

test('纠错或复核授权不充分时不重试；用户已编辑的归属和进度原样保留', async (t) => {
  const { app, input, scope, other, goals, views, steps, controls, calls } = fixture(t);
  app.accept({ ...input('查证这处页面', []), routing: 'task' });
  await steps(2);
  const j = app.view().jobs[0],
    v = views.get(j.conversation!);
  const before = goals.update(j.goal, {
    expectedRevision: goals.read(j.goal).revision,
    progress: '由我处理',
    workspaceIds: [scope],
  });
  v.run.status = 'completed';
  v.revision = randomUUID();
  controls.review = { verdict: 'reroute', scope: other, task: j.id };
  await steps(6);
  assert.equal(calls.length, 1);
  assert.equal(goals.read(j.goal).progress, '由我处理');
  assert.equal(goals.read(j.goal).revision, before.revision);
});

test('目标复核可以新建独立只读检查，汇合两份证据只交付一次', async (t) => {
  const { app, input, steps, controls, views, calls, goals } = fixture(t);
  app.accept(input('核对结果并独立复查'));
  await steps(2);
  const [primary] = app.view().jobs;
  const first = views.get(primary.conversation!);
  controls.review = { verdict: 'review', task: primary.id, brief: '只读比对', summary: '还需独立复核' };
  first.run.status = 'completed';
  first.revision = randomUUID();
  await steps(4);
  const second = app.view().jobs[1];
  assert.ok(second.review);
  assert.equal(second.scope, primary.scope);
  assert.notEqual(primary.conversation, second.conversation);
  assert.match(calls[1].text, /独立复核，只读/);
  assert.ok(!goals.read(primary.goal).attention);
  const v = views.get(second.conversation!);
  v.run.status = 'completed';
  v.revision = randomUUID();
  controls.review = undefined;
  controls.summary = '已比对两份结果';
  await steps(7);
  assert.equal(calls.length, 2);
  assert.equal(goals.read(primary.goal).attention?.kind, 'acceptance');
  assert.equal(app.view().messages.filter((m) => m.text === controls.summary).length, 1);
});

test('历史截图不决定当前归属：答复、决策和目标复核保留时间、来源和待验收事实', async (t) => {
  const { app, input, steps, views, scope, other, controls, prompts, open, root, goals } = fixture(t);
  controls.names = { [scope]: 'Buildr', [other]: 'Cindy' };
  const first = { ...input('核对页面', []), routing: 'task' as const };
  app.accept(first);
  await steps(2);
  const j = app.view().jobs[0],
    v = views.get(j.conversation!);
  v.run.status = 'completed';
  v.revision = randomUUID();
  controls.finals = { [j.run!]: '执行工作已完成，无待办' };
  await steps(5);
  const r = assistantStore(() => root).receipts([j.id])[0],
    parse = (p: string) => JSON.parse(p.split('\n').at(-1)!);
  const review = parse(prompts.at(-1)!);
  assert.equal(review.goalId, j.goal);
  assert.equal(review.status, 'active');
  assert.equal(review.tasks[0].receipt.receivedAt, r.receivedAt);
  assert.ok(Date.parse(r.receivedAt!));
  assert.equal(review.original[0].id, first.id);
  assert.match(prompts.at(-1)!, /不替用户验收/);
  const goal = goals.read(j.goal);
  assert.equal(goal.attention?.kind, 'acceptance');
  assert.equal(goal.status, 'active');
  const next = open();
  controls.images = true;
  controls.actions = [];
  const follow = {
    ...input('图里怎么派到了 Cindy？', []),
    routing: 'task' as const,
    files: [
      { name: 'old.png', mimeType: 'image/png', data: Buffer.from('89504e470d0a1a0a', 'hex').toString('base64') },
    ],
  };
  next.accept(follow);
  await next.step();
  for (const p of prompts.slice(-2)) {
    const data = parse(p);
    const recent = p
      .split('\n')
      .filter((line) => line.startsWith('{"recent":'))
      .flatMap((line) => JSON.parse(line).recent);
    assert.match(p, /不是附件拍摄时间/);
    assert.match(p, /已交付待用户验收/);
    assert.equal(data.receipts[0].workspace, 'Buildr');
    assert.equal(data.receipts[0].scope, scope);
    assert.equal(data.receipts[0].receivedAt, r.receivedAt);
    assert.deepEqual(data.receipts[0].sources, [first.id]);
    assert.equal(data.tasks[0].run, j.run);
    assert.equal(data.goals[0].state, 'acceptance');
    assert.equal(data.goals[0].updatedAt, goal.updatedAt);
    assert.ok(
      recent.some((m: any) => m.id === first.id && m.recordedAt === review.original[0].recordedAt),
    );
    assert.equal(data.tasks[0].goal, j.goal);
    assert.equal(data.tasks[0].id, j.id);
    assert.ok(recent.some((m: any) => m.id === data.tasks[0].summaryMessage));
    assert.equal(data.current[0].id, follow.id);
    assert.ok(Date.parse(data.current[0].recordedAt));
    assert.equal(data.current[0].files[0].name, 'old.png');
  }
  assert.equal(next.view().jobs.length, 1);

  const store = assistantStore(() => root);
  const old = { ...r, run: randomUUID(), status: 'historical', final: '旧回报' };
  delete old.receivedAt;
  delete old.workspaceName;
  assert.ok(store.collect(store.jobs()[0], old));
  const resumed = open();
  controls.findGoal = j.goal;
  resumed.accept({ ...input('核对两轮回报', []), routing: 'task' as const });
  await resumed.step();
  for (const p of prompts.slice(-2)) {
    const data = parse(p);
    if (data.lookupResults) { assert.ok(p.includes(j.goal)); continue; }
    const legacy = data.receipts.find((item: any) => item.run === old.run);
    assert.equal(legacy.scope, scope);
    assert.equal(legacy.receivedAt, undefined);
    assert.equal(legacy.workspace, undefined);
    assert.equal(data.tasks[0].run, j.run);
  }
});

test('停止后直接继续：按新轮回报复核，排队不承诺，受理后回流并只交付一次', async (t) => {
  const { app, input, steps, views, controls, prompts, calls, goals } = fixture(t);
  app.accept(input());
  await steps(2);
  const j = app.view().jobs[0],
    v = views.get(j.conversation!);
  v.run.status = 'stopped';
  v.revision = randomUUID();
  await steps(1);
  assert.equal(app.view().jobs[0].phase, 'blocked');
  const run = randomUUID(),
    createdAt = new Date().toISOString();
  v.run = { ...v.run, id: run, status: 'running' };
  v.revision = randomUUID();
  v.entries.push({ sequence: 2, role: 'user', kind: 'message', text: '继续', createdAt, runId: run });
  await steps(1);
  controls.verdict = 'follow';
  controls.summary = '马上开始补查';
  v.run.status = 'completed';
  v.revision = randomUUID();
  await steps(2);
  const evidence = JSON.parse(prompts.at(-1)!.split('\n').at(-1)!);
  assert.deepEqual(evidence.tasks[0].interventions, [{ sequence: 2, run, recordedAt: createdAt, text: '继续' }]);
  assert.equal(app.view().jobs[0].phase, 'queued');
  assert.doesNotMatch(JSON.stringify(app.view().messages), /马上开始补查/);
  controls.verdict = 'deliver';
  controls.summary = '已核对缺口';
  await steps(6);
  assert.equal(calls.length, 2);
  assert.match(calls[1].text, /【Buildr 调度上下文 · 自动补办】/);
  assert.doesNotMatch(calls[1].text, /### 直接介入记录/);
  assert.equal(app.view().jobs[0].conversation, j.conversation);
  assert.match(prompts.at(-1)!, /"acceptedAction":\{"kind":"continue"/);
  assert.equal(goals.read(j.goal).attention?.kind, 'acceptance');
  assert.equal(app.view().messages.filter((m) => m.text === controls.summary).length, 1);
});

for (const historical of [false,true]) test(`拒绝原因回传而非承诺；重启显式重审原回报不重放，旧版本不可再次受理：历史停止=${historical}`, async (t) => {
  const { app, input, steps, views, controls, prompts, calls, open, goals } = fixture(t);
  app.accept(input());
  await steps(2);
  const j = app.view().jobs[0],
    v = views.get(j.conversation!);
  v.run.status = 'completed';
  v.revision = randomUUID();
  if (historical) {
    const old = {...v.run, id:randomUUID(), participantId:randomUUID(), status:'unknown', stopRequested:true,
      resourcesReleased:true, executionState:'unknown', tools:[{id:'old',label:'command',status:'unknown'}]};
    v.retainedRuns = [old];
    v.stopRequest = {id:randomUUID(),runIds:[old.id],createdAt:new Date().toISOString()};
  }
  controls.review = { verdict: 'follow', safe: false, summary: '将自动执行未授权操作' };
  await steps(4);
  assert.match(prompts.at(-1)!, /"accepted":false/);
  assert.equal(calls.length, 1);
  const blocked = app.view().jobs[0];
  assert.match(blocked.detail!, /未派发.*原授权/);
  assert.doesNotMatch(JSON.stringify(app.view().messages), /将自动执行/);
  const resumed = open();
  const req = { id: j.id, version: blocked.version, action: 'recheck' as const };
  await resumed.control(req);
  await assert.rejects(resumed.control(req), /已变化/);
  assert.equal(calls.length, 1);
  controls.review = { verdict: 'follow', brief: '只补缺口', missingRequired: ['缺少说明来源'] };
  controls.coverage = (data: any) => data.coverageKeys.map((key: string) => ({key,
    status: key === 'expected' ? 'open' : 'met', basis: '仅缺说明来源'}));
  await resumed.step();
  assert.equal(resumed.view().jobs[0].phase, 'queued');
  assert.match(prompts.at(-1)!, /"recheckRun":"/);
  controls.review = controls.coverage = undefined;
  for (let n = 0; n < 6; n++) await resumed.step();
  assert.equal(calls.length, 2);
  assert.match(calls[1].text, /只补缺口/);
  assert.equal(goals.read(j.goal).attention?.kind, 'acceptance');
});

test('复核期间执行对话新增撤回，丢弃旧决定，按最新输入等待', async (t) => {
  const { app, input, steps, views, controls, calls, prompts } = fixture(t);
  app.accept(input());
  await steps(2);
  const j = app.view().jobs[0],
    v = views.get(j.conversation!);
  v.run.status = 'completed';
  v.revision = randomUUID();
  controls.verdict = 'follow';
  controls.onReview = () => {
    controls.onReview = undefined;
    v.revision = randomUUID();
    v.entries.push({ sequence: 2, role: 'user', kind: 'message', text: '不要补查', runId: v.run.id });
  };
  await steps(2);
  controls.verdict = 'wait';
  controls.summary = '按最新要求停止补查';
  await steps(5);
  assert.match(prompts.at(-1)!, /不要补查/);
  assert.equal(calls.length, 1);
  assert.equal(app.view().jobs[0].phase, 'blocked');
});

test('补办已排队但原执行版本变化，不投递旧决定', async (t) => {
  const { app, input, steps, views, controls, calls } = fixture(t);
  app.accept(input());
  await steps(2);
  const j = app.view().jobs[0],
    v = views.get(j.conversation!);
  v.run.status = 'completed';
  v.revision = randomUUID();
  controls.verdict = 'follow';
  await steps(2);
  assert.equal(app.view().jobs[0].phase, 'queued');
  v.revision = randomUUID();
  await steps(1);
  assert.equal(calls.length, 1);
  assert.match(app.view().jobs[0].detail!, /未发送旧补办/);
  assert.equal(app.view().jobs[0].canRecheck, false);
});

test('主聊只展示整理后的回报，引用原话，临时状态随请求结束', async (t) => {
  const { app, controls, steps, input, views, prompts, goals } = fixture(t);
  controls.summary = '内部核对事实';
  controls.report = '第 3 节证据齐全。';
  const source = input('请核对第三节');
  app.accept(source);
  assert.equal(app.view().activity, 'waiting');
  const stages: (string | undefined)[] = [];
  controls.observeActivity = () => stages.push(app.view().activity);
  const revision = app.view().activityRevision;
  const pending = app.waitForActivity(revision, new AbortController().signal);
  const processing = app.step();
  assert.equal(app.view().activity, 'thinking');
  assert.deepEqual(await pending, { changed: true });
  await processing;
  await steps(1);
  assert.deepEqual(stages, ['answer', 'decision']);
  const cancel = new AbortController();
  const idle = app.waitForActivity(app.view().activityRevision, cancel.signal);
  cancel.abort();
  assert.deepEqual(await idle, { changed: false });
  assert.match(prompts[0], /一句短句/);
  assert.equal(app.view().activity, undefined);
  const v = [...views.values()][0];
  v.run.status = 'completed';
  v.revision = randomUUID();
  let stage;
  controls.onReport = () => {
    stage = app.view().activity;
  };
  await steps(5);
  assert.equal(stage, 'report');
  assert.deepEqual(stages, ['answer', 'decision', 'check', 'report']);
  assert.equal(app.view().activity, undefined);
  assert.deepEqual(
    app.view().messages.map((m) => m.text),
    ['请核对第三节', '我来核对范围。', controls.report],
  );
  const report = app.view().messages.at(-1)!;
  assert.equal(report.quote, '请核对第三节');
  assert.equal(report.quoteId, source.id);
  assert.deepEqual(app.location({ goal: report.goal! }), { id: report.id, seq: report.seq });
  assert.equal(app.location({ goal: randomUUID() }), null);
  const detail = goals.read(report.goal!);
  assert.equal(detail.progressMessage, report.id);
  assert.equal(goals.update(detail.id, { expectedRevision: detail.revision, progress: '手动修改' }).progressMessage, undefined);
});

test('整理答复失败不泄露决策摘要或重发任务', async (t) => {
  const { app, controls, steps, input, views, calls } = fixture(t);
  app.accept(input());
  await steps(2);
  const v = [...views.values()][0];
  v.run.status = 'completed';
  v.revision = randomUUID();
  controls.onReport = () => { throw new Error('offline'); };
  await steps(5);
  assert.equal(app.view().jobs[0].phase, 'blocked');
  assert.match(app.view().messages.at(-1)!.text, /暂时无法整理答复/);
  assert.equal(app.view().messages.at(-1)!.role, 'notice');
  assert.equal(app.view().messages.at(-1)!.visible, true);
  assert.equal(app.view().messages.at(-1)!.readings, undefined);
  assert.equal(calls.length, 1);
  assert.equal(app.view().activity, undefined);
  const job=app.view().jobs[0];
  assert.equal(job.replyIssue,'transport');
  let reviews=0;
  controls.onReview=()=>reviews++;
  controls.onReport=undefined;
  controls.report='已落实字号调整，可在本机查看。';
  const retry={id:job.id,version:job.version,goalRevision:job.recheckRevision,action:'retryReply' as const};
  await app.control(retry);
  await assert.rejects(app.control(retry));
  await steps(4);
  assert.equal(app.view().messages.at(-1)!.text,controls.report);
  assert.equal(app.view().jobs[0].phase,'delivered');
  assert.equal(reviews,0);
  assert.equal(calls.length,1);
});

test('整理期间收到新要求，旧答复不发布', async (t) => {
  const { app, controls, steps, input, views } = fixture(t);
  app.accept(input());
  await steps(2);
  const v = [...views.values()][0];
  v.run.status = 'completed';
  v.revision = randomUUID();
  controls.report = '过时的结论';
  controls.onReport = () => app.accept(input('只看第一节'));
  await steps(2);
  assert.equal(app.view().messages.at(-1)!.text, '只看第一节');
  assert.ok(!app.view().messages.some(m => m.text === controls.report));
});
for (const fail of [false,true]) test(`跨空间原会话收尾后${fail?'部分隐藏失败时回退':'全部归档才完成目标'}`,async t=>{
 const {app,input,steps,views,controls,action,scope,other,goals,calls}=fixture(t);
 controls.actions=[action(),action(other)];
 app.accept(input('分别执行',[scope,other]));await steps(2);
 for(const v of views.values()){
 v.run.status='completed';v.revision=randomUUID();v.entries.push({sequence:2,kind:'tool'});
 }
 await steps(7);
 const goal=goals.read(app.view().jobs[0].goal);
 controls.lifecycle={goal:goal.id,mode:'finish', archiveRequested:true};controls.actions=[];controls.review={archiveReady:true};
 if(fail)controls.fail=app.view().jobs[1].conversation;
 app.accept({...input('收尾归档',[scope,other]),goal:goal.id,goalRevision:goal.revision});await steps(10);
 const detail=app.view().messages.slice(-3).map(x=>x.text).join('/');
 assert.equal(calls.length,4,detail);
 assert.ok(calls.slice(2).every(c=>c.text.includes('内置规则')));
 for(const call of calls.slice(2)) assert.doesNotMatch(call.text,/只负责本空间/);
 assert.equal(goals.read(goal.id).status,fail?'active':'completed',detail);
 assert.ok([...views.values()].every(v=>!!v.hidden===!fail));
 assert.ok(app.view().jobs.every(j=>!!j.archived===!fail));
 assert.ok([...views.values()].every(v=>!!v.archived===!fail));
 if (!fail) {
   const closed = goals.read(goal.id);
   assert.throws(() => app.accept({...input('再改'), goal:goal.id, goalRevision:closed.revision}), /目标已结束/);
   assert.throws(() => goals.update(goal.id,{expectedRevision:closed.revision,progress:'再改'}), /仅可查阅/);
   const first = goals.history({goal:goal.id,limit:1});
   assert.ok(first.nextCursor);
   const second = goals.history({goal:goal.id,cursor:first.nextCursor,limit:1});
   assert.notEqual(first.items[0]!.run, second.items[0]!.run);
   assert.ok(goals.history({goal:goal.id,q:'分别执行'}).items.length);
   assert.equal(goals.history({goal:goal.id,q:'无关的词'}).items.length,0);
   assert.equal(goals.read(goal.id).revision,closed.revision);
 } else assert.equal(goals.history({goal:goal.id}).items.length,0);
});
for(const idle of [false,true])test(`非变更目标${idle?'静置复核':'短指令收尾'}不重派`,async t=>{
 const {app,input,steps,views,controls,goals,calls}=fixture(t);
 t.mock.timers.enable({apis:['Date'],now:Date.now()});
 controls.review={retention:'idle'};
 app.accept(input());await steps(2);const v=[...views.values()][0];v.run.status='completed';v.revision=randomUUID();await steps(6);
 const goal=goals.read(app.view().jobs[0].goal);
 controls.actions=[];controls.review={archiveReady:true};
 if(idle)t.mock.timers.tick(86400001);else { controls.lifecycle={goal:goal.id,mode:'finish', archiveRequested:true}; app.accept({...input('收尾归档'),goal:goal.id,goalRevision:goal.revision}); }
 await steps(7);
 if(idle){assert.equal(goals.read(goal.id).status,'active');assert.ok(!v.hidden);assert.equal(calls.length,1);return;}
 assert.equal(calls.length,1);assert.equal(goals.read(goal.id).status,'completed',app.view().messages.slice(-3).map(x=>x.text).join('/'));assert.equal(v.hidden,true);
});
for(const text of ['可以收尾归档吗？','不要归档','仅归档','确认收尾','收尾归档'])test(`工具只读与目标授权：${text}`,async t=>{
 const {app,input,steps,views,controls,goals,calls}=fixture(t);
 controls.review={noChanges:true};app.accept(input());await steps(2);
 const v=[...views.values()][0];v.run.status='completed';v.revision=randomUUID();v.entries.push({sequence:2,kind:'tool'});await steps(6);
 const goal=goals.read(app.view().jobs[0].goal);
 // 意图判断交由决策模型：咨询/否定不返回 lifecycle，确认/归档才返回 lifecycle。
 const decided=['仅归档','确认收尾','收尾归档'].includes(text);
 controls.lifecycle=decided?{goal:goal.id,archiveRequested:text==='收尾归档',mode:text==='仅归档'?'archive':'finish'}:undefined;controls.actions=[];controls.review={archiveReady:true};
 if(text==='确认收尾') controls.onVisibility=(hidden:boolean)=>{if(hidden)app.accept({...input('暂停归档'),mode:'chat',goal:goal.id,goalRevision:goal.revision})};
 app.accept(input(text));await steps(8);
 const success=['仅归档','收尾归档'].includes(text);
 if (success) {
   const notice = app.view().messages.at(-1)!;
   assert.equal(notice.role, 'notice');
   assert.equal(notice.visible, false);
   assert.equal(notice.noticeSummary, undefined);
   assert.match(notice.text, /归档 1 个执行会话/);
 }
 assert.equal(calls.length,1);assert.equal(goals.read(goal.id).status,success?'completed':'active');assert.equal(!!v.hidden,success);
});

test('目标完成不含取消，跨状态检索和分页包含取消，引用取消目标仅讨论，旧版本拒收', async (t) => {
  const { goals, input, app, steps, calls, prompts } = fixture(t);
  const create = (title: string) => goals.create({ title, expected: '保留上下文', requestId: randomUUID() });
  create('仍活跃');
  const closed = ['completed', 'abandoned'].map((status) => {
    const goal = create(status);
    return goals.changeStatus(goal.id, { expectedRevision: goal.revision, status, reason: '已结束' });
  });
  const page = goals.list({ status: 'closed', limit: 1 });
  assert.ok(!page.nextCursor);
  assert.deepEqual(page.tasks.map(g=>g.status),['completed']);
  const all = goals.list({status:'all',q:'保留上下文',limit:1});
  assert.ok(all.nextCursor);
  const next = goals.list({status:'all',q:'保留上下文',limit:1,cursor:all.nextCursor});
  assert.deepEqual([...all.tasks,...next.tasks].map(g=>g.status).sort(),['abandoned','completed']);
  assert.equal(all.facets.statuses.all,3);
  assert.equal(all.facets.statuses.completed,1);
  assert.equal(goals.list({ status: 'completed' }).tasks.length, 1);
  const goal = closed[1]!;
  const message = { ...input('为何结束', []), routing: 'task' as const, mode: 'chat' as const, goal: goal.id, goalRevision: goal.revision };
  assert.throws(() => app.accept({ ...message, goalRevision: goal.revision - 1 }), /目标已变化/);
  app.accept(message);
  await steps(2);
  assert.ok(prompts.some((text) => text.includes(goal.id) && text.includes('保留上下文')));
  assert.equal(app.view().messages.find((m) => m.id === message.id)?.goal, goal.id);
  assert.equal(calls.length, 0);
  assert.equal(goals.read(goal.id).status, 'abandoned');
});

test('多个开放目标时短收尾交由决策模型判断并携带未挂目标的共享主聊历史；不能从手动完成绕过归档', async t => {
  const { app, input, steps, controls, goals, calls, scope, views, prompts } = fixture(t);
  app.accept(input()); await steps(2);
  const v = [...views.values()][0]; v.run.status = 'completed'; v.revision = randomUUID(); await steps(6);
  const goal = goals.read(app.view().jobs[0]!.goal);
  assert.throws(() => goals.changeStatus(goal.id, { expectedRevision:goal.revision, status:'completed', reason:'完成' }), /跳过/);
  const closed = goals.create({title:'已结束目标', expected:'不泄漏', workspaceIds:[scope], status:'active'});
  goals.changeStatus(closed.id, { expectedRevision:closed.revision, status:'abandoned', reason:'已取消' });
  goals.create({title:'另一个目标', expected:'核实结果', workspaceIds:[scope], status:'active'});
  // 先发一条不挂目标的普通讨论，模拟用户上一轮在聊收尾结论
  controls.actions = [];
  app.accept(input('要不要继续完善，不行就收尾吧')); await steps(4);
  // 紧接着直接说短词「收尾」：无目标选择且存在多个开放目标，决策模型返回 lifecycle 时应直接受理
  controls.lifecycle = {goal:goal.id,mode:'finish', archiveRequested:true}; controls.actions=[]; controls.review={archiveReady:true};
  app.accept(input('收尾')); await steps(8);
  const decisionPrompt = prompts.findLast(p => p.includes('"current":[') && p.includes('收尾') && p.includes('lifecycles')) ?? '';
  assert.match(decisionPrompt, /要不要继续完善，不行就收尾吧/, '共享主聊未挂目标的普通提问应进入决策历史');
  assert.match(decisionPrompt, /我来核对范围/, '共享主聊未挂目标的普通答复应进入决策历史');
  assert.doesNotMatch(decisionPrompt, /不泄漏/, '已结束目标不应混入决策上下文');
  assert.ok(!app.view().messages.some(m=>m.text.includes('已停止本批调度')));
  assert.equal(goals.read(goal.id).status,'completed');
  assert.equal(!!v.hidden,true);
  assert.equal(calls.length,1);
});

test('决策模型认为收尾目标不明确时正常澄清，不抛停止调度报错', async t => {
  const { app, input, steps, controls, goals, calls, scope } = fixture(t);
  app.accept(input()); await steps(2);
  const goal = goals.read(app.view().jobs[0]!.goal);
  goals.create({title:'另一个目标', expected:'核实结果', workspaceIds:[scope], status:'active'});
  controls.lifecycle = undefined; controls.actions = []; controls.question = '请确认要收尾哪个目标？';
  app.accept(input('收尾')); await steps(5);
  assert.ok(app.view().messages.some(m => m.role === 'assistant' && m.userQuestion === 'clarification'));
  assert.equal(calls.length,1);
  assert.equal(goals.read(goal.id).status,'active');
  assert.ok(!app.view().messages.some(m=>m.text.includes('已停止本批调度')));
});

async function archivedFixture(t: TestContext, multiple = false) {
  const f = fixture(t);
  const {app,input,steps,views,controls,goals}=f;
  const scopes = multiple ? [f.scope,f.other] : [f.scope];
  if (multiple) controls.actions = [f.action(),f.action(f.other)];
  app.accept(input('核对说明',scopes)); await steps(2);
  const v=[...views.values()][0];
  for (const view of views.values()) {view.run.status='completed';view.revision=randomUUID();}
  await steps(6);
  const goal=goals.read(app.view().jobs[0]!.goal);
  controls.lifecycle={goal:goal.id,mode:'finish', archiveRequested:true};controls.actions=[];controls.review={archiveReady:true};
  app.accept({...input('收尾归档',scopes),goal:goal.id,goalRevision:goal.revision});await steps(7);
  const closed=goals.read(goal.id), job=app.view().jobs[0]!;
  assert.equal(closed.status,'completed');
  controls.lifecycle=undefined;
  return {...f,closed,job,v,goal};
}

test('主聊一次恢复原目标和任务，不重放，后续新要求仍进入原会话', async t => {
  const {app,input,steps,controls,goals,closed,job,v,calls,prompts,action}=await archivedFixture(t);
  const message={...input('恢复完善说明目标和原任务',[]),routing:'task' as const, executor:undefined};
  controls.operation='restoreTasks';
  controls.restore={message:message.id,goal:closed.id,tasks:[job.id]};
  app.accept(message);await steps(5);
  assert.ok(prompts.at(-1)!.includes('"restorable":[{"id":"'+closed.id));
  assert.ok(!prompts.at(-2)!.includes('"restorable"'));
  assert.equal(goals.read(closed.id).status,'active');
  assert.equal(v.archived,false);
  assert.equal(calls.length,1);
  assert.match(app.view().messages.at(-1)!.text,/已恢复任务/);
  assert.equal(app.view().messages.at(-1)!.confirmation, true);
  app.accept(message);await steps(2);
  assert.equal(calls.length,1);
  controls.operation=undefined;
  controls.restore=undefined;
  controls.actions=[{...action(),kind:'continue',goal:closed.id,task:job.id}];
  app.accept(input('继续修改'));await steps(3);
  assert.equal(calls.length,2);assert.equal(app.view().jobs[0]!.conversation,v.id);
});

test('主聊拒绝否定、越界、混合派发和错误身份，只恢复目标后可补恢复任务', async t => {
  const {app,input,steps,controls,goals,closed,job,v,calls,other,action}=await archivedFixture(t);
  async function request(text: string, tasks: string[], scopes?: Parameters<typeof input>[1], operation = 'restoreTasks') {
    const message=input(text,scopes);
    controls.operation=operation;
    controls.restore={message:message.id,goal:closed.id,tasks};
    app.accept(message);await steps(3);
  }
  await request('不要恢复原目标',[job.id],undefined,'');
  await request('恢复原任务',[job.id],[other]);
  await request('恢复原任务',[randomUUID()]);
  controls.actions=[action()];await request('恢复并派发',[job.id]);controls.actions=[];
  assert.equal(goals.read(closed.id).status,'completed');
  await request('只恢复原目标，不要恢复任务',[job.id],undefined,'restoreGoal');
  assert.equal(goals.read(closed.id).status,'completed');
  await request('只恢复原目标，不要恢复任务',[],undefined,'restoreGoal');
  assert.equal(goals.read(closed.id).status,'active');assert.ok(v.archived);
  await request('恢复原任务',[job.id]);
  assert.equal(v.archived,false);assert.equal(calls.length,1);
});

test('同一目标只解封点名的任务，其余会话继续归档', async t => {
  const {app,input,steps,controls,closed,job,views,calls,scope,other}=await archivedFixture(t,true);
  const message=input('恢复原目标和第一个任务',[scope,other]);
  controls.operation='restoreTasks';
  controls.restore={message:message.id,goal:closed.id,tasks:[job.id]};
  app.accept(message);await steps(5);
  assert.equal(views.size,2);
  for (const view of views.values()) assert.equal(view.archived,view.id!==job.conversation);
  assert.equal(calls.length,2);
});

test('恢复原会话回执丢失时，重启不重放', async t => {
  const { app, input, steps, controls, closed, job, v, calls, open } = await archivedFixture(t);
  const message = input('恢复原目标与任务');
  controls.operation='restoreTasks';
  controls.restore = { message: message.id, goal: closed.id, tasks: [job.id] };
  controls.lostRestore = true;
  let writes = 0;
  controls.onVisibility = () => writes++;
  app.accept(message);
  await steps(3);
  assert.equal(v.archived, false);
  assert.match(app.view().messages.at(-1)!.text, /已恢复目标.*未确认.*任务/);
  assert.equal(app.view().messages.at(-1)!.confirmation, false);
  const reboot = open();
  reboot.accept(message);
  await reboot.step();
  assert.equal(writes, 1);
  assert.equal(calls.length, 1);
});

test('主聊恢复中原会话版本冲突保留目标，不重试', async t => {
  const {app,input,steps,controls,goals,closed,job,v,calls}=await archivedFixture(t);
  const message=input('恢复原目标与任务');
  controls.operation='restoreTasks';
  controls.restore={message:message.id,goal:closed.id,tasks:[job.id]};
  const revision=v.revision;v.revision=randomUUID();
  app.accept(message);await steps(3);
  assert.equal(goals.read(closed.id).status,'active');
  assert.match(app.view().messages.at(-1)!.text,/已恢复目标.*未确认/);
  v.revision=revision;await steps(5);
  assert.ok(v.archived);assert.equal(calls.length,1);
});

test('详情页恢复目标再恢复指定会话才能重新调度，恢复本身不发送', async t => {
  const {app,input,steps,controls,goals,closed,job,v,calls,action,goal}=await archivedFixture(t);
  const request={goal:goal.id, revision:closed.revision, task:job.id, version:job.version};
  await assert.rejects(app.restore(request),/先恢复目标/);
  await assert.rejects(app.restore({goal:goal.id,revision:goal.revision}),/已变化/);
  const active=await app.restore({goal:goal.id,revision:closed.revision});
  assert.equal(active.status,'active');assert.ok(v.archived);
  await assert.rejects(app.restore({...request,revision:active.revision,version:job.version-1}),/核对/);
  await app.restore({...request,revision:active.revision});await steps(5);
  assert.equal(calls.length,1);assert.equal(v.archived,false);
  controls.lifecycle=undefined;
  controls.actions=[{...action(),kind:'continue',goal:goal.id,task:job.id}];
  app.accept({...input('继续修改'),goal:goal.id,goalRevision:active.revision,task:job.id});await steps(3);
  assert.equal(calls.length,2);assert.equal(app.view().jobs[0]!.conversation,v.id);
});

test('主聊引用仅作背景不强绑原目标，正文与新指令分开，附件仅按需读取', async t=>{
  const {app,input,controls,action,calls,steps,goals,prompts}=fixture(t);
  const data=Buffer.from('原件内容');const file=randomUUID();app.upload(file,'说明.md','text/markdown',data,data.length);
  const first={...input('原始问题'),attachmentIds:[file]};app.accept(first);await steps(2);
  const job=app.view().jobs[0];const goal=goals.read(job.goal);
  const source=app.view().messages.find(m=>m.id===first.id)!;
  assert.equal(source.goalTitle,goal.title);
  assert.equal(app.attachment(source.id,0).data,data.toString('base64'));
  assert.throws(()=>app.attachment(source.id,1));assert.throws(()=>app.attachment('missing',0));
  const unbound={...input('基于这段背景新开排查'),replyTo:source.id};
  controls.actions=[{...action(),title:'新排查目标',expected:'确认问题',taskTitle:'排查任务'}];
  app.accept(unbound);await steps(2);
  assert.deepEqual(app.view().messages.find(m=>m.id===unbound.id)?.reference,{id:first.id,role:'user',text:first.text,files:['说明.md']});
  assert.notEqual(app.view().messages.find(m=>m.id===unbound.id)?.goal,goal.id);
  assert.equal(calls.length,2,'不绑原目标引用仍进入决策会话并派发执行');
  const next={...input('继续解释'),replyTo:source.id};
  const bound={...next,goal:goal.id,goalRevision:goal.revision};
  assert.throws(()=>app.accept({...bound,replyTo:'missing'}),/不可用/);
  controls.actions=[{...action(),kind:'continue',goal:goal.id,task:job.id}];
  app.accept(bound);app.accept(bound);await steps(2);
  assert.deepEqual(app.view().messages.find(m=>m.id===next.id)?.reference,{id:first.id,role:'user',text:first.text,files:['说明.md']});
  assert.match(prompts.at(-1)!,/reference/);assert.match(calls[2].text,/引用原消息/);assert.doesNotMatch(calls[2].text,/原件内容/);
  const answer=app.view().messages.find(m=>m.role==='assistant')!;
  app.accept({...input('这个回答呢'),mode:'chat',goal:goal.id,goalRevision:goals.read(goal.id).revision,replyTo:answer.id});await steps(2);
  assert.match(prompts.at(-1)!,/"reference":\{"id":"answer:/);
});

test('引用已归档目标的助手消息时保持自动调度并由决策会话新建目标', async t => {
  const { app, input, steps, views, controls, goals, action, scope, calls, prompts } = fixture(t);
  app.accept(input('隐藏滚动条', [scope])); await steps(2);
  const job = app.view().jobs[0]!;
  const v = views.get(job.conversation!)!;
  v.run.status = 'completed';
  v.revision = randomUUID();
  v.entries.push({ sequence: 2, kind: 'tool' });
  await steps(7);
  const archivedGoal = goals.read(job.goal);
  controls.lifecycle = { goal: archivedGoal.id, mode:'finish', archiveRequested:true };
  controls.actions = [];
  controls.review = { archiveReady: true };
  app.accept({ ...input('收尾', [scope]), goal: archivedGoal.id, goalRevision: archivedGoal.revision });
  await steps(10);
  assert.equal(goals.read(archivedGoal.id).status, 'completed');
  const archivedNotice = app.view().messages.find((m) => m.role === 'assistant' && m.goal === archivedGoal.id)!;
  assert.ok(archivedNotice);
  const before = calls.length;
  controls.lifecycle = undefined;
  controls.actions = [{ ...action(scope), title: '排查自动加载历史', expected: '定位并修复', taskTitle: '排查历史加载' }];
  const quoteMsg = { ...input('滚动到顶部没有自动加载下一页', [scope]), replyTo: archivedNotice.id };
  app.accept(quoteMsg);
  await steps(2);
  assert.match(prompts.at(-1)!, /"reference":\{"id":/);
  assert.notEqual(app.view().messages.find((m) => m.id === quoteMsg.id)?.goal, archivedGoal.id);
  assert.equal(calls.length, before + 1, '引用已归档目标消息后决策会话必须正常派发');
  const created = app.view().jobs.find((j) => j.id !== job.id)!;
  assert.ok(created && created.goal !== archivedGoal.id);
});

for (const screenshot of [false, true]) test(`多个目标通过 lifecycles 一次受理收尾并分别完成归档（${screenshot ? '截图' : '文字'}）`, async t => {
  const { app, input, steps, views, controls, goals, action, scope, other, prompts } = fixture(t);
  // 依次创建并交付两个独立目标
  controls.actions = [{ ...action(scope), title: '目标一', expected: '结果一', taskTitle: '任务一' }];
  app.accept(input('做目标一', [scope])); await steps(2);
  controls.actions = [{ ...action(other), title: '目标二', expected: '结果二', taskTitle: '任务二' }];
  app.accept(input('做目标二', [other])); await steps(2);
  for (const v of views.values()) {
    v.run.status = 'completed';
    v.revision = randomUUID();
  }
  await steps(12);
  const open = goals.list({ status: 'open', limit: 10 }).tasks;
  assert.equal(open.length, 2);
  const [g1, g2] = open;
  controls.actions = [];
  controls.lifecycles = [
    { goal: g1!.id, mode:'finish', archiveRequested:true },
    { goal: g2!.id, mode:'finish', archiveRequested:true },
  ];
  controls.review = { archiveReady: true };
  const text = screenshot ? '图中两个目标如果已经完成了，那就收尾归档吧' : '都收尾归档了';
  const request = input(text, [scope, other]);
  if (screenshot) {
    const id = randomUUID();
    const png = Buffer.from('89504e470d0a1a0a', 'hex');
    app.upload(id, '目标.png', 'image/png', png, png.length);
    Object.assign(controls, { images: true, imagesSeen: [], uploads: [] });
    app.accept({ ...request, attachmentIds: [id] });
    await steps(18);
    assert.deepEqual(controls.imagesSeen.slice(0, 2), Array(2).fill(['data:image/png;base64,' + png.toString('base64')]));
    assert.deepEqual(controls.uploads, []);
  } else {
    app.accept(request); await steps(18);
  }
  assert.equal(goals.read(g1!.id).status, 'completed');
  assert.equal(goals.read(g2!.id).status, 'completed');
  assert.ok([...views.values()].every((v) => v.archived && v.hidden));
  {
    const reports = app.view().messages.filter(m => m.id === 'closeout:' + request.id);
    assert.equal(reports.length, 1);
    for (const goal of open) assert.ok(reports[0]!.text.includes(`「${goal.title}」已完成`));
  }
  const notice = app.view().messages.find((m) => m.role === 'notice' && m.text.includes('已受理 2 个目标收尾'));
  assert.ok(notice, '应输出包含两个目标的多目标收尾受理提示');
  assert.match(notice.text, new RegExp(g1!.title));
  assert.match(notice.text, new RegExp(g2!.title));
  assert.equal(app.view().messages.find((m) => m.text === text)?.goal, undefined, '多目标收尾消息不应只挂到单个目标');
  assert.ok(prompts.some((p) => p.includes('结合 recent 最近讨论的上下文理解「收尾」「归档」等简短指代')));
});

test('归档期间收到新消息时给出明确暂缓原因，不再笼统报目标范围变化', async t => {
  const { app, input, steps, views, controls, goals } = fixture(t);
  controls.review = { noChanges: true };
  app.accept(input()); await steps(2);
  const v = [...views.values()][0]!;
  v.run.status = 'completed'; v.revision = randomUUID(); v.entries.push({ sequence: 2, kind: 'tool' });
  await steps(6);
  const goal = goals.read(app.view().jobs[0]!.goal);
  controls.lifecycle = { goal: goal.id, mode:'finish', archiveRequested:true };
  controls.actions = [];
  controls.state = [{ goal: goal.id, revision: goal.revision, next: 'acceptance' }];
  controls.review = { archiveReady: true };
  controls.onVisibility = (hidden: boolean) => {
    if (hidden) app.accept({ ...input('等等先别归档'), mode: 'chat', goal: goal.id, goalRevision: goal.revision });
  };
  app.accept(input('确认收尾')); await steps(8);
  assert.equal(goals.read(goal.id).status, 'active');
  assert.ok(app.view().messages.some((m) => m.text.includes('收到新消息或新回报，已暂缓本次归档')));
  assert.ok(!app.view().messages.some((m) => m.text.includes('目标、任务范围或用户要求已变化')));
});

test('目标关联外部 Cindy 会话引用时仍可正常收尾归档并保留引用', async t => {
  const { app, input, steps, views, controls, goals } = fixture(t);
  controls.review = { noChanges: true };
  app.accept(input()); await steps(2);
  const v = [...views.values()][0]!;
  v.run.status = 'completed'; v.revision = randomUUID();
  await steps(6);
  let goal = goals.read(app.view().jobs[0]!.goal);
  goal = goals.update(goal.id, {
    expectedRevision: goal.revision,
    addExecutionSession: { sessionId: 'cindy-session-1', deviceId: 'remote-mac', label: 'Cindy 伙伴会话' },
  });
  // 目标修订已更新后重新派发收尾，确认外部 Cindy 会话引用不阻塞归档
  controls.lifecycle = { goal: goal.id, mode:'finish', archiveRequested:true };
  controls.actions = [];
  controls.review = { archiveReady: true };
  app.accept(input('收尾')); await steps(10);
  const closed = goals.read(goal.id);
  assert.equal(closed.status, 'completed');
  assert.deepEqual(closed.executionSessions, [{ sessionId: 'cindy-session-1', deviceId: 'remote-mac', label: 'Cindy 伙伴会话' }]);
  assert.equal(!!v.archived, true);
});

test('派发指令将梳理后指令置顶，首轮发完整规则而续办/自动补办不再重复静态模板，新开复核带直接介入记录', async t => {
  const { app, input, steps, views, controls, goals, calls, action, prompts } = fixture(t);
  controls.actions = [{ ...action(), brief: '排查接口报错原因' }];
  const request = input('接口老报错，帮我查一下');
  controls.ids = [request.id];
  app.accept(request); await steps(2);
  assert.ok(calls[0]!.text.startsWith('排查接口报错原因\n\n---\n【Buildr 调度上下文 · 首发】'), calls[0]!.text);
  assert.match(calls[0]!.text, /### 用户原话\n接口老报错，帮我查一下/);
  assert.match(calls[0]!.text, /### 目标背景/);
  assert.match(calls[0]!.text, /### 调度规则/);
  assert.match(calls[0]!.text, /仅咨询或讨论时只读.*\n.*按适用规则与风险选择必要验证/);
  assert.doesNotMatch(calls[0]!.text, /### 验证/);

  const v = [...views.values()][0]!;
  v.run.status = 'completed'; v.revision = randomUUID();
  await steps(6);
  const job = app.view().jobs[0]!;
  const goal = goals.read(job.goal);

  // 续办同一执行会话：不应重复首发时的调度规则与目标背景
  controls.ids = [];
  controls.actions = [{ ...action(), kind: 'continue', goal: goal.id, task: job.id, brief: '补查鉴权超时日志' }];
  app.accept({ ...input('顺便看下鉴权超时'), goal: goal.id, goalRevision: goal.revision, task: job.id });
  await steps(2);
  assert.ok(calls[1]!.text.startsWith('补查鉴权超时日志\n\n---\n【Buildr 调度上下文 · 续办】'), calls[1]!.text);
  assert.match(calls[1]!.text, /### 用户原话\n顺便看下鉴权超时/);
  assert.match(calls[1]!.text, /决策背景：.*进展.*风险/);
  assert.doesNotMatch(calls[1]!.text, /### 调度规则/);
  assert.doesNotMatch(calls[1]!.text, /### 目标(?:背景|更新)/);
  assert.doesNotMatch(calls[1]!.text, /### 本目标此前要求/);

  // 模拟执行会话里有用户直接介入，触发自动补办（follow）不应重复 direct，新开独立复核（review）应带上 direct
  v.entries.push({ sequence: 2, kind: 'message', role: 'user', text: '重点关注登录态', runId: v.run.id, createdAt: '2026-12-20T08:00:00Z' });
  v.run.status = 'completed'; v.revision = randomUUID();
  controls.verdict = 'follow'; controls.summary = '还缺日志证据'; controls.review = { safe: true, brief: '补采登录态超时证据' };
  await steps(3);
  assert.equal(calls.length, 3);
  assert.ok(calls[2]!.text.startsWith('补采登录态超时证据\n\n---\n【Buildr 调度上下文 · 自动补办】'), calls[2]!.text);
  const review = prompts.find(p => p.includes('"source":"goal_review"'));
  assert.match(review!, /核对必要证据.*自拟的验证方式.*missingRequired.*补办/);
  assert.doesNotMatch(calls[2]!.text, /### 调度规则/);
  assert.doesNotMatch(calls[2]!.text, /### 直接介入记录/);
  assert.doesNotMatch(calls[2]!.text, /重点关注登录态/);

  // 下一轮新开独立复核（review），应带上原会话里的直接介入记录与调度规则
  const v2 = [...views.values()][0]!;
  v2.run.status = 'completed'; v2.revision = randomUUID();
  controls.verdict = 'review'; controls.review = { safe: true, brief: '只读复核鉴权结论' };
  await steps(8);
  assert.equal(calls.length, 4);
  assert.ok(calls[3]!.text.startsWith('只读复核鉴权结论\n\n---\n【Buildr 调度上下文 · 独立复核】'), calls[3]!.text);
  assert.match(calls[3]!.text, /### 直接介入记录/);
  assert.equal(calls[3]!.text.split('重点关注登录态').length, 2);
  assert.match(calls[3]!.text, /2026-12-20T08:00:00Z/);
  assert.equal(calls[3]!.text.split(request.text).length, 2);
  assert.match(calls[3]!.text, /独立复核，只读/);
  assert.match(calls[3]!.text, /### 调度规则/);
});

test('续办按所发正文核对容量，进展不重发背景', async t => {
  const { app, input, steps, views, controls, goals, calls, action, root } = fixture(t);
  controls.window = 200000;
  app.accept(input('先核对接口')); await steps(2);
  const job = app.view().jobs[0]!;
  const execution = [...views.values()][0]!;
  execution.run.status = 'completed'; execution.revision = randomUUID(); await steps(6);
  const read = () => goals.read(job.goal);
  const request = (text: string) => ({ ...input(text), goal: job.goal, goalRevision: read().revision });
  controls.actions = [];
  for (const label of ['甲', '乙']) {
    const context = request(label.repeat(10000));
    controls.ids = [context.id]; app.accept(context); await steps(1);
  }
  assert.ok(Buffer.byteLength(assistantStore(() => root).instructions(job.goal).join('')) >= 60000);
  goals.update(job.goal, { expectedRevision: read().revision, progress: '已比对' });
  controls.ids = [];
  controls.actions = [{ ...action(), kind: 'continue', goal: job.goal, task: job.id, brief: '补查返回码' }];
  app.accept({ ...request('再查返回码'), task: job.id }); await steps(2);
  assert.equal(calls.length, 2);
  assert.doesNotMatch(calls[1].text, /目标更新|甲甲|乙乙/);
  assert.equal(views.size, 1);
});

test('实际执行输入超长不截断原话或创建空目标', async t => {
  const { app, input, steps, controls, goals, calls } = fixture(t);
  controls.window = 200000;
  const source = { ...input('甲'.repeat(10100)), mode: 'chat' as const };
  app.accept(source); await steps(2);
  app.accept({ ...input('乙'.repeat(10100)), replyTo: source.id }); await steps(4);
  assert.equal(calls.length, 0);
  assert.equal(goals.list().tasks.length, 0);
  assert.ok(app.view().messages.some(m => m.text.includes('超过执行输入容量')));
});

test('原轮追加传达真正变化的预期，后续不重复', async t => {
  const { app, input, steps, views, controls, goals, calls, action } = fixture(t);
  app.accept(input('先核对接口')); await steps(2);
  const job = app.view().jobs[0]!;
  const read = () => goals.read(job.goal);
  goals.update(job.goal, { expectedRevision: read().revision, expected: '改为仅核对文档' });
  controls.actions = [{ ...action(), kind: 'continue', goal: job.goal, task: job.id, brief: '查文档' }];
  for (const text of ['按新要求继续', '只看首段']) {
    app.accept({ ...input(text), goal: job.goal, goalRevision: read().revision, task: job.id }); await steps(2);
  }
  assert.equal(calls[1].sameRunOnly, true);
  assert.match(calls[1].text, /### 目标更新[\s\S]+改为仅核对文档/);
  assert.doesNotMatch(calls[2].text, /目标更新/);
  assert.equal(views.size, 1);
});

test('目录模式下同一份本轮附件可按内容相关性分配给多个任务，无需附件的任务不附带', async (t) => {
  const { app, input, controls, action, calls, steps, scope, other } = fixture(t);
  const png = (tail: string) => ({
    name: 'combined.png',
    mimeType: 'image/png',
    data: Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), Buffer.from(tail, 'hex')]).toString('base64'),
  });
  const shared = png('01020304');
  Object.assign(controls, {
    names: { [scope]: 'Cindy', [other]: 'Buildr' },
    images: true,
    imagesSeen: [],
    uploads: [],
    actions: [
      { ...action(other), title: '排查多问题', expected: '修复问题', taskTitle: '排查 Failed to fetch', brief: '结合截图定位报错', fileNumbers: [1] },
      { ...action(other), title: '排查多问题', expected: '修复问题', taskTitle: '排查草稿丢失', brief: '结合截图核对输入框', fileNumbers: [1] },
      { ...action(other), title: '排查多问题', expected: '修复问题', taskTitle: '排查列表条数', brief: '检查默认 5 条逻辑', fileNumbers: [] },
    ],
  });
  app.accept({ ...input('同时排查这三个问题', []), routing: 'task', files: [shared] });
  await steps(4);
  assert.equal(app.view().jobs.length, 3);
  assert.equal(calls.length, 3);
  assert.equal(controls.uploads.length, 2);
  const withImage = calls.filter((c) => c.attachmentIds?.length === 1);
  const withoutImage = calls.filter((c) => !c.attachmentIds?.length);
  assert.equal(withImage.length, 2);
  assert.equal(withoutImage.length, 1);
});

test('决策校验失败时重试会反馈具体原因，最终停机通过助手自然语言答复说明', async (t) => {
  const { app, input, controls, action, calls, steps, prompts } = fixture(t);
  const files = [{ name: 'a.txt', mimeType: 'text/plain', data: Buffer.from('NOTE_CONTENT').toString('base64') }];
  controls.actions = [{ ...action(), fileNumbers: [9] }];
  app.accept({ ...input('请帮我排查', []), routing: 'task', files });
  await steps(3);
  assert.equal(calls.length, 0);
  const decisionPrompts = prompts.filter((p) => p.includes('只返回 JSON'));
  assert.equal(decisionPrompts.length, 3);
  assert.doesNotMatch(decisionPrompts[0]!, /"previousFailure":/);
  assert.match(decisionPrompts[1]!, /"previousFailure":"附件编号无效。"/);
  assert.match(decisionPrompts[2]!, /"previousFailure":"附件编号无效。"/);
  const explanationPrompt = prompts.at(-1)!;
  assert.match(explanationPrompt, /尚未派发执行/);
  assert.match(explanationPrompt, /附件编号无效。/);
  const last = app.view().messages.at(-1)!;
  assert.equal(last.role, 'assistant');
  assert.ok(!app.view().messages.some((m) => m.role === 'notice' && m.text.includes('连续三次')));
});

test('两空间二十目标反复压缩和重启，答复与决策只恢复当前目标要求', async (t) => {
  const { goals, input, controls, scope, other, prompts, calls, open } = fixture(t);
  controls.actions = [];
  controls.window = 17000;
  const targets = Array.from({ length: 20 }, (_, i) => {
    const title = `目标-${i}`;
    const space = i % 2 ? scope : other;
    const goal = goals.create({
      title,
      expected: '核对',
      workspaceIds: [space],
      requestId: title,
      status: 'active',
    });
    return { goal, space, marker: `限制#${i}#` };
  });
  for (let pass = 0; pass < 2; pass++) {
    const app = open();
    for (const { goal, space, marker } of targets) {
      for (let n = 0; n < 25; n++) {
        const initial = !pass && !n;
        const text = initial ? `${marker}只读` : `第${pass}-${n}轮：${'背景'.repeat(350)}`;
        const msg = {
          ...input(text, [space]),
          goal: goal.id,
          goalRevision: goal.revision,
        };
        controls.ids = initial ? [msg.id] : [];
        app.accept(msg);
        await app.step();
        assert.equal(prompts.length, 2);
        for (const prompt of prompts.splice(0)) {
          const payload = JSON.parse(prompt.split('\n\n').at(-1)!.split('\n').at(-1)!);
          assert.deepEqual(payload.instructions, initial ? [] : [`${marker}只读`]);
          assert.equal(payload.current[0].id, msg.id);
          assert.equal(payload.selectedGoal, goal.id);
          assert.ok(prompt.match(/限制#\d+#/g)?.every((value) => value === marker));
        }
      }
    }
    for (const role of ['answer', 'decision']) {
      const stats = app.diagnostics()[role]!;
      assert.equal(stats.calls, (pass + 1) * 500);
      assert.ok(stats.compactions >= (pass + 1) * 20);
    }
  }
  assert.equal(calls.length, 0);
});

test('补办回执丢失后多次重启只核对原请求；改口后不再派发旧补办', async (t) => {
  const { app, open, controls, steps, calls, input, views, goals } = fixture(t);
  controls.lostSend = true;
  controls.verdict = 'follow';
  app.accept(input());
  await steps(2);
  const view = [...views.values()][0];
  view.run.status = 'completed';
  view.revision = randomUUID();
  await steps(5);
  assert.equal(calls.length, 2);
  const job = app.view().jobs[0];
  assert.equal(job.phase, 'unknown');
  controls.receipt = randomUUID();
  for (let i = 0; i < 3; i++) await open().step();
  assert.equal(open().view().jobs[0].phase, 'unknown');
  assert.equal(calls.length, 2);
  controls.receipt = calls[1].clientRequestId;
  const recovered = open();
  await recovered.step();
  assert.equal(recovered.view().jobs[0].phase, 'running');
  assert.equal(recovered.view().jobs[0].attempts, 1);
  controls.actions = [];
  recovered.accept({
    ...input('先别再改了，只给我看方案'),
    goal: job.goal,
    goalRevision: goals.read(job.goal).revision,
  });
  for (let i = 0; i < 8; i++) await recovered.step();
  assert.equal(calls.length, 2);
  assert.equal(recovered.view().jobs[0].phase, 'blocked');
  assert.equal(recovered.view().jobs[0].attempts, 1);
});

for (const state of ['failed', 'stopped', 'unaccepted', 'outage', 'transient']) {
  test(`复核不误报或无限重试：${state}`, async (t) => {
    const { app, steps, calls, input, views, controls, open } = fixture(t);
    controls.reads = [];
    controls.outage = state === 'outage' ? Infinity : state === 'transient' ? 2 : 0;
    let reviews = 0;
    controls.onReview = () => reviews++;
    app.accept(input());
    await steps(2);
    const view = [...views.values()][0];
    view.run.accepted = state !== 'unaccepted';
    view.run.status = ['failed', 'stopped'].includes(state) ? state : 'completed';
    view.revision = randomUUID();
    await steps(1);
    const recovered = open();
    for (let i = 0; i < 8; i++) await recovered.step();
    assert.equal(calls.length, 1);
    const job = recovered.view().jobs[0];
    assert.equal(job.phase, state === 'transient' ? 'delivered' : 'blocked');
    if (state === 'outage' || state === 'transient') assert.equal(controls.reads.length, 3);
    assert.equal(reviews, state === 'transient' ? 1 : 0);
  });
}

test('读取空答复时原对话换轮，旧结果不写回，新轮独立计次', async (t) => {
  const { app, steps, calls, input, views, controls } = fixture(t);
  app.accept(input());
  await steps(2);
  const view = [...views.values()][0];
  view.run.status = 'completed';
  view.revision = randomUUID();
  controls.outage = 2;
  await steps(2);
  assert.equal(app.view().jobs[0].failures, 2);
  controls.finals = { [view.run.id]: '' };
  controls.onRead = () => {
    view.run.id = randomUUID();
    view.revision = randomUUID();
    controls.onRead = undefined;
  };
  await steps(1);
  assert.equal(app.view().jobs[0].missingSince, undefined);
  await steps(1);
  assert.equal(app.view().jobs[0].failures, 0);
  await steps(6);
  assert.equal(app.view().jobs[0].phase, 'delivered');
  assert.equal(calls.length, 1);
});

test('助手回执仅授权读取，排队及处理后均可核实，原标识再提交不重复派发', async (t) => {
  const { app, input, steps, goals, calls } = fixture(t);
  const http = developmentWorkbenchHttp(goals, undefined, app);
  const body = input();
  const receipt = (authorizeRead = () => {}) => http.handleTopLevel({
    pathname: '/api/v1/development-workbench/assistant/receipt', request: { method: 'GET' },
    searchParams: new URLSearchParams({ id: body.id }), authorizeRead,
  });
  await assert.rejects(receipt(() => {throw Error('denied')}), /denied/);
  assert.deepEqual((await receipt())?.body, { id: body.id, accepted: false });
  app.accept({...body});
  assert.deepEqual((await receipt())?.body, { id: body.id, accepted: true });
  app.accept({...body});
  assert.equal(app.view().pending, 1);
  await steps(2);
  app.accept({...body});
  await steps(2);
  assert.equal(calls.length, 1);
  assert.deepEqual((await receipt())?.body, { id: body.id, accepted: true });
});

for (const retention of ['acceptance', 'keep']) test(`自动收尾保留已有状态：${retention}`, async t => {
  const { app, input, steps, views, controls, goals, calls } = fixture(t);
  app.accept(input()); await steps(2);
  const v = [...views.values()][0]!;
  const goal = goals.read(app.view().jobs[0]!.goal);
  goals.update(goal.id, {
    expectedRevision: goal.revision,
    ...(retention === 'acceptance' ? { attention: { kind: 'acceptance' as const, reason: '等待体验' } } : {}),
  }, retention === 'keep' ? 'keep' : undefined);
  v.run.status = 'completed'; v.revision = randomUUID();
  controls.verdict = 'finish'; await steps(7);
  const saved = goals.read(goal.id);
  assert.equal(saved.attention?.kind ?? saved.delivery, retention);
  assert.equal(calls.length, 1);
  assert.ok(!v.archived);
});

for (const verdict of ['finish', 'archive']) test(`局部精简不能覆盖用户否定的整体体验：${verdict}`, async t => {
  const { app, input, steps, views, controls, goals, calls } = fixture(t);
  const objection = input('布局仍然不合理，重新审查');
  const extra = input('另外把文字精简');
  app.accept(objection);
  app.accept(extra);
  await steps(2);
  const v = [...views.values()][0]!;
  controls.finals = { [v.run.id]: '已精简文字，布局未改' };
  v.run.status = 'completed'; v.revision = randomUUID();
  controls.review = { verdict, archiveReady: true };
  let keys: string[] = [];
  controls.coverage = (data: any) => {
    keys = data.coverageKeys;
    return keys.filter(key => verdict !== 'finish' || key !== objection.id).map(key => ({
      key, status: key === objection.id ? 'open' : 'met', basis: '文字已精简，布局未改',
    }));
  };
  await steps(7);
  assert.ok(keys.includes(objection.id) && keys.includes(extra.id));
  assert.equal(calls.length, 1);
  assert.equal(goals.read(app.view().jobs[0]!.goal).status, 'active');
  assert.ok(!v.archived);
  assert.match(app.view().messages.at(-1)!.text, /尚未核实/);
});

for (const outcome of ['acceptance', 'missing', 'offline', 'ready']) test(`工程收尾后复核与答复：${outcome}`, async t => {
  const { app, input, steps, views, controls, goals, calls } = fixture(t);
  app.accept(input('优化布局')); await steps(2);
  const v = [...views.values()][0]!;
  v.run.status = 'completed'; v.revision = randomUUID();
  controls.verdict = 'finish'; await steps(4);
  assert.equal(calls.length, 2);
  controls.verdict = 'deliver';
  controls.review = outcome === 'acceptance' ? { retention: 'acceptance' } : { archiveReady: true };
  if (outcome === 'missing') controls.review.coverage = [];
  controls.report = outcome === 'offline' ? '' : '已调整布局，窄屏效果见预览。';
  await steps(8);
  const goal = goals.read(app.view().jobs[0]!.goal);
  assert.equal(goal.status, 'active');
  assert.ok(!v.archived);
  if (outcome === 'acceptance') assert.equal(goal.attention?.kind, 'acceptance');
  if (outcome === 'ready') {
    assert.equal(goal.delivery, 'idle');
    const answer = app.view().messages.findLast(m=>m.role==='assistant')!;
    assert.equal(answer.role, 'assistant');
    assert.equal(answer.text, controls.report);
  }
});

test('混合指令保留收尾意图后由目标复核自主推进收尾并静置', async (t) => {
  const { app, input, steps, views, controls, goals, calls, prompts } = fixture(t);
  const req = input('把遗漏的部分补齐，做好体验优化，就整体交付收尾吧。');
  controls.ids = [req.id];
  app.accept(req);
  await steps(2);
  const planPrompt = prompts.findLast((p) => p.includes('lifecycles') && p.includes('整体交付收尾')) ?? '';
  assert.match(planPrompt, /混合要求/);
  assert.doesNotMatch(planPrompt, /新工作完成后再收尾.*不使用 lifecycles/);
  const v = [...views.values()][0]!;
  v.run.status = 'completed';
  v.revision = randomUUID();
  v.entries.push({ sequence: 2, kind: 'tool' });
  controls.verdict = 'finish';
  controls.review = { summary: '已有明确收尾指令且验证通过，继续推进目标收尾。' };
  await steps(4);
  assert.equal(calls.length, 2, 'goal_review 返回 finish 后应向原会话派发收尾核对');
  assert.ok(calls[1]!.text.includes(loadTaskCloseoutRules()), '收尾核对指令应嵌入随包任务收尾规则');
  assert.ok(app.view().messages.some((m) => m.role === 'notice' && m.text.includes('已继续推进')));
  const reviewPrompt = prompts.find((p) => p.includes('"source":"goal_review"')) ?? '';
  assert.match(reviewPrompt, /goal_review/);
  assert.match(reviewPrompt, /整体交付收尾/);
  const goalId = app.view().jobs[0]!.goal;
  assert.equal(goals.read(goalId).status, 'active');
  // 模拟收尾核对完成并复核通过
  controls.verdict = 'deliver';
  controls.review = { archiveReady: true, summary: '收尾核对通过。' };
  await steps(8);
  assert.equal(goals.read(goalId).delivery, 'idle');
  assert.ok(!v.archived && !v.hidden);
});

test('目标复核判断仍需验收时照常登记待验收且不归档', async (t) => {
  const { app, input, steps, views, controls, goals, calls } = fixture(t);
  app.accept(input('补齐优化后整体交付收尾'));
  await steps(2);
  const v = [...views.values()][0]!;
  v.run.status = 'completed';
  v.revision = randomUUID();
  v.entries.push({ sequence: 2, kind: 'tool' });
  controls.verdict = 'deliver';
  controls.review = { summary: '仍有需人工确认的体验风险，请验收。' };
  await steps(8);
  const goal = goals.read(app.view().jobs[0]!.goal);
  assert.equal(calls.length, 1);
  assert.equal(goal.status, 'active');
  assert.equal(goal.attention?.kind, 'acceptance');
  assert.equal(Boolean(v.archived), false);
  {
    controls.actions = [];
    controls.lifecycle = {goal:goal.id,mode:'finish',finishTasks:[]};
    controls.review = {retention:'acceptance',summary:'仍需人工验收。'};
    app.accept({...input('再次收尾'),goal:goal.id,goalRevision:goal.revision});
    await steps(10);
    assert.equal(goals.read(goal.id).attention?.kind,'acceptance');
    assert.ok(!app.view().messages.some(m=>m.text.includes('三次收尾')));
  }
});

test('目标复核可显式指定 finishTasks 子集完成多任务工程收尾', async (t) => {
  const { app, input, steps, views, controls, action, scope, other, goals, calls } = fixture(t);
  controls.actions = [action(), action(other)];
  app.accept(input('分别处理后收尾', [scope, other]));
  await steps(2);
  for (const v of views.values()) {
    v.run.status = 'completed';
    v.revision = randomUUID();
    v.entries.push({ sequence: 2, kind: 'tool' });
  }
  const [firstJob, secondJob] = app.view().jobs;
  const firstRun = firstJob!.run;
  const secondRun = secondJob!.run;
  controls.verdict = 'finish';
  controls.review = { finishTasks: [firstJob!.id], summary: '仅需第一项任务执行收尾核对。' };
  await steps(4);
  assert.equal(calls.length, 3, '仅被模型选中的任务应收到新的收尾核对轮次');
  const afterFirst = app.view().jobs.find((j) => j.id === firstJob!.id)!;
  const afterSecond = app.view().jobs.find((j) => j.id === secondJob!.id)!;
  assert.notEqual(afterFirst.run, firstRun);
  assert.equal(afterSecond.run, secondRun);
  assert.ok(calls[2]!.text.includes(loadTaskCloseoutRules()));
  assert.equal(goals.read(firstJob!.goal).status, 'active');
  controls.verdict = 'deliver';
  controls.review = { archiveReady: true, summary: '两项任务均已核对通过。' };
  await steps(8);
  assert.equal(goals.read(secondJob!.goal).delivery, 'idle');
  assert.ok([...views.values()].every((v) => !v.archived && !v.hidden));
});

test('分项复核拒绝提前发起目标级收尾或归档', async (t) => {
  const { app, input, steps, views, controls, action, scope, other, goals, calls } = fixture(t);
  controls.actions = [action(), action(other)];
  app.accept(input('并行检查后归档', [scope, other]));
  await steps(2);
  const [first] = [...views.values()];
  first!.run.status = 'completed';
  first!.revision = randomUUID();
  controls.verdict = 'finish';
  controls.review = { summary: '提前收尾' };
  await steps(4);
  const goalId = app.view().jobs[0]!.goal;
  assert.equal(goals.read(goalId).status, 'active');
  assert.equal(calls.length, 2);
  assert.ok(app.view().messages.some((m) => m.text.includes('分项复核或收尾批次中不能再次发起')));
});

test('目标复核 archive 拦截非空 finishTasks', async (t) => {
  const { app, input, steps, views, controls, action, scope, other, goals, calls } = fixture(t);
  controls.actions = [action(), action(other)];
  app.accept(input('并行检查后归档', [scope, other]));
  await steps(2);
  for (const v of views.values()) {
    v.run.status = 'completed';
    v.revision = randomUUID();
  }
  const goalId = app.view().jobs[0]!.goal;
  controls.verdict = 'archive';
  controls.review = { finishTasks: [app.view().jobs[0]!.id], archiveReady: true, summary: '错误传入工程任务' };
  await steps(4);
  assert.equal(goals.read(goalId).status, 'active');
  assert.equal(calls.length, 2);
  assert.ok(app.view().messages.some((m) => m.text.includes('仅归档不派发工程收尾指令')));
});

test('目标复核合法 archive 且 archiveReady 时直接归档并完成目标', async (t) => {
  const { app, input, steps, views, controls, action, scope, other, goals, calls } = fixture(t);
  controls.actions = [action(), action(other)];
  app.accept(input('并行检查后归档', [scope, other]));
  await steps(2);
  for (const v of views.values()) {
    v.run.status = 'completed';
    v.revision = randomUUID();
  }
  const goalId = app.view().jobs[0]!.goal;
  controls.verdict = 'archive';
  controls.review = { archiveReady: true, summary: '全部无变更且已核对通过，直接归档。' };
  await steps(6);
  assert.equal(goals.read(goalId).status, 'completed', JSON.stringify({ msgs: app.view().messages.map((m) => m.text), jobs: app.view().jobs.map((j) => [j.id, j.phase, j.detail, j.archived]) }));
  assert.equal(calls.length, 2);
  assert.ok([...views.values()].every((v) => v.archived && v.hidden));
});

for (const retention of ['idle', 'keep', 'acceptance']) test(`交付策略与续办：${retention}`, async t => {
  const {app, input, steps, views, controls, goals, action, calls} = fixture(t);
  t.mock.timers.enable({apis:['Date'], now:Date.now()});
  controls.review = {retention};
  app.accept(input('调查原因')); await steps(2);
  const v = [...views.values()][0]!;
  v.run.status = 'completed'; v.revision = randomUUID(); await steps(6);
  const job = app.view().jobs[0]!;
  const goal = goals.read(job.goal);
  const review = retention === 'acceptance';
  assert.equal(goal.delivery, review ? undefined : retention);
  const page = goals.list({status:'delivered'});
  assert.equal(page.tasks.length, review ? 0 : 1);
  assert.equal(page.facets.statuses.live, Number(review));
  assert.equal(page.facets.statuses.review, Number(review));
  assert.equal(goals.list({status:'open'}).tasks[0]?.id, goal.id);
  t.mock.timers.tick(retention === 'idle' ? 86399999 : 86400001); await steps(2);
  assert.ok(!app.view().jobs[0]!.idleReview);
  controls.actions = [{...action(), kind:'continue', goal:goal.id, task:job.id, brief:'继续排查'}];
  app.accept(input('沿用刚才的调查继续排查')); await steps(2);
  assert.equal(calls.length, 2);
  assert.equal(goals.list({status:'live'}).tasks[0]?.id, goal.id);
  assert.equal(goals.list({status:'delivered'}).tasks.length, 0);
});

test('未明确要求归档时拒绝模型即时归档建议，仍交付一次', async t => {
  const {app,input,steps,views,controls,goals} = fixture(t);
  controls.review = {archiveMessageId:undefined,verdict:'archive', archiveReady:true}; controls.report = '结果为五';
  app.accept(input()); await steps(2);
  const v = [...views.values()][0]!;
  v.run.status = 'completed'; v.revision = randomUUID(); await steps(6);
  assert.equal(goals.read(app.view().jobs[0]!.goal).delivery, 'idle');
  assert.equal(app.view().messages.filter(m => m.text.includes('结果为五')).length, 1);
});

test('执行会话直接追问使已交付目标恢复活跃', async t => {
  const {app,input,steps,views,controls,goals} = fixture(t);
  controls.review = {retention:'idle'};
  app.accept(input()); await steps(2);
  const v = [...views.values()][0]!;
  v.run.status = 'completed'; v.revision = randomUUID(); await steps(6);
  const id = app.view().jobs[0]!.goal;
  assert.equal(goals.read(id).delivery, 'idle');
  v.run.id = randomUUID(); v.run.status = 'running'; v.revision = randomUUID();
  v.entries.push({kind:'message',role:'user',text:'继续查',sequence:2});
  await steps(1);
  assert.equal(goals.list({status:'live'}).tasks[0]?.id, id);
});

for (const verdict of ['deliver','archive','wait']) test(`未送达或需人决定不能静默结束：${verdict}`, async t => {
  const {app,input,steps,views,controls,goals} = fixture(t);
  controls.review = {verdict, retention:'idle', archiveReady:true, needsUser:true};
  if (verdict !== 'wait') controls.report = '';
  app.accept(input()); await steps(2);
  const v = [...views.values()][0]!;
  v.run.status = 'completed'; v.revision = randomUUID(); await steps(6);
  const goal = goals.read(app.view().jobs[0]!.goal);
  assert.equal(goal.status, 'active');
  assert.equal(goal.delivery, undefined);
  if (verdict === 'wait') assert.equal(goal.attention?.kind, 'decision');
});


test('重复原话跨两页仍可按身份读取准确位置', t => {
  const { app, input, open } = fixture(t);
  const original = input('相同原话');
  app.accept(original);
  for (let i=0; i<200; i++) app.accept(input(original.text));
  const next = open();
  assert.deepEqual(next.location({ id: original.id }), { id: original.id, seq: 1 });
  assert.equal(next.location({ id: randomUUID() }), null);
  const older = next.view(next.view().messages[0]!.seq);
  assert.equal(next.view(older.messages[0]!.seq).messages[0]!.id, original.id);
});

test('按目标跨页读取动态和最新位置共用只读授权，剔除其他目标和私有输入', async t => {
  const { app, root, input, goals } = fixture(t);
  const store = assistantStore(() => root);
  const goal = randomUUID();
  for (let i = 0; i < 51; i++) store.accept({ ...input(), goal }, undefined, () => {});
  store.accept({ ...input(), goal: randomUUID() }, undefined, () => {});
  const http = developmentWorkbenchHttp(goals, undefined, app);
  const read = (action: string, authorizeRead = () => {}) => http.handleTopLevel({
    pathname: '/api/v1/development-workbench/assistant/' + action, request: { method: 'GET' },
    searchParams: new URLSearchParams({ goal }), authorizeRead,
  });
  for (const route of ['location', 'timeline']) await assert.rejects(read(route, () => { throw Error('denied'); }), /denied/);
  const latest = app.timeline(goal, Number.MAX_SAFE_INTEGER);
  assert.deepEqual((await read('timeline'))?.body, latest);
  assert.equal(latest.earlier, true);
  assert.equal(latest.messages.length, 50);
  assert.equal('input' in latest.messages[0]!, false);
  assert.deepEqual((await read('location'))?.body, { location: { id: latest.messages[0]!.id, seq: 51 } });
  assert.deepEqual(app.timeline(goal, latest.messages.at(-1)!.seq).messages.map(m => m.seq), [1]);
});

test('主聊补充收尾：答复和决策均收到本条引用，最近聊天不覆盖引用，重启后仍可定位', async t => {
  const { app, input, steps, views, controls, goals, prompts, open, scope } = fixture(t);
  controls.review = { noChanges: true };
  app.accept(input('修复模型选择')); await steps(2);
  const v = [...views.values()][0]; v.run.status = 'completed'; v.revision = randomUUID();
  await steps(6);
  const a = goals.read(app.view().jobs[0]!.goal);
  const b = goals.create({title:'阅读体验',expected:'压缩附件',workspaceIds:[scope],requestId:'reading'});
  app.accept({...input('核对阅读体验', []),mode:'chat',goal:b.id,goalRevision:b.revision}); await steps(2);
  const msg = {...input('收尾', []),routing:'task' as const,goal:a.id,goalRevision:a.revision};
  const ref = {id:a.id, title:a.title, revision:a.revision};
  controls.actions=[]; controls.lifecycle={goal:a.id,mode:'archive'}; controls.review={archiveReady:true};
  const offset=prompts.length;
  app.accept(msg);
  assert.deepEqual(app.view().messages.find(e=>e.id===msg.id)?.goalReference,ref);
  await steps(9);
  const turns=prompts.slice(offset).filter(p=>p.includes('"current":[') && p.includes(msg.id));
  assert.equal(turns.length,2);
  for(const p of turns) assert.deepEqual(JSON.parse(p.split('\n').at(-1)!).current[0].goalReference,ref);
  assert.deepEqual(open().view().messages.find(e=>e.id===msg.id)?.goalReference,ref);
  assert.equal(goals.read(a.id).status,'completed');
  assert.equal(goals.read(b.id).revision,b.revision);
});

test('普通目标提示不锁定归属；失败后另一个目标承接，不污染原要求或阻止交付', async t => {
  const { app, input, controls, action, steps, goals, views, root, calls, prompts, scope } = fixture(t);
  app.accept(input('修复热更新'));
  await steps(2);
  const job = app.view().jobs[0];
  const target = goals.create({ title: '定位', expected: '跳转高亮', workspaceIds: [scope], requestId: 'locate' });
  const ask = () => ({ ...input('增加引用跳转', []), routing: 'task' as const, goal: job.goal, goalRevision: goals.read(job.goal).revision });
  const failed = ask();
  controls.interrupt = () => { throw Object.assign(new Error('中断'), { status: 409 }); };
  app.accept(failed);
  await steps(1);
  assert.equal(app.view().messages.find(e => e.id === failed.id)?.goal, undefined);
  assert.equal(app.view().messages.find(e => e.id === failed.id)?.goalReference?.id, job.goal);
  delete controls.interrupt;
  controls.actions = [{ ...action(), goal: target.id }];
  controls.findGoal = '定位';
  const retry = ask();
  controls.ids = [retry.id];
  app.accept(retry);
  await steps(2);
  assert.ok(prompts.some(p => p.includes(`"goalHint":"${job.goal}"`) && p.includes(target.id)));
  const store = assistantStore(() => root);
  assert.equal(store.superseded(store.get(job.id)), false);
  assert.equal(store.events([retry.id])[0]!.goal, target.id);
  assert.equal(app.view().messages.find(e => e.id === retry.id)?.goalReference?.id, job.goal);
  assert.deepEqual(store.instructions(target.id), [retry.text]);
  const v = views.get(job.conversation!);
  v.run.status = 'completed';
  v.revision = randomUUID();
  await steps(5);
  assert.equal(app.view().jobs.find(j => j.id === job.id)?.phase, 'delivered');
  assert.equal(calls.length, 2);
});

test('提示下显式新建不继承旧目标；有效撤回阻止后续但不能否认原结果', async t => {
  const { app, input, controls, action, steps, goals, views, calls } = fixture(t);
  app.accept(input());
  await steps(2);
  const job = app.view().jobs[0];
  const ask = (text: string) => ({ ...input(text, []), routing: 'task' as const, goal: job.goal, goalRevision: goals.read(job.goal).revision });
  controls.actions = [{ ...action(), goal: '' }];
  app.accept(ask('另建一个目标'));
  await steps(2);
  assert.ok(app.view().jobs.some(j => j.goal !== job.goal));
  const stop = ask('停止后续补办');
  controls.actions = [];
  controls.owner = job.goal;
  controls.ids = [stop.id];
  app.accept(stop);
  await steps(1);
  const v = views.get(job.conversation!);
  v.run.status = 'completed';
  v.revision = randomUUID();
  controls.verdict = 'follow';
  controls.write = (data: any) => data.receipt?.status === 'completed' && data.actionResult?.reason.includes('后续要求')
    ? '原执行已完成，按照后续要求已停止。' : '原执行没有完成';
  await steps(5);
  const after = app.view().jobs.find(j => j.id === job.id)!;
  assert.equal(after.phase, 'blocked');
  assert.equal(after.executionCompleted, true);
  assert.match(after.detail!, /原执行已完成.*后续要求.*\n.*第 3 节/);
  assert.match(app.view().messages.at(-1)!.text, /原执行已完成.*后续要求/);
  assert.doesNotMatch(app.view().messages.at(-1)!.text, /原执行回报/);
  assert.equal(calls.length, 2);
});

test('主聊与在途汇报共用答复线程，排队后取消过期发布', async t => {
  const { app, input, steps, controls, views } = fixture(t);
  app.accept(input());
  await steps(2);
  const v = [...views.values()][0];
  v.run.status = 'completed';
  v.revision = randomUUID();
  await steps(1);
  const started = Promise.withResolvers<void>();
  const report = Promise.withResolvers<string>();
  controls.write = () => {
    started.resolve();
    return report.promise;
  };
  const background = app.step();
  await started.promise;
  assert.equal(app.view().activity, 'report');
  const stages: (string | undefined)[] = [];
  controls.observeActivity = () => stages.push(app.view().activity);
  app.accept({ ...input('只聊天'), mode: 'chat' });
  const foreground = app.step();
  assert.equal(app.view().activity, 'thinking');
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.deepEqual(stages, []); // Both use the sole answer thread.
  report.resolve('旧汇报不应发布');
  await Promise.all([foreground, background]);
  assert.deepEqual(stages, ['answer']);
  assert.equal(app.view().activity, undefined);
  assert.ok(!app.view().messages.some(m => m.text === '旧汇报不应发布'));
});

test('缓存累计只统计答复、交办、复核、汇报的实际生成，不计执行或重复观察', async t => {
  const { app, input, controls, views, steps, open } = fixture(t);
  controls.usage = [
    { input: 10, cached: 0 }, { input: 100, cached: 0 },
    { input: 300, cached: 240 }, { input: 90, cached: 50 },
  ];
  app.accept(input());
  await steps(2);
  const view = [...views.values()][0];
  view.run.status = 'completed';
  view.revision = randomUUID();
  await steps(5);
  assert.deepEqual(open().cacheTotals(), {answer:null,decision:null,check:null});
});

test('助手用量在独立实例和重启之间共享，按本地今天和滚动范围加权，缺报不算零', async t => {
  const { root, open, goals } = fixture(t);
  const { assistantWindows } = await import('../../src/modules/workbench/application/assistant-window.ts');
  const reader = open();
  const writer = assistantWindows(assistantStore(() => root));
  const now = new Date(2026, 11, 27, 12).getTime();
  t.mock.timers.enable({ apis: ['Date'], now: now - 8 * 86400000 });
  writer.record('answer', { input: 1, cached: 1 });
  t.mock.timers.setTime(now - 86400000);
  writer.record('answer', { input: 100, cached: 100 });
  t.mock.timers.setTime(now - 7200000);
  writer.record('answer', { input: 300, cached: 0, output: 0 });
  t.mock.timers.setTime(now);
  writer.record('answer', { input: 50, output: 10, reset: true });
  writer.recent('answer', 'secret', 2, 100, () => [], () => true);
  writer.recent('answer', 'other', 3, 100, () => [], () => true);
  writer.clear();
  assert.equal(reader.diagnostics('1h').answer!.hitRate, null);
  assert.equal(reader.cacheTotals().answer, null);
  assert.equal(reader.diagnostics('today').answer!.hitRate, 0);
  const http = developmentWorkbenchHttp(goals, undefined, reader);
  const query = (range: string, authorizeRead = () => {}) => http.handleTopLevel({
    pathname: '/api/v1/development-workbench/assistant/diagnostics', request: { method: 'GET' },
    searchParams: new URLSearchParams({ range }), authorizeRead,
  });
  await assert.rejects(query('1h', () => { throw Error('denied'); }), /denied/);
  await assert.rejects(query('all'), /请选择/);
  assert.deepEqual((await query('today'))?.body, reader.diagnostics('today'));
  const row = open().diagnostics('7d').answer!;
  assert.equal(row.calls, 3);
  assert.equal(row.hitRate, 0.25);
  assert.equal(row.cacheMissing, 1);
  assert.equal(row.output, 10);
  assert.equal(row.outputMissing, 1);
  assert.equal(row.reasons.identityChanged, 1);
  assert.equal(row.reasons.transportWindowMiss, 1);
  assert.equal(row.reasons.stopped, 1);
  assert.doesNotMatch(JSON.stringify(row), /secret/);
});

for (const verdict of ['deliver', 'finish']) test(`只读调查完成但复核指出必需指标缺失，不能按无变更交付：${verdict}`, async t => {
  const { app, input, controls, steps, views, goals } = fixture(t);
  controls.review = { verdict, noChanges: true, missingRequired: ['缓存命中率'], summary: '已定位统计异常，缺少调用样本。' };
  controls.write = (data: any) => JSON.stringify({ text: `${data.missing[0]}暂时查不到。\n\n没有调用样本。\n\n有样本后才能核算。`, result: `${data.missing[0]}暂时查不到。`, cause: '没有调用样本。', next: '有样本后才能核算。' });
  app.accept(input('只读查实际缓存命中率'));
  await steps(2);
  const [job] = app.view().jobs;
  const view = views.get(job.conversation!);
  view.run.status = 'completed';
  view.revision = randomUUID();
  await steps(5);
  assert.equal(app.view().jobs[0].phase, 'blocked');
  assert.ok(!goals.read(job.goal).delivery);
  assert.match(app.view().messages.at(-1)!.text, /缓存命中率暂时查不到/);
});

for (const mode of ['resolve', 'unrelated', 'stale'] as const) test(`待决问题只由对应版本和当前用户要求取代：${mode}`, async t => {
  const { app, input, action, controls, goals, scope, steps, calls } = fixture(t);
  const goal = goals.create({ title: '改造任务', expected: '交付', workspaceIds: [scope], requestId: 'task', status: 'active' });
  const g = goals.update(goal.id, { expectedRevision: goal.revision, attention: { kind: 'decision', reason: '是否保留' } });
  const msg = { ...input(mode === 'unrelated' ? '检查别的事项' : '撤销改造后交付'), goal: g.id, goalRevision: g.revision };
  controls.actions = [{ ...action(), goal: g.id }];
  controls.ids = [msg.id];
  controls.state = mode === 'unrelated'
    ? [{ goal: g.id, revision: g.revision, next: 'decision' }]
    : [{ goal: g.id, revision: g.revision - Number(mode === 'stale'), next: 'active', message: msg.id }];
  app.accept(msg);
  await steps(2);
  assert.equal(calls.length, mode === 'stale' ? 0 : 1);
  assert.equal(goals.read(g.id).attention?.kind, mode === 'resolve' ? undefined : 'decision');
});

test('待决目标未说明本批结论时决策无效并反馈重试，不派发', async (t) => {
  const { app, input, action, controls, goals, scope, steps, calls, prompts } = fixture(t);
  const goal = goals.create({ title: '改造任务', expected: '交付', workspaceIds: [scope], requestId: 'task', status: 'active' });
  const g = goals.update(goal.id, { expectedRevision: goal.revision, attention: { kind: 'decision', reason: '是否保留' } });
  const msg = { ...input('撤销改造后交付'), goal: g.id, goalRevision: g.revision };
  controls.actions = [{ ...action(), goal: g.id }];
  controls.ids = [msg.id];
  controls.state = [];
  app.accept(msg);
  await steps(3);
  assert.equal(calls.length, 0);
  assert.equal(goals.read(g.id).attention?.kind, 'decision');
  const decisionPrompts = prompts.filter((p) => p.includes('只返回 JSON'));
  assert.equal(decisionPrompts.length, 3);
  assert.match(decisionPrompts[1]!, /"previousFailure":"目标「改造任务」必须在 state 中给出下一状态/);
});

test('主聊答复待决定并续办派发后，发布完成即可正常收尾归档', async (t) => {
  const { app, input, action, controls, steps, goals, views } = fixture(t);
  app.accept(input('发布前核对'));
  await steps(2);
  const job = app.view().jobs[0]!;
  const view = views.get(job.conversation!)!;
  view.run.status = 'completed';
  view.revision = randomUUID();
  controls.review = { verdict: 'wait', needsUser: true, summary: '等待确认是否发布' };
  await steps(6);
  const waiting = goals.read(job.goal);
  assert.equal(waiting.attention?.kind, 'decision');
  assert.ok(app.view().messages.some(m => m.role === 'assistant' && m.userQuestion === 'decision' && m.goal === job.goal));
  const answer = { ...input('发布', []), routing: 'task' as const, goal: job.goal, goalRevision: waiting.revision };
  controls.actions = [{ ...action(), kind: 'continue', goal: job.goal, task: job.id }];
  controls.ids = [answer.id];
  controls.state = [{ goal: job.goal, revision: waiting.revision, next: 'active', message: answer.id }];
  controls.review = { verdict: 'archive', archiveReady: true };
  app.accept(answer);
  await steps(10);
  const done = goals.read(job.goal);
  assert.equal(done.attention, undefined);
  assert.equal(done.status, 'completed');
});

test('决策限流三次后重启恢复，答复与派发均只发生一次', async t => {
  const { app, input, controls, open, calls, prompts } = fixture(t);
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  let attempts = 0;
  controls.interrupt = () => { if (++attempts <= 3) throw Object.assign(new Error('限流'), {code:'model_rate_limited', status:429}); };
  app.accept(input());
  for (const delay of [2000, 4000, 8000]) {
    const next = open();
    await next.step();
    await next.step();
    assert.equal(calls.length, 0);
    t.mock.timers.tick(delay);
  }
  const next = open();
  await next.step(); await next.step();
  assert.equal(attempts, 4);
  assert.equal(prompts.length, 5);
  assert.equal(calls.length, 1);
});

test('无动作也未确认仅答复时明确告知未派发', async t => {
  const { app, input, controls, steps } = fixture(t);
  controls.actions = [];
  app.accept(input('还原两个模块'));
  await steps(1);
  assert.match(app.view().messages.at(-1)!.text, /未派发/);
  controls.answerOnly = true;
  app.accept(input('进度？'));
  await steps(1);
  assert.equal(app.view().messages.filter(m => m.text.includes('未派发')).length, 1);
});

for (const kind of ['progress', 'scope', 'open', 'race'] as const) test(`归档只采用重新复核过的连续进展：${kind}`, async t => {
  const { app, input, steps, goals, views, controls, calls, prompts } = fixture(t);
  app.accept(input('撤销重构，核对后归档'));
  await steps(2);
  const job = app.view().jobs[0]!;
  const view = views.get(job.conversation!);
  view.run.status = 'completed'; view.revision = randomUUID();
  const initial = goals.read(job.goal);
  let current = goals.update(job.goal, { expectedRevision: initial.revision, progress: '已还原' });
  if (kind === 'scope') {
    current = goals.update(job.goal, { expectedRevision: current.revision, expected: '另有新要求' });
    current = goals.update(job.goal, { expectedRevision: current.revision, expected: initial.expected });
  }
  current = goals.update(job.goal, { expectedRevision: current.revision, progress: '还原已验证' });
  controls.verdict = 'archive'; controls.review = { archiveReady: true };
  if (kind === 'open') controls.coverage = (data: any) => data.coverageKeys.map((key: string) =>
    ({key, status: key === 'progress' ? 'open' : 'met', basis: '核对'}));
  if (kind === 'race') controls.onReview = () => {
    controls.onReview = undefined;
    goals.update(job.goal, {expectedRevision: current.revision, attention: {kind:'decision',reason:'另有问题'}});
  };
  await steps(8);
  assert.equal(goals.read(job.goal).status, kind === 'progress' ? 'completed' : 'active');
  assert.equal(!!view.archived, kind === 'progress');
  assert.equal(calls.length, 1);
  assert.ok(prompts.some(p => p.includes('还原已验证') && p.includes(`"progressOnly":${kind !== 'scope'}`)));
});

for (const mode of ['archive','finish'] as const) test(`历史评审和新执行按整体回执核对，原话不串写：${mode}`, async t => {
  const {app, input, steps, goals, views, controls, calls, prompts, action, root, open} = fixture(t);
  controls.actions = [action(), {...action(),kind:'review',brief:'独立评审'}];
  app.accept(input('改造并独立评审'));
  await steps(2);
  for (const v of views.values()) { v.run.status='completed'; v.revision=randomUUID(); }
  await steps(7);
  const jobs=app.view().jobs, main=jobs.find(j=>!j.review)!, old=jobs.find(j=>j.review)!;
  const goal=goals.read(main.goal);
  const correction={...input('撤销重构并收尾归档'), goal:goal.id, goalRevision:goal.revision};
  controls.actions=[{...action(),kind:'continue',goal:goal.id,task:main.id}];
  controls.ids=[correction.id];
  controls.verdict=mode;
  controls.review=mode==='archive'?{archiveReady:true}:{archiveMessageId:correction.id,finishTasks:[main.id]};
  app.accept(correction);
  await steps(4);
  if(mode==='finish') {controls.verdict='deliver';controls.review={archiveReady:true};}
  const resumed=open();
  for(let i=0;i<9;i++)await resumed.step();
  assert.equal(goals.read(goal.id).status,'completed',JSON.stringify(resumed.view().messages.at(-1)));
  assert.equal(calls.length,mode==='archive'?3:4);
  assert.equal(views.get(old.conversation!).run.id,old.run);
  assert.ok(!assistantStore(()=>root).get(old.id).sources.includes(correction.id));
  if(mode==='finish') {
    const review=JSON.parse(prompts.findLast(p=>p.includes('"source":"goal_review"'))!.split('\n').at(-1)!);
    assert.ok(review.tasks.find((j:any)=>j.task===main.id).closeout.request);
    assert.equal(review.tasks.find((j:any)=>j.task===old.id).closeout.run,old.run);
  }
});

for (const outcome of ['ready','gap','human'] as const) test(`仅归档不制造新回执，重启后至多重新核对一次：${outcome}`, async t => {
  const {app, input, steps, controls, goals, views, calls, open, prompts} = fixture(t);
  app.accept(input('核对旧版'));
  await steps(2);
  const v = [...views.values()][0]!;
  v.run.status='completed'; v.revision=randomUUID();
  controls.verdict='archive'; controls.review={archiveReady:false};
  let reviews=0;
  controls.onReview=()=>{
    const data=JSON.parse(prompts.at(-1)!.split('\n').at(-1)!);
    if (!data.lifecycle) return;
    reviews++;
    assert.equal(data.lifecycle.batchConfirmed,true);
    assert.equal(data.tasks[0].closeout.run, v.run.id);
    assert.equal(data.tasks[0].closeout.request,undefined);
    controls.verdict=data.lifecycle.reconciled && outcome==='ready'?'deliver':'wait';
    controls.review={archiveReady:controls.verdict==='deliver',needsUser:outcome==='human'};
  };
  for(let i=0;i<10 && !reviews;i++) await app.step();
  const resumed=open();
  for(let i=0;i<8;i++) await resumed.step();
  assert.equal(reviews,outcome==='human'?1:2);
  assert.equal(calls.length,1);
  assert.equal(goals.read(app.view().jobs[0]!.goal).status,outcome==='ready'?'completed':'active');
});

test('模型判定可归档也不能用旧轮回执替代已派发的收尾请求', async t => {
  const { app, input, controls, steps, views, root, goals, calls } = fixture(t);
  app.accept(input('完成后收尾'));
  await steps(2);
  const job = app.view().jobs[0]!;
  const view = views.get(job.conversation!);
  view.run.status = 'completed'; view.revision = randomUUID();
  controls.verdict = 'archive';
  controls.review = {archiveReady: false};
  const store = assistantStore(() => root);
  for (let n=0; n<6 && !store.get(job.id).lifecycle; n++) await steps(1);
  const checking = store.get(job.id);
  assert.equal(checking.lifecycle?.run, job.run);
  // Simulate a recovered batch pointing to an unconfirmed request, with only the old receipt.
  store.save({...checking, lifecycle: {id: checking.lifecycle!.id, mode: 'finish', request: randomUUID()}});
  controls.verdict = 'deliver'; controls.review = {archiveReady: true};
  await steps(5);
  assert.equal(goals.read(job.goal).status, 'active');
  assert.equal(store.get(job.id).phase, 'blocked');
  assert.equal(calls.length, 1);
  assert.ok(!view.archived);
});

test('已核对的同目标来源不能吞掉排队收尾后的新撤回', async t => {
  const { app, input, controls, steps, views, root, goals, calls } = fixture(t);
  app.accept(input('修改后收尾'));
  await steps(2);
  const job = app.view().jobs[0]!;
  const view = views.get(job.conversation!);
  view.run.status = 'completed'; view.revision = randomUUID();
  controls.verdict = 'finish'; controls.review = {finishTasks: [job.id]};
  const store = assistantStore(() => root);
  for (let n=0; n<6 && !store.get(job.id).lifecycle; n++) await steps(1);
  assert.equal(store.get(job.id).phase, 'queued');
  const msg = {...input('先别收尾'),goal:job.goal,goalRevision:goals.read(job.goal).revision};
  controls.actions=[]; controls.owner=job.goal; controls.ids=[msg.id];
  app.accept(msg);
  await steps(6);
  assert.equal(calls.length, 1);
  assert.ok(!view.archived);
  assert.equal(goals.read(job.goal).status, 'active');
});

for (const kind of ['linked', 'other', 'scope', 'removed', 'missing', 'recheck', 'finish'] as const)
  test(`关联正式任务后按完整回报核对收尾：${kind}`, async t => {
    const { app, input, steps, goals, views, controls, calls, prompts } = fixture(t, () =>
      ({ workspaceName: '测试', title: '交付', status: 'completed' }));
    app.accept(input('实施后收尾'));
    await steps(2);
    const job = app.view().jobs[0]!, view = views.get(job.conversation!);
    const key = { workspaceId: job.scope, taskId: 'proof' };
    view.taskLinks = [key];
    view.run.status = 'completed'; view.revision = randomUUID();
    const update = (patch: object) => goals.update(job.goal, { expectedRevision: goals.read(job.goal).revision, ...patch });
    update({ addFormalTask: kind === 'other' ? { ...key, workspaceId: randomUUID() } : key });
    if (kind === 'scope') update({ expected: '增加范围' });
    if (kind === 'removed') { update({ removeFormalTask: key }); update({ addFormalTask: key }); }
    update({ progress: '已自举' });
    controls.verdict = 'archive'; controls.review = { archiveReady: true };
    if (kind === 'missing' || kind === 'recheck') controls.coverage = (data: any) => data.coverageKeys
      .filter((key: string) => key !== 'formalTasks').map((key: string) => ({key, status: 'met', basis:'回报'}));
    if (kind === 'finish') {
      controls.verdict = 'finish'; controls.review = { archiveMessageId:job.sources?.at(-1), finishTasks: [job.id] };
      for (let i = 0; i < 6 && calls.length === 1; i++) await steps(1);
      controls.verdict = 'deliver'; controls.review = { archiveReady: true };
    }
    await steps(6);
    if (kind === 'recheck') {
      const blocked = app.view().jobs[0]!;
      assert.equal(blocked.phase, 'blocked');
      controls.coverage = undefined;
      await app.control({ id: job.id, version: blocked.version, action: 'recheck' });
      await steps(6);
    }
    const closed = kind === 'linked' || kind === 'recheck' || kind === 'finish';
    if (!closed) assert.equal(app.view().jobs[0]!.canRecheck, kind === 'missing');
    assert.equal(goals.read(job.goal).status, closed ? 'completed' : 'active');
    assert.equal(!!view.archived, closed);
    if (closed) assert.ok(prompts.some(p => p.includes('"taskId":"proof"') && p.includes('已自举')));
    assert.equal(calls.length, kind === 'finish' ? 2 : 1);
  });


test('连续未报的开发成果随验收答复交付，仅读取的历史轮不登记，重启可查', async t => {
  const { app, root, input, steps, views, controls, prompts } = fixture(t);
  app.accept(input('开发长文独立阅读并验证'));
  await steps(2);
  const job = app.view().jobs[0];
  const view = views.get(job.conversation!);
  view.run.status = 'completed';
  view.revision = randomUUID();
  const first = view.run.id;
  controls.finals = { [first]: '长文可独立打开，仅在预览可用' };
  controls.verdict = 'follow';
  for (let i = 0; i < 6 && view.run.id === first; i++) await steps(1);
  const second = view.run.id;
  assert.notEqual(second, first);
  controls.finals[second] = '旧样例已撤销';
  for (let i = 0; i < 6 && view.run.id === second; i++) await steps(1);
  assert.notEqual(view.run.id, second);
  controls.finals[view.run.id] = '验证：模拟转化率从6%到9%';
  controls.verdict = 'deliver';
  controls.review = { retention: 'acceptance', notify: false };
  const text = '预览已支持独立阅读，请体验长文打开效果。';
  controls.write = (data: any) => {
    controls.last = data;
    return JSON.stringify({ text, readings: [{ title: '预览说明', markdown: '仅在预览环境可用。' }], coverage: [
      { index: data.previousReceipts.findIndex((r: any) => r.run === first), quote: '预览已支持独立阅读' },
      { index: 0, quote: '未在正文出现' }, { index: 99, quote: text },
    ] });
  };
  await steps(5);
  assert.equal(controls.last.stage, '待验收');
  assert.equal(controls.last.previousReceipts.length, 2);
  assert.ok(controls.last.previousReceipts.every((r: any) => !r.feedback));
  assert.match(controls.last.previousReceipts[1].excerpt, /长文可独立打开/);
  assert.match(prompts.at(-1)!, /不要复述内部摘要、逐轮流水账、测试题答案/);
  assert.match(prompts.at(-1)!, /coverage.*同级加 readings/);
  assert.deepEqual(app.view().messages.at(-1)?.readings, [{ title: '预览说明', markdown: '仅在预览环境可用。' }]);
  assert.equal(app.view().messages.at(-1)?.text, text);
  const history = assistantStore(() => root).reportHistory(job.goal, [job.id]);
  assert.deepEqual(history.map(r => r.run).sort(), [first, view.run.id].sort());
  assert.ok(history.every(r => r.message.text === text));
});

test('主聊按执行轮交付插图和独立长文，普通引用不追加预览正文', async t => {
  const {app,controls,steps,input,views}=fixture(t);
  const path='/reports/trend.png';
  const chart={title:'趋势图',path,after:'转化下降。'};
  const document={title:'统计说明',markdown:'# 统计说明\n\n尚未验证生产数据。'};
  const text='转化下降。\n\n仍需核对样本。';
  controls.report=JSON.stringify({text,readings:[chart,chart,{title:'未确认',path:'/other.png'},document]});
  app.accept(input('请分析趋势')); await steps(2);
  const v=[...views.values()][0];
  v.entries.push({sequence:2,kind:'tool',runId:v.run.id,presentedFiles:[{path}]});
  v.run.status='completed';v.revision=randomUUID();await steps(5);
  const msg=app.view().messages.at(-1)!;
  assert.equal(msg.text,text);
  assert.deepEqual(msg.readings,[chart,document]);
  const legacyReply = { ...input('第二段呢？'), replyTo: msg.id, readingIndex: 1 };
  app.accept(legacyReply);
  assert.equal(app.view().messages.at(-1)!.reference!.text, text);
});

test('旧客户端的阅读背景不再注入材料或生成引用', async t => {
  const { app, input, controls, prompts, steps } = fixture(t);
  controls.chat = JSON.stringify({ text: '两份报告', readings: [
    { title: '甲', markdown: '不选的样本' }, { title: '乙', markdown: '乙的抽检数为37' },
  ] });
  app.accept({ ...input('给我报告'), mode: 'chat' });
  await steps(1);
  delete controls.chat;
  assert.match(prompts[0], /默认只用气泡回答.*独立阅读价值[\s\S]*"readings":\[\{"title":.*"markdown"/);
  const message = app.view().messages.at(-1)!.id;
  prompts.length = 0;
  const legacyMessage = { ...input('刚才的抽检数？'), mode: 'chat' as const, recentReading: { message, index: 1 } };
  app.accept(legacyMessage);
  assert.equal(app.view().messages.at(-1)?.reference, undefined);
  await steps(2);
  assert.doesNotMatch(prompts[0], /乙的抽检数为37|recentReading/);
  assert.doesNotMatch(prompts[0], /不选的样本/);
  app.accept({ ...input('你好'), mode: 'chat' });
  await steps(2);
  assert.doesNotMatch(prompts.at(-1)!, /乙的抽检数为37/);
});

test('主聊用本轮执行原文交付长方案，拒绝跨任务来源', async t => {
  const { app, input, controls, steps, views, prompts } = fixture(t);
  app.accept(input('完整评估方案'));
  await steps(2);
  const [job] = app.view().jobs;
  const v = views.get(job.conversation!);
  const markdown = '# 结果\n\n' + '未随机分组。'.repeat(2000);
  controls.finals = { [v.run.id]: markdown };
  controls.report = JSON.stringify({ text: '不能认定因果。', readings: [
    { title: '错误', sourceTask: 'unknown' }, { title: '完整方案', sourceTask: job.id },
  ] });
  v.run.status = 'completed'; v.revision = randomUUID();
  await steps(5);
  const reports = prompts.filter(p => p.includes('"source":"goal_report"'));
  assert.equal(reports.length, 1);
  assert.match(reports[0]!, /复杂答复结论先行.*风险、限制.*摘要保留有用的层级/);
  assert.match(reports[0]!, /默认只用气泡回答.*独立阅读价值.*不要仅因调查复杂、执行回报长或已有材料就附文[\s\S]*决定附文后才[\s\S]*receipt.files[\s\S]*sourceTask[\s\S]*"markdown"/);
  assert.deepEqual(app.view().messages.at(-1)!.readings, [{ title: '完整方案', markdown }]);
});

for (const mode of ['success', 'repair', 'invalid', 'offline', 'stale']) test(`更新受阻不直贴清单：${mode}`, async t => {
  const { app, input, controls, steps, views, calls, prompts } = fixture(t);
  const request = '按你的建议实现，然后更新到开发版给我看看。';
  const summary = '执行回报显示，241 项测试通过，文稿未提交。' + '内部技术细节'.repeat(60);
  controls.review = { verdict: 'wait', missingRequired: ['本机安装','页面验证'], summary };
  const seen: any[] = [];
  const result = '长文阅读已做好，但开发版还没更新。';
  controls.write = (data: any) => {
    seen.push(data);
    if (mode === 'offline') throw Error('offline');
    if (mode === 'stale') app.accept(input('暂停更新'));
    if (mode === 'invalid' || (mode === 'repair' && seen.length === 1)) return summary;
    return JSON.stringify({text: result + '\n\n一份未提交的文稿挡住了更新。\n\n请确认能否暂时移出文稿，更新后再恢复。', result, cause:'一份未提交的文稿挡住了更新。', next:'请确认能否暂时移出文稿，更新后再恢复。'});
  };
  app.accept(input(request));
  await steps(2);
  const job = app.view().jobs[0];
  const view = views.get(job.conversation!);
  controls.finals = { [view.run.id]: '长文阅读已实现，开发版安装被拦截。' };
  view.run.status = 'completed';
  view.revision = randomUUID();
  for (let i = 0; i < 5 && !seen.length; i++) await steps(1);
  assert.equal(seen[0].mode, 'blocked');
  assert.match(prompts.find(p => p.includes('"mode":"blocked"'))!, /复杂答复结论先行.*风险、限制/);
  assert.equal(seen[0].original[0].text, request);
  assert.match(seen[0].tasks[0].receipt.final, /长文阅读/);
  assert.equal(seen.length, ['repair','invalid'].includes(mode) ? 2 : 1);
  assert.equal(calls.length, 1);
  const message = app.view().messages.at(-1)!.text;
  assert.doesNotMatch(message, /241|内部技术细节|仍缺少|执行回报|missingRequired/);
  if (mode === 'stale') return assert.equal(message, '暂停更新');
  assert.equal(app.view().jobs[0].phase, 'blocked');
  assert.match(app.view().jobs[0].detail!, /本机安装/);
  if (mode === 'invalid' || mode === 'offline') assert.match(message, /任务详情/);
  else assert.deepEqual(message.split('\n\n'), [result,'一份未提交的文稿挡住了更新。','请确认能否暂时移出文稿，更新后再恢复。']);
});

for (const scenario of ['decision', 'resolved', 'archive', 'acceptance', 'keep', 'manual', 'stale', 'oldQuote'] as const)
  test(`生命周期重核保留现场：${scenario}`, async t => {
    const { app, input, steps, controls, views, calls, goals, prompts } = fixture(t);
    app.accept(input('实施并交付')); await steps(2);
    const job = app.view().jobs[0]!, v = views.get(job.conversation!);
    v.run.status = 'completed'; v.revision = randomUUID(); v.entries.push({sequence:2,kind:'tool'});
    controls.review = scenario === 'keep' ? { retention: 'keep' } : scenario === 'acceptance' ? {} :
      { verdict: 'wait', needsUser: true, summary: '原环境不可用，等待核对' };
    await steps(7);
    if (scenario === 'manual') goals.changeStatus(job.goal, {expectedRevision:goals.read(job.goal).revision,
      status:'decision', reason:'原环境不可用，等待核对；由我决定'});
    controls.closeoutResult = '现场验证：原环境已恢复，运行版本一致';
    const goal = goals.read(job.goal);
    const archive = scenario === 'archive';
    controls.actions = []; controls.lifecycle = { goal: goal.id, mode: archive ? 'archive' : 'finish' };
    controls.review = { archiveReady: goal.attention?.kind === 'decision', ...(scenario !== 'decision' && {
      resolvedBlocker: { revision: goal.revision - Number(scenario === 'stale'), kind:'external',
        quote: scenario === 'oldQuote' ? '已核对，见文档第 3 节' : controls.closeoutResult },
    }) };
    if (goal.attention?.kind === 'decision')
      controls.state = [{ goal: goal.id, revision: goal.revision, next: 'decision' }];
    else if (goal.attention?.kind === 'acceptance')
      controls.state = [{ goal: goal.id, revision: goal.revision, next: 'acceptance' }];
    app.accept({...input(archive ? '仅归档' : '收尾', []), routing:'task', goal:goal.id, goalRevision:goal.revision});
    await steps(10);
    const current = goals.read(job.goal);
    assert.equal(calls.length, archive ? 1 : 2);
    if (goal.attention?.kind === 'decision') {
      assert.ok(prompts.some(p => p.includes('"userRequested":true') && p.includes('原环境不可用')));
      if (!archive) assert.match(calls[1].text, /原环境不可用/);
    }
    assert.equal(current.status, 'active');
    if (scenario === 'resolved') assert.equal(current.delivery, 'idle');
    if (scenario !== 'resolved') {
      assert.deepEqual(current.attention, goal.attention);
      assert.equal(current.delivery, goal.delivery);
      assert.ok(!v.archived);
    }
  });

test('主聊明确收尾归档并要求取代待决定时解除标记并完成归档', async (t) => {
  const { app, input, steps, controls, goals, views } = fixture(t);
  app.accept(input('实施并交付'));
  await steps(2);
  const job = app.view().jobs[0]!, view = views.get(job.conversation!)!;
  view.run.status = 'completed';
  view.revision = randomUUID();
  controls.review = { verdict: 'wait', needsUser: true, summary: '是否接受限制并发布' };
  await steps(6);
  const waiting = goals.read(job.goal);
  assert.equal(waiting.attention?.kind, 'decision');
  const request = { ...input('收尾归档', []), routing: 'task' as const, goal: job.goal, goalRevision: waiting.revision };
  controls.actions = [];
  controls.lifecycle = { goal: job.goal, mode:'finish', archiveRequested:true };
  controls.ids = [];
  controls.state = [{ goal: job.goal, revision: waiting.revision, next: 'active' }];
  controls.review = { archiveReady: true };
  controls.closeoutResult = '发布记录与验证均已完成';
  app.accept(request);
  await steps(12);
  const done = goals.read(job.goal);
  assert.equal(done.attention, undefined);
  assert.equal(done.status, 'completed');
});

test('主聊要求保留时目标转为保留状态，重新推进后恢复进行中', async (t) => {
  const { app, input, action, controls, steps, goals } = fixture(t);
  app.accept(input('核对说明'));
  await steps(2);
  const job = app.view().jobs[0]!;
  const goal = goals.read(job.goal);
  assert.equal(goal.delivery, undefined);
  controls.actions = [{ ...action(), kind: 'continue', goal: job.goal, task: job.id }];
  controls.state = [{ goal: job.goal, revision: goal.revision, next: 'keep' }];
  app.accept({ ...input('先保留这个目标'), goal: job.goal, goalRevision: goal.revision });
  await steps(2);
  const kept = goals.read(job.goal);
  assert.equal(kept.delivery, 'keep');
  controls.state = [{ goal: job.goal, revision: kept.revision, next: 'active' }];
  app.accept({ ...input('继续推进'), goal: job.goal, goalRevision: kept.revision });
  await steps(2);
  assert.equal(goals.read(job.goal).delivery, undefined);
});

for (const follow of [true, false]) test(`进展更新后按复核版本推进，不覆盖用户进展：${follow}`, async t => {
  const { app, input, steps, views, goals, calls, controls } = fixture(t);
  app.accept(input('实施后核对')); await steps(2);
  const job = app.view().jobs[0]!, v = views.get(job.conversation!);
  goals.update(job.goal, {expectedRevision:goals.read(job.goal).revision,progress:'用户保留的进展'});
  v.run.status = 'completed'; v.revision = randomUUID();
  controls.review = follow ? { verdict:'follow', safe:true, brief:'补验证' } : { retention:'idle' };
  await steps(3);
  if (follow) assert.equal(calls.length,2);
  else assert.equal(goals.read(job.goal).delivery,'idle');
  assert.equal(goals.read(job.goal).progress,'用户保留的进展');
});

test('批量收尾隔离暂停目标并明确原因', async t => {
  const {app,input,steps,views,controls,goals,action,scope,other}=fixture(t);
  for (const id of [scope,other]) {
    controls.actions=[{...action(id),title:id===scope?'正常目标':'暂停目标'}];
    app.accept(input('分别执行',[id]));await steps(2);
  }
  for(const v of views.values()){v.run.status='completed';v.revision=randomUUID();}
  await steps(10);
  const jobs=app.view().jobs, paused=jobs.find(j=>j.scope===other)!;
  await app.control({action:'pause',id:paused.id,version:paused.version});
  controls.actions=[]; controls.lifecycles=jobs.map(j=>({goal:j.goal,mode:'finish', archiveRequested:true}));controls.review={archiveReady:true};
  app.accept(input('都收尾',[scope,other]));await steps(16);
  assert.equal(goals.read(jobs.find(j=>j.scope===scope)!.goal).status,'completed');
  assert.equal(goals.read(paused.goal).status,'active');
  assert.ok(app.view().messages.some(m=>m.role==='notice' && m.visible && /暂停目标.*已暂停/.test(m.text)));
});

for (const scenario of ['clear', 'replace', 'gap', 'unrelated', 'manual', 'stale', 'old', 'archive', 'race'] as const)
  test(`普通续办按当前证据复核待决事项：${scenario}`, async (t) => {
    const { app, input, steps, controls, goals, views, action, calls } = fixture(t);
    app.accept(input('核对环境'));
    await steps(2);
    const j = app.view().jobs[0]!,
      v = views.get(j.conversation!);
    v.run.status = 'completed';
    v.revision = randomUUID();
    controls.review = { verdict: 'wait', needsUser: true, summary: '等待环境恢复' };
    await steps(6);
    if (scenario === 'manual')
      goals.changeStatus(j.goal, {
        expectedRevision: goals.read(j.goal).revision,
        status: 'decision',
        reason: '等我确认',
      });
    const original = goals.read(j.goal);
    assert.equal(original.attention?.kind, 'decision');
    const msg = {
      ...input('继续核对环境', []),
      routing: 'task' as const,
      goal: j.goal,
      goalRevision: original.revision,
    };
    controls.actions = [{ ...action(), kind: 'continue', goal: j.goal, task: j.id }];
    controls.ids = [msg.id];
    controls.state = [{ goal: j.goal, revision: original.revision, next: 'decision' }];
    controls.closeoutResult = '已核对开发环境恢复，页面正常';
    const replace = scenario === 'replace';
    controls.review = {
      verdict: replace ? 'wait' : scenario === 'archive' ? 'archive' : 'deliver',
      retention: scenario === 'archive' ? undefined : 'idle',
      archiveReady: true,
      needsUser: replace,
      summary: replace ? '需要确认新型号' : '环境已恢复',
      resolvedBlocker:
        scenario === 'unrelated'
          ? undefined
          : {
              kind: 'external',
              revision: original.revision - Number(scenario === 'stale'),
              quote: scenario === 'old' ? '已核对，见文档第 3 节' : controls.closeoutResult,
              ...(replace && { nextQuestion: '请选择新型号' }),
            },
    };
    if (scenario === 'gap') controls.review = { ...controls.review, verdict: 'wait', missingRequired: ['图片验收'] };
    if (scenario === 'race')
      controls.onReview = () => {
        controls.onReview = undefined;
        goals.changeStatus(j.goal, { expectedRevision: original.revision, status: 'decision', reason: '新的人工决定' });
      };
    app.accept(msg);
    await steps(10);
    const current = goals.read(j.goal);
    assert.equal(calls.length, 2);
    if (scenario === 'archive') assert.equal(current.status, 'completed');
    else if (scenario === 'gap') {
      assert.equal(current.attention, undefined);
      assert.equal(current.status, 'active');
      assert.equal(app.view().jobs[0]?.phase, 'blocked');
      assert.match(app.view().jobs[0]?.detail ?? '', /图片验收/);
    } else if (scenario === 'clear') {
      assert.equal(current.attention, undefined);
      assert.equal(current.delivery, 'idle');
    } else if (replace) assert.deepEqual(current.attention, { kind: 'decision', reason: '请选择新型号' });
    else if (scenario === 'race') assert.equal(current.attention?.reason, '新的人工决定');
    else assert.deepEqual(current.attention, original.attention);
  });

test('主聊取消重复目标后才接续原任务，重启只观察停止一次', async t => {
  const {app,input,action,steps,controls,calls,views,goals,open} = fixture(t);
  app.accept(input('原任务'));
  await steps(2);
  const original = app.view().jobs[0]!;
  app.accept(input('重复工作'));
  await steps(2);
  const duplicate = app.view().jobs.find(j => j.id !== original.id)!;
  const message = {...input('在原目标和任务继续推进，取消新目标和任务', []),routing:'task' as const};
  controls.findGoal = original.goal;
  controls.operation='cancelGoalAndContinue';
  controls.control = {action:'cancel', message:message.id, goal:duplicate.goal};
  controls.actions = [{...action(), kind:'continue', goal:original.goal, task:original.id}];
  app.accept(message);
  await steps(2);
  assert.equal(calls.length,3);
  assert.equal(calls[2].id,duplicate.conversation);
  assert.equal(goals.read(duplicate.goal).status,'active');
  const restarted = open();
  await restarted.step();
  assert.equal(calls.length,3);
  const v = views.get(duplicate.conversation!);
  v.run.status='stopped'; v.revision=randomUUID();
  for(let n=0;n<3;n++) await restarted.step();
  assert.equal(goals.read(duplicate.goal).status,'abandoned');
  assert.ok(v.archived);
  assert.equal(calls.length,4);
  assert.equal(restarted.view().jobs.find(j=>j.id===original.id)?.conversation,original.conversation);
});

test('主聊控制核对授权、暂停恢复跟进和单项取消，不关闭目标', async t => {
  const {app,input,steps,controls,calls,views,goals} = fixture(t);
  app.accept(input()); await steps(2);
  const job = app.view().jobs[0]!;
  controls.actions=[];
  async function request(text:string, action:string, operation = action+'Task') {
    const message=input(text);
    controls.operation=operation;
    controls.control={action,message:message.id,goal:job.goal,task:job.id};
    app.accept(message); await steps(2);
  }
  await request('不要取消任务','cancel','');
  await request('为什么取消任务？','cancel','');
  await request('暂停任务跟进','pause');
  assert.ok(app.view().jobs[0]?.paused);
  await request('恢复任务跟进','resume');
  assert.ok(!app.view().jobs[0]?.paused);
  assert.equal(calls.length,1);
  await request('取消这个任务','cancel');
  assert.equal(calls.length,2);
  views.get(job.conversation!).run.status='stopped';
  await steps(2);
  assert.ok(app.view().jobs[0]?.cancelled);
  assert.equal(goals.read(job.goal).status,'active');
});

test('停止回执丢失不重发，用户改变要求后不再关闭目标', async t => {
  const {app,input,steps,controls,calls,views,goals} = fixture(t);
  app.accept(input()); await steps(2);
  const job = app.view().jobs[0]!;
  controls.actions=[];
  controls.lostStop=true;
  const request=input('取消这个目标');
  controls.operation='cancelGoal';
  controls.control={message:request.id,action:'cancel',goal:job.goal};
  app.accept(request); await steps(3);
  assert.equal(calls.length,2);
  assert.ok(app.view().jobs[0]?.stopping);
  app.accept({...input('先不要关闭目标'),mode:'chat'});
  await steps(2);
  views.get(job.conversation!).run.status='stopped';
  await steps(3);
  assert.equal(calls.length,2);
  assert.equal(goals.read(job.goal).status,'active');
});

test('模型不能扩大单项取消范围，也不能跳过取消只派发', async t => {
  const {app,input,steps,controls,calls,action,goals} = fixture(t);
  app.accept(input()); await steps(2);
  const job = app.view().jobs[0]!;
  for (const [text,operation] of [['取消这个任务','cancelTask'],['修复取消任务功能',''],['取消这个目标，继续原任务','cancelGoalAndContinue']] as const) {
    const request=input(text);
    controls.operation=operation;
    controls.control=operation==='cancelGoalAndContinue' ? undefined : {message:request.id,action:'cancel',goal:job.goal};
    controls.actions=controls.control ? [] : [{...action(),kind:'continue',goal:job.goal,task:job.id}];
    app.accept(request); await steps(2);
  }
  assert.equal(calls.length,1);
  assert.equal(goals.read(job.goal).status,'active');
});

test('主聊跨空间取消目标，所有会话停止后才关闭', async t => {
  const {app,input,steps,controls,calls,views,action,scope,other,goals} = fixture(t);
  const ask = (text:string) => ({...input(text,[]),routing:'task' as const});
  controls.actions=[action(scope),action(other)];
  app.accept(ask('检查两处文档')); await steps(2);
  const [a,b]=app.view().jobs;
  const request=ask('取消整个目标');
  controls.actions=[];
  controls.operation='cancelGoal';
  controls.control={message:request.id,action:'cancel',goal:a.goal};
  app.accept(request); await steps(2);
  assert.equal(calls.length,4);
  views.get(a.conversation!).run.status='stopped'; await steps(2);
  assert.equal(goals.read(a.goal).status,'active');
  assert.ok(!views.get(a.conversation!).archived);
  views.get(b.conversation!).run.status='stopped'; await steps(2);
  assert.equal(goals.read(a.goal).status,'abandoned');
  assert.ok(views.get(b.conversation!).archived);
});

test('双角色按预算重载结果，保留原话和当前回报，不改变历史来源索引', async () => {
  const { resultWindow } = await import('../../src/modules/workbench/application/assistant-window.ts');
  for (const source of ['goal_review', 'goal_report']) {
    const data = { source, original: [{text:'撤回写入授权'}], tasks:[{receipt:{assignment:'只读', final:'本次原文'}}],
      previousReceipts:[{feedback:'已答复',excerpt:'历史'.repeat(500)}, {excerpt:'未报告'}] };
    const small = resultWindow('规则', data, 800);
    assert.ok(small.compact && Buffer.byteLength(small.prompt) <= 800);
    const checkpoint = JSON.parse(small.prompt.split('\n').at(-1)!);
    assert.deepEqual(checkpoint.tasks, data.tasks);
    assert.deepEqual(checkpoint.original, data.original);
    assert.equal(checkpoint.previousReceipts[1].excerpt, '未报告');
    assert.equal(resultWindow('规则', data, 8000).prompt, '规则\n' + JSON.stringify(data));
  }
});

for (const legacy of [false, true]) test(`必要证据超限，原轮只反馈一次，重启不重派：legacy=${legacy}`, async t => {
  const { root, app, input, steps, views, controls, open, calls, goals, prompts } = fixture(t);
  const request = input('只读对照两种投标方式');
  app.accept(request);
  await steps(2);
  const v = [...views.values()][0];
  const original = '逐笔对照'.repeat(9000) + '末尾证据';
  controls.finals = { [v.run.id]: original };
  v.run.status = 'completed';
  v.revision = randomUUID();
  const store = assistantStore(() => root);
  const id = app.view().jobs[0].id;
  const goal = goals.read(store.get(id).goal);
  goals.update(goal.id, {expectedRevision:goal.revision,attention:{kind:'decision',reason:'另待确认'}});
  await steps(1);
  const job = store.get(id);
  assert.equal(job.phase, 'checking');
  if (legacy) {
    const detail = '已停止自动跟进。目标证据超过模型窗口，保留原回报，请分项核对。 请核对原结果。';
    store.save({...job,phase:'blocked',checkedRun:job.run,detail}, detail);
  } else await steps(1);
  for (const instance of [open(),open()]) {
    await instance.step();
    const messages = instance.view().messages.filter(m => m.role === 'notice' && m.visible && m.task === id);
    assert.equal(messages.length, 1);
    assert.match(messages[0].text, /任务详情/);
    assert.equal(store.receipt(job, job.run!)?.final, original);
    assert.equal(store.reportHistory(goal.id,[id]).length, 0);
    assert.ok(!instance.view().messages.some(m => m.text.includes('末尾证据') || m.readings?.length));
    assert.equal(goals.read(goal.id).attention?.reason,'另待确认');
  }
  assert.equal(calls.length,1);
  assert.equal(prompts.length,2);
});

test('取消收尾：有工具痕迹先停再核对，问题未答不归档，按正式回答保留', async t => {
  const {app,input,steps,controls,calls,views,goals,scope} = fixture(t);
  app.accept(input()); await steps(2);
  const job = app.view().jobs[0]!;
  const v = views.get(job.conversation!);
  v.entries.push({kind:'tool',sequence:2,runId:v.run.id});
  const request=input('取消这个目标');
  controls.actions=[];
  controls.operation='cancelGoal';
  controls.control={message:request.id,action:'cancel',goal:job.goal};
  app.accept(request); await steps(2);
  assert.equal(calls.length,2);
  v.run.status='stopped'; v.revision=randomUUID();
  await steps(2);
  assert.equal(calls.length,3);
  const cleanup=calls.at(-1);
  assert.match(cleanup.text,/必须用原生提问/);
  assert.match(cleanup.text,/取消这个目标/);
  assert.equal(app.view().jobs[0]?.revision,v.revision);
  v.run.status='running'; v.revision=randomUUID();
  v.entries.push({kind:'tool',sequence:3,runId:v.run.id});
  v.requests=[{workspaceId:scope,conversationId:v.id,runId:v.run.id,id:'decision',participantId:'p',generation:'g',title:'有未处理文件，如何处置？'}];
  await steps(3);
  const pending=app.view().jobs[0]!;
  assert.equal(pending.phase,'waiting');
  assert.equal(pending.requests.length,1);
  assert.ok(!pending.cancelled && !v.archived);
  assert.equal(goals.read(job.goal).status,'active');
  await app.control({id:job.id,version:pending.version,action:'reply',request:'decision',answer:'保留现场'});
  assert.equal(calls.at(-1).answer.answer,'保留现场');
  v.requests=[]; v.run.status='completed'; v.revision=randomUUID();
  controls.finals={[v.run.id]:`按要求保留工作树。\nCANCEL_CLEANUP:${cleanup.clientRequestId}:retained`};
  await steps(3);
  assert.equal(goals.read(job.goal).status,'abandoned');
  assert.ok(v.archived);
  assert.equal(calls.length,4);
});

for (const result of ['cleaned','missing','stale','no-tools','lost']) {
  test(`菜单取消收尾核对本轮清理结果：${result}`, async t => {
    const {app,input,steps,controls,calls,views,open}=fixture(t);
    app.accept(input()); await steps(2);
    const job=app.view().jobs[0]!;
    const v=views.get(job.conversation!);
    v.entries.push({kind:'tool',sequence:2,runId:v.run.id});
    v.run.status='completed';
    controls.lostSend=result==='lost';
    await app.control({id:job.id,version:job.version,action:'cancel'});
    await steps(1);
    const cleanup=calls.at(-1);
    assert.match(cleanup.text,/菜单取消，未指定改动处置/);
    if(result!=='no-tools') v.entries.push({kind:'tool',sequence:3,runId:v.run.id});
    controls.finals={[v.run.id]:result==='missing'?'已完成':`已检查独占资源。\nCANCEL_CLEANUP:${result==='stale'?'old':cleanup.clientRequestId}:cleaned`};
    const restarted=open();
    for(let i=0;i<3;i++)await restarted.step();
    assert.equal(calls.length,2);
    const final=restarted.view().jobs[0]!;
    assert.equal(final.phase,result==='cleaned'?'cancelled':result==='lost'?'unknown':'blocked');
    assert.equal(!!final.cancelled,result==='cleaned');
  });
}

test('停止期间新要求撤回清理，不以菜单取消重启', async t => {
  const {app,input,steps,controls,calls,views,goals}=fixture(t);
  app.accept(input()); await steps(2);
  const job=app.view().jobs[0]!;
  const v=views.get(job.conversation!);
  v.entries.push({kind:'tool',sequence:2,runId:v.run.id});
  const req=input('取消目标，放弃本任务修改并清理工作树');
  controls.actions=[];
  controls.operation='cancelGoal';
  controls.control={message:req.id,goal:job.goal,action:'cancel'};
  app.accept(req); await steps(2);
  app.accept({...input('先保留，不要清理'),mode:'chat'}); await steps(2);
  v.run.status='stopped'; v.revision=randomUUID(); await steps(4);
  assert.equal(calls.length,2);
  assert.equal(goals.read(job.goal).status,'active');
  assert.ok(!v.archived);
});

test('主聊只说停止执行，不授予清理工作树权限',async t=>{
  const {app,input,steps,controls,calls,views,goals}=fixture(t);
  app.accept(input()); await steps(2);
  const job=app.view().jobs[0]!;
  const v=views.get(job.conversation!);
  v.entries.push({kind:'tool',sequence:2,runId:v.run.id});
  const req=input('停止这个任务');
  controls.actions=[];
  controls.operation='stopTask';
  controls.control={message:req.id,goal:job.goal,task:job.id,action:'stop'};
  app.accept(req); await steps(2);
  v.run.status='stopped'; v.revision=randomUUID(); await steps(4);
  assert.equal(calls.length,2);
  assert.equal(goals.read(job.goal).status,'active');
  assert.ok(!v.archived);
  assert.equal(app.view().pending, 0);
  assert.match(app.view().messages.at(-1)!.text, /任务和现场已保留/);
  assert.ok(!app.view().jobs[0]!.cancelled);
});

for (const mode of ['shared', 'mixed', 'retry']) {
  test(`引用重复目标取消，保留原目标的工程任务：${mode}`, async t => {
    const { app, input, steps, scope, goals, calls, views, prompts, controls } = fixture(t, () =>
      ({ workspaceName: '隔离', title: '共享工程', status: 'active' }));
    const link = { workspaceId: scope, taskId: 'proof' };
    const old = goals.create({ title: '原目标', expected: '原任务', status: 'active', workspaceIds: [scope], requestId: randomUUID() });
    let original = goals.update(old.id, { expectedRevision: old.revision, addFormalTask: link });
    app.accept(input());
    await steps(2);
    const j = app.view().jobs[0]!, v = views.get(j.conversation!);
    v.taskLinks = mode === 'shared' ? [link] : [link, { ...link, taskId: 'exclusive' }];
    v.revision = randomUUID();
    await steps(1);
    const before = prompts.length;
    const http = developmentWorkbenchHttp(goals, undefined, app);
    async function cancel() {
      const msg = { ...input(mode === 'mixed' ? '取消目标' : '取消', []), routing: 'task' as const, goal: j.goal, goalRevision: goals.read(j.goal).revision };

      controls.operation='cancelGoal';
      controls.control={message:msg.id,action:'cancel',goal:j.goal};
      controls.actions=[];
      const accepted = await http.handleTopLevel({
        pathname: '/api/v1/development-workbench/assistant/messages',
        request: {method: 'POST'}, authorizeWrite() {}, readJsonBody: async () => msg,
      });
      assert.equal(accepted?.status, 202);
    }
    await cancel();
    await steps(2);
    v.run.status = 'stopped'; v.revision = randomUUID();
    await steps(5);
    if (mode === 'retry') {
      assert.equal(app.view().jobs[0]!.phase, 'blocked');
      original = goals.update(old.id, {expectedRevision: original.revision, addFormalTask: v.taskLinks[1]});
      await cancel();
      await steps(4);
    }
    assert.ok(prompts.length >= before + 2);
    assert.equal(calls.filter(c => c.id === v.id).length, 1);
    assert.equal(calls.length, 2);
    assert.deepEqual(goals.read(old.id), original);
    assert.equal(goals.read(j.goal).status, mode !== 'mixed' ? 'abandoned' : 'active');
    assert.equal(!!v.archived, mode !== 'mixed');
    assert.match(app.view().messages.at(-1)!.text, mode !== 'mixed' ? /工作树和改动已保留/ : /共享与独占/);
  });
}

test('主聊写入拒绝伪造、决策冒充、正文追加和旧消息重放，校验先于业务副作用', async t => {
  const { root, app, input } = fixture(t);
  const { requestGeneration } = await import('../../src/modules/workbench/domain/assistant-answer.ts');
  const store = assistantStore(() => root);
  app.accept(input());
  const { stamp, events } = store.inbox();
  let mutated = false;
  const work = () => { mutated = true; return []; };
  const fake = { role: 'assistant' as const, text: '未经生成' };
  assert.throws(() => store.batch(stamp, events, true, work, fake), /答复会话/);
  assert.throws(() => store.batch(stamp, [{...events[0], ...fake}], true, work), /用户输入/);
  const runId = randomUUID();
  const call = (role: string) => requestGeneration({ generate: async () => '**已核实**' },
    { runId, conversationId: `assistant:${role}:${runId}` } as Parameters<typeof requestGeneration>[1]);
  const decision = await call('decision');
  assert.throws(() => decision.reply(), /答复会话/);
  const answer = (await call('answer')).reply();
  const note = { ...answer, task: 'test', goal: 'demo' };
  assert.throws(() => store.settle(stamp, [], [], { ...note, text: answer.text + '附加内容' }, work), /答复会话/);
  assert.throws(() => store.settle(stamp, [], [], JSON.parse(JSON.stringify(note)), work), /答复会话/);
  assert.equal(mutated, false);
  assert.equal(store.view().pending, 1);
  assert.equal(store.batch(stamp, events, true, work, answer), true);
  assert.equal(store.view().messages.at(-1)?.text, '**已核实**');
});

for (const mode of ['ok', 'offline', 'changed']) test(`旧发布决定未解除：仅答复会话解释最新回执与归档保护 ${mode}`, async t => {
  const { app, input, controls, steps, views, goals, calls, root } = fixture(t);
  app.accept(input('发布三个安装包'));
  await steps(2);
  const [job] = app.view().jobs;
  const v = views.get(job.conversation!);
  v.run.status = 'completed'; v.revision = randomUUID();
  controls.review = { verdict: 'wait', needsUser: true, summary: '尚未公开发布，等待决定' };
  controls.report = '请确认是否发布。';
  await steps(6);
  const goal = goals.read(job.goal);
  const command = {...input('收尾', []), routing:'task' as const, goal: goal.id, goalRevision: goal.revision};
  controls.actions = [];
  controls.lifecycle = {goal:goal.id, mode:'finish', archiveRequested:true};
  controls.state = [{goal:goal.id,revision:goal.revision,next:'decision'}];
  controls.closeoutResult = '三端已公开，下载校验通过';
  controls.review = {verdict:'deliver',archiveReady:true,summary:'内部核对已完成'};
  const body = '**三端已发布**，下载校验通过。\n\n工作台仍保留历史确认记录，未归档。';
  let context: any;
  controls.write = (data: any) => {
    context = data;
    if (mode === 'offline') throw Error('offline');
    if (mode === 'changed') app.accept(input('暂停'));
    return body;
  };
  app.accept(command);
  for (let i=0; i<10 && !context; i++) await steps(1);
  assert.equal(context.goalId, job.goal);
  assert.equal(context.workbench.attention.reason, goal.attention?.reason);
  assert.equal(context.actionResult.archive, true);
  assert.equal(context.tasks[0].task, job.id);
  assert.equal(context.tasks[0].receipt.run, v.run.id);
  assert.equal(context.tasks[0].receipt.final, controls.closeoutResult);
  assert.equal(context.original.at(-1).id, command.id);
  const last = app.view().messages.at(-1)!;
  assert.equal(goals.read(job.goal).revision, goal.revision);
  assert.equal(calls.length, 2);
  assert.ok(!v.archived);
  if (mode === 'ok') {
    assert.equal(last.role, 'assistant'); assert.equal(last.text, body); assert.equal(last.quoteId, command.id);
    assert.equal(assistantStore(() => root).get(job.id).summaryMessage, last.id);
  } else {
    assert.equal(last.role, mode === 'changed' ? 'user' : 'notice');
    assert.ok(!app.view().messages.some(m => m.text === body));
    assert.doesNotMatch(last.text,/尚未公开发布|内部核对|三端已公开/);
  }
});

for (const stage of ['复核', '汇报']) {
  register(`V2 ${stage}时只释放资源，沿用判断并按最新版本归档`, async t => {
    const { app, input, steps, controls, views, calls, prompts, goals } = fixture(t);
    app.accept(input());
    await steps(2);
    const [v] = views.values();
    v.run.status = 'completed';
    v.revision = randomUUID();
    controls.review = { verdict: 'archive', archiveReady: true };
    controls[stage === '复核' ? 'onReview' : 'onReport'] = () => {
      if (v.run.resourcesReleased) return;
      v.run.resourcesReleased = true;
      v.revision = randomUUID();
      v.updatedAt = new Date().toISOString();
    };
    await steps(6);
    assert.equal(prompts.filter(p => p.includes('"source":"goal_review"')).length, 2);
    assert.equal(prompts.filter(p => p.includes('"source":"goal_report"')).length, 1);
    assert.equal(calls.length, 1);
    assert.ok(v.archived);
    assert.equal(goals.read(app.view().jobs[0].goal).status, 'completed');
  });

  register(`V2 收尾${stage}期间续办另一项：先汇报原成果，重启后按新分工归档`, { timeout: 8000 }, async t => {
    const { app, jobs, complete, controls, steps, calls, view, reviews, goal, input, action, open, root } = await parallelWork(t);
    const [plan, fix] = jobs;
    const result = '图片粘贴后可以直接输入';
    controls.finals = { [plan.run!]: '建议调整设置', [fix.run!]: result };
    controls.report = '可以独立设置。';
    complete(0);
    await steps(3);
    const ref = app.view().messages.at(-1)!.id;
    controls.review = { verdict: 'finish', finishTasks: [fix.id] };
    controls.closeoutResult = '收尾核对完成';
    complete(1);
    await steps(4);
    assert.equal(calls.length, 3);
    assert.deepEqual(app.view().jobs.map(j => j.phase), ['checking', 'checking']);
    const gate = Promise.withResolvers<void>();
    const entered = Promise.withResolvers<void>();
    controls.review = { verdict: 'deliver', archiveReady: true };
    controls.beforeGeneration = (prompt: string) => {
      if (prompt.includes(stage === '复核' ? '"source":"goal_review"' : '"source":"goal_report"')) {
        delete controls.beforeGeneration;
        entered.resolve();
        return gate.promise;
      }
    };
    const wait = async (condition: () => boolean) => {
      const until = Date.now() + 2500;
      while (!condition() && Date.now() < until) await new Promise(resolve => setImmediate(resolve));
      assert.ok(condition(), JSON.stringify(app.view().jobs.map(j => [j.phase, j.detail])));
    };
    try {
      app.start();
      await entered.promise;
      delete controls.closeoutResult;
      controls.continuing = true;
      controls.actions = [{ ...action(), kind: 'continue', goal: plan.goal, task: plan.id }];
      controls.write = (data: any) => {
        if (data.tasks.length !== 1) return '过期的整体验收';
        const index = data.previousReceipts?.findIndex((r: any) => r.run === fix.run && r.excerpt === result);
        return index >= 0 ? JSON.stringify({ text: result, coverage: [{ index, quote: result }] }) : '无原成果';
      };
      const relay = { ...input('按方案实施'), replyTo: ref };
      app.accept(relay);
      if (stage === '汇报') gate.resolve(); // The same answer thread is still occupied.
      await wait(() => app.view().messages.some(m=>m.id==='answer:'+relay.id));
      // The relay can now commit before either background stage returns.
      if (stage==='复核') await wait(() => app.view().jobs[0].phase === 'queued');
      gate.resolve();
      await wait(() => app.view().jobs[1].phase === 'delivered' && app.view().jobs[0].phase === 'running');
      assert.equal(goal().status, 'active');
      assert.equal(reviews().at(-1).focus, fix.id);
      assert.ok(!app.view().messages.some(m => m.text === '过期的整体验收'));
      assert.equal(app.view().messages.filter(m => m.text === result).length, 1);
      assert.ok(assistantStore(() => root).jobs().every(j => !j.lifecycle));
    } finally {
      gate.resolve();
      app.stop();
    }
    const next = open();
    await next.step();
    assert.equal(next.view().messages.filter(m => m.text === result).length, 1);
    delete controls.write;
    controls.finals = { [view(0).run.id]: '设置已生效' };
    controls.review = { verdict: 'archive', archiveReady: true };
    controls.report = '设置与粘贴均可使用。';
    complete(0);
    for (let n = 0; n < 5; n++) await next.step();
    assert.equal(reviews().at(-2).lifecycle, undefined);
    assert.equal(reviews().at(-1).lifecycle.mode, 'archive');
    assert.equal(goal().status, 'completed');
    assert.equal(calls.length, 4);
  });
}

register('V2 恢复收尾时尚未转述的新要求使旧判断等待，追加分工后独立汇报', async t => {
  const { app, input, action, steps, views, calls, controls, open, prompts } = fixture(t);
  app.accept(input('调整焦点'));
  await steps(2);
  const [job] = app.view().jobs;
  const v = views.get(job.conversation!);
  v.run.status = 'completed';
  v.revision = randomUUID();
  controls.finals = { [v.run.id]: '粘贴焦点已修复' };
  controls.closeoutResult = '验证通过';
  controls.review = { verdict: 'finish' };
  await steps(4);
  assert.equal(app.view().jobs[0].phase, 'checking');
  const count = () => prompts.filter(p => p.includes('"source":"goal_review"')).length;
  const before = count();
  controls.actions = [{ ...action(), goal: job.goal, brief: '核对设置' }];
  controls.review = { verdict: 'deliver', archiveReady: true, notify: false };
  controls.report = '粘贴焦点已修复并通过验证';
  app.accept(input('同一目标再核对设置'));
  const next = open();
  await next.step();
  assert.equal(count(), before);
  for (let n = 0; n < 4; n++) await next.step();
  assert.deepEqual(next.view().jobs.map(j => j.phase), ['delivered', 'running']);
  assert.equal(next.view().messages.filter(m => m.text === controls.report).length, 1);
  assert.equal(calls.length, 3);
  assert.ok(!v.archived);
});

register('V2 释放同时出现用户介入，不采用旧归档判断', async t => {
  const { app, input, steps, controls, views } = fixture(t);
  app.accept(input());
  await steps(2);
  const [v] = views.values();
  v.run.status = 'completed';
  v.revision = randomUUID();
  controls.review = { verdict: 'archive', archiveReady: true };
  controls.onReview = () => {
    v.run.resourcesReleased = true;
    v.revision = randomUUID();
    v.entries.push({ sequence: 2, kind: 'message', role: 'user', text: '先不要归档', runId: v.run.id });
  };
  await steps(2);
  assert.ok(!v.archived);
  assert.equal(app.view().jobs[0].phase, 'checking');
  assert.equal(app.view().messages.length, 2);
});

register('V2 实时订阅推进派发、回报、复核、重启，全程不调用单步或轮询', {timeout:8000}, async t=>{
  const {app, input, controls, calls, views, open} = fixture(t);
  const reports = new EventEmitter();
  let watching=0;
  controls.subscribe=async (_:string, id:string)=>{
    const end = new AbortController();
    watching++;
    return { events:on(reports,id,{signal:end.signal}), close(){if(!end.signal.aborted){end.abort();watching--;}} };
  };
  const wait=async(condition:()=>boolean)=>{
    const until=Date.now()+3000;
    while(!condition() && Date.now()<until) await new Promise(resolve=>setImmediate(resolve));
    assert.ok(condition(),JSON.stringify(app.view().jobs.map(j=>[j.phase,j.detail])));
  };
  t.after(()=>app.stop());
  app.start();app.accept(input('核对说明并交付'));
  await wait(()=>watching===1 && calls.length===1);
  const v=[...views.values()][0];
  v.run.status='completed';v.revision=randomUUID();
  reports.emit(v.id,{});reports.emit(v.id,{});
  await wait(()=>app.view().jobs[0]?.phase==='delivered');
  assert.equal(app.view().messages.filter(m=>m.text==='第 3 节有依据。').length,1);
  app.stop();assert.equal(watching,0);
  const next=open();t.after(()=>next.stop());next.start();
  await wait(()=>watching===1);
  assert.equal(next.view().jobs.length,1);
  assert.equal(calls.length,1);
});

for (const stage of ['decision','report','change'] as const) register(`V2 服务交接：${stage} 后重开只办理剩余动作`,async t=>{
  const {app,open,steps,input,views,controls,prompts,calls,goals}=fixture(t);
  app.accept(input());await steps(2);
  const [v]=views.values();v.run.status='completed';v.revision=randomUUID();v.run.resourcesReleased=true;
  controls.review={verdict:'archive',archiveReady:true};controls.report='只读核查结果：共八项';
  controls[stage==='report'?'onReport':'onReview']=()=>{void (app as ReturnType<typeof createBotV2>).drain(1)};
  await steps(2);app.stop();delete controls.onReport;delete controls.onReview;
  assert.ok(!v.archived);
  const job=app.view().jobs[0]!;
  if(stage==='change') goals.update(job.goal,{expectedRevision:job.goalRevision,expected:'新增验收要求'});
  const next=open();t.after(()=>next.stop());
  for(let n=0;n<4;n++) await next.step();
  assert.equal(calls.length,1);
  if(stage==='change') {assert.ok(!v.archived);return}
  assert.ok(v.archived);
  for(const kind of ['goal_review','goal_report'])assert.equal(prompts.filter(p=>p.includes(`"source":"${kind}"`)).length,kind==='goal_review'?2:1);
  assert.equal(next.view().messages.filter(m=>m.text===controls.report).length,1);
  assert.equal(goals.read(job.goal).status,'completed');
});

register('V2 归档写入未确认时已发布成果不撤销，不重复派发和写入',async t=>{
  const {app,open,steps,input,views,controls,calls,goals}=fixture(t);
  app.accept(input());await steps(2);
  const [v]=views.values();v.run.status='completed';v.revision=randomUUID();
  controls.review={verdict:'archive',archiveReady:true};controls.report='只读核查结果：共九项';
  let writes=0;
  controls.onVisibility=()=>{writes++;assert.ok(app.view().messages.some(m=>m.text===controls.report));throw Error('lost')};
  await steps(4);app.stop();const next=open();t.after(()=>next.stop());await next.step();
  assert.equal(calls.length,1);assert.equal(writes,1);
  assert.equal(next.view().messages.filter(m=>m.text===controls.report).length,1);
  assert.equal(next.view().jobs[0]!.phase,'blocked');
  assert.equal(goals.read(next.view().jobs[0]!.goal).status,'active');
});

async function discussionFixture(t: TestContext, linked=false, question='如何设计专注阅读？') {
  const f = fixture(t);
  const { app, input, scope, views, steps } = f;
  const goal = linked ? f.goals.create({title:'原目标',expected:'研究',workspaceIds:[scope],status:'active',requestId:randomUUID()}) : undefined;
  const { id } = await app.discuss({ ...input(question), action: 'open', scope, goal:goal?.id, goalRevision:goal?.revision });
  await steps(2);
  const job = () => app.view().jobs.find(j => j.id === id)!;
  assert.ok(job().discussion);
  assert.ok(job().conversation, job().detail);
  const thread = views.get(job().conversation!);
  thread.titleState = {status:'generated'};
  thread.title = '专注阅读设计';
  function finish() {
    thread.revision = randomUUID();
    thread.entries.push({ sequence: thread.entries.length + 1, role: 'assistant', kind: 'message', text: '讨论结论：墨绿书签' });
    thread.run.status = 'completed';
  }
  const request = (action: 'ask' | 'handoff' | 'continue', text: string) => ({
    ...input(text), action, task: id, version: job().version,
  });
  return { ...f, job, thread, finish, request };
}

test('深度讨论：目录与窗口同步迟到的主题，不展示首句、回退或机器标识', async t => {
  const question = '讨论一个问题，现在 goal loop 在正常情况会把目标推到已交付或直接收尾归档是吧？希望可以继续追加追问，默认终点是否应为已交付？';
  const {root, job, thread, finish, steps, calls, prompts, open, app} = await discussionFixture(t, false, question);
  const store = assistantStore(() => root);
  function check(title: string) {
    assert.equal(job().title, title);
    assert.deepEqual(store.discussionEntries(), [{id:job().id, title, handedOff:false}]);
  }
  check('深度讨论');
  finish();
  async function publish(status: string, title: string) {
    Object.assign(thread, {titleState:{status}, title, revision:randomUUID()});
    await steps(1);
  }
  await publish('fallback', question.slice(0, 32));
  check('深度讨论');
  // Simulate a persisted prefix from before the upgrade, at the same conversation revision.
  store.save({...store.get(job().id), title:question.slice(0, 64)});
  assert.equal(job().title, question.slice(0, 64));
  await steps(1);
  check('深度讨论');
  await publish('generated', randomUUID());
  check('深度讨论');
  await publish('generated', 'Goal Loop 的交付与归档边界');
  check('Goal Loop 的交付与归档边界');
  await publish('failed', thread.id);
  check('Goal Loop 的交付与归档边界');
  await publish('manual', '目标何时归档');
  check('目标何时归档');
  assert.equal(calls.length, 1);
  assert.equal(prompts.length, 0);
  app.stop();
  const next = open(); t.after(() => next.stop());
  assert.equal(next.view().jobs[0]!.title, '目标何时归档');
});

for (const kind of ['legacy','independent','linked','busy','wrong'] as const) {
  test(`主聊结束深度讨论：${kind}`, async t => {
    const {app, input, steps, thread, finish, job, controls, goals, root, calls} = await discussionFixture(t,kind !== 'independent');
    if (kind !== 'busy') { finish(); await steps(2); }
    const store = assistantStore(() => root);
    const original = store.get(job().id);
    if (kind === 'legacy') store.save({...original, discussion:{createdGoal:true}});
    controls.operation = 'closeDiscussion';
    controls.closeDiscussion = kind === 'wrong' ? randomUUID() : true;
    app.accept(original.goal ? {...input('收尾',[]),routing:'task',goal:original.goal,goalRevision:original.goalRevision} : input('关掉这个讨论'));
    await steps(4);
    const closed = kind !== 'busy' && kind !== 'wrong';
    assert.equal(!!thread.archived,closed,JSON.stringify(app.view().messages.map(m=>m.text)));
    assert.equal(!!store.get(original.id).sealed,closed);
    if (original.goal) assert.equal(goals.read(original.goal).status,kind === 'legacy' ? 'completed' : 'active');
    assert.equal(calls.length,1);
    if (closed) assert.ok(app.view().messages.some(m=>m.text.includes('已归档讨论')));
  });
}

test('深度讨论：追问保留手动选择的默认权限', async t => {
  const {app, thread, finish, request, calls, steps} = await discussionFixture(t);
  thread.run.permissionMode = 'default';
  finish();
  await steps(2);
  await app.discuss(request('continue', '继续分析'));
  assert.equal(calls.at(-1)?.permissionMode, 'default');
});

test('深度讨论：多轮、提问和重新进入不触发主聊或目标复核，其他执行独立交付', async t => {
  const {app, thread, finish, request, calls, steps, prompts, job, input, open, views} = await discussionFixture(t);
  assert.equal(calls[0].permissionMode, 'full-access');
  thread.requests = [{ id: 'r', kind: 'approval', title: '原生请求' }];
  thread.revision = randomUUID();
  await steps(1);
  assert.deepEqual(job().requests, []);
  await assert.rejects(app.discuss(request('handoff', '还没确定')), /先等讨论/);
  thread.requests = [];
  finish();
  await steps(2);
  assert.equal(job().phase, 'restored');
  await app.discuss(request('continue', '再考虑窄屏'));
  assert.equal(calls.at(-1)?.permissionMode, 'full-access');
  thread.entries.push({ sequence: 3, role: 'user', kind: 'message', text: '再考虑窄屏' });
  finish();
  await steps(4);
  assert.equal(calls.length, 2);
  assert.equal(prompts.length, 0);
  assert.deepEqual(app.view().messages, []);
  assert.equal(open().view().jobs[0]!.discussion?.handedOff, undefined);
  app.accept(input('另一项独立调查'));
  await steps(3);
  const work = views.get(app.view().jobs.find(j => !j.discussion)!.conversation!);
  work.revision = randomUUID();
  work.run.status = 'completed';
  await steps(6);
  assert.ok(app.view().messages.some(m => m.role === 'assistant'));
  assert.equal(app.view().jobs.find(j => !j.discussion)?.phase, 'delivered');
  assert.doesNotMatch(JSON.stringify(prompts), /墨绿书签|再考虑窄屏/);
});

test('深度讨论：启动回执丢失时只在任务核对，接续原目标不改写用户预期', async t => {
  const {app, input, scope, goals, steps, controls, views, calls, action} = fixture(t);
  const goal = goals.create({title: '阅读设置', expected: '保留既有书签', workspaceIds: [scope], status:'active'});
  controls.lost = true;
  const {id} = await app.discuss({...input('讨论配色'), action:'open', scope, goal:goal.id, goalRevision:goal.revision});
  await steps(1);
  assert.equal(app.view().jobs[0]?.phase, 'unknown');
  assert.deepEqual(app.view().messages, []);
  controls.lost = false;
  await steps(1);
  const view = views.get(id);
  view.run.status = 'completed';
  view.revision = randomUUID();
  await steps(2);
  assert.equal(calls.length, 1);
  assert.deepEqual(app.view().messages, []);
  controls.actions = [{...action(), goal:goal.id}];
  await app.discuss({...input('按讨论实现配色'), action:'handoff', task:id, version:app.view().jobs[0]!.version});
  await steps(3);
  assert.equal(calls.length, 2);
  assert.equal(goals.read(goal.id).expected, '保留既有书签');
});

test('深度讨论：用户原话与摘要分离，末轮原文独立于模型摘录和助手回复', async t => {
  const {app, finish, request, steps, prompts, controls, thread, open, calls} = await discussionFixture(t);
  finish();
  const preview = '仅在预览可见' + '细节'.repeat(3000) + '墨绿书签';
  thread.entries.at(-1).text = preview;
  for (const extra of [{thinking:true}, {parentToolId:'tool'}, {kind:'tool'}, {subagent:{}}])
    thread.entries.push({sequence:thread.entries.length + 1, kind:'message', role:'assistant', text:'隐藏内容', ...extra});
  await steps(2);
  const text = '我会按讨论实现书签配色。';
  const summary = {background:'阅读时需要定位。', plan:'使用墨绿书签。'};
  controls.chat = JSON.stringify({text, needsDecision:true, discussionSummary:{...summary, preview:'虚构'}});
  const handoff = request('handoff', '按讨论的方案实施。');
  await app.discuss(handoff);
  const pending = app.view().messages.find(m => m.id === handoff.id);
  assert.equal(pending?.processing, true);
  assert.ok(!pending?.answered);
  assert.deepEqual(pending?.discussionHandoff, {title:'专注阅读设计', truncated:true, hasPreview:true});
  assert.equal(app.discussionPreview(handoff.id).markdown, preview);
  assert.throws(() => app.discussionPreview('missing'), /未找到/);
  await steps(4);
  assert.match(prompts[0]!, /深度讨论交接.*直接简短回应.*discussionSummary/);
  assert.doesNotMatch(JSON.stringify([prompts, calls.slice(1)]), /仅在预览可见|隐藏内容/);
  const messages = open().view().messages;
  const user = messages.find(m => m.id === handoff.id);
  assert.equal(user?.text, handoff.text);
  assert.equal(user?.answered, true);
  assert.equal(user?.seq, pending?.seq);
  assert.deepEqual(user?.discussionHandoff, {title:'专注阅读设计', truncated:true, summary, hasPreview:true});
  assert.doesNotMatch(JSON.stringify(messages), /仅在预览可见|隐藏内容/);
  assert.equal(open().discussionPreview(handoff.id).markdown, preview);
  assert.throws(() => app.discussionPreview(`answer:${handoff.id}`), /未找到/);
  const answer = messages.find(m => m.id === `answer:${handoff.id}`);
  assert.equal(answer?.text, text);
  assert.equal(answer?.discussionHandoff, undefined);
});

test('深度讨论：同一模型交办新任务使用任务强度，原讨论保持首发选择', async t => {
  const {app, input, root, scope, controls, views, steps, calls} = fixture(t);
  controls.tiers = [{id:'default', reasoningEfforts:['high','xhigh'].map(id => ({id, label:id}))}];
  const opening = input('讨论书签方案');
  const shared = {...opening.executor, serviceTier:'default'};
  const {id} = await app.discuss({...opening, action:'open', scope, executor:{...shared, effort:'high'}});
  await steps(2);
  const discussion = () => app.view().jobs.find(job => job.id === id)!;
  const thread = views.get(discussion().conversation!);
  thread.revision = randomUUID();
  thread.entries.push({sequence:thread.entries.length + 1, role:'assistant', kind:'message', text:'讨论结论：墨绿书签'});
  thread.run.status = 'completed';
  await steps(2);
  await app.discuss({...input('执行书签方案'), action:'handoff', task:id, version:discussion().version,
    executor:{...shared, effort:'xhigh'}});
  await steps(4);
  assert.deepEqual(calls.map(c => [c.model, c.serviceTier, c.reasoningEffort]), [
    ['m', 'default', 'high'], ['m', 'default', 'xhigh'],
  ]);
  assert.equal(assistantStore(() => root).get(id).selection.effort, 'high');
});

test('深度讨论：按需查阅不执行，整次交办可分工但不回放讨论，拒绝重复交办', async t => {
  const {app, finish, request, calls, steps, prompts, job, action, controls, views, goals} = await discussionFixture(t);
  finish();
  await steps(2);
  await app.discuss(request('ask', '上次选了哪个颜色？'));
  await steps(2);
  assert.match(prompts.at(-1)!, /墨绿书签/);
  assert.doesNotMatch(prompts.at(-1)!, /深度讨论交接/);
  assert.ok(app.view().messages.every(m => !m.discussionHandoff));
  assert.equal(calls.length, 1);
  assert.equal(job().goal, '');
  controls.actions = [{ ...action(), brief:'处理书签颜色' }, { ...action(), brief:'处理窄屏' }];
  const handoff = request('handoff', '实施已确定的书签与窄屏方案');
  await app.discuss(handoff);
  await assert.rejects(app.discuss({...handoff, id:randomUUID()}), /请勿重复交办/);
  await steps(4);
  assert.equal(job().discussion?.handedOff, handoff.id, JSON.stringify(app.view().messages));
  assert.deepEqual(app.view().messages.find(m => m.id === handoff.id)?.discussionHandoff,
    {title:'专注阅读设计', truncated:false, hasPreview:true});
  const goal = job().goal;
  assert.equal(goals.read(goal).expected, action().expected);
  assert.equal(calls.length, 3);
  for (const call of calls.slice(1)) {
    assert.match(call.text, /墨绿书签/);
    assert.doesNotMatch(call.text, /【Buildr 深度讨论】/);
  }
  assert.ok(app.view().jobs.every(j => j.goal === goal));
  await assert.rejects(app.discuss(request('handoff', '再来一次')), /已交办/);
  for (const j of app.view().jobs.filter(j => !j.discussion)) {
    const v = views.get(j.conversation!);
    v.revision = randomUUID(); v.run.status = 'completed';
  }
  await steps(9);
  assert.ok(app.view().jobs.filter(j => !j.discussion).every(j => j.phase === 'delivered'));
  assert.doesNotMatch(JSON.stringify(app.view().messages), /墨绿书签/);
});

test('深度讨论：决策期间原对话更新或其他实例引用均不能派发旧方案', async t => {
  const {app, finish, request, calls, steps, job, controls, thread} = await discussionFixture(t);
  finish();
  await steps(2);
  const handoff = request('handoff', '按讨论执行');
  const foreign = fixture(t);
  await assert.rejects(foreign.app.discuss(handoff), /不存在/);
  await app.discuss(handoff);
  controls.interrupt = () => { thread.revision = randomUUID(); };
  await steps(4);
  assert.equal(job().discussion?.handedOff, undefined);
  assert.equal(calls.length, 1);
});

test('深度讨论：交办入队后只查询讨论不会搁置已确定的执行', async t => {
  const {app, finish, request, steps, job, calls} = await discussionFixture(t);
  finish();
  await steps(2);
  await app.discuss(request('handoff', '实现已确定的书签'));
  await steps(1);
  assert.ok(job().discussion?.handedOff);
  assert.equal(app.view().jobs.find(j => !j.discussion)?.phase, 'queued');
  await app.discuss(request('ask', '上次为什么选绿？'));
  await steps(4);
  assert.equal(calls.length, 2);
  assert.equal(app.view().jobs.find(j => !j.discussion)?.phase, 'running');
});

test('深度讨论：过期目标不交办，同一问题重新打开保持已有任务与讨论', async t => {
  const {app, finish, request, steps, job, goals, calls, open} = await discussionFixture(t,true);
  finish();
  await steps(2);
  const original = job();
  goals.update(original.goal, { expectedRevision: original.goalRevision, expected: '只研究另一份资料' });
  await assert.rejects(app.discuss(request('handoff', '按旧方案实施')), /目标要求已更新/);
  const reopened = open();
  await reopened.step();
  assert.equal(reopened.view().jobs[0]?.conversation, original.conversation);
  assert.ok(reopened.view().jobs[0]?.discussion);
  assert.equal(calls.length, 1);
});

test('深度讨论：交办后随目标封存，但不算作执行回执或第二项成果', async t => {
  const {root, app, finish, request, steps, job, goals, calls, views, controls, action, thread} = await discussionFixture(t,true);
  const store = assistantStore(() => root);
  finish();
  await steps(2);
  const goal = job().goal;
  assert.throws(() => goals.update(goal, {expectedRevision: goals.read(goal).revision,
    status: 'completed', result: {summary: '提前关闭'}}), /结束未交办的深度讨论/);
  controls.actions = [{...action(), goal}];
  await app.discuss(request('handoff', '核对书签后归档'));
  await steps(4);
  await assert.rejects(app.control({action:'archive', id:job().id, version:job().version}), /仅随所属目标归档/);
  assert.ok(!thread.archived && !job().archived);
  assert.throws(() => goals.update(goal, {expectedRevision: goals.read(goal).revision,
    status: 'completed', result: {summary: '跳过归档'}}), /请在助手中收尾归档/);
  assert.deepEqual(store.discussionEntries(), [{id:job().id, title:job().title, handedOff:true}]);
  const worker = app.view().jobs.find(j => !j.discussion)!;
  const result = views.get(worker.conversation!);
  result.run.status = 'completed';
  result.revision = randomUUID();
  controls.verdict = 'archive';
  controls.review = {archiveReady: true, summary: '核对无误，直接归档。'};
  await steps(7);
  assert.equal(goals.read(goal).status, 'completed', JSON.stringify(app.view().messages));
  assert.ok(job().archived && job().sealed && thread.hidden && thread.archived);
  assert.deepEqual(store.discussionEntries(), []);
  assert.equal(job().goal, worker.goal);
  assert.ok(worker.sources.includes(job().discussion!.handedOff!));
  assert.equal(app.view().jobs.find(j => j.id === job().id)?.goalTitle, goals.read(goal).title);
  assert.equal(calls.length, 2);
  assert.ok(app.view().messages.some(m => m.text.includes('归档 1 个执行会话')));
  assert.doesNotMatch(JSON.stringify(app.view().messages), /墨绿书签/);
});

test('深度讨论：只由用户独立开启，普通任务并行时仍可讨论，旧气泡不能接管原任务', async t => {
  const {app,input,scope,steps,calls,controls,action} = fixture(t);
  controls.actions = [{...action(), consultation:true}];
  for (let i=0;i<4;i++) { app.accept(input('独立工作'+i)); await steps(2); }
  assert.ok(app.view().jobs.every(j => !j.discussion));
  const original = app.view().jobs[0]!;
  const stale = {...input('深入讨论'), action:'open' as const, scope, source:original.sources[0]};
  await assert.rejects(app.discuss(stale), /主动新建/);
  const start = {...input('看看信息结构'),action:'open' as const,scope};
  await app.discuss(start);
  await assert.rejects(app.discuss(start), /已受理/);
  await steps(2);
  assert.equal(calls.length,5);
  assert.equal(app.view().jobs.find(j=>j.discussion)?.goal,'');
  assert.equal(app.view().jobs.find(j=>j.id===original.id)?.conversation,original.conversation);
});

test('深度讨论：从本助手气泡解析原文，引用不继承目标、执行和附件', async t => {
  const {app, input, steps, other, calls, views} = fixture(t);
  const file = randomUUID();
  app.upload(file, '说明.md', 'text/markdown', Buffer.from('HELLO'), 5);
  const first = {...input('第一行\n第二行'), attachmentIds: [file]};
  app.accept(first);
  const open = (replyTo: string) => ({...input('想比较两个方案'), action: 'open' as const, scope: other, replyTo});
  await assert.rejects(app.discuss(open(first.id)), /未处理完/);
  await steps(2);
  const before = app.view().messages;
  const user = before.find(m => m.id === first.id)!;
  const answer = before.find(m => m.role === 'assistant')!;
  assert.ok(user.goal && answer.text);
  await assert.rejects(app.discuss(open(randomUUID())), /不可用/);
  for (const source of [user, answer]) {
    const request = open(source.id);
    await app.discuss(request);
    await steps(2);
    const job = app.view().jobs.find(j => j.id === request.id)!;
    assert.equal(job.goal, '');
    assert.equal(views.get(job.conversation!).workspaceId, other);
    const sent = calls.at(-1);
    assert.ok(sent.text.includes('引用主聊（仅作背景）'));
    assert.ok(sent.text.endsWith(source.text + '\n\n本次问题：\n' + request.text));
    assert.deepEqual(sent.attachmentIds, []);
  }
  assert.deepEqual(app.view().messages, before);
});

test('深度讨论：首发附件独立绑定且不可重复使用，不污染主聊', async t => {
  const {app,input,scope,steps,calls,controls} = fixture(t);
  controls.uploads = [];
  const file = randomUUID();
  app.upload(file, '说明.txt', 'text/plain', Buffer.from('HELLO'), 5);
  const start = {...input('看看这份说明'),action:'open' as const,scope,attachmentIds:[file]};
  await app.discuss(start);
  await assert.rejects(app.discuss({...start,id:randomUUID()}), /附件不存在/);
  await steps(2);
  assert.equal(controls.uploads.length,1);
  assert.equal(controls.uploads[0].draftId,start.id);
  assert.deepEqual(calls[0].attachmentIds,['img0']);
  assert.equal(app.view().jobs.length,1);
  assert.deepEqual(app.view().messages,[]);
});

for (const manual of [false,true]) register(`V2 讨论归档回执前收到自身变更通知：${manual ? '菜单' : '主聊'}`, {timeout:8000}, async t => {
  const {app, input, controls, job, finish, steps, thread, root, goals, open} = await discussionFixture(t, !manual);
  finish(); await steps(2);
  const store = assistantStore(() => root);
  const original = store.get(job().id);
  if (!manual) store.save({...original, discussion:{createdGoal:true}});
  const reports = new EventEmitter();
  const watching = Promise.withResolvers<void>();
  controls.subscribe = async (_:string, id:string) => {
    const end = new AbortController();
    watching.resolve();
    return { events:on(reports,id,{signal:end.signal}), close:()=>end.abort() };
  };
  let writes = 0;
  controls.afterVisibility = async (v:any) => {
    writes++;
    reports.emit(v.id,{}); reports.emit(v.id,{});
    await new Promise(resolve=>setImmediate(resolve));
  };
  t.after(()=>app.stop());
  app.start(); await watching.promise;
  if (manual) await app.control({action:'archive',id:original.id,version:job().version});
  else {
    controls.operation='closeDiscussion'; controls.closeDiscussion=true;
    app.accept({...input('收尾',[]),routing:'task',goal:original.goal,goalRevision:original.goalRevision});
    const until = Date.now()+3000;
    while (Date.now()<until && !app.view().messages.some(m=>m.role==='notice')) await new Promise(resolve=>setImmediate(resolve));
    assert.ok(app.view().messages.some(m=>m.text.includes('已归档讨论')),JSON.stringify(app.view().messages.map(m=>m.text)));
    assert.equal(goals.read(original.goal).status,'completed');
  }
  assert.equal(writes,1);
  assert.equal(thread.archived,true);
  app.stop(); const next=open(); t.after(()=>next.stop());
  assert.ok(next.view().jobs.find(j=>j.id===original.id)?.archived);
  assert.equal(store.get(original.id).revision,thread.revision);
});

register('V2 讨论归档期间另一个写入者更新任务，保留新版本并还原会话可见性', async t => {
  const {app, controls, job, finish, steps, thread, root} = await discussionFixture(t);
  finish(); await steps(2);
  const store = assistantStore(() => root);
  const original = store.get(job().id);
  controls.afterVisibility = async (v:any) => {
    if (v.archived) store.save({...original, detail:'其他写入'});
  };
  await assert.rejects(app.control({action:'archive',id:original.id,version:original.version}), /执行任务已变化/);
  assert.equal(thread.archived,false);
  assert.equal(store.get(original.id).detail,'其他写入');
  assert.ok(!store.get(original.id).archived);
});

test('相关追问、查看和后台更新不安排归档，修改后保留两次交付', async t => {
  const {app, input, steps, views, goals, controls, action, root} = fixture(t);
  t.mock.timers.enable({apis:['Date'], now:Date.now()});
  controls.defaultDelivery = true;
  app.accept(input('实现并交付')); await steps(2);
  const v = [...views.values()][0]!;
  v.run.status='completed'; v.revision=randomUUID(); await steps(6);
  const job = () => app.view().jobs[0]!;
  const id = job().goal;
  assert.equal(goals.read(id).delivery, 'idle');
  t.mock.timers.tick(3600000);
  const version = job().version;
  controls.chat = JSON.stringify({text:'结果在设置里。', interactionGoal:id});
  app.accept({...input('刚才的改动在哪里？'), goal:id, goalRevision:goals.read(id).revision, mode:'chat'}); await steps(2);
  assert.equal(job().version, version);
  t.mock.timers.tick(3600000);
  controls.chat='你好'; app.accept({...input('你好'), mode:'chat'}); await steps(2);
  const store = assistantStore(()=>root); store.save(store.get(job().id));
  t.mock.timers.tick(23*3600000-1); await steps(2);
  assert.ok(!job().idleReview);
  controls.actions=[{...action(),kind:'continue',goal:id,task:job().id,brief:'修改布局'}];
  app.accept(input('继续修改布局')); await steps(2);
  t.mock.timers.tick(86400001); await steps(2);
  assert.ok(!job().idleReview); assert.equal(goals.read(id).delivery,undefined);
  v.run.status='completed'; v.revision=randomUUID(); await steps(6);
  assert.equal(job().phase,'delivered');
  assert.equal(goals.readDetail(id).goalChanges?.filter(c=>c.delivery).length,2);
  controls.review={archiveReady:true}; t.mock.timers.tick(86400000); await steps(6);
  assert.equal(goals.read(id).status,'active');
  assert.ok(!v.archived);
});

for (const explicit of [true,false]) test(`归档复核发现工作树独有成果后等待明确决定：${explicit?'主动':'到期'}`, async t=>{
  const {app,input,steps,views,goals,controls,prompts,calls}=fixture(t);
  t.mock.timers.enable({apis:['Date'],now:Date.now()});
  controls.defaultDelivery=true;
  app.accept(input('完成方案')); await steps(2);
  const v=[...views.values()][0]!; v.run.status='completed'; v.revision=randomUUID(); await steps(6);
  const goal=goals.read(app.view().jobs[0]!.goal);
  const risk='工作树 draft 有三个未集成文件，清理会丢失。请决定保留还是继续交付。';
  controls.review={verdict:'wait',needsUser:true,summary:risk}; controls.report=risk;
  if(explicit){
    controls.actions=[]; controls.lifecycle={goal:goal.id,mode:'archive'};
    app.accept({...input('归档'),goal:goal.id,goalRevision:goal.revision});
  }else t.mock.timers.tick(86400000);
  await steps(7);
  const current=goals.read(goal.id);
  if (!explicit) {
    assert.equal(current.revision,goal.revision);
    assert.equal(app.view().jobs[0]!.phase,'delivered');
    assert.ok(!v.archived);
    return;
  }
  assert.equal(current.attention?.kind,'decision'); assert.match(current.attention!.reason,/三个未集成文件/);
  assert.ok(prompts.some(p=>p.includes('"worktreesBranches"') && p.includes('"operationResults"')));
  const count=prompts.length; t.mock.timers.tick(2*86400000); await steps(5);
  assert.equal(prompts.length,count); assert.equal(calls.length,1); assert.ok(!v.archived);
  assert.equal(goals.read(goal.id).attention?.kind,'decision');
});

register('V2 重启后忽略旧任务静置时间与更新时间，不唤醒复核', {timeout:8000}, async t=>{
  const {app,open,input,steps,action,views,goals,controls,scope,other,root,prompts}=fixture(t);
  t.mock.timers.enable({apis:['Date','setTimeout'],now:Date.now()});
  controls.defaultDelivery=true;
  controls.actions=[action(), action(other)];
  app.accept(input('联合调查',[scope,other])); await steps(3);
  for(const v of views.values()){v.run.status='completed';v.revision=randomUUID();}
  await steps(7);
  const goal=app.view().jobs[0]!.goal;
  assert.equal(goals.read(goal).delivery,'idle'); app.stop();
  const store = assistantStore(()=>root);
  const old = store.jobs()[0]!;
  store.save(Object.assign(old, {idleSince:Date.now()-86400001}));
  const count = prompts.length;
  t.mock.timers.tick(86399000);
  controls.review={archiveReady:true};
  const resumed=open(); t.after(()=>resumed.stop()); resumed.start();
  const turn=()=>new Promise<void>(resolve=>setImmediate(resolve));
  for(let i=0;i<10;i++) await turn();
  assert.equal(goals.read(goal).status,'active');
  t.mock.timers.tick(1000);
  for(let i=0;i<30 && goals.read(goal).status==='active';i++) await turn();
  assert.equal(goals.read(goal).status,'active');
  assert.equal(prompts.length,count);
  assert.equal([...views.values()].filter(v=>v.archived).length,0);
});

// Later goal-wide messages, including a read-only assignment with no
// instructionGoal, belong to the search worker, not the discussion worker.
async function reviewSiblings(t: TestContext, instruction = true, newer = false, readOnly = false) {
  const f = fixture(t);
  const { app, input, action, controls, steps, views } = f;
  const first = input('优化讨论界面');
  app.accept(first);
  await steps(2);
  const discussion = app.view().jobs[0]!;
  if (newer) f.goals.update(discussion.goal, {expectedRevision: discussion.goalRevision, nextStep: '追加核查'});
  const later = { ...input('核查搜索统计', []), routing: 'task' as const };
  if (readOnly) controls.chat = JSON.stringify({text:'只查原因',needsDecision:true,reviewOnly:true});
  controls.actions = [{ ...action(), kind:readOnly?'review':'new', goal: discussion.goal, brief: '只核查搜索统计' }];
  controls.ids = instruction ? [later.id] : [];
  app.accept(later);
  await steps(2);
  const search = app.view().jobs.find(j => j.id !== discussion.id)!;
  assert.equal(search.goal, discussion.goal);
  const complete = (id: string) => Object.assign(views.get(id), { revision: randomUUID() }).run.status = 'completed';
  complete(search.conversation!);
  controls.review = { verdict: 'deliver', notify: false };
  await steps(4);
  const store = assistantStore(() => f.root);
  assert.equal(store.get(search.id).phase, 'delivered');
  assert.equal(!!store.events([later.id])[0]!.input!.instructionGoal, instruction);
  if (readOnly) assert.equal(store.events([later.id])[0]!.reviewOnly,true);
  complete(discussion.conversation!);
  return { ...f, first, later, discussion, search, store };
}

for (const mode of ['ready', 'follow', 'withdraw', 'changed', 'finish', 'peer-changed', 'open', 'no-gap'] as const)
  test(`跨任务覆盖与原轮重审：${mode}`, async t => {
    const { app, input, steps, controls, open, calls, goals, store, discussion, search, later, first, views } =
      await reviewSiblings(t, mode !== 'ready');
    const goal = () => goals.read(discussion.goal);
    if (mode === 'open') {
      controls.review = {verdict: 'follow', task: discussion.id, brief: '继续讨论'};
      controls.coverage = (data: any) => data.coverageKeys.map((key: string) => ({key,
        status: key === later.id ? 'open' : 'met', basis: key === later.id ? '统计仍缺证据' : '已有依据'}));
      await steps(2);
      assert.equal(store.get(discussion.id).phase, 'checking');
      await steps(4);
      assert.equal(store.get(discussion.id).reviewIssue?.message, later.id);
      assert.equal(store.get(discussion.id).reviewInterrupted, undefined);
      assert.equal(store.get(discussion.id).reviewBlockedRun, discussion.run);
      assert.equal(app.view().jobs.find(j => j.id === discussion.id)!.executionCompleted, true);
      assert.equal(calls.length, 2);
      return;
    }
    if (mode === 'finish') {
      controls.review = { verdict: 'finish', finishTasks: [discussion.id] };
      await steps(3);
      assert.equal(calls.length, 3);
      assert.match(calls[2].text, /收尾/);
      return;
    }
    // Persist a real blocked review, then reopen the same application.
    controls.review = { verdict: 'wait', summary: '复核暂未完成' };
    await steps(4);
    const prior = store.get(discussion.id);
    assert.equal(prior.phase, 'blocked');
    assert.equal(store.requirementConflict(prior)?.message, later.id);
    const resumed = open();
    const req = {action: 'recheck' as const, id: prior.id, version: prior.version};
    if (mode === 'changed') {
      views.get(search.conversation!).revision = randomUUID();
      await assert.rejects(resumed.control(req), /变化/);
      assert.equal(store.get(prior.id).version, prior.version);
      assert.equal(calls.length, 2);
      return;
    }
    await resumed.control(req);
    await assert.rejects(resumed.control(req), /变化/);
    assert.equal(calls.length, 2);
    controls.review = { verdict: 'deliver', retention: 'ready', missingRequired: [], notify: false };
    if (mode === 'no-gap') {
      controls.review = {verdict:'follow', task:prior.id, brief:'重复已完成工作', missingRequired:[]};
      await resumed.step();
      assert.notEqual(store.get(prior.id).phase, 'queued');
      assert.equal(calls.length, 2);
      return;
    }
    if (mode === 'ready') {
      for (let i = 0; i < 5; i++) await resumed.step();
      assert.equal(goal().delivery, 'ready');
      assert.equal(goal().attention, undefined);
      assert.equal(calls.length, 2);
      assert.equal(store.get(prior.id).run, prior.run);
      assert.deepEqual(new Set(store.get(prior.id).reviewBasis?.covered), new Set([first.id, later.id]));
      return;
    }
    controls.review = {verdict: 'follow', task: prior.id, brief: '只补对齐验证', missingRequired: ['对齐验证']};
    controls.coverage = (data: any) => data.coverageKeys.map((key: string) => ({key,
      status: key === data.original.find((m: any) => m.id === first.id).coverageKey ? 'open' : 'met',
      basis: key === 'original[0]' ? '缺对齐验证' : '统计已核实'}));
    await resumed.step();
    assert.equal(store.get(prior.id).phase, 'queued');
    if (mode === 'peer-changed') {
      views.get(search.conversation!).revision = randomUUID();
      await resumed.step();
      assert.equal(calls.length, 2);
      assert.equal(store.get(prior.id).phase, 'checking');
      assert.match(store.get(prior.id).reviewIssue!.reason, /关联分工/);
    } else if (mode === 'withdraw') {
      const correction = { ...input('撤回对齐验证'), task: prior.id, goal: prior.goal, goalRevision: goal().revision };
      resumed.accept(correction);
      const restored = store.get(prior.id);
      assert.equal(restored.phase, 'checking');
      assert.equal(restored.reviewIssue?.message, correction.id);
      assert.equal(restored.request, prior.request);
      assert.equal(restored.attempts, prior.attempts);
      assert.equal(restored.result, prior.result);
      assert.equal(calls.length, 2);
    } else {
      await resumed.step();
      assert.equal(calls.length, 3);
      assert.match(calls[2].text, /只补对齐验证/);
      assert.equal(store.get(search.id).run, search.run);
      const observed: any[] = [];
      controls.review = { verdict: 'deliver', retention: 'ready', missingRequired: [], notify: false };
      controls.coverage = (data: any) => {
        observed.push(data);
        return data.coverageKeys.map((key: string) => ({ key, status: 'met', basis: '补充验证已核对' }));
      };
      for (let i = 0; i < 5; i++) await resumed.step();
      assert.ok(observed[0].coverageKeys.includes('original[1]'));
      assert.equal(observed[0].tasks.some((j: any) => j.recheckRun), false);
      assert.equal(calls.length, 3);
      assert.equal(goal().delivery, 'ready');
    }
  });

test('已分配到同空间另一目标的消息不拦截，未归属及定向介入仍受保护', async t => {
  const { app, input, action, steps, controls, root } = fixture(t);
  app.accept(input('讨论标题'));
  await steps(2);
  const store = assistantStore(() => root);
  const job = store.jobs()[0]!;
  controls.actions = [action()];
  app.accept(input('另一个目标'));
  await steps(2);
  assert.notEqual(store.jobs()[1]!.goal, job.goal);
  assert.equal(store.requirementConflict(job), undefined);
  for (const target of [{}, {task:job.id}, {previousTasks:[job.id]}]) {
    const next = {...input('暂停'), ...target};
    store.accept(next, undefined, () => {});
    assert.equal(store.requirementConflict(job, new Set([next.id]))?.message, next.id);
  }
});

function modelFixture(t: TestContext) {
  const f = fixture(t);
  const models = ['family-3-sky','family-2-land'].map(modelId => ({id:`a::${modelId}`, modelId,
    accountIdentity:'identity',accountId:'a',provider:'local',accountLabel:'Alpha',available:true,label:modelId}));
  Object.assign(f.controls, {provider:'local', models, connections:[{id:'codex',enabled:true,configPath:'fixture',capabilities:{text:true}}]});
  const finish = (index = 0) => {
    const view = [...f.views.values()][index];
    view.run.status = 'completed'; view.revision = randomUUID();
  };
  return {...f, finish};
}

test('按分工选模：同一条消息分配两个不同型号，回执记录真实执行者', async t => {
  const {app,input,controls,steps,action,calls,finish,root} = modelFixture(t);
  controls.actions = [{...action(),useModel:{name:'Family 3 Sky'}},{...action(),brief:'核对第二项',useModel:{name:'Land'}}];
  app.accept(input('请 Family 3 Sky 和 Land 各查一项'));
  await steps(2);
  assert.deepEqual(calls.map(c=>c.model).sort(),['family-2-land','family-3-sky']);
  finish(); finish(1); await steps(1);
  const store = assistantStore(()=>root);
  for (const job of store.jobs()) {
    const receipt = store.receipt(job,job.run!);
    assert.equal(receipt?.modelEvidence?.matches,true);
    assert.equal(receipt?.modelEvidence?.actual,job.binding?.modelId);
  }
});

for (const failure of ['disabled','ambiguous','invented','omitted','no-route','wrong-source','drift','cross-account'] as const)
  test(`按分工选模：${failure} 不回退或扩大授权`,async t => {
    const {app,controls,input,action,calls,steps} = modelFixture(t);
    const model = controls.models[0];
    if (failure==='disabled') model.enabled=false;
    if (failure==='ambiguous') controls.models.push({...model,id:'a::family-2-sky',modelId:'family-2-sky',label:'family-2-sky'});
    if (failure==='no-route') controls.connections[0].enabled=false;
    if (failure==='omitted') controls.chat=JSON.stringify({text:'核对。',needsDecision:true,requestedModels:['Sky']});
    if (failure==='cross-account') Object.assign(model,{accountId:'b',id:'b::family-3-sky',accountIdentity:'other'});
    const request={name:failure==='invented'?'Land':'Sky',...(failure==='wrong-source'&&{source:'Wrong'})};
    controls.actions=[{...action(),...(failure==='omitted'?{}:failure==='cross-account'?{verifyWith:request}:{useModel:request})}];
    app.accept(input('使用 Wrong 的 Sky'));
    await steps(1);
    if(failure==='drift')model.accountIdentity='new-account';
    await steps(2);
    assert.equal(calls.length,0);
    assert.match(app.view().messages.at(-1)!.text,/指定|模型|账号|来源|选模|核实/);
  });

test('按分工选模：指定来源并匹配可用执行器，实际身份错误不交付', async t => {
  const {app,controls,input,action,calls,steps,finish,views} = modelFixture(t);
  controls.models.push({...controls.models[0],id:'b::family-3-sky',accountId:'b',accountLabel:'Beta',
    sharing:{kind:'executor-exclusive',executors:['other']}});
  controls.connections.push({...controls.connections[0],id:'other'});
  controls.actions=[{...action(),useModel:{name:'Sky',source:'Beta'}}];
  app.accept(input('用 Beta 的 Sky 核对'));
  await steps(2);
  assert.equal(calls[0].modelAccountId,'b'); assert.equal(calls[0].connectionId,'other');
  [...views.values()][0].run.model='wrong'; finish(); await steps(3);
  assert.equal(app.view().jobs[0]?.phase,'blocked');
  assert.equal(app.view().jobs[0]?.modelEvidence?.matches,false);
});

test('按分工选模：同轮追加，换模等工具完成，重启后同一对话交接且旧回执不冒用新模型', async t => {
  const {app,input,action,steps,controls,calls,views,finish,open,root} = modelFixture(t);
  controls.actions=[{...action(),useModel:{name:'Sky'}}];
  app.accept(input('用 Sky 核对')); await steps(2);
  const job=app.view().jobs[0]!;
  for (const name of ['Sky','Land']) {
    controls.actions=[{...action(),kind:'continue',goal:job.goal,task:job.id,useModel:{name}}];
    app.accept(input(`用 ${name} 接着查`)); await steps(2);
  }
  assert.equal(calls.length,2); assert.equal(calls[1].sameRunOnly,true);
  const view=views.get(job.conversation!);
  view.run.tools=[{status:'running'}]; finish(); await steps(1); assert.equal(calls.length,2);
  app.stop(); const restored=open(); t.after(()=>restored.stop());
  view.run.tools=[]; view.revision=randomUUID();
  await restored.step(); await restored.step();
  assert.equal(calls.length,3); assert.equal(calls[2].model,'family-2-land');
  assert.equal(restored.view().jobs[0]?.conversation,job.conversation);
  const store=assistantStore(()=>root);
  assert.equal(store.receipt(store.get(job.id),job.run!)?.modelEvidence?.actual,'family-3-sky');
});

test('按分工选模：实施后独立验证、修复和复验各自沿用绑定', async t => {
  const {app,controls,input,action,steps,calls,views,finish} = modelFixture(t);
  controls.actions=[{...action(),useModel:{name:'Sky'},verifyWith:{name:'Land'}}];
  app.accept(input('Sky 实施，Land 独立验证')); await steps(2);
  const task=app.view().jobs[0]!.id;
  controls.review={verdict:'review',task}; finish(); await steps(3);
  assert.deepEqual(calls.map(c=>c.model),['family-3-sky','family-2-land']);
  assert.equal(views.size,2);
  controls.review={verdict:'follow',task}; controls.continuing=true; finish(1); await steps(3);
  assert.equal(calls[2]?.model,'family-3-sky');
  controls.review={verdict:'review',task}; finish(); await steps(3);
  assert.equal(calls[3]?.model,'family-2-land'); assert.equal(views.size,3);
});

test('按分工选模：讨论首发、继续与托管输入只识别本次文字，不发送历史',async t => {
  const {app,input,scope,steps,calls,controls,finish} = modelFixture(t);
  controls.turnPrompts=[]; controls.turnModel={name:'Sky'};
  await app.discuss({...input('请 Sky 讨论私有问题'),action:'open',scope}); await steps(1);
  assert.equal(calls[0].model,'family-3-sky'); finish(); await steps(1);
  const job=app.view().jobs[0]!;
  controls.turnModel={name:'Land'};
  await app.discuss({...input('请 Land 接着讨论'),action:'continue',task:job.id,version:job.version});
  await steps(1); assert.equal(calls[1].model,'family-2-land');
  controls.turnModel={name:'Sky'};
  const next=await app.modelForTurn({task:job.id,scope,conversation:job.conversation!,run:app.view().jobs[0]!.run!,
    account:'a',identity:'identity',connection:'codex',model:'family-2-land',text:'切换到 Sky'});
  assert.equal(next.model,'family-3-sky');
  assert.equal(app.view().jobs[0]?.model,'a::family-2-land');
  assert.doesNotMatch(controls.turnPrompts.slice(1).join(''),/私有问题/);
});

for (const stale of [false,true]) test(`按分工选模：同名来源优先原账号，不静默迁走失效选择 ${stale}`,async t => {
  const {app,controls,input,action,calls,steps} = modelFixture(t);
  const model = controls.models[0];
  controls.models.unshift({...model,id:'b::family-3-sky',accountId:'b',accountIdentity:'beta',accountLabel:'Beta'});
  controls.actions=[{...action(),useModel:{name:'Family 3 Sky'}}];
  const msg = input('用 Family 3 Sky 执行');
  if (stale) { msg.executor.model=model.id; model.enabled=false; }
  app.accept(msg); await steps(2);
  assert.deepEqual(calls.map(c=>c.modelAccountId),stale?[]:['a']);
});

for (const mode of ['follow','recheck','unbound','readonly','wrong','withdraw','changed','decision','empty','unsafe','old-stop','mixed-stop','unmatched-stop'] as const)
  test(`混合追加消息仅补对应原分工的缺口：${mode}`, async t => {
    const {app, steps, controls, calls, goals, store, discussion, search, later, input, views, open} = await reviewSiblings(t,true,false,mode==='readonly');
    if (mode === 'recheck') {
      controls.review = {verdict:'wait', summary:'核查完成，界面仍有缺口'};
      await steps(4);
      const job = store.get(discussion.id);
      await app.control({action:'recheck', id:job.id, version:job.version});
    }
    controls.review = {verdict:'follow', task:discussion.id, brief:'仅修复展示', safe:mode !== 'unsafe',
      needsUser: mode === 'decision', missingRequired:mode === 'empty' ? [] : ['展示未修正']};
    controls.coverage = (data: any) => data.coverageKeys.map((key: string) => {
      const message = data.original.find((m: any) => m.id === later.id);
      return key === (message.coverageKey ?? message.id)
        ? {key, status:'open', basis:'调查已有结论，尚缺展示修复',
          repairTask:mode === 'unbound' ? undefined : mode === 'wrong' ? search.id : discussion.id}
        : {key, status:'met', basis:'已有回执'};
    });
    await steps(1);
    for (let n = 0; n < 3 && store.get(discussion.id).phase === 'checking'; n++) await steps(1);
    const queued = store.get(discussion.id);
    if (['unbound','readonly','wrong','decision','empty','unsafe'].includes(mode)) {
      assert.equal(queued.phase,'blocked');
      assert.equal(queued.reviewBlockedRun,discussion.run);
      assert.equal(calls.length,2);
      return;
    }
    assert.equal(queued.phase,'queued',queued.detail);
    assert.equal(queued.reviewBasis?.repair?.message,later.id);
    assert.equal(queued.reviewBasis?.covered.includes(later.id),false);
    assert.equal(store.requirementConflict(queued,new Set(queued.reviewBasis?.covered))?.message,later.id);
    const resumed = open();
    if (mode === 'old-stop' || mode === 'mixed-stop' || mode === 'unmatched-stop') {
      for (const job of [discussion,search]) {
        const v=views.get(job.conversation!);
        const old={...v.run,id:randomUUID(),participantId:randomUUID(),status:'unknown',stopRequested:true,
          resourcesReleased:true,executionState:'unknown',tools:[{id:'old',label:'command',status:'unknown'}]};
        v.retainedRuns=[old];
        v.stopRequest={id:randomUUID(),runIds:[old.id],createdAt:new Date().toISOString()};
        if(mode==='mixed-stop') v.stopRequest.runIds.push(v.run.id);
        if(mode==='unmatched-stop') v.stopRequest.runIds.push(randomUUID());
      }
    }
    if (mode === 'changed') views.get(search.conversation!).revision = randomUUID();
    if (mode === 'withdraw') resumed.accept({...input('不再改界面'), task:discussion.id,goal:discussion.goal,
      goalRevision:goals.read(discussion.goal).revision});
    if (mode !== 'withdraw') await resumed.step();
    if (mode === 'withdraw' || mode === 'changed' || mode === 'mixed-stop' || mode === 'unmatched-stop') {
      assert.equal(calls.length,2);
      assert.equal(store.get(discussion.id).phase,'checking');
      assert.equal(store.get(discussion.id).reviewBasis,undefined);
      if(mode==='mixed-stop' || mode==='unmatched-stop') {
        // Same unconfirmed execution, different observer metadata on the next attempt.
        if(mode==='mixed-stop') for(const v of views.values()) v.stopRequest.runIds=[randomUUID()];
        const restart=open();
        for(let i=0;i<10;i++) await restart.step();
        const held=store.get(discussion.id);
        assert.equal(held.phase,'blocked',held.detail);
        assert.match(held.detail!,/停止重复核对/);
        assert.equal(calls.length,2);
      }
      return;
    }
    assert.equal(calls.length,3);
    assert.ok(calls[2].text.includes(later.text));
    assert.equal(store.get(search.id).run,search.run);
    assert.equal(store.get(discussion.id).reviewBasis,undefined);
    controls.review={verdict:'deliver',retention:'ready',missingRequired:[],notify:false};
    controls.coverage=undefined;
    for (let i=0;i<5;i++) await resumed.step();
    assert.equal(goals.read(discussion.goal).delivery,'ready');
    assert.equal(calls.length,3);
  });

test('旧分工由同目标新版已完成来源恢复复核，过期按钮和未复核范围变更不可用', async t => {
  const {app, steps, controls, calls, goals, store, discussion, search} = await reviewSiblings(t, true, true);
  assert.ok(search.goalRevision > discussion.goalRevision);
  controls.review = {verdict:'wait', summary:'原回执待核对'};
  await steps(4);
  const row = () => app.view().jobs.find(j => j.id === discussion.id)!;
  const blocked = row();
  assert.equal(blocked.executionCompleted,true);
  assert.equal(blocked.canRecheck,true);
  assert.equal(blocked.recheckRevision, goals.read(discussion.goal).revision);
  assert.ok(blocked.recheckRevision! > search.goalRevision);
  assert.match(goals.read(discussion.goal).progress, /原回执待核对/);
  const req = {action:'recheck' as const, id:blocked.id, version:blocked.version, goalRevision:blocked.recheckRevision};
  await assert.rejects(app.control({...req, goalRevision:undefined}), /目标或范围已变化/);
  goals.update(discussion.goal, {expectedRevision:blocked.recheckRevision, progress:'保留用户进展'});
  await assert.rejects(app.control(req), /目标或范围已变化/);
  assert.equal(store.get(blocked.id).version,blocked.version);
  await app.control({...req, goalRevision:row().recheckRevision});
  controls.review = {verdict:'deliver', retention:'ready', missingRequired:[], notify:false};
  await steps(5);
  assert.equal(goals.read(discussion.goal).delivery,'ready');
  assert.equal(store.get(blocked.id).run,blocked.run);
  assert.equal(store.get(blocked.id).reviewBlockedRun,undefined);
  assert.equal(calls.length,2);
});

test('后续复核未能派发不把已交付分工降级，复核不循环', async t => {
  const {app,input,action,controls,steps,views,calls,root} = fixture(t);
  app.accept(input('移除横条'));
  await steps(2);
  const prior = app.view().jobs[0]!;
  const done = (id:string) => Object.assign(views.get(id),{revision:randomUUID()}).run.status='completed';
  done(prior.conversation!);
  controls.review = {verdict:'deliver',retention:'ready',missingRequired:[],notify:false};
  await steps(5);
  const store=assistantStore(()=>root);
  assert.equal(store.get(prior.id).phase,'delivered');
  const later = {...input('顶部提示仍在，并调查原因',[]),routing:'task' as const};
  controls.actions = [{...action(),goal:prior.goal,brief:'仅调查原因'}];
  controls.ids=[later.id];
  app.accept(later);
  await steps(2);
  const peer=app.view().jobs.find(j=>j.id!==prior.id)!;
  done(peer.conversation!);
  controls.review={verdict:'follow',task:prior.id,brief:'只改提示',missingRequired:['提示仍在']};
  controls.coverage=(data:any)=>data.coverageKeys.map((key:string)=>({key,status:key===later.id?'open':'met',basis:'尚需核对'}));
  await steps(7);
  assert.equal(store.get(prior.id).phase,'delivered');
  assert.equal(store.get(prior.id).run,prior.run);
  assert.equal(store.get(peer.id).reviewBlockedRun,peer.run);
  assert.equal(store.get(peer.id).reviewIssue?.message,later.id);
  assert.equal(calls.length,2);
});

for (const modified of [false,true]) test(`中断后重审仅接受资源释放等价变化：${modified}`, async t => {
  const {app, input, steps, views, controls, calls,root} = fixture(t);
  app.accept(input());
  await steps(2);
  const [v]=views.values();
  v.run.status='completed'; v.revision=randomUUID();
  controls.onReview=()=>{throw Object.assign(new Error('中断'),{name:'TimeoutError'});};
  await steps(3);
  const before=app.view().jobs[0]!;
  assert.equal(before.canRecheck,true);
  assert.ok(assistantStore(()=>root).get(before.id).releaseEvidence);
  v.run.resourcesReleased=true;v.revision=randomUUID();v.updatedAt=new Date().toISOString();
  if(modified)v.entries.push({sequence:2,role:'user',kind:'message',text:'先停下'});
  const act=app.control({id:before.id,version:before.version,goalRevision:before.recheckRevision,action:'recheck'});
  if(modified){
    await assert.rejects(act,/变化/);
    assert.equal(app.view().jobs[0]!.version,before.version);
  }else{
    await act;
    const after=app.view().jobs[0]!;
    assert.equal(after.phase,'checking');assert.equal(after.run,before.run);assert.equal(after.revision,v.revision);
  }
  assert.equal(calls.length,1);
});

for (const status of ['stopped', 'unknown']) {
  test('控制工具回执交回决策，重启不重放，答复不恢复实施 '+status, async t => {
    const {app,input,action,steps,controls,calls,views,open}=fixture(t);
    app.accept(input()); await steps(2);
    const job=app.view().jobs[0]!, view=views.get(job.conversation!);
    const request=input('暂停改造，重新讨论布局');
    controls.operation='stopTask';
    const control={message:request.id,goal:job.goal,task:job.id,action:'stop'};
    const decisions:any[]=[];
    controls.decide=(data:any)=>{
      decisions.push(data);
      if (data.controlResult) return {respond:'讨论两级布局'};
      if (data.previousFailure) return {control:{...control,observe:true},actions:[]};
      return {control,actions:[{...action(),kind:'continue',goal:job.goal,task:job.id}]};
    };
    app.accept(request); await steps(4);
    assert.equal(calls.length,2);
    assert.equal(decisions.length,2);
    controls.operation=undefined;
    controls.chat='建议列表配合右侧抽屉。';
    const restarted=open();
    Object.assign(view.run,{status,stopRequested:true});
    view.revision=randomUUID();
    for(let i=0;i<6;i++) await restarted.step();
    assert.equal(calls.length,2);
    assert.equal(decisions[2]?.controlResult?.status,status==='unknown'?'unknown':'confirmed');
    assert.equal(decisions[2].current[0].text,request.text);
    assert.equal(restarted.view().pending,0);
    assert.equal(restarted.view().messages.at(-1)?.text,controls.chat);
  });
}

test('手动停止后同轮诊断变化跨重启只提示一次，新轮独立告知',async t=>{
  const {app,input,steps,views,open}=fixture(t);
  app.accept(input()); await steps(2);
  const job=app.view().jobs[0]!, view=views.get(job.conversation!);
  const current=open();
  for (const diagnostic of ['进程退出','资源释放','观察未匹配']) {
    Object.assign(view.run,{status:'unknown',stopRequested:true,diagnostic});
    view.revision=randomUUID();
    await (diagnostic==='进程退出'?app:current).step();
  }
  const notices=()=>current.view().messages.filter(m=>m.visible && m.task===job.id);
  assert.equal(notices().length,1);
  assert.equal(notices()[0]?.confirmation,true);
  assert.match(notices()[0]!.text,/待核对/);
  assert.equal(current.view().jobs[0]?.phase,'waiting');
  view.run.id=randomUUID(); view.revision=randomUUID();
  await current.step();
  assert.equal(notices().length,2);
});

test('同一目标控制完成后由决策另派只读分工，原实施不恢复',async t=>{
  const {app,input,action,steps,controls,calls,views,goals}=fixture(t);
  app.accept(input()); await steps(2);
  const job=app.view().jobs[0]!, view=views.get(job.conversation!);
  const req=input('停止实施，独立评估交互方式');
  controls.operation='stopTask';
  controls.decide=(data:any)=>data.controlResult ? {
    actions:[{...action(),kind:'review',goal:job.goal,brief:'只评估交互方式'}], lifecycles:[],
    state:[{goal:job.goal,revision:goals.read(job.goal).revision,next:'active'}],
    instructionIds:[req.id],
  }:{control:{message:req.id,goal:job.goal,task:job.id,action:'stop',observe:true},actions:[]};
  app.accept(req); await steps(2);
  assert.equal(calls.length,2);
  view.run.status='stopped'; view.revision=randomUUID();
  await steps(5);
  assert.equal(calls.length,3,JSON.stringify(app.view().messages.slice(-2)));
  assert.match(calls[2].text,/只评估交互方式/);
  assert.equal(app.view().jobs.find(j=>j.id!==job.id)?.goal,job.goal);
  assert.equal(view.run.status,'stopped');
});

for(const ends of [false,true]) test('仅追加工具不降级成新轮 '+ends,async t=>{
  const {app,input,action,steps,controls,calls,views}=fixture(t);
  app.accept(input()); await steps(2);
  const job=app.view().jobs[0]!, view=views.get(job.conversation!);
  controls.actions=[{...action(),kind:'continue',goal:job.goal,task:job.id,sameRunOnly:true}];
  controls.interrupt=()=>{ if(ends){ view.run.status='completed'; view.revision=randomUUID(); } };
  app.accept(input('只向当前轮追加说明')); await steps(4);
  assert.equal(calls.length,ends?1:2);
  if(!ends) assert.equal(calls[1].sameRunOnly,true);
});

test('未确认停止的回执拒绝后续实施，也不重放控制',async t=>{
  const {app,input,action,steps,controls,calls,views}=fixture(t);
  app.accept(input()); await steps(2);
  const job=app.view().jobs[0]!, view=views.get(job.conversation!);
  const req=input('停止实施，讨论');
  controls.operation='stopTask';
  controls.decide=(data:any)=>data.controlResult ? {actions:[action()]} :
    {control:{message:req.id,goal:job.goal,task:job.id,action:'stop',observe:true},actions:[]};
  app.accept(req); await steps(2);
  Object.assign(view.run,{status:'unknown',stopRequested:true});
  view.revision=randomUUID();
  await steps(6);
  assert.equal(app.view().pending,0);
  assert.equal(calls.length,2);
  assert.equal(app.view().jobs.length,1);
  assert.equal(app.view().jobs[0]?.phase,'waiting');
});

test('手动停止已确认使用普通状态，不掩盖新轮异常',async t=>{
  const {app,input,steps,views}=fixture(t);
  app.accept(input()); await steps(2);
  const job=app.view().jobs[0]!, view=views.get(job.conversation!);
  Object.assign(view.run,{status:'stopped',stopRequested:true});
  view.revision=randomUUID();
  await steps(2);
  const stopped=app.view().messages.at(-1)!;
  assert.equal(stopped.confirmation,true);
  assert.match(stopped.text,/本轮执行已停止/);
  Object.assign(view.run,{id:randomUUID(),status:'unknown',stopRequested:false,diagnostic:'连接中断'});
  view.revision=randomUUID();
  await steps(2);
  assert.match(app.view().messages.at(-1)!.text,/连接中断/);
});

for (const outcome of ['released','confirmed','legacy','unreleased','activeTool','unrequested','pending','changedAccount','changedRun']) {
  test('手动停止后新指令按原会话和执行身份接续 '+outcome,async t=>{
    const {app,root,input,action,views,calls,controls,steps,open}=fixture(t);
    app.accept(input('按旧方案改造')); await steps(2);
    const job=app.view().jobs[0]!, view=views.get(job.conversation!);
    const old=view.run.id;
    Object.assign(view.run,{
      status:outcome==='confirmed'?'stopped':'unknown', stopRequested:outcome!=='unrequested',
      resourcesReleased:outcome!=='unreleased', executionState:'unknown',
      tools:outcome==='confirmed'?[]:[{id:'old-tool',label:'command',status:outcome==='activeTool'?'running':'unknown'}],
    });
    view.revision=randomUUID();
    await steps(2);
    assert.equal(calls.length,1);
    const db=assistantStore(()=>root);
    if(outcome==='legacy'){
      const saved=db.get(job.id);
      db.save({...saved,phase:'blocked',checkedRun:old,stopNoticeRun:undefined,priorRequest:randomUUID()});
    }
    controls.actions=[{...action(),kind:'continue',task:job.id,goal:job.goal,brief:'按新方案改造'}];
    controls.interrupt=()=>{
      if(outcome==='pending') view.pendingSend={reason:'待发送'};
      if(outcome==='changedAccount') view.run.modelAccountIdentity='other';
      if(outcome==='changedRun') view.run.id=randomUUID();
    };
    const previous=structuredClone(view.run);
    const req=input('确认改用居中弹窗，继续原任务');
    app.accept(req); await steps(2);
    if(!['released','confirmed','legacy'].includes(outcome)){
      assert.equal(calls.length,1);
      return;
    }
    assert.equal(calls.length,2,JSON.stringify(app.view().messages.slice(-1)));
    assert.equal(calls[1].sameRunOnly,undefined);
    assert.equal(calls[1].continueRunId,undefined);
    assert.match(calls[1].text,/不要重发旧要求/);
    assert.ok(calls[1].text.includes(req.text));
    assert.equal(db.get(job.id).prompt,calls[1].text);
    assert.equal(app.view().jobs[0]?.conversation,job.conversation);
    assert.notEqual(view.run.id,old);
    if(outcome!=='confirmed'){
      view.retainedRuns=[previous];
      view.run.participantId='new';
      view.participants.push({id:'new',connectionId:'codex'});
    }
    Object.assign(view.run,{status:'completed',stopRequested:false,tools:[],resourcesReleased:false});
    view.revision=randomUUID();
    const restarted=open();
    for(let i=0;i<6;i++) await restarted.step();
    assert.equal(calls.length,2);
    assert.equal(db.receipt(db.get(job.id),view.run.id)?.status,'completed');
    assert.equal(restarted.view().jobs[0]?.phase,'delivered');
    assert.ok(!view.archived);
    if(outcome!=='confirmed') assert.equal(view.retainedRuns[0].tools[0].status,'unknown');
  });
}

for (const mode of ['released','running','same-owner','revision']) {
  test('停止后独立新轮的复核与补办共用同一保留轮判断 '+mode,async t=>{
    const {app,input,views,steps,controls,calls,open}=fixture(t);
    app.accept(input()); await steps(2);
    const job=app.view().jobs[0]!, v=views.get(job.conversation!);
    const previous={...v.run,id:randomUUID(),participantId:'old-owner',status:'unknown',executionState:'unknown',
      stopRequested:true,resourcesReleased:true,tools:[{id:'old',label:'command',status:'unknown'}]};
    v.retainedRuns=[previous];
    v.run.status='completed'; v.revision=randomUUID();
    controls.verdict='follow';
    await steps(2);
    assert.equal(app.view().jobs[0]?.phase,'queued');
    if(mode==='running')previous.tools[0]!.status='running';
    if(mode==='same-owner')previous.participantId=v.run.participantId;
    if(mode==='revision')v.revision=randomUUID();
    const restarted=open();
    await restarted.step();
    if(mode!=='released'){
      assert.equal(calls.length,1);
      return;
    }
    assert.equal(calls.length,2);
    assert.match(calls[1].text,/补查原要求/);
    controls.verdict='deliver';
    for(let i=0;i<6;i++)await restarted.step();
    assert.equal(calls.length,2);
    assert.equal(restarted.view().jobs[0]?.phase,'delivered');
    assert.equal(restarted.view().messages.at(-1)?.role,'assistant');
    assert.equal(v.retainedRuns[0].tools[0].status,'unknown');
    assert.ok(!v.archived);
  });
}

for (const stage of ['onReview','onReport']) test('复核提醒随原轮恢复，连续中断与重启不堆积 '+stage,async t=>{
  const {app,input,steps,controls,views,calls,open}=fixture(t);
  app.accept(input()); await steps(2);
  const [v]=views.values();
  v.run.status='completed'; v.revision=randomUUID();
  controls[stage]=()=>{throw Object.assign(new Error('中断'),{code:'agent_operation_result_unknown',status:409,details:{generationConnectionLost:true}})};
  const alerts=()=>open().view().messages.filter(m=>m.visible && m.reviewRun && !m.confirmation);
  let last='';
  for(let i=0;i<2;i++){
    await steps(3);
    const j=app.view().jobs[0]!;
    assert.ok(j.canRecheck,j.detail);
    assert.equal(alerts().length,1);
    assert.notEqual(alerts()[0]!.id,last);
    last=alerts()[0]!.id;
    assert.equal(j.reviewAlert,last);
    assert.equal(j.reviewFailure,'connection');
    await app.control({id:j.id,version:j.version,action:'recheck',goalRevision:j.recheckRevision});
    assert.equal(alerts().length,0);
  }
  controls[stage]=undefined; controls.review={verdict:'archive',archiveReady:true};
  await steps(6);
  assert.equal(open().view().jobs[0]!.phase,'delivered');
  assert.equal(alerts().length,0);
  assert.equal(calls.length,1);
});

for(const code of ['agent_session_timeout_ended','agent_session_timeout','agent_session_aborted','agent_session_unconfirmed'])
  test('只有已确认结束的只读超时允许一次复核 '+code,async t=>{
    const {app,input,steps,controls,views,calls,open}=fixture(t);
    app.accept(input()); await steps(2);
    const [v]=views.values();
    v.run.status='completed';v.revision=randomUUID();
    let count=0;
    controls.onReview=()=>{count++;throw Object.assign(new Error(code),{code,status:409})};
    await steps(2);
    const restart=open();
    for(let i=0;i<5;i++)await restart.step();
    const j=restart.view().jobs[0]!;
    assert.equal(j.phase,'blocked');
    assert.equal(j.reviewFailure,code.startsWith('agent_session_timeout')?'timeout':code==='agent_session_aborted'?'cancelled':'unconfirmed');
    assert.equal(count,code==='agent_session_timeout_ended'?2:1);
    assert.equal(calls.length,1);
  });

test('决策模型单独重审已完成回报，消费控制要求且不重发执行',async t=>{
  const {app,input,steps,controls,views,calls}=fixture(t);
  app.accept(input());await steps(2);
  const [v]=views.values();
  v.run.status='completed';v.revision=randomUUID();
  controls.onReview=()=>{throw Object.assign(new Error('中断'),{name:'TimeoutError'})};
  await steps(3);
  const j=app.view().jobs[0]!;
  assert.ok(j.canRecheck);
  const req=input('重新核对原任务回报');
  controls.operation='recheckTask';
  controls.decide=()=>({control:{message:req.id,goal:j.goal,task:j.id,action:'recheck'},actions:[]});
  controls.onReview=undefined;
  controls.review={verdict:'archive',archiveReady:true};
  app.accept(req);await steps(8);
  const d=app.view();
  assert.equal(d.pending,0);
  assert.equal(d.jobs[0]!.phase,'delivered',JSON.stringify(d.messages.slice(-2)));
  assert.equal(calls.length,1);
  assert.ok(!d.messages.some(m=>m.visible && m.reviewRun));
});

test('已生成的主聊回执写入失败，重启只提交一次且不重新生成',async t=>{
  const {DatabaseSync}=await import('node:sqlite');
  const {app,input,steps,views,controls,root,open,calls}=fixture(t);
  app.accept(input());await steps(2);
  const [v]=views.values();v.run.status='completed';v.revision=randomUUID();
  let reports=0;
  controls.onReport=()=>reports++;
  controls.report='回执写入故障注入';
  const db=new DatabaseSync(path.join(root,'assistant.sqlite'));
  t.after(()=>db.close());
  db.exec("CREATE TRIGGER fail_answer BEFORE INSERT ON messages WHEN json_extract(new.body,'$.role')='assistant' BEGIN SELECT RAISE(ABORT,'write failed'); END");
  for(let n=0;n<3;n++)await app.step();
  assert.equal(reports,1);
  assert.ok(!app.view().messages.some(m=>m.text===controls.report));
  db.exec('DROP TRIGGER fail_answer');
  const reopen=open();
  for(let n=0;n<5;n++)await reopen.step();
  assert.equal(reports,1);
  assert.equal(reopen.view().messages.filter(m=>m.text===controls.report).length,1);
  assert.equal(calls.length,1);
});

test('并发分工之一复核中断，不阻塞另一项单独回报',async t=>{
  const {app,steps,controls,complete,calls,jobs}=await parallelWork(t);
  controls.onReview=()=>{throw Object.assign(new Error('断开'),{code:'agent_session_unconfirmed'})};
  complete(0);await steps(3);
  assert.equal(app.view().jobs.find(j=>j.id===jobs[0].id)?.reviewInterrupted,true);
  controls.onReview=undefined;
  controls.report='其他分工已经完成';
  complete(1);await steps(5);
  assert.ok(app.view().messages.some(m=>m.role==='assistant' && m.text===controls.report));
  assert.equal(calls.length,2);
});

for (const action of ['pause','cancel','append','stop'] as const) test('复核在途时控制或新输入使旧补办失效 '+action, async t=>{
  const {app,views,steps,input,controls,calls}=fixture(t);
  app.accept(input());await steps(2);
  const [v]=views.values(); v.run.status='completed';v.revision=randomUUID();
  controls.verdict='follow';
  const started=Promise.withResolvers<void>(), resume=Promise.withResolvers<void>();
  t.after(()=>resume.resolve());
  controls.beforeGeneration=async (prompt:string)=>{
    if(!prompt.includes('"source":"goal_review"'))return;
    started.resolve();await resume.promise;
  };
  await steps(1);
  const reviewing=app.step();
  await started.promise;
  const j=app.view().jobs[0]!;
  if(action==='append')app.accept(input('补充要求，先不要实施'));
  else if(action==='stop') {
    Object.assign(v.run,{status:'stopped',stopRequested:true});v.revision=randomUUID();
  } else await app.control({id:j.id,version:j.version,action});
  resume.resolve();await reviewing;
  const after=app.view().jobs[0]!;
  assert.notEqual(after.phase,'queued');
  assert.equal(calls.length,1);
  if(action==='pause')assert.ok(after.paused);
  if(action==='cancel')assert.ok(after.cancelled);
  if(action==='append')assert.ok(app.view().pending);
});

test('只读复核超时得到原生终态后恢复一次，成功只反馈一份',async t=>{
  const {app,steps,controls,input,views,calls,open}=fixture(t);
  app.accept(input());await steps(2);
  const [v]=views.values();v.run.status='completed';v.revision=randomUUID();
  let count=0;
  controls.onReview=()=>{
    if(++count===1)throw Object.assign(Error('已确认结束'),{code:'agent_session_timeout_ended',status:409});
  };
  controls.report='原回报已重新核实';
  await steps(2);
  const restart=open();
  for(let i=0;i<5;i++)await restart.step();
  assert.equal(count,2);
  assert.equal(restart.view().messages.filter(m=>m.text===controls.report).length,1);
  assert.equal(calls.length,1);
});

test('建议变成落实可重复同一数值，跨轮绑定只修正答复，不重发',async t=>{
  const {app,steps,controls,complete,calls,reviews,prompts}=await parallelWork(t,3);
  controls.report='建议左栏设为 15px。';
  complete(0); await steps(3);
  const count=reviews().length;
  let writes=0;
  controls.write=(data:any)=>JSON.stringify({text:'左栏已设为 15px，尚未发布。',items:data.tasks.map((j:any)=>({
    task:j.task,run:++writes===1?'stale':j.receipt.run}))});
  complete(1); await steps(4);
  assert.equal(writes,2);
  assert.match(prompts.at(-1)!,/结构校验（run）/);
  assert.equal(app.view().messages.at(-1)?.text,'左栏已设为 15px，尚未发布。');
  assert.equal(reviews().length,count+1);
  assert.equal(calls.length,3);
});

for(const mode of ['relay','changed'] as const) test('答复连接中断后独立重整 '+mode,async t=>{
  const {app,input,steps,controls,views,calls,goals}=fixture(t);
  app.accept(input());await steps(2);
  const [v]=views.values();
  v.run.status='completed';v.revision=randomUUID();
  controls.onReport=()=>{throw Object.assign(new Error('中断'),{code:'agent_operation_result_unknown',status:409,details:{generationConnectionLost:true}})};
  await steps(3);
  const j=app.view().jobs[0]!;
  assert.equal(j.replyIssue,'connection');
  let reviews=0,writes=0;
  controls.onReview=()=>reviews++;
  controls.onReport=()=>writes++;
  controls.report='已完成本机调整，未发布。';
  if(mode==='relay'){
    const req=input('只重新整理刚才的答复');
    controls.operation='retryReplyTask';
    controls.decide=()=>({control:{message:req.id,goal:j.goal,task:j.id,action:'retryReply'},actions:[]});
    app.accept(req);
    await steps(8);
    assert.equal(app.view().messages.at(-1)?.text,controls.report);
    assert.equal(writes,1);
  }else{
    await app.control({id:j.id,version:j.version,goalRevision:j.recheckRevision,action:'retryReply'});
    goals.update(j.goal,{expectedRevision:goals.read(j.goal).revision,expected:'现在要求不同'});
    await steps(4);
    assert.equal(writes,0);
    assert.notEqual(app.view().jobs[0]?.phase,'delivered');
  }
  assert.equal(reviews,0);
  assert.equal(calls.length,1);
});

for(const mode of ['match','wrong','changed','write','hold','chain','ready','split-commit','gap','defer','race','reread','bad-index'] as const)
test('历史阻塞答复单独核对 '+mode,async t=>{
  const {app,input,steps,controls,views,calls,root,goals,prompts}=fixture(t);
  const source=input();
  app.accept(source);await steps(2);
  const [v]=views.values();v.run.status='completed';v.revision=randomUUID();
  controls.onReport=()=>{throw Error('offline')};
  await steps(4);
  const db=assistantStore(()=>root);
  const original=db.jobs()[0]!;
  assert.ok(original.pendingReply);
  db.save({...original,pendingReply:undefined});
  const id=original.id, goal=original.goal;
  const revision=goals.read(goal).revision;
  controls.chat='本轮已核实第三节，未发布。';
  const request={...input('只整理已有结论',[]),mode:'chat' as const,routing:'task' as const,goal,goalRevision:revision,replyTo:source.id};
  if(mode!=='write'){
    app.accept(request);
    assert.ok(db.requirementConflict(db.get(id)));
    await steps(3);
    assert.equal(db.requirementConflict(db.get(id)),undefined);
    assert.ok(prompts.at(-1)?.includes('lookup'));
  }
  const job=app.view().jobs[0]!;
  assert.equal(job.replyRecovery,mode==='write'?'write':'match');
  const before=app.view().messages.filter(m=>m.role==='assistant').length;
  let reviews=0;
  controls.decide=(d:any)=>{
    if(d.source==='delivery_review'){
      reviews++;
      if(mode==='reread' && reviews===1)return {readReview:'full'};
      if(mode==='bad-index')return {read:[99]};
      if(mode==='race')goals.update(goal,{expectedRevision:revision,expected:'新要求'});
      if(mode==='defer')return {hold:'仍缺用户所需附件'};
      return {ready:true,coverage:mode==='gap'?[]:d.coverageKeys.map((key:string)=>({key,status:'met',basis:'已核实交付'}))};
    }
    assert.equal(d.source,'reply_recovery');
    assert.equal(d.run,original.run);
    if(mode==='hold')return {hold:true};
    if(mode==='changed')goals.update(goal,{expectedRevision:revision,expected:'新要求'});
    return {...(mode==='chain'?{assessDelivery:true}:{}),task:id,run:mode==='wrong'?'old':d.run,...(mode==='write'?{write:true}:{reuse:d.answers[0].id})};
  };
  const op={id,version:job.version,goalRevision:revision,action:mode==='write'?'retryReply' as const:'reconcileReply' as const};
  await app.control(op);
  await assert.rejects(app.control(op));
  await steps(5);
  const success=!['wrong','hold','changed'].includes(mode);
  if(['ready','split-commit','gap','defer','race','reread','bad-index'].includes(mode)){
    const candidate=app.view().jobs.find(j=>j.id===id)!;
    assert.equal(candidate.deliveryReviewRevision,revision);
    if(mode==='split-commit'){
      const save=goals.reviewedDelivery;
      goals.reviewedDelivery=(...args)=>{
        save(...args);
        throw Error('interrupted after goal commit');
      };
    }
    const check={id,version:candidate.version,action:'assessDelivery' as const,goalRevision:revision};
    await app.control(check);
    await assert.rejects(app.control(check));
    await steps(5);
  }
  const ready=['ready','chain','reread','split-commit'].includes(mode);
  if(mode==='split-commit'){
    assert.equal(reviews,1);
    assert.equal(db.get(id).closedRevision,revision+1);
    assert.equal(db.get(id).delivery,'ready');
  }
  if(mode==='reread')assert.equal(reviews,2);
  if(mode==='defer' || mode==='ready'){
    const cp=db.get(id).reviewCheckpoint!;
    assert.equal(cp.verdict,mode==='ready'?'ready':'hold');
    assert.deepEqual(cp.evidence?.tasks,[[id,original.run]]);
    assert.equal(cp.revision,revision);
    assert.ok(mode==='ready'?cp.coverage.length:cp.summary.includes('附件'));
  }
  assert.equal(goals.read(goal).delivery==='ready',ready,db.get(id).detail);
  const result=db.get(id);
  assert.equal(result.phase,success?'delivered':'blocked',result.detail);
  assert.equal(result.run,original.run);
  assert.equal(calls.length,1);
  assert.equal(app.view().messages.filter(m=>m.role==='assistant').length,before+Number(mode==='write'));
  assert.equal(db.reportHistory(goal,[id]).length,Number(success));
  if(mode==='match')assert.equal(result.lastReport?.messageId,'answer:'+request.id);
  assert.equal(goals.read(goal).revision,revision+Number(ready || mode==='changed'||mode==='race'));
});

test('跨任务 129 条历史回报保留较早唯一记录，普通列表与目标范围隔离',async t=>{
  const {DatabaseSync}=await import('node:sqlite');
  const {root}=fixture(t);
  const store=assistantStore(()=>root,'execution');
  store.recordMetric({kind:'clear',role:'check'});
  const db=new DatabaseSync(path.join(root,'assistant.sqlite'));
  try {
    db.exec('BEGIN');
    for(let i=0;i<130;i++){
      const task=i?'later':'first', run=String(i), goal=i===129?'other':'goal';
      db.prepare('INSERT INTO messages(id,body) VALUES (?,?)').run(run,JSON.stringify({id:run,goal,role:'assistant',text:run}));
      db.prepare('INSERT INTO assistant_receipts VALUES (?,?,?,?)').run(task,'c',run,JSON.stringify({task,goal,run}));
      db.prepare('INSERT INTO assistant_reports VALUES (?,?,?,?)').run(task,'c',run,run);
    }
    db.exec('COMMIT');
  }finally{db.close();}
  const ids=['first','later'];
  assert.equal(store.receipts(ids).length,32);
  for(const rows of [store.reportHistory('goal',ids),store.receipts(ids,{goal:'goal'})]){
    assert.equal(rows.length,129);
    assert.equal(rows.at(-1)?.task,'first');
    assert.equal(rows[0]?.run,'128');
  }
});

test('不同补办路径能超过两次，重启后同一依据不重放，改写措辞也受成本保护', async t => {
  const {app,open,input,steps,controls,calls,views,root}=fixture(t);
  controls.verdict='follow';
  let n=0;
  controls.onReview=()=>{controls.review={brief:'补查第'+(++n)+'项'};};
  app.accept(input());
  await steps(2);
  const v=[...views.values()][0];
  v.run.status='completed';
  v.revision=randomUUID();
  await steps(9);
  assert.equal(calls.length,4);
  app.stop();
  const reopened=open();
  t.after(()=>reopened.stop());
  for(let i=0;i<40;i++)await reopened.step();
  const job=assistantStore(()=>root,'execution').jobs()[0]!;
  assert.equal(calls.length,9);
  assert.equal(job.phase,'blocked');
  assert.equal(job.actions?.length,8);
  assert.equal(job.actions?.[2]?.brief,'补查第3项');
  assert.ok(job.reviewBlocked?.resumeCondition);
  assert.match(job.detail!,/预算已用完/);
});

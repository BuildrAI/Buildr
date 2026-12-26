import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createDevelopmentWorkbench } from '../../src/modules/workbench/application/development-workbench.ts';
import { createAssistant } from '../../src/modules/workbench/application/assistant.ts';
import { assistantStore } from '../../src/modules/workbench/persistence/assistant-store.ts';
import { developmentWorkbenchHttp } from '../../src/modules/workbench/interfaces/development-workbench.ts';

function fixture(t: TestContext) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'assistant-test-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const scope = randomUUID(),
    other = randomUUID();
  const goals = createDevelopmentWorkbench(() => root);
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
        run: { id: randomUUID(), participantId: 'p', generation: 'g', tools: [], status: 'running', accepted: true },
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
      return { runId, finalReply: '已核对，见文档第 3 节' };
    },
    async send(_: string, id: string, body: any) {
      calls.push(body);
      const conversation = views.get(id);
      conversation.revision = randomUUID();
      conversation.run = { ...conversation.run, id: randomUUID(), status: 'completed' };
      return { conversation };
    },
    async supplement(_: string, id: string, body: any) {
      calls.push(body);
      return { conversation: views.get(id), delivery: 'accepted' };
    },
    async reply(_: string, id: string, req: string, answer: any) {
      calls.push({ id, req, answer });
    },
    async stopAll(_: string, id: string, body: any) {
      calls.push({ id, ...body });
    },
  };
  const port: any = {
    conversations: c,
    connections: { list: async () => ({ connections: [] }) },
    catalog: async () => ({
      models: [
        {
          id: 'a::m',
          modelId: 'm',
          accountId: 'a',
          accountIdentity: 'identity',
          available: true,
          inference: controls.inference,
        },
      ],
    }),
    async generate({ conversationId, prompt }: any) {
      prompts.push(prompt);
      if (conversationId.includes(':answer:')) return '我来核对范围。';
      if (conversationId.includes(':decision:')) {
        controls.interrupt?.();
        return JSON.stringify({ actions: controls.actions });
      }
      return JSON.stringify({ verdict: controls.verdict, summary: '第 3 节有依据。' });
    },
  };
  const open = () =>
    createAssistant(
      () => root,
      goals,
      () => [scope, other],
      async () => port,
    );
  const app = open();
  async function steps(n: number) {
    for (let i = 0; i < n; i++) await app.step();
    assert.equal(app.view().issue, '');
  }
  return { app, root, goals, input, action, scope, other, views, calls, prompts, controls, steps, open };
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
  assert.equal(calls[0].permissionMode, 'default');
  assert.match(calls[0].text, /分别检查/);
  controls.actions = [{ ...action(), kind: 'continue', goal: a.goal, task: a.id }];
  app.accept({ ...input('补充要求'), goal: a.goal, goalRevision: goals.read(a.goal).revision, task: a.id });
  await steps(2);
  assert.equal(app.view().jobs.length, 2);
  assert.equal(calls[2]?.sameRunOnly, true, JSON.stringify(app.view()));
  assert.equal(app.view().jobs[0].conversation, a.conversation);
});
test('决策期间改口使旧决定作废；越界决定三次失败不派发', async (t) => {
  const { app, input, controls, steps, calls, action, other, prompts } = fixture(t);
  app.accept(input());
  controls.interrupt = () => {
    delete controls.interrupt;
    app.accept(input('只讨论'));
  };
  await steps(1);
  assert.equal(app.view().jobs.length, 0);
  controls.actions = [action(other)];
  await steps(4);
  assert.equal(calls.length, 0);
  assert.match(app.view().messages.at(-1)!.text, /三次.*工作空间/);
  assert.ok(prompts.at(-1)!.includes('只讨论'));
  assert.equal(app.view().pending, 0);
});
test('首次提交回执丢失后重启按原请求对账，结果只交付一次', async (t) => {
  const { app, open, controls, steps, calls, input, views } = fixture(t);
  controls.lost = true;
  app.accept(input());
  await steps(2);
  assert.equal(app.view().jobs[0].phase, 'unknown');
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
test('目标跟进最多自动补办两次，用户验收状态不由交付推断', async (t) => {
  const { app, input, steps, calls, controls, views, goals } = fixture(t);
  controls.verdict = 'follow';
  app.accept(input());
  await steps(2);
  const view = [...views.values()][0];
  view.run.status = 'completed';
  view.revision = randomUUID();
  await steps(14);
  const job = app.view().jobs[0];
  assert.equal(calls.length, 3);
  assert.equal(job.attempts, 2);
  assert.equal(goals.read(job.goal).status, 'active');
  assert.match(job.detail!, /两次自动补办/);
});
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
  await control('archive');
  const job = app.view().jobs[0];
  assert.ok(job.cancelled && job.archived && job.conversation);
  assert.equal(goals.read(job.goal).status, 'active');
});
test('静置仅提示非变更任务复核，不以执行结束代替验收，已存在的工作不清理', async (t) => {
  const { app, input, steps, views, goals } = fixture(t);
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  app.accept(input());
  await steps(2);
  const view = [...views.values()][0];
  view.run.status = 'completed';
  view.revision = randomUUID();
  await steps(4);
  const job = app.view().jobs[0];
  assert.equal(goals.read(job.goal).attention?.kind, 'acceptance');
  assert.equal(goals.read(job.goal).status, 'active');
  t.mock.timers.tick(86400001);
  await steps(2);
  assert.ok(app.view().jobs[0].idleReview);
  assert.equal(views.size, 1);
  assert.equal(app.view().messages.filter((m) => m.text.includes('静置')).length, 1);
});
test('直接介入要求回流，正式任务绑定与工具变化阻止静置归档提示', async (t) => {
  const { app, input, steps, views, prompts, scope } = fixture(t);
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  app.accept(input());
  await steps(2);
  const v = [...views.values()][0];
  v.entries.push({ kind: 'message', role: 'user', text: '保留历史', sequence: 2 }, { kind: 'tool', sequence: 3 });
  v.taskLinks = [{ workspaceId: scope, taskId: 'proof' }];
  v.revision = randomUUID();
  v.run.status = 'completed';
  await steps(4);
  assert.match(prompts.at(-1)!, /保留历史/);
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
  assert.equal(app.view().jobs[0].phase, 'delivered');
});

test('真实 Harness 无工具网关、首发草稿与附件回执贯通，不连接外部账号', async (t) => {
  const { createAgentService } = await import('@buildr-ai/buildr-harness');
  const { fake, connected } = await import('../../../buildr-harness/test/support/conversations-fixture.ts');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'assistant-harness-'));
  const ex = fake('codex'),
    scope = randomUUID(),
    roles = new Set<string>();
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
            protocol: 'chat-completions',
            async inspect() {
              return { status: 'ready', models: [{ id: 'local', label: 'Local', images: false, tools: true }] };
            },
            async beginLogin() {},
            async cancelLogin() {},
            async close() {},
            async infer({ body, context }) {
              assert.equal(context.agentId, 'buildr-assistant');
              assert.equal((body.tools as unknown[] | undefined)?.length ?? 0, 0);
              assert.ok(!JSON.stringify(body).includes('ATTACHMENT_CONTENT'));
              const role = context.conversationId.split(':')[1];
              roles.add(role);
              const content =
                role === 'answer'
                  ? '已收到'
                  : role === 'decision'
                    ? JSON.stringify({
                        actions: [{ kind: 'new', title: '测试目标', expected: '检查说明', brief: '阅读材料', scope }],
                      })
                    : JSON.stringify({ verdict: 'deliver', summary: '已核对测试证据' });
              return Response.json({
                id: 'result',
                model: 'local',
                object: 'chat.completion',
                choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content } }],
              });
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
  const app = createAssistant(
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
  const assistant = { model: model.id, identity: model.identity };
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
    if (state.jobs.some((j) => ['delivered', 'blocked'].includes(j.phase)) || (!state.jobs.length && !state.pending)) break;
    await new Promise((r) => setTimeout(r, 10));
  }
  const state = app.view();
  assert.equal(state.jobs[0]?.phase, 'delivered', JSON.stringify(state.messages.map((e) => e.text)));
  assert.deepEqual([...roles], ['answer', 'decision', 'check']);
  assert.equal(ex.sends.length, 1);
  const original = service.conversations.read(scope, state.jobs[0].conversation!);
  assert.ok(original.entries.find((e) => e.role === 'user')?.attachments?.length);
  assert.equal(app.bindings()[0].conversation, original.id);
});

test('调度泵限制四个在途执行，完成后放行第五个，不丢任务', async (t) => {
  const { app, input, controls, steps, views, calls, action } = fixture(t);
  controls.actions = Array.from({ length: 5 }, (_, i) => ({ ...action(), brief: `检查 ${i}` }));
  app.accept(input());
  await steps(5);
  assert.equal(calls.length, 4);
  assert.equal(app.view().jobs.length, 5);
  const first = [...views.values()][0];
  first.run.status = 'completed';
  first.revision = randomUUID();
  await steps(5);
  assert.equal(calls.length, 5);
});
test('跨批次撤回不能放行旧决定；附件只能在指定的一个空间内转交', async (t) => {
  const { app, input, scope, other, calls, steps } = fixture(t);
  assert.throws(
    () => app.accept({ ...input('附件', [scope, other]), file: { name: 'a.txt', mimeType: 'text/plain', data: 'eA==' } }),
    /单一/,
  );
  for (let i = 0; i < 8; i++) app.accept(input(`检查 ${i}`));
  app.accept({ ...input('撤回，只讨论'), mode: 'chat' });
  await steps(5);
  assert.equal(calls.length, 0);
  assert.equal(app.view().pending, 0);
  assert.equal(app.view().messages.filter((m) => m.role === 'user').length, 9);
});

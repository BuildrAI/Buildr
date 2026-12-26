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
    async addDraftImage(_: string, id: string, body: any) {
      controls.uploads.push(body);
      return {
        revision: `r${controls.uploads.length + 1}`,
        images: controls.uploads.map((_: unknown, i: number) => ({ id: `img${i}` })),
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
          contextWindow: controls.window,
          images: controls.images,
        },
      ],
    }),
    async generate({ conversationId, prompt, promptCacheKey, imageDataUrls }: any) {
      controls.imagesSeen?.push(imageDataUrls);
      controls.keys?.push([conversationId, promptCacheKey]);
      prompts.push(prompt);
      if (conversationId.includes(':answer:')) return '我来核对范围。';
      if (conversationId.includes(':decision:')) {
        controls.interrupt?.();
        return JSON.stringify({ actions: controls.actions, instructionIds: controls.ids });
      }
      return JSON.stringify({ verdict: controls.verdict, summary: controls.summary ?? '第 3 节有依据。' });
    },
  };
  const open = () =>
    createAssistant(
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
  const ex = fake('codex', { images: true }),
    scope = randomUUID(),
    roles = new Set<string>();
  const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNgaGAAAAEEAIFw9selAAAAAElFTkSuQmCC';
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
            protocol: 'chat-completions',
            async inspect() {
              return { status: 'ready', models: [{ id: 'local', label: 'Local', images: true, tools: true }] };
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
              const multi = JSON.stringify(body).split(png).length === 3;
              if (multi) multiRoles.push(role);
              else if (JSON.stringify(body).includes(png)) {
                assert.equal(role, 'answer');
                assert.ok(JSON.stringify(body).includes('data:image/png;base64,' + png));
                receivedImages++;
              }
              const content =
                role === 'answer'
                  ? '已收到'
                  : role === 'decision'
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
              return Response.json({
                id: 'result',
                usage: {
                  prompt_tokens: 200,
                  ...(role === 'check'
                    ? {}
                    : { prompt_tokens_details: { cached_tokens: role === 'answer' ? 150 : 0 } }),
                },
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
    if (state.jobs.some((j) => ['delivered', 'blocked'].includes(j.phase)) || (!state.jobs.length && !state.pending))
      break;
    await new Promise((r) => setTimeout(r, 10));
  }
  const state = app.view();
  assert.equal(state.jobs[0]?.phase, 'delivered', JSON.stringify(state.messages.map((e) => e.text)));
  assert.deepEqual([...roles], ['answer', 'decision', 'check']);
  const diag = app.diagnostics();
  assert.equal(diag.answer!.hitRate, 0.75);
  assert.equal(diag.decision!.hitRate, 0);
  assert.equal(diag.check!.hitRate, null);
  assert.equal(diag.check!.cacheMissing, 1);
  assert.doesNotMatch(JSON.stringify(diag), /检查说明|ATTACHMENT/);
  assert.equal(ex.sends.length, 1);
  const original = service.conversations.read(scope, state.jobs[0].conversation!);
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

test('重名不猜，长名称不误命中短名称，目标唯一归属可派发，伪造范围拒绝', async (t) => {
  const { input, scope, other, app, controls, action, steps, calls, goals } = fixture(t);
  const ask = (text: string) => ({ ...input(text, []), routing: 'task' as const });
  assert.throws(() => app.accept({ ...ask('读取文档'), scopes: [scope] }), /不接受/);
  controls.names = { [scope]: '资料台', [other]: '资料台' };
  app.accept(ask('检查资料台'));
  await steps(1);
  assert.equal(calls.length, 0);
  delete controls.names;
  controls.actions = [action(scope)];
  app.accept(ask('只读取 Buddy Cindy 的进展'));
  await steps(3);
  assert.equal(calls.length, 0);
  const g = goals.create({ title: '清点清单', expected: '核实出处', workspaceIds: [scope], requestId: 'one' });
  app.accept({ ...ask('检查清单'), goal: g.id, goalRevision: g.revision });
  await steps(2);
  assert.equal(calls.length, 1);
  assert.equal(app.view().jobs[0].goal, g.id);
});

test('两空间分工分别核对，主聊只汇总一次；追问复用原对话，只更新助手生成的进展', async (t) => {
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
  assert.match(goal().progress, /Cindy：第 3 节.*\n\nBuddy Cindy：第 3 节/);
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

test('无空间名的紧接补充只能续办前项，撤回不得越过排队窗口', async (t) => {
  const { app, input, controls, steps, calls } = fixture(t);
  const ask = (text: string) => ({ ...input(text, []), routing: 'task' as const });
  app.accept(ask('只读检查 Cindy'));
  await steps(1);
  assert.equal(app.view().jobs[0].phase, 'queued');
  app.accept(ask('先别做了'));
  await steps(3);
  assert.equal(calls.length, 0);
  assert.equal(app.view().jobs.length, 1);
  assert.equal(app.view().jobs[0].phase, 'blocked');
  app.accept(ask('在 Cindy 开始另一项检查'));
  await steps(2);
  assert.equal(calls.length, 1);
  app.accept(ask('再开另一项任务'));
  await steps(3);
  assert.equal(calls.length, 1);
  assert.equal(app.view().jobs.length, 2);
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
  controls.window = 16000;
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
    assert.doesNotMatch(JSON.stringify(d.recent), /XK14|背景0：/);
    assert.equal(d.goals[0].progress, '已初始化');
    assert.equal(d.goals[0].nextStep, '查证资料');
    assert.equal(d.goals[0].attention.reason, '确定范围');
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
  assert.notEqual(keys[0][1], keys.at(-2)[1]);
  for (const value of [...prompts.slice(-2), calls.at(-1).text])
    assert.doesNotMatch(value, /XK14|WV97|已初始化|甲目标/);
  app.accept(ask(a.id, '重新核对甲'));
  await steps(2);
  assert.match(calls.at(-1).text, /XK14.*WV97/);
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
  assert.doesNotMatch(prompts.at(-1)!, /K77/);
});
test('明确点名目标且没有派发也可更正；混合目标不群发原文', async (t) => {
  const { goals, app, input, scope, steps, controls, action, calls, prompts } = fixture(t);
  const g = goals.create({ title: '文档整理', expected: '核对', workspaceIds: [scope], requestId: 'docs' });
  const msg = { ...input('「文档整理」改为仅核对，不发布', []), routing: 'task' as const };
  controls.actions = [];
  controls.ids = [msg.id];
  app.accept(msg);
  await steps(1);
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
  controls.ids = [];
  app.accept(ask('撤回「只读核对」，改为只看文档'));
  await steps(1);
  const store = assistantStore(() => root);
  assert.deepEqual(store.instructions(g.id), ['只看文档']);
  const next = open();
  next.accept(ask('撤回「只看文档」'));
  await next.step();
  assert.deepEqual(store.instructions(g.id), []);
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
  app.accept({ ...input('总结', []), routing: 'task', files });
  await steps(1);
  assert.match(prompts[0], /NOTE_CONTENT/);
  assert.equal(prompts.length, 1);
  controls.actions = [{ ...action(), fileNumbers: [2] }];
  app.accept({ ...input(), files });
  await steps(3);
  controls.actions = [{ ...action(), fileNumbers: [1] }];
  app.accept({ ...input('检查', [scope, other]), files });
  await steps(3);
  assert.equal(calls.length, 0);
  assert.equal(app.view().jobs.length, 0);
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

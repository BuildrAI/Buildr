import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createBotV2 } from '../../src/modules/workbench/application/bot-v2.ts';
import { botInstances } from '../../src/modules/workbench/application/bot-instances.ts';
import { createDevelopmentWorkbench } from '../../src/modules/workbench/application/development-workbench.ts';
import { planChat } from '../../src/modules/workbench/application/plan-chat.ts';
import { planInputs } from '../../src/modules/workbench/application/plan-execution.ts';
import { localPlans, type Plans } from '../../src/modules/workbench/application/local-plans.ts';
import type { AssistantPort } from '../../src/modules/workbench/application/assistant-contract.ts';
import { nextTime, scheduleOf } from '../../src/modules/workbench/domain/local-plans.ts';
import { planStore } from '../../src/modules/workbench/persistence/plan-store.ts';

function fixture(t: TestContext, notify?:()=>void) {
  const root = mkdtempSync(join(tmpdir(), 'plans-'));
  const scope = randomUUID(),
    a = randomUUID(),
    b = randomUUID();
  const model = { model: 'test::m', identity: 'account' };
  const clock = { now: Date.now(), identity: model.identity, findings: false };
  const calls: string[] = [];
  const partitions = new Set<string>();
  let decision: unknown;
  const port = {
    catalog: async () => ({
      models: [
        {
          id: model.model,
          modelId: 'm',
          accountId: 'test',
          accountIdentity: clock.identity,
          available: true,
          provider: 'other',
        },
      ],
    }),
    connections: { list: async () => ({ connections: [{id:'native',enabled:true,configPath:'fixture',
      capabilities:{text:true,restrictedSessions:{providers:['other'],steer:false}}}] }) },
    conversations: {},
    async generate(r: Parameters<AssistantPort['generate']>[0]) {
      const role = r.conversationId.split(':')[1];
      calls.push(role);
      if (role === 'answer') return JSON.stringify({ text: '我会核对计划。', planRequest: true, needsDecision: true });
      if (role === 'decision' && !r.prompt.includes('按给定快照')) {
        assert.match(r.prompt, /本轮只管理/);
        return JSON.stringify(decision);
      }
      assert.ok(role === 'check' || role === 'decision');
      if (role === 'decision') {
        assert.equal(r.harnessId,'native');
        assert.ok(r.restricted?.keepWarm && r.restricted.visibility);
        partitions.add(r.restricted.visibility);
      } else {
        assert.equal(r.harnessId, undefined);
        assert.equal(r.restricted, undefined);
      }
      assert.equal(r.expectedIdentity, model.identity);
      assert.match(r.prompt, /开放测试/);
      return JSON.stringify({ complete: true, findings: clock.findings, summary: '快照仅有一项' });
    },
  } as unknown as AssistantPort;
  let plans: Plans;
  const names = () => ({ [scope]: '测试现场' });
  const bots = botInstances(
    () => root,
    (where, id) => {
      const goals = createDevelopmentWorkbench(where);
      return {
        goals,
        assistant: createBotV2(
          id,
          where,
          goals,
          () => [scope],
          async () => ({ ...port, plans: planChat(plans, id) }),
          names,
        ),
      };
    },
  );
  const inputs = planInputs(
    () => ({ rootPath: root }),
    () => ({ hasMore: false, tasks: [{ record: { title: '开放测试', status: 'active' } }] }),
  );
  const reopen = () =>
    localPlans(
      () => root,
      bots,
      names,
      async () => port,
      inputs,
      () => clock.now, notify,
    );
  plans = reopen();
  t.after(() => {
    plans.stop();
    bots.stop();
    rmSync(root, { recursive: true, force: true });
  });
  const draft = {
    action: 'create',
    name: '巡检',
    instruction: '清点开放任务',
    schedule: { kind: 'interval', minutes: 1 },
    mode: 'read',
    scope,
    model,
    source: 'tasks',
  };
  async function chat(text: string, raw: unknown) {
    decision = raw;
    const bot = bots.open(a).assistant;
    bot.accept({ id: randomUUID(), text, mode: 'auto', routing: 'task', assistant: model, scopes: [] });
    await bot.step();
    return bot.view().messages.at(-1)!;
  }
  return { a, b, root, clock, bots, plans, reopen, draft, calls, chat, inputs, partitions };
}

test('每日和每周按保存时区运行，跳过缺失墙钟，回拨不重复', () => {
  const after = Date.parse('2026-03-08T05:00Z');
  assert.equal(nextTime({ kind: 'daily', time: '02:30' }, 'America/New_York', after), Date.parse('2026-03-09T06:30Z'));
  assert.equal(
    nextTime({ kind: 'daily', time: '01:30' }, 'America/New_York', Date.parse('2026-11-01T05:45Z')),
    Date.parse('2026-11-02T06:30Z'),
  );
  assert.equal(
    nextTime({ kind: 'weekly', time: '10:00', day: 1 }, 'Asia/Shanghai', after),
    Date.parse('2026-03-09T02:00Z'),
  );
  assert.throws(() => scheduleOf({ kind: 'interval', minutes: 0 }, after));
});

test('零助手全局自动执行、手动不移期、重启不重复，错过不集中补跑', async (t) => {
  const { plans, clock, calls, bots, draft, reopen } = fixture(t);
  const p = plans.mutate({ ...draft, id: randomUUID() });
  const once = plans.mutate({ ...draft, id: randomUUID(), mode: 'due', schedule: { kind: 'once', at: p.next } });
  plans.mutate({ ...p, action: 'run' });
  await plans.drain();
  assert.equal(plans.detail(p.id).plan.next, p.next);
  clock.now = p.next!;
  await Promise.all([plans.tick(), reopen().tick()]);
  assert.deepEqual(bots.list(), []);
  assert.deepEqual(calls, ['check', 'check']);
  assert.equal(reopen().detail(once.id).plan.status, 'ended');
  assert.equal(plans.detail(once.id).runs[0].delivery, 'none');
  assert.equal(plans.detail(p.id).runs[0].summary, '快照仅有一项');
  clock.now += 86400000;
  await plans.tick();
  assert.equal(plans.detail(p.id).runs[0].state, 'skipped');
  assert.equal(plans.detail(p.id).plan.next, clock.now + 60000);
  assert.equal(calls.length, 2);
});

test('两处共用版本与排序，暂停不补，结束确认，隔离其他助手', async (t) => {
  const { a, b, plans, bots, draft, clock } = fixture(t);
  bots.create(a);
  bots.create(b);
  const p = plans.mutate({ ...draft, id: randomUUID() }, a);
  const q = plans.mutate({ ...draft, id: randomUUID(), schedule: { kind: 'interval', minutes: 2 } }, a);
  assert.throws(() => plans.mutate({ ...p, action: 'pause' }, b));
  assert.deepEqual(plans.list(b), []);
  const edit = plans.mutate({ ...p, action: 'edit', schedule: { kind: 'interval', minutes: 4 } });
  assert.deepEqual(
    plans.list(a).map((x) => x.id),
    [q.id, p.id],
  );
  assert.deepEqual(plans.list(), plans.list(a));
  assert.throws(() => plans.mutate({ ...p, action: 'pause' }));
  assert.throws(() => plans.mutate({ ...edit, owner: null, action: 'edit' }));
  const pause = plans.mutate({ ...edit, action: 'pause' }, a);
  clock.now += 3600000;
  const resume = plans.mutate({ ...pause, action: 'resume' });
  assert.ok(resume.next! > clock.now);
  assert.deepEqual(plans.detail(p.id).runs, []);
  assert.throws(() => plans.mutate({ ...resume, action: 'end' }));
  assert.equal(plans.mutate({ ...resume, action: 'end', confirm: true }).status, 'ended');
});

test('助手无工具检查与复核，条件汇报；账号失效不改派；通知失败不重做', async (t) => {
  const { a, plans, bots, draft, clock, calls, partitions } = fixture(t);
  bots.create(a);
  const p = plans.mutate({ ...draft, id: randomUUID(), notify: 'findings' }, a);
  const bot = bots.open(a);
  clock.now += 60000;
  await plans.tick();
  assert.deepEqual(calls, ['decision', 'decision']);
  assert.equal(partitions.size,2);
  assert.equal(bot.assistant.view().messages.length, 0);
  assert.equal(bot.goals.read(plans.detail(p.id).runs[0].goal!).status, 'completed');
  assert.equal(bot.assistant.view().jobs[0].archived, true);
  clock.findings = true;
  clock.now += 60000;
  await plans.tick();
  assert.equal(plans.detail(p.id).runs[0].delivery, 'sent');
  assert.deepEqual(bot.assistant.view().messages.at(-1)?.planIds, [p.id]);
  clock.identity = 'other';
  clock.now += 60000;
  await plans.tick();
  assert.equal(plans.detail(p.id).runs[0].state, 'failed');
  assert.match(plans.detail(p.id).runs[0].summary, /账号/);
  assert.equal(bot.assistant.view().messages.length, 2);
  assert.equal(calls.length, 4);
  bot.assistant.planNotice = () => {
    throw Error('offline');
  };
  clock.identity = 'account';
  clock.now += 60000;
  await plans.tick();
  await plans.tick();
  assert.equal(plans.detail(p.id).runs[0].delivery, 'failed');
  assert.equal(calls.length, 6);
  assert.equal(partitions.size,2);
});

test('中断轮未知不重派，通知回执按轮次去重；不跟随报告链接', async (t) => {
  const { root, a, plans, bots, draft, clock, calls, inputs } = fixture(t);
  bots.create(a);
  const p = plans.mutate({ ...draft, id: randomUUID() });
  const q = plans.mutate({ ...draft, id: randomUUID(), mode: 'due' }, a);
  const store = planStore(() => root);
  clock.now += 60000;
  const runs = store.due(clock.now);
  const delivered = store.update(
    runs.find((r) => r.plan.id === q.id)!,
    { state: 'success', delivery: 'pending', summary: '提醒' },
  );
  bots.open(a).assistant.planNotice(delivered);
  plans.start();
  await plans.drain();
  assert.equal(plans.detail(p.id).runs[0].state, 'unknown');
  assert.deepEqual(calls, []);
  assert.equal(bots.open(a).assistant.view().messages.length, 1);
  assert.equal(plans.detail(q.id).runs[0].delivery, 'sent');
  writeFileSync(join(root, 'report'), '{}');
  symlinkSync(join(root, 'report'), join(root, 'npm-audit.json'));
  assert.throws(() => inputs.read(p.scope!, p.site!, 'audit'));
});

test('主聊真实答复与决策队列创建、查、改期和暂停；重名给出卡片而不改', async (t) => {
  const { a, plans, bots, chat, draft } = fixture(t);
  bots.create(a);
  const created = await chat('每周一十点提醒我核对任务', {
    action: 'create',
    name: '核对',
    instruction: '核对任务',
    mode: 'due',
    schedule: { kind: 'weekly', day: 1, time: '10:00' },
  });
  const p = plans.list(a)[0];
  assert.ok(p, created.text);
  assert.deepEqual(created.planIds, [p.id]);
  assert.deepEqual((await chat('我有哪些计划？', { action: 'list' })).planIds, [p.id]);
  await chat('改到周五16点', {
    action: 'edit',
    id: p.id,
    version: p.version,
    schedule: { kind: 'weekly', time: '16:00', day: 5 },
  });
  const edit = plans.detail(p.id).plan;
  assert.equal(edit.version, 2);
  assert.equal(edit.schedule.kind, 'weekly');
  await chat('先暂停', { action: 'pause', id: p.id, version: 2 });
  assert.equal(plans.list()[0].status, 'paused');
  plans.mutate({ ...draft, id: randomUUID(), name: '核对' }, a);
  assert.match((await chat('恢复核对', { action: 'resume', id: p.id, version: 3 })).text, /同名/);
  assert.equal(plans.detail(p.id).plan.status, 'paused');
});

test('在途轮次保留原始配置，暂停和重复唤醒不打断、不重派', async (t) => {
  const { plans, clock, calls, draft } = fixture(t);
  const p = plans.mutate({ ...draft, id: randomUUID() });
  clock.now = p.next!;
  const work = plans.tick();
  const active = plans.detail(p.id).plan;
  assert.throws(() => plans.mutate({ ...active, action: 'run' }), /尚未结束/);
  const pause = plans.mutate({ ...active, action: 'pause' });
  plans.mutate({ ...pause, action: 'edit', instruction: '新的工作要求' });
  await Promise.all([plans.tick(), work]);
  const result = plans.detail(p.id);
  assert.equal(result.plan.status, 'paused');
  assert.equal(result.runs[0].state, 'success');
  assert.equal(result.runs[0].plan.instruction, draft.instruction);
  assert.equal(calls.length, 1);
});

test('可编辑样本只暴露全局或本助手的可用性，提交后发出变化通知',t=>{
  let count=0;
  const {plans,draft,a,b,bots}=fixture(t,()=>count++);
  bots.create(a);
  bots.create(b);
  assert.equal(plans.hasEditable(a),false);
  const plan=plans.mutate({...draft,id:randomUUID()},a);
  assert.equal(count,1);
  assert.equal(plans.hasEditable(b),false);
  assert.equal(plans.hasEditable(a),true);
  const paused=plans.mutate({...plan,action:'pause'},a);
  assert.equal(plans.hasEditable(a),true);
  plans.mutate({...paused,action:'end',confirm:true},a);
  assert.equal(plans.hasEditable(a),false);
  assert.equal(count,3);
  plans.mutate({...draft,id:randomUUID()});
  assert.equal(plans.hasEditable(b),true);
});

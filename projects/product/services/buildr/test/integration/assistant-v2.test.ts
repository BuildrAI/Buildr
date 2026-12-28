import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createAssistant } from '../../src/modules/workbench/application/assistant.ts';
import { createDevelopmentWorkbench } from '../../src/modules/workbench/application/development-workbench.ts';
import { botInstances } from '../../src/modules/workbench/application/bot-instances.ts';
import { botInstancesHttp } from '../../src/modules/workbench/interfaces/bot-instances.ts';

function setup(t: TestContext) {
  const root = mkdtempSync(path.join(tmpdir(), 'bot-v2-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const build = (where: () => string) => {
    const goals = createDevelopmentWorkbench(where);
    return { goals, assistant: createAssistant(where, goals, () => [], async () => { throw Error('offline'); }) };
  };
  const reopen = () => botInstances(() => root, build);
  return { root, v1: build(() => root), bots: reopen(), reopen };
}
const message = (text: string, id = randomUUID()) => ({ id, text, mode: 'chat' as const, scopes: [], assistant: { model: 'a::m', identity: 'identity' } });

test('V2 实例、原助手和重启后的消息及工作台不串用', t => {
  const { bots, reopen, v1, root } = setup(t);
  const a = randomUUID(), b = randomUUID(), id = randomUUID();
  assert.throws(() => bots.open(a));
  assert.throws(() => bots.create('../'));
  bots.create(a); bots.create(b); bots.create(a);
  const link = randomUUID();
  symlinkSync(root, path.join(root, 'agent-bot-v2', link), 'dir');
  assert.throws(() => bots.open(link));
  assert.deepEqual(bots.list(), [a, b].sort());
  const goal = bots.open(a).goals.create({ title: '独立目标', expected: '只在 A 展示' });
  for (const [app, text] of [[v1, '原版'], [bots.open(a), '甲'], [bots.open(b), '乙']] as const) app.assistant.accept(message(text, id));
  bots.stop();
  const restored = reopen();
  assert.equal(restored.open(a).goals.read(goal.id).title, '独立目标');
  assert.throws(() => restored.open(b).goals.read(goal.id));
  assert.throws(() => v1.goals.read(goal.id));
  for (const [app, text] of [[v1, '原版'], [restored.open(a), '甲'], [restored.open(b), '乙']] as const) {
    assert.deepEqual(app.assistant.view().messages.map(m => m.text), [text]);
  }
});

test('V2 HTTP 无授权不创建，陌生实例不回退，受理回执只属于原实例', async t => {
  const { bots } = setup(t);
  const api = botInstancesHttp(bots);
  const a = randomUUID(), b = randomUUID(), input = message('测试');
  const call = (suffix: string, body?: unknown, allowed = true) => api.handleTopLevel({
    request: { method: body ? 'POST' : 'GET' }, pathname: '/api/v1/agent-bot-v2/instances' + suffix,
    searchParams: new URLSearchParams({id:input.id}), authorizeRead() {}, authorizeWrite() { if (!allowed) throw Error('拒绝'); }, readJsonBody: async () => body,
  });
  await assert.rejects(call('', {id:a}, false), /拒绝/);
  assert.deepEqual(bots.list(), []);
  await assert.rejects(call(`/${a}/assistant/state`));
  for (const id of [a,b]) await call('', {id});
  assert.equal((await call(`/${a}/assistant/messages`, input))?.status, 202);
  for (const id of [a,b]) assert.deepEqual((await call(`/${id}/assistant/receipt`))?.body, {id:input.id,accepted:id===a});
});

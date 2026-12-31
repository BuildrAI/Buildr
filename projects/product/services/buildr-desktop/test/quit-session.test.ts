import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { randomUUID } from 'node:crypto';
import { stopSessions, offerSessions, type Picker } from '../quit-session.ts';

function fixture(t: TestContext) {
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'buildr-quit-'));
  t.after(() => fs.rmSync(data, { recursive: true, force: true }));
  const backend = { origin: 'http://127.0.0.1:2222', token: 'secret-only' };
  const file = path.join(data, 'quit-sessions.json');
  const run = {
    id: randomUUID(),
    generation: randomUUID(),
    participantId: randomUUID(),
    accepted: true,
    status: 'running',
    tools: [],
    provider: 'codex',
    permissionMode: 'default',
  };
  const view = {
    id: randomUUID(),
    workspaceId: '@default',
    revision: randomUUID(),
    title: 'test-title',
    run,
    requests: [],
    participants: [{ id: run.participantId, connectionId: 'agent' }],
    stopRequest: { id: '', runIds: [run.id] },
  };
  const views = [view];
  const sends: Record<string, string>[] = [];
  const warnings: string[] = [];
  const request: typeof fetch = async (url, init) => {
    assert.equal(new Headers(init?.headers).get('x-buildr-session'), backend.token);
    const base = backend.origin + '/api/v1/app/agent-service/conversations';
    if (url === base + '?limit=100') return Response.json({ conversations: views });
    const target = views.find((v) => String(url).startsWith(base + '/' + v.id));
    assert.ok(target);
    if (url === base + '/' + target.id + '?limit=1') return Response.json(target);
    const body = JSON.parse(String(init?.body));
    if (url === base + '/' + target.id + '/stop-all') {
      const record = fs.readFileSync(file, 'utf8');
      assert.doesNotMatch(record, /secret-only|test-title/);
      assert.equal(
        JSON.parse(record).find((r: { id: string }) => r.id === target.id).stopId,
        body.clientRequestId,
      );
      assert.equal(body.observedScope.targets[0].generation, target.run.generation);
      target.stopRequest.id = body.clientRequestId;
      target.run.status = 'stopped';
      target.revision = randomUUID();
      return Response.json(target);
    }
    assert.equal(url, base + '/' + target.id + '/send');
    assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), []);
    sends.push(body);
    throw Error('response lost');
  };
  return {
    view,
    views,
    run,
    sends,
    warnings,
    file,
    stop: () => stopSessions(data, backend, request),
    offer: (ask: Picker) => offerSessions(data, backend, ask, (msg) => warnings.push(msg), request),
  };
}
test('退出先记录；拒绝后不发送也不再询问', async (t) => {
  const f = fixture(t);
  await f.stop();
  let prompts = 0;
  await f.offer(async () => {
    prompts++;
    return [];
  });
  await f.offer(async () => assert.fail());
  assert.equal(prompts, 1);
  assert.equal(f.sends.length, 0);
});
test('只接续已确认的原轮，提交响应丢失也不重发', async (t) => {
  const f = fixture(t);
  await f.stop();
  await f.offer(async () => [0]);
  await f.offer(async () => assert.fail());
  assert.equal(f.sends.length, 1);
  assert.equal(f.sends[0].continueRunId, f.run.id);
  assert.equal(f.sends[0].expectedRevision, f.view.revision);
  assert.equal(f.sends[0].text, '');
  assert.equal(f.warnings.length, 1);
});
test('代次变化、停止回执不符、未确认停止或未受理不发起接续', async (t) => {
  for (const change of ['generation', 'receipt', 'running', 'unaccepted']) {
    const f = fixture(t);
    await f.stop();
    if (change === 'generation') f.run.generation = randomUUID();
    if (change === 'receipt') f.view.stopRequest.id = randomUUID();
    if (change === 'running') f.run.status = 'running';
    if (change === 'unaccepted') f.run.accepted = false;
    await f.offer(async () => assert.fail());
    assert.equal(f.sends.length, 0);
  }
});
test('正常完成无需写入退出记录', async (t) => {
  const f = fixture(t);
  f.run.status = 'completed';
  await f.stop();
  assert.ok(!fs.existsSync(f.file));
});

test('同名三项只询问一次，选择第一和第三项，失败不重放且汇总提示', async (t) => {
  const f = fixture(t);
  for (let i = 1; i <= 2; i++) {
    const v = structuredClone(f.view);
    v.id = randomUUID();
    v.run.id = randomUUID();
    v.stopRequest.runIds = [v.run.id];
    f.views.push(v);
  }
  await f.stop();
  let prompts = 0;
  await f.offer(async (rows) => {
    prompts++;
    assert.equal(rows.length, 3);
    assert.equal(rows[0].permission, '默认权限');
    return [0, 2, 2, 99];
  });
  await f.offer(async () => assert.fail());
  assert.equal(prompts, 1);
  assert.deepEqual(
    f.sends.map((s) => s.continueRunId),
    [f.run.id, f.views[2].run.id],
  );
  assert.equal(f.warnings.length, 1);
});
test('确认过程中原轮版本或停止回执变化，不发送', async (t) => {
  for (const field of ['revision', 'receipt']) {
    const f = fixture(t);
    await f.stop();
    await f.offer(async () => {
      if (field === 'revision') f.view.revision = randomUUID();
      else f.view.stopRequest.id = randomUUID();
      return [0];
    });
    assert.equal(f.sends.length, 0);
    assert.equal(f.warnings.length, 1);
  }
});

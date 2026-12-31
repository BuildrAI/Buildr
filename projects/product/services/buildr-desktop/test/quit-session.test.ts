import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { randomUUID } from 'node:crypto';
import { stopSessions, offerSessions } from '../quit-session.ts';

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
  const sends: Record<string, string>[] = [];
  const warnings: string[] = [];
  const request: typeof fetch = async (url, init) => {
    assert.equal(new Headers(init?.headers).get('x-buildr-session'), backend.token);
    const base = backend.origin + '/api/v1/app/agent-service/conversations';
    if (url === base + '?limit=100') return Response.json({ conversations: [view] });
    if (url === base + '/' + view.id + '?limit=1') return Response.json(view);
    const body = JSON.parse(String(init?.body));
    if (url === base + '/' + view.id + '/stop-all') {
      const record = fs.readFileSync(file, 'utf8');
      assert.doesNotMatch(record, /secret-only|test-title/);
      assert.equal(JSON.parse(record)[0].stopId, body.clientRequestId);
      assert.equal(body.observedScope.targets[0].generation, run.generation);
      view.stopRequest.id = body.clientRequestId;
      run.status = 'stopped';
      view.revision = randomUUID();
      return Response.json(view);
    }
    assert.equal(url, base + '/' + view.id + '/send');
    assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), []);
    sends.push(body);
    throw Error('response lost');
  };
  return {
    view,
    run,
    sends,
    warnings,
    file,
    stop: () => stopSessions(data, backend, request),
    offer: (ask: () => boolean) => offerSessions(data, backend, ask, (msg) => warnings.push(msg), request),
  };
}
test('退出先记录；拒绝后不发送也不再询问', async (t) => {
  const f = fixture(t);
  await f.stop();
  let prompts = 0;
  await f.offer(() => {
    prompts++;
    return false;
  });
  await f.offer(() => assert.fail());
  assert.equal(prompts, 1);
  assert.equal(f.sends.length, 0);
});
test('只接续已确认的原轮，提交响应丢失也不重发', async (t) => {
  const f = fixture(t);
  await f.stop();
  await f.offer(() => true);
  await f.offer(() => assert.fail());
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
    await f.offer(() => assert.fail());
    assert.equal(f.sends.length, 0);
  }
});
test('正常完成无需写入退出记录', async (t) => {
  const f = fixture(t);
  f.run.status = 'completed';
  await f.stop();
  assert.ok(!fs.existsSync(f.file));
});

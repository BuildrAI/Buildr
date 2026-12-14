import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { openTeamRunStore } from '../../src/modules/task/persistence/team-run-store.ts';
import { createTeamRunApplication } from '../../src/modules/task/application/team-run-application.ts';
import { openPilotAccounts } from '../../src/modules/task/persistence/pilot-accounts.ts';
import { executeNextTeamRun } from '../../src/modules/task/application/team-run-worker.ts';
import { createCloudPilotHttp } from '../../src/modules/task/interfaces/http/cloud-pilot-http.ts';

const request = {
  runId: 'run-1',
  workspaceId: 'workspace',
  projectId: 'project',
  taskId: 'task',
  repositoryId: 'repo',
  baseCommit: 'a'.repeat(40),
  taskRevision: 'task-revision-1',
  requestedBy: 'maintainer',
};
const result = { status: 'completed', candidateCommit: 'b'.repeat(40), summary: '验证通过' } as const;

function temporaryDirectory(t: TestContext, prefix: string) {
  const directory = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  const handles: { close(): void }[] = [];
  // Windows cannot delete an open SQLite file. Close all connections before removing the directory.
  t.after(() => {
    for (const handle of handles.reverse()) handle.close();
    rmSync(directory, { recursive: true, force: true });
  });
  return { directory, handles };
}

function fixture(t: TestContext) {
  const { directory, handles } = temporaryDirectory(t, 'buildr-team-run-');
  return { file: join(directory, 'team.sqlite'), handles };
}

test('an accepted run survives the submitter process and publishes a result to another reader', (t) => {
  const { file } = fixture(t);
  const moduleUrl = new URL('../../src/modules/task/persistence/team-run-store.ts', import.meta.url);
  const execute = (source: string) => {
    execFileSync(process.execPath, ['--input-type=module', '-e', `
      import assert from 'node:assert/strict';
      import { openTeamRunStore } from ${JSON.stringify(moduleUrl.href)};
      const store = openTeamRunStore(${JSON.stringify(file)});
      const request = ${JSON.stringify(request)};
      try { ${source} } finally { store.close(); }
    `]);
  };

  execute("assert.equal(store.enqueue(request).status, 'accepted');");

  execute(`
    const { executeNextTeamRun } = await import(${JSON.stringify(new URL('../../src/modules/task/application/team-run-worker.ts', import.meta.url).href)});
    const finished = await executeNextTeamRun(store, request, async (run, signal) => {
      assert.equal(run.status, 'running');
      assert.equal(run.attempt, 1);
      assert.equal(signal.aborted, false);
      assert.equal(store.claimNext(request), undefined);
      return ${JSON.stringify(result)};
    });
    assert.equal(finished.status, 'recorded');
    assert.equal(finished.run?.status, 'completed');
  `);

  execute(`
    assert.equal(store.readLatest(request)?.candidateCommit, ${JSON.stringify(result.candidateCommit)});
    assert.equal(store.read({...request, projectId: 'another-project'}, request.runId), undefined);
  `);
});

test('enqueue is idempotent and permits only one outstanding run for the same task', (t) => {
  const store = openTeamRunStore(fixture(t).file);
  try {
    const accepted = store.enqueue(request);
    assert.equal(accepted.status, 'accepted');
    assert.deepEqual(store.enqueue(request), accepted);
    assert.equal(store.enqueue({ ...request, requestedBy: 'another-user' }).status, 'conflict');
    assert.equal(store.enqueue({ ...request, runId: 'different-run', projectId: 'other-project' }).status, 'conflict');
    assert.equal(store.claimNext({ ...request, projectId: 'other-project' }), undefined);
    assert.throws(() => store.enqueue({ ...request, baseCommit: 'main' }), /完整的 Git 提交哈希/);
  } finally {
    store.close();
  }
});

test('lost lease needs explicit recovery and fences late reports from an older attempt', (t) => {
  let time = 0;
  const store = openTeamRunStore(fixture(t).file, { now: () => time, leaseMs: 100 });
  try {
    store.enqueue(request);
    const initial = store.claimNext(request);
    assert.ok(initial);
    const first = initial.lease;
    assert.equal(store.renew({ ...first, token: 'wrong-token' }), false);
    assert.equal(store.finish({ ...first, token: 'wrong-token' }, result), undefined);
    time = 80;
    assert.equal(store.renew(first), true);
    time = 100;
    assert.equal(store.observeExpired(), 0);
    time = 180;
    assert.equal(store.renew(first), false);
    assert.equal(store.finish(first, result), undefined);
    assert.equal(store.observeExpired(), 1);
    assert.equal(store.read(request, request.runId)?.status, 'recovery_required');
    assert.equal(store.claimNext(request), undefined);
    assert.equal(store.retry(request, { ...first, attempt: first.attempt + 1 }), undefined);
    assert.equal(store.retry({ ...request, projectId: 'another-project' }, first), undefined);
    assert.equal(store.retry(request, first)?.status, 'queued');
    const claimed = store.claimNext(request);
    assert.ok(claimed);
    const second = claimed.lease;
    assert.equal(second.attempt, first.attempt + 1);
    assert.equal(store.finish(first, result), undefined);
    assert.equal(store.finish(second, result)?.status, 'completed');
    assert.equal(store.retry(request, first), undefined);
  } finally {
    store.close();
  }
});

test('members can inspect, while only the current owner can start or recover', async (t) => {
  const { file, handles } = fixture(t);
  const store = openTeamRunStore(file);
  handles.push(store);
  const member = 'colleague';
  let taskRevision = request.taskRevision;
  let repositoryAvailable = false;
  const application = createTeamRunApplication(store, {
    authenticate(token) {
      return [request.requestedBy, member].includes(token) ? { id: token, username: token } : undefined;
    },
    taskRole(scope, accountId) {
      if (scope.projectId !== request.projectId) return undefined;
      return accountId === request.requestedBy ? 'owner' : 'member';
    },
  }, {
    async taskRevision() { return taskRevision; },
    async allowedRepositoryCommit() { return repositoryAvailable; },
  });
  const start = {
    runId: request.runId,
    repositoryId: request.repositoryId,
    baseCommit: request.baseCommit,
    expectedTaskRevision: request.taskRevision,
  };

  await assert.rejects(application.inspect('outsider', request), { code: 'team_task_access_denied' });
  await assert.rejects(application.start(member, request, start), { code: 'team_task_access_denied' });
  assert.deepEqual(await application.start(request.requestedBy, request, start), { status: 'repository_commit_unavailable' });
  repositoryAvailable = true;
  taskRevision = 'changed';
  assert.deepEqual(await application.start(request.requestedBy, request, start), { status: 'task_changed' });
  taskRevision = request.taskRevision;
  assert.equal((await application.start(request.requestedBy, request, start)).status, 'accepted');
  assert.equal((await application.inspect(member, request))?.runId, request.runId);
  await assert.rejects(application.inspect(member, { ...request, projectId: 'other' }), { code: 'team_task_access_denied' });
  await assert.rejects(application.retry(member, request, { runId: request.runId, attempt: 1 }), { code: 'team_task_access_denied' });
});

test('pilot account passwords are verified and server sessions expire or can be revoked', async (t) => {
  const { file, handles } = fixture(t);
  let time = 1_000;
  const accounts = openPilotAccounts(file, () => time);
  handles.push(accounts);
  const password = 'test-fixture-credential';
  assert.equal(await accounts.login('reviewer', password), undefined);
  const account = await accounts.provision('Reviewer', password);
  assert.ok(account);
  assert.equal(accounts.assignTaskOwner(request, account.id), false);
  assert.equal(accounts.grantProjectMembership(request, account.id), true);
  assert.equal(accounts.taskRole(request, account.id), 'member');
  assert.equal(accounts.assignTaskOwner(request, account.id), true);
  assert.equal(accounts.taskRole(request, account.id), 'owner');
  assert.equal(accounts.taskRole({ ...request, taskId: 'other-task' }, account.id), 'member');
  assert.equal(accounts.taskRole({ ...request, projectId: 'other-project' }, account.id), undefined);
  assert.equal(accounts.revokeProjectMembership(request, account.id), true);
  assert.equal(accounts.grantProjectMembership(request, account.id), true);
  assert.equal(accounts.taskRole(request, account.id), 'member');
  assert.equal(await accounts.login('reviewer', 'wrong-password'), undefined);
  const session = await accounts.login('REVIEWER', password);
  assert.ok(session);
  const anotherHost = openPilotAccounts(file, () => time);
  handles.push(anotherHost);
  assert.deepEqual(anotherHost.authenticate(session.token), account);
  const runs = openTeamRunStore(join(file, '..', 'runs.sqlite'));
  handles.push(runs);
  const app = createTeamRunApplication(runs, anotherHost, {
    async taskRevision() { return request.taskRevision; },
    async allowedRepositoryCommit() { return true; },
  });
  const start = { ...request, expectedTaskRevision: request.taskRevision };
  await assert.rejects(app.start(session.token, request, start), { code: 'team_task_access_denied' });
  accounts.assignTaskOwner(request, account.id);
  assert.equal((await app.start(session.token, request, start)).status, 'accepted');
  assert.equal((await app.inspect(session.token, request))?.requestedBy, account.id);
  anotherHost.logout(session.token);
  await assert.rejects(app.inspect(session.token, request), { code: 'team_task_access_denied' });
  assert.equal(accounts.authenticate(session.token), undefined);

  const expiring = await accounts.login('reviewer', password);
  assert.ok(expiring);
  time = expiring.expiresAt;
  assert.equal(accounts.authenticate(expiring.token), undefined);
  const revoked = await accounts.login('reviewer', password);
  assert.ok(revoked);
  assert.equal(anotherHost.disable(account.id), true);
  assert.equal(accounts.authenticate(revoked.token), undefined);
  assert.equal(await accounts.login('reviewer', password), undefined);
});

test('the worker does not accept a result confirmed after expiry or re-run it without its owner', async (t) => {
  let time = 0;
  const { file, handles } = fixture(t);
  const store = openTeamRunStore(file, { now: () => time, leaseMs: 10 });
  handles.push(store);
  store.enqueue(request);
  const first = await executeNextTeamRun(store, request, async () => {
    time = 11;
    return result;
  });
  assert.deepEqual(first, { status: 'unconfirmed', runId: request.runId });
  const second = await executeNextTeamRun(store, request, async () => assert.fail('recovery was not authorized'));
  assert.deepEqual(second, { status: 'idle' });
  assert.equal(store.readLatest(request)?.status, 'recovery_required');
});

test('the opt-in task route issues a scoped cookie and admits only the authenticated owner', async (t) => {
  const { directory: dir, handles } = temporaryDirectory(t, 'buildr-team-http-');
  const filename = join(dir, 'config.json');
  writeFileSync(filename, JSON.stringify({ ...request, root: dir }), { mode: 0o600 });
  const accounts = openPilotAccounts(join(dir, 'accounts.sqlite'));
  handles.push(accounts);
  const password = 'test-fixture-credential';
  const owner = await accounts.provision('test-owner', password);
  assert.ok(owner);
  accounts.grantProjectMembership(request, owner.id);
  accounts.assignTaskOwner(request, owner.id);
  const route = createCloudPilotHttp(() => ({
    recordDigest: request.taskRevision,
    record: { status: 'active', scope: { projects: [request.projectId] } },
  }), filename);
  const scopePath = '/tasks/' + request.taskId + '/team-pilot';
  const input = { revision: request.taskRevision, requestId: '5cc4b864-7ed2-4fd2-a31e-132313023261' };

  let browserCookie = '';
  let captured = '';
  let allowWrite = true;
  const invoke = (suffix = '', method = 'GET', body = {}) => route.handle({
    request: { method, headers: { cookie: browserCookie } } as Parameters<typeof route.handle>[0]['request'],
    suffix: scopePath + suffix,
    workspaceId: request.workspaceId,
    root: dir,
    authorizeRead() {},
    authorizeWrite() { if (!allowWrite) throw new Error('untrusted origin'); },
    async readBody() { return body; },
    respond: { setCookie(value) { captured = value; } },
  });
  assert.deepEqual(await invoke(), { status: 200, body: { enabled: true, signedIn: false } });
  assert.equal((await invoke('/runs', 'POST', input))?.status, 401);
  allowWrite = false;
  await assert.rejects(invoke('/login', 'POST', { username: owner.username, password }), /untrusted origin/);
  allowWrite = true;
  assert.deepEqual(await invoke('/login', 'POST', { username: owner.username, password }),
    { status: 200, body: { signedIn: true } });
  assert.match(captured, /; HttpOnly; SameSite=Strict; Secure;/);
  assert.ok(captured.includes('/workspaces/' + request.workspaceId + scopePath + ';'));
  browserCookie = captured.split(';')[0]!;
  assert.equal((await invoke('/runs', 'POST', input))?.status, 202);
  assert.equal((await invoke('/runs', 'POST', input))?.status, 202);
  assert.equal((await invoke('/logout', 'POST'))?.status, 200);
  assert.deepEqual(await invoke(), { status: 200, body: { enabled: true, signedIn: false } });
});

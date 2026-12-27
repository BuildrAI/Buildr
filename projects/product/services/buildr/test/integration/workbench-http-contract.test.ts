import assert from 'node:assert/strict';
import path from 'node:path';
import os from 'node:os';
import fs from 'node:fs';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import test, { after } from 'node:test';
import { createRuntime } from '../helpers/runtime-harness.ts';
import { runCliInProcess, runCliJsonInProcess } from '../helpers/in-process-cli.ts';
import { createLocalWorkspaceServer } from '../../src/web/http/server.ts';
import { INSTANCE_SCHEMA } from '../../src/web/infrastructure/instance-runtime.ts';
import { resolveWebProfile } from '../../src/modules/installation/contracts/web-profile.ts';
import { readCurrentProductIdentity } from '../../src/modules/installation/module.ts';
import { cleanupLocalTaskLifecycleSystemContext } from '../helpers/task-lifecycle-system-context.ts';
import { taskRecordFixture } from '../helpers/task-record-system-fixture.ts';
import { WORKBENCH_HTTP_SCHEMAS, WORKBENCH_HTTP_VALIDATORS } from '../../src/modules/workbench/interfaces/http/workbench-http-schema.ts';
import { checkWorkbenchDto } from '../../tools/codegen/contracts/workbench-dto.ts';
import { createDevelopmentWorkbench } from '../../src/modules/workbench/application/development-workbench.ts';
import { taskDraftUnsupported } from '../../src/modules/workbench/infrastructure/cindy-workbench.ts';
import { developmentWorkbenchHttp } from '../../src/modules/workbench/interfaces/development-workbench.ts';

after(() => cleanupLocalTaskLifecycleSystemContext());
function schema(name: string, input: unknown) { const result = WORKBENCH_HTTP_VALIDATORS.validate(WORKBENCH_HTTP_SCHEMAS[name].$id, input); assert.equal(result.valid, true, JSON.stringify(result.errors)); }

test('工作台 CLI 只读取得同实例引用和 focus 链接，并拒绝错误任务或服务来源', async (t) => {
  const { base, root } = taskRecordFixture(t, 'development-workbench-reference');
  const defaultData = path.join(base, 'default-app-data');
  const isolatedData = path.join(base, 'isolated-app-data');
  const command = 'development-workbench';
  const options = (dataRoot: string) => ({ env: { BUILDR_APP_DATA_DIR: dataRoot } });
  const cli = (dataRoot: string, ...args: string[]) => runCliJsonInProcess([command, ...args], 0, options(dataRoot));
  async function rejected(dataRoot: string, code: string, ...args: string[]) {
    const failure = await runCliInProcess([command, ...args, '--json'], 1, options(dataRoot));
    assert.equal(failure.stdout, '');
    assert.ok(failure.stderr.startsWith(`[${code}]`), failure.stderr);
  }
  const help = await runCliInProcess(['help', command], 0, options(defaultData));
  assert.match(help.stdout, /reference <id> \[--link\]/);
  const expected = '本实例的工作';
  const defaultApp = createDevelopmentWorkbench(() => defaultData);
  const isolatedApp = createDevelopmentWorkbench(() => isolatedData);
  const first = defaultApp.create({ title: '默认实例同号', expected, requestId: 'shared-task' });
  const second = isolatedApp.create({ title: '隔离实例同号', expected, requestId: 'shared-task' });
  const exclusive = isolatedApp.create({ title: '仅在隔离实例', expected });
  assert.equal(first.id, second.id);
  const snapshot = [defaultData, isolatedData].map(dir => [dir, fs.readFileSync(path.join(dir, 'development-workbench.sqlite'))] as const);

  const ref = await cli(defaultData, 'reference', first.id);
  assert.deepEqual(ref, { id: first.id, reference: defaultApp.referenceFor(first.id) });
  assert.deepEqual(await cli(defaultData, 'read', first.id), first);
  assert.deepEqual(await cli(defaultData, 'read', ref.reference), first);
  await rejected(defaultData, 'development_workbench_instance_unavailable', 'reference', first.id, '--link');
  await rejected(defaultData, 'development_workbench_task_missing', 'reference', exclusive.id);
  await rejected(defaultData, 'development_workbench_task_missing', 'reference', exclusive.id, '--link');
  await rejected(defaultData, 'development_workbench_input_invalid', 'reference', 'not-a-task-id');
  await rejected(defaultData, 'development_workbench_input_invalid', 'reference', first.id, '--origin', 'https://example.invalid');
  await rejected(defaultData, 'development_workbench_input_invalid', 'read', 'buildr-workbench://invalid');

  const productIdentity = readCurrentProductIdentity({ includeRuntimeIdentity: false });
  const runtime = createRuntime();
  async function start(dataRoot: string, application: typeof defaultApp) {
    const webProfile = resolveWebProfile(productIdentity, { dataRoot });
    const secret = randomUUID();
    const httpContributions = runtime.__bootstrapContributions('http').map((route: { id: string }) =>
      route.id === 'development-workbench.http' ? developmentWorkbenchHttp(application) : route);
    const server = createLocalWorkspaceServer(runtime, { targetRoot: root, httpContributions, webProfile, productIdentity, instanceSecret: secret });
    t.after(server.shutdown);
    const { url, sessionToken } = await server.ready;
    const record = { schemaVersion: INSTANCE_SCHEMA, pid: process.pid, url, secret, webProfile };
    const recordFile = path.join(dataRoot, 'instance.json');
    fs.writeFileSync(recordFile, JSON.stringify(record));
    const get = (suffix: string, headers: Record<string, string> = { origin: url, 'x-buildr-session': sessionToken }) =>
      fetch(url + '/api/v1/development-workbench' + suffix, { headers });
    const focus = (reference: string) => get('/focus?' + new URLSearchParams({ reference }));
    const panel = (id: string) => get('/tasks/' + id, {origin:url, 'x-buildr-session':sessionToken, 'x-buildr-goal-panel':'1'});
    return { record, recordFile, focus, get, panel };
  }

  const defaultWeb = await start(defaultData, defaultApp);
  const isolatedWeb = await start(isolatedData, isolatedApp);
  const panel = await defaultWeb.panel(first.id);
  assert.deepEqual((await panel.json()).goalActions, {managed:false, settled:true});
  const defaultLink = await cli(defaultData, 'reference', first.id, '--link');
  const isolatedLink = await cli(isolatedData, 'reference', second.id, '--link');
  assert.equal(defaultLink.reference, ref.reference);
  assert.notEqual(defaultLink.reference, isolatedLink.reference);
  for (const [web, link, task, dataRoot] of [
    [defaultWeb, defaultLink, first, defaultData],
    [isolatedWeb, isolatedLink, second, isolatedData],
  ] as const) {
    const href = new URL(link.href);
    assert.equal(href.origin, web.record.url);
    assert.equal(href.pathname, '/development-workbench');
    assert.deepEqual([...href.searchParams], [['focus', link.reference]]);
    assert.equal(link.id, task.id);
    assert.deepEqual(await cli(dataRoot, 'read', href.href), task);
    const detail = await web.get('/tasks/' + task.id);
    assert.equal(detail.status, 200);
    assert.deepEqual(await detail.json(), { ...task, href: link.href });
    assert.equal((await web.get('/tasks/' + task.id, {})).status, 403);
    const response = await web.focus(href.searchParams.get('focus')!);
    assert.equal(response.status, 200);
    const located = await response.json();
    assert.equal(located.id, task.id);
    assert.equal(located.title, task.title);
  }
  assert.equal((await defaultWeb.get('/tasks/' + exclusive.id)).status, 404);
  assert.equal((await cli(isolatedData, 'reference', exclusive.id, '--link')).id, exclusive.id);
  assert.equal((await defaultWeb.focus(isolatedLink.reference)).status, 409);
  assert.equal((await isolatedWeb.focus(defaultLink.reference)).status, 409);
  await rejected(defaultData, 'development_workbench_conflict', 'read', isolatedLink.href);
  await rejected(isolatedData, 'development_workbench_conflict', 'read', defaultLink.reference);

  const rejectInstance = async (record: object) => {
    fs.writeFileSync(defaultWeb.recordFile, JSON.stringify(record));
    await rejected(defaultData, 'development_workbench_instance_unavailable', 'reference', first.id, '--link');
  };
  await rejectInstance(isolatedWeb.record);
  await rejectInstance({ ...isolatedWeb.record, webProfile: defaultWeb.record.webProfile });
  await rejectInstance({ ...defaultWeb.record, secret: randomUUID() });
  await rejectInstance({ ...defaultWeb.record, url: 'https://example.invalid' });

  const redirect = createServer((_request, response) => {
    response.writeHead(307, { location: defaultWeb.record.url + '/api/v1/health' }).end();
  });
  t.after(() => new Promise<void>(resolve => redirect.close(() => resolve())));
  await new Promise<void>(resolve => redirect.listen(0, '127.0.0.1', () => resolve()));
  const address = redirect.address();
  assert.ok(address && typeof address !== 'string');
  await rejectInstance({ ...defaultWeb.record, url: `http://127.0.0.1:${address.port}` });
  assert.deepEqual(await cli(defaultData, 'reference', first.id), ref);
  for (const [dir, before] of snapshot) assert.deepEqual(fs.readFileSync(path.join(dir, 'development-workbench.sqlite')), before);
});

test('工作台HTTP真实读写共享CLI事实并保护会话、输入、事项身份与观察版本', async (t) => {
  const { base, root } = taskRecordFixture(t, 'workbench-http');
  const previous = process.env.BUILDR_APP_DATA_DIR;
  process.env.BUILDR_APP_DATA_DIR = path.join(base, 'http-app-data');
  t.after(() => { if (previous === undefined) delete process.env.BUILDR_APP_DATA_DIR; else process.env.BUILDR_APP_DATA_DIR = previous; });
  const runtime = createRuntime();
  const original = runtime.createTask(root, { taskId: 'http-task', title: '接口验证', intent: '验证工作台的真实协作', status: 'todo', projects: ['demo'], services: [], changes: [] });
  runtime.createTask(root, { taskId: 'work-contexts', title: '与批量入口同名的旧任务', intent: '旧任务路径保持可读', status: 'todo', projects: [], services: [], changes: [] });
  const instance = createLocalWorkspaceServer(runtime, { targetRoot: root });
  t.after(() => new Promise<void>((resolve) => instance.server.close(() => resolve())));
  const { url, initialWorkspaceId, sessionToken } = await instance.ready;
  const prefix = `${url}/api/v1/workspaces/${initialWorkspaceId}`;
  const headers = { origin: url, 'x-buildr-session': sessionToken, 'content-type': 'application/json' };
  const get = async (suffix: string) => { const response = await fetch(prefix + suffix); return { status: response.status, body: await response.json() }; };
  const write = async (suffix: string, method: string, body?: unknown, selectedHeaders: Record<string, string> = headers) => {
    const response = await fetch(prefix + suffix, { method, headers: selectedHeaders, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    return { status: response.status, body: await response.json() };
  };
  const databaseFile = path.join(root, '.buildr/local/workspace.sqlite');
  const beforeRead = fs.readFileSync(databaseFile);
  assert.equal((await get('/workbench?project=missing')).status, 404);
  assert.equal((await get('/workbench?unknown=1')).status, 400);
  for (const endpoint of ['/workbench', '/workbench/preferences', '/tasks/http-task/work-context', '/tasks/work-contexts?ids=http-task']) assert.equal((await get(endpoint)).status, 200);
  assert.deepEqual(fs.readFileSync(databaseFile), beforeRead, '纯读取不得改变工作空间数据库');
  assert.equal((await get('/tasks/work-contexts')).body.record.taskId, 'work-contexts');
  let read = await get('/tasks/http-task/work-context');
  assert.equal(read.status, 200); schema('TaskWorkContextResponse', read.body); assert.equal(read.body.context, null);
  let result = await write('/tasks/http-task/work-context', 'PUT', { expectedContextDigest: 'absent', progress: '已形成方案', nextStep: '等待确认', attention: { kind: 'decision', reason: '确认范围' } }, { 'content-type': 'application/json' });
  assert.equal(result.status, 403);
  assert.equal(runtime.inspectTaskWorkContext(root, 'http-task').context, null);
  result = await write('/tasks/http-task/work-context', 'PUT', { expectedContextDigest: 'absent', progress: '已形成方案', nextStep: '等待确认', forbidden: true });
  assert.equal(result.status, 400); schema('WorkbenchErrorResponse', result.body);
  result = await write('/tasks/http-task/work-context', 'PUT', { expectedContextDigest: 'absent', progress: '已形成方案', nextStep: '等待确认', attention: { kind: 'decision', reason: '确认范围' } });
  assert.equal(result.status, 200); schema('TaskWorkContextResponse', result.body);
  const created = result.body;
  read = await get('/tasks/work-contexts?ids=http-task');
  assert.equal(read.status, 200); schema('TaskWorkContextsResponse', read.body); assert.deepEqual(read.body.items[0], created);
  assert.equal((await get('/tasks/work-contexts?ids=http-task&ids=http-task')).status, 400);
  result = await write('/tasks/http-task/work-context/respond', 'POST', { expectedContextDigest: created.contextDigest, attentionId: 'stale-id', response: '继续' });
  assert.equal(result.status, 409);
  result = await write('/tasks/http-task/work-context/respond', 'POST', { expectedContextDigest: created.contextDigest, attentionId: created.context.attention.id, response: '先实现阅读' });
  assert.equal(result.status, 200); schema('TaskWorkContextResponse', result.body);
  assert.equal(runtime.inspectTaskWorkContext(root, 'http-task').context.attention.response.text, '先实现阅读');
  assert.equal((await write('/tasks/http-task/work-context/respond', 'POST', { expectedContextDigest: created.contextDigest, attentionId: created.context.attention.id, response: '旧版响应' })).status, 409);
  result = await write('/workbench/preferences/planned-task/http-task', 'PUT', {});
  assert.equal(result.status, 200); schema('WorkbenchPreferencesResponse', result.body);
  const beforeDeniedDelete = result.body;
  const deniedDelete = await write('/workbench/preferences/planned-task/http-task', 'DELETE', undefined, {});
  assert.equal(deniedDelete.status, 403);
  assert.deepEqual((await get('/workbench/preferences')).body, beforeDeniedDelete);
  result = await write('/workbench/preferences/planned-task/http-task', 'DELETE');
  assert.equal(result.status, 200); assert.equal(result.body.items.length, 0);
  result = await write('/workbench/visits', 'POST', { key: 'task:http-task', label: '接口验证', href: `/workspaces/${initialWorkspaceId}/tasks/http-task` });
  assert.equal(result.status, 200);
  result = await write('/workbench/preferences/saved-resource/evil', 'PUT', { label: '外部', href: 'https://example.com' });
  assert.equal(result.status, 400);
  read = await get('/workbench'); assert.equal(read.status, 200); schema('WorkbenchResponse', read.body);
  assert.equal(read.body.attention.total, 0);
  assert.equal(runtime.inspectTask(root, 'http-task').recordDigest, original.recordDigest);
  assert.equal((await get('/workbench?root=/etc')).status, 400);
  assert.equal((await get('/workbench?date=2026-02-30')).status, 400); // date 不再被接受
  assert.equal((await get('/workbench?project=demo&project=other')).status, 400);
  assert.deepEqual(await checkWorkbenchDto(), []);
});

test('开发工作台的网页列表在服务端叠加搜索和状态，分页保留同名任务', async (t) => {
  const { base, root } = taskRecordFixture(t, 'development-workbench-http');
  const previous = process.env.BUILDR_APP_DATA_DIR;
  process.env.BUILDR_APP_DATA_DIR = path.join(base, 'http-app-data');
  t.after(() => { if (previous === undefined) delete process.env.BUILDR_APP_DATA_DIR; else process.env.BUILDR_APP_DATA_DIR = previous; });
  const instance = createLocalWorkspaceServer(createRuntime(), { targetRoot: root });
  t.after(() => new Promise<void>((resolve) => instance.server.close(() => resolve())));
  const { url, sessionToken } = await instance.ready;
  const endpoint = `${url}/api/v1/development-workbench/tasks`;
  const headers = { origin: url, 'x-buildr-session': sessionToken, 'content-type': 'application/json' };
  const request = (suffix = '', method = 'GET', body?: unknown) => fetch(endpoint + suffix, {
    method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  async function create(title: string, expected: string, awaitingReview = false): Promise<string> {
    const response = await request('', 'POST', { title, expected, status: 'active' });
    assert.equal(response.status, 201);
    const { id, revision } = await response.json();
    if (awaitingReview) {
      const result = await request('/' + id, 'PATCH', {
        expectedRevision: revision,
        attention: { kind: 'acceptance', reason: '确认材料' },
      });
      assert.equal(result.status, 200);
    }
    return id;
  }
  const buildr = await create('核对退款', 'Buildr 验证入口', true);
  const retail = await create('核对退款', '集鲜正式回执', true);
  const progress = await create('核对退款', '仍在收集材料');
  await create('核对订单', '订单材料', true);

  const combined = new URLSearchParams({ q: '退款', status: 'review', limit: '1' });
  const first = await request('?' + combined);
  assert.equal(first.status, 200);
  const firstPage = await first.json();
  assert.equal(firstPage.tasks.length, 1);
  assert.ok(firstPage.nextCursor);
  combined.set('cursor', firstPage.nextCursor);
  const second = await request('?' + combined);
  assert.equal(second.status, 200);
  const secondPage = await second.json();
  const rows = [...firstPage.tasks, ...secondPage.tasks];
  assert.equal(secondPage.tasks.length, 1);
  assert.deepEqual(new Set(rows.map((task) => task.id)), new Set([buildr, retail]));
  assert.deepEqual(new Set(rows.map((task) => task.expected)), new Set(['Buildr 验证入口', '集鲜正式回执']));
  assert.equal(secondPage.nextCursor, null);
  combined.set('status', 'active');
  assert.equal((await request('?' + combined)).status, 400);
  const byExpected = await request('?' + new URLSearchParams({ q: '集鲜', status: 'review' }));
  assert.equal(byExpected.status, 200);
  assert.deepEqual((await byExpected.json()).tasks.map((task: { id: string }) => task.id), [retail]);
  assert.equal((await request('/' + progress)).status, 200);
  for (const suffix of ['?status=bogus', '?status=active&status=review', '?limit=0x10', '?limit=0', '?limit=101', '?limit=', '?unknown=1', '/' + progress + '?q=退款']) {
    assert.equal((await request(suffix)).status, 400, suffix);
  }
  assert.equal((await request('?status=review', 'POST', { title: '拒绝创建', expected: '应保留原任务' })).status, 400);
  assert.equal((await request('/' + progress + '?limit=1', 'PATCH', { expectedRevision: 1, title: '拒绝更新' })).status, 400);
  const last = await request();
  assert.equal(last.status, 200);
  assert.equal((await last.json()).tasks.length, 4);
  assert.equal((await (await request('/' + progress)).json()).title, '核对退款');
});

test('工作台默认关联使用准确设备的真实标题，离线可手填且显式更名保留', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'workbench-session-identity-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const app = createDevelopmentWorkbench(() => root);
  const task = app.create({ title: '核对关联', expected: '显示真实任务标题' });
  const remote = { sessionId: 'same-id', deviceId: 'desk' };
  let mode = 'online';
  const contribution = developmentWorkbenchHttp(app, async (action, payload) => {
    assert.equal(action, 'sessions');
    assert.deepEqual(payload, { targets: [remote], titleOnly: true });
    if (mode === 'offline') throw new Error('offline');
    return { sessions: [{ ...remote, deviceId: mode === 'mismatch' ? 'other' : 'desk', available: true, title: '远端真实标题' }] };
  });
  const save = (association: object, authorizeWrite = () => {}) => contribution.handleTopLevel({
    request: { method: 'PATCH' }, pathname: '/api/v1/development-workbench/tasks/' + task.id,
    searchParams: new URLSearchParams(), authorizeWrite,
    readJsonBody: async () => ({ expectedRevision: app.read(task.id).revision, addExecutionSession: association }),
  });
  await assert.rejects(() => save(remote, () => { throw new Error('forbidden'); }), /forbidden/);
  mode = 'mismatch';
  await assert.rejects(() => save(remote), { status: 409 });
  assert.equal(app.read(task.id).revision, task.revision);
  mode = 'offline';
  await assert.rejects(() => save(remote), { status: 409 });
  await save({ ...remote, label: '离线备用名称' });
  assert.deepEqual(app.read(task.id).executionSessions, [{ ...remote, label: '离线备用名称' }]);
  mode = 'online';
  await save(remote);
  assert.deepEqual(app.read(task.id).executionSessions, [{ ...remote, label: '远端真实标题' }]);
  await save({ ...remote, label: '显式名称', customLabel: true });
  await save(remote);
  assert.deepEqual(app.read(task.id).executionSessions, [{ ...remote, label: '显式名称', customLabel: true }]);
  await save({ ...remote, label: '离线备用名称', customLabel: false });
  assert.deepEqual(app.read(task.id).executionSessions, [{ ...remote, label: '离线备用名称' }]);
});

test('开发工作台行操作要求真实关联，草稿只提交标题与原数据引用', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'workbench-cindy-actions-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const app = createDevelopmentWorkbench(() => root);
  const registeredFrom = { sessionId: 'registrar', deviceId: 'desk' };
  const source = { title: '核对退款', expected: '内部证据摘要不能泄漏到草稿', registeredFrom, requestId: 'create-refund' };
  const task = app.create(source);
  assert.deepEqual(app.create(source), task);
  assert.throws(() => app.create({ ...source, registeredFrom: { sessionId: 'different' } }), { status: 409 });
  const linked = app.update(task.id, {
    expectedRevision: task.revision, nextStep: '核对进展',
    addExecutionSession: { label: '执行核对', sessionId: 'real-session', deviceId: 'local' },
    addLink: { label: '过往参考', href: 'cindy://session/old-session' },
  });
  const calls: Array<[string, unknown]> = [];
  const contribution = developmentWorkbenchHttp(app, async (action, payload) => {
    calls.push([action, payload]);
    if (action === 'sessions') return { sessions: [{ sessionId: 'real-session', deviceId: 'local', available: true,
      workspaceName: 'Buildr 自举' }] };
    return action === 'open' ? { navigationRequested: true } : { draftReady: true };
  });
  const invoke = (name: 'open' | 'draft', data: object, authorize = () => {}) => contribution.handleTopLevel({
    request: { method: 'POST' }, pathname: `/api/v1/development-workbench/tasks/${task.id}/cindy/${name}`,
    trustedOrigin: 'http://127.0.0.1:45678',
    searchParams: new URLSearchParams(), authorizeWrite: authorize, readJsonBody: async () => data,
  });
  await assert.rejects(() => invoke('open', { sessionId: 'old-session' }), { status: 404 });
  await assert.rejects(() => invoke('open', { sessionId: 'real-session', deviceId: 'other' }), { status: 404 });
  await assert.rejects(() => invoke('draft', { buddyId: 'cindy-default', text: '伪造输入' }), { status: 400 });
  await assert.rejects(() => invoke('draft', { buddyId: 'cindy-default' }, () => { throw new Error('forbidden'); }), /forbidden/);
  assert.deepEqual(calls, []);
  const describe = (id: string, query = '', authorizeRead = () => {}) => contribution.handleTopLevel({
    request: { method: 'GET' }, pathname: `/api/v1/development-workbench/tasks/${id}/cindy/sessions`,
    searchParams: new URLSearchParams(query), authorizeRead,
  });
  await assert.rejects(() => describe(task.id, 'id=old-session'), { status: 400 });
  await assert.rejects(() => describe(task.id, '', () => { throw new Error('forbidden'); }), /forbidden/);
  const unlinked = app.create({ title: '仅参考', expected: '没有执行会话' });
  assert.deepEqual(await describe(unlinked.id), { status: 200, body: { sessions: [] } });
  assert.deepEqual(calls, []);
  assert.deepEqual(await describe(task.id), { status: 200, body: { sessions: [
    { sessionId: 'real-session', deviceId: 'local', available: true, workspaceName: 'Buildr 自举' },
  ] } });
  assert.deepEqual(await invoke('open', { sessionId: 'real-session' }), { status: 200, body: { navigationRequested: true } });
  assert.deepEqual(await invoke('draft', {}), { status: 200, body: { draftReady: true } });
  const reference = app.referenceFor(task.id);
  const href = 'http://127.0.0.1:45678/development-workbench?' + new URLSearchParams({ focus: reference });
  assert.deepEqual(calls, [['sessions', { targets: [{ sessionId: 'real-session', deviceId: 'local' }] }],
    ['open', { sessionId: 'real-session', deviceId: 'local' }],
    ['task-draft', { title: task.title, reference, href, registeredFrom }]]);
  assert.deepEqual(app.read(reference), linked);
  assert.deepEqual(app.read(href), linked);
  const locate = (reference: string) => contribution.handleTopLevel({
    request: { method: 'GET' }, pathname: '/api/v1/development-workbench/focus',
    searchParams: new URLSearchParams({ reference }), authorizeRead: () => {},
  });
  assert.deepEqual((await locate(reference))?.body, app.locate(reference));
  const focused = (query: Record<string, string>) => contribution.handleTopLevel({
    request: { method: 'GET' }, pathname: '/api/v1/development-workbench/focus',
    searchParams: new URLSearchParams(query), authorizeRead: () => {},
  });
  const expected = { task: app.locate(reference), status: 'todo', matchesSearch: true };
  assert.deepEqual((await focused({ reference, status: 'completed', q: '退款' }))?.body, expected);
  assert.deepEqual((await focused({ id: task.id, status: 'completed', q: '退款' }))?.body, expected);
  await assert.rejects(() => focused({ id: task.id, reference, status: 'all' }), { status: 400 });
  await assert.rejects(() => focused({ reference: createDevelopmentWorkbench(() => root + '-other').referenceFor(task.id), status: 'all' }), { status: 409 });
  await assert.rejects(() => locate(createDevelopmentWorkbench(() => root + '-other').referenceFor(task.id)), { status: 409 });
  assert.throws(() => createDevelopmentWorkbench(() => root + '-other').read(reference), { status: 409 });
  assert.equal(app.list().tasks.find(item => item.id === linked.id)?.nextStep, '核对进展');
  const callCount = calls.length;
  const patch = async (input: object) => {
    const response = await contribution.handleTopLevel({
      request: { method: 'PATCH' }, pathname: `/api/v1/development-workbench/tasks/${task.id}`,
      searchParams: new URLSearchParams(), authorizeWrite() {}, readJsonBody: async () => input,
    });
    const stored = app.read(task.id);
    assert.deepEqual(response, { status: 200, body: stored });
    return stored;
  };
  const renamed = await patch({ expectedRevision: linked.revision, addExecutionSession: { sessionId: 'real-session', label: '更正名称' } });
  assert.deepEqual(renamed.executionSessions, [{ sessionId: 'real-session', deviceId: 'local', label: '更正名称' }]);
  const remove = { removeExecutionSession: { sessionId: 'real-session' } };
  await assert.rejects(() => patch({ expectedRevision: linked.revision, ...remove }), { status: 409 });
  const removed = await patch({ expectedRevision: renamed.revision, ...remove });
  assert.equal(removed.executionSessions, undefined);
  assert.deepEqual(removed.links, linked.links);
  assert.deepEqual(await describe(task.id), { status: 200, body: { sessions: [] } });
  await assert.rejects(() => invoke('open', { sessionId: 'real-session' }), { status: 404 });
  assert.equal(calls.length, callCount, '更正与解除只操作 Buildr 关联');
  // Read the authoritative label after the request body arrives. A concurrent rename
  // must refresh the same reference, even if this request used a different port.
  const origin = 'http://127.0.0.1:4458';
  const updatedTitle = '核对退款与到账';
  const refreshed = await contribution.handleTopLevel({
    request: { method: 'POST' }, pathname: `/api/v1/development-workbench/tasks/${task.id}/cindy/draft`,
    trustedOrigin: origin, searchParams: new URLSearchParams(), authorizeWrite: () => {},
    readJsonBody: async () => {
      app.update(task.id, { expectedRevision: removed.revision, title: updatedTitle });
      return { buddyId: 'cindy-default' };
    },
  });
  assert.deepEqual(refreshed?.body, { draftReady: true });
  const refreshedHref = origin + '/development-workbench?' + new URLSearchParams({ focus: reference });
  assert.deepEqual(calls.at(-1), ['task-draft', { buddyId: 'cindy-default', title: updatedTitle, reference, href: refreshedHref, registeredFrom }]);
  assert.equal(app.read(refreshedHref).id, task.id);
});

test('旧 Cindy 桥接只允许为来源未知的旧任务显式选择，已登记的伙伴不会被替换', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'workbench-legacy-draft-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const app = createDevelopmentWorkbench(() => root);
  const historical = app.create({ title: '旧任务', expected: '没有登记者' });
  const known = app.create({ title: '新任务', expected: '有登记者', registeredFrom: { sessionId: 'original' } });
  const buddies = [{ id: 'visible-bot', title: '其他伙伴' }];
  const draftTargets: unknown[] = [];
  const contribution = developmentWorkbenchHttp(app, async (action, input) => {
    if (action === 'task-draft') throw Object.assign(new Error('旧桥接'), { code: taskDraftUnsupported });
    if (action === 'buddies') return { buddies };
    if (action === 'draft') {
      draftTargets.push((input as { buddyId: string }).buddyId);
      return { draftReady: true };
    }
    throw new Error('unexpected');
  });
  const invoke = (id: string, input: object = {}) => contribution.handleTopLevel({
    request: { method: 'POST' }, pathname: `/api/v1/development-workbench/tasks/${id}/cindy/draft`,
    trustedOrigin: 'http://127.0.0.1:45678', searchParams: new URLSearchParams(),
    authorizeWrite() {}, readJsonBody: async () => input,
  });
  await assert.rejects(() => invoke(known.id), { code: taskDraftUnsupported });
  assert.deepEqual((await invoke(historical.id))?.body, { requiresBuddySelection: true, buddies });
  assert.deepEqual(draftTargets, []);
  assert.deepEqual((await invoke(historical.id, { buddyId: 'visible-bot' }))?.body, { draftReady: true });
  assert.deepEqual(draftTargets, ['visible-bot']);
});

test('开发工作台 HTTP 接口支持工作空间筛选、决策类型与带空间参数定位', async (t) => {
  const { base, root } = taskRecordFixture(t, 'development-workbench-http-workspaces');
  const previous = process.env.BUILDR_APP_DATA_DIR;
  process.env.BUILDR_APP_DATA_DIR = path.join(base, 'http-ws-app-data');
  t.after(() => { if (previous === undefined) delete process.env.BUILDR_APP_DATA_DIR; else process.env.BUILDR_APP_DATA_DIR = previous; });
  const wsInfo = JSON.parse(JSON.stringify(createRuntime().inspectWorkspace?.(root) ?? null));
  void wsInfo;
  const instance = createLocalWorkspaceServer(createRuntime(), { targetRoot: root });
  t.after(() => new Promise<void>((resolve) => instance.server.close(() => resolve())));
  const { url, sessionToken } = await instance.ready;
  const endpoint = `${url}/api/v1/development-workbench/tasks`;
  const headers = { origin: url, 'x-buildr-session': sessionToken, 'content-type': 'application/json' };
  const spacesRes = await fetch(`${url}/api/v1/workspaces`, { headers });
  assert.equal(spacesRes.status, 200);
  const wsId = (await spacesRes.json()).workspaces[0].workspace.id as string;

  const created = await fetch(endpoint, {
    method: 'POST',
    headers,
    body: JSON.stringify({ title: '决策路由验证', expected: '验证 HTTP decision 与 workspace', status: 'active', workspaceIds: [wsId] }),
  });
  assert.equal(created.status, 201);
  const task = await created.json();
  assert.deepEqual(task.workspaceIds, [wsId]);

  const decided = await fetch(`${endpoint}/${task.id}`, {
    method: 'PATCH',
    headers,
    body: JSON.stringify({ expectedRevision: task.revision, attention: { kind: 'decision', reason: '选择发布时机' } }),
  });
  assert.equal(decided.status, 200);
  const decisionTask = await decided.json();
  assert.equal(decisionTask.attention.kind, 'decision');

  const listRes = await fetch(`${endpoint}?` + new URLSearchParams({ workspace: wsId, status: 'review' }), { headers });
  assert.equal(listRes.status, 200);
  const listBody = await listRes.json();
  assert.deepEqual(listBody.tasks.map((item: { id: string }) => item.id), [task.id]);
  assert.equal(listBody.facets.attention, 1);
  assert.equal(listBody.facets.workspaces[wsId], 1);

  assert.equal((await fetch(`${endpoint}?workspace=not-a-uuid`, { headers })).status, 400);

  const focusRes = await fetch(`${url}/api/v1/development-workbench/focus?` + new URLSearchParams({
    id: task.id, workspace: 'unassigned', status: 'completed',
  }), { headers });
  assert.equal(focusRes.status, 200);
  const focusBody = await focusRes.json();
  assert.equal(focusBody.workspace, wsId);
  assert.equal(focusBody.matchesWorkspace, false);
  assert.equal(focusBody.status, 'review');
});


test('工作台手动改状态通过 HTTP 与 CLI 共用版本和记录，重开后保留原交付依据', async (t) => {
  const { base, root } = taskRecordFixture(t, 'development-workbench-manual-status');
  const dataRoot = path.join(base, 'manual-status-app-data');
  const previous = process.env.BUILDR_APP_DATA_DIR;
  process.env.BUILDR_APP_DATA_DIR = dataRoot;
  t.after(() => { if (previous === undefined) delete process.env.BUILDR_APP_DATA_DIR; else process.env.BUILDR_APP_DATA_DIR = previous; });
  const runtime = createRuntime();
  const instance = createLocalWorkspaceServer(runtime, { targetRoot: root });
  t.after(instance.shutdown);
  const { url, sessionToken, initialWorkspaceId: workspaceId } = await instance.ready;
  const endpoint = `${url}/api/v1/development-workbench/tasks`;
  const headers = { origin: url, 'x-buildr-session': sessionToken, 'content-type': 'application/json' };
  const request = (suffix = '', method = 'GET', input?: unknown) => fetch(endpoint + suffix, {
    method, headers, ...(input === undefined ? {} : { body: JSON.stringify(input) }),
  });
  const formalTask = runtime.createTask(root, {
    taskId: 'deployment-check', title: '正式部署检查', intent: '记录开发交付',
    status: 'active', projects: ['demo'], services: [], changes: [],
  });
  const materialPath = '.buildr/local/artifacts/deployment.md';
  const documentPath = path.join(root, materialPath);
  const document = '# 隔离部署清单\n';
  fs.mkdirSync(path.dirname(documentPath), { recursive: true });
  fs.writeFileSync(documentPath, document);

  const created = await request('', 'POST', { title: '开发交付', expected: '择时部署并核对', status: 'active', workspaceIds: [workspaceId] });
  assert.equal(created.status, 201);
  const task = await created.json();
  const taskPath = '/' + task.id;
  const statusPath = taskPath + '/status';
  const changeStatus = (expectedRevision: number, status: string, reason?: string) =>
    request(statusPath, 'PATCH', { expectedRevision, status, reason });
  const readyForReview = { expectedRevision: task.revision, status: 'acceptance', reason: '请核对候选成果' };
  const unauthorized = await fetch(endpoint + statusPath, { method: 'PATCH', headers: { origin: url, 'content-type': 'application/json' }, body: JSON.stringify(readyForReview) });
  assert.equal(unauthorized.status, 403);
  assert.equal((await changeStatus(task.revision, 'acceptance')).status, 400);
  assert.equal((await changeStatus(task.revision, 'awaiting-deployment')).status, 400);
  assert.equal((await request(statusPath, 'PATCH', { status: 'acceptance', reason: '缺少版本' })).status, 400);
  assert.equal((await request(statusPath, 'PATCH', { ...readyForReview, title: '越过状态操作范围' })).status, 400);
  const reviewing = await request(statusPath, 'PATCH', readyForReview);
  assert.equal(reviewing.status, 200);
  const review = await reviewing.json();
  assert.equal(review.revision, task.revision + 1);
  assert.equal(review.status, 'active');
  assert.deepEqual(review.attention, { kind: 'acceptance', reason: readyForReview.reason });
  const attached = await request(taskPath, 'PATCH', {
    expectedRevision: review.revision,
    addLink: { href: 'https://example.invalid/qa-revision', label: '候选提交' },
    addMaterial: { workspaceId, path: materialPath, label: '部署清单' },
    addExecutionSession: { sessionId: 'completed-execution', label: '原执行会话' },
    addFormalTask: { workspaceId, taskId: 'deployment-check' },
    progress: '开发完成',
    nextStep: '等待部署窗口',
  });
  assert.equal(attached.status, 200, '普通更新继续维护原任务');
  const closed = await request(taskPath, 'PATCH', {
    expectedRevision: (await attached.json()).revision, status: 'completed', result: { summary: '开发已交付' },
  });
  assert.equal(closed.status, 200, '普通流转仍可完成任务');
  const completed = await closed.json();
  assert.equal(completed.attention, undefined);
  assert.equal((await request(taskPath, 'PATCH', { expectedRevision: completed.revision, status: 'active' })).status, 409);
  assert.equal((await changeStatus(review.revision, 'acceptance', '旧页面的验收要求')).status, 409);

  const reason = '开发已交付，择时部署后按任务资料验收';
  const cli = (...args: string[]) => runCliJsonInProcess(['development-workbench', ...args], 0, { env: { BUILDR_APP_DATA_DIR: dataRoot } });
  const reopened = await cli('change-status', task.id, '--input', JSON.stringify({ expectedRevision: completed.revision, status: 'acceptance', reason }));
  const { revision, updatedAt, ...details } = reopened;
  const { revision: completedRevision, updatedAt: _priorUpdate, ...completedDetails } = completed;
  assert.equal(revision, completedRevision + 1);
  assert.ok(updatedAt);
  assert.deepEqual(details, { ...completedDetails, status: 'active', attention: { kind: 'acceptance', reason } });
  assert.equal(reopened.result.summary, '开发已交付');
  assert.equal(reopened.materials.length, 1);
  assert.equal(reopened.executionSessions.length, 1);
  assert.equal(reopened.formalTasks[0].taskId, 'deployment-check');
  assert.equal(runtime.inspectTask(root, 'deployment-check').recordDigest, formalTask.recordDigest);
  assert.equal(fs.readFileSync(documentPath, 'utf8'), document);

  const detail = await request(taskPath);
  assert.equal(detail.status, 200);
  const { href, ...read } = await detail.json();
  assert.ok(href);
  assert.deepEqual(read, reopened);
  assert.deepEqual(await cli('read', task.id), reopened);
  for (const [status, found] of [['review', true], ['open', true], ['completed', false], ['active', false]] as const) {
    const response = await request('?' + new URLSearchParams({ status, workspace: workspaceId }));
    assert.equal(response.status, 200);
    const { tasks } = await response.json();
    assert.equal(tasks.length, found ? 1 : 0, status);
    if (found) {
      assert.equal(tasks[0].id, task.id);
      assert.equal(tasks[0].revision, reopened.revision);
      assert.deepEqual(tasks[0].attention, reopened.attention);
    }
  }
  const stale = await changeStatus(completed.revision, 'abandoned', '不能覆盖新版');
  assert.equal(stale.status, 409);
  assert.deepEqual(await cli('read', task.id), reopened);
});

test('页面固定偏好在本机配置内跨端口恢复，拒绝旧窗口覆盖及取消后回流', async (t) => {
  const { base, root } = taskRecordFixture(t, 'workbench-page-pins');
  const runtime = createRuntime();
  const dataRoot = path.join(base, 'pins-app-data');
  const development = { profile: 'development', dataRoot };
  async function start(profile = development) {
    const server = createLocalWorkspaceServer(runtime, { targetRoot: root, webProfile: profile });
    t.after(server.shutdown);
    const { url, sessionToken, initialWorkspaceId } = await server.ready;
    const endpoint = (workspaceId: string) => `${url}/api/v1/workspaces/${workspaceId}/workbench/page-pins`;
    const request = async (input?: unknown, options: { noSession?: boolean; workspaceId?: string } = {}) => {
      const response = await fetch(endpoint(options.workspaceId ?? initialWorkspaceId), {
        method: input === undefined ? 'GET' : 'PUT',
        headers: options.noSession ? {} : { origin: url, 'x-buildr-session': sessionToken, 'content-type': 'application/json' },
        ...(input === undefined ? {} : { body: JSON.stringify(input) }),
      });
      return { status: response.status, body: await response.json() };
    };
    return { server, url, request };
  }
  const first = await start();
  const missing = await first.request();
  assert.equal(missing.status, 200);
  schema('WorkbenchPagePinsResponse', missing.body);
  assert.deepEqual(missing.body.items, []);
  assert.equal(missing.body.revision, null);
  assert.equal((await first.request(undefined, { noSession: true })).status, 403);
  const legacy = { expectedRevision: null, items: [{ route: 'services', open: true }, { route: 'projects/demo', open: false, title: '示例' }] };
  assert.equal((await first.request(legacy, { noSession: true })).status, 403);
  for (const items of [
    [{ route: 'https://example.invalid', open: true }],
    [{ route: 'tasks?q=private', open: true }],
    [{ route: 'skills', open: true, search: '?private=true' }],
    [{ route: 'projects/demo', open: true }, { route: 'knowledge/project/demo', open: false }],
  ]) {
    assert.equal((await first.request({ expectedRevision: null, items })).status, 400);
  }
  const initialized = await Promise.all([first.request(legacy), first.request(legacy)]);
  assert.deepEqual(initialized.map(result => result.status).sort(), [200, 409]);
  const saved = (await first.request()).body;
  assert.deepEqual(saved.items, legacy.items);
  const reordered = await first.request({ expectedRevision: saved.revision, items: legacy.items.toReversed() });
  assert.equal(reordered.status, 200);
  assert.deepEqual(reordered.body.items, legacy.items.toReversed());
  await first.server.shutdown();

  const restarted = await start();
  assert.notEqual(restarted.url, first.url);
  assert.deepEqual((await restarted.request()).body, reordered.body);
  const cleared = await restarted.request({ expectedRevision: reordered.body.revision, items: [] });
  assert.equal(cleared.status, 200);
  assert.ok(cleared.body.revision);
  assert.equal((await restarted.request(legacy)).status, 409);
  assert.equal((await restarted.request({ expectedRevision: saved.revision, items: legacy.items })).status, 409);
  assert.deepEqual((await restarted.request()).body, cleared.body);
  assert.equal((await restarted.request(undefined, { workspaceId: randomUUID() })).status, 404);

  const isolated = await start({ profile: 'development', dataRoot: path.join(base, 'isolated-pins-app-data') });
  const released = await start({ profile: 'released', dataRoot });
  assert.deepEqual((await isolated.request()).body, missing.body);
  assert.deepEqual((await released.request()).body, missing.body);
});

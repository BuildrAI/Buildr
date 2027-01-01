import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test, { after, type TestContext } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { createRuntime } from '../helpers/runtime-harness.ts';
import { createPreferencesApplication } from '../../src/modules/workbench/application/preferences-application.ts';
import { createDevelopmentWorkbench } from '../../src/modules/workbench/application/development-workbench.ts';
import { taskRecordFixture, runBuildrJson } from '../helpers/task-record-system-fixture.ts';
import { cleanupLocalTaskLifecycleSystemContext } from '../helpers/task-lifecycle-system-context.ts';
import { applyWorkspaceSqliteMigration, loadWorkspaceSqliteMigrations } from '../../src/infrastructure/sqlite/workspace-sqlite.ts';
import { WORKBENCH_HTTP_VALIDATORS, WORKBENCH_HTTP_SCHEMAS } from '../../src/modules/workbench/interfaces/http/workbench-http-schema.ts';

after(() => cleanupLocalTaskLifecycleSystemContext());
const record = (runtime: any, root: string, taskId: string, status = 'active', projects = ['demo']) => runtime.createTask(root, { taskId, title: taskId, intent: '可接续的真实工作', status, projects, services: [], changes: [] });
const conforms = (name: string, value: any) => { const result = WORKBENCH_HTTP_VALIDATORS.validate(WORKBENCH_HTTP_SCHEMAS[name].$id, value); assert.equal(result.valid, true, JSON.stringify(result.errors)); };

test('工作摘要独立维护、响应可回读、CAS拒绝覆盖且不改变任务四态', (t) => {
  const { root } = taskRecordFixture(t, 'work-context');
  const runtime = createRuntime();
  const task = record(runtime, root, 'context-task');
  assert.equal(runtime.inspectTaskWorkContext(root, 'context-task').context, null);
  let value = runtime.recordTaskWorkContext(root, 'context-task', { expectedContextDigest: 'absent', progress: '已整理方案', nextStep: '确认范围', attention: { kind: 'decision', reason: '需要确认范围' } });
  conforms('TaskWorkContextResponse', value);
  const initial = value;
  assert.equal(runtime.inspectWorkbench(root).attention.total, 1);
  value = runtime.respondTaskWorkContext(root, 'context-task', { expectedContextDigest: value.contextDigest, attentionId: value.context.attention.id, response: '先实现阅读能力' });
  assert.equal(value.context.attention.state, 'resolved');
  assert.equal(runtime.inspectWorkbench(root).attention.total, 0);
  assert.throws(() => runtime.recordTaskWorkContext(root, 'context-task', { expectedContextDigest: initial.contextDigest, progress: '旧摘要', nextStep: '旧下一步' }), (error: any) => error.code === 'task_work_context_conflict');
  assert.throws(() => runtime.respondTaskWorkContext(root, 'context-task', { expectedContextDigest: value.contextDigest, attentionId: initial.context.attention.id, response: '重复答复' }), (error: any) => error.code === 'task_work_context_attention_conflict');
  const response = value.context.attention.response;
  value = runtime.recordTaskWorkContext(root, 'context-task', { expectedContextDigest: value.contextDigest, progress: '已按意见调整', nextStep: '验证阅读路径' });
  assert.deepEqual(value.context.attention.response, response);
  value = runtime.recordTaskWorkContext(root, 'context-task', { expectedContextDigest: value.contextDigest, progress: '已完成阅读路径', nextStep: '查看成果', attention: { kind: 'acceptance', reason: '请查看实际成果' } });
  assert.notEqual(value.context.attention.id, initial.context.attention.id);
  assert.equal(value.context.attention.response, null);
  assert.equal(runtime.inspectTask(root, 'context-task').recordDigest, task.recordDigest);
  assert.equal(runtime.inspectTask(root, 'context-task').record.status, 'active');
  const bulk = runtime.inspectTaskWorkContexts(root, ['context-task', 'context-task']);
  conforms('TaskWorkContextsResponse', bulk);
  assert.equal(bulk.items.length, 1);
  assert.throws(() => runtime.inspectTaskWorkContexts(root, Array(101).fill('context-task')));
});

test('已结束任务不再等待回应，事项记录本身保留可读', (t) => {
  const { root } = taskRecordFixture(t, 'work-context-terminal-attention');
  const runtime = createRuntime();
  const task = record(runtime, root, 'finished-task');
  const pending = runtime.recordTaskWorkContext(root, 'finished-task', { expectedContextDigest: 'absent', progress: '已交付成果', nextStep: '等待决定', attention: { kind: 'decision', reason: '请确认收尾方向' } });
  assert.equal(runtime.inspectWorkbench(root).attention.total, 1);
  runtime.updateTask(root, 'finished-task', { expectedRecordDigest: task.recordDigest, status: 'completed', summary: '已交付' });
  const overview = runtime.inspectWorkbench(root);
  conforms('WorkbenchResponse', overview);
  assert.equal(overview.attention.total, 0);
  assert.equal(overview.attention.items.length, 0);
  const kept = runtime.inspectTaskWorkContext(root, 'finished-task');
  assert.equal(kept.context.attention.state, 'pending');
  assert.equal(kept.contextDigest, pending.contextDigest, '终态只是移出等待清单，不改写事项记录');
  const restored = runtime.updateTask(root, 'finished-task', { expectedRecordDigest: runtime.inspectTask(root, 'finished-task').recordDigest, status: 'active', reason: '补充剩余工作后重新验收' });
  assert.equal(restored.record.status, 'active');
  assert.equal(runtime.inspectWorkbench(root).attention.total, 1);
});

test('检查适用性结论逐项合并替换，终态任务拒绝修改', (t) => {
  const { root } = taskRecordFixture(t, 'work-context-checks');
  const runtime = createRuntime();
  record(runtime, root, 'check-task');
  let value = runtime.recordTaskWorkContext(root, 'check-task', { expectedContextDigest: 'absent', progress: '方案已定', nextStep: '实现', checks: [{ check: 'planning-review', status: 'not-applicable', reason: '沿用既有接口形状，无方案选择' }] });
  conforms('TaskWorkContextResponse', value);
  assert.equal(value.context.checks.length, 1);
  assert.equal(value.context.checks[0].reason, '沿用既有接口形状，无方案选择');
  value = runtime.recordTaskWorkContext(root, 'check-task', { expectedContextDigest: value.contextDigest, progress: '实现中', nextStep: '验证', checks: [{ check: 'verification', status: 'needed', reason: '需要回归受影响测试' }] });
  assert.equal(value.context.checks.length, 2);
  assert.equal(value.context.checks.find((item: any) => item.check === 'planning-review').status, 'not-applicable');
  value = runtime.recordTaskWorkContext(root, 'check-task', { expectedContextDigest: value.contextDigest, progress: '实现完成', nextStep: '验证', checks: [{ check: 'planning-review', status: 'needed', reason: '方案已变化需要复核' }] });
  assert.equal(value.context.checks.length, 2);
  assert.equal(value.context.checks.find((item: any) => item.check === 'planning-review').status, 'needed');
  assert.throws(() => runtime.recordTaskWorkContext(root, 'check-task', { expectedContextDigest: 'absent', progress: 'x', nextStep: 'x', checks: [{ check: 'verification', status: 'done', reason: 'x' }] }), (error: any) => error.code === 'task_work_context_input_invalid');
  const closed = record(runtime, root, 'closed-task');
  runtime.updateTask(root, 'closed-task', { expectedRecordDigest: closed.recordDigest, status: 'completed', summary: '已完成' });
  assert.throws(() => runtime.recordTaskWorkContext(root, 'closed-task', { expectedContextDigest: 'absent', progress: '说明', nextStep: '无', checks: [{ check: 'verification', status: 'not-applicable', reason: '无' }] }), (error: any) => error.code === 'task_work_context_task_terminal');
});

test('终态任务仍可补写进展与下一步，检查结论保持冻结', (t) => {
  const { root } = taskRecordFixture(t, 'work-context-terminal-record');
  const runtime = createRuntime();
  const created = record(runtime, root, 'closed-task');
  const first = runtime.recordTaskWorkContext(root, 'closed-task', { expectedContextDigest: 'absent', progress: '实现完成', nextStep: '验证', checks: [{ check: 'verification', status: 'needed', reason: '需要回归受影响测试' }] });
  runtime.updateTask(root, 'closed-task', { expectedRecordDigest: created.recordDigest, status: 'completed', summary: '已交付' });
  const value = runtime.recordTaskWorkContext(root, 'closed-task', { expectedContextDigest: first.contextDigest, progress: '交付已集成', nextStep: '无待办', stage: 'closeout' });
  conforms('TaskWorkContextResponse', value);
  assert.equal(value.context.progress, '交付已集成');
  assert.equal(value.context.nextStep, '无待办');
  assert.equal(value.context.stage, 'closeout');
  assert.equal(value.context.checks.length, 1);
  assert.equal(value.context.checks[0].status, 'needed');
  const task = runtime.inspectTask(root, 'closed-task');
  assert.equal(task.record.status, 'completed');
  assert.equal(task.record.result.summary, '已交付');
  assert.throws(() => runtime.recordTaskWorkContext(root, 'closed-task', { expectedContextDigest: value.contextDigest, progress: 'x', nextStep: 'y', checks: [{ check: 'verification', status: 'not-applicable', reason: 'z' }] }), (error: any) => error.code === 'task_work_context_task_terminal');
  const kept = runtime.inspectTaskWorkContext(root, 'closed-task');
  assert.equal(kept.context.progress, '交付已集成');
  assert.equal(kept.context.checks[0].status, 'needed');
});

test('逐项偏好幂等与范围隔离，拒绝外部和逃逸链接，最近访问只留30项', (t) => {
  const { root } = taskRecordFixture(t, 'workbench-prefs');
  const other = taskRecordFixture(t, 'workbench-other').root;
  const runtime = createRuntime();
  const task = record(runtime, root, 'planned-task', 'todo');
  const workspaceId = runtime.getWorkspace(root).workspace.id;
  const endpoint = `/workspaces/${workspaceId}`;
  runtime.putWorkbenchPreference(root, 'pinned-task', 'planned-task', {});
  runtime.putWorkbenchPreference(root, 'planned-task', 'planned-task', {});
  runtime.putWorkbenchPreference(root, 'followed-project', 'demo', {});
  const saved = runtime.putWorkbenchPreference(root, 'saved-resource', 'demo', { label: 'Demo', href: `${endpoint}/projects/demo` });
  assert.deepEqual(runtime.putWorkbenchPreference(root, 'saved-resource', 'demo', { label: 'Demo', href: `${endpoint}/projects/demo` }), saved);
  assert.equal(saved.items.length, 4);
  assert.equal(runtime.inspectWorkbenchPreferences(other).items.length, 0);
  for (const href of ['https://example.com', '/etc/passwd', `${endpoint}/../other`, `${endpoint}/%2e%2e/tasks/x`, `${endpoint}/projects/demo?root=/etc`, '/workspaces/123e4567-e89b-42d3-a456-426614174999/projects/demo']) {
    assert.throws(() => runtime.putWorkbenchPreference(root, 'saved-resource', 'bad', { label: 'bad', href }), (error: any) => error.code === 'workbench_resource_forbidden');
  }
  for (let index = 0; index < 35; index += 1) runtime.recordWorkbenchVisit(root, { key: `visit-${index}`, label: `页面 ${index}`, href: `${endpoint}/tasks/planned-task` });
  const recent = runtime.inspectWorkbenchPreferences(root).items.filter((item: any) => item.kind === 'recent-resource');
  assert.equal(recent.length, 30);
  assert.equal(recent[0].key, 'visit-34');
  runtime.removeWorkbenchPreference(root, 'pinned-task', 'planned-task');
  runtime.removeWorkbenchPreference(root, 'pinned-task', 'planned-task');
  assert.equal(runtime.inspectWorkbenchPreferences(root).items.some((item: any) => item.kind === 'planned-task'), true);
  assert.equal(runtime.inspectTask(root, 'planned-task').recordDigest, task.recordDigest);
});

test('文章收藏保留项目身份和旧Product地址，并拒绝越界资源', (t) => {
  const { root } = taskRecordFixture(t, 'workbench-article-refs');
  const runtime = createRuntime();
  const workspaceId = runtime.getWorkspace(root).workspace.id;
  const endpoint = `/workspaces/${workspaceId}`;
  runtime.putWorkbenchPreference(root, 'saved-resource', 'article:shared', { label: '旧文章', href: `${endpoint}/articles/shared` });
  runtime.putWorkbenchPreference(root, 'saved-resource', 'article:demo:shared', { label: '演示项目文章', href: `${endpoint}/articles/demo/shared` });
  runtime.putWorkbenchPreference(root, 'saved-resource', 'article:other:shared', { label: '另一项目文章', href: `${endpoint}/articles/other/shared` });
  const resources = runtime.inspectWorkbenchPreferences(root).items.filter((item: any) => item.kind === 'saved-resource');
  assert.equal(resources.length, 3);
  assert.equal(new Set(resources.map((item: any) => item.href)).size, 3);
  for (const href of [`${endpoint}/articles/demo/shared/edit`, `${endpoint}/articles/demo/%2e%2e`, `${endpoint}/articles/demo/shared?path=/etc`, '/workspaces/another/articles/demo/shared']) {
    assert.throws(() => runtime.putWorkbenchPreference(root, 'saved-resource', 'bad-article', { label: '拒绝', href }), (error: any) => error.code === 'workbench_resource_forbidden');
  }
});

test('首批外置顶和事项按身份查得，跨项目任务不重复', (t) => {
  const { root } = taskRecordFixture(t, 'workbench-overview');
  const runtime = createRuntime();
  record(runtime, root, 'old-important', 'active', ['demo', 'other']);
  record(runtime, root, 'next-important', 'todo');
  for (let index = 0; index < 16; index += 1) record(runtime, root, `newer-${index}`);
  assert.equal(runtime.queryTasks(root, { status: 'active', pageSize: '12' }).tasks.some((item: any) => item.record.taskId === 'old-important'), false);
  runtime.putWorkbenchPreference(root, 'pinned-task', 'old-important');
  runtime.putWorkbenchPreference(root, 'planned-task', 'next-important');
  runtime.recordTaskWorkContext(root, 'old-important', { expectedContextDigest: 'absent', progress: '等待明确判断', nextStep: '处理意见', attention: { kind: 'question', reason: '选择实施范围' } });
  const overview = runtime.inspectWorkbench(root);
  conforms('WorkbenchResponse', overview);
  assert.equal(overview.active.items[0].task.record.taskId, 'old-important');
  assert.equal(overview.active.total, 17);
  assert.equal(overview.active.items.length, 12);
  assert.equal(overview.active.hasMore, true);
  assert.equal(overview.attention.items[0].task.record.taskId, 'old-important');
  assert.equal(overview.planned.items[0].task.record.taskId, 'next-important');
  assert.equal(runtime.inspectWorkbench(root, { project: 'other' }).active.items.filter((item: any) => item.task.record.taskId === 'old-important').length, 1);
  assert.equal(runtime.inspectWorkbench(root, { project: 'other' }).project, 'other');
});

test('工作台的置顶与待处理任务只读取摘要，不扫描长任务正文', (t) => {
  const { root } = taskRecordFixture(t, 'workbench-brief-summary');
  const runtime = createRuntime();
  const created = runtime.createTask(root, { taskId: 'long-brief', title: '长正文任务', intent: '保持工作台轻量', brief: '# 正文\n'.repeat(10_000), projects: ['demo'], services: [], changes: [] });
  runtime.putWorkbenchPreference(root, 'pinned-task', 'long-brief');
  runtime.recordTaskWorkContext(root, 'long-brief', { expectedContextDigest: 'absent', progress: '等待判断', nextStep: '继续处理', attention: { kind: 'question', reason: '确认目标' } });
  const original = DatabaseSync.prototype.prepare;
  const statements: string[] = [];
  let read: any;
  try {
    DatabaseSync.prototype.prepare = function(sql: string) { statements.push(sql); return original.call(this, sql); };
    read = runtime.inspectWorkbench(root);
  } finally { DatabaseSync.prototype.prepare = original; }
  conforms('WorkbenchResponse', read);
  assert.equal(statements.some(sql => /SELECT\s+\*\s+FROM\s+tasks|SELECT[^;]*\b(?:brief|result_history_json)\b[^;]*FROM\s+tasks/iu.test(sql)), false, statements.join('\n'));
  for (const entry of [...read.attention.items, ...read.active.items]) {
    assert.equal('brief' in entry.task.record, false);
    assert.equal(entry.task.recordDigest, created.recordDigest);
  }
});

test('0032旧库只读报告所需迁移且保持零写入，显式准备后偏好可用', (t) => {
  const { root } = taskRecordFixture(t, 'workbench-old-sqlite');
  const file = path.join(root, '.buildr/local/workspace.sqlite');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  for (const migration of loadWorkspaceSqliteMigrations().filter((item: any) => item.version <= 32)) applyWorkspaceSqliteMigration(db, migration);
  db.prepare("INSERT INTO tasks(task_id,title,intent,status,created_at,updated_at) VALUES ('legacy','旧任务','继续已有工作','active',?,?)").run('2026-09-18T12:00:00.000Z', '2026-09-18T12:00:00.000Z');
  db.close();
  const before = fs.readFileSync(file);
  const runtime = createRuntime();
  for (const read of [() => runtime.inspectTask(root, 'legacy'), () => runtime.inspectTaskWorkContext(root, 'legacy'), () => runtime.inspectWorkbench(root)]) {
    assert.throws(read, (error: any) => error.code === 'workspace_store_migration_required');
  }
  assert.deepEqual(fs.readFileSync(file), before);
  const read = new DatabaseSync(file, { readOnly: true });
  assert.equal(read.prepare('SELECT max(version) AS v FROM schema_migrations').get()?.v, 32); read.close();
  runtime.prepareTask(root, 'legacy');
  runtime.putWorkbenchPreference(root, 'pinned-task', 'legacy');
  assert.equal(runtime.inspectWorkbench(root).active.items[0].task.record.taskId, 'legacy');
  const upgraded = new DatabaseSync(file, { readOnly: true });
  assert.equal(upgraded.prepare('SELECT max(version) AS v FROM schema_migrations').get()?.v, loadWorkspaceSqliteMigrations().at(-1).version); upgraded.close();
});

test('命令行与应用读取相同摘要和偏好', (t) => {
  const { root } = taskRecordFixture(t, 'workbench-cli');
  const runtime = createRuntime();
  record(runtime, root, 'cli-task');
  const value = runBuildrJson(['task', 'work-context', 'record', 'cli-task', '--target', root, '--expected-current', 'absent', '--progress', '已整理事实', '--next-step', '确认目标', '--attention-kind', 'decision', '--attention-reason', '请确认目标', '--check', 'planning-review', '--check-status', 'not-applicable', '--check-reason', '沿用既有接口形状']);
  assert.deepEqual(runtime.inspectTaskWorkContext(root, 'cli-task'), value);
  assert.equal(value.context.checks[0].check, 'planning-review');
  assert.equal(value.context.checks[0].status, 'not-applicable');
  const response = runBuildrJson(['task', 'work-context', 'respond', 'cli-task', '--target', root, '--expected-current', value.contextDigest, '--attention', value.context.attention.id, '--response', '按方案继续']);
  assert.equal(response.context.attention.response.text, '按方案继续');
  runBuildrJson(['workbench', 'put', '--target', root, '--kind', 'pinned-task', '--key', 'cli-task']);
  const overview = runBuildrJson(['workbench', 'inspect', '--target', root]);
  conforms('WorkbenchResponse', overview);
  assert.equal(overview.preferences.items[0].key, 'cli-task');
});


test('当前节点允许回到实现，省略保留、明确清除且错误输入不写入', (t) => {
  const { root } = taskRecordFixture(t, 'work-stage');
  const runtime = createRuntime();
  const original = record(runtime, root, 'stage-task');
  let value = runtime.recordTaskWorkContext(root, 'stage-task', { expectedContextDigest: 'absent', progress: '验证发现问题', nextStep: '修复后复验', stage: 'verification' });
  conforms('TaskWorkContextResponse', value);
  value = runtime.recordTaskWorkContext(root, 'stage-task', { expectedContextDigest: value.contextDigest, progress: '正在修复', nextStep: '复审后再验证', stage: 'implementation' });
  assert.equal(value.context.stage, 'implementation');
  value = runtime.recordTaskWorkContext(root, 'stage-task', { expectedContextDigest: value.contextDigest, progress: '修复完成', nextStep: '复审' });
  assert.equal(value.context.stage, 'implementation');
  assert.throws(() => runtime.recordTaskWorkContext(root, 'stage-task', { expectedContextDigest: value.contextDigest, progress: '无效', nextStep: '无效', stage: 'running' }), (error: any) => error.code === 'task_work_context_input_invalid');
  assert.equal(runtime.inspectTaskWorkContext(root, 'stage-task').contextDigest, value.contextDigest);
  value = runtime.recordTaskWorkContext(root, 'stage-task', { expectedContextDigest: value.contextDigest, progress: '无当前节点', nextStep: '继续核对', stage: null });
  assert.equal(value.context.stage, null);
  assert.equal(runtime.inspectTask(root, 'stage-task').recordDigest, original.recordDigest);
});


test('偏好标签批量读取，重复任务身份只查一次且名称不使用过期缓存', t => {
  const {root} = taskRecordFixture(t, 'preference-label-batch');
  const runtime = createRuntime();
  const task = record(runtime, root, 'label-task', 'todo');
  runtime.putWorkbenchPreference(root, 'pinned-task', 'label-task');
  runtime.putWorkbenchPreference(root, 'planned-task', 'label-task');
  runtime.putWorkbenchPreference(root, 'followed-project', 'demo');
  runtime.putWorkbenchPreference(root, 'followed-project', 'other');
  let batchReads = 0, projectReads = 0;
  const preferences = createPreferencesApplication({
    store: runtime,
    tasks: {
      titles: (root, ids) => { batchReads++; assert.deepEqual(ids, ['label-task']); return runtime.readTaskTitles(root, ids); },
      inspect: () => { throw new Error('正常读取偏好不应逐项读取任务详情'); },
    },
    workspace: {get: runtime.getWorkspace, projects: root => {projectReads++; return runtime.readProjectRegistryRecord(root);}},
  });
  const first = preferences.inspectWorkbenchPreferences(root);
  assert.equal(batchReads, 1); assert.equal(projectReads, 1);
  assert.equal(first.items.filter(item => item.key === 'label-task' && item.label === 'label-task').length, 2);
  runtime.updateTask(root, 'label-task', {expectedRecordDigest: task.recordDigest, title: '已更新名称'});
  const second = preferences.inspectWorkbenchPreferences(root);
  assert.equal(batchReads, 2); assert.equal(projectReads, 2);
  assert.equal(second.items.filter(item => item.key === 'label-task' && item.label === '已更新名称').length, 2);
});


test('批量工作摘要保留顺序、空值、去重、任务存在性和损坏诊断', (t) => {
  const { root } = taskRecordFixture(t, 'work-context-batch');
  const runtime = createRuntime();
  record(runtime, root, 'batch-first'); record(runtime, root, 'batch-empty');
  const saved = runtime.recordTaskWorkContext(root, 'batch-first', { expectedContextDigest: 'absent', progress: '已核对', nextStep: '继续验证' });
  const bulk = runtime.inspectTaskWorkContexts(root, ['batch-empty', 'batch-first', 'batch-empty']);
  conforms('TaskWorkContextsResponse', bulk);
  assert.deepEqual(bulk.items.map((item: any) => item.taskId), ['batch-empty', 'batch-first']);
  assert.equal(bulk.items[0].context, null);
  assert.deepEqual(bulk.items[1], saved);
  assert.deepEqual(runtime.inspectTaskWorkContexts(root, []).items, []);
  assert.throws(() => runtime.inspectTaskWorkContexts(root, ['batch-first', 'missing-task']), (error: any) => error.code === 'task_record_not_found');
  const db = new DatabaseSync(path.join(root, '.buildr/local/workspace.sqlite'));
  try { db.prepare('UPDATE task_work_context_current SET context_json = ? WHERE task_id = ?').run('{}', 'batch-first'); }
  finally { db.close(); }
  assert.throws(() => runtime.inspectTaskWorkContexts(root, ['batch-first']), (error: any) => error.code === 'task_work_context_invalid');
});

function developmentWorkbenchFixture(t: TestContext) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'buildr-development-workbench-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return { root, application: createDevelopmentWorkbench(() => root) };
}

test('开发工作台兼容旧 SQLite 的独立身份、版本、状态和证据', (t) => {
  const { root, application } = developmentWorkbenchFixture(t);
  const file = path.join(root, 'development-workbench.sqlite');
  const legacyActive = {
    id: '9c22d2aa-220a-4080-8606-abee46554bd1',
    title: '既有开发检查', expected: '核对旧预览的数据',
    progress: '已记录检查过程', status: 'active', revision: 4,
    links: [{ label: '原开发任务', href: '/workspaces/first/tasks/previous' }],
    updatedAt: '2026-11-30T10:00:00.000Z',
  };
  const legacyCompleted = {
    ...legacyActive, id: '76e75d92-d3b8-41b2-b17f-d88603845d75',
    title: '既有已完成检查', status: 'completed', revision: 7,
    updatedAt: '2026-11-30T10:10:00.000Z',
  };
  const db = new DatabaseSync(file);
  try {
    db.exec('CREATE TABLE workbench_tasks (id TEXT PRIMARY KEY, revision INTEGER NOT NULL, updated_at TEXT NOT NULL, body TEXT NOT NULL)');
    const insert = db.prepare('INSERT INTO workbench_tasks (id, revision, updated_at, body) VALUES (?, ?, ?, ?)');
    for (const task of [legacyActive, legacyCompleted]) insert.run(task.id, task.revision, task.updatedAt, JSON.stringify(task));
  } finally { db.close(); }

  const before = fs.readFileSync(file);
  for (const legacy of [legacyActive, legacyCompleted]) {
    const read = application.read(legacy.id);
    for (const key of ['id', 'title', 'expected', 'progress', 'status', 'revision', 'links', 'updatedAt'] as const) {
      assert.deepEqual(read[key], legacy[key], key);
    }
    const reference = application.readReference(legacy.id);
    assert.equal(reference.id, legacy.id);
    assert.deepEqual(application.read(reference.reference), read);
  }
  assert.deepEqual(application.list({ status: 'completed' }).tasks.map(task => task.id), [legacyCompleted.id]);
  assert.deepEqual(fs.readFileSync(file), before);
  const updated = application.update(legacyActive.id, {
    expectedRevision: legacyActive.revision, nextStep: '继续核对验收',
  });
  assert.equal(updated.revision, legacyActive.revision + 1);
  assert.deepEqual(updated.links, legacyActive.links);
  assert.equal(updated.progress, legacyActive.progress);
  const reopened = createDevelopmentWorkbench(() => root);
  assert.deepEqual(reopened.read(legacyActive.id), JSON.parse(JSON.stringify(updated)));
  assert.equal(reopened.read(legacyCompleted.id).revision, legacyCompleted.revision);
});

test('开发工作台按名称和描述有界查找，重试创建不覆盖同名工作', (t) => {
  const { application } = developmentWorkbenchFixture(t);
  const input = {
    title: '发布检查', expected: '对照内部试用说明',
    requestId: '1d78a90d-fab7-46a7-b59b-687e00bc152c',
  };
  const first = application.create(input);
  assert.equal(first.status, 'todo');
  assert.deepEqual(first.links, []);
  assert.equal(application.create(input).id, first.id);
  assert.throws(() => application.create({ ...input, expected: '另一项检查' }), { code: 'development_workbench_conflict' });
  const second = application.create({ title: input.title, expected: '检查发布材料签收' });
  assert.notEqual(second.id, first.id);

  const byTitle = application.list({ q: '发布检查', status: 'todo', limit: 1 });
  assert.equal(byTitle.tasks.length, 1);
  assert.ok(byTitle.nextCursor);
  const next = application.list({ q: '发布检查', status: 'todo', limit: 1, cursor: byTitle.nextCursor });
  assert.equal(next.tasks.length, 1);
  assert.deepEqual(new Set([...byTitle.tasks, ...next.tasks].map(task => task.id)), new Set([first.id, second.id]));
  assert.ok(!next.nextCursor);
  assert.throws(() => application.list({ status: 'active', cursor: byTitle.nextCursor }), { code: 'development_workbench_input_invalid' });
  assert.throws(() => application.list({ limit: 101 }), { code: 'development_workbench_input_invalid' });
  assert.deepEqual(application.list({ q: '试用说明' }).tasks.map(task => task.id), [first.id]);
  assert.deepEqual(application.list({ q: '材料签收' }).tasks.map(task => task.id), [second.id]);
  assert.deepEqual(application.list({ status: 'active' }).tasks, []);
  assert.equal(application.read(first.id).revision, first.revision);
});

test('开发工作台的验收和终态独立于执行证据，过期版本不可覆盖', (t) => {
  const { root, application } = developmentWorkbenchFixture(t);
  const todo = application.create({ title: '验收跨空间改动', expected: '验证真实工作成果' });
  const active = application.update(todo.id, {
    expectedRevision: todo.revision, status: 'active',
    progress: '开始核对两个空间', nextStep: '读取交付依据',
  });
  assert.equal(active.status, 'active');
  assert.throws(() => application.update(todo.id, { expectedRevision: todo.revision, progress: '另一会话的旧进展' }), { code: 'development_workbench_conflict' });
  assert.deepEqual(application.read(active.id), JSON.parse(JSON.stringify(active)));
  assert.deepEqual(application.list({ status: 'active' }).tasks.map(task => task.id), [active.id]);
  const reviewing = application.update(active.id, {
    expectedRevision: active.revision, progress: '执行会话已结束，仍需判断成果',
    nextStep: '确认两个空间的检查报告',
    attention: { kind: 'acceptance', reason: '核对交付范围' },
  });
  assert.equal(reviewing.status, 'active');
  assert.equal(reviewing.attention?.kind, 'acceptance');
  assert.equal(reviewing.attention?.reason, '核对交付范围');
  assert.equal(reviewing.nextStep, '确认两个空间的检查报告');
  const reviewQueue = application.list({ status: 'review' }).tasks;
  assert.deepEqual(reviewQueue.map(task => task.id), [reviewing.id]);
  assert.equal(reviewQueue[0].attention?.reason, '核对交付范围');
  assert.equal(Object.hasOwn(reviewQueue[0], 'links'), false);
  assert.deepEqual(application.list({ status: 'active' }).tasks, []);
  assert.deepEqual(application.list({ status: 'open' }).tasks.map(task => task.id), [active.id]);
  const links = [
    { label: '已完成的空间任务', href: '/workspaces/first/tasks/complete' },
    { label: '另一空间的验证', href: '/workspaces/second/tasks/check' },
    { label: '已结束的执行会话', href: 'cindy://session/completed-run' },
  ];
  let current = reviewing;
  for (const link of links) current = application.update(current.id, { expectedRevision: current.revision, addLink: link });
  assert.equal(current.status, 'active');
  assert.deepEqual(current.links, links);
  assert.deepEqual(application.update(current.id, { expectedRevision: current.revision, addLink: links[0] }), current);
  assert.equal(application.read(current.id).attention?.reason, '核对交付范围');
  assert.throws(() => application.update(current.id, { expectedRevision: current.revision, status: 'completed' }), { code: 'development_workbench_input_invalid' });
  assert.deepEqual(application.read(current.id), current);
  const completed = application.update(current.id, {
    expectedRevision: current.revision, status: 'completed', result: { summary: '两个空间的交付成果均已核验' },
  });
  assert.equal(completed.status, 'completed');
  assert.equal(completed.result?.summary, '两个空间的交付成果均已核验');
  assert.deepEqual(completed.links, links);
  assert.throws(() => application.update(completed.id, { expectedRevision: completed.revision, status: 'active' }), { code: 'development_workbench_conflict' });

  const canceledTodo = application.create({ title: '另一个待办', expected: '保留取消记录' });
  const canceled = application.update(canceledTodo.id, {
    expectedRevision: canceledTodo.revision, status: 'abandoned', result: { summary: '范围变更，取消这项工作' },
  });
  const reopened = createDevelopmentWorkbench(() => root);
  assert.equal(reopened.read(canceled.id).result?.summary, '范围变更，取消这项工作');
  assert.deepEqual(reopened.list({ status: 'abandoned' }).tasks.map(task => task.id), [canceled.id]);
  assert.deepEqual(reopened.list({ status: 'completed' }).tasks.map(task => task.id), [completed.id]);
  assert.deepEqual(reopened.list({ status: 'review' }).tasks, []);
  assert.deepEqual(reopened.list({ status: 'active' }).tasks, []);
});

test('执行会话按设备与会话身份更正，移除释放名额且重试不改版本', t => {
  const { application } = developmentWorkbenchFixture(t);
  const task = application.create({ title: '会话接续', expected: '保留其他关联' });
  let current = task;
  const update = (change: object) => {
    current = application.update(task.id, { expectedRevision: current.revision, ...change });
    assert.deepEqual(application.read(task.id), current);
  };
  const target = { sessionId: 'first' };
  update({ removeExecutionSession: target });
  assert.equal(current.revision, task.revision);
  update({ addExecutionSession: { ...target, label: '原名称' } });
  update({ addExecutionSession: { ...target, deviceId: 'another', label: '其他设备' } });
  for (let i = 0; i < 10; i++) update({ addExecutionSession: { sessionId: 'other-' + i, label: '其他会话' } });
  const full = current;
  assert.equal(full.executionSessions?.length, 12);
  const replacement = { sessionId: 'correct', label: '新会话' };
  assert.throws(() => update({ addExecutionSession: replacement }), /最多关联 12/);
  const renamed = { ...target, deviceId: 'local', label: '新名称' };
  update({ addExecutionSession: renamed });
  assert.deepEqual(current.executionSessions, [{ ...target, label: '新名称' }, ...full.executionSessions!.slice(1)]);
  const revision = current.revision;
  update({ addExecutionSession: renamed });
  assert.equal(current.revision, revision);
  assert.throws(() => application.update(task.id, { expectedRevision: full.revision, removeExecutionSession: target }), { status: 409 });
  assert.throws(() => update({ removeExecutionSession: { sessionId: '', deviceId: 'local' } }), { status: 400 });
  assert.throws(() => update({ addExecutionSession: renamed, removeExecutionSession: target }), { status: 400 });
  update({ removeExecutionSession: { ...target, deviceId: 'local' } });
  assert.deepEqual(current.executionSessions, full.executionSessions!.slice(1));
  update({ removeExecutionSession: target });
  assert.equal(current.revision, revision + 1);
  update({ addExecutionSession: replacement });
  assert.equal(current.executionSessions?.length, 12);
  assert.deepEqual(current.executionSessions?.at(-1), replacement);
});

test('正式任务关联共用空间与任务身份，反查、纠错及失效不会串联', t => {
  const { root, application: legacy } = developmentWorkbenchFixture(t);
  const task = legacy.create({ title: '已有工作', expected: '往返原记录' });
  const other = legacy.create({ title: '另一项工作', expected: '只关联第二个空间' });
  const a = { workspaceId: 'dfdb6298-621a-4215-b5f7-04173fd167aa', taskId: 'shared-id' };
  const b = { ...a, workspaceId: 'eedfa5a6-4092-4378-a82c-5d5fdeb697b3' };
  const sources = new Map([
    [a.workspaceId, { workspaceName: '甲', title: '同名', status: 'active' as const }],
    [b.workspaceId, { workspaceName: '乙', title: '同名', status: 'completed' as const }],
  ]);
  const app = createDevelopmentWorkbench(() => root, ({workspaceId, taskId}) => {
    const info = sources.get(workspaceId);
    if (!info || taskId !== a.taskId) throw new Error('来源不可访问');
    return info;
  });
  assert.deepEqual(app.read(task.id), task);
  const update = (change: object) => app.update(task.id, { expectedRevision: app.read(task.id).revision, ...change });
  const first = update({ addFormalTask: a });
  assert.equal(update({ addFormalTask: a }).revision, first.revision);
  assert.throws(() => update({ addFormalTask: { ...a, taskId: 'wrong-id' } }), /来源不可访问/);
  assert.throws(() => app.update(task.id, {expectedRevision: task.revision, removeFormalTask: a}), {status: 409});
  const both = update({ addFormalTask: b });
  app.update(other.id, { expectedRevision: other.revision, addFormalTask: b });
  assert.deepEqual(both.formalTasks, [{ ...a, ...sources.get(a.workspaceId) }, { ...b, ...sources.get(b.workspaceId) }]);
  assert.deepEqual(app.related(a).tasks.map(row => row.id), [task.id]);
  assert.deepEqual(new Set(app.related(b).tasks.map(row => row.id)), new Set([task.id, other.id]));
  sources.set(a.workspaceId, {workspaceName: '已改名', title: '新标题', status: 'completed'});
  assert.deepEqual(app.read(task.id).formalTasks?.[0], { ...a, ...sources.get(a.workspaceId) });
  sources.delete(a.workspaceId);
  assert.deepEqual(app.read(task.id).formalTasks?.[0], { ...a, unavailableReason: '来源不可访问' });
  const removed = update({ removeFormalTask: a });
  assert.deepEqual(removed.formalTasks, [{ ...b, ...sources.get(b.workspaceId) }]);
  assert.equal(removed.status, task.status);
  assert.equal(update({ removeFormalTask: a }).revision, removed.revision);
});

test('定位复用列表的状态与完整搜索条件，分页外的目标仍保留原筛选', t => {
  const { application: app } = developmentWorkbenchFixture(t);
  const old = app.create({ title: '需复核', expected: '字'.repeat(240) + '目标', status: 'active' });
  const review = app.update(old.id, { expectedRevision: old.revision, attention: { kind: 'acceptance', reason: '待确认' } });
  app.create({ title: '较新的目标', expected: '字', status: 'active' });
  const ref = { reference: app.referenceFor(old.id) };
  for (const [filter, applied] of [['active', 'review'], ['completed', 'review'], ['open', 'open'], ['all', 'all'], ['review', 'review']]) {
    const result = app.locateInList(ref, { status: filter, q: '目标' });
    assert.equal(result.task.id, old.id);
    assert.equal(result.status, applied);
    assert.equal(result.matchesSearch, true);
    assert.ok(!result.task.expected.includes('目标'));
  }
  const current = app.update(review.id, { expectedRevision: review.revision, status: 'abandoned', result: { summary: '终止' } });
  const canceled = app.locateInList({ id: current.id }, { status: 'open', q: '其他' });
  assert.equal(canceled.status, 'all');
  assert.equal(canceled.matchesSearch, false);
  assert.equal(app.read(old.id).revision, current.revision);
});
test('开发工作台只按当前任务和已登记工作空间关联读取有界资料', t => {
  const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'workbench-material-'));
  t.after(() => fs.rmSync(temporary, { recursive: true, force: true }));
  const directory = fs.realpathSync(temporary);
  const root = path.join(directory, 'workspace');
  const otherRoot = path.join(directory, 'other-workspace');
  const workspaceId = randomUUID();
  const otherWorkspaceId = randomUUID();
  const roots = new Map<string, string>([[workspaceId, root], [otherWorkspaceId, otherRoot]]);
  const app = createDevelopmentWorkbench(() => path.join(directory, 'app'), undefined, id => {
    const resolved = roots.get(id);
    assert.ok(resolved, 'only an explicitly registered workspace can be resolved');
    return resolved;
  });
  const relative = '.buildr/local/artifacts/review/notes.md';
  for (const [workspace, content] of [[root, '# 原始清单'], [otherRoot, '# 另一工作空间']]) {
    fs.mkdirSync(path.dirname(path.join(workspace, relative)), { recursive: true });
    fs.writeFileSync(path.join(workspace, relative), content);
  }
  const task = app.create({ title: '部署检查', expected: '确认部署', status: 'active' });
  const otherTask = app.create({ title: '其他任务', expected: '其他工作空间的检查' });
  const legacy = app.update(task.id, { expectedRevision: task.revision, addLink: { href: 'https://example.org/requirements', label: '原始需求' } });
  assert.equal(legacy.materials, undefined);
  const attachment = { workspaceId, path: relative, label: '部署清单', description: '核对部署步骤' };
  const attached = app.update(task.id, { expectedRevision: legacy.revision, addMaterial: attachment });
  const material = attached.materials![0]!;
  assert.deepEqual(material, { id: material.id, workspaceId, label: attachment.label, description: attachment.description, format: 'markdown' });
  assert.deepEqual(app.readMaterial(task.id, material.id), { ...material, content: '# 原始清单' });
  assert.deepEqual(app.read(task.id).links, legacy.links);
  assert.equal(attached.status, legacy.status);
  assert.ok(app.list().tasks.every(item => !('materials' in item)));
  assert.deepEqual(app.update(task.id, { expectedRevision: attached.revision, addMaterial: attachment }), attached);
  assert.throws(() => app.update(task.id, { expectedRevision: legacy.revision, removeMaterial: material.id }), { code: 'development_workbench_conflict' });

  const other = app.update(otherTask.id, { expectedRevision: otherTask.revision, addMaterial: { ...attachment, workspaceId: otherWorkspaceId } });
  const otherMaterial = other.materials![0]!;
  assert.equal(app.readMaterial(other.id, otherMaterial.id).content, '# 另一工作空间');
  assert.throws(() => app.readMaterial(otherTask.id, material.id), { code: 'development_workbench_material_missing' });
  assert.throws(() => app.readMaterial(task.id, otherMaterial.id), { code: 'development_workbench_material_missing' });

  const createMaterial = (materialPath: string) => app.update(task.id, { expectedRevision: attached.revision, addMaterial: { ...attachment, path: materialPath } });
  const original = path.join(root, relative);
  for (const invalid of [
    original, 'file://' + original, '.buildr/local/artifacts/../../workspace.yml',
    '.buildr/local/artifacts/review/../review/notes.md',
    'docs/notes.md', '.buildr/local/artifacts/.hidden/notes.md',
  ]) {
    assert.throws(() => createMaterial(invalid), { code: 'development_workbench_material_path_forbidden' });
  }
  assert.throws(() => createMaterial('.buildr/local/artifacts/index.html'), { code: 'development_workbench_material_type_forbidden' });
  assert.throws(() => app.update(task.id, { expectedRevision: attached.revision, addLink: { label: '原始文件', href: 'file://' + original } }), { code: 'development_workbench_input_invalid' });

  const artifactRoot = path.join(root, '.buildr/local/artifacts');
  fs.symlinkSync(path.dirname(path.join(otherRoot, relative)), path.join(artifactRoot, 'other'), 'dir');
  assert.throws(() => createMaterial('.buildr/local/artifacts/other/notes.md'), { code: 'development_workbench_material_unreadable' });
  fs.symlinkSync(path.join(otherRoot, relative), path.join(artifactRoot, 'linked.md'), 'file');
  assert.throws(() => createMaterial('.buildr/local/artifacts/linked.md'), { code: 'development_workbench_material_unreadable' });
  fs.writeFileSync(path.join(artifactRoot, 'large.sql'), Buffer.alloc(512 * 1024 + 1));
  fs.writeFileSync(path.join(artifactRoot, 'binary.txt'), Buffer.from([0xff]));
  assert.throws(() => createMaterial('.buildr/local/artifacts/large.sql'), { code: 'development_workbench_material_unreadable' });
  assert.throws(() => createMaterial('.buildr/local/artifacts/binary.txt'), { code: 'development_workbench_material_unreadable' });
  assert.deepEqual(app.read(task.id), attached);

  fs.writeFileSync(original, '# 清单已更新');
  assert.equal(app.readMaterial(task.id, material.id).content, '# 清单已更新');
  fs.unlinkSync(original);
  fs.symlinkSync(path.join(otherRoot, relative), original, 'file');
  assert.throws(() => app.readMaterial(task.id, material.id), { code: 'development_workbench_material_unreadable' });
  fs.unlinkSync(original);
  assert.throws(() => app.readMaterial(task.id, material.id), { code: 'development_workbench_material_missing' });
  assert.deepEqual(app.read(task.id).materials, [material]);
  const edited = app.update(task.id, { expectedRevision: attached.revision, editMaterial: { id: material.id, label: '原始部署清单' } });
  assert.deepEqual(edited.materials, [{ id: material.id, workspaceId, label: '原始部署清单', format: 'markdown' }]);
  fs.writeFileSync(original, '# 原始文件重新就绪');
  const detached = app.update(task.id, { expectedRevision: edited.revision, removeMaterial: material.id });
  assert.equal(detached.materials, undefined);
  assert.deepEqual(detached.links, legacy.links);
  assert.equal(fs.readFileSync(original, 'utf8'), '# 原始文件重新就绪');

  let revision = detached.revision;
  for (const [name, format, content] of [
    ['check.sql', 'sql', 'SELECT 1;'],
    ['handoff.txt', 'text', '等待复核'],
  ]) {
    fs.writeFileSync(path.join(artifactRoot, name), content);
    const result = app.update(task.id, {
      expectedRevision: revision,
      addMaterial: { workspaceId, path: '.buildr/local/artifacts/' + name, label: name },
    });
    const association = result.materials!.find(item => item.label === name)!;
    assert.equal(association.format, format);
    assert.equal(app.readMaterial(task.id, association.id).content, content);
    revision = result.revision;
  }
});

test('工作台多空间归属、老任务严格可证明推导与决策分级筛选分页', (t) => {
  const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'workbench-spaces-'));
  t.after(() => fs.rmSync(temporary, { recursive: true, force: true }));
  const root = fs.realpathSync(temporary);
  const wsBuildr = 'f2f40b71-2382-5906-82bd-76a7927b59f3';
  const wsJixian = '8f91eb98-37a8-5c00-9328-52d97d50ba12';
  const wsCindy = '5caa9bcf-7548-422d-ae36-509e29ddaf6a';
  const unknownWs = '11111111-1111-4111-8111-111111111111';
  const jixianRoot = path.join(root, 'jixian');
  fs.mkdirSync(path.join(jixianRoot, '.buildr/local/artifacts'), { recursive: true });
  fs.writeFileSync(path.join(jixianRoot, '.buildr/local/artifacts/qa.md'), '# QA 清单');

  const app = createDevelopmentWorkbench(
    () => path.join(root, 'app'),
    ({ workspaceId, taskId }) => ({ workspaceName: workspaceId === wsCindy ? 'Cindy' : 'Buildr', title: taskId, status: 'active' }),
    id => {
      assert.equal(id, wsJixian);
      return jixianRoot;
    },
    () => [
      { id: wsBuildr, name: 'Buildr' },
      { id: wsJixian, name: '集鲜' },
      { id: wsCindy, name: 'Cindy' },
    ],
  );

  // 1. 显式多空间、重复去重与未登记拒绝
  const multi = app.create({
    title: '跨空间联调',
    expected: '验证 Buildr 与 Cindy 联动',
    status: 'active',
    workspaceIds: [wsBuildr, wsCindy, wsBuildr],
    requestId: 'multi-req-1',
  });
  assert.deepEqual(multi.workspaceIds, [wsBuildr, wsCindy]);
  assert.deepEqual(multi.workspaces, [
    { id: wsBuildr, name: 'Buildr', source: 'explicit' },
    { id: wsCindy, name: 'Cindy', source: 'explicit' },
  ]);
  assert.equal(app.create({
    title: '跨空间联调',
    expected: '验证 Buildr 与 Cindy 联动',
    status: 'active',
    workspaceIds: [wsBuildr, wsCindy, wsBuildr],
    requestId: 'multi-req-1',
  }).id, multi.id);
  assert.throws(() => app.create({ title: '无效空间', expected: '应拒绝', workspaceIds: [unknownWs] }), { code: 'development_workbench_input_invalid' });

  // 2. 老任务不存 workspaceIds 时，只从正式任务与资料推导，绝不猜标题或混用执行会话
  const dbPath = path.join(root, 'app', 'development-workbench.sqlite');
  const legacyMaterialOnlyId = '496c9fc4-e1ee-89dc-88a0-244d85c68dcc';
  const legacyUnprovableId = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
  const db = new DatabaseSync(dbPath);
  try {
    const insert = db.prepare('INSERT INTO workbench_tasks (id, revision, updated_at, body) VALUES (?, ?, ?, ?)');
    insert.run(legacyMaterialOnlyId, 1, '2026-12-01T08:00:00.000Z', JSON.stringify({
      id: legacyMaterialOnlyId,
      title: 'Cindy 与 Buildr 字样混淆的集鲜 QA 验收',
      expected: '标题提到其他空间也不得误判',
      progress: '',
      status: 'active',
      attention: { kind: 'acceptance', reason: '确认 QA 清单' },
      links: [{ label: 'Buildr 链接', href: `/workspaces/${wsBuildr}/tasks/t1` }],
      executionSessions: [{ label: 'Cindy 会话', sessionId: 'cindy-sess-1' }],
      materials: [{ id: randomUUID(), workspaceId: wsJixian, path: '.buildr/local/artifacts/qa.md', label: 'QA 清单', format: 'markdown' }],
      revision: 1,
      updatedAt: '2026-12-01T08:00:00.000Z',
    }));
    insert.run(legacyUnprovableId, 1, '2026-12-01T09:00:00.000Z', JSON.stringify({
      id: legacyUnprovableId,
      title: 'Buildr 名字在标题中但无实体关联',
      expected: '只能落入未关联',
      progress: '',
      status: 'todo',
      links: [],
      executionSessions: [{ label: '运行会话', sessionId: 'cindy-sess-2' }],
      revision: 1,
      updatedAt: '2026-12-01T09:00:00.000Z',
    }));
  } finally { db.close(); }

  const qaTask = app.read(legacyMaterialOnlyId);
  assert.deepEqual(qaTask.workspaceIds, [wsJixian]);
  assert.deepEqual(qaTask.workspaces, [{ id: wsJixian, name: '集鲜', source: 'derived' }]);
  assert.deepEqual(app.list({ workspace: wsJixian }).tasks.map(item => item.id), [legacyMaterialOnlyId]);
  assert.deepEqual(app.list({ workspace: wsBuildr }).tasks.map(item => item.id), [multi.id]);
  assert.deepEqual(app.list({ workspace: wsCindy }).tasks.map(item => item.id), [multi.id]);
  assert.deepEqual(app.list({ workspace: 'unassigned' }).tasks.map(item => item.id), [legacyUnprovableId]);
  const allList = app.list({ workspace: 'all', status: 'open' });
  assert.equal(allList.tasks.length, 3);
  assert.equal(allList.facets.all, 3);
  assert.equal(allList.facets.unassigned, 1);
  assert.equal(allList.facets.workspaces[wsBuildr], 1);
  assert.equal(allList.facets.workspaces[wsCindy], 1);
  assert.equal(allList.facets.workspaces[wsJixian], 1);
  assert.equal(allList.facets.attention, 1);

  // 3. 决策事项进入需我处理，open 视图置顶且游标分页稳定，普通任务不可误用决策清空
  const deciding = app.update(multi.id, {
    expectedRevision: multi.revision,
    attention: { kind: 'decision', reason: '选择默认缓存策略' },
  });
  assert.equal(deciding.attention?.kind, 'decision');
  assert.equal(app.list({ status: 'review' }).tasks.length, 2);
  const page1 = app.list({ status: 'open', limit: 2 });
  assert.equal(page1.tasks.length, 2);
  assert.ok(page1.tasks.every(item => item.attention));
  assert.ok(page1.nextCursor);
  const page2 = app.list({ status: 'open', limit: 2, cursor: page1.nextCursor! });
  assert.deepEqual(page2.tasks.map(item => item.id), [legacyUnprovableId]);
  assert.equal(page2.nextCursor, null);

  // 提交决策后回到正常进行中并移出需我处理
  const resumed = app.update(deciding.id, { expectedRevision: deciding.revision, attention: null, progress: '已决定使用本地缓存' });
  assert.equal(resumed.status, 'active');
  assert.equal(resumed.attention, undefined);
  assert.deepEqual(app.list({ status: 'review' }).tasks.map(item => item.id), [legacyMaterialOnlyId]);

  // 4. 显式清空 workspaceIds 优先于资料/正式任务推导
  const explicitlyCleared = app.update(legacyMaterialOnlyId, { expectedRevision: qaTask.revision, workspaceIds: [] });
  assert.deepEqual(explicitlyCleared.workspaceIds, []);
  assert.equal(explicitlyCleared.workspaces, undefined);
  assert.deepEqual(app.list({ workspace: 'unassigned' }).tasks.map(item => item.id).sort(), [legacyMaterialOnlyId, legacyUnprovableId].sort());

  // 5. locateInList 带 workspace 返回扩展定位，不带则保持旧字段集
  const legacyShape = app.locateInList({ id: multi.id }, { status: 'completed', q: '联动' });
  assert.equal('workspace' in legacyShape, false);
  const withWorkspace = app.locateInList({ id: multi.id }, { workspace: wsJixian, status: 'completed', q: '联动' });
  assert.equal(withWorkspace.workspace, wsBuildr);
  assert.equal(withWorkspace.matchesWorkspace, false);
  assert.equal(withWorkspace.status, 'live');
  assert.equal(withWorkspace.task.status, 'active');
});

test('目标变化与版本共同提交，仅详情读取历史，旧版本写入不留记录', t => {
  const { application: app, root } = developmentWorkbenchFixture(t);
  const goal = app.create({ title: '预览', expected: '初版' });
  const change = { expectedRevision: goal.revision, expected: '修订版' };
  const updated = app.update(goal.id, change);
  assert.throws(() => app.update(goal.id, change), { code: 'development_workbench_conflict' });
  assert.equal('goalChanges' in app.read(goal.id), false);
  const next = app.update(goal.id, { expectedRevision: updated.revision, progress: '计划预览' });
  const detail = createDevelopmentWorkbench(() => root).readDetail(goal.id);
  assert.equal(detail.goalChanges?.length, 1);
  assert.deepEqual(detail.goalChanges?.[0]?.description, { before: '初版', after: '修订版' });
  app.changeStatus(goal.id, { expectedRevision: next.revision, status: 'completed', reason: '已验证' });
  assert.equal(app.readDetail(goal.id).goalChanges?.at(-1)?.outcome, '已验证');
});

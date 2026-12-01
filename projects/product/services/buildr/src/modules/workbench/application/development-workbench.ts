import { createHash, randomUUID } from 'node:crypto';
import { closeSync, existsSync, mkdirSync, openSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { productDataRoot } from '../../../infrastructure/filesystem/product-data-root.ts';
import { isWorkspaceId } from '../../workspace/domain/workspace.ts';
import { isTaskRecordId, type TaskStatus } from '../../task/domain/task.ts';
import {
  materialError, materialMetadata, materialPath, readWorkMaterial, workbenchMaterialId,
  type ResolveMaterialWorkspace, type StoredWorkMaterial, type WorkMaterial,
} from './development-workbench-material.ts';

export type WorkLink = { label: string; href: string };
export type WorkSession = { label: string; sessionId: string; deviceId?: string };
export type FormalTaskKey = { workspaceId: string; taskId: string };
type FormalTaskInfo = { workspaceName: string; title: string; status: TaskStatus };
type FormalTask = FormalTaskKey & (FormalTaskInfo | { unavailableReason: string });
type ResolveFormalTask = (key: FormalTaskKey) => FormalTaskInfo;

function formalTaskKey(value: unknown): FormalTaskKey {
  const { workspaceId, taskId } = fields(value, ['workspaceId', 'taskId']);
  if (!isWorkspaceId(workspaceId) || typeof taskId !== 'string' || !isTaskRecordId(taskId)) {
    throw workTaskError('请提供已登记工作空间的 UUID 与正式任务编码。');
  }
  return { workspaceId, taskId };
}

export type WorkTask = {
  id: string;
  title: string;
  expected: string;
  progress: string;
  status: TaskStatus;
  nextStep?: string;
  attention?: { kind: 'acceptance'; reason: string };
  result?: { summary: string };
  links: WorkLink[];
  materials?: WorkMaterial[];
  executionSessions?: WorkSession[];
  formalTasks?: FormalTask[];
  revision: number;
  updatedAt: string;
};

export const workTaskId = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
export function workTaskError(message: string, status = 400) {
  const code = status === 404 ? 'development_workbench_task_missing'
    : status === 409 ? 'development_workbench_conflict' : 'development_workbench_input_invalid';
  return Object.assign(new Error(message), { code, status });
}

function fields(value: unknown, allowed: string[]): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).some(key => !allowed.includes(key))) {
    throw workTaskError('工作台任务字段无效。');
  }
  return value as Record<string, unknown>;
}

function text(value: unknown, limit: number, label: string, optional = false): string {
  if (typeof value !== 'string' || value.length > limit || (!optional && !value.trim())) {
    throw workTaskError(label + '无效。');
  }
  return value.trim();
}

function reference(value: unknown): WorkLink {
  const input = fields(value, ['label', 'href']);
  const label = text(input.label, 160, '链接名称');
  const href = text(input.href, 4096, '链接');
  if (/[\\\s\u0000-\u001f\u007f]/u.test(href)) throw workTaskError('链接包含无效字符。');
  if (/^\/(?!\/)/u.test(href)) return { label, href };
  const url = URL.parse(href);
  if (!url || !['https:', 'http:', 'cindy:'].includes(url.protocol) || !url.hostname || url.username || url.password) {
    throw workTaskError('请使用 Buildr 内部路径、HTTP(S) 或 Cindy 会话链接。');
  }
  return { label, href };
}

const cindyIdentity = /^[A-Za-z0-9_.-]{1,256}$/;
const previewName = /^[a-z0-9][a-z0-9-]{0,47}$/;
const workbenchReference = /^buildr-workbench:\/\/([a-f0-9]{32})\/([a-f0-9-]{36})(?:\?preview=([a-z0-9][a-z0-9-]{0,47}))?$/;

function referenceFromLink(value: string) {
  const url = URL.parse(value);
  if (url?.protocol !== 'http:' || url.hostname !== '127.0.0.1' || url.username || url.password
    || url.pathname !== '/development-workbench') return value;
  return url.searchParams.get('focus') ?? value;
}

type SessionTarget = Pick<WorkSession, 'sessionId' | 'deviceId'>;

function sessionTarget(input: Record<string, unknown>): SessionTarget {
  const { sessionId, deviceId } = input;
  if (typeof sessionId !== 'string' || !cindyIdentity.test(sessionId)
    || (deviceId !== undefined && (typeof deviceId !== 'string' || !cindyIdentity.test(deviceId)))) {
    throw workTaskError('执行会话或设备标识无效。');
  }
  return { sessionId, ...(deviceId ? { deviceId } : {}) };
}

function sameSessionTarget(left: SessionTarget, right: SessionTarget): boolean {
  return left.sessionId === right.sessionId && (left.deviceId ?? 'local') === (right.deviceId ?? 'local');
}

function updateExecutionSessions(current: WorkSession[] | undefined, input: Record<string, unknown>) {
  if (input.removeExecutionSession !== undefined) {
    if (input.addExecutionSession !== undefined) throw workTaskError('请分别提交关联和移除操作。');
    const target = sessionTarget(fields(input.removeExecutionSession, ['sessionId', 'deviceId']));
    return current?.filter(item => !sameSessionTarget(item, target));
  }
  if (input.addExecutionSession === undefined) return current;
  const value = fields(input.addExecutionSession, ['label', 'sessionId', 'deviceId']);
  const target = sessionTarget(value);
  const label = text(value.label, 160, '会话名称');
  if (current?.some(item => sameSessionTarget(item, target))) {
    return current.map(item => sameSessionTarget(item, target) ? { ...item, label } : item);
  }
  if ((current?.length ?? 0) >= 12) throw workTaskError('每项工作最多关联 12 个执行会话。');
  return [...(current ?? []), { ...target, label }];
}

function previewStoreRoot() {
  return path.join(productDataRoot({ respectOverride: false }), 'previews');
}

function storeIdentity(root: string) {
  return digest('development-workbench.store', path.resolve(root)).slice(0, 32);
}

function managedPreviewName(root: string) {
  const resolved = path.resolve(root);
  const name = path.basename(resolved);
  return path.dirname(resolved) === previewStoreRoot() && previewName.test(name)
    && existsSync(path.join(resolved, 'preview.json')) ? name : undefined;
}

type StoredWorkTask = Omit<WorkTask, 'formalTasks' | 'materials'> & {
  creationFingerprint?: string;
  formalTaskKeys?: FormalTaskKey[];
  materials?: StoredWorkMaterial[];
};

function decode(row: Record<string, unknown>): StoredWorkTask {
  return JSON.parse(String(row.body)) as StoredWorkTask;
}

function digest(...input: string[]): string {
  return createHash('sha256').update(JSON.stringify(input)).digest('hex');
}

function requestTaskId(requestId: string): string {
  const key = digest('development-workbench.create', requestId);
  return `${key.slice(0, 8)}-${key.slice(8, 12)}-8${key.slice(13, 16)}-8${key.slice(17, 20)}-${key.slice(20, 32)}`;
}

const taskViews = {
  all: '1',
  open: "status IN ('todo','active')",
  todo: "status = 'todo'",
  active: "status = 'active' AND attention IS NULL",
  review: "status = 'active' AND attention = 'acceptance'",
  completed: "status = 'completed'",
  abandoned: "status = 'abandoned'",
};

const taskSearch = "(instr(lower(json_extract(body, '$.title')), ?) > 0 OR instr(lower(json_extract(body, '$.expected')), ?) > 0)";

function listQuery(input: unknown) {
  const value = fields(input, ['status', 'q', 'limit', 'cursor']);
  const status = value.status ?? 'all';
  const limit = value.limit ?? 20;
  const q = value.q === undefined ? '' : text(value.q, 300, '搜索词', true).toLowerCase();
  if (typeof status !== 'string' || !Object.hasOwn(taskViews, status) || typeof limit !== 'number' || !Number.isSafeInteger(limit) || limit < 1 || limit > 100) {
    throw workTaskError('状态筛选或返回数量无效。');
  }
  const filter = status as keyof typeof taskViews;
  let after: { updatedAt: string; id: string } | undefined;
  if (value.cursor !== undefined) {
    try {
      const token = text(value.cursor, 512, '分页位置');
      const [shape, updatedAt, id] = JSON.parse(Buffer.from(token, 'base64url').toString());
      if (shape !== digest(filter, q) || typeof updatedAt !== 'string' || !/^\d{4}-\d{2}-\d{2}T/.test(updatedAt) || typeof id !== 'string' || !workTaskId.test(id)) throw new Error();
      after = { updatedAt, id };
    } catch { throw workTaskError('分页位置与当前查询不匹配。'); }
  }
  return { filter, limit, q, after };
}

function workSummary(task: Omit<WorkTask, 'formalTasks'>) {
  const { id, title, expected, status, attention, revision, updatedAt, nextStep, executionSessions } = task;
  return { id, title, expected: expected.slice(0, 240), status,
    ...(attention ? { attention: { ...attention, reason: attention.reason.slice(0, 240) } } : {}),
    ...(nextStep ? { nextStep: nextStep.slice(0, 240) } : {}),
    ...(executionSessions?.length ? { executionSessions } : {}),
    revision, updatedAt };
}

function applyTransition(current: TaskStatus, next: unknown): TaskStatus {
  if (next === undefined) return current;
  if (next !== 'active' && next !== 'completed' && next !== 'abandoned') throw workTaskError('任务状态变更无效。');
  if ((next === 'active' && (current === 'todo' || current === 'active')) ||
      (next === 'completed' && current === 'active') ||
      (next === 'abandoned' && (current === 'todo' || current === 'active'))) return next;
  throw workTaskError('当前状态不允许该操作，请重新读取任务。', 409);
}

function applyAttention(current: WorkTask['attention'], value: unknown, status: TaskStatus) {
  if (value === undefined) return status === 'active' ? current : undefined;
  if (value === null) return undefined;
  const input = fields(value, ['kind', 'reason']);
  if (status !== 'active' || input.kind !== 'acceptance') throw workTaskError('只有进行中的任务可登记验收事项。');
  return { kind: 'acceptance' as const, reason: text(input.reason, 10000, '验收事项') };
}

export function createDevelopmentWorkbench(dataRoot: () => string, resolveFormalTask: ResolveFormalTask = () => {
  throw workTaskError('无法读取正式任务来源。', 409);
}, resolveMaterialWorkspace: ResolveMaterialWorkspace = () => {
  throw materialError('workspace_unavailable', '资料工作空间当前未登记或不可用。', 404);
}) {
  function publicTask({ creationFingerprint: _request, formalTaskKeys, materials, nextStep, attention, executionSessions, ...stored }: StoredWorkTask, local = true): WorkTask {
    const task = { ...stored, ...(nextStep !== undefined ? { nextStep } : {}),
      ...(attention ? { attention } : {}), ...(executionSessions?.length ? { executionSessions } : {}),
      ...(local && materials?.length ? { materials: materials.map(materialMetadata) } : {}) };
    if (!formalTaskKeys?.length) return task;
    const formalTasks = formalTaskKeys.map(key => {
      try {
        if (!local) throw workTaskError('请在原工作台实例读取正式任务。', 409);
        return { ...key, ...resolveFormalTask(key) };
      } catch (error) {
        return { ...key, unavailableReason: error instanceof Error ? error.message : '无法读取正式任务来源。' };
      }
    });
    return { ...task, formalTasks };
  }

  function related(input: unknown) {
    const key = formalTaskKey(input);
    resolveFormalTask(key);
    const tasks = useDatabase(false, db => db.prepare(`
      SELECT id, json_extract(body, '$.title') AS title, json_extract(body, '$.status') AS status
      FROM workbench_tasks WHERE EXISTS (
        SELECT 1 FROM json_each(body, '$.formalTaskKeys') AS link
        WHERE json_extract(link.value, '$.workspaceId') = ? AND json_extract(link.value, '$.taskId') = ?
      ) ORDER BY updated_at DESC, id
    `).all(key.workspaceId, key.taskId)) ?? [];
    return { tasks };
  }

  function updateFormalTasks(keys: FormalTaskKey[] | undefined, input: Record<string, unknown>) {
    if (input.addFormalTask === undefined && input.removeFormalTask === undefined) return keys;
    if (input.addFormalTask !== undefined && input.removeFormalTask !== undefined) throw workTaskError('请分别提交关联和解除操作。');
    const add = input.addFormalTask !== undefined;
    const key = formalTaskKey(add ? input.addFormalTask : input.removeFormalTask);
    const matches = (item: FormalTaskKey) => item.workspaceId === key.workspaceId && item.taskId === key.taskId;
    if (!add) return keys?.filter(item => !matches(item));
    resolveFormalTask(key);
    if (keys?.some(matches)) return keys;
    return [...(keys ?? []), key];
  }

  function useDatabase<T>(write: boolean, run: (db: DatabaseSync) => T, root = dataRoot()): T | undefined {
    const filename = path.join(root, 'development-workbench.sqlite');
    if (write) {
      mkdirSync(path.dirname(filename), { recursive: true, mode: 0o700 });
      closeSync(openSync(filename, 'a', 0o600));
    } else if (!existsSync(filename)) return undefined;
    const db = new DatabaseSync(filename, { readOnly: !write });
    try {
      db.exec('PRAGMA busy_timeout=5000');
      if (!write && !db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'workbench_tasks'").get()) return undefined;
      if (write) db.exec('CREATE TABLE IF NOT EXISTS workbench_tasks (id TEXT PRIMARY KEY, revision INTEGER NOT NULL, updated_at TEXT NOT NULL, body TEXT NOT NULL)');
      return run(db);
    } finally { db.close(); }
  }

  function readStored(id: string, root = dataRoot()): StoredWorkTask {
    if (!workTaskId.test(id)) throw workTaskError('工作台任务身份无效。');
    const row = useDatabase(false, db => db.prepare('SELECT body FROM workbench_tasks WHERE id = ?').get(id), root);
    if (!row) throw workTaskError('工作台任务不存在。', 404);
    return decode(row);
  }

  function read(id: string): WorkTask {
    const reference = workbenchReference.exec(referenceFromLink(id));
    if (!reference) return publicTask(readStored(id));
    const [, store, taskId, preview] = reference;
    const root = dataRoot();
    if (store === storeIdentity(root)) return publicTask(readStored(taskId, root));
    if (preview) {
      const selected = path.join(previewStoreRoot(), preview);
      if (managedPreviewName(selected) && store === storeIdentity(selected)) {
        return publicTask(readStored(taskId, selected), false);
      }
    }
    throw workTaskError('引用属于不同的工作台数据，请使用原本机应用配置。', 409);
  }

  function readMaterial(taskId: string, materialId: string) {
    if (!workbenchMaterialId.test(materialId)) throw materialError('id_invalid', '工作台资料标识无效。');
    const task = readStored(taskId);
    if (task.id !== taskId) throw workTaskError('工作台任务记录与所请求的身份不一致。', 409);
    const material = task.materials?.find(item => item.id === materialId);
    if (!material) throw materialError('missing', '这项任务没有关联该资料。', 404);
    return readWorkMaterial(material, resolveMaterialWorkspace);
  }

  function materialDisplay(label: unknown, description: unknown) {
    const purpose = description === undefined ? '' : text(description, 240, '资料用途', true);
    return { label: text(label, 160, '资料名称'), ...(purpose ? { description: purpose } : {}) };
  }

  function requireMaterialId(value: unknown): string {
    if (typeof value !== 'string' || !workbenchMaterialId.test(value)) throw materialError('id_invalid', '工作台资料标识无效。');
    return value;
  }

  function updateMaterials(current: StoredWorkMaterial[] | undefined, input: Record<string, unknown>) {
    const operations = [input.addMaterial, input.editMaterial, input.removeMaterial];
    if (operations.filter(value => value !== undefined).length > 1) throw workTaskError('请分别提交资料的关联、编辑和解除。');
    if (input.removeMaterial !== undefined) {
      const id = requireMaterialId(input.removeMaterial);
      return current?.filter(item => item.id !== id);
    }
    if (input.editMaterial !== undefined) {
      const { id, label, description } = fields(input.editMaterial, ['id', 'label', 'description']);
      requireMaterialId(id);
      if (!current?.some(item => item.id === id)) throw materialError('missing', '这项任务没有关联该资料。', 404);
      const display = materialDisplay(label, description);
      return current.map(item => item.id === id ? { ...item, label: display.label, description: display.description } : item);
    }
    if (input.addMaterial === undefined) return current;
    const source = fields(input.addMaterial, ['workspaceId', 'path', 'label', 'description']);
    const { workspaceId, label, description } = source;
    if (!isWorkspaceId(workspaceId)) throw materialError('workspace_invalid', '请提供已登记工作空间的 UUID。');
    const { path, format } = materialPath(source.path);
    const existing = current?.find(item => item.workspaceId === workspaceId && item.path === path);
    if (!existing && (current?.length ?? 0) >= 100) throw workTaskError('每项工作最多关联 100 份本地资料。');
    const next = {
      id: existing?.id ?? randomUUID(), workspaceId, path, ...materialDisplay(label, description), format,
    };
    readWorkMaterial(next, resolveMaterialWorkspace);
    return existing ? current?.map(item => item.id === existing.id ? next : item) : [...(current ?? []), next];
  }

  function referenceFor(id: string, root = dataRoot()) {
    const preview = managedPreviewName(root);
    return `buildr-workbench://${storeIdentity(root)}/${id}${preview ? '?preview=' + preview : ''}`;
  }

  function readReference(id: string) {
    const root = dataRoot();
    if (readStored(id, root).id !== id) throw workTaskError('工作台任务记录与所请求的身份不一致。', 409);
    return { id, reference: referenceFor(id, root) };
  }

  function localReferenceId(reference: string) {
    const id = workbenchReference.exec(reference)?.[2];
    if (!id || !workTaskId.test(id)) throw workTaskError('工作台任务引用无效。');
    if (reference !== referenceFor(id)) throw workTaskError('此链接属于另一个工作台实例。', 409);
    return id;
  }

  function locate(reference: string) {
    return workSummary(readStored(localReferenceId(reference)));
  }

  function locateInList(target: { reference: string } | { id: string }, query: { status: string; q?: string }) {
    const id = 'reference' in target ? localReferenceId(target.reference) : target.id;
    if (!workTaskId.test(id)) throw workTaskError('无法定位工作台任务，任务标识无效。');
    const { filter, q } = listQuery(query);
    const row = useDatabase(false, db => db.prepare(`
      SELECT body, (${taskViews[filter]}) AS matches_status, ${taskSearch} AS matches_search
      FROM (SELECT body, json_extract(body, '$.status') AS status, json_extract(body, '$.attention.kind') AS attention
        FROM workbench_tasks WHERE id = ?)
    `).get(q, q, id));
    if (!row) throw workTaskError('工作台任务不存在。', 404);
    const task = workSummary(decode(row));
    return { task, status: row.matches_status ? filter : task.attention?.kind === 'acceptance' ? 'review' : task.status,
      matchesSearch: Boolean(row.matches_search) };
  }

  function list(input: unknown = {}) {
    const { filter, limit, q, after } = listQuery(input);
    const clauses = [taskViews[filter]];
    const values: SQLInputValue[] = [];
    if (q) {
      clauses.push(taskSearch);
      values.push(q, q);
    }
    if (after) {
      clauses.push('(updated_at < ? OR (updated_at = ? AND id > ?))');
      values.push(after.updatedAt, after.updatedAt, after.id);
    }
    const rows = useDatabase(false, db => db.prepare(`
      SELECT body FROM (
        SELECT id, updated_at, body, json_extract(body, '$.status') AS status,
          json_extract(body, '$.attention.kind') AS attention
        FROM workbench_tasks
      ) WHERE ${clauses.join(' AND ')} ORDER BY updated_at DESC, id LIMIT ?
    `).all(...values, limit + 1).map(decode)) ?? [];
    const tasks = rows.slice(0, limit).map(workSummary);
    const last = tasks.at(-1);
    const nextCursor = last && rows.length > limit
      ? Buffer.from(JSON.stringify([digest(filter, q), last.updatedAt, last.id])).toString('base64url')
      : null;
    return { tasks, nextCursor };
  }

  function create(input: unknown): WorkTask {
    const value = fields(input, ['title', 'expected', 'status', 'requestId']);
    const title = text(value.title, 160, '标题');
    const expected = text(value.expected, 10000, '预期结果');
    const status = value.status ?? 'todo';
    if (status !== 'todo' && status !== 'active') throw workTaskError('新任务状态只能是待办或进行中。');
    const requestId = value.requestId === undefined ? undefined : text(value.requestId, 200, '创建请求身份');
    const task: StoredWorkTask = {
      id: requestId ? requestTaskId(requestId) : randomUUID(), title, expected, status,
      progress: '', links: [], revision: 1, updatedAt: new Date().toISOString(),
      ...(requestId ? { creationFingerprint: digest(requestId, title, expected, status) } : {}),
    };
    const result = useDatabase(true, db => db.prepare(`
      INSERT INTO workbench_tasks (id, revision, updated_at, body) VALUES (?, ?, ?, ?)
      ON CONFLICT(id) DO NOTHING
    `).run(task.id, task.revision, task.updatedAt, JSON.stringify(task)));
    if (!result?.changes) {
      const prior = readStored(task.id);
      if (!requestId || prior.creationFingerprint !== task.creationFingerprint) {
        throw workTaskError('创建请求身份已被使用且内容不同。', 409);
      }
      return publicTask(prior);
    }
    return publicTask(task);
  }

  function update(id: string, input: unknown): WorkTask {
    const value = fields(input, ['expectedRevision', 'title', 'expected', 'progress', 'nextStep', 'attention', 'status', 'result', 'addLink', 'addExecutionSession', 'removeExecutionSession', 'addFormalTask', 'removeFormalTask', 'addMaterial', 'editMaterial', 'removeMaterial']);
    if (!Number.isSafeInteger(value.expectedRevision) || Object.keys(value).length === 1) throw workTaskError('请提供已读版本和本次修改。');
    const current = readStored(id);
    if (value.expectedRevision !== current.revision) throw workTaskError('任务已变化，请重新读取。', 409);
    const status = applyTransition(current.status, value.status);
    const closing = value.status === 'completed' || value.status === 'abandoned';
    if (!closing && value.result !== undefined) throw workTaskError('只有完成或取消时可记录结论。');
    const resultSummary = closing ? text(fields(value.result, ['summary']).summary, 10000, '完成结论或取消原因') : undefined;
    const attention = applyAttention(current.attention, value.attention, status);
    let links = current.links;
    if (value.addLink !== undefined) {
      const link = reference(value.addLink);
      if (!links.some(item => item.href === link.href && item.label === link.label)) {
        if (links.length >= 100) throw workTaskError('每项工作最多保留 100 个参考链接。');
        links = [...links, link];
      }
    }
    const executionSessions = updateExecutionSessions(current.executionSessions, value);
    const task: StoredWorkTask = {
      ...current,
      title: value.title === undefined ? current.title : text(value.title, 160, '标题'),
      expected: value.expected === undefined ? current.expected : text(value.expected, 10000, '预期结果'),
      progress: value.progress === undefined ? current.progress : text(value.progress, 10000, '进展', true),
      nextStep: value.nextStep === undefined ? current.nextStep : text(value.nextStep, 10000, '下一步', true),
      status, attention, links, executionSessions,
      formalTaskKeys: updateFormalTasks(current.formalTaskKeys, value),
      materials: updateMaterials(current.materials, value),
      ...(resultSummary ? { result: { summary: resultSummary } } : {}),
    };
    if (JSON.stringify(task) === JSON.stringify(current)) return publicTask(current);
    task.revision += 1;
    task.updatedAt = new Date().toISOString();
    const result = useDatabase(true, db => db.prepare('UPDATE workbench_tasks SET revision = ?, updated_at = ?, body = ? WHERE id = ? AND revision = ?')
      .run(task.revision, task.updatedAt, JSON.stringify(task), id, current.revision));
    if (!result?.changes) throw workTaskError('任务已变化，请重新读取。', 409);
    return publicTask(task);
  }

  return { create, read, readMaterial, list, update, referenceFor, readReference, locate, locateInList, related };
}

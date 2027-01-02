import { reviewSignals } from './review-signals.ts';
import { desktopEvidence } from './assistant-desktop-evidence.ts';
import { readVerifiedReadonlyBytes } from '../../../infrastructure/filesystem/verified-readonly-file.ts';
import { goalDelivery, type ReadCommits } from './goal-delivery.ts';
import type { DeliveryPlan, DeliveryFact } from '../domain/goal-delivery.ts';
import { baseRequirements, progressionBoundary, progressionStore } from './assistant-progression.ts';
import { assistantStore } from '../persistence/assistant-store.ts';
import { createHash, randomUUID } from 'node:crypto';
import { closeSync, existsSync, mkdirSync, openSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { productDataRoot } from '../../../infrastructure/filesystem/product-data-root.ts';
import { isWorkspaceId } from '../../workspace/domain/workspace.ts';
import { isTaskRecordId, type TaskStatus } from '../../task/domain/task.ts';
import {
  materialError, materialMetadata, materialPath, readWorkMaterial, workbenchMaterialId,
  type ResolveMaterialWorkspace, type StoredWorkMaterial, type WorkMaterial,
} from './development-workbench-material.ts';

export type WorkLink = { label: string; href: string };
export type WorkSessionTarget = { sessionId: string; deviceId?: string };
export type WorkSession = WorkSessionTarget & { label: string; customLabel?: true };
export type FormalTaskKey = { workspaceId: string; taskId: string };
type FormalTaskInfo = { workspaceName: string; title: string; status: TaskStatus };
type FormalTask = FormalTaskKey & (FormalTaskInfo | { unavailableReason: string });
type ResolveFormalTask = (key: FormalTaskKey) => FormalTaskInfo;
export type WorkAttentionKind = 'acceptance' | 'decision';
export type WorkAttention = { kind: WorkAttentionKind; reason: string };
export type WorkTaskWorkspace = { id: string; name: string; source: 'explicit' | 'derived' };
export type WorkspaceDescriptor = { id: string; name: string };
export type ListWorkspaces = () => WorkspaceDescriptor[];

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
  progressMessage?: string;
  status: TaskStatus;
  nextStep?: string;
  attention?: WorkAttention;
  delivery?: 'ready' | 'idle' | 'keep';
  deliveryFact?: DeliveryFact;
  deliveryPlan?: DeliveryPlan;
  result?: { summary: string };
  links: WorkLink[];
  materials?: WorkMaterial[];
  executionSessions?: WorkSession[];
  registeredFrom?: WorkSessionTarget;
  formalTasks?: FormalTask[];
  workspaceIds?: string[];
  workspaces?: WorkTaskWorkspace[];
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
function workbenchRegistrar(value: unknown): WorkSessionTarget {
  const { sessionId, deviceId } = fields(value, ['sessionId', 'deviceId']);
  if (typeof sessionId !== 'string' || !cindyIdentity.test(sessionId)
    || (deviceId !== undefined && (typeof deviceId !== 'string' || !cindyIdentity.test(deviceId)))) {
    throw workTaskError('请提供登记任务的 Cindy 伙伴会话身份。');
  }
  return { sessionId, ...(typeof deviceId === 'string' ? { deviceId } : {}) };
}

const previewName = /^[a-z0-9][a-z0-9-]{0,47}$/;
const workbenchReference = /^buildr-workbench:\/\/([a-f0-9]{32})\/([a-f0-9-]{36})(?:\?preview=([a-z0-9][a-z0-9-]{0,47}))?$/;

function referenceFromLink(value: string) {
  const url = URL.parse(value);
  if (url?.protocol !== 'http:' || url.hostname !== '127.0.0.1' || url.username || url.password
    || url.pathname !== '/development-workbench') return value;
  return url.searchParams.get('focus') ?? value;
}

type SessionTarget = Pick<WorkSession, 'sessionId' | 'deviceId'>;

export function sessionTarget(input: Record<string, unknown>): SessionTarget {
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
  const value = fields(input.addExecutionSession, ['label', 'sessionId', 'deviceId', 'customLabel']);
  const target = sessionTarget(value);
  const label = text(value.label, 160, '会话名称');
  if (value.customLabel !== undefined && typeof value.customLabel !== 'boolean') throw workTaskError('显示名设置无效。');
  const existing = current?.find(item => sameSessionTarget(item, target));
  // Old CLI callers can still rename the link without changing its naming mode.
  const customLabel = value.customLabel ?? existing?.customLabel;
  if (current && existing) {
    const link = { ...existing, label };
    if (customLabel) link.customLabel = true;
    else delete link.customLabel;
    return current.map(item => item === existing ? link : item);
  }
  if ((current?.length ?? 0) >= 12) throw workTaskError('每项工作最多关联 12 个执行会话。');
  return [...(current ?? []), { ...target, label, ...(customLabel ? { customLabel: true as const } : {}) }];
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

type GoalChange = { revision: number; at: string; description?: { before: string; after: string };
  deliveryPlan?: DeliveryPlan; deliveryFact?: DeliveryFact; delivery?: WorkTask['delivery']; stage?: TaskStatus; outcome?: string; attention?: WorkAttention; response?: string };

type StoredWorkTask = Omit<WorkTask, 'formalTasks' | 'materials' | 'workspaces'> & {
  goalChanges?: GoalChange[];
  releaseSync?: {revision:number; from:number; jobs:{id:string; version:number; run?:string; request:string}[]};
  // Old records without a baseline cannot prove that earlier edits were progress only.
  progressBase?: number;
  linkReviewBase?: number;
  manualDecision?: true;
  creationFingerprint?: string;
  formalTaskKeys?: FormalTaskKey[];
  materials?: StoredWorkMaterial[];
  workspaceIds?: string[];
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

type TaskView = 'ready' | 'live' | 'delivered' | 'closed' | 'all' | 'open' | 'todo' | 'active' | 'review' | 'completed' | 'abandoned';
const taskViews: Record<TaskView, true> = {
  all: true,
  open: true,
  live: true,
  ready: true,
  delivered: true,
  todo: true,
  active: true,
  review: true,
  closed: true,
  completed: true,
  abandoned: true,
};

function matchesStatusView(task: StoredWorkTask, view: TaskView): boolean {
  switch (view) {
    case 'all': return true;
    case 'live': return !task.delivery && (task.status === 'todo' || task.status === 'active');
    case 'ready': return task.status === 'active' && task.delivery === 'ready';
    case 'delivered': return task.status === 'active' && (task.delivery === 'idle' || task.delivery === 'keep');
    case 'open': return task.status === 'todo' || task.status === 'active';
    case 'todo': return task.status === 'todo';
    case 'active': return task.status === 'active' && !task.attention && !task.delivery;
    case 'review': return task.status === 'active' && (task.attention?.kind === 'acceptance' || task.attention?.kind === 'decision');
    case 'closed': return task.status === 'completed';
    case 'completed': return task.status === 'completed';
    case 'abandoned': return task.status === 'abandoned';
  }
}

function matchesSearchQuery(task: StoredWorkTask, q: string): boolean {
  if (!q) return true;
  return task.title.toLowerCase().includes(q) || task.expected.toLowerCase().includes(q);
}

function matchesWorkspaceFilter(effectiveIds: string[], workspace: string): boolean {
  if (workspace === 'all') return true;
  if (workspace === 'unassigned') return effectiveIds.length === 0;
  return effectiveIds.includes(workspace);
}

function priorityRank(task: StoredWorkTask, filter: TaskView): number {
  return (filter === 'open' || filter === 'live') && task.attention ? 0 : 1;
}

function compareTaskRows(a: { rank: number; task: StoredWorkTask }, b: { rank: number; task: StoredWorkTask }): number {
  if (a.rank !== b.rank) return a.rank - b.rank;
  if (a.task.updatedAt !== b.task.updatedAt) return a.task.updatedAt > b.task.updatedAt ? -1 : 1;
  return a.task.id < b.task.id ? -1 : a.task.id > b.task.id ? 1 : 0;
}

function listQuery(input: unknown) {
  const value = fields(input, ['workspace', 'status', 'q', 'limit', 'cursor']);
  const workspace = value.workspace ?? 'all';
  const status = value.status ?? 'all';
  const limit = value.limit ?? 20;
  const q = value.q === undefined ? '' : text(value.q, 300, '搜索词', true).toLowerCase();
  if (typeof workspace !== 'string' || (workspace !== 'all' && workspace !== 'unassigned' && !isWorkspaceId(workspace))) {
    throw workTaskError('工作空间筛选无效。');
  }
  if (typeof status !== 'string' || !Object.hasOwn(taskViews, status) || typeof limit !== 'number' || !Number.isSafeInteger(limit) || limit < 1 || limit > 100) {
    throw workTaskError('状态筛选或返回数量无效。');
  }
  const filter = status as TaskView;
  let after: { rank: number; updatedAt: string; id: string } | undefined;
  if (value.cursor !== undefined) {
    try {
      const token = text(value.cursor, 512, '分页位置');
      const [shape, rank, updatedAt, id] = JSON.parse(Buffer.from(token, 'base64url').toString());
      if (shape !== digest(filter, workspace, q)
        || (rank !== 0 && rank !== 1)
        || typeof updatedAt !== 'string' || !/^\d{4}-\d{2}-\d{2}T/.test(updatedAt)
        || typeof id !== 'string' || !workTaskId.test(id)) throw new Error();
      after = { rank, updatedAt, id };
    } catch { throw workTaskError('分页位置与当前查询不匹配。'); }
  }
  return { workspace, filter, limit, q, after };
}

function deriveProvenWorkspaceIds(stored: StoredWorkTask): { ids: string[]; explicit: boolean } {
  if (Array.isArray(stored.workspaceIds)) {
    const unique: string[] = [];
    for (const id of stored.workspaceIds) {
      if (isWorkspaceId(id) && !unique.includes(id)) unique.push(id);
    }
    return { ids: unique, explicit: true };
  }
  // Legacy tasks without stored workspaceIds derive ownership strictly from persistent
  // formal task keys and material workspace links, never from title text or execution sessions.
  const unique: string[] = [];
  for (const link of stored.formalTaskKeys ?? []) {
    if (isWorkspaceId(link.workspaceId) && !unique.includes(link.workspaceId)) unique.push(link.workspaceId);
  }
  for (const material of stored.materials ?? []) {
    if (isWorkspaceId(material.workspaceId) && !unique.includes(material.workspaceId)) unique.push(material.workspaceId);
  }
  return { ids: unique, explicit: false };
}

function buildWorkspacesProjection(
  stored: StoredWorkTask,
  knownNames: Map<string, string>,
  formalTasks?: FormalTask[],
): { workspaceIds: string[]; explicit: boolean; workspaces: WorkTaskWorkspace[] } {
  const { ids, explicit } = deriveProvenWorkspaceIds(stored);
  const source: WorkTaskWorkspace['source'] = explicit ? 'explicit' : 'derived';
  const workspaces = ids.map(id => {
    const formalMatch = formalTasks?.find(item => item.workspaceId === id && 'workspaceName' in item);
    const formalName = formalMatch && 'workspaceName' in formalMatch ? formalMatch.workspaceName : undefined;
    return { id, name: knownNames.get(id) ?? formalName ?? id.slice(0, 8), source };
  });
  return { workspaceIds: ids, explicit, workspaces };
}

function workSummary(task: StoredWorkTask, knownNames: Map<string, string>) {
  const { id, title, expected, status, attention, revision, updatedAt, nextStep, executionSessions, materials } = task;
  const { workspaceIds, explicit, workspaces } = buildWorkspacesProjection(task, knownNames);
  return {
    id,
    title,
    expected: expected.slice(0, 240),
    ...(task.progress ? {progress: task.progress.slice(0,240)} : {}),
    status,
    ...(task.delivery ? { delivery: task.delivery } : {}),
    ...(attention ? { attention: { ...attention, reason: attention.reason.slice(0, 240) } } : {}),
    ...(nextStep ? { nextStep: nextStep.slice(0, 240) } : {}),
    ...(executionSessions?.length ? { executionSessions } : {}),
    ...(materials?.length ? { materialCount: materials.length } : {}),
    ...(explicit || workspaceIds.length > 0 ? { workspaceIds } : {}),
    ...(workspaces.length > 0 ? { workspaces } : {}),
    revision,
    updatedAt,
  };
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
  if (status !== 'active' || (input.kind !== 'acceptance' && input.kind !== 'decision')) {
    throw workTaskError('只有进行中的任务可登记待验收或需决策事项。');
  }
  const label = input.kind === 'decision' ? '需决策事项' : '验收事项';
  return { kind: input.kind as WorkAttentionKind, reason: text(input.reason, 10000, label) };
}

export type EvidenceChange =
  | { kind:'signal'; key:string }
  | { kind: 'desktop-ready' }
  | { kind: 'goal'; goalId: string; revision: number }
  | { kind: 'progression'; scope: string; revision: number }
  | { kind: 'formal-task-verification'; workspaceId: string; taskId: string };

type ProgressionChangeListener = (event: Extract<EvidenceChange, { kind: 'progression' }>) => void;
const progressionChangeListeners = new Map<string, Set<ProgressionChangeListener>>();

function notifyProgressionChange(root: string, event: Extract<EvidenceChange, { kind: 'progression' }>) {
  const listeners = progressionChangeListeners.get(root);
  if (!listeners) return;
  for (const listener of listeners) {
    try {
      listener(event);
    } catch {
      /* Observer notifications must not turn a committed update into a failure. */
    }
  }
}

export function createDevelopmentWorkbench(dataRoot: () => string, resolveFormalTask: ResolveFormalTask = () => {
  throw workTaskError('无法读取正式任务来源。', 409);
}, resolveMaterialWorkspace: ResolveMaterialWorkspace = () => {
  throw materialError('workspace_unavailable', '资料工作空间当前未登记或不可用。', 404);
}, listWorkspaces?: ListWorkspaces, progressionRoot = dataRoot, readCommits?: ReadCommits,
  readVerificationDigest?: (workspaceId: string, taskId: string) => string | undefined, signals = reviewSignals(), instance?:string) {
  const evidenceListeners = new Set<(event: EvidenceChange) => void>();
  function emitEvidenceChange(event: EvidenceChange) {
    for (const listener of evidenceListeners) {
      try {
        listener(event);
      } catch {
        /* Observer notifications must not turn a committed update into a failure. */
      }
    }
  }
  function onEvidenceChange(listener: (event: EvidenceChange) => void) {
    evidenceListeners.add(listener);
    const root = progressionRoot();
    const unsubscribeSignals = signals.subscribe(key => listener({kind:'signal',key}));
    const unsubscribeDesktop = desktopEvidence(root)?.subscribe(() => listener({kind:'desktop-ready'}));
    const onProgression: ProgressionChangeListener = (event) => listener(event);
    let shared = progressionChangeListeners.get(root);
    if (!shared) {
      shared = new Set();
      progressionChangeListeners.set(root, shared);
    }
    shared.add(onProgression);
    return () => {
      unsubscribeSignals();
      unsubscribeDesktop?.();
      evidenceListeners.delete(listener);
      shared?.delete(onProgression);
      if (shared && !shared.size) progressionChangeListeners.delete(root);
    };
  }
  const deliveryEvidence = goalDelivery(resolveMaterialWorkspace, readCommits);
  function workspaceCatalog() {
    const names = new Map<string, string>();
    for (const entry of listWorkspaces?.() ?? []) {
      if (isWorkspaceId(entry.id) && typeof entry.name === 'string' && entry.name.trim() && !names.has(entry.id)) {
        names.set(entry.id, entry.name.trim());
      }
    }
    return { names, enforceRegistered: listWorkspaces !== undefined };
  }

  function normalizeWorkspaceIds(raw: unknown): string[] {
    if (!Array.isArray(raw) || raw.length > 20) throw workTaskError('工作空间关联列表无效。');
    const { names, enforceRegistered } = workspaceCatalog();
    const unique: string[] = [];
    for (const item of raw) {
      if (!isWorkspaceId(item)) throw workTaskError('请提供已登记工作空间的 UUID。');
      if (enforceRegistered && !names.has(item)) throw workTaskError('所选工作空间当前未登记。');
      if (!unique.includes(item)) unique.push(item);
    }
    return unique;
  }

  function publicTask(rawStored: StoredWorkTask, local = true): WorkTask {
    const { releaseSync: _sync, goalChanges: _history, progressBase: _base, linkReviewBase: _linkBase, manualDecision: _manual, creationFingerprint: _request, formalTaskKeys, materials, nextStep, attention, executionSessions, workspaceIds: _wsIds, ...stored } = rawStored;
    const { names } = workspaceCatalog();
    const formalTasks = formalTaskKeys?.length
      ? formalTaskKeys.map(key => {
        try {
          if (!local) throw workTaskError('请在原工作台实例读取正式任务。', 409);
          return { ...key, ...resolveFormalTask(key) };
        } catch (error) {
          return { ...key, unavailableReason: error instanceof Error ? error.message : '无法读取正式任务来源。' };
        }
      })
      : undefined;
    const { workspaceIds, explicit, workspaces } = buildWorkspacesProjection(rawStored, names, formalTasks);
    return {
      ...stored,
      ...(nextStep !== undefined ? { nextStep } : {}),
      ...(attention ? { attention } : {}),
      ...(executionSessions?.length ? { executionSessions } : {}),
      ...(local && materials?.length ? { materials: materials.map(materialMetadata) } : {}),
      ...(formalTasks?.length ? { formalTasks } : {}),
      ...(explicit || workspaceIds.length > 0 ? { workspaceIds } : {}),
      ...(workspaces.length > 0 ? { workspaces } : {}),
    };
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

  const progression = progressionStore((write, run) => useDatabase(write, run, progressionRoot()));
  function workspaceProgression(workspaceId: string, input?: unknown) {
    if (!isWorkspaceId(workspaceId) || !workspaceCatalog().names.has(workspaceId))
      throw workTaskError('请核对已登记的工作空间。', 404);
    resolveMaterialWorkspace(workspaceId);
    const settings = { workspaceId, baseRequirements, boundary: progressionBoundary };
    if (input === undefined) return { ...settings, ...progression.read(workspaceId) };
    const { revision, supplement } = fields(input, ['revision', 'supplement']);
    if (typeof revision !== 'number' || !Number.isSafeInteger(revision) || revision < 0)
      throw workTaskError('请先读取当前推进目标版本。');
    const saved = progression.save(workspaceId, revision, text(supplement, 2000, '工作空间补充要求', true));
    if (!saved) throw workTaskError('推进目标已被其他操作修改，请核对最新内容。', 409);
    const event = { kind: 'progression' as const, scope: workspaceId, revision: saved.revision };
    emitEvidenceChange(event);
    notifyProgressionChange(progressionRoot(), event);
    return { ...settings, ...saved };
  }

  function readStored(id: string, root = dataRoot()): StoredWorkTask {
    if (!workTaskId.test(id)) throw workTaskError('工作台任务身份无效。');
    const row = useDatabase(false, db => db.prepare('SELECT body FROM workbench_tasks WHERE id = ?').get(id), root);
    if (!row) throw workTaskError('工作台任务不存在。', 404);
    return decode(row);
  }

  function readDetail(id: string) {
    const stored = readStored(id);
    return { ...publicTask(stored), ...(stored.goalChanges ? { goalChanges: stored.goalChanges } : {}) };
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

  // Only an absolute, explicitly presented artifact may be resolved by the
  // receipt consumer. Verify the path from the registered root, including
  // intermediate directories, before exposing any bytes to the model.
  function readReceiptArtifact(scope: string, file: string, images: boolean) {
    const root = resolveMaterialWorkspace(scope);
    if (!path.isAbsolute(file) || path.normalize(file) !== file) return;
    const relative = path.relative(root, file).split(path.sep).join('/');
    if (!relative.startsWith('.buildr/local/artifacts/')) return;
    if (/\.(?:md|txt)$/i.test(file)) {
      const bytes = readVerifiedReadonlyBytes(root, relative, 16384);
      return { text: new TextDecoder('utf-8', {fatal:true}).decode(bytes) };
    }
    if (!images || !/\.(?:png|jpe?g|webp)$/i.test(file)) return;
    const bytes = readVerifiedReadonlyBytes(root, relative, 1024 * 1024);
    const mime = bytes.subarray(0,8).toString('hex') === '89504e470d0a1a0a' ? 'image/png'
      : bytes.subarray(0,3).toString('hex') === 'ffd8ff' ? 'image/jpeg'
      : bytes.toString('ascii',0,4) === 'RIFF' && bytes.toString('ascii',8,12) === 'WEBP' ? 'image/webp' : undefined;
    if (mime) return { image: 'data:' + mime + ';base64,' + bytes.toString('base64'),
      digest: createHash('sha256').update(bytes).digest('hex') };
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
    const { names } = workspaceCatalog();
    return workSummary(readStored(localReferenceId(reference)), names);
  }

  function locateInList(target: { reference: string } | { id: string }, query: { status: string; q?: string; workspace?: string }) {
    const id = 'reference' in target ? localReferenceId(target.reference) : target.id;
    if (!workTaskId.test(id)) throw workTaskError('无法定位工作台任务，任务标识无效。');
    const { filter, workspace, q } = listQuery(query);
    const row = useDatabase(false, db => db.prepare('SELECT body FROM workbench_tasks WHERE id = ?').get(id));
    if (!row) throw workTaskError('工作台任务不存在。', 404);
    const raw = decode(row);
    const { names } = workspaceCatalog();
    const task = workSummary(raw, names);
    const { ids } = deriveProvenWorkspaceIds(raw);
    const matchesStatus = matchesStatusView(raw, filter);
    const matchesSearch = matchesSearchQuery(raw, q);
    const matchesWorkspace = matchesWorkspaceFilter(ids, workspace);
    const resolvedStatus = matchesStatus ? filter : task.delivery === 'ready' ? 'ready' : task.attention ? 'review' : task.delivery || task.status === 'abandoned' ? 'all' : task.status === 'active' ? 'live' : task.status;
    if (query.workspace === undefined) {
      return { task, status: resolvedStatus, matchesSearch };
    }
    return {
      task,
      status: resolvedStatus,
      matchesSearch,
      workspace: matchesWorkspace ? workspace : (ids[0] ?? 'unassigned'),
      matchesWorkspace,
    };
  }

  function list(input: unknown = {}) {
    const { workspace, filter, limit, q, after } = listQuery(input);
    const { names } = workspaceCatalog();
    const allRows = useDatabase(false, db => db.prepare('SELECT body FROM workbench_tasks').all().map(decode)) ?? [];
    const facets = {
      all: 0,
      unassigned: 0,
      workspaces: {} as Record<string, number>,
      attention: 0,
      statuses: { live: 0, ready: 0, delivered: 0, open: 0, review: 0, active: 0, todo: 0, completed: 0, abandoned: 0, all: 0 },
    };
    const matched: { rank: number; task: StoredWorkTask }[] = [];
    for (const row of allRows) {
      if (!matchesSearchQuery(row, q)) continue;
      const { ids } = deriveProvenWorkspaceIds(row);
      const statusOk = matchesStatusView(row, filter);
      const workspaceOk = matchesWorkspaceFilter(ids, workspace);
      if (statusOk) {
        facets.all += 1;
        if (ids.length === 0) {
          facets.unassigned += 1;
        } else {
          for (const wsId of ids) facets.workspaces[wsId] = (facets.workspaces[wsId] ?? 0) + 1;
        }
      }
      if (workspaceOk) {
        facets.statuses.all += 1;
        if (matchesStatusView(row, 'live')) facets.statuses.live++;
        if (matchesStatusView(row, 'ready')) facets.statuses.ready++;
        if (matchesStatusView(row, 'delivered')) facets.statuses.delivered++;
        if (matchesStatusView(row, 'open')) facets.statuses.open += 1;
        if (matchesStatusView(row, 'todo')) facets.statuses.todo += 1;
        if (matchesStatusView(row, 'active')) facets.statuses.active += 1;
        if (matchesStatusView(row, 'review')) facets.statuses.review += 1;
        if (matchesStatusView(row, 'completed')) facets.statuses.completed += 1;
        if (matchesStatusView(row, 'abandoned')) facets.statuses.abandoned += 1;
      }
      if (statusOk && workspaceOk) {
        const rank = priorityRank(row, filter);
        if (after && !(rank > after.rank || (rank === after.rank && (row.updatedAt < after.updatedAt || (row.updatedAt === after.updatedAt && row.id > after.id))))) {
          continue;
        }
        matched.push({ rank, task: row });
      }
    }
    facets.attention = facets.statuses.review;
    matched.sort(compareTaskRows);
    const page = matched.slice(0, limit);
    const tasks = page.map(item => workSummary(item.task, names));
    const last = page.at(-1);
    const nextCursor = last && matched.length > limit
      ? Buffer.from(JSON.stringify([digest(filter, workspace, q), last.rank, last.task.updatedAt, last.task.id])).toString('base64url')
      : null;
    return { tasks, nextCursor, facets };
  }

  function create(input: unknown): WorkTask {
    const value = fields(input, ['title', 'expected', 'status', 'requestId', 'workspaceIds', 'registeredFrom']);
    const title = text(value.title, 160, '标题');
    const expected = text(value.expected, 10000, '预期结果');
    const status = value.status ?? 'todo';
    if (status !== 'todo' && status !== 'active') throw workTaskError('新任务状态只能是待办或进行中。');
    const workspaceIds = value.workspaceIds === undefined ? undefined : normalizeWorkspaceIds(value.workspaceIds);
    const registeredFrom = value.registeredFrom === undefined ? undefined : workbenchRegistrar(value.registeredFrom);
    const requestId = value.requestId === undefined ? undefined : text(value.requestId, 200, '创建请求身份');
    const task: StoredWorkTask = {
      id: requestId ? requestTaskId(requestId) : randomUUID(), title, expected, status,
      progress: '', links: [], revision: 1, updatedAt: new Date().toISOString(),
      ...(workspaceIds !== undefined ? { workspaceIds } : {}),
      ...(registeredFrom ? { registeredFrom } : {}),
      ...(requestId ? { creationFingerprint: digest(requestId, title, expected, status,
        ...(workspaceIds !== undefined ? [JSON.stringify(workspaceIds)] : []),
        ...(registeredFrom ? [JSON.stringify(registeredFrom)] : [])) } : {}),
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

  function readForUpdate(id: string, expectedRevision: unknown): StoredWorkTask {
    if (!Number.isSafeInteger(expectedRevision)) throw workTaskError('请提供已读版本和本次修改。');
    const current = readStored(id);
    if (expectedRevision !== current.revision) throw workTaskError('任务已变化，请重新读取。', 409);
    return current;
  }

  function saveUpdate(current: StoredWorkTask, task: StoredWorkTask, delivered = false): WorkTask {
    if (task.status !== 'active' || task.attention || !delivered) delete task.delivery;
    if (task.delivery !== 'ready') delete task.deliveryPlan;
    if (task.attention?.kind !== 'decision') delete task.manualDecision;
    if (!delivered && JSON.stringify(task) === JSON.stringify(current)) return publicTask(current);
    const scope = ({ progress, progressMessage, ...rest }: StoredWorkTask) => JSON.stringify(rest);
    const progressOnly = scope(task) === scope(current);
    // Only a strict append can extend the review window. A removal (even if later
    // undone) or another field change invalidates all earlier observations.
    const before = current.formalTaskKeys ?? [];
    const after = task.formalTaskKeys ?? [];
    const appended = after.length === before.length + 1 &&
      JSON.stringify(after.slice(0, -1)) === JSON.stringify(before) &&
      scope({ ...task, formalTaskKeys: current.formalTaskKeys }) === scope(current);
    task.linkReviewBase = progressOnly || appended
      ? current.linkReviewBase ?? current.progressBase ?? current.revision : current.revision + 1;
    task.progressBase = progressOnly ? current.progressBase ?? current.revision : current.revision + 1;
    task.revision += 1;
    task.updatedAt = new Date().toISOString();
    // Persist evidence with the same revision guard as the change, never from chat text.
    const change: GoalChange = { revision: task.revision, at: task.updatedAt };
    if (current.expected !== task.expected) change.description = { before: current.expected, after: task.expected };
    if (current.status !== task.status) {
      change.stage = task.status;
      if (task.status === 'completed' || task.status === 'abandoned') change.outcome = task.result?.summary;
    }
    if (task.attention && JSON.stringify(task.attention) !== JSON.stringify(current.attention)) change.attention = task.attention;
    if (current.attention && !task.attention && !change.outcome && task.progress !== current.progress) {
      change.response = task.progress.startsWith(current.progress) ? task.progress.slice(current.progress.length).trim() : task.progress;
    }
    if (task.delivery) change.delivery = task.delivery;
    if (task.deliveryPlan) change.deliveryPlan = task.deliveryPlan;
    if (task.releaseSync?.revision !== task.revision) delete task.releaseSync;
    if (task.deliveryFact && current.deliveryFact !== task.deliveryFact) change.deliveryFact = task.deliveryFact;
    if (change.deliveryFact || change.delivery || change.description || change.stage || change.attention || change.response)
      task.goalChanges = [...(current.goalChanges ?? []), change];
    const result = useDatabase(true, db => db.prepare('UPDATE workbench_tasks SET revision = ?, updated_at = ?, body = ? WHERE id = ? AND revision = ?')
      .run(task.revision, task.updatedAt, JSON.stringify(task), current.id, current.revision));
    if (!result?.changes) throw workTaskError('任务已变化，请重新读取。', 409);
    if (!progressOnly || (!task.progressMessage && task.progress !== current.progress)) emitEvidenceChange({ kind: 'goal', goalId: task.id, revision: task.revision });
    return publicTask(task);
  }

  function history(input: unknown) {
    const value = fields(input, ['goal', 'conversation', 'workspace', 'q', 'cursor', 'limit']);
    const limit = value.limit ?? 10;
    const before = value.cursor ?? Number.MAX_SAFE_INTEGER;
    if (typeof limit !== 'number' || !Number.isSafeInteger(limit) || limit < 1 || limit > 50 ||
        typeof before !== 'number' || !Number.isSafeInteger(before) || before < 1)
      throw workTaskError('历史位置或条数无效。');
    const q = value.q === undefined ? '' : text(value.q, 256, '检索词');
    const store = assistantStore(dataRoot);
    const { names, enforceRegistered } = workspaceCatalog();
    const jobs = store.jobs().filter(j => j.archived && j.conversation && (!enforceRegistered || names.has(j.scope)) &&
      (value.goal === undefined || j.goal === value.goal) && (value.workspace === undefined || j.scope === value.workspace) &&
      (value.conversation === undefined || j.conversation === value.conversation));
    const rows = store.archivePage(jobs.map(j => j.id), q, before, limit + 1);
    const items = rows.slice(0, limit).map(({ receipt: r }) => ({
      goal: r.goal, conversation: r.conversation, workspace: r.scope, run: r.run,
      receivedAt: r.receivedAt, assignment: r.assignment, status: r.status, final: r.final, files: r.files,
      requirements: store.events(r.sources).map(({ at, text }) => ({ at, text })),
    }));
    return { items, nextCursor: rows.length > limit ? rows[limit - 1]!.position : null };
  }
  function guardAssistant(current: StoredWorkTask, closing: boolean) {
    const related = assistantStore(dataRoot).managedJobs().filter(j => j.goal === current.id);
    if (!related.length) return;
    if (current.status === 'completed' || current.status === 'abandoned')
      throw workTaskError('该助手目标已结束，仅可查阅。请新建目标。', 409);
    if (closing && related.some(j => j.discussion && !j.discussion.handedOff && !j.archived))
      throw workTaskError('请先核对并结束未交办的深度讨论，再结束目标。', 409);
    if (closing && related.some(j => !j.archived || (j.conversation && !j.sealed)))
      throw workTaskError('请在助手中收尾归档该目标，不能跳过执行会话核对。', 409);
  }
  function update(id: string, input: unknown, delivery?: WorkTask['delivery'], source?: string): WorkTask {
    return applyUpdate(id, input, false, delivery, source);
  }
  function applyUpdate(id: string, input: unknown, archived: boolean, delivery?: WorkTask['delivery'], source?: string): WorkTask {
    const value = fields(input, ['expectedRevision', 'title', 'expected', 'progress', 'nextStep', 'attention', 'status', 'result', 'workspaceIds', 'addLink', 'addExecutionSession', 'removeExecutionSession', 'addFormalTask', 'removeFormalTask', 'addMaterial', 'editMaterial', 'removeMaterial']);
    if (!delivery && Object.keys(value).length === 1) throw workTaskError('请提供已读版本和本次修改。');
    const current = readForUpdate(id, value.expectedRevision);
    const status = applyTransition(current.status, value.status);
    const closing = value.status === 'completed' || value.status === 'abandoned';
    if (!closing && value.result !== undefined) throw workTaskError('只有完成或取消时可记录结论。');
    if (!archived) guardAssistant(current, closing);
    const resultSummary = closing ? text(fields(value.result, ['summary']).summary, 10000, '完成结论或取消原因') : undefined;
    const attention = applyAttention(current.attention, value.attention, status);
    const workspaceIds = value.workspaceIds !== undefined ? normalizeWorkspaceIds(value.workspaceIds) : current.workspaceIds;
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
      status, attention, links, executionSessions, delivery,
      ...(workspaceIds !== undefined ? { workspaceIds } : {}),
      formalTaskKeys: updateFormalTasks(current.formalTaskKeys, value),
      materials: updateMaterials(current.materials, value),
      ...(resultSummary ? { result: { summary: resultSummary } } : {}),
    };
    if (value.attention !== undefined && attention?.kind === 'decision') task.manualDecision = source ? undefined : true;
    if (value.progress !== undefined) {
      if (source) task.progressMessage = source;
      else delete task.progressMessage;
    }
    return saveUpdate(current, task, !!delivery);
  }

  // This is deliberately not a field in the public PATCH grammar. Only a
  // settled whole-goal review may write these observations without sealing.
  function reviewedDelivery(id: string, revision: number, result: {
    plan?: DeliveryPlan; fact?: DeliveryFact; attention?: WorkAttention; summary: string; source?: string;
    accepted?: boolean; silentCheck?: boolean; preserveGap?: boolean;
    releaseJobs?: NonNullable<StoredWorkTask['releaseSync']>['jobs'];
  }) {
    const current = readForUpdate(id, revision);
    if (current.status !== 'active' || (current.attention && !(result.accepted && current.attention.kind === 'acceptance')))
      throw workTaskError('目标已变化，未登记交付。',409);
    if (result.silentCheck) {
      if (!result.plan) throw workTaskError('静默核查缺少交付计划。');
      const preserveGap = result.preserveGap ?? true;
      const nextPlan: DeliveryPlan = {
        ...current.deliveryPlan,
        ...result.plan,
        ...(preserveGap
          ? current.deliveryPlan?.gap !== undefined
            ? { gap: current.deliveryPlan.gap }
            : {}
          : result.plan.gap !== undefined
            ? { gap: result.plan.gap }
            : {}),
      };
      const next: StoredWorkTask = {
        ...current,
        delivery: 'ready',
        deliveryPlan: nextPlan,
        ...(result.releaseJobs ? { releaseSync: { revision: revision + 1, from: revision, jobs: result.releaseJobs } } : {}),
        revision: current.revision + 1,
        updatedAt: new Date().toISOString(),
      };
      const updated = useDatabase(true, db => db.prepare('UPDATE workbench_tasks SET revision = ?, updated_at = ?, body = ? WHERE id = ? AND revision = ?')
        .run(next.revision, next.updatedAt, JSON.stringify(next), current.id, current.revision));
      if (!updated?.changes) throw workTaskError('任务已变化，请重新读取。', 409);
      return publicTask(next);
    }
    const complete = !!result.fact && !result.attention && !result.plan;
    const summary = text(result.summary,10000,'交付结论');
    const updateProgress = complete || !current.progress || !!current.progressMessage;
    return saveUpdate(current, {...current,
      status:complete ? 'completed' : 'active', attention:result.attention,
      delivery:result.plan ? 'ready' : undefined, deliveryPlan:result.plan,
      deliveryFact:result.accepted && current.deliveryFact ? current.deliveryFact : result.fact ?? current.deliveryFact,
      releaseSync:result.releaseJobs ? {revision:revision+1,from:revision,jobs:result.releaseJobs} : undefined,
      ...(complete ? {result:{summary}, nextStep:''} : {}),
      ...(updateProgress ? {
        progress: summary,
        progressMessage: result.source ?? (complete ? undefined : current.progressMessage),
      } : {}),
    },true);
  }

  function changeStatus(id: string, input: unknown): WorkTask {
    const value = fields(input, ['expectedRevision', 'status', 'reason']);
    const current = readForUpdate(id, value.expectedRevision);
    const { status, reason } = value;
    guardAssistant(current, status === 'completed' || status === 'abandoned');
    switch (status) {
      case 'acceptance':
      case 'decision':
        return saveUpdate(current, {
          ...current,
          status: 'active',
          manualDecision: status === 'decision' ? true : undefined,
          attention: applyAttention(undefined, { kind: status, reason }, 'active'),
        });
      case 'completed':
      case 'abandoned':
        return saveUpdate(current, {
          ...current,
          status,
          attention: undefined,
          result: { summary: text(reason, 10000, status === 'completed' ? '完成结论' : '取消原因') },
        });
      case 'todo':
      case 'active':
        if (reason !== undefined) throw workTaskError('待办和进行中无需填写说明。');
        return saveUpdate(current, { ...current, status, attention: undefined });
      default:
        throw workTaskError('任务状态变更无效。');
    }
  }

  function canArchiveSession(goal: string, conversation: string, links: FormalTaskKey[]) {
    for (const link of links) {
      if (!['completed', 'abandoned'].includes(resolveFormalTask(link).status)) return false;
      if (related(link).tasks.some(row => row.id !== goal && ['active', 'todo'].includes(String(row.status)))) return false;
    }
    return !useDatabase(false, db => db.prepare(`SELECT 1 FROM workbench_tasks WHERE id<>? AND json_extract(body,'$.status') IN ('todo','active') AND EXISTS (SELECT 1 FROM json_each(body,'$.executionSessions') WHERE json_extract(value,'$.sessionId')=?) LIMIT 1`).get(goal,conversation));
  }
  function restoreGoal(id: string, revision: number) {
    const current = readForUpdate(id, revision);
    const jobs = assistantStore(dataRoot).managedJobs().filter(j => j.goal === id);
    if (!['completed','abandoned'].includes(current.status) || !jobs.length || jobs.some(j => !j.archived || (j.conversation && !j.sealed)))
      throw workTaskError('目标未结束或原会话尚未确认归档，未恢复。', 409);
    return saveUpdate(current, { ...current, status:'active', attention:undefined });
  }
  function titles(ids:string[]) {
    const rows=useDatabase(false,db=>db.prepare("SELECT id,json_extract(body,'$.title') AS title FROM workbench_tasks WHERE id IN (SELECT value FROM json_each(?))").all(JSON.stringify(ids)))??[];
    return new Map(rows.map(row=>[String(row.id),String(row.title)]));
  }
  function reviewChange(id: string, from: number, revision: number, links: FormalTaskKey[]) {
    const current = readStored(id);
    if (current.revision !== revision || from >= revision) return;
    if (from >= (current.progressBase ?? revision)) return 'progress';
    if (from < (current.linkReviewBase ?? revision) || !current.formalTaskKeys?.length) return;
    if (current.formalTaskKeys.every(key => links.some(link =>
      link.workspaceId === key.workspaceId && link.taskId === key.taskId))) return 'linked';
  }
  function reviewableDecision(id: string, revision: number) {
    const current = readStored(id);
    return current.revision === revision && current.attention?.kind === 'decision' && !current.manualDecision;
  }
  function releaseSync(id: string) {
    const row=readStored(id);
    return row.releaseSync?.revision===row.revision ? row.releaseSync : undefined;
  }
  function linkedTaskTitle(key: FormalTaskKey) {
    try { return resolveFormalTask(formalTaskKey(key)).title; }
    catch { return undefined; }
  }
  function desktopStatus(scope: string) {
    const monitor = desktopEvidence(progressionRoot());
    if (!monitor) return;
    try {
      if (resolveMaterialWorkspace(scope) === monitor.workspace) return monitor.read();
    } catch { /* An unavailable workspace cannot supply desktop evidence. */ }
  }
  return { reviewSignals:(scope:string)=>signals.snapshot(scope,instance), desktopStatus, linkedTaskTitle, releaseSync, deliveryEvidence, reviewedDelivery, workspaceProgression, readProgression: progression.read, readDetail, reviewableDecision, reviewChange, titles, history, restoreGoal, completeArchived: (id: string, input: unknown, source?: string) => applyUpdate(id, input, true, undefined, source), canArchiveSession, create, read, readMaterial, readReceiptArtifact, list, update, changeStatus, referenceFor, readReference, locate, locateInList, related, onEvidenceChange, readVerificationDigest: (workspaceId: string, taskId: string) => readVerificationDigest?.(workspaceId, taskId) };
}

import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { SyncGitFileProof, SyncGitHandoff, SyncGitHandoffAction, SyncGitRepository } from '../../../infrastructure/git/workspace-git-observation.ts';
import { observeSyncGit, syncCheckoutFor, syncGitFileDigest, syncGitFileState } from './sync-git-state.ts';

const oid = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/u;
const digest = /^[a-f0-9]{64}$/u;
const limit = 4 * 1024 * 1024;
type Candidate = {
  worktreeId: string | null;
  location: string;
  branch: string | null;
  head: string | null;
  upstream: string | null;
  upstreamHead: string | null;
  paths: string[];
  files: SyncGitFileProof[];
};

type Workspace = { id: string | null; rootPath: string };

function actionFor(repository: SyncGitRepository) {
  const { after, skipped, changed, unclassified, generated } = repository;
  if (after?.operations.length || after?.conflicts.length) return 'resolve-operation';
  if (!after || changed || unclassified.length || skipped.length) return 'inspect';
  if (generated.length && after.branch && after.head) return 'closeout';
  if (after.ahead || after.behind) return 'review-upstream';
  if (repository.previous.length) return 'preserve-existing';
  return 'none';
}

export function createSyncGitHandoff(workspace: Workspace, source: SyncGitHandoff['source'], repositories: SyncGitRepository[]): SyncGitHandoff {
  const actions = repositories.map(repo => {
    const state = repo.after ?? repo.before;
    const candidate: Candidate = {
      worktreeId:repo.worktreeId, location:repo.worktreeId ? fs.realpathSync(repo.location) : repo.location, branch:state?.branch ?? null, head:state?.head ?? null,
      upstream:state?.upstream ?? null, upstreamHead:state?.upstreamHead ?? null,
      paths:repo.generated, files:repo.generatedProof,
    };
    const kind = actionFor(repo);
    return {
      ...candidate, actionId: actionId(workspace, candidate, kind), kind,
      operations:state?.operations ?? [], conflicts:state?.conflicts ?? [],
      existing:repo.previousStatus, unclassified:repo.unclassified, skipped:repo.skipped,
    };
  }).filter((action): action is SyncGitHandoffAction => action.kind !== 'none');
  return { schemaVersion:'buildr.workspace-sync-handoff/v1' as const, updateId:randomUUID(), workspace, source, actions };
}

function actionId(workspace: Workspace, candidate: Candidate, kind: string) {
  return 'sha256-' + createHash('sha256').update(JSON.stringify([
    workspace.id, workspace.rootPath, candidate.worktreeId, candidate.location, candidate.branch,
    candidate.head, candidate.upstream, candidate.upstreamHead, candidate.files, kind,
  ])).digest('hex');
}

function contains(root: string, file: string) {
  const relative = path.relative(root, file);
  return relative === '' || (!path.isAbsolute(relative) && relative !== '..' && !relative.startsWith('..' + path.sep));
}

function candidatePath(root: string, checkout: string, name: unknown) {
  if (typeof name !== 'string' || !name || /[\\\u0000-\u001f]/u.test(name) || path.isAbsolute(name)
    || name.split('/').some(part => !part || part === '..' || part === '.' || part.toLowerCase() === '.git')) return null;
  const file = path.join(checkout, name);
  if (!contains(root, file)) return null;
  let cursor = checkout;
  for (const segment of name.split('/')) {
    cursor = path.join(cursor, segment);
    const info = fs.lstatSync(cursor, { throwIfNoEntry:false });
    if (info?.isSymbolicLink()) return null;
  }
  return syncCheckoutFor(file) === checkout ? file : null;
}

export function readSyncGitHandoffFile(file: string): SyncGitHandoff {
  const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
  try {
    const stat = fs.fstatSync(fd);
    if (!stat.isFile() || stat.size > limit) throw new Error('同步结果须为 4 MiB 以内的普通文件。');
    const bytes = Buffer.alloc(stat.size + 1);
    const size = fs.readSync(fd, bytes);
    if (size !== stat.size) throw new Error('同步结果在读取期间发生变化。');
    const parsed = JSON.parse(bytes.subarray(0, size).toString('utf8'));
    const value = parsed?.handoff ?? parsed;
    if (value?.schemaVersion !== 'buildr.workspace-sync-handoff/v1' || !Array.isArray(value.actions) || !value.workspace || !value.source) {
      throw new Error('文件没有可重验的工作空间同步结果。');
    }
    return value;
  } finally { fs.closeSync(fd); }
}

export function reviewSyncGitHandoff(workspace: Workspace, handoff: SyncGitHandoff, fingerprint: (file: string) => string | null) {
  if (!workspace.id || workspace.id !== handoff.workspace.id || workspace.rootPath !== handoff.workspace.rootPath) {
    throw new Error('同步结果属于其他工作空间或工作空间身份已变化。');
  }
  const actions = handoff.actions.map(action => {
    if (!action || typeof action.location !== 'string' || !path.isAbsolute(action.location) || !Array.isArray(action.files)
      || action.files.some(file => !file || typeof file.path !== 'string' || typeof file.state !== 'string' || !digest.test(file.digest))
      || actionId(workspace, action, action.kind) !== action.actionId) {
      throw new Error('同步动作身份或文件证据无效。');
    }
    // A checkout may contain the workspace. Observed source paths must still
    // resolve beneath the workspace itself and remain in that same checkout.
    if (!contains(workspace.rootPath, action.location) && !contains(action.location, workspace.rootPath)) {
      return { actionId:action.actionId, state:'unavailable', reason:'仓库不在本次工作空间范围。' };
    }
    let current: ReturnType<typeof observeSyncGit>;
    try {
      current = observeSyncGit(action.location, fingerprint);
      if (current.identity.id !== action.worktreeId) throw new Error('identity drift');
    } catch {
      return { actionId:action.actionId, state:'unavailable', reason:'Git 工作树身份无法核对或已变化。' };
    }
    const evidence = { actionId:action.actionId, location:current.identity.root, worktreeId:current.identity.id, current:current.tracking,
      operations:current.operations, conflicts:current.conflicts, files:[...current.files].map(([name, status]) => ({path:name,state:syncGitFileState(status)})) };
    if (evidence.operations.length || evidence.conflicts.length) {
      return { ...evidence, state:'blocked-operation', reason:'仍有进行中的操作或索引冲突。仅按原授权及具体证据接续。' };
    }
    if (action.kind !== 'closeout') {
      return { ...evidence, state:'review-current', reason:'需按当前 Git 事实判断，旧结果未证明新的写入范围。' };
    }
    if (!action.head || !oid.test(action.head) || !action.branch || current.tracking.branch !== action.branch
      || current.tracking.head !== action.head || current.tracking.upstream !== action.upstream
      || current.tracking.upstreamHead !== action.upstreamHead) {
      return { ...evidence, state:'review-current', reason:'提交、分支或上游已变化，先回读实际交付，避免重复提交或推送。' };
    }
    const pending = action.files.filter(item => {
      try {
        const file = candidatePath(workspace.rootPath, current.identity.root, item.path);
        const status = current.files.get(item.path);
        return file && status && syncGitFileState(status) === item.state && syncGitFileDigest(fingerprint(file)) === item.digest;
      } catch { return false; }
    });
    if (!pending.length || pending.length !== action.files.length) {
      return { ...evidence, state:'review-current', reason:'本次生成路径的状态或内容已变化，保留现场。' };
    }
    return { ...evidence, state:'ready-for-closeout', paths:pending.map(file => file.path),
      reason:'本次生成路径仍匹配。适用授权由原项目收尾入口核对。' };
  });
  return { schemaVersion:'buildr.workspace-sync-review/v1', workspace, updateId:handoff.updateId, source:handoff.source, actions };
}

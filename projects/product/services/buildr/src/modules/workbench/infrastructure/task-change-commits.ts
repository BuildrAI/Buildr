import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { insideFilesystemPath } from '../../../infrastructure/filesystem/filesystem-path-identity.ts';
import { spawnSync } from '../../../infrastructure/process.ts';
import { sqliteContextDatabaseOrNull, type SqliteReadContext } from '../../../infrastructure/sqlite/transaction.ts';
import { parseTaskCommitTrailer } from '../../task/commits/domain/task-commit.ts';

const CHANGE_ID_RE = /^[a-z0-9][a-z0-9-]*$/;
const OID_RE = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;
const ARCHIVE_DATE_PREFIX_RE = /^\d{4}-\d{2}-\d{2}-/;
const MAX_CANDIDATES = 20;
const TIMEOUT_MS = 5000;

export type TaskChangeRef = { project: string; change: string };
export type TaskCommitRef = { repositoryId: string; hash: string };

export function findTaskChangeCommits(input: {
  workspaceRoot: string;
  taskId: string;
  changes: readonly TaskChangeRef[];
  readProjectRoot: (workspaceRoot: string, project: string) => string | undefined;
  isChangeUnique: (workspaceRoot: string, project: string, change: string, taskId: string) => boolean;
}): TaskCommitRef[] {
  if (!input.changes.length) return [];
  let canonicalWorkspace: string;
  try {
    canonicalWorkspace = fs.realpathSync(input.workspaceRoot);
  } catch {
    return [];
  }
  const env = {
    ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_'))),
    GIT_OPTIONAL_LOCKS: '0',
    GIT_NO_LAZY_FETCH: '1',
    GIT_TERMINAL_PROMPT: '0',
    GIT_CONFIG_NOSYSTEM: '1',
    LC_ALL: 'C',
  };
  const deadline = Date.now() + TIMEOUT_MS;
  const git = (cwd: string, args: string[]) => {
    const remaining = deadline - Date.now();
    if (remaining <= 0) return null;
    const result = spawnSync(
      'git',
      ['--no-optional-locks', '--no-replace-objects', '-c', 'gc.auto=0', '-c', 'maintenance.auto=false', '-C', cwd, ...args],
      { env, timeout: remaining, maxBuffer: 16 * 1024 * 1024, windowsHide: true },
    );
    if (result.error || result.status !== 0) return null;
    return result.stdout;
  };
  const found = new Map<string, TaskCommitRef>();
  for (const { project, change } of input.changes) {
    if (Date.now() >= deadline) break;
    if (!project || !CHANGE_ID_RE.test(change)) continue;
    if (!input.isChangeUnique(canonicalWorkspace, project, change, input.taskId)) continue;
    let canonicalProject: string;
    try {
      const projectRoot = input.readProjectRoot(canonicalWorkspace, project);
      if (!projectRoot) continue;
      canonicalProject = fs.realpathSync(projectRoot);
      if (!fs.statSync(canonicalProject).isDirectory()) continue;
      if (!insideFilesystemPath(canonicalWorkspace, canonicalProject)) continue;
    } catch {
      continue;
    }
    const repoMeta = git(canonicalProject, ['rev-parse', '--path-format=absolute', '--show-toplevel', '--git-common-dir']);
    if (!repoMeta) continue;
    const [top, common] = repoMeta.toString('utf8').trimEnd().split('\n');
    if (!top || !common) continue;
    let canonicalRepo: string;
    let repositoryId: string;
    try {
      canonicalRepo = fs.realpathSync(top);
      if (!insideFilesystemPath(canonicalRepo, canonicalProject)) continue;
      repositoryId = `sha256-${createHash('sha256').update(fs.realpathSync(common)).digest('hex')}`;
    } catch {
      continue;
    }
    const relProject = path.relative(canonicalRepo, canonicalProject).split(path.sep).join('/');
    const prefix = relProject && relProject !== '.' ? `${relProject}/` : '';
    const changesPrefix = `${prefix}openspec/changes/`;
    const openspecPrefix = `${prefix}openspec/`;
    const logOut = git(canonicalRepo, [
      'log',
      '--no-show-signature',
      '--no-merges',
      '--all',
      '-n',
      String(MAX_CANDIDATES),
      '-z',
      '--format=%H%x00%B',
      '--',
      `:(glob)${changesPrefix}${change}/**`,
      `:(glob)${changesPrefix}archive/[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]-${change}/**`,
    ]);
    if (!logOut || !logOut.length) continue;
    const parts = logOut.toString('utf8').split('\0');
    for (let i = 0; i + 1 < parts.length; i += 2) {
      const hash = parts[i]!.trim();
      const message = parts[i + 1] ?? '';
      if (!OID_RE.test(hash)) continue;
      const key = `${repositoryId}:${hash}`;
      if (found.has(key)) continue;
      // Never override or steal a commit that carries any Buildr-Task trailer (including conflicted/invalid ones).
      const trailer = parseTaskCommitTrailer(message);
      if (trailer.taskId !== null || trailer.diagnostic !== null) continue;
      const filesOut = git(canonicalRepo, ['diff-tree', '--no-commit-id', '--name-only', '-r', '--root', '-z', hash]);
      if (!filesOut || !filesOut.length) continue;
      const files = filesOut.toString('utf8').split('\0').filter(Boolean);
      const touchedChanges = new Set<string>();
      let hasNonOpenspecFile = false;
      for (const file of files) {
        if (!file.startsWith(openspecPrefix)) {
          hasNonOpenspecFile = true;
          continue;
        }
        if (!file.startsWith(changesPrefix)) continue;
        const rest = file.slice(changesPrefix.length);
        if (rest.startsWith('archive/')) {
          const archivedDir = rest.slice('archive/'.length).split('/', 1)[0];
          if (archivedDir) touchedChanges.add(archivedDir.replace(ARCHIVE_DATE_PREFIX_RE, ''));
        } else {
          const dir = rest.split('/', 1)[0];
          if (dir) touchedChanges.add(dir);
        }
      }
      if (!hasNonOpenspecFile) continue;
      if (touchedChanges.size !== 1 || !touchedChanges.has(change)) continue;
      found.set(key, { repositoryId, hash });
    }
  }
  return [...found.values()];
}

export function findTaskChangeCommitsFromStore(
  workspaceRoot: string,
  taskId: string,
  deps: {
    readTask: (root: string, taskId: string) => { record: { changes?: readonly TaskChangeRef[] } };
    readProjectRegistryRecord: (root: string) => { registry: { migrationRequired: boolean }; projects: Record<string, { source: unknown }> };
    resolveSourceRoot: (root: string, source: unknown) => string;
    runWorkspaceSqliteRead: <T>(root: string, action: (context: SqliteReadContext) => T) => T;
  },
): TaskCommitRef[] {
  try {
    const changes = deps.readTask(workspaceRoot, taskId).record.changes ?? [];
    if (!changes.length) return [];
    const registry = deps.readProjectRegistryRecord(workspaceRoot);
    if (registry.registry.migrationRequired) return [];
    return findTaskChangeCommits({
      workspaceRoot,
      taskId,
      changes,
      readProjectRoot: (root, project) => {
        const entry = registry.projects[project];
        if (!entry?.source) return undefined;
        return deps.resolveSourceRoot(root, entry.source);
      },
      isChangeUnique: (root, project, change, owner) =>
        deps.runWorkspaceSqliteRead(root, (context) => {
          const db = sqliteContextDatabaseOrNull(context);
          if (!db) return false;
          const rows = db
            .prepare('SELECT DISTINCT task_id FROM task_changes WHERE project = ? AND change_name = ? LIMIT 2')
            .all(project, change) as { task_id: string }[];
          return rows.length === 1 && rows[0]?.task_id === owner;
        }),
    });
  } catch {
    return [];
  }
}

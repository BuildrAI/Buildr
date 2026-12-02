import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { codeGit } from '@buildr-ai/buildr-harness/workbench';
import { inspectGitCheckoutReadIdentity } from '../../../infrastructure/git/checkout-read-identity.ts';
import { checkoutOperations, parseTracking, readTrackingArgs, type SyncGitRepository } from '../../../infrastructure/git/workspace-git-observation.ts';

const inside = (root: string, file: string) => {
  const rel = path.relative(root, file);
  return rel === '' || (!path.isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + path.sep));
};

export function syncCheckoutFor(file: string) {
  let directory = path.dirname(file);
  for (;;) {
    const marker = path.join(directory, '.git');
    try {
      if (fs.lstatSync(marker, { throwIfNoEntry: false })) return directory;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOTDIR') throw error;
    }
    const parent = path.dirname(directory);
    if (parent === directory) return null;
    directory = parent;
  }
}

export function observeSyncGit(location: string, fingerprint: Fingerprint) {
  const result = inspectGitCheckoutReadIdentity(location);
  if (!result.ok) throw new Error('Git 工作树身份无法读取');
  const identity = result.identity;
  const operations: string[] = checkoutOperations(identity);
  if (fs.lstatSync(path.join(identity.gitDirectory, 'index.lock'), { throwIfNoEntry: false })) operations.push('索引写入中');
  const status = codeGit(location, ['status', '--porcelain=v2', '--branch', '-z', '--untracked-files=all', '--no-renames'], 4 * 1024 * 1024).toString('utf8');
  const rows = status.split('\0');
  const header = (key: string) => rows.find(row => row.startsWith('# branch.' + key + ' '))?.slice(10 + key.length) || null;
  const branchLabel = header('head');
  const branch = branchLabel === '(detached)' ? null : branchLabel;
  const oid = header('oid');
  if (!oid || !branchLabel) throw new Error('Git 状态缺少分支身份');
  const head = oid === '(initial)' ? null : oid;
  const tracking = parseTracking(branch, head, branch ? codeGit(location, readTrackingArgs(branch), 65536).toString() : '');
  if (tracking.upstream && tracking.ahead !== null) {
    tracking.upstreamHead = codeGit(location, ['rev-parse', '--verify', tracking.upstream], 4096).toString().trim();
  }
  const files = new Map<string, string>();
  const conflicts: string[] = [];
  for (const row of rows) {
    const kind = row[0];
    const fields = kind === '1' ? 8 : kind === 'u' ? 10 : kind === '?' ? 1 : 0;
    if (!fields) continue;
    let offset = 0;
    for (let i = 0; i < fields; i++) offset = row.indexOf(' ', offset) + 1;
    const file = row.slice(offset);
    files.set(file, row.slice(0, offset));
    if (kind === 'u') conflicts.push(file);
  }
  return { identity, tracking, operations, conflicts, files, index: fingerprint(path.join(identity.gitDirectory, 'index')) };
}

export const syncGitFileDigest = (fingerprint: string | null) => createHash('sha256').update(JSON.stringify(fingerprint)).digest('hex');
export const syncGitFileState = (status: string) => status.startsWith('? ') ? '??' : status.split(' ')[1];

type Fingerprint = (file: string) => string | null;
type Observation = ReturnType<typeof observeSyncGit>;
type Entry = { before: Observation | null; blocked: Set<string>; written: Map<string, string | null> };

export function createSyncGitState(fingerprint: Fingerprint) {
  const entries = new Map<string, Entry>();
  const owners = new Map<string, string | null>();
  function owner(file: string) {
    if (!owners.has(file)) owners.set(file, syncCheckoutFor(file));
    return owners.get(file) ?? null;
  }
  function read(location: string) {
    try { return observeSyncGit(location, fingerprint); } catch { return null; }
  }
  function entryFor(location: string) {
    let entry = entries.get(location);
    if (!entry) {
      entry = { before: read(location), blocked: new Set(), written: new Map() };
      entries.set(location, entry);
    }
    return entry;
  }
  function observePaths(files: string[]) {
    for (const file of files) {
      const location = owner(file);
      if (location) entryFor(location);
    }
  }
  function allows(files: string[]) {
    let allowed = true;
    for (const file of files) {
      const location = owner(file);
      if (!location) continue;
      const entry = entryFor(location), before = entry.before;
      if (!before || before.operations.length || before.conflicts.length) {
        entry.blocked.add(path.relative(location, file));
        allowed = false;
      } else if ([...before.files.keys()].some(relative => inside(file, path.resolve(location, relative)) || inside(path.resolve(location, relative), file))) {
        entry.blocked.add(path.relative(location, file));
        allowed = false;
      }
    }
    return allowed;
  }
  function verify(files: string[]) {
    const locations = new Set<string>();
    for (const file of files) {
      const observed = owner(file);
      if (syncCheckoutFor(file) !== observed) throw new Error(`同步路径的 Git 归属已变化：${file}`);
      if (observed) locations.add(observed);
    }
    for (const location of locations) {
      const prior = entries.get(location)?.before, current = read(location);
      if (!prior || !current || signature(prior) !== signature(current) ||
          JSON.stringify([...prior.files]) !== JSON.stringify([...current.files])) {
        throw new Error(`同步写入前 Git 现场已变化，已保留当前内容：${location}`);
      }
    }
  }
  function noteWrites(files: string[]) {
    for (const file of files) {
      const location = owner(file);
      if (location) entryFor(location).written.set(path.relative(location, file), fingerprint(file));
    }
  }
  function finish(): SyncGitRepository[] {
    return [...entries].map(([location, { before, blocked, written }]) => {
      const after = read(location);
      const stable = !!(before && after && signature(before) === signature(after));
      const previous = [...(before?.files.keys() || [])];
      const generatedProof: SyncGitRepository['generatedProof'] = [], unclassified: string[] = [];
      for (const [relative, status] of after?.files || []) {
        if (before?.files.get(relative) === status) continue;
        const file = path.resolve(location, relative);
        const covers = [...written].some(([target, expected]) => {
          const absolute = path.resolve(location, target);
          return inside(absolute, file) && (target === relative || expected === null) && expected === fingerprint(absolute);
        });
        if (stable && !before?.files.has(relative) && covers) {
          generatedProof.push({ path:relative, state:syncGitFileState(status), digest:syncGitFileDigest(fingerprint(file)) });
        } else unclassified.push(relative);
      }
      const changed = !stable || previous.some(relative => !after?.files.has(relative));
      const current = after || before;
      return {
        location, worktreeId: current?.identity.id ?? null,
        before: before ? { ...before.tracking, operations: before.operations, conflicts: before.conflicts } : null,
        after: after ? { ...after.tracking, operations: after.operations, conflicts: after.conflicts } : null,
        skipped: [...blocked], previous, generated: generatedProof.map(file => file.path), generatedProof, unclassified, changed,
        previousStatus: [...(before?.files || [])].map(([file, status]) => ({
          path: file, state: syncGitFileState(status),
        })),
      };
    });
  }
  return { owner, observePaths, allows, verify, noteWrites, finish };
}

function signature(observation: Observation) {
  return JSON.stringify([observation.identity.id, observation.tracking, observation.index, observation.operations, observation.conflicts]);
}

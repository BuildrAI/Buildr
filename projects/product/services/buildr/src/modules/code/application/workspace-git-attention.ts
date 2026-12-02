import { performance } from 'node:perf_hooks';
import path from 'node:path';
import fs from 'node:fs/promises';
import { codeGitAsync, parseGitWorktreeRecord } from '@buildr-ai/buildr-harness/workbench';
import { inspectGitCheckoutReadIdentityAsync } from '../../../infrastructure/git/checkout-read-identity.ts';
import { checkoutOperations, indexConflictPaths, parseTracking, readTrackingArgs } from '../../../infrastructure/git/workspace-git-observation.ts';

type Repository = { id: string; name: string; location: string };
type WorktreeRecord = ReturnType<typeof parseGitWorktreeRecord>;
type AttentionKind = 'operation' | 'diverged' | 'ahead' | 'no-upstream' | 'unknown';

export async function readWorkspaceGitAttention(repositories: Repository[]) {
  let incomplete = false;
  const started = performance.now();
  const read = (root: string, args: string[], bound = 64 * 1024) => {
    if (performance.now() - started > 3500) throw new Error('Git 状态读取超过本轮时间预算。');
    return codeGitAsync(root, args, bound).then(value => value.toString('utf8'));
  };
  async function repositoryState(repository: Repository) {
    if (!repository.location) return [];
    const registered = await inspectGitCheckoutReadIdentityAsync(repository.location);
    if (!registered.ok) return [];
    const identity = registered.identity;
    const records = (await read(identity.root, ['worktree', 'list', '--porcelain', '-z'], 1024 * 1024))
      .split('\0\0').filter(Boolean).map(parseGitWorktreeRecord);
    const own = records.find(record => path.resolve(record.declared) === identity.root);
    const ordered = own ? [own, ...records.filter(record => record !== own)] : records;
    if (ordered.length > 32) incomplete = true;
    async function checkoutState(record: WorktreeRecord) {
      if (performance.now() - started > 3500) { incomplete = true; return []; }
      const result = record === own ? registered : await inspectGitCheckoutReadIdentityAsync(record.declared);
      if (!result.ok || result.identity.commonDirectory !== identity.commonDirectory) return [];
      const checkout = result.identity;
      const operations = checkoutOperations(checkout);
      const conflicts = indexConflictPaths(await read(checkout.root, ['ls-files', '-u', '-z'], 256 * 1024));
      const row = { repositoryId: repository.id, repositoryName: repository.name, worktreeId: checkout.id,
        location: checkout.root, branch: record.branch, head: record.head, upstream: null as string | null,
        ahead: null as number | null, behind: null as number | null, operations, conflicts: conflicts.slice(0, 12), conflictCount: conflicts.length };
      const item = (kind: AttentionKind) => [{ ...row, kind }];
      if (operations.length || conflicts.length) {
        if (!row.branch && operations.some(operation => operation.startsWith('变基'))) {
          for (const directory of ['rebase-merge', 'rebase-apply']) {
            const file = path.join(checkout.gitDirectory, directory, 'head-name');
            const stat = await fs.lstat(file).catch(() => null);
            if (!stat?.isFile() || stat.size > 4096) continue;
            const ref = (await fs.readFile(file, 'utf8')).trim();
            if (ref.startsWith('refs/heads/')) { row.branch = ref.slice(11); break; }
          }
        }
        return item('operation');
      }
      // Ordinary linked task branches have their own delivery destination and
      // can run ahead of their starting point while work is in progress.
      if (record !== own || !record.head || /^0+$/.test(record.head)) return [];
      if (!record.branch) return (await read(checkout.root, ['for-each-ref', '--count=1', '--contains', record.head, '--format=%(refname)', 'refs/heads', 'refs/remotes'])).trim()
        ? [] : item('no-upstream');
      const tracking = parseTracking(record.branch, record.head, await read(checkout.root, readTrackingArgs(record.branch)));
      Object.assign(row, { upstream: tracking.upstream, ahead: tracking.ahead, behind: tracking.behind });
      if ((tracking.ahead || 0) > 0) return item(tracking.behind ? 'diverged' : 'ahead');
      if (tracking.ahead === null) {
        // A commit already reachable from a local remote-tracking ref does not
        // need another destination, even when the current branch has none.
        const remoteContains = await read(checkout.root, ['for-each-ref', '--count=1', '--contains', record.head, '--format=%(refname)', 'refs/remotes']);
        if (!remoteContains.trim()) return item(tracking.upstream ? 'unknown' : 'no-upstream');
      }
      return [];
    }
    const items = [];
    for (const record of ordered.slice(0, 32)) {
      try { items.push(...await checkoutState(record)); } catch { incomplete = true; }
    }
    return items;
  }
  let cursor = 0;
  const items: Awaited<ReturnType<typeof repositoryState>> = [];
  await Promise.all(Array.from({ length: Math.min(4, repositories.length) }, async () => {
    while (cursor < repositories.length && cursor < 64 && performance.now() - started <= 3500) {
      const repository = repositories[cursor++];
      try { items.push(...await repositoryState(repository)); } catch { incomplete = true; }
    }
  }));
  incomplete ||= cursor < repositories.length;
  return { items: items.sort((a, b) => a.repositoryName.localeCompare(b.repositoryName) || a.location.localeCompare(b.location)), incomplete };
}

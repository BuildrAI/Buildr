import fs from 'node:fs';
import path from 'node:path';

import type { GitWorktreeObservedCheckout } from '../domain/git-worktree.ts';
import { sameFilesystemPath } from '../../../infrastructure/git/checkout-identity.ts';

type CommandResult = { status: number | null; stdout: string; stderr: string };
type Git = (cwd: string, args: readonly string[]) => CommandResult;
type Registration = { path: string; branch: string | null; locked?: boolean };
type Repository = GitWorktreeObservedCheckout & { sourcePath: string };

function fail(message: string): never {
  throw Object.assign(new Error(message), { code: 'git_worktree_identity_mismatch' });
}

function contains(parent: string, child: string): boolean {
  const relative = path.relative(parent, child);
  return relative === '' || (!path.isAbsolute(relative) && relative !== '..' && !relative.startsWith(`..${path.sep}`));
}

// Resolve existing ancestors as well: a missing checkout below a symlink must not
// be mistaken for a safe, absent target during a retry.
export function assertLiteralWorktreePath(value: string): void {
  if (!path.isAbsolute(value) || path.normalize(value) !== value) fail(`路径必须为规范绝对路径：${value}`);
  let current = value;
  while (true) {
    try {
      if (fs.lstatSync(current).isSymbolicLink()) fail(`路径不能经过符号链接：${value}`);
    } catch (error) {
      if (!(error instanceof Error) || Reflect.get(error, 'code') !== 'ENOENT') throw error;
    }
    const parent = path.dirname(current);
    if (parent === current) break;
    current = parent;
  }
}

export function assertObservedCheckoutSet(observed: GitWorktreeObservedCheckout[], repositories: Repository[], workspaceRoot: string): { groupRoot: string; external: boolean } {
  if (observed.length !== repositories.length) fail('当前对象必须精确包含全部选定的独立仓库。');
  const paths = new Set<string>();
  let external = false;
  let groupRoot: string | null = null;
  for (const item of observed) {
    assertLiteralWorktreePath(item.sourceRepository);
    assertLiteralWorktreePath(item.checkoutPath);
    const expected = repositories.find((entry) => entry.selector === item.selector);
    if (!expected || !sameFilesystemPath(expected.sourceRepository, item.sourceRepository)) fail(`来源与当前声明不符：${item.selector}`);
    // Prefer the full group even for one reported member: siblings may be missing.
    let candidateRoot = item.checkoutPath;
    if (expected.sourcePath !== '.') {
      for (const _part of expected.sourcePath.split('/')) candidateRoot = path.dirname(candidateRoot);
      if (item.checkoutPath !== path.resolve(candidateRoot, expected.sourcePath)) {
        if (observed.length !== 1) fail(`嵌套路径与当前来源不符：${item.selector}`);
        candidateRoot = item.checkoutPath;
        // Only the existing direct layout has legacy combined cleanup semantics.
        external = path.dirname(item.checkoutPath) !== path.join(workspaceRoot, '.worktrees');
      }
    }
    if (groupRoot !== null && candidateRoot !== groupRoot) fail(`嵌套路径与当前来源不符：${item.selector}`);
    groupRoot = candidateRoot;
    if (paths.has(item.checkoutPath)) fail(`检出路径重复：${item.checkoutPath}`);
    paths.add(item.checkoutPath);
    for (const source of repositories) {
      if (contains(item.checkoutPath, source.sourceRepository)) fail(`目标包含保留的来源仓库：${item.selector}`);
    }
  }
  if (!groupRoot || groupRoot === path.parse(groupRoot).root || repositories.some((item) => contains(groupRoot!, item.sourceRepository))) fail('观察组目录不能覆盖文件系统根或保留的来源仓库。');
  return { groupRoot, external };
}

export function assertCurrentCheckoutIdentity(
  record: GitWorktreeObservedCheckout,
  git: Git,
  parseList: (text: string) => Registration[],
  { cleanup = false }: { cleanup?: boolean } = {},
): void {
  assertLiteralWorktreePath(record.sourceRepository);
  assertLiteralWorktreePath(record.checkoutPath);
  const read = (cwd: string, args: string[]): string => {
    const result = git(cwd, args);
    if (result.status !== 0) fail(`无法核对 ${record.selector}：${result.stderr.trim() || args.join(' ')}`);
    return result.stdout.trim();
  };
  if (git(record.sourceRepository, ['check-ref-format', `refs/heads/${record.branch}`]).status !== 0) fail(`无效分支：${record.branch}`);
  const sourceRoot = read(record.sourceRepository, ['rev-parse', '--show-toplevel']);
  if (!sameFilesystemPath(sourceRoot, record.sourceRepository)) fail(`来源不是独立仓库：${record.selector}`);
  const common = path.resolve(record.sourceRepository, read(record.sourceRepository, ['rev-parse', '--git-common-dir']));
  if (contains(record.checkoutPath, record.sourceRepository) || contains(record.checkoutPath, common) || contains(common, record.checkoutPath)) fail(`目标与保留仓库或 Git 元数据重叠：${record.selector}`);
  const sourceBranch = git(record.sourceRepository, ['symbolic-ref', '--quiet', '--short', 'HEAD']);
  if (sourceBranch.status === 0 && sourceBranch.stdout.trim() === record.branch) fail(`不能清理来源当前分支：${record.branch}`);
  const entries = parseList(read(record.sourceRepository, ['worktree', 'list', '--porcelain']));
  const registration = entries.find((entry) => sameFilesystemPath(entry.path, record.checkoutPath));
  if (entries.some((entry) => entry.branch === record.branch && !sameFilesystemPath(entry.path, record.checkoutPath))) fail(`分支仍被其他位置使用：${record.branch}`);
  if (cleanup && registration?.locked) fail(`工作树已锁定：${record.checkoutPath}`);
  if (!fs.existsSync(record.checkoutPath)) {
    if (registration) fail(`路径缺失但仍有 Git 登记：${record.checkoutPath}`);
    return;
  }
  if (!registration || registration.branch !== record.branch) fail(`Git 登记与当前对象不符：${record.selector}`);
  const actualRoot = read(record.checkoutPath, ['rev-parse', '--show-toplevel']);
  const actualCommon = path.resolve(record.checkoutPath, read(record.checkoutPath, ['rev-parse', '--git-common-dir']));
  const actualBranch = read(record.checkoutPath, ['symbolic-ref', '--quiet', '--short', 'HEAD']);
  const gitDir = path.resolve(record.checkoutPath, read(record.checkoutPath, ['rev-parse', '--git-dir']));
  if (!sameFilesystemPath(actualRoot, record.checkoutPath) || !sameFilesystemPath(actualCommon, common) || actualBranch !== record.branch || sameFilesystemPath(gitDir, common)) fail(`当前 Git 身份与来源不符或目标是主目录：${record.selector}`);
}

export function assertNoUnlistedNestedRepositories(repositories: GitWorktreeObservedCheckout[], git: Git, { groupRoot }: { groupRoot?: string } = {}): void {
  const known = new Set(repositories.map((item) => item.checkoutPath));
  const roots = repositories.filter((item) => !repositories.some((parent) => parent !== item && contains(parent.checkoutPath, item.checkoutPath)));
  if (groupRoot) assertLiteralWorktreePath(groupRoot);
  const pending = (groupRoot ? [groupRoot] : roots.map((item) => item.checkoutPath))
    .filter((entry) => fs.existsSync(entry)).map((entry) => ({ path: entry, depth: 0 }));
  const deadline = Date.now() + 5000;
  // 依赖与构建产物不承载登记的嵌套仓库，跳过以免大目录触发观察上限。
  const skipped = new Set(['node_modules', 'build', 'web-dist', 'dist', 'target', 'coverage', '.cache', '.next']);
  const maxDepth = 8;
  let directoryCount = 0;
  let entryCount = 0;
  while (pending.length) {
    if (++directoryCount > 10000 || Date.now() > deadline) fail('工作树嵌套集合超过本次安全观察上限，尚未确认完整集合。');
    const { path: directory, depth } = pending.pop()!;
    const entries: fs.Dirent[] = [];
    const handle = fs.opendirSync(directory);
    try {
      let entry: fs.Dirent | null;
      while ((entry = handle.readSync())) {
        if (++entryCount > 100000 || Date.now() > deadline) fail('工作树嵌套集合超过本次安全观察上限，尚未确认完整集合。');
        entries.push(entry);
      }
    } finally { handle.closeSync(); }
    if (entries.some((entry) => entry.name === '.git') && !known.has(directory)) fail(`清理集合遗漏嵌套 Git 仓库：${directory}`);
    if (['HEAD', 'objects', 'refs'].every((name) => entries.some((entry) => entry.name === name))) {
      const bare = git(directory, ['rev-parse', '--is-bare-repository']);
      if (bare.status === 0 && bare.stdout.trim() === 'true') fail(`清理集合包含嵌套裸 Git 仓库：${directory}`);
    }
    if (depth >= maxDepth) continue;
    for (const entry of entries) {
      if (entry.name === '.git' || entry.name.startsWith('.') || skipped.has(entry.name)) continue;
      if (entry.isDirectory() && !entry.isSymbolicLink()) pending.push({ path: path.join(directory, entry.name), depth: depth + 1 });
    }
  }
}

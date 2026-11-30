import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import childProcess, { execFileSync } from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import { registerGitWorktreeProvider } from '../../src/modules/task/infrastructure/git-worktree-provider.ts';
import { readSourceControlTaskAssociations } from '../../src/modules/code/infrastructure/code-worktree-catalog.ts';

function fixture(t: test.TestContext) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'buildr-evidence-reader-')));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const git = (directory: string, ...args: string[]) => execFileSync('git', ['--no-optional-locks', '-C', directory, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  const repository = (relative: string) => { const directory = path.join(root, relative); fs.mkdirSync(directory, { recursive: true }); git(directory, 'init', '--initial-branch=main'); return directory; };
  repository('.'); const service = repository('repositories/service');
  const services: Record<string, { source: { type: string; path: string } }> = { one: { source: { type: 'git', path: 'repositories/service' } }, two: { source: { type: 'git', path: 'repositories/service' } } };
  let discoveries = 0;
  const provider = registerGitWorktreeProvider({
    assertCanonicalTaskWorkspace: directory => fs.realpathSync(directory),
    readProjectRegistryRecord: () => { discoveries++; return { registry: { migrationRequired: false }, projects: { demo: { source: { type: 'workspace', path: '.' } } } }; },
    readServiceRegistryRecord: () => ({ services }), sameGitIdentity: (left, right) => left === right,
    atomicWriteJson: (file, value) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, JSON.stringify(value)); },
    removePath: file => fs.rmSync(file, { force: true }),
  });
  function evidence(taskId: string, checkoutPath = path.join(root, taskId), extraSource?: string) {
    const member = (sourceRepository: string, selector: string, sourcePath: string) => ({ selector, entityType: selector === 'workspace' ? 'workspace' as const : 'service' as const, sourcePath, sourceRepository, checkoutPath, branch: taskId, startPoint: '0'.repeat(40), head: null, clean: true, registered: true, state: 'ready' as const, diagnostic: null, remote: null, remoteUrl: null });
    return { schemaVersion: 'buildr.git-worktree-evidence/v1' as const, taskId, workspaceRoot: root, branch: taskId, planDigest: 'sha256-' + '0'.repeat(64), status: 'ready' as const, repositories: [member(root, 'workspace', '.'), ...(extraSource ? [member(extraSource, 'service:demo/service', path.relative(root, extraSource))] : [])], effects: [], updatedAt: new Date().toISOString() };
  }
  const write = (taskId: string, checkoutPath?: string, extraSource?: string) => provider.writeGitWorktreeEvidence(root, evidence(taskId, checkoutPath, extraSource));
  return { root, service, services, provider, git, repository, evidence, write, discoveries: () => discoveries, reset: () => { discoveries = 0; } };
}

test('one evidence reader discovers once, reuses realpath roots and reads each current file', t => {
  const f = fixture(t), first = f.write('task-one'); f.write('task-two'); f.reset();
  const original = childProcess.spawnSync, calls: string[][] = [];
  const capture = t.mock.method(childProcess, 'spawnSync', (file: any, args: any, options: any) => { if (file === 'git') calls.push(args); return original(file, args, options); });
  syncBuiltinESMExports();
  let reading: ReturnType<typeof f.provider.createGitWorktreeEvidenceReader>;
  try {
    reading = f.provider.createGitWorktreeEvidenceReader(f.root, { requireComplete: true });
    assert.equal(reading.read('task-one')?.evidence.taskId, 'task-one'); assert.equal(reading.read('task-two')?.evidence.taskId, 'task-two');
  } finally { capture.mock.restore(); syncBuiltinESMExports(); }
  assert.equal(f.discoveries(), 1);
  assert.equal(calls.filter(args => args[args.indexOf('-C') + 1] === f.service && args.slice(-2).join(' ') === 'rev-parse --show-toplevel').length, 1);
  assert.ok(Object.isFrozen(reading.directories));
  fs.writeFileSync(first.file, JSON.stringify({ ...f.evidence('task-one'), branch: 'updated-evidence' }));
  assert.equal(reading.read('task-one')?.evidence.branch, 'updated-evidence');
  assert.equal(reading.read('missing', { optional: true }), null);
  assert.throws(() => reading.read('../escape', { optional: true }), /Invalid task id/);
  const added = f.repository('repositories/added'); f.services.three = { source: { type: 'git', path: 'repositories/added' } };
  const next = f.provider.createGitWorktreeEvidenceReader(f.root, { requireComplete: true });
  assert.equal(f.discoveries(), 2); assert.ok(next.directories.some(directory => directory.startsWith(added + path.sep)));
  assert.ok(!reading.directories.some(directory => directory.startsWith(added + path.sep)));
});

test('reader and single-task entry both reject duplicate evidence and literal-path substitutions', t => {
  const f = fixture(t), stored = f.write('task-one');
  const duplicate = path.join(f.service, '.git', 'buildr', 'task-worktrees', 'task-one.json');
  fs.mkdirSync(path.dirname(duplicate), { recursive: true }); fs.copyFileSync(stored.file, duplicate);
  const reading = f.provider.createGitWorktreeEvidenceReader(f.root, { requireComplete: true });
  const conflict = (error: unknown) => error instanceof Error && Reflect.get(error, 'code') === 'git_worktree_evidence_conflict';
  assert.throws(() => reading.read('task-one'), conflict); assert.throws(() => f.provider.readGitWorktreeEvidence(f.root, 'task-one'), conflict);
  fs.rmSync(duplicate); fs.renameSync(stored.file, stored.file + '.held'); fs.symlinkSync(stored.file + '.held', stored.file);
  assert.throws(() => reading.read('task-one'), /符号链接/);
  assert.throws(() => f.provider.readGitWorktreeEvidence(f.root, 'task-one'), /符号链接/);
});

test('root evidence still discovers retired sources and refuses duplicate records there', t => {
  const f = fixture(t), stored = f.write('retired-task', undefined, f.service);
  delete f.services.one; delete f.services.two;
  const duplicate = path.join(f.service, '.git', 'buildr', 'task-worktrees', 'retired-task.json');
  fs.mkdirSync(path.dirname(duplicate), { recursive: true }); fs.copyFileSync(stored.file, duplicate);
  const reading = f.provider.createGitWorktreeEvidenceReader(f.root, { requireComplete: true });
  assert.ok(!reading.directories.some(directory => directory.startsWith(f.service + path.sep)));
  assert.throws(() => reading.read('retired-task'), (error: unknown) => error instanceof Error && Reflect.get(error, 'code') === 'git_worktree_evidence_conflict');
  fs.rmSync(duplicate); assert.equal(reading.read('retired-task')?.evidence.repositories.length, 2);
});

test('filesystem enumeration lists stored evidence without spawning Git', t => {
  const f = fixture(t);
  f.write('task-one'); f.write('task-two', path.join(f.root, 'trees', 'task-two'), f.service);
  const original = childProcess.spawnSync;
  let gitCalls = 0;
  const capture = t.mock.method(childProcess, 'spawnSync', (file: any, args: any, options: any) => { if (file === 'git') gitCalls += 1; return original(file, args, options); });
  syncBuiltinESMExports();
  try {
    const listed = f.provider.listGitWorktreeEvidence(f.root);
    assert.deepEqual(listed.map(item => item.evidence.taskId).sort(), ['task-one', 'task-two']);
    const retired = path.join(f.service, '.git', 'buildr', 'task-worktrees', 'task-two.json');
    assert.throws(() => { fs.mkdirSync(path.dirname(retired), { recursive: true }); fs.copyFileSync(listed.find(item => item.evidence.taskId === 'task-two')!.file, retired); f.provider.listGitWorktreeEvidence(f.root); }, (error: unknown) => error instanceof Error && Reflect.get(error, 'code') === 'git_worktree_evidence_conflict');
  } finally { capture.mock.restore(); syncBuiltinESMExports(); }
  assert.equal(gitCalls, 0);
});

test('filesystem checkout probe accepts only recorded linked worktrees on their recorded branch', t => {
  const f = fixture(t);
  const checkout = path.join(f.root, 'trees', 'topic');
  f.git(f.root, 'worktree', 'add', '-b', 'task/topic', checkout);
  const record = { sourceRepository: f.root, checkoutPath: checkout, branch: 'task/topic' };
  assert.equal(f.provider.probeGitWorktreeCheckoutFs(record), true);
  assert.equal(f.provider.probeGitWorktreeCheckoutFs({ ...record, branch: 'other' }), false);
  assert.equal(f.provider.probeGitWorktreeCheckoutFs({ ...record, sourceRepository: f.service }), false);
  assert.equal(f.provider.probeGitWorktreeCheckoutFs({ ...record, checkoutPath: f.root }), false);
  const moved = checkout + '.moved';
  fs.renameSync(checkout, moved);
  assert.equal(f.provider.probeGitWorktreeCheckoutFs(record), false);
  fs.renameSync(moved, checkout);
  const gitdir = fs.readFileSync(path.join(checkout, '.git'), 'utf8').replace(/^gitdir:[ \t]*/m, '').trim();
  fs.renameSync(path.join(checkout, '.git'), path.join(checkout, '.git.held'));
  assert.equal(f.provider.probeGitWorktreeCheckoutFs(record), false);
  fs.renameSync(path.join(checkout, '.git.held'), path.join(checkout, '.git'));
  assert.equal(f.provider.probeGitWorktreeCheckoutFs(record), true);
  fs.writeFileSync(path.join(gitdir, 'HEAD'), 'ref: refs/heads/hijacked\n');
  assert.equal(f.provider.probeGitWorktreeCheckoutFs(record), false);
});

test('SCM associations share the provider reader and strict discovery gaps never assert uniqueness', t => {
  const f = fixture(t), checkout = path.join(f.root, 'topic'); fs.mkdirSync(checkout); f.write('topic', checkout);
  const member = { worktreeId: 'checkout-' + 'a'.repeat(64), name: 'topic', location: checkout, isMain: false, isRegistered: false, branch: 'topic', head: null, available: true };
  const repositories = [{ id: 'repo', location: f.root, worktrees: [member] }];
  f.reset();
  const dependencies = { ...f.provider, readTask: (_root: string, id: string) => ({ taskId: id, title: id }) };
  const associated = [...readSourceControlTaskAssociations(f.root, repositories, dependencies).values()][0];
  assert.equal(associated.taskId, 'topic'); assert.equal(f.discoveries(), 1);
  f.services.invalid = { source: { type: 'git', path: 'missing-repository' } };
  assert.throws(() => f.provider.createGitWorktreeEvidenceReader(f.root, { requireComplete: true }), (error: unknown) => error instanceof Error && Reflect.get(error, 'code') === 'git_worktree_evidence_discovery_incomplete');
  const uncertain = [...readSourceControlTaskAssociations(f.root, repositories, dependencies, 'topic').values()][0];
  assert.equal(uncertain.taskId, null); assert.match(uncertain.taskDiagnostic || '', /尚未完整读取/);
});

test('orphan inspection skips git for active checkouts and prune only removes confirmed orphan evidence', t => {
  const f = fixture(t);
  fs.writeFileSync(path.join(f.root, 'base.txt'), 'base\n');
  f.git(f.root, 'add', 'base.txt');
  f.git(f.root, 'commit', '-m', 'base');
  fs.writeFileSync(path.join(f.service, 'svc.txt'), 'svc\n');
  f.git(f.service, 'add', 'svc.txt');
  f.git(f.service, 'commit', '-m', 'svc');

  const activeDir = path.join(f.root, '.worktrees', 'active-task');
  f.git(f.root, 'worktree', 'add', '-b', 'active-task', activeDir);
  f.write('active-task', activeDir);

  const original = childProcess.spawnSync;
  let gitCalls = 0;
  const capture = t.mock.method(childProcess, 'spawnSync', (file: any, args: any, options: any) => {
    if (file === 'git') gitCalls += 1;
    return original(file, args, options);
  });
  syncBuiltinESMExports();
  try {
    const healthy = f.provider.inspectOrphanGitWorktreeEvidence(f.root);
    assert.deepEqual(healthy.items, []);
    assert.deepEqual(healthy.diagnostics, []);
  } finally { capture.mock.restore(); syncBuiltinESMExports(); }
  assert.equal(gitCalls, 0);

  // Confirmed orphan: directory, git registration, and local branch are all absent.
  const orphanDir = path.join(f.root, '.worktrees', 'orphan-task');
  f.git(f.root, 'worktree', 'add', '-b', 'orphan-task', orphanDir);
  f.write('orphan-task', orphanDir);
  f.git(f.root, 'worktree', 'remove', orphanDir);
  f.git(f.root, 'branch', '-D', 'orphan-task');

  // Dangling with local branch still present.
  const branchRetainedDir = path.join(f.root, '.worktrees', 'branch-retained');
  f.git(f.root, 'worktree', 'add', '-b', 'branch-retained', branchRetainedDir);
  f.write('branch-retained', branchRetainedDir);
  f.git(f.root, 'worktree', 'remove', branchRetainedDir);

  // Dangling with prunable Git worktree registration still present (branch absent via detached head).
  const prunableDir = path.join(f.root, '.worktrees', 'prunable-task');
  f.git(f.root, 'worktree', 'add', '--detach', prunableDir);
  f.write('prunable-task', prunableDir);
  fs.rmSync(prunableDir, { recursive: true, force: true });

  // Corrupt JSON evidence must be reported cleanly and preserved.
  const corruptFile = path.join(f.root, '.git', 'buildr', 'task-worktrees', 'corrupt-task.json');
  fs.writeFileSync(corruptFile, '{bad-json');

  // Multi-repo partial orphan (workspace checkout deleted, service checkout still exists on disk).
  const partialRoot = path.join(f.root, '.worktrees', 'partial-multi');
  const partialSvc = path.join(f.root, '.worktrees', 'partial-multi-svc');
  f.git(f.root, 'worktree', 'add', '-b', 'partial-multi', partialRoot);
  f.git(f.service, 'worktree', 'add', '-b', 'partial-multi', partialSvc);
  const partialFile = f.provider.writeGitWorktreeEvidence(f.root, {
    ...f.evidence('partial-multi', partialRoot, f.service),
    repositories: [
      { selector: 'workspace', entityType: 'workspace', sourcePath: '.', sourceRepository: f.root, checkoutPath: partialRoot, branch: 'partial-multi', startPoint: '0'.repeat(40), head: null, clean: true, registered: true, state: 'ready', diagnostic: null, remote: null, remoteUrl: null },
      { selector: 'service:demo/service', entityType: 'service', sourcePath: 'repositories/service', sourceRepository: f.service, checkoutPath: partialSvc, branch: 'partial-multi', startPoint: '0'.repeat(40), head: null, clean: true, registered: true, state: 'ready', diagnostic: null, remote: null, remoteUrl: null },
    ],
  }).file;
  f.git(f.root, 'worktree', 'remove', partialRoot);
  f.git(f.root, 'branch', '-D', 'partial-multi');

  const inspected = f.provider.inspectOrphanGitWorktreeEvidence(f.root);
  assert.equal(inspected.items.find(item => item.taskId === 'orphan-task')?.disposition, 'cleanable');
  const retainedBranch = inspected.items.find(item => item.taskId === 'branch-retained');
  assert.equal(retainedBranch?.disposition, 'retained');
  assert.ok(retainedBranch?.reasons.includes('local-branch-retained'));
  const retainedPrunable = inspected.items.find(item => item.taskId === 'prunable-task');
  assert.equal(retainedPrunable?.disposition, 'retained');
  assert.ok(retainedPrunable?.reasons.includes('worktree-still-registered'));
  const retainedPartial = inspected.items.find(item => item.taskId === 'partial-multi');
  assert.equal(retainedPartial?.disposition, 'retained');
  assert.ok(retainedPartial?.reasons.includes('checkout-still-exists'));
  assert.ok(inspected.diagnostics.some(item => item.code === 'worktree.evidence_invalid' && item.taskId === 'corrupt-task'));

  const dryRun = f.provider.pruneOrphanGitWorktreeEvidence({ workspaceRoot: f.root, dryRun: true });
  assert.equal(dryRun.status, 'ready');
  assert.equal(dryRun.dryRun, true);
  assert.deepEqual(dryRun.candidates.map(item => item.taskId), ['orphan-task']);
  assert.deepEqual(dryRun.removed, []);
  assert.equal(fs.existsSync(path.join(f.root, '.git', 'buildr', 'task-worktrees', 'orphan-task.json')), true);

  assert.equal(f.provider.pruneOrphanGitWorktreeEvidence({ workspaceRoot: f.root, taskId: 'active-task' }).status, 'blocked');
  assert.equal(f.provider.pruneOrphanGitWorktreeEvidence({ workspaceRoot: f.root, taskId: 'branch-retained' }).status, 'blocked');
  assert.equal(f.provider.pruneOrphanGitWorktreeEvidence({ workspaceRoot: f.root, taskId: 'corrupt-task' }).status, 'blocked');

  const pruned = f.provider.pruneOrphanGitWorktreeEvidence({ workspaceRoot: f.root });
  assert.equal(pruned.status, 'cleaned');
  assert.deepEqual(pruned.removed.map(item => item.taskId), ['orphan-task']);
  assert.equal(fs.existsSync(path.join(f.root, '.git', 'buildr', 'task-worktrees', 'orphan-task.json')), false);
  assert.equal(fs.existsSync(path.join(f.root, '.git', 'buildr', 'task-worktrees', 'active-task.json')), true);
  assert.equal(fs.existsSync(path.join(f.root, '.git', 'buildr', 'task-worktrees', 'branch-retained.json')), true);
  assert.equal(fs.existsSync(path.join(f.root, '.git', 'buildr', 'task-worktrees', 'prunable-task.json')), true);
  assert.equal(fs.existsSync(corruptFile), true);
  assert.equal(fs.existsSync(partialFile), true);
  assert.equal(f.provider.pruneOrphanGitWorktreeEvidence({ workspaceRoot: f.root, taskId: 'orphan-task' }).status, 'cleaned');
});

import assert from 'node:assert/strict';
import { spawnSync, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { readWorkspaceGitAttention } from '../../src/modules/code/application/workspace-git-attention.ts';

const service = path.resolve(import.meta.dirname, '../..');
const root = process.env.BUILDR_SMOKE_WORKSPACE_ROOT;
const smoke = process.env.BUILDR_SMOKE_ROOT;
const env = { ...process.env, GIT_CONFIG_NOSYSTEM:'1', GIT_CONFIG_GLOBAL:process.platform === 'win32' ? 'NUL' : '/dev/null', GIT_EDITOR:'true' };

function git(directory: string, args: string[], expected = 0) {
  const result = spawnSync('git', ['-C', directory, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', ...args], {env, encoding:'utf8'});
  assert.equal(result.status, expected, result.stderr);
  return result.stdout.trim();
}

function buildr(args: string[], expected = 0, variables: NodeJS.ProcessEnv = {}) {
  const result = spawnSync(process.execPath, ['bin/buildr.mjs', ...args], { cwd:service, encoding:'utf8', env:{...process.env,...variables} });
  assert.equal(result.status, expected, result.stderr || result.stdout);
  return result.stdout;
}

function write(directory: string, file: string, text: string) {
  const target = path.join(directory, file);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, text);
}

test('workspace sync preserves previous changes and reports real checkout state through rebase and recovery', async () => {
  if (!root || !smoke) {
    const output = execFileSync(process.execPath, ['tools/development/run-isolated-workspace-check.ts', '--script', import.meta.filename],
      {cwd:service, encoding:'utf8', timeout:120_000});
    assert.match(output, /"status":"passed"/u);
    assert.match(output, /"cleanup":"cleaned"/u);
    return;
  }
  buildr(['init', '--target', root, '--name', 'Git state fixture']);
  git(root, ['init', '--initial-branch=main']);
  const gitignore = fs.readFileSync(path.join(root, '.gitignore'), 'utf8').replace('/.worktrees/\n', '');
  write(root, '.gitignore', gitignore + '\n/projects/nested/\n');
  write(root, 'user-tracked.txt', 'baseline\n');
  git(root, ['add', '.']);
  git(root, ['commit', '-m', 'Workspace baseline']);

  const receiptFile = path.join(smoke, 'sync-handoff.json');
  const review = (report: unknown) => {
    fs.writeFileSync(receiptFile, JSON.stringify(report));
    return JSON.parse(buildr(['sync','review','--target',root,'--input',receiptFile,'--json']));
  };
  const sync = (expected = 0) => JSON.parse(buildr(['sync','--adapter','agents-standard','--target',root,'--json'], expected));
  const clean = JSON.parse(buildr(['sync','--adapter','agents-standard','--target',root,'--json'], 0,
    {BUILDR_PRODUCT_DATA_DIR:path.join(smoke,'fresh-product-data')}));
  assert.equal(clean.assets, 'updated');
  assert.deepEqual(clean.repositories[0].previous, []);
  assert.ok(clean.repositories[0].generated.includes('.gitignore'));
  assert.deepEqual(clean.repositories[0].unclassified, []);
  assert.deepEqual(clean.closeoutCandidates[0].paths, ['.gitignore']);
  assert.equal(clean.closeoutCandidates[0].head, git(root, ['rev-parse','HEAD']));
  assert.match(clean.nextActions[0], /task-finish/u);
  assert.ok(clean.handoff.workspace.id);
  assert.equal(clean.handoff.source.entry,'cli');
  const cleanAction = clean.handoff.actions[0];
  assert.equal(cleanAction.kind,'closeout');
  assert.match(cleanAction.files[0].digest,/^[a-f0-9]{64}$/u);
  const cleanReview = review(clean);
  assert.equal(cleanReview.actions[0].state,'ready-for-closeout');
  assert.deepEqual(cleanReview.actions[0].paths,['.gitignore']);
  const generated = fs.readFileSync(path.join(root,'.gitignore'),'utf8');
  write(root,'.gitignore',generated+'# concurrent change\n');
  assert.equal(review(clean).actions[0].state,'review-current');
  write(root,'.gitignore',generated);
  git(root, ['add', '.gitignore']);
  git(root, ['commit', '-m', 'Record generated ignore rules']);

  write(root, 'user-tracked.txt', 'staged by user\n');
  git(root, ['add', 'user-tracked.txt']);
  write(root, 'user-tracked.txt', 'work in progress\n');
  write(root, 'user-untracked.txt', 'user draft\n');
  write(root, '.gitignore', gitignore + '\n/projects/nested/\n');
  git(root, ['add', '.gitignore']);
  git(root, ['commit', '--only', '.gitignore', '-m', 'Legacy ignore rules']);
  const preserved = sync();
  assert.ok(preserved.repositories[0].generated.includes('.gitignore'));
  assert.deepEqual(preserved.repositories[0].previous.sort(), ['user-tracked.txt', 'user-untracked.txt']);
  assert.deepEqual(preserved.closeoutCandidates[0].paths, ['.gitignore']);
  const preservedReview = review(preserved).actions[0];
  assert.equal(preservedReview.state,'ready-for-closeout');
  assert.deepEqual(preservedReview.paths,['.gitignore']);
  assert.equal(fs.readFileSync(path.join(root, 'user-tracked.txt'), 'utf8'), 'work in progress\n');
  assert.equal(git(root, ['show', ':user-tracked.txt']), 'staged by user');
  assert.equal(fs.readFileSync(path.join(root, 'user-untracked.txt'), 'utf8'), 'user draft\n');

  // Two descendants of the same baseline both write the receipt. A failed
  // downstream rebase leaves Git markers and an unmerged index with detached HEAD.
  // The authorized caller rechecks the observed identity and uses the existing
  // Git closeout path. An exact path commit preserves the user's other staging.
  assert.equal(git(root, ['rev-parse','HEAD']), preserved.closeoutCandidates[0].head);
  git(root, ['commit','--only','-m','Record generated asset update','--',...preservedReview.paths]);
  assert.equal(git(root, ['diff-tree','--no-commit-id','--name-only','-r','HEAD']), '.gitignore');
  assert.equal(review(preserved).actions[0].state,'review-current');
  assert.equal(git(root, ['show', ':user-tracked.txt']), 'staged by user');
  git(root, ['add', 'user-tracked.txt', 'user-untracked.txt']);
  git(root, ['commit', '-m', 'Save fixture work']);
  const upstream = path.join(smoke, 'upstream.git');
  fs.mkdirSync(upstream);
  git(upstream, ['init','--bare','--initial-branch=main']);
  git(root, ['remote','add','origin',upstream]);
  git(root, ['push','--set-upstream','origin','main']);
  const remoteCheckout = path.join(smoke, 'upstream-checkout');
  git(smoke, ['clone',upstream,remoteCheckout]);
  const receipt = '.buildr/builtin-receipts.json';
  const original = fs.readFileSync(path.join(root, receipt), 'utf8');
  const replaceReceipt = (directory: string, marker: string) => {
    const value = JSON.parse(original);
    write(directory, receipt, JSON.stringify({ ...value, fixtureMarker:marker }, null, 2) + '\n');
    git(directory, ['add', receipt]);
    git(directory, ['commit','-m',marker]);
  };
  replaceReceipt(root, 'local updated assets');
  replaceReceipt(remoteCheckout, 'remote updated assets');
  git(remoteCheckout, ['push','origin','main']);
  git(root, ['fetch','origin']);
  const taskWorktree = path.join(smoke, 'task-checkout');
  git(root, ['worktree','add','-b','task-in-progress',taskWorktree,'origin/main']);
  write(taskWorktree, 'task.txt', 'legitimate task work\n');
  git(taskWorktree, ['add','task.txt']);
  git(taskWorktree, ['commit','-m','Unpublished task progress']);
  const repositories = [{id:'workspace',name:'Fixture',location:root}];
  const diverged = await readWorkspaceGitAttention(repositories);
  assert.deepEqual(diverged.items.map(item => [item.branch,item.kind,item.ahead,item.behind]), [['main','diverged',1,1]]);
  git(root, ['rebase','origin/main'], 1);
  const conflicted = fs.readFileSync(path.join(root, receipt), 'utf8');
  const status = git(root, ['status','--porcelain']);
  const skipped = sync(1);
  assert.equal(skipped.assets, 'skipped');
  assert.equal(skipped.git, 'pending');
  assert.deepEqual(skipped.repositories[0].after.conflicts, [receipt]);
  assert.equal(skipped.handoff.actions[0].kind,'resolve-operation');
  assert.deepEqual(skipped.handoff.actions[0].conflicts,[receipt]);
  assert.equal(review(skipped).actions[0].state,'blocked-operation');
  assert.equal(fs.readFileSync(path.join(root, receipt), 'utf8'), conflicted);
  assert.equal(git(root, ['status','--porcelain']), status);

  for (let read = 0; read < 2; read++) {
    const actual = await readWorkspaceGitAttention(repositories);
    assert.equal(actual.incomplete, false);
    assert.deepEqual(actual.items.map(item => [item.branch,item.kind,item.conflicts]), [['main','operation',[receipt]]]);
    assert.equal(actual.items[0].worktreeId, skipped.repositories[0].worktreeId);
  }
  // Keep the upstream receipt and finish the isolated rebase.
  git(root, ['rebase','--skip']);
  assert.equal(review(skipped).actions[0].state,'review-current');
  const resolved = await readWorkspaceGitAttention(repositories);
  assert.deepEqual(resolved, {items:[],incomplete:false});
  git(root, ['worktree','remove',taskWorktree]);
});

test('a blocked nested repository is skipped while independently owned workspace assets update', () => {
  if (!root || !smoke) return; // The isolated invocation runs the complete file.
  const workspace = path.join(smoke, 'nested-workspace');
  buildr(['init','--target',workspace,'--name','Independent roots']);
  buildr(['project','create','nested','--target',workspace]);
  git(workspace, ['init','--initial-branch=main']);
  const nested = path.join(workspace,'projects/nested');
  const retired = 'schemaVersion: buildr.project-capabilities/v1\nrequires: []\nbindings: []\nskills: []\n';
  write(nested,'capabilities.yml',retired);
  write(nested,'conflict.txt','base\n');
  git(nested,['init','--initial-branch=main']);
  git(nested,['add','.']);
  git(nested,['commit','-m','Baseline']);
  git(nested,['switch','-c','upstream']);
  write(nested,'conflict.txt','upstream\n');
  git(nested,['commit','-am','Upstream']);
  git(nested,['switch','main']);
  write(nested,'conflict.txt','local\n');
  git(nested,['commit','-am','Local']);
  git(nested,['rebase','upstream'],1);
  const ignore = fs.readFileSync(path.join(workspace,'.gitignore'),'utf8').replace('/.worktrees/\n','');
  write(workspace,'.gitignore',ignore + '\n/projects/nested/\n');
  git(workspace,['add','.']);
  git(workspace,['commit','-m','Legacy workspace baseline']);
  const sync = (expected: number) => JSON.parse(buildr(['sync','--adapter','agents-standard','--target',workspace,'--json'],expected));
  const report = sync(1);
  assert.equal(report.assets,'partial');
  assert.ok(report.repositories.find((repo: {generated:string[]}) => repo.generated.includes('.gitignore')));
  const blocked = report.repositories.find((repo: {location:string}) => repo.location === nested);
  assert.deepEqual(blocked.after.conflicts,['conflict.txt']);
  assert.ok(blocked.skipped.includes('capabilities.yml'));
  assert.equal(fs.readFileSync(path.join(nested,'capabilities.yml'),'utf8'),retired);
  git(nested,['rebase','--skip']);
  git(workspace,['add','.gitignore']);
  git(workspace,['commit','-m','Record workspace assets']);
  const repaired = sync(0);
  assert.equal(repaired.assets,'updated');
  assert.equal(fs.existsSync(path.join(nested,'capabilities.yml')),false);
});

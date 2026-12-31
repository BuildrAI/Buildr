import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  GIT_IN_PROGRESS_OPERATIONS,
  hasGitInProgressOperation,
  readGitInProgressMarkers,
  readGitInProgressOperationLabels,
} from '../../src/workbench/git-in-progress-operations.ts';

function tempGitDir(t: test.TestContext): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'harness-git-ops-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('stale REBASE_HEAD and ordinary pseudo-refs do not trigger in-progress Git operation detection', t => {
  const gitDir = tempGitDir(t);
  assert.equal(hasGitInProgressOperation(gitDir), false);
  assert.deepEqual(readGitInProgressMarkers(gitDir), []);
  assert.deepEqual(readGitInProgressOperationLabels(gitDir), []);

  fs.writeFileSync(path.join(gitDir, 'REBASE_HEAD'), '0123456789abcdef0123456789abcdef01234567\n');
  assert.equal(hasGitInProgressOperation(gitDir), false);
  assert.deepEqual(readGitInProgressMarkers(gitDir), []);
  assert.deepEqual(readGitInProgressOperationLabels(gitDir), []);

  for (const pseudoRef of ['HEAD', 'ORIG_HEAD', 'FETCH_HEAD']) {
    fs.writeFileSync(path.join(gitDir, pseudoRef), '0123456789abcdef0123456789abcdef01234567\n');
  }
  assert.equal(hasGitInProgressOperation(gitDir), false);
  assert.deepEqual(readGitInProgressMarkers(gitDir), []);
  assert.deepEqual(readGitInProgressOperationLabels(gitDir), []);
});

test('all active Git operation markers are detected individually and without reporting REBASE_HEAD', t => {
  for (const entry of GIT_IN_PROGRESS_OPERATIONS) {
    const gitDir = tempGitDir(t);
    const target = path.join(gitDir, entry.marker);
    if (entry.marker === 'rebase-merge' || entry.marker === 'rebase-apply' || entry.marker === 'sequencer') {
      fs.mkdirSync(target);
    } else {
      fs.writeFileSync(target, '0123456789abcdef0123456789abcdef01234567\n');
    }
    fs.writeFileSync(path.join(gitDir, 'REBASE_HEAD'), '0123456789abcdef0123456789abcdef01234567\n');

    assert.equal(hasGitInProgressOperation(gitDir), true, entry.marker);
    assert.deepEqual(readGitInProgressMarkers(gitDir), [entry.marker]);
    assert.deepEqual(readGitInProgressOperationLabels(gitDir), [entry.label]);
  }
});

test('multiple active markers preserve canonical order and dangling symlink markers remain blocked', t => {
  const gitDir = tempGitDir(t);
  fs.mkdirSync(path.join(gitDir, 'rebase-apply'));
  fs.writeFileSync(path.join(gitDir, 'MERGE_HEAD'), 'deadbeef\n');
  fs.mkdirSync(path.join(gitDir, 'rebase-merge'));
  assert.equal(hasGitInProgressOperation(gitDir), true);
  assert.deepEqual(readGitInProgressMarkers(gitDir), ['rebase-merge', 'rebase-apply', 'MERGE_HEAD']);
  assert.deepEqual(readGitInProgressOperationLabels(gitDir), ['变基', '变基或应用补丁', '合并']);

  if (process.platform !== 'win32') {
    const linkDir = tempGitDir(t);
    fs.symlinkSync(path.join(linkDir, 'missing-target'), path.join(linkDir, 'MERGE_HEAD'));
    assert.equal(hasGitInProgressOperation(linkDir), true);
    assert.deepEqual(readGitInProgressMarkers(linkDir), ['MERGE_HEAD']);
    assert.deepEqual(readGitInProgressOperationLabels(linkDir), ['合并']);
  }
});

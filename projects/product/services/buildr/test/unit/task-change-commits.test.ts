import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { findTaskChangeCommits } from '../../src/modules/workbench/infrastructure/task-change-commits.ts';

function git(cwd: string, args: string[]) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_')));
  const result = spawnSync('git', ['-C', cwd, ...args], {
    encoding: 'utf8',
    env: { ...env, GIT_AUTHOR_DATE: '2027-01-01T06:00:00Z', GIT_COMMITTER_DATE: '2027-01-01T06:00:00Z' },
  });
  assert.equal(result.status, 0, `${args.join(' ')}: ${result.stderr}`);
  return result.stdout.trim();
}

function write(root: string, rel: string, content = 'ok\n') {
  const file = path.join(root, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
}

function makeRepo(t: { after: (fn: () => void) => void }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'buildr-change-commits-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  git(dir, ['init', '--initial-branch=dev']);
  git(dir, ['config', 'user.name', 'Test Author']);
  git(dir, ['config', 'user.email', 'test@example.com']);
  write(dir, 'README.md', 'init\n');
  git(dir, ['add', '.']);
  git(dir, ['-c', 'commit.gpgSign=false', 'commit', '-m', 'chore: init']);
  return dir;
}

test('findTaskChangeCommits：无尾注但唯一归属 OpenSpec 变更且含代码改动时准确识别提交', (t) => {
  const root = makeRepo(t);
  write(root, 'projects/product/openspec/changes/archive/2027-01-01-main-chat-scroll/proposal.md', '# scroll\n');
  write(root, 'projects/product/services/buildr-web/src/feed-scroll.ts', 'export const ok = true;\n');
  git(root, ['add', '.']);
  git(root, ['-c', 'commit.gpgSign=false', 'commit', '-m', 'fix(web): 主聊发送指令和接收消息时保留历史阅读位置']);
  const expected = git(root, ['rev-parse', 'HEAD']);

  const found = findTaskChangeCommits({
    workspaceRoot: root,
    taskId: 'main-chat-scroll',
    changes: [{ project: 'product', change: 'main-chat-scroll' }],
    readProjectRoot: (_w, p) => path.join(root, 'projects', p),
    isChangeUnique: () => true,
  });
  assert.deepEqual(found.map((c) => c.hash), [expected]);
  assert.match(found[0]!.repositoryId, /^sha256-[0-9a-f]{64}$/);
});

test('findTaskChangeCommits：跳过他任务尾注、冲突尾注、共享变更、批量变更及纯文档归档提交', (t) => {
  const root = makeRepo(t);
  // 1. Owned by another task via trailer
  write(root, 'projects/product/openspec/changes/archive/2027-01-01-change-a/proposal.md', 'a\n');
  write(root, 'projects/product/services/app/a.ts', 'a\n');
  git(root, ['add', '.']);
  git(root, ['-c', 'commit.gpgSign=false', 'commit', '-m', 'feat: a\n\nBuildr-Task: other-task']);

  // 2. Conflicted trailer
  write(root, 'projects/product/openspec/changes/archive/2027-01-01-change-b/proposal.md', 'b\n');
  write(root, 'projects/product/services/app/b.ts', 'b\n');
  git(root, ['add', '.']);
  git(root, ['-c', 'commit.gpgSign=false', 'commit', '-m', 'feat: b\n\nBuildr-Task: t1\nBuildr-Task: t2']);

  // 3. Bulk commit touching two changes
  write(root, 'projects/product/openspec/changes/archive/2027-01-01-change-c/proposal.md', 'c\n');
  write(root, 'projects/product/openspec/changes/archive/2027-01-01-change-d/proposal.md', 'd\n');
  write(root, 'projects/product/services/app/cd.ts', 'cd\n');
  git(root, ['add', '.']);
  git(root, ['-c', 'commit.gpgSign=false', 'commit', '-m', 'chore: bulk archive']);

  // 4. Docs-only archive commit (no non-openspec file)
  write(root, 'projects/product/openspec/changes/archive/2027-01-01-change-e/tasks.md', '- [x] done\n');
  git(root, ['add', '.']);
  git(root, ['-c', 'commit.gpgSign=false', 'commit', '-m', 'docs: archive e']);

  // 5. Shared change across tasks (isChangeUnique === false)
  write(root, 'projects/product/openspec/changes/archive/2027-01-01-change-f/proposal.md', 'f\n');
  write(root, 'projects/product/services/app/f.ts', 'f\n');
  git(root, ['add', '.']);
  git(root, ['-c', 'commit.gpgSign=false', 'commit', '-m', 'feat: f']);

  for (const change of ['change-a', 'change-b', 'change-c', 'change-e']) {
    assert.deepEqual(
      findTaskChangeCommits({
        workspaceRoot: root,
        taskId: 'owner-task',
        changes: [{ project: 'product', change }],
        readProjectRoot: (_w, p) => path.join(root, 'projects', p),
        isChangeUnique: () => true,
      }),
      [],
      `${change} must not match`,
    );
  }
  assert.deepEqual(
    findTaskChangeCommits({
      workspaceRoot: root,
      taskId: 'owner-task',
      changes: [{ project: 'product', change: 'change-f' }],
      readProjectRoot: (_w, p) => path.join(root, 'projects', p),
      isChangeUnique: () => false,
    }),
    [],
    'shared change must not match',
  );
});

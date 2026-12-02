import fs from 'node:fs';
import path from 'node:path';
import type { GitCheckoutReadIdentity } from './checkout-read-identity.ts';

const gitOperations = [
  // REBASE_HEAD can survive a successful --skip. The state directories
  // distinguish an active rebase or am session from that leftover pseudo-ref.
  ['rebase-merge', '变基'], ['rebase-apply', '变基或应用补丁'],
  ['MERGE_HEAD', '合并'], ['CHERRY_PICK_HEAD', '拣选'], ['REVERT_HEAD', '还原'],
  ['sequencer', '提交序列'], ['BISECT_START', '二分查找'],
] as const;

export function checkoutOperations(identity: GitCheckoutReadIdentity) {
  const exists = (name: string) => !!fs.lstatSync(path.join(identity.gitDirectory, name), { throwIfNoEntry: false });
  return [...new Set(gitOperations.filter(([name]) => exists(name)).map(([, label]) => label))];
}

export type GitTracking = {
  branch: string | null;
  head: string | null;
  upstream: string | null;
  upstreamHead: string | null;
  ahead: number | null;
  behind: number | null;
};

export const readTrackingArgs = (branch: string) => [
  'for-each-ref', '--format=%(refname)%00%(upstream)%00%(upstream:track)', `refs/heads/${branch}`,
];

export function parseTracking(branch: string | null, head: string | null, refs: string): GitTracking {
  const row = refs.split('\n').map(line => line.split('\0')).find(([ref]) => ref === `refs/heads/${branch}`);
  const upstream = row?.[1] || null;
  const track = row?.[2] || '';
  const known = !!(head && upstream && track !== '[gone]');
  return {
    branch, head, upstream, upstreamHead: null,
    ahead: known ? Number(track.match(/ahead (\d+)/)?.[1] || 0) : null,
    behind: known ? Number(track.match(/behind (\d+)/)?.[1] || 0) : null,
  };
}

export function indexConflictPaths(output: string) {
  return [...new Set(output.split('\0').filter(Boolean).map(row => row.slice(row.indexOf('\t') + 1)))];
}

type GitState = GitTracking & { operations: string[]; conflicts: string[] };

export type SyncGitFileProof = { path: string; state: string; digest: string };

export type SyncGitRepository = {
  location: string;
  worktreeId: string | null;
  before: GitState | null;
  after: GitState | null;
  skipped: string[];
  previous: string[];
  previousStatus: Array<{ path: string; state: string }>;
  generated: string[];
  generatedProof: SyncGitFileProof[];
  unclassified: string[];
  changed: boolean;
};

export function syncGitSummary(repository: SyncGitRepository) {
  const { location, after, before, previousStatus, skipped, generated, unclassified, changed } = repository;
  const tracking = after || before;
  const lines = [location + (tracking?.branch ? ' · ' + tracking.branch : '')];
  if (!after) lines.push('  Git 状态未知，请从源代码管理核对。');
  else {
    if (after.operations.length) lines.push('  未结束的 Git 操作：' + after.operations.join('、'));
    if (after.conflicts.length) lines.push('  索引冲突：' + after.conflicts.join('、'));
    if (!after.upstream) lines.push('  未设置上游。');
    else if (after.ahead === null) lines.push('  上游状态未知：' + after.upstream);
    else if (after.ahead || after.behind) lines.push(`  本机观察：领先 ${after.ahead}，落后 ${after.behind}。`);
  }
  if (skipped.length) lines.push('  保留原内容，跳过：' + skipped.join('、'));
  if (previousStatus.length) lines.push('  更新前已有：' + previousStatus.map(({ path, state }) => state + ' ' + path).join('、'));
  if (generated.length) lines.push('  本次生成：' + generated.join('、'));
  if (changed || unclassified.length) lines.push('  Git 现场或文件归属待核对' + (unclassified.length ? '：' + unclassified.join('、') : '。'));
  return lines.join('\n');
}


export type SyncGitHandoffAction = {
  actionId: string;
  kind: 'resolve-operation' | 'inspect' | 'closeout' | 'review-upstream' | 'preserve-existing';
  location: string;
  worktreeId: string | null;
  branch: string | null;
  head: string | null;
  upstream: string | null;
  upstreamHead: string | null;
  paths: string[];
  files: SyncGitFileProof[];
  operations: string[];
  conflicts: string[];
  existing: SyncGitRepository['previousStatus'];
  unclassified: string[];
  skipped: string[];
};

export type SyncGitHandoff = {
  schemaVersion: 'buildr.workspace-sync-handoff/v1';
  updateId: string;
  workspace: { id: string | null; rootPath: string };
  source: { entry: 'cli' | 'workspace-preparation'; productRoot: string; resourceSet: string | null };
  actions: SyncGitHandoffAction[];
  truncated?: boolean;
};

/** Existing web update and preparation observations retain bounded whole actions. */
export function boundedSyncGitHandoff(handoff: SyncGitHandoff, maxBytes = 16000): SyncGitHandoff {
  const actions: SyncGitHandoffAction[] = [];
  let bytes = Buffer.byteLength(JSON.stringify({ ...handoff, actions, truncated: true }));
  for (const action of handoff.actions) {
    bytes += Buffer.byteLength(JSON.stringify(action)) + 1;
    if (bytes > maxBytes) break;
    actions.push(action);
  }
  return { ...handoff, actions, ...(actions.length < handoff.actions.length ? { truncated: true } : {}) };
}

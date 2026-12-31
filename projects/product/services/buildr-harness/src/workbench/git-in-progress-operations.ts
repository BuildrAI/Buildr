import fs from 'node:fs';
import path from 'node:path';

/**
 * Git state entries under a checkout's git directory that indicate an active
 * in-progress operation.
 *
 * REBASE_HEAD is intentionally excluded: Git can leave REBASE_HEAD behind after
 * a successful `git rebase --skip`. Active rebase/am sessions are identified by
 * `rebase-merge` or `rebase-apply` state directories instead.
 */
export const GIT_IN_PROGRESS_OPERATIONS = Object.freeze([
  Object.freeze({ marker: 'rebase-merge', label: '变基' }),
  Object.freeze({ marker: 'rebase-apply', label: '变基或应用补丁' }),
  Object.freeze({ marker: 'MERGE_HEAD', label: '合并' }),
  Object.freeze({ marker: 'CHERRY_PICK_HEAD', label: '拣选' }),
  Object.freeze({ marker: 'REVERT_HEAD', label: '还原' }),
  Object.freeze({ marker: 'sequencer', label: '提交序列' }),
  Object.freeze({ marker: 'BISECT_START', label: '二分查找' }),
] as const);

export type GitInProgressOperationMarker = (typeof GIT_IN_PROGRESS_OPERATIONS)[number]['marker'];
export type GitInProgressOperationLabel = (typeof GIT_IN_PROGRESS_OPERATIONS)[number]['label'];

function hasGitMarker(gitDirectory: string, marker: string): boolean {
  return !!fs.lstatSync(path.join(gitDirectory, marker), { throwIfNoEntry: false });
}

export function readGitInProgressMarkers(gitDirectory: string): GitInProgressOperationMarker[] {
  return GIT_IN_PROGRESS_OPERATIONS
    .filter(({ marker }) => hasGitMarker(gitDirectory, marker))
    .map(({ marker }) => marker);
}

export function hasGitInProgressOperation(gitDirectory: string): boolean {
  return GIT_IN_PROGRESS_OPERATIONS.some(({ marker }) => hasGitMarker(gitDirectory, marker));
}

export function readGitInProgressOperationLabels(gitDirectory: string): GitInProgressOperationLabel[] {
  return [...new Set(
    GIT_IN_PROGRESS_OPERATIONS
      .filter(({ marker }) => hasGitMarker(gitDirectory, marker))
      .map(({ label }) => label),
  )];
}

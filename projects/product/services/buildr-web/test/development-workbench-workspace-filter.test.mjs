import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildWorkbenchWorkspaceSearch,
  normalizeWorkbenchWorkspaceFilter,
  resolveWorkbenchWorkspaceLabel,
} from '../src/features/workbench/development-workbench-workspace-filter.ts';

const WORKSPACE_A = '5CAA9BCF-7548-422D-AE36-509E29DDAF6A';
const WORKSPACE_A_LOWER = WORKSPACE_A.toLowerCase();
const WORKSPACE_B = 'f2f40b71-2382-5906-82bd-76a7927b59f3';

test('normalizeWorkbenchWorkspaceFilter normalizes all, unassigned, UUIDs, and invalid values', () => {
  assert.equal(normalizeWorkbenchWorkspaceFilter(null), 'all');
  assert.equal(normalizeWorkbenchWorkspaceFilter(undefined), 'all');
  assert.equal(normalizeWorkbenchWorkspaceFilter(''), 'all');
  assert.equal(normalizeWorkbenchWorkspaceFilter('all'), 'all');
  assert.equal(normalizeWorkbenchWorkspaceFilter('unassigned'), 'unassigned');
  assert.equal(normalizeWorkbenchWorkspaceFilter(WORKSPACE_A), WORKSPACE_A_LOWER);
  assert.equal(normalizeWorkbenchWorkspaceFilter('invalid-id'), 'all');
});

test('buildWorkbenchWorkspaceSearch updates workspace while preserving status, search, and embed params', () => {
  assert.equal(
    buildWorkbenchWorkspaceSearch('?embed=cindy&status=active&q=Buildr&focus=ref&locate=123', WORKSPACE_A),
    `?embed=cindy&status=active&q=Buildr&workspace=${WORKSPACE_A_LOWER}`,
  );
  assert.equal(
    buildWorkbenchWorkspaceSearch(`?workspace=${WORKSPACE_A_LOWER}&status=review&q=QA`, 'unassigned'),
    '?workspace=unassigned&status=review&q=QA',
  );
  assert.equal(
    buildWorkbenchWorkspaceSearch(`?workspace=${WORKSPACE_A_LOWER}&status=active&q=QA`, 'all'),
    '?status=active&q=QA',
  );
  assert.equal(buildWorkbenchWorkspaceSearch(`?workspace=${WORKSPACE_A_LOWER}`, 'all'), '');
});

test('resolveWorkbenchWorkspaceLabel reflects all, unassigned, matched entry, loading state, and unknown UUIDs', () => {
  const entries = [
    { status: 'ready', workspace: { id: WORKSPACE_A_LOWER, name: 'Cindy' } },
    { status: 'identity_conflict', workspace: { id: WORKSPACE_B, name: 'Conflict Space' } },
  ];
  assert.equal(resolveWorkbenchWorkspaceLabel('all', [], false), '全部工作空间');
  assert.equal(resolveWorkbenchWorkspaceLabel('unassigned', [], false), '未关联');
  assert.equal(resolveWorkbenchWorkspaceLabel(WORKSPACE_A, entries, true), 'Cindy');
  assert.equal(resolveWorkbenchWorkspaceLabel(WORKSPACE_B, entries, false), '正在读取…');
  assert.equal(resolveWorkbenchWorkspaceLabel(WORKSPACE_B, entries, true), WORKSPACE_B.slice(0, 8));
});

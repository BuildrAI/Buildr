import assert from 'node:assert/strict';
import test from 'node:test';
import {
  normalizeWorkbenchWorkspaceFilter,
  readWorkbenchTabFilters,
  rememberWorkbenchTabFilters,
} from '../src/features/workbench/development-workbench-workspace-filter.ts';

const WORKSPACE_A = '5CAA9BCF-7548-422D-AE36-509E29DDAF6A';
const WORKSPACE_A_LOWER = WORKSPACE_A.toLowerCase();

test('normalizeWorkbenchWorkspaceFilter normalizes all, unassigned, UUIDs, and invalid values', () => {
  assert.equal(normalizeWorkbenchWorkspaceFilter(null), 'all');
  assert.equal(normalizeWorkbenchWorkspaceFilter(undefined), 'all');
  assert.equal(normalizeWorkbenchWorkspaceFilter(''), 'all');
  assert.equal(normalizeWorkbenchWorkspaceFilter('all'), 'all');
  assert.equal(normalizeWorkbenchWorkspaceFilter('unassigned'), 'unassigned');
  assert.equal(normalizeWorkbenchWorkspaceFilter(WORKSPACE_A), WORKSPACE_A_LOWER);
  assert.equal(normalizeWorkbenchWorkspaceFilter('invalid-id'), 'all');
});

test('workbench return links restore only the workspace, status and keyword from the current tab', t => {
  const storage = new Map();
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'sessionStorage');
  Object.defineProperty(globalThis, 'sessionStorage', { configurable: true, value: {
    getItem: key => storage.get(key) ?? null,
    setItem: (key, value) => storage.set(key, value),
  } });
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, 'sessionStorage', previous);
    else delete globalThis.sessionStorage;
  });
  assert.equal(readWorkbenchTabFilters(), '');
  rememberWorkbenchTabFilters({ workspace: WORKSPACE_A_LOWER, status: 'review', q: 'QA 检查' });
  const params = new URLSearchParams(readWorkbenchTabFilters());
  assert.deepEqual(Object.fromEntries(params), { workspace: WORKSPACE_A_LOWER, status: 'review', q: 'QA 检查' });
  rememberWorkbenchTabFilters({ workspace: 'all', status: 'open', q: '' });
  assert.equal(readWorkbenchTabFilters(), '');
  rememberWorkbenchTabFilters({ workspace: 'all', status: 'live', q: '' });
  assert.equal(readWorkbenchTabFilters(), '');
  storage.set('buildr.development-workbench.filters', 'focus=ref&task=other&embed=cindy&q=Buildr');
  assert.equal(readWorkbenchTabFilters(), '?q=Buildr');
});

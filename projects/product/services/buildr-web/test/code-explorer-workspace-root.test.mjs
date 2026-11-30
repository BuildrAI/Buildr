import assert from 'node:assert/strict';
import test from 'node:test';
import { registerHooks } from 'node:module';

registerHooks({
  resolve(specifier, context, next) {
    if (context.parentURL?.endsWith('/hooks/useCodeExplorer.ts')) {
      const text =
        specifier === 'react'
          ? ['useCallback', 'useEffect', 'useMemo', 'useRef', 'useState']
              .map((name) => `export const ${name}=(...args)=>globalThis.__explorerHooks.${name}(...args);`)
              .join('\n')
          : specifier === '../api/code-api'
            ? 'export const codeApi=globalThis.__explorerApi;'
            : specifier === './useCodeSourceSelection'
              ? 'export const useCodeSourceSelection=()=>globalThis.__explorerSelection;'
              : specifier === './useSourceControl'
                ? 'export const useSourceControlSummary=()=>globalThis.__explorerSummary;'
                : null;
      if (text) return { url: 'data:text/javascript,' + encodeURIComponent(text), shortCircuit: true };
    }
    if (specifier.endsWith('/api/code-api') && context.parentURL?.includes('/features/code/')) {
      return { url: 'data:text/javascript,' + encodeURIComponent('export const codeApi=globalThis.__explorerApi;'), shortCircuit: true };
    }
    return next(
      specifier.startsWith('.') && context.parentURL?.includes('/features/code/') && !/\.[a-z]+$/u.test(specifier)
        ? specifier + '.ts'
        : specifier,
      context,
    );
  },
});

const settle = async () => {
  for (let i = 0; i < 12; i++) await Promise.resolve();
};
const catalog = {
  repositories: [{ id: 'repo', code: 'repo', name: 'Repo', location: '/ws/repo' }],
  worktrees: [{ id: 'checkout-main', repositoryId: 'repo', groupId: 'main', available: true, path: '/ws/repo', kind: 'main' }],
  worktreeGroups: [{ id: 'main', kind: 'main' }],
  selectedRepositoryIds: ['repo'],
  selectedWorktreeGroupIds: ['main'],
  scopeReason: '显示全部代码库',
  diagnostics: [],
};

const api = {};
globalThis.__explorerApi = api;
globalThis.__explorerSummary = { data: null, versions: {}, check: () => {} };

const { useCodeExplorer } = await import('../src/features/code/hooks/useCodeExplorer.ts');
const { WORKSPACE_ROOT_REPOSITORY_ID } = await import('../src/features/code/code-file-read.ts');
const { codeExplorerNoticesForMode } = await import('../src/features/code/code-explorer-notices.ts');

function mount(viewActive = true) {
  const slots = [];
  const effects = [];
  let cursor = 0;
  const same = (a, b) => a && b && a.length === b.length && a.every((value, index) => Object.is(value, b[index]));
  globalThis.__explorerHooks = {
    useState(initial) {
      const index = cursor++;
      if (!slots[index]) slots[index] = { value: typeof initial === 'function' ? initial() : initial };
      return [slots[index].value, (value) => { slots[index].value = typeof value === 'function' ? value(slots[index].value) : value; }];
    },
    useRef(initial) {
      const index = cursor++;
      return (slots[index] ||= { current: initial });
    },
    useMemo(fn, deps) {
      const index = cursor++;
      if (!same(slots[index]?.deps, deps)) slots[index] = { value: fn(), deps };
      return slots[index].value;
    },
    useCallback(fn, deps) {
      return this.useMemo(() => fn, deps);
    },
    useEffect(fn, deps) {
      const index = cursor++;
      if (!same(slots[index]?.deps, deps)) {
        const old = slots[index];
        slots[index] = { deps };
        effects.push(() => {
          old?.cleanup?.();
          slots[index].cleanup = fn();
        });
      }
    },
  };
  const render = () => {
    cursor = 0;
    const value = useCodeExplorer('ws', '/ws', viewActive);
    effects.splice(0).forEach((fn) => fn());
    return value;
  };
  return {
    render,
    async settleRender() {
      render();
      await settle();
      render();
      await settle();
      return render();
    },
    dispose() {
      slots.forEach((slot) => slot?.cleanup?.());
      delete globalThis.__explorerHooks;
    },
  };
}

test('useCodeExplorer defaults to workspace root, switches to repositories on demand and returns cleanly', async () => {
  const dirCalls = [];
  globalThis.__explorerSelection = { selection: null, getSelection: () => null, select: () => {} };
  api.repositories = async () => catalog;
  api.directory = async (_ws, input) => {
    dirCalls.push(input);
    return {
      source: { repositoryId: input.repositoryId, checkoutId: input.checkoutId || null, location: '/ws', version: '当前文件', kind: 'workspace' },
      path: input.path || '',
      entries: [{ path: '.agents', kind: 'directory', ignored: false }],
      truncated: false,
      readAt: new Date().toISOString(),
    };
  };
  api.editorFile = async (_ws, selector) => ({
    selector,
    kind: 'markdown',
    content: '# Skill\n',
    revision: 'rev-1',
    observedAt: new Date().toISOString(),
    sizeBytes: 8,
    rootPath: '/ws',
    versionLabel: '当前文件',
  });

  const h = mount(true);
  try {
    let state = await h.settleRender();
    assert.equal(state.browseMode, 'workspace');
    assert.equal(state.sources.length, 1);
    assert.equal(state.sources[0].kind, 'workspace');
    assert.equal(state.sources[0].source.repositoryId, WORKSPACE_ROOT_REPOSITORY_ID);
    assert.equal(dirCalls[0].repositoryId, WORKSPACE_ROOT_REPOSITORY_ID);
    assert.equal(dirCalls[0].path, '');

    state.enterRepositoriesMode();
    state = await h.settleRender();
    assert.equal(state.browseMode, 'repositories');
    assert.equal(state.sources[0].kind, 'repository');
    assert.equal(state.sources[0].source.repositoryId, 'repo');

    state.resetToWorkspaceRoot();
    state = await h.settleRender();
    assert.equal(state.browseMode, 'workspace');
    assert.equal(state.sources[0].kind, 'workspace');

    await state.applyEntry({
      origin: 'explorer',
      file: { repositoryId: WORKSPACE_ROOT_REPOSITORY_ID, path: '.agents/skills/demo/SKILL.md' },
      from: { pathname: '/workspaces/ws/code/explorer', search: '', hash: '', state: null },
    });
    state = await h.settleRender();
    assert.equal(state.browseMode, 'workspace');
    assert.equal(state.active?.repositoryId, WORKSPACE_ROOT_REPOSITORY_ID);
    assert.equal(state.active?.path, '.agents/skills/demo/SKILL.md');

    await state.applyEntry({
      origin: 'task',
      file: { repositoryId: 'repo', checkoutId: 'checkout-main', path: 'README.md' },
      from: { pathname: '/workspaces/ws/tasks/t1', search: '', hash: '', state: null },
    });
    state = await h.settleRender();
    assert.equal(state.browseMode, 'repositories');
    assert.equal(state.active?.repositoryId, 'repo');
  } finally {
    h.dispose();
  }
});

test('source-control selection switches explorer out of workspace mode into repositories mode', async () => {
  globalThis.__explorerSelection = {
    selection: { sequence: 1, origin: 'source-control', targets: [{ repositoryId: 'repo', checkoutId: 'checkout-main' }] },
    getSelection: () => null,
    select: () => {},
  };
  api.repositories = async () => catalog;
  api.directory = async (_ws, input) => ({
    source: { repositoryId: input.repositoryId, checkoutId: null, location: '/ws', version: '当前文件', kind: 'workspace' },
    path: input.path || '',
    entries: [],
    truncated: false,
    readAt: new Date().toISOString(),
  });

  const h = mount(true);
  try {
    const state = await h.settleRender();
    assert.equal(state.browseMode, 'repositories');
    assert.equal(state.sources[0].kind, 'repository');
  } finally {
    h.dispose();
  }
});

test('workspace browse mode keeps only directory and search notices out of the tree while repositories mode preserves all notices', () => {
  const diagnostics = {
    updateDiagnostics: ['update failed'],
    readDiagnostics: ['status failed'],
    sourceDiagnostics: ['任务 release-0.1.0-rc.68 的目录已不存在'],
    searchDiagnostics: ['search partial'],
    directoryDiagnostics: ['dir failed'],
  };
  const workspaceNotices = codeExplorerNoticesForMode('workspace', diagnostics);
  assert.deepEqual(workspaceNotices.map((item) => item.kind), ['search', 'directories']);
  assert.deepEqual(workspaceNotices[0].details, ['search partial']);
  assert.deepEqual(workspaceNotices[1].details, ['dir failed']);

  const repoNotices = codeExplorerNoticesForMode('repositories', diagnostics);
  assert.deepEqual(repoNotices.map((item) => item.kind), ['updates', 'status', 'sources', 'search', 'directories']);
  assert.deepEqual(repoNotices[2].details, ['任务 release-0.1.0-rc.68 的目录已不存在']);
});

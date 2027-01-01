import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createModelAccess } from '../../src/model-access/application.ts';
import { createCustomModelProvider } from '../../src/model-access/providers/custom.ts';
import { createMagpieModelProvider } from '../../src/model-access/providers/magpie.ts';
import type { ExecutorDescriptor } from '../../src/contracts.ts';

function executor(id: string, exclusive = false, sourceProviders: string[] = []): ExecutorDescriptor {
  return {
    id,
    label: id,
    description: id,
    capabilities: { text: true, images: true, tools: true, approval: true, questions: true, history: true, steering: false },
    modelPolicy: exclusive
      ? { account: 'native', native: { sourceProviders, exclusive: true, binding: 'account-identity' } }
      : { account: 'source-required', gateway: { protocol: 'responses' } },
  } as unknown as ExecutorDescriptor;
}

test('executorPreferences and defaultModel persist, validate compatibility, and clean up on remove', async () => {
  const root = mkdtempSync(join(tmpdir(), 'buildr-model-exp-'));
  try {
    const customProvider = createCustomModelProvider({
      fetch: async () => new Response(JSON.stringify({ data: [{ id: 'm1', owned_by: 'local' }] }), { status: 200, headers: { 'content-type': 'application/json' } }),
    });
    const exclusiveProvider = {
      id: 'native-antigravity',
      label: 'Google AI',
      sharing: { kind: 'executor-exclusive' as const, executors: ['antigravity'], reason: '仅限 Antigravity' },
      inference: 'none' as const,
      async open() {
        return {
          protocol: 'responses' as const,
          async inspect() { return { status: 'ready' as const, identity: 'g1', models: [{ id: 'gemini-pro', label: 'Gemini Pro', images: true, tools: true }] }; },
          async beginLogin() {},
          async cancelLogin() {},
          async infer() { return Response.json({ error: 'unsupported' }, { status: 501 }); },
          async close() {},
        };
      },
    };
    const executors = [executor('codex'), executor('claude-code'), executor('antigravity', true, ['native-antigravity'])];
    const access = createModelAccess({ root, providers: [customProvider, exclusiveProvider], executors });
    const created = await access.accounts.add({
      provider: 'custom',
      custom: { label: 'Local Test', baseUrl: 'http://127.0.0.1:11434/v1', protocol: 'chat-completions', useApiKey: false, models: [{ id: 'm1' }] },
    });
    const updated = await access.accounts.setExecutorPreference(created.id, { expectedRevision: created.revision, connectionId: 'claude-code' });
    assert.equal(updated.preferredExecutor, 'claude-code');
    assert.equal(access.accounts.defaults().executorPreferences[created.id], 'claude-code');
    assert.equal(access.catalog.list().models.find(m => m.accountId === created.id)?.preferredExecutor, 'claude-code');

    await access.accounts.saveDefaultModel({
      defaultModel: {
        modelAccountId: created.id,
        modelAccountIdentity: updated.identity,
        model: 'm1',
        connectionId: 'codex',
        executorOverride: true,
      },
    });
    assert.equal(access.accounts.defaults().defaultModel?.connectionId, 'codex');
    assert.equal(access.accounts.defaults().defaultModel?.executorOverride, true);
    assert.equal(access.accounts.defaults().executorPreferences[created.id], 'claude-code');

    // Exclusive provider rejects incompatible executor
    const gAccount = await access.accounts.add({ provider: 'native-antigravity' });
    await assert.rejects(
      () => access.accounts.setExecutorPreference(gAccount.id, { expectedRevision: gAccount.revision, connectionId: 'codex' }),
      /仅限 Antigravity/,
    );

    // Clear preference back to auto
    const cleared = await access.accounts.setExecutorPreference(updated.id, { expectedRevision: updated.revision, connectionId: null });
    assert.equal(cleared.preferredExecutor, undefined);

    // Re-set then remove clears executorPreferences
    const reSet = await access.accounts.setExecutorPreference(cleared.id, { expectedRevision: cleared.revision, connectionId: 'claude-code' });
    await access.accounts.remove(reSet.id, { expectedRevision: reSet.revision });
    assert.equal(access.accounts.defaults().executorPreferences[reSet.id], undefined);
    await access.close();
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('testCustom probes without saving and distinguishes ok / no-catalog / auth-failed / unreachable', async () => {
  let mode: 'ok' | 'no-catalog' | 'auth' | 'fail' = 'ok';
  const customProvider = createCustomModelProvider({
    fetch: async () => {
      if (mode === 'ok') return new Response(JSON.stringify({ data: [{ id: 'qwen2.5:14b' }] }), { status: 200, headers: { 'content-type': 'application/json' } });
      if (mode === 'no-catalog') return new Response('not found', { status: 404 });
      if (mode === 'auth') return new Response('unauthorized', { status: 401 });
      throw new Error('ECONNREFUSED');
    },
  });
  const ok = await customProvider.testCustom!({ baseUrl: 'http://127.0.0.1:11434/v1', protocol: 'chat-completions', useApiKey: false });
  assert.equal(ok.status, 'ok');
  assert.deepEqual(ok.models.map(m => m.id), ['qwen2.5:14b']);

  mode = 'no-catalog';
  assert.equal((await customProvider.testCustom!({ baseUrl: 'http://127.0.0.1:11434/v1', protocol: 'chat-completions', useApiKey: false })).status, 'no-catalog');

  mode = 'auth';
  assert.equal((await customProvider.testCustom!({ baseUrl: 'http://127.0.0.1:11434/v1', protocol: 'chat-completions', useApiKey: true, apiKey: 'sk-test' })).status, 'auth-failed');

  mode = 'fail';
  assert.equal((await customProvider.testCustom!({ baseUrl: 'http://127.0.0.1:11434/v1', protocol: 'chat-completions', useApiKey: false })).status, 'unreachable');
});

test('magpie probeGateway distinguishes not-installed, installed-stopped, running-no-upstream, running-models, and wrong-service', async () => {
  const root = mkdtempSync(join(tmpdir(), 'buildr-magpie-probe-'));
  try {
    let installed = false;
    let state: 'none' | 'wrong' | 'empty' | 'models' = 'none';
    const provider = createMagpieModelProvider({
      root,
      configuredOrigin: async () => undefined,
      installation: {
        address: async () => 'http://127.0.0.1:43210',
        installed: async () => installed,
        prepareStatus: () => ({ phase: 'idle', downloadedBytes: 0, totalBytes: null, percent: null, message: '', updatedAt: new Date(0).toISOString() }),
        start: async () => 'http://127.0.0.1:43210',
        open: async () => {},
      },
      fetch: async (url) => {
        const href = String(url);
        if (state === 'none') throw new Error('ECONNREFUSED');
        if (state === 'wrong') return new Response('other service', { status: 200 });
        if (href.endsWith('/api/hello')) return new Response(JSON.stringify({ name: 'magpie', version: '0.1.4708' }), { status: 200 });
        if (href.endsWith('/v1/models')) return new Response(JSON.stringify({ data: state === 'models' ? [{ id: 'gpt-5', owned_by: 'codex' }] : [] }), { status: 200 });
        return new Response('not found', { status: 404 });
      },
    });
    assert.equal((await provider.probeGateway!(undefined)).state, 'not-installed');
    installed = true;
    assert.equal((await provider.probeGateway!(undefined)).state, 'installed-stopped');
    state = 'wrong';
    assert.equal((await provider.probeGateway!('http://127.0.0.1:43210')).state, 'wrong-service');
    state = 'empty';
    assert.equal((await provider.probeGateway!(undefined)).state, 'running-no-upstream');
    state = 'models';
    const res = await provider.probeGateway!(undefined);
    assert.equal(res.state, 'running-models');
    assert.equal(res.modelCount, 1);
    assert.equal(provider.prepareGatewayStatus!().phase, 'idle');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('per-model executor override persists, validates exclusivity, and dynamically updates non-overridden global default', async () => {
  const root = mkdtempSync(join(tmpdir(), 'buildr-model-exec-override-'));
  try {
    const customProvider = createCustomModelProvider({
      fetch: async () => new Response(JSON.stringify({ data: [{ id: 'm1' }, { id: 'm2' }] }), { status: 200, headers: { 'content-type': 'application/json' } }),
    });
    const exclusiveProvider = {
      id: 'native-antigravity',
      label: 'Google AI',
      sharing: { kind: 'executor-exclusive' as const, executors: ['antigravity'], reason: '仅限 Antigravity' },
      inference: 'none' as const,
      async open() {
        return {
          protocol: 'responses' as const,
          async inspect() { return { status: 'ready' as const, identity: 'g1', models: [{ id: 'gemini-pro', label: 'Gemini Pro', images: true, tools: true }] }; },
          async beginLogin() {},
          async cancelLogin() {},
          async infer() { return Response.json({ error: 'unsupported' }, { status: 501 }); },
          async close() {},
        };
      },
    };
    const executors = [executor('codex'), executor('claude-code'), executor('dsh'), executor('antigravity', true, ['native-antigravity'])];
    const access = createModelAccess({ root, providers: [customProvider, exclusiveProvider], executors });
    const created = await access.accounts.add({
      provider: 'custom',
      custom: { label: 'Gateway Test', baseUrl: 'http://127.0.0.1:11434/v1', protocol: 'chat-completions', useApiKey: false, models: [{ id: 'm1' }, { id: 'm2' }] },
    });
    const withProviderPref = await access.accounts.setExecutorPreference(created.id, { expectedRevision: created.revision, connectionId: 'codex' });
    await access.accounts.saveDefaultModel({
      defaultModel: {
        modelAccountId: created.id,
        modelAccountIdentity: withProviderPref.identity,
        model: 'm1',
        connectionId: 'codex',
        executorOverride: false,
      },
    });
    assert.equal(access.accounts.defaults().defaultModel?.connectionId, 'codex');

    // Changing supplier default executor immediately updates non-overridden global default!
    const changedProvider = await access.accounts.setExecutorPreference(created.id, { expectedRevision: withProviderPref.revision, connectionId: 'claude-code' });
    assert.equal(access.accounts.defaults().defaultModel?.connectionId, 'claude-code');

    // Per-model override beats supplier default for m1, while m2 continues following supplier default
    const withModelOverride = await access.accounts.preferences(created.id, {
      expectedRevision: changedProvider.revision,
      models: [{ id: 'm1', enabled: true, preferredExecutor: 'dsh' }],
    });
    assert.equal(access.accounts.defaults().defaultModel?.connectionId, 'dsh');
    const catM1 = access.catalog.list().models.find(m => m.accountId === created.id && m.modelId === 'm1');
    const catM2 = access.catalog.list().models.find(m => m.accountId === created.id && m.modelId === 'm2');
    assert.equal(catM1?.preferredExecutor, 'dsh');
    assert.equal(catM1?.modelPreferredExecutor, 'dsh');
    assert.equal(catM1?.providerPreferredExecutor, 'claude-code');
    assert.equal(catM2?.preferredExecutor, 'claude-code');
    assert.equal(catM2?.modelPreferredExecutor, undefined);

    // Resetting per-model override to null returns m1 & global default to supplier default (claude-code)
    await access.accounts.preferences(created.id, {
      expectedRevision: withModelOverride.revision,
      models: [{ id: 'm1', preferredExecutor: null }],
    });
    assert.equal(access.accounts.defaults().defaultModel?.connectionId, 'claude-code');

    // Exclusive provider rejects incompatible per-model executor override
    const agy = await access.accounts.add({ provider: 'native-antigravity' });
    const agyChecked = await access.accounts.check(agy.id);
    await assert.rejects(
      () => access.accounts.preferences(agy.id, { expectedRevision: agyChecked.revision, models: [{ id: 'gemini-pro', preferredExecutor: 'codex' }] }),
      err => (err as { code?: string }).code === 'agent_model_source_unsupported',
    );
    await access.close();
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

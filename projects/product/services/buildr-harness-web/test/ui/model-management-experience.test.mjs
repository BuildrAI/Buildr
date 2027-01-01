import assert from 'node:assert/strict';
import test from 'node:test';
import { modelRoutes } from '../../src/lib/model-routes.ts';
import { evaluateProviderStatus, hasUsableModel, providerSubtitle, resolveModelExecutor } from '../../src/features/agent-conversations/provider-status.ts';
import { DIRECT_SUPPLIER_CATALOG, LOCAL_MODEL_PRESETS, ONBOARDING_CATEGORIES } from '../../src/features/agent-conversations/provider-presets.ts';
import { modelSourceViews } from '../../src/features/agent-conversations/account-model-view.ts';
import { modelDefaults, resolveSharedDefaultChoice } from '../../src/features/agent-conversations/conversation-preferences.ts';
import { previewModelPreferences } from '../../src/features/agent-conversations/model-preference-queue.ts';
import { isCustomEndpointDirty, isModelSettingsDirty, normalizeUrlInput, resolveModalClose } from '../../src/features/agent-conversations/model-modal-guard.ts';

const codex = { id: 'codex', label: 'Codex', enabled: true, configPath: '/x', status: 'ready', models: [], capabilities: { text: true }, modelPolicy: { gateway: { protocol: 'responses' } } };
const claude = { id: 'claude-code', label: 'Claude Code', enabled: true, configPath: '/x', status: 'ready', models: [], capabilities: { text: true }, modelPolicy: { gateway: { protocol: 'anthropic-messages' } } };
const dsh = { id: 'dsh', label: 'DSH', enabled: true, configPath: '/x', status: 'ready', models: [], capabilities: { text: true }, modelPolicy: { gateway: { protocol: 'anthropic-messages' } } };
const antigravity = { id: 'antigravity', label: 'Antigravity', enabled: true, configPath: '/x', status: 'ready', models: [], capabilities: { text: true }, modelPolicy: { native: { sourceProviders: ['native-antigravity'], exclusive: true, binding: 'account-identity' } } };
const antigravityMissing = { ...antigravity, enabled: false, configPath: undefined, status: 'not-authenticated' };

function source(overrides = {}) {
  return {
    id: 'acc-1',
    sourceEnabled: true,
    provider: 'openai',
    providerLabel: 'ChatGPT API',
    accountLabel: 'ChatGPT API',
    modeLabel: 'API Key',
    planLabel: 'API Key',
    authType: 'api-key',
    credentialConfigured: true,
    status: 'ready',
    models: [{ id: 'gpt-5', label: 'GPT-5', family: 'GPT', enabled: true, available: true }],
    windows: [],
    observedLabel: '刚刚',
    ...overrides,
  };
}

test('providerSubtitle deduplicates identical API Key labels and overlapping personal account text', () => {
  const s = source();
  assert.equal(providerSubtitle(s), 'API Key');
  assert.equal(providerSubtitle(source({ accountLabel: 'Google 个人账号（agy 未公开邮箱）', planLabel: 'Google AI Pro', modeLabel: '个人账号' })), 'Google 个人账号（agy 未公开邮箱）');
  assert.equal(providerSubtitle(source({ accountLabel: 'alice@example.com', planLabel: 'Pro', modeLabel: '订阅账号' })), '订阅账号 · alice@example.com');
  assert.equal(providerSubtitle(source({ provider: 'magpie', modeLabel: 'Responses', planLabel: '本机网关' })), '聚合网关');
});

test('modelRoutes ranks Claude API to claude-code, respects preferredExecutor, and frees non-exclusive Gemini', () => {
  assert.equal(modelRoutes({ provider: 'anthropic', modelId: 'claude-sonnet-4' }, [codex, dsh, claude])[0].id, 'claude-code');
  assert.equal(modelRoutes({ provider: 'anthropic', modelId: 'claude-sonnet-4', preferredExecutor: 'dsh' }, [codex, dsh, claude])[0].id, 'dsh');
  const magpieGemini = modelRoutes({ provider: 'magpie', modelId: 'gemini-2.5-pro', sharing: { kind: 'gateway' } }, [codex, dsh, claude]);
  assert.deepEqual(magpieGemini.map(r => r.id), ['codex', 'dsh', 'claude-code']);
  const nativeGemini = modelRoutes({ provider: 'native-antigravity', modelId: 'gemini-2.5-pro', sharing: { kind: 'executor-exclusive', executors: ['antigravity'] } }, [codex, antigravity]);
  assert.deepEqual(nativeGemini.map(r => r.id), ['antigravity']);
});

test('evaluateProviderStatus accurately distinguishes all real availability states', () => {
  assert.equal(evaluateProviderStatus(source({ sourceEnabled: false }), [codex]).state, 'disabled');
  assert.equal(evaluateProviderStatus(source({ loginPending: true }), [codex]).state, 'login-pending');
  assert.equal(evaluateProviderStatus(source({ status: 'failed', diagnostic: '超时' }), [codex]).state, 'unavailable');
  assert.equal(evaluateProviderStatus(source({ status: 'not-authenticated', credentialConfigured: false }), [codex]).state, 'needs-login');

  const magpieNoUpstream = evaluateProviderStatus(source({ provider: 'magpie', providerLabel: 'Magpie', models: [] }), [codex]);
  assert.equal(magpieNoUpstream.state, 'needs-upstream');
  assert.equal(magpieNoUpstream.actionLabel, '去配置');

  const noEnabled = evaluateProviderStatus(source({ models: [{ id: 'gpt-5', label: 'GPT-5', family: 'GPT', enabled: false, available: true }] }), [codex]);
  assert.equal(noEnabled.state, 'needs-models');
  assert.equal(noEnabled.actionLabel, '启用模型');

  const noExecutor = evaluateProviderStatus(source(), []);
  assert.equal(noExecutor.state, 'needs-executor');
  assert.equal(noExecutor.actionLabel, '安装执行器');

  const fixedMissing = evaluateProviderStatus(source({
    provider: 'antigravity',
    providerLabel: 'Google AI',
    program: 'missing',
    sharing: { kind: 'executor-exclusive', executors: ['antigravity'], reason: '仅支持 Antigravity' },
  }), [antigravityMissing]);
  assert.equal(fixedMissing.state, 'needs-executor');
  assert.equal(fixedMissing.isFixedExecutor, true);

  const ready = evaluateProviderStatus(source(), [codex]);
  assert.equal(ready.state, 'ready');
  assert.equal(ready.actionLabel, '管理');
});

test('hasUsableModel only exits onboarding when a truly usable model exists', () => {
  assert.equal(hasUsableModel([source({ models: [{ id: 'm', label: 'm', family: '其他', enabled: false, available: true }] })], [codex], 0), false);
  assert.equal(hasUsableModel([source()], [], 0), false);
  assert.equal(hasUsableModel([source()], [codex], 0), true);
  assert.equal(hasUsableModel([], [], 1), true);
});

test('onboarding categories and local model presets cover required options', () => {
  assert.deepEqual(ONBOARDING_CATEGORIES.map(c => c.id), ['native', 'fixed', 'magpie', 'custom']);
  assert.deepEqual(LOCAL_MODEL_PRESETS.map(p => p.id), ['ollama', 'lm-studio', 'vllm']);
  for (const preset of LOCAL_MODEL_PRESETS) {
    assert.equal(preset.useApiKey, false);
    assert.match(preset.baseUrl, /^http:\/\/127\.0\.0\.1:\d+\/v1$/);
  }
});

test('modelSourceViews never labels unauthenticated or expired accounts as 已登录', () => {
  const rows = modelSourceViews([
    { id: 'native-qoder', identity: 'qoder', provider: 'native-qoder', connectionId: 'qoder', label: 'Qoder', revision: 'r1', enabled: true, status: 'not-authenticated', models: [] },
    { id: 'native-qoder-cn', identity: 'qoder-cn', provider: 'native-qoder-cn', connectionId: 'qoder-cn', label: 'Qoder CN', revision: 'r1', enabled: true, status: 'expired', models: [] },
    { id: 'native-codex', identity: 'codex', provider: 'native-codex', connectionId: 'codex', label: 'ChatGPT', revision: 'r1', enabled: true, status: 'ready', models: [] },
  ], []);
  const qoder = rows.find(r => r.id === 'native-qoder');
  const qoderCn = rows.find(r => r.id === 'native-qoder-cn');
  const codexRow = rows.find(r => r.id === 'native-codex');
  assert.equal(qoder.planLabel, '—');
  assert.notEqual(providerSubtitle(qoder), '已登录');
  assert.equal(qoderCn.planLabel, '—');
  assert.equal(codexRow.planLabel, '已登录');
});

test('resolveModelExecutor enforces fixed -> model -> provider -> auto priority', () => {
  const magpieSrc = source({ id: 'm1', provider: 'magpie', preferredExecutor: 'codex' });
  const rAuto = resolveModelExecutor({ id: 'gpt-5', label: 'GPT-5' }, { ...magpieSrc, preferredExecutor: undefined }, [codex, dsh, claude]);
  assert.equal(rAuto.source, 'auto');
  assert.equal(rAuto.effective.id, 'codex');

  const rProvider = resolveModelExecutor({ id: 'gpt-5', label: 'GPT-5' }, magpieSrc, [codex, dsh, claude]);
  assert.equal(rProvider.source, 'provider');
  assert.equal(rProvider.effective.id, 'codex');

  const rModel = resolveModelExecutor({ id: 'claude-sonnet-4', label: 'Claude', preferredExecutor: 'dsh' }, magpieSrc, [codex, dsh, claude]);
  assert.equal(rModel.source, 'model');
  assert.equal(rModel.effective.id, 'dsh');

  const agySrc = source({ id: 'g1', provider: 'antigravity', sharing: { kind: 'executor-exclusive', executors: ['antigravity'], reason: '固定' } });
  const rFixed = resolveModelExecutor({ id: 'gemini-pro', preferredExecutor: 'codex' }, agySrc, [codex, antigravity]);
  assert.equal(rFixed.source, 'fixed');
  assert.equal(rFixed.effective.id, 'antigravity');
});

test('resolveSharedDefaultChoice dynamically follows supplier and per-model executor changes unless explicitly overridden', () => {
  const baseCatalog = [{
    accountId: 'magpie-1',
    accountIdentity: 'id-1',
    accountRevision: 'r1',
    provider: 'magpie',
    modelId: 'openai/gpt-5',
    label: 'GPT-5',
    available: true,
    enabled: true,
    sharing: { kind: 'gateway' },
    providerPreferredExecutor: 'claude-code',
    preferredExecutor: 'claude-code',
  }];
  const shared = {
    version: 1,
    connectionId: 'codex', // stale saved value!
    modelAccountId: 'magpie-1',
    modelAccountIdentity: 'id-1',
    model: 'openai/gpt-5',
    executorOverride: false,
  };
  assert.equal(resolveSharedDefaultChoice(shared, [codex, dsh, claude], baseCatalog)?.connectionId, 'claude-code');
  assert.equal(modelDefaults([codex, dsh, claude], baseCatalog)[0].executorSource, 'provider');

  const withModelOverride = [{ ...baseCatalog[0], modelPreferredExecutor: 'dsh', preferredExecutor: 'dsh' }];
  assert.equal(resolveSharedDefaultChoice(shared, [codex, dsh, claude], withModelOverride)?.connectionId, 'dsh');
  assert.equal(modelDefaults([codex, dsh, claude], withModelOverride)[0].executorSource, 'model');

  const explicitOverride = { ...shared, executorOverride: true, connectionId: 'codex' };
  assert.equal(resolveSharedDefaultChoice(explicitOverride, [codex, dsh, claude], withModelOverride)?.connectionId, 'codex');
});

test('DIRECT_SUPPLIER_CATALOG and previewModelPreferences support direct selection and per-model reset', () => {
  const ids = DIRECT_SUPPLIER_CATALOG.map(item => item.id);
  for (const required of ['chatgpt', 'google-ai', 'deepseek', 'claude-api', 'openai-api', 'magpie', 'ollama', 'lm-studio', 'vllm', 'custom-endpoint']) {
    assert.ok(ids.includes(required), `missing supplier ${required}`);
  }
  const acc = [{ id: 'a1', models: [{ id: 'm1', enabled: true }] }];
  const set = previewModelPreferences(acc, [[{ sourceId: 'a1', modelId: 'm1', preferredExecutor: 'dsh' }]]);
  assert.equal(set[0].models[0].preferredExecutor, 'dsh');
  const cleared = previewModelPreferences(set, [[{ sourceId: 'a1', modelId: 'm1', preferredExecutor: null }]]);
  assert.equal(cleared[0].models[0].preferredExecutor, undefined);
});

test('model modal close guard enforces diff-based dirty detection and honest async priority', () => {
  assert.equal(resolveModalClose(false, null), 'close');
  assert.equal(resolveModalClose(true, null), 'confirm-dirty');
  assert.equal(resolveModalClose(true, {
    kind: 'login',
    label: '等待登录',
    description: '浏览器授权中',
    canBackground: true,
    canCancel: true,
  }), 'confirm-async');

  const initialEndpoint = {
    label: 'Ollama',
    protocol: 'chat-completions',
    baseUrl: 'http://127.0.0.1:11434/v1',
    modelsPath: '/models',
    useApiKey: false,
  };
  assert.equal(isCustomEndpointDirty({ ...initialEndpoint, apiKey: '' }, initialEndpoint), false);
  // Edited then reverted back to original -> clean again!
  assert.equal(isCustomEndpointDirty({ ...initialEndpoint, label: 'Ollama ', apiKey: '   ' }, initialEndpoint), false);
  assert.equal(isCustomEndpointDirty({ ...initialEndpoint, label: 'My Ollama', apiKey: '' }, initialEndpoint), true);
  assert.equal(isCustomEndpointDirty({ ...initialEndpoint, apiKey: 'sk-123' }, initialEndpoint), true);

  const initialModel = { preferredExecutor: 'codex', contextDraft: '200K' };
  assert.equal(isModelSettingsDirty({ preferredExecutor: 'codex', contextDraft: '200K' }, initialModel), false);
  assert.equal(isModelSettingsDirty({ preferredExecutor: 'dsh', contextDraft: '200K' }, initialModel), true);
  assert.equal(isModelSettingsDirty({ preferredExecutor: 'codex', contextDraft: '128K' }, initialModel), true);
  assert.equal(isModelSettingsDirty({ preferredExecutor: 'codex', contextDraft: ' 200K ' }, initialModel), false);
  assert.equal(normalizeUrlInput(' http://127.0.0.1:3425/ '), 'http://127.0.0.1:3425');
});

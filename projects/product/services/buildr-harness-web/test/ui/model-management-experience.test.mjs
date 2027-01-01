import assert from 'node:assert/strict';
import test from 'node:test';
import { modelRoutes } from '../../src/lib/model-routes.ts';
import { evaluateProviderStatus, hasUsableModel, providerSubtitle } from '../../src/features/agent-conversations/provider-status.ts';
import { LOCAL_MODEL_PRESETS, ONBOARDING_CATEGORIES } from '../../src/features/agent-conversations/provider-presets.ts';
import { modelSourceViews } from '../../src/features/agent-conversations/account-model-view.ts';

const codex = { id: 'codex', label: 'Codex', enabled: true, configPath: '/x', status: 'ready', capabilities: { text: true }, modelPolicy: { gateway: { protocol: 'responses' } } };
const claude = { id: 'claude-code', label: 'Claude Code', enabled: true, configPath: '/x', status: 'ready', capabilities: { text: true }, modelPolicy: { gateway: { protocol: 'anthropic-messages' } } };
const dsh = { id: 'dsh', label: 'DSH', enabled: true, configPath: '/x', status: 'ready', capabilities: { text: true }, modelPolicy: { gateway: { protocol: 'anthropic-messages' } } };
const antigravity = { id: 'antigravity', label: 'Antigravity', enabled: true, configPath: '/x', status: 'ready', capabilities: { text: true }, modelPolicy: { native: { sourceProviders: ['native-antigravity'], exclusive: true, binding: 'account-identity' } } };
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

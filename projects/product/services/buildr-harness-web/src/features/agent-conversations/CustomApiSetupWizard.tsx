import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { Alert, Button, Checkbox, Form, Input, InputNumber, Radio, Select, Space, Steps, Switch } from 'antd';
import { CheckCircleOutlined, DownloadOutlined, PlusOutlined, ThunderboltOutlined } from '@ant-design/icons';
import type { ConnectionView, ModelAccount } from './types.ts';
import type { ProviderConnectionInitial, ProviderConnectionOption } from './ProviderConnectionDrawer.tsx';
import { CUSTOM_PROVIDER_PROTOCOLS, DEFAULT_CUSTOM_MODELS_PATH, customProviderEndpoint, customProviderModelsUrl, type CustomProviderModelInput, type CustomProviderProtocol } from './custom-provider-model.ts';
import { LOCAL_MODEL_PRESETS, OFFICIAL_API_PRESETS, type CustomApiEntryMode } from './provider-presets.ts';
import { isExecutorReady } from './provider-status.ts';
import { isCustomEndpointDirty, type ModalAsyncTask } from './model-modal-guard.ts';

export interface CustomTestResultView {
  status: 'ok' | 'no-catalog' | 'auth-failed' | 'unreachable';
  models: Array<{ id: string; label?: string }>;
  observedAt?: string;
  incomplete?: boolean;
  diagnostic?: string;
}

interface Props {
  singlePage?: boolean;
  initial?: ProviderConnectionInitial;
  initialMode?: CustomApiEntryMode;
  initialOfficialId?: string;
  initialLocalPresetId?: 'ollama' | 'lm-studio' | 'vllm';
  providers: ProviderConnectionOption[];
  connections: ConnectionView[];
  configuredProviders: string[];
  busy?: boolean;
  onTestConnection(input: { accountId?: string; baseUrl: string; protocol: CustomProviderProtocol; modelsPath?: string; useApiKey: boolean; apiKey?: string }): Promise<CustomTestResultView>;
  onSaveOfficial(input: { providerId: string; apiKey: string }): Promise<ModelAccount>;
  onSaveCustom(input: {
    accountId?: string;
    label: string;
    baseUrl: string;
    protocol: CustomProviderProtocol;
    modelsPath: string;
    useApiKey: boolean;
    apiKey?: string;
    models: CustomProviderModelInput[];
    enabledModelIds: string[];
    preferredExecutor?: string;
    setAsDefault?: boolean;
  }): Promise<void>;
  onEnableModels(account: ModelAccount, modelIds: string[], options: { preferredExecutor?: string; setAsDefault?: boolean }): Promise<void>;
  renderExecutorPreparation?(connectionId: string, onStatus: (task: ModalAsyncTask | null) => void): ReactNode;
  onDirtyChange?(dirty: boolean): void;
  onAsyncTaskChange?(task: ModalAsyncTask | null): void;
  onBack(): void;
  onClose(): void;
  onRequestClose?(): void;
}

export function CustomApiSetupWizard({
  singlePage = false,
  initial,
  initialMode,
  initialOfficialId,
  initialLocalPresetId,
  providers,
  connections,
  configuredProviders,
  busy,
  onTestConnection,
  onSaveOfficial,
  onSaveCustom,
  onEnableModels,
  renderExecutorPreparation,
  onDirtyChange,
  onAsyncTaskChange,
  onBack,
  onClose,
  onRequestClose,
}: Props) {
  const editing = Boolean(initial?.accountId);
  const directPicked = Boolean(!editing && (initialOfficialId || initialLocalPresetId || initialMode === 'remote'));
  const initialLocal = initialLocalPresetId ? LOCAL_MODEL_PRESETS.find(item => item.id === initialLocalPresetId) : undefined;
  const officialProviders = useMemo(() => providers.filter(item => !item.custom && item.authentication?.type === 'api-key'), [providers]);
  const [entryMode, setEntryMode] = useState<CustomApiEntryMode>(() => editing ? 'remote' : initialMode ?? (initialLocal ? 'local' : 'official'));
  const [officialId, setOfficialId] = useState<string>(() => (initialOfficialId && officialProviders.some(p => p.id === initialOfficialId) ? initialOfficialId : officialProviders[0]?.id) ?? 'openai');
  const [officialKey, setOfficialKey] = useState('');
  const [savedOfficial, setSavedOfficial] = useState<ModelAccount | null>(null);

  const [label, setLabel] = useState(initial?.label || initialLocal?.label || '');
  const [protocol, setProtocol] = useState<CustomProviderProtocol>(initial?.protocol ?? initialLocal?.protocol ?? 'chat-completions');
  const [baseUrl, setBaseUrl] = useState(initial?.baseUrl || initialLocal?.baseUrl || '');
  const [modelsPath, setModelsPath] = useState(initial?.modelsPath ?? initialLocal?.modelsPath ?? DEFAULT_CUSTOM_MODELS_PATH);
  const [useApiKey, setUseApiKey] = useState(Boolean(initial?.useApiKey || initial?.credentialConfigured || initialLocal?.useApiKey));
  const [apiKey, setApiKey] = useState('');
  const hasStoredKey = Boolean(initial?.credentialConfigured);

  const [testing, setTesting] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [testResult, setTestResult] = useState<CustomTestResultView | null>(null);
  const [manualModels, setManualModels] = useState<CustomProviderModelInput[]>([]);
  const [manualId, setManualId] = useState('');
  const [manualLabel, setManualLabel] = useState('');
  const [manualWindow, setManualWindow] = useState<number | null>(null);
  const [selectedModelIds, setSelectedModelIds] = useState<string[]>([]);
  const [setAsDefault, setSetAsDefault] = useState(true);
  const [prepExecutorId, setPrepExecutorId] = useState<string | null>(null);
  const [prepTask, setPrepTask] = useState<ModalAsyncTask | null>(null);

  const initialCustomSnapshot = useMemo(() => ({
    label: initial?.label || initialLocal?.label || '',
    protocol: (initial?.protocol ?? initialLocal?.protocol ?? 'chat-completions') as CustomProviderProtocol,
    baseUrl: initial?.baseUrl || initialLocal?.baseUrl || '',
    modelsPath: initial?.modelsPath ?? initialLocal?.modelsPath ?? DEFAULT_CUSTOM_MODELS_PATH,
    useApiKey: Boolean(initial?.useApiKey || initial?.credentialConfigured || initialLocal?.useApiKey),
  }), [initial?.baseUrl, initial?.credentialConfigured, initial?.label, initial?.modelsPath, initial?.protocol, initial?.useApiKey, initialLocal?.baseUrl, initialLocal?.label, initialLocal?.modelsPath, initialLocal?.protocol, initialLocal?.useApiKey]);

  const compatibleExecutors = useMemo(
    () => connections.filter(connection => !connection.modelPolicy?.native?.exclusive && (!connection.modelPolicy || Boolean(connection.modelPolicy.gateway))),
    [connections],
  );
  const readyExecutors = compatibleExecutors.filter(isExecutorReady);
  const [preferredExecutor, setPreferredExecutor] = useState<string | undefined>(readyExecutors[0]?.id ?? compatibleExecutors[0]?.id);

  useEffect(() => {
    if (prepExecutorId && readyExecutors.some(item => item.id === prepExecutorId)) {
      setPrepExecutorId(null);
      setPrepTask(null);
    }
  }, [prepExecutorId, readyExecutors]);

  const isDirty = entryMode === 'official'
    ? (!savedOfficial && officialKey.trim().length > 0)
    : (isCustomEndpointDirty(
        { label, protocol, baseUrl, modelsPath, useApiKey, apiKey },
        initialCustomSnapshot,
      ) || manualModels.length > 0 || manualId.trim().length > 0);

  useEffect(() => {
    onDirtyChange?.(isDirty);
  }, [isDirty, onDirtyChange]);

  useEffect(() => {
    if (!onAsyncTaskChange) return;
    if (saving) {
      onAsyncTaskChange({
        kind: 'saving',
        label: '正在保存配置',
        description: '正在校验并保存供应商信息，请稍候完成。',
        canBackground: false,
        canCancel: false,
      });
    } else if (testing) {
      onAsyncTaskChange({
        kind: 'testing',
        label: '正在测试连接',
        description: '正在探测端点连通性并读取模型列表。',
        canBackground: false,
        canCancel: false,
      });
    } else if (prepTask) {
      onAsyncTaskChange(prepTask);
    } else {
      onAsyncTaskChange(null);
    }
  }, [onAsyncTaskChange, prepTask, saving, testing]);

  useEffect(() => () => {
    onAsyncTaskChange?.(null);
    onDirtyChange?.(false);
  }, [onAsyncTaskChange, onDirtyChange]);

  const candidateModels = useMemo(() => {
    const map = new Map<string, CustomProviderModelInput>();
    for (const item of testResult?.models ?? []) map.set(item.id, { id: item.id, ...(item.label ? { label: item.label } : {}) });
    for (const item of manualModels) map.set(item.id, item);
    return [...map.values()];
  }, [manualModels, testResult?.models]);

  const effectiveSelectedModels = useMemo(() => {
    if (selectedModelIds.length > 0) return selectedModelIds.filter(id => candidateModels.some(item => item.id === id));
    return candidateModels.slice(0, Math.min(3, candidateModels.length)).map(item => item.id);
  }, [candidateModels, selectedModelIds]);

  const officialPreset = OFFICIAL_API_PRESETS[officialId];
  const officialProvider = officialProviders.find(item => item.id === officialId);
  const officialAlreadyConfigured = configuredProviders.includes(officialId);

  function applyLocalPreset(presetId: 'ollama' | 'lm-studio' | 'vllm') {
    const preset = LOCAL_MODEL_PRESETS.find(item => item.id === presetId);
    if (!preset) return;
    setLabel(preset.label);
    setBaseUrl(preset.baseUrl);
    setProtocol(preset.protocol);
    setModelsPath(preset.modelsPath);
    setUseApiKey(preset.useApiKey);
    setApiKey('');
    setTestResult(null);
    setError('');
  }

  async function handleTest() {
    setError('');
    if (!baseUrl.trim()) { setError('请先填写 Base URL。'); return; }
    if (useApiKey && !apiKey.trim() && !hasStoredKey) { setError('已开启 API Key，请填写密钥后再测试连接。'); return; }
    setTesting(true);
    try {
      const result = await onTestConnection({
        ...(initial?.accountId ? { accountId: initial.accountId } : {}),
        baseUrl: baseUrl.trim(),
        protocol,
        modelsPath: modelsPath.trim() || DEFAULT_CUSTOM_MODELS_PATH,
        useApiKey,
        ...(apiKey.trim() ? { apiKey: apiKey.trim() } : {}),
      });
      setTestResult(result);
      if (result.models.length > 0 && selectedModelIds.length === 0) {
        setSelectedModelIds(result.models.slice(0, Math.min(3, result.models.length)).map(item => item.id));
      }
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : '连接测试失败。');
    } finally {
      setTesting(false);
    }
  }

  function addManualModel() {
    const trimmed = manualId.trim();
    if (!trimmed) return;
    if (manualModels.some(item => item.id === trimmed)) {
      setError(`模型 ${trimmed} 已在列表中。`);
      return;
    }
    const next: CustomProviderModelInput = {
      id: trimmed,
      ...(manualLabel.trim() ? { label: manualLabel.trim() } : {}),
      ...(typeof manualWindow === 'number' && manualWindow > 0 ? { contextWindow: manualWindow } : {}),
    };
    setManualModels(current => [...current, next]);
    setSelectedModelIds(current => current.includes(trimmed) ? current : [...current, trimmed]);
    setManualId('');
    setManualLabel('');
    setManualWindow(null);
    setError('');
  }

  async function handleSaveOfficial() {
    if (!officialKey.trim()) { setError('请填写官方 API Key。'); return; }
    setSaving(true);
    setError('');
    try {
      const account = await onSaveOfficial({ providerId: officialId, apiKey: officialKey.trim() });
      setSavedOfficial(account);
      setSelectedModelIds(account.models.slice(0, Math.min(3, account.models.length)).map(item => item.id));
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : '保存 API Key 失败。');
    } finally {
      setSaving(false);
    }
  }

  async function handleFinishOfficial() {
    if (!savedOfficial || !effectiveSelectedModels.length) { onClose(); return; }
    setSaving(true);
    setError('');
    try {
      await onEnableModels(savedOfficial, effectiveSelectedModels, { preferredExecutor, setAsDefault });
      onClose();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : '启用模型失败。');
    } finally {
      setSaving(false);
    }
  }

  async function handleSaveCustom() {
    if (!label.trim()) { setError('请填写显示名称。'); return; }
    if (!baseUrl.trim()) { setError('请填写 Base URL。'); return; }
    if (useApiKey && !apiKey.trim() && !hasStoredKey) { setError('已开启 API Key，请填写密钥或关闭该选项。'); return; }
    setSaving(true);
    setError('');
    try {
      const modelsToSave = candidateModels.filter(item => effectiveSelectedModels.includes(item.id) || manualModels.some(m => m.id === item.id));
      await onSaveCustom({
        ...(initial?.accountId ? { accountId: initial.accountId } : {}),
        label: label.trim(),
        baseUrl: baseUrl.trim(),
        protocol,
        modelsPath: modelsPath.trim() || DEFAULT_CUSTOM_MODELS_PATH,
        useApiKey,
        ...(apiKey.trim() ? { apiKey: apiKey.trim() } : {}),
        models: modelsToSave,
        enabledModelIds: effectiveSelectedModels,
        preferredExecutor,
        setAsDefault,
      });
      onClose();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : '保存自定义供应商失败。');
    } finally {
      setSaving(false);
    }
  }

  const stepIndex = (entryMode === 'official' ? savedOfficial : testResult)
    ? (candidateModels.length > 0 || savedOfficial?.models.length ? 2 : 1)
    : 0;

  return <div className="setup-wizard">
    <div className="setup-wizard-body">
    {!editing && !directPicked && (
      <Radio.Group
        aria-label="自定义 API 类型"
        value={entryMode}
        optionType="button"
        buttonStyle="solid"
        onChange={event => {
          setEntryMode(event.target.value as CustomApiEntryMode);
          setError('');
          setTestResult(null);
        }}
        options={[
          { value: 'official', label: '官方 API Key' },
          { value: 'remote', label: '自定义远端 API' },
          { value: 'local', label: '本地模型预设' },
        ]}
      />
    )}

    {!singlePage && (
      <Steps
        size="small"
        current={stepIndex}
        items={[
          { title: '填写连接信息' },
          { title: '测试与读取模型' },
          { title: '勾选启用与执行器' },
        ]}
      />
    )}

    {error && <Alert type="error" showIcon message={error} />}

    {entryMode === 'official' ? (
      <section className="setup-wizard-card">
        <Form layout="vertical" requiredMark={false}>
          {!(singlePage && initialOfficialId) && (
            <Form.Item label="选择官方服务商">
              <Select
                aria-label="选择官方服务商"
                value={officialId}
                disabled={Boolean(savedOfficial)}
                options={officialProviders.map(item => ({
                  value: item.id,
                  label: `${item.label}${configuredProviders.includes(item.id) ? '（已接入）' : ''}`,
                }))}
                onChange={value => { setOfficialId(value); setError(''); }}
              />
            </Form.Item>
          )}
          {officialPreset && (
            <Alert
              type="info"
              showIcon
              message={`官方端点：${officialPreset.officialUrl}（${officialPreset.protocol}）`}
              description={officialPreset.note}
              style={{ marginBottom: 12 }}
            />
          )}
          {!savedOfficial && (
            <Form.Item label="API Key" extra={officialAlreadyConfigured ? '该官方服务商已接入，保存会校验并更新密钥。' : '密钥仅保存在本机应用私有目录，不会回显。'}>
              <Input.Password
                aria-label="官方 API Key"
                placeholder={officialProvider?.authentication?.placeholder ?? 'sk-...'}
                value={officialKey}
                autoComplete="new-password"
                onChange={event => setOfficialKey(event.target.value)}
              />
            </Form.Item>
          )}
        </Form>

        {savedOfficial && (
          <div style={{ marginTop: 10 }}>
            <strong><CheckCircleOutlined style={{ color: 'var(--soft-primary)' }} /> 验证成功，发现 {savedOfficial.models.length} 个模型</strong>
            <div className="setup-wizard-models">
              {savedOfficial.models.map(model => {
                const checked = effectiveSelectedModels.includes(model.id);
                return <Checkbox
                  key={model.id}
                  checked={checked}
                  onChange={event => {
                    const base = new Set(effectiveSelectedModels);
                    if (event.target.checked) base.add(model.id);
                    else base.delete(model.id);
                    setSelectedModelIds([...base]);
                  }}
                >
                  {model.label || model.id}
                </Checkbox>;
              })}
            </div>
            <div className="setup-wizard-field" style={{ marginTop: 10 }}>
              <label>默认执行器</label>
              <Select
                aria-label="官方 API 默认执行器"
                value={preferredExecutor}
                options={compatibleExecutors.map(item => ({ value: item.id, label: `${item.label || item.id}${isExecutorReady(item) ? '' : '（未准备）'}` }))}
                onChange={setPreferredExecutor}
              />
            </div>
            <Checkbox checked={setAsDefault} onChange={event => setSetAsDefault(event.target.checked)}>
              同时设为全局默认模型
            </Checkbox>
          </div>
        )}
      </section>
    ) : (
      <>
        {entryMode === 'local' && !initialLocalPresetId && (
          <div className="setup-preset-row">
            {LOCAL_MODEL_PRESETS.map(preset => (
              <Button key={preset.id} onClick={() => applyLocalPreset(preset.id)}>
                <strong>{preset.label}</strong>
              </Button>
            ))}
          </div>
        )}

        <section className="setup-wizard-card">
          <Form layout="vertical" requiredMark={false}>
            <Form.Item label="显示名称">
              <Input aria-label="显示名称" placeholder={entryMode === 'local' ? '例如：本机 Ollama' : '例如：公司模型网关'} value={label} onChange={event => setLabel(event.target.value)} maxLength={160} />
            </Form.Item>
            <Form.Item label="API 协议">
              <Select aria-label="API 协议" value={protocol} options={CUSTOM_PROVIDER_PROTOCOLS.map(item => ({ value: item.value, label: item.label }))} onChange={setProtocol} />
            </Form.Item>
            <Form.Item label="Base URL" extra={<span className="mono">{customProviderEndpoint(protocol, baseUrl)}</span>}>
              <Input aria-label="Base URL" placeholder={entryMode === 'local' ? 'http://127.0.0.1:11434/v1' : 'https://gateway.example.com/v1'} value={baseUrl} onChange={event => setBaseUrl(event.target.value)} maxLength={2048} />
            </Form.Item>
            <Form.Item label="模型列表路径" extra={customProviderModelsUrl(baseUrl, modelsPath)}>
              <Input aria-label="模型列表路径" placeholder={DEFAULT_CUSTOM_MODELS_PATH} value={modelsPath} onChange={event => setModelsPath(event.target.value)} maxLength={2048} />
            </Form.Item>
            <Form.Item label="使用 API Key">
              <Switch checked={useApiKey} onChange={setUseApiKey} aria-label="使用 API Key" />
              <small style={{ marginLeft: 8, opacity: 0.7 }}>{useApiKey ? '向端点发送认证密钥' : '本地或无需认证的端点可保持关闭'}</small>
            </Form.Item>
            {useApiKey && (
              <Form.Item label="API Key" extra={hasStoredKey ? '已保存密钥，留空保持不变。' : '密钥仅保存在本机应用私有目录。'}>
                <Input.Password aria-label="API Key" autoComplete="new-password" placeholder={hasStoredKey ? '留空保持不变' : 'sk-...'} value={apiKey} onChange={event => setApiKey(event.target.value)} />
              </Form.Item>
            )}
          </Form>
          <Button icon={<ThunderboltOutlined />} loading={testing} disabled={saving || Boolean(busy)} onClick={() => void handleTest()}>
            测试连接并读取模型
          </Button>
          <small className="amm-provider-form-hint" style={{ marginTop: 6 }}>
            测试为只读检查，不会覆盖现有配置或密钥；暂不支持自定义请求头。
          </small>
        </section>

        {testResult && (
          <Alert
            type={testResult.status === 'ok' ? 'success' : testResult.status === 'no-catalog' ? 'warning' : 'error'}
            showIcon
            message={testResult.status === 'ok'
              ? `连接成功，发现 ${testResult.models.length} 个模型`
              : testResult.status === 'no-catalog'
                ? '端点可达，但不支持自动读取模型列表'
                : '连接测试未通过'}
            description={testResult.status === 'no-catalog'
              ? '已保留你填写的连接信息，可直接在下方手动添加模型名称完成接入。'
              : testResult.diagnostic}
          />
        )}

        <section className="setup-wizard-card">
          <strong>勾选启用模型或手动添加（已选 {effectiveSelectedModels.length}）</strong>
          {candidateModels.length > 0 && (
            <div className="setup-wizard-models">
              {candidateModels.map(model => {
                const checked = effectiveSelectedModels.includes(model.id);
                return <Checkbox
                  key={model.id}
                  checked={checked}
                  onChange={event => {
                    const base = new Set(effectiveSelectedModels);
                    if (event.target.checked) base.add(model.id);
                    else base.delete(model.id);
                    setSelectedModelIds([...base]);
                  }}
                >
                  <span>{model.label || model.id}</span>
                  {model.label && model.label !== model.id && <small style={{ marginLeft: 6, opacity: 0.7 }}>{model.id}</small>}
                </Checkbox>;
              })}
            </div>
          )}
          <div className="setup-wizard-manual">
            <Input aria-label="手动模型 ID" placeholder="手动添加模型 ID（如 qwen2.5:14b）" value={manualId} onChange={event => setManualId(event.target.value)} />
            <Input aria-label="手动模型显示名" placeholder="显示名（可选）" value={manualLabel} onChange={event => setManualLabel(event.target.value)} />
            <InputNumber aria-label="手动模型上下文" placeholder="上下文" min={1} max={10000000} value={manualWindow} onChange={value => setManualWindow(typeof value === 'number' ? value : null)} />
            <Button icon={<PlusOutlined />} disabled={!manualId.trim()} onClick={addManualModel}>添加</Button>
          </div>
          <div className="setup-wizard-field" style={{ marginTop: 10 }}>
            <label>默认执行器</label>
            {readyExecutors.length === 0 && renderExecutorPreparation ? (
              <div>
                <Alert
                  type="warning"
                  showIcon
                  message="当前没有就绪的兼容执行器，保存后需完成安装才可用于对话。"
                  style={{ marginBottom: 8 }}
                />
                {!prepExecutorId && (
                  <Button
                    size="small"
                    type="primary"
                    icon={<DownloadOutlined />}
                    onClick={() => setPrepExecutorId(compatibleExecutors[0]?.id ?? 'codex')}
                  >
                    原地安装兼容执行器
                  </Button>
                )}
                {prepExecutorId && (
                  <div className="sdm-inline-prep">
                    {renderExecutorPreparation(prepExecutorId, setPrepTask)}
                  </div>
                )}
              </div>
            ) : (
              <Select
                aria-label="自定义 API 默认执行器"
                value={preferredExecutor}
                options={compatibleExecutors.map(item => ({ value: item.id, label: `${item.label || item.id}${isExecutorReady(item) ? '' : '（未准备）'}` }))}
                onChange={setPreferredExecutor}
              />
            )}
          </div>
          <Checkbox checked={setAsDefault} onChange={event => setSetAsDefault(event.target.checked)}>
            同时设为全局默认模型
          </Checkbox>
        </section>
      </>
    )}

    </div>

    <div className="setup-wizard-footer">
      {!singlePage ? (
        <Button disabled={saving || testing} onClick={editing ? (onRequestClose ?? onClose) : onBack}>{editing ? '取消' : '上一步'}</Button>
      ) : <span />}
      <Space>
        <Button disabled={saving || testing} onClick={onRequestClose ?? onClose}>{singlePage ? '取消' : '关闭'}</Button>
        {entryMode === 'official' ? (
          !savedOfficial ? (
            <Button type="primary" loading={saving} disabled={Boolean(busy) || !officialKey.trim()} onClick={() => void handleSaveOfficial()}>
              校验并读取模型
            </Button>
          ) : (
            <Button type="primary" loading={saving} disabled={Boolean(busy)} onClick={() => void handleFinishOfficial()}>
              启用所选模型并完成
            </Button>
          )
        ) : (
          <Button type="primary" loading={saving} disabled={Boolean(busy) || testing || !label.trim() || !baseUrl.trim()} onClick={() => void handleSaveCustom()}>
            {candidateModels.length > 0 ? '保存并启用所选模型' : '保存供应商'}
          </Button>
        )}
      </Space>
    </div>
  </div>;
}

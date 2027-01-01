import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Button, Empty, Form, Input, Select, Space, Tag } from 'antd';
import { SearchOutlined } from '@ant-design/icons';
import { DrawerShell } from '../../components/DrawerShell.tsx';
import { ModelModalShell, type ModelModalShellHandle } from './ModelModalShell.tsx';
import type { ModalAsyncTask } from './model-modal-guard.ts';
import { executionAgentName } from '../../lib/model-picker.ts';
import { CUSTOM_PROVIDER_PROTOCOLS, customProviderEndpoint, customProviderModelsUrl, DEFAULT_CUSTOM_MODELS_PATH, type CustomProviderModelInput, type CustomProviderProtocol } from './custom-provider-model.ts';
import { DIRECT_SUPPLIER_CATALOG, type DirectSupplierOption, type OnboardingCategory } from './provider-presets.ts';
import { NativeAccountSetupWizard } from './NativeAccountSetupWizard.tsx';
import { MagpieSetupWizard, type MagpiePrepareProgressView, type MagpieProbeView } from './MagpieSetupWizard.tsx';
import { CustomApiSetupWizard, type CustomTestResultView } from './CustomApiSetupWizard.tsx';
import type { ConnectionView, ModelAccount } from './types.ts';

export interface ProviderConnectionOption {
  id: string;
  label: string;
  authentication?: { type: 'oauth' | 'api-key'; label: string; placeholder?: string; description?: string };
  group?: { id: string; label: string };
  modeLabel?: string;
  custom?: boolean;
  connectionId?: string;
  linked?: boolean;
}
export interface ProviderConnectionInput {
  kind: string;
  accountId?: string;
  label: string;
  baseUrl?: string;
  protocol?: CustomProviderProtocol;
  modelsPath?: string;
  useApiKey?: boolean;
  apiKey?: string;
  prepareLocalGateway?: boolean;
}
export interface ProviderConnectionInitial extends ProviderConnectionInput {
  credentialConfigured?: boolean;
}

function providerInitial(provider: ProviderConnectionOption | undefined): ProviderConnectionInitial {
  if (!provider) return { kind: 'custom', label: '', baseUrl: '', protocol: 'chat-completions', modelsPath: DEFAULT_CUSTOM_MODELS_PATH, useApiKey: false };
  if (provider.id === 'magpie') return { kind: 'magpie', label: 'Magpie', baseUrl: '' };
  if (provider.custom) return { kind: provider.id, label: '', baseUrl: '', protocol: 'chat-completions', modelsPath: DEFAULT_CUSTOM_MODELS_PATH, useApiKey: false };
  return { kind: provider.id, label: provider.label };
}

function connectionName(connectionId: string, connections?: ReadonlyArray<{ id: string; label: string }>): string {
  return connections?.find(item => item.id === connectionId)?.label || executionAgentName(connectionId);
}

function providerLabel(provider: ProviderConnectionOption, configured: boolean, connections?: ReadonlyArray<{ id: string; label: string }>): string {
  if (provider.connectionId) return `${provider.label}（由 ${connectionName(provider.connectionId, connections)} 执行器接入）`;
  if (configured && !provider.custom) return `${provider.label}（已接入）`;
  return provider.label;
}

export interface ProviderWizardCallbacks {
  accounts: ModelAccount[];
  connections: ConnectionView[];
  onStartLogin(providerId: string): Promise<ModelAccount | undefined>;
  onCancelLogin?(account: ModelAccount): void;
  onPrepareExecutor(connectionId: string): void;
  renderExecutorPreparation?(connectionId: string, onStatus: (task: ModalAsyncTask | null) => void): ReactNode;
  onEnableModels(account: ModelAccount, modelIds: string[], options: { preferredExecutor?: string; setAsDefault?: boolean }): Promise<void>;
  onProbeMagpie(url?: string): Promise<MagpieProbeView>;
  onMagpiePrepareStatus(): Promise<MagpiePrepareProgressView>;
  onConnectMagpie(input: { baseUrl?: string; prepareLocalGateway: boolean }): Promise<ModelAccount>;
  onOpenMagpieSettings(account: ModelAccount): Promise<void>;
  onRefreshAccount(account: ModelAccount): Promise<ModelAccount>;
  onTestCustom(input: { accountId?: string; baseUrl: string; protocol: CustomProviderProtocol; modelsPath?: string; useApiKey: boolean; apiKey?: string }): Promise<CustomTestResultView>;
  onSaveOfficialApiKey(input: { providerId: string; apiKey: string }): Promise<ModelAccount>;
  onSaveCustomWizard(input: {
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
}

/** Reusable searchable concrete supplier picker (replaces 4-category pre-selection). */
export function DirectSupplierPicker({
  configuredProviders = [],
  onSelect,
  title,
  description,
  compact = false,
}: {
  configuredProviders?: readonly string[];
  onSelect(option: DirectSupplierOption): void;
  title?: string;
  description?: string;
  compact?: boolean;
}) {
  const [search, setSearch] = useState('');
  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return DIRECT_SUPPLIER_CATALOG;
    return DIRECT_SUPPLIER_CATALOG.filter(item =>
      `${item.label} ${item.subtitle} ${item.keywords} ${item.badge ?? ''}`.toLowerCase().includes(q),
    );
  }, [search]);
  const isConfigured = (item: DirectSupplierOption) => {
    if (!item.providerId || item.flow === 'local' || item.flow === 'custom') return false;
    return configuredProviders.includes(item.providerId) || configuredProviders.includes(item.providerId.replace(/^native-/, ''));
  };
  return <div className={`direct-supplier-picker${compact ? ' is-compact' : ''}`}>
    {(title || description) && (
      <div className="direct-supplier-picker-head">
        {title && <h3>{title}</h3>}
        {description && <p>{description}</p>}
      </div>
    )}
    <Input
      prefix={<SearchOutlined aria-hidden="true" />}
      allowClear
      aria-label="搜索模型供应商"
      placeholder="搜索 ChatGPT、Google AI、DeepSeek、Claude、Magpie、Ollama..."
      value={search}
      onChange={event => setSearch(event.target.value)}
    />
    {filtered.length === 0 ? (
      <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="没有匹配的供应商，可直接搜索「自定义」接入兼容端点。" />
    ) : (
      <div className="direct-supplier-grid">
        {filtered.map(item => {
          const added = isConfigured(item);
          return <button
            key={item.id}
            type="button"
            data-supplier-id={item.id}
            className="direct-supplier-card"
            onClick={() => onSelect(item)}
          >
            <div className="direct-supplier-card-top">
              <strong>{item.label}</strong>
              {added ? <Tag color="success">已添加</Tag> : item.badge ? <Tag>{item.badge}</Tag> : null}
            </div>
            <span>{item.subtitle}</span>
          </button>;
        })}
      </div>
    )}
  </div>;
}

type Props = {
  open: boolean;
  initial?: ProviderConnectionInitial;
  initialCategory?: OnboardingCategory;
  initialSupplierId?: string;
  providers: ProviderConnectionOption[];
  connections?: ReadonlyArray<{ id: string; label: string }>;
  configuredProviders?: string[];
  busy?: boolean;
  wizard?: ProviderWizardCallbacks;
  onExisting?(id: string): void;
  onBackgroundTask?(task: ModalAsyncTask): void;
  onClose(reason?: 'normal' | 'discard' | 'background'): void;
  onSave(input: ProviderConnectionInput): Promise<void>;
};

/**
 * Provider onboarding modal wrapper:
 * - When `wizard` is provided (model management): large centered modal (`ModelModalShell`, stableFrame)
 *   keeping supplier selection, executor preparation, account connection, and model enablement inside ONE modal.
 * - Legacy mode (`!wizard`): preserves existing `DrawerShell` for compatibility with settings panel tests.
 */
export function ProviderConnectionDrawer({
  open,
  initial,
  initialCategory,
  initialSupplierId,
  providers,
  connections,
  configuredProviders = [],
  busy,
  wizard,
  onExisting,
  onBackgroundTask,
  onClose,
  onSave,
}: Props) {
  const modalRef = useRef<ModelModalShellHandle>(null);
  const [wizardDirty, setWizardDirty] = useState(false);
  const [wizardAsync, setWizardAsync] = useState<ModalAsyncTask | null>(null);
  const editing = Boolean(initial?.accountId);
  const resolveSupplier = (id?: string) => id ? DIRECT_SUPPLIER_CATALOG.find(item => item.id === id) : undefined;
  const isSupplierConfigured = (item: DirectSupplierOption) => {
    if (!item.providerId || item.flow === 'local' || item.flow === 'custom') return false;
    return configuredProviders.includes(item.providerId) || configuredProviders.includes(item.providerId.replace(/^native-/, ''));
  };
  const defaultSupplier = () => {
    if (editing && initial?.kind === 'magpie') return resolveSupplier('magpie');
    if (editing && initial?.kind === 'custom') return resolveSupplier('custom-endpoint');
    if (initialSupplierId) return resolveSupplier(initialSupplierId);
    if (initialCategory === 'magpie') return resolveSupplier('magpie');
    if (initialCategory === 'fixed') return resolveSupplier('google-ai');
    if (initialCategory === 'custom') return resolveSupplier('custom-endpoint');
    return DIRECT_SUPPLIER_CATALOG.find(item => !isSupplierConfigured(item) && item.flow !== 'custom') ?? DIRECT_SUPPLIER_CATALOG[0];
  };
  const [selectedSupplier, setSelectedSupplier] = useState<DirectSupplierOption | undefined>(defaultSupplier);
  const [supplierSearch, setSupplierSearch] = useState('');

  useEffect(() => {
    if (!open) {
      setWizardDirty(false);
      setWizardAsync(null);
      setSupplierSearch('');
      return;
    }
    setSelectedSupplier(defaultSupplier());
  }, [editing, initial?.kind, initialCategory, initialSupplierId, open]);

  const filteredSuppliers = useMemo(() => {
    const q = supplierSearch.trim().toLowerCase();
    if (!q) return DIRECT_SUPPLIER_CATALOG;
    return DIRECT_SUPPLIER_CATALOG.filter(item =>
      `${item.label} ${item.subtitle} ${item.keywords} ${item.badge ?? ''}`.toLowerCase().includes(q),
    );
  }, [supplierSearch]);

  if (wizard) {
    const title = editing
      ? (initial?.kind === 'magpie' ? '管理 Magpie 网关' : '编辑自定义端点')
      : '添加模型供应商';

    const subtitle = editing
      ? selectedSupplier?.subtitle
      : selectedSupplier
        ? `${selectedSupplier.label} · ${selectedSupplier.subtitle}`
        : '选择供应商后在下方完成配置';

    const existingMagpie = wizard.accounts.find(item => item.provider === 'magpie');
    const selectSupplier = (next: DirectSupplierOption) => {
      if (next.id === selectedSupplier?.id) return;
      modalRef.current?.requestGuard(
        wizardDirty,
        () => {
          setWizardDirty(false);
          setSelectedSupplier(next);
        },
        '当前供应商有尚未保存的输入，切换供应商将丢失这些输入。',
      );
    };
    const requestClose = () => modalRef.current?.requestClose();
    const backToClose = () => requestClose();
    const modalWidth = editing
      ? (initial?.kind === 'magpie' ? 'min(760px, calc(100vw - 32px))' : 'min(680px, calc(100vw - 32px))')
      : 'min(920px, calc(100vw - 32px))';

    return <ModelModalShell
      ref={modalRef}
      open={open}
      flushBody
      rootClassName={!editing ? 'is-single-page-modal' : undefined}
      width={modalWidth}
      title={title}
      subtitle={subtitle}
      dirty={wizardDirty}
      dirtyDescription="当前配置有尚未保存的输入。退出将丢失这些输入，是否继续编辑？"
      asyncTask={wizardAsync}
      closeAriaLabel="关闭供应商配置"
      onBackgroundTask={onBackgroundTask}
      onClose={onClose}
    >
      <div className="setup-single-page">
        {!editing && (
          <div className="setup-single-page-top">
            <div className="setup-single-page-top-head">
              <strong>供应商类型</strong>
              <Input
                size="small"
                prefix={<SearchOutlined aria-hidden="true" />}
                allowClear
                aria-label="搜索模型供应商"
                placeholder="筛选供应商（如 ChatGPT、Claude、Ollama）"
                value={supplierSearch}
                onChange={event => setSupplierSearch(event.target.value)}
              />
            </div>
            {filteredSuppliers.length === 0 ? (
              <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="没有匹配的供应商" style={{ margin: '4px 0' }} />
            ) : (
              <div className="setup-supplier-chips" role="tablist" aria-label="选择供应商">
                {filteredSuppliers.map(item => {
                  const selected = selectedSupplier?.id === item.id;
                  const added = isSupplierConfigured(item);
                  return (
                    <button
                      key={item.id}
                      type="button"
                      role="tab"
                      aria-selected={selected}
                      data-supplier-id={item.id}
                      className={`setup-supplier-chip${selected ? ' is-selected' : ''}`}
                      onClick={() => selectSupplier(item)}
                    >
                      <span>{item.label}</span>
                      {added ? <Tag color="success">已添加</Tag> : item.flow === 'local' ? <Tag>本地</Tag> : item.flow === 'custom' ? <Tag>自定义</Tag> : null}
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        )}

        <div className="setup-single-page-content">
          {selectedSupplier?.flow === 'native' || selectedSupplier?.flow === 'fixed' ? (
            <NativeAccountSetupWizard
              key={selectedSupplier.id}
              singlePage={!editing}
              fixedOnly={selectedSupplier.flow === 'fixed'}
              initialProviderId={selectedSupplier.providerId}
              providers={providers}
              accounts={wizard.accounts}
              connections={wizard.connections}
              configuredProviders={configuredProviders}
              busy={busy}
              onStartLogin={wizard.onStartLogin}
              onPrepareExecutor={wizard.onPrepareExecutor}
              renderExecutorPreparation={wizard.renderExecutorPreparation}
              onEnableModels={wizard.onEnableModels}
              onCancelLogin={wizard.onCancelLogin}
              onOpenExisting={onExisting}
              onDirtyChange={setWizardDirty}
              onAsyncTaskChange={setWizardAsync}
              onBack={backToClose}
              onClose={() => onClose('normal')}
              onRequestClose={requestClose}
            />
          ) : selectedSupplier?.flow === 'magpie' ? (
            <MagpieSetupWizard
              key="magpie"
              singlePage={!editing}
              existingAccount={existingMagpie}
              initialUrl={initial?.baseUrl}
              connections={wizard.connections}
              busy={busy}
              onProbe={wizard.onProbeMagpie}
              onPrepareStatus={wizard.onMagpiePrepareStatus}
              onConnectAndPrepare={wizard.onConnectMagpie}
              onOpenSettings={wizard.onOpenMagpieSettings}
              onRefreshAccount={wizard.onRefreshAccount}
              onPrepareExecutor={wizard.onPrepareExecutor}
              renderExecutorPreparation={wizard.renderExecutorPreparation}
              onEnableModels={wizard.onEnableModels}
              onDirtyChange={setWizardDirty}
              onAsyncTaskChange={setWizardAsync}
              onBack={backToClose}
              onClose={() => onClose('normal')}
              onRequestClose={requestClose}
            />
          ) : (
            <CustomApiSetupWizard
              key={selectedSupplier?.id ?? initial?.accountId ?? 'custom'}
              singlePage={!editing}
              initial={initial}
              initialMode={selectedSupplier?.flow === 'official-api' ? 'official' : selectedSupplier?.flow === 'local' ? 'local' : 'remote'}
              initialOfficialId={selectedSupplier?.flow === 'official-api' ? selectedSupplier.providerId : undefined}
              initialLocalPresetId={selectedSupplier?.localPresetId}
              providers={providers}
              connections={wizard.connections}
              configuredProviders={configuredProviders}
              busy={busy}
              onTestConnection={wizard.onTestCustom}
              onSaveOfficial={wizard.onSaveOfficialApiKey}
              onSaveCustom={wizard.onSaveCustomWizard}
              onEnableModels={wizard.onEnableModels}
              renderExecutorPreparation={wizard.renderExecutorPreparation}
              onDirtyChange={setWizardDirty}
              onAsyncTaskChange={setWizardAsync}
              onBack={backToClose}
              onClose={() => onClose('normal')}
              onRequestClose={requestClose}
            />
          )}
        </div>
      </div>
    </ModelModalShell>;
  }

  return <LegacyProviderConnectionDrawer
    open={open}
    initial={initial}
    providers={providers}
    connections={connections}
    configuredProviders={configuredProviders}
    busy={busy}
    onExisting={onExisting}
    onClose={onClose}
    onSave={onSave}
  />;
}

function LegacyProviderConnectionDrawer({
  open,
  initial,
  providers,
  connections,
  configuredProviders = [],
  busy,
  onExisting,
  onClose,
  onSave,
}: Omit<Props, 'wizard' | 'initialCategory'>) {
  const [form] = Form.useForm<ProviderConnectionInput>();
  const fallback = providers.find(provider => provider.custom) ?? providers[0];
  const kind = Form.useWatch('kind', form) ?? initial?.kind ?? fallback?.id ?? 'custom';
  const [clearKey, setClearKey] = useState(false);
  const baseUrl = Form.useWatch('baseUrl', form) ?? initial?.baseUrl ?? '';
  const protocol = Form.useWatch('protocol', form) ?? initial?.protocol ?? 'chat-completions';
  const modelsPath = Form.useWatch('modelsPath', form) ?? initial?.modelsPath ?? DEFAULT_CUSTOM_MODELS_PATH;
  const editing = Boolean(initial?.accountId);
  const provider = providers.find(item => item.id === kind);
  const magpie = kind === 'magpie';
  const custom = Boolean(provider?.custom) && !magpie;
  const apiKey = provider?.authentication?.type === 'api-key';
  const hasKey = Boolean(initial?.credentialConfigured && initial.kind === kind);
  const [saving, setSaving] = useState(false), [error, setError] = useState('');
  const locked = Boolean(busy) || saving;
  const configured = (id: string) => id !== 'custom' && configuredProviders.includes(id);
  const options = [
    { label: '订阅账号', options: providers.filter(item => !item.custom && item.authentication?.type !== 'api-key').map(item => ({ value: item.id, label: providerLabel(item, configured(item.id), connections), disabled: !onExisting && !editing && (Boolean(item.connectionId) || configured(item.id)) })) },
    { label: 'API Key', options: providers.filter(item => !item.custom && item.authentication?.type === 'api-key').map(item => ({ value: item.id, label: providerLabel(item, configured(item.id), connections), disabled: !onExisting && !editing && configured(item.id) })) },
    { label: '其他', options: providers.filter(item => item.custom).map(item => ({ value: item.id, label: item.id === 'magpie' && configured(item.id) ? 'Magpie（已接入）' : providerLabel(item, false, connections), disabled: !onExisting && !editing && configured(item.id) })) },
  ].filter(group => group.options.length);
  const hint = magpie ? '连接本机 Magpie 聚合网关，登录和额度在 Magpie 中管理；实际执行任务仍需兼容执行器。' : custom
    ? '配置显示名称、协议、Base URL 与模型列表路径。'
    : provider?.authentication?.description
      ?? (provider?.connectionId ? `由 ${connectionName(provider.connectionId, connections)} 执行器提供，选择后进入连接管理。`
        : provider?.authentication?.type === 'oauth' ? '保存后使用官方账号登录，并自动发现可用的模型与额度。'
          : '保存后开始官方登录，并自动发现可用的模型与额度。');
  const connect = !magpie && !custom && !apiKey && !provider?.connectionId;

  async function save(values: ProviderConnectionInput, prepareLocalGateway = false) {
    if (locked) return;
    setSaving(true); setError('');
    try {
      const next: ProviderConnectionInput = magpie ? { kind: 'magpie', label: 'Magpie', accountId: initial?.accountId, baseUrl: values.baseUrl?.trim(), prepareLocalGateway } : custom
        ? { kind: values.kind, accountId: initial?.accountId, label: values.label.trim(), baseUrl: values.baseUrl?.trim(), protocol: values.protocol, modelsPath: values.modelsPath?.trim() || DEFAULT_CUSTOM_MODELS_PATH, useApiKey: Boolean(values.apiKey?.trim() || (hasKey && !clearKey)), ...(values.apiKey?.trim() ? { apiKey: values.apiKey.trim() } : {}) }
        : { kind: values.kind, label: provider?.label ?? values.label, ...(values.apiKey?.trim() ? { apiKey: values.apiKey.trim() } : {}) };
      await onSave(next);
    } catch (failure) { setError(failure instanceof Error ? failure.message : '供应商接入未完成。'); }
    finally { setSaving(false); }
  }

  return <DrawerShell open={open} title={editing ? (magpie ? '编辑 Magpie 连接' : '编辑自定义供应商') : '添加供应商'} onClose={() => { if (!saving) onClose(); }} closeAriaLabel="关闭供应商配置"
    width="min(460px,100vw)" footer={<Space><Button disabled={saving} onClick={() => onClose()}>取消</Button>{magpie && (editing ? baseUrl === initial?.baseUrl : !baseUrl.trim()) && <Button disabled={locked} onClick={() => void form.validateFields().then(values => save(values, true)).catch(() => {})}>{editing ? '启动并连接' : '下载并启动'}</Button>}<Button type="primary" loading={saving} disabled={Boolean(busy)} onClick={() => form.submit()}>{magpie ? '连接 Magpie' : connect ? '保存并登录' : '保存供应商'}</Button></Space>}>
    <Form form={form} layout="vertical" requiredMark={false} initialValues={initial ?? providerInitial(fallback)} onFinish={values => void save(values)} onValuesChange={() => setError('')}>
      {error && <p className="amm-provider-form-error" role="alert">{error}</p>}
      {saving && magpie && <p className="amm-provider-form-hint" role="status">正在连接 Magpie；首次下载可能需要一些时间。</p>}
      {saving && connect && <p className="amm-provider-form-hint" role="status">正在准备本地执行器并初始化配置，首次下载可能需要数十秒，请稍候…</p>}
      <Form.Item label="接入方式" name="kind" rules={[{ required: true, message: '请选择接入方式' }]}>
        <Select aria-label="接入方式" options={options} virtual={false} disabled={editing} onChange={value => {
          if (onExisting && (configured(value) || providers.some(item => item.id === value && item.connectionId))) { onExisting(value); return; }
          const next = providerInitial(providers.find(item => item.id === value));
          form.setFieldsValue({ ...next, apiKey: undefined });
          setClearKey(false);
        }} />
      </Form.Item>
      <p className="amm-provider-form-hint">{hint}</p>
      {magpie && <Form.Item label="本机地址（可选）" name="baseUrl" rules={editing ? [{ required: true, whitespace: true, message: '请输入本机 Magpie 地址' }] : undefined}><Input aria-label="本机 Magpie 地址" placeholder="自动发现，例如 http://127.0.0.1:3425" maxLength={2048} /></Form.Item>}
      {custom && <>
        <Form.Item label="显示名称" name="label" rules={[{ required: true, whitespace: true, message: '请输入显示名称' }]}>
          <Input aria-label="显示名称" placeholder="例如：公司模型网关" maxLength={160} />
        </Form.Item>
        <Form.Item label="API 协议" name="protocol" rules={[{ required: true, message: '请选择 API 协议' }]}>
          <Select aria-label="API 协议" options={CUSTOM_PROVIDER_PROTOCOLS.map(item => ({ value: item.value, label: item.label }))} />
        </Form.Item>
        <Form.Item label="Base URL" name="baseUrl" rules={[{ required: true, type: 'url', message: '请输入有效的 Base URL' }]}>
          <Input aria-label="Base URL" placeholder="https://gateway.example.com/v1" maxLength={2048} />
        </Form.Item>
        <Form.Item label="模型列表路径" name="modelsPath" extra={customProviderModelsUrl(baseUrl, modelsPath)}
          rules={[{ pattern: /^\/(?!\/)[^\s?#]*$/, message: '请输入以 / 开头且不含空白或查询参数的相对路径' }]}>
          <Input aria-label="模型列表路径" placeholder={DEFAULT_CUSTOM_MODELS_PATH} maxLength={2048} />
        </Form.Item>
        <p className="amm-provider-form-hint">请求地址：<span className="mono">{customProviderEndpoint(protocol, baseUrl)}</span></p>
      </>}
      {(custom || apiKey) && <Form.Item label="API Key" name="apiKey" rules={apiKey && !hasKey ? [{ required: true, whitespace: true, message: '请输入 API Key' }] : undefined}
        extra={hasKey && !clearKey ? '已保存密钥，留空保留原密钥。' : custom ? '端点无需认证时留空。' : provider?.authentication?.description ?? '使用该供应商的官方 API。'}>
        <Input.Password aria-label="API Key" autoComplete="new-password" placeholder={hasKey ? '已保存，留空保持不变' : provider?.authentication?.placeholder ?? 'sk-...'} />
      </Form.Item>}
      {custom && hasKey && <Button size="small" onClick={() => { form.setFieldValue('apiKey', undefined); setClearKey(value => !value); }}>{clearKey ? '保留原密钥' : '清除已保存的密钥'}</Button>}
    </Form>
  </DrawerShell>;
}

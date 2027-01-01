import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  Alert,
  Button,
  Dropdown,
  Empty,
  Input,
  InputNumber,
  Modal,
  Progress,
  Select,
  Space,
  Switch,
  Tag,
  Tooltip,
  type MenuProps,
} from 'antd';
import {
  ArrowLeftOutlined,
  DownOutlined,
  DownloadOutlined,
  EllipsisOutlined,
  LockOutlined,
  LoginOutlined,
  PlusOutlined,
  ReloadOutlined,
  SearchOutlined,
  SettingOutlined,
  ThunderboltOutlined,
  UpOutlined,
} from '@ant-design/icons';
import type { ManagedModel, ModelSourceView } from './AccountModelManager.tsx';
import { ModelModalShell, type ModelModalShellHandle } from './ModelModalShell.tsx';
import {
  isCustomEndpointDirty,
  isModelSettingsDirty,
  type ModalAsyncTask,
} from './model-modal-guard.ts';
import { formatQuotaPercent, groupQuotaWindows, quotaResetCountdown } from './account-quota-view.ts';
import { contextWindowText, parseContextWindow } from './context-window.ts';
import type { SharedModelDefaultPreference, modelDefaults } from './conversation-preferences.ts';
import {
  CUSTOM_PROVIDER_PROTOCOLS,
  DEFAULT_CUSTOM_MODELS_PATH,
  customProviderEndpoint,
  customProviderModelsUrl,
  upsertCustomModel,
  type CustomProviderDiscoverInput,
  type CustomProviderDiscoverResult,
  type CustomProviderModelInput,
  type CustomProviderProtocol,
} from './custom-provider-model.ts';
import {
  evaluateProviderStatus,
  providerSubtitle,
  resolveModelExecutor,
} from './provider-status.ts';
import { reasoningEffortLabel, sortReasoningEfforts } from './conversation-options.ts';
import type { ConnectionView } from './types.ts';
import type { CustomTestResultView } from './CustomApiSetupWizard.tsx';

type DetailView = 'overview' | 'model-settings' | 'edit-custom';

export interface SupplierDetailModalProps {
  open: boolean;
  source: ModelSourceView;
  connections: ConnectionView[];
  defaults: ReturnType<typeof modelDefaults>;
  currentDefault?: SharedModelDefaultPreference | null;
  busy: boolean;
  refreshing: boolean;
  error?: string;
  renderMagpieQuota?(sourceId: string): ReactNode;
  renderExecutorPreparation?(connectionId: string, onStatus: (task: ModalAsyncTask | null) => void): ReactNode;
  onClose(reason?: 'normal' | 'discard' | 'background'): void;
  onBackgroundTask?(task: ModalAsyncTask): void;
  onDefault(value: SharedModelDefaultPreference): void;
  onProviderExecutor(sourceId: string, connectionId: string | null): void;
  onSaveModelSettings(sourceId: string, modelId: string, patch: { preferredExecutor?: string | null; contextWindow?: number | null }): void;
  onEnableModels(changes: Array<{ sourceId: string; modelId: string; enabled: boolean }>): void;
  onRefresh(sourceId: string): void;
  onLogin(sourceId: string): void;
  onCancelLogin?(sourceId: string): void;
  onDisconnect(sourceId: string): void;
  onDeleteProvider?(sourceId: string): Promise<void>;
  onConfigureKey?(sourceId: string, apiKey: string): Promise<void>;
  onOpenMagpieWizard?(sourceId: string): void;
  onOpenProvider?(sourceId: string): void;
  onSourceEnabled?(sourceId: string, enabled: boolean): void;
  onCustomModels?(sourceId: string, models: CustomProviderModelInput[]): Promise<void>;
  onCustomDiscover?(input: CustomProviderDiscoverInput): Promise<CustomProviderDiscoverResult>;
  onTestCustom?(input: { accountId?: string; baseUrl: string; protocol: CustomProviderProtocol; modelsPath?: string; useApiKey: boolean; apiKey?: string }): Promise<CustomTestResultView>;
  onSaveCustomEndpoint?(sourceId: string, input: {
    label: string;
    baseUrl: string;
    protocol: CustomProviderProtocol;
    modelsPath: string;
    useApiKey: boolean;
    apiKey?: string;
    models: CustomProviderModelInput[];
  }): Promise<void>;
  onSwitchManagedAccount?(sourceId: string): void;
  onLogoutManaged?(sourceId: string): void;
}

function CompactQuota({ source, magpieQuota }: { source: ModelSourceView; magpieQuota?: ReactNode }) {
  if (magpieQuota) return <div className="sdm-quota-panel">{magpieQuota}</div>;
  if (!source.windows.length && !source.balanceLabels?.length) {
    return (
      <div className="sdm-quota-panel">
        <small style={{ color: 'var(--soft-muted, #6b7280)' }}>
          {source.quotaNote || '平台暂未提供可读取的额度明细。'}
        </small>
        {source.billingUrl && (
          <Button type="link" size="small" href={source.billingUrl} target="_blank" rel="noopener noreferrer" style={{ alignSelf: 'flex-start', padding: 0 }}>
            {source.billingLabel || '查看账单'}
          </Button>
        )}
      </div>
    );
  }
  return (
    <div className="sdm-quota-panel">
      {source.balanceLabels?.map(line => (
        <div key={line} style={{ fontSize: 'var(--font-size-secondary)' }}>{line}</div>
      ))}
      {groupQuotaWindows(source.windows).map(([label, windows]) => (
        <div key={label ?? 'usage'} style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          {label && <strong style={{ fontSize: 'var(--font-size-meta)', color: 'var(--soft-muted, #6b7280)' }}>{label}</strong>}
          {windows.map(w => (
            <div key={w.id} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
              <span style={{ fontSize: 'var(--font-size-secondary)' }}>
                {w.label}
                {quotaResetCountdown(w.resetsAt) && (
                  <small style={{ marginLeft: 8, color: 'var(--soft-muted, #6b7280)' }}>{quotaResetCountdown(w.resetsAt)}</small>
                )}
              </span>
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 'var(--font-size-secondary)' }}>
                剩余 {formatQuotaPercent(w.remainingPercent)}%
                <Progress type="circle" percent={Number(formatQuotaPercent(w.remainingPercent))} size={16} strokeWidth={8} showInfo={false} strokeColor={w.remainingPercent > 25 ? 'var(--soft-primary)' : '#b77b35'} />
              </span>
            </div>
          ))}
        </div>
      ))}
      {source.billingUrl && (
        <Button type="link" size="small" href={source.billingUrl} target="_blank" rel="noopener noreferrer" style={{ alignSelf: 'flex-start', padding: 0 }}>
          {source.billingLabel || '查看账单'}
        </Button>
      )}
    </div>
  );
}

/**
 * Large centered modal for managing a single existing supplier.
 * All sub-flows (per-model advanced settings, custom endpoint editing, inline executor installation)
 * stay inside the SAME modal with zero stacked large modals and strict diff-based dirty protection.
 */
export function SupplierDetailModal({
  open,
  source,
  connections,
  defaults,
  currentDefault,
  busy,
  refreshing,
  error,
  renderMagpieQuota,
  renderExecutorPreparation,
  onClose,
  onBackgroundTask,
  onDefault,
  onProviderExecutor,
  onSaveModelSettings,
  onEnableModels,
  onRefresh,
  onLogin,
  onCancelLogin,
  onDisconnect,
  onDeleteProvider,
  onConfigureKey,
  onOpenMagpieWizard,
  onOpenProvider,
  onSourceEnabled,
  onCustomModels,
  onCustomDiscover,
  onTestCustom,
  onSaveCustomEndpoint,
  onSwitchManagedAccount,
  onLogoutManaged,
}: SupplierDetailModalProps) {
  const modalRef = useRef<ModelModalShellHandle>(null);
  const [view, setView] = useState<DetailView>('overview');
  const [modelSearch, setModelSearch] = useState('');
  const [upstreamFilter, setUpstreamFilter] = useState('all');
  const [quotaExpanded, setQuotaExpanded] = useState(false);

  // Inline API key draft (dirty iff trimmed input > 0)
  const [keyEditing, setKeyEditing] = useState(false);
  const [keyDraft, setKeyDraft] = useState('');
  const [keySaving, setKeySaving] = useState(false);

  // Inline executor installation inside the same modal
  const [prepExecutorId, setPrepExecutorId] = useState<string | null>(null);
  const [prepAsyncTask, setPrepAsyncTask] = useState<ModalAsyncTask | null>(null);

  // Custom API discovery & inline manual add
  const [discovering, setDiscovering] = useState(false);
  const [discoveryNotice, setDiscoveryNotice] = useState('');
  const [manualOpen, setManualOpen] = useState(false);
  const [manualId, setManualId] = useState('');
  const [manualLabel, setManualLabel] = useState('');
  const [manualWindow, setManualWindow] = useState<number | null>(null);
  const [manualSaving, setManualSaving] = useState(false);

  // Per-model settings in-place view draft
  const [editingModelId, setEditingModelId] = useState<string | null>(null);
  const [modelExecDraft, setModelExecDraft] = useState<string | null>(null);
  const [modelContextDraft, setModelContextDraft] = useState('');
  const [modelContextInvalid, setModelContextInvalid] = useState(false);

  // Custom endpoint edit in-place view draft
  const [customLabel, setCustomLabel] = useState('');
  const [customProtocol, setCustomProtocol] = useState<CustomProviderProtocol>('chat-completions');
  const [customBaseUrl, setCustomBaseUrl] = useState('');
  const [customModelsPath, setCustomModelsPath] = useState(DEFAULT_CUSTOM_MODELS_PATH);
  const [customUseApiKey, setCustomUseApiKey] = useState(false);
  const [customApiKey, setCustomApiKey] = useState('');
  const [customTesting, setCustomTesting] = useState(false);
  const [customTestResult, setCustomTestResult] = useState<CustomTestResultView | null>(null);
  const [customSaving, setCustomSaving] = useState(false);
  const [customError, setCustomError] = useState('');

  // Small delete confirmation dialog (only destructive confirmation uses a small modal)
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleteBusy, setDeleteBusy] = useState(false);

  const info = evaluateProviderStatus(source, connections);
  const editingModel = editingModelId ? source.models.find(item => item.id === editingModelId) : undefined;

  // Reset inline executor installer automatically when a compatible executor becomes ready
  useEffect(() => {
    if (prepExecutorId && info.readyExecutors.some(item => item.id === prepExecutorId)) {
      setPrepExecutorId(null);
      setPrepAsyncTask(null);
    }
  }, [info.readyExecutors, prepExecutorId]);

  const initialModelDraft = useMemo(() => {
    if (!editingModel) return { preferredExecutor: null, contextDraft: '' };
    return {
      preferredExecutor: editingModel.preferredExecutor ?? null,
      contextDraft: contextWindowText(editingModel.contextOverride ?? editingModel.contextWindow),
    };
  }, [editingModel]);

  const modelSettingsDirty = view === 'model-settings' && editingModel
    ? isModelSettingsDirty(
        { preferredExecutor: modelExecDraft, contextDraft: modelContextDraft },
        initialModelDraft,
      )
    : false;

  const initialCustomSnapshot = useMemo(() => ({
    label: source.providerLabel,
    protocol: (source.custom?.protocol ?? 'chat-completions') as CustomProviderProtocol,
    baseUrl: source.custom?.baseUrl ?? '',
    modelsPath: source.custom?.modelsPath ?? DEFAULT_CUSTOM_MODELS_PATH,
    useApiKey: Boolean(source.custom?.useApiKey || source.credentialConfigured),
  }), [source.credentialConfigured, source.custom?.baseUrl, source.custom?.modelsPath, source.custom?.protocol, source.custom?.useApiKey, source.providerLabel]);

  const customEditDirty = view === 'edit-custom'
    ? isCustomEndpointDirty(
        {
          label: customLabel,
          protocol: customProtocol,
          baseUrl: customBaseUrl,
          modelsPath: customModelsPath,
          useApiKey: customUseApiKey,
          apiKey: customApiKey,
        },
        initialCustomSnapshot,
      )
    : false;

  const apiKeyDirty = keyDraft.trim().length > 0;
  const manualDirty = manualOpen && (manualId.trim().length > 0 || manualLabel.trim().length > 0 || manualWindow !== null);
  const isDirty = modelSettingsDirty || customEditDirty || apiKeyDirty || manualDirty;

  // Honest active async task reporting
  const asyncTask = useMemo<ModalAsyncTask | null>(() => {
    if (keySaving || manualSaving || customSaving || deleteBusy) {
      return {
        kind: 'saving',
        label: '正在保存配置',
        description: '正在向 Buildr 写入最新设置，请稍候完成。',
        canBackground: false,
        canCancel: false,
      };
    }
    if (customTesting || discovering) {
      return {
        kind: 'testing',
        label: customTesting ? '正在测试连接' : '正在读取模型列表',
        description: '正在向目标端点发起只读探测请求。',
        canBackground: false,
        canCancel: false,
      };
    }
    if (prepAsyncTask) return prepAsyncTask;
    if (source.loginPending) {
      return {
        kind: 'login',
        label: '等待浏览器授权登录',
        description: source.loginMessage || '请在打开的官方浏览器页面完成授权，完成后 Buildr 会自动同步模型。',
        canBackground: true,
        canCancel: Boolean(onCancelLogin),
        cancelLabel: '取消登录',
        onCancel: onCancelLogin ? () => onCancelLogin(source.id) : undefined,
      };
    }
    return null;
  }, [customSaving, customTesting, deleteBusy, discovering, keySaving, manualSaving, onCancelLogin, prepAsyncTask, source.id, source.loginMessage, source.loginPending]);

  const upstreamOptions = useMemo(() => {
    if (source.provider !== 'magpie') return [];
    const seen = new Map<string, string>();
    for (const model of source.models) {
      if (model.upstreamProvider && model.upstreamProviderLabel && !seen.has(model.upstreamProvider)) {
        seen.set(model.upstreamProvider, model.upstreamProviderLabel);
      }
    }
    return [...seen.entries()].map(([id, label]) => ({ value: id, label }));
  }, [source.models, source.provider]);

  const filteredModels = useMemo(() => {
    const q = modelSearch.trim().toLowerCase();
    return source.models.filter(model => {
      if (source.provider === 'magpie' && upstreamFilter !== 'all' && model.upstreamProvider !== upstreamFilter) return false;
      if (!q) return true;
      return `${model.label} ${model.id} ${model.upstreamProviderLabel ?? ''}`.toLowerCase().includes(q);
    });
  }, [modelSearch, source.models, source.provider, upstreamFilter]);

  function openModelSettings(model: ManagedModel) {
    setEditingModelId(model.id);
    setModelExecDraft(model.preferredExecutor ?? null);
    setModelContextDraft(contextWindowText(model.contextOverride ?? model.contextWindow));
    setModelContextInvalid(false);
    setView('model-settings');
  }

  function openEditCustom() {
    setCustomLabel(initialCustomSnapshot.label);
    setCustomProtocol(initialCustomSnapshot.protocol);
    setCustomBaseUrl(initialCustomSnapshot.baseUrl);
    setCustomModelsPath(initialCustomSnapshot.modelsPath);
    setCustomUseApiKey(initialCustomSnapshot.useApiKey);
    setCustomApiKey('');
    setCustomTestResult(null);
    setCustomError('');
    setView('edit-custom');
  }

  function backToOverview() {
    const targetDirty = view === 'model-settings' ? modelSettingsDirty : view === 'edit-custom' ? customEditDirty : false;
    modalRef.current?.requestGuard(
      targetDirty,
      () => {
        setView('overview');
        setEditingModelId(null);
        setCustomApiKey('');
        setCustomError('');
      },
      '当前子页面有尚未保存的修改，返回列表将丢失这些修改。',
    );
  }

  function handleSaveModelSettings() {
    if (!editingModel) return;
    const trimmed = modelContextDraft.trim();
    const initialTrimmed = initialModelDraft.contextDraft.trim();
    const contextChanged = trimmed !== initialTrimmed;
    const execChanged = modelExecDraft !== initialModelDraft.preferredExecutor;
    let parsedContext: number | null | undefined;
    if (contextChanged) {
      if (trimmed === '') {
        parsedContext = null;
      } else {
        const tokens = parseContextWindow(trimmed);
        if (tokens === undefined || (tokens !== null && tokens > (editingModel.reportedContextWindow ?? 10000000))) {
          setModelContextInvalid(true);
          return;
        }
        parsedContext = tokens !== null && editingModel.defaultContextWindow !== undefined && tokens === editingModel.defaultContextWindow
          ? null
          : tokens;
      }
    }
    setModelContextInvalid(false);
    onSaveModelSettings(source.id, editingModel.id, {
      ...(execChanged ? { preferredExecutor: modelExecDraft } : {}),
      ...(contextChanged ? { contextWindow: parsedContext } : {}),
    });
    setView('overview');
    setEditingModelId(null);
  }

  async function handleSaveApiKey() {
    const key = keyDraft.trim();
    if (!key || !onConfigureKey) return;
    setKeySaving(true);
    try {
      await onConfigureKey(source.id, key);
      setKeyDraft('');
      setKeyEditing(false);
    } finally {
      setKeySaving(false);
    }
  }

  async function handleDiscoverCustom() {
    if (!onCustomDiscover || !source.custom) return;
    setDiscovering(true);
    setDiscoveryNotice('');
    try {
      const result = await onCustomDiscover({
        accountId: source.id,
        baseUrl: source.custom.baseUrl,
        protocol: source.custom.protocol,
        modelsPath: source.custom.modelsPath ?? DEFAULT_CUSTOM_MODELS_PATH,
        useApiKey: source.custom.useApiKey,
      });
      if (result.models.length && onCustomModels) {
        const merged = result.models.reduce(
          (acc, item) => upsertCustomModel(acc, { id: item.id, ...(item.label ? { label: item.label } : {}) }),
          [...(source.custom.models ?? [])],
        );
        await onCustomModels(source.id, merged);
        setDiscoveryNotice(`已读取 ${result.models.length} 个模型。`);
      } else {
        setDiscoveryNotice(result.diagnostic || '未发现新模型，可点击「手动添加」。');
      }
    } catch (failure) {
      setDiscoveryNotice(failure instanceof Error ? failure.message : '读取模型失败，可手动添加。');
    } finally {
      setDiscovering(false);
    }
  }

  async function handleAddManual() {
    if (!source.custom || !onCustomModels || !manualId.trim()) return;
    setManualSaving(true);
    try {
      const next = upsertCustomModel(source.custom.models, {
        id: manualId.trim(),
        label: manualLabel.trim() || undefined,
        ...(manualWindow ? { contextWindow: manualWindow } : {}),
      });
      await onCustomModels(source.id, next);
      setManualId('');
      setManualLabel('');
      setManualWindow(null);
      setManualOpen(false);
    } finally {
      setManualSaving(false);
    }
  }

  async function handleTestCustomEndpoint() {
    if (!onTestCustom) return;
    if (!customBaseUrl.trim()) {
      setCustomError('请填写 Base URL。');
      return;
    }
    setCustomTesting(true);
    setCustomError('');
    try {
      const result = await onTestCustom({
        accountId: source.id,
        baseUrl: customBaseUrl.trim(),
        protocol: customProtocol,
        modelsPath: customModelsPath.trim() || DEFAULT_CUSTOM_MODELS_PATH,
        useApiKey: customUseApiKey,
        ...(customApiKey.trim() ? { apiKey: customApiKey.trim() } : {}),
      });
      setCustomTestResult(result);
    } catch (failure) {
      setCustomError(failure instanceof Error ? failure.message : '连接测试失败。');
    } finally {
      setCustomTesting(false);
    }
  }

  async function handleSaveCustomEndpoint() {
    if (!onSaveCustomEndpoint || !source.custom) return;
    if (!customLabel.trim()) { setCustomError('请填写显示名称。'); return; }
    if (!customBaseUrl.trim()) { setCustomError('请填写 Base URL。'); return; }
    setCustomSaving(true);
    setCustomError('');
    try {
      await onSaveCustomEndpoint(source.id, {
        label: customLabel.trim(),
        baseUrl: customBaseUrl.trim(),
        protocol: customProtocol,
        modelsPath: customModelsPath.trim() || DEFAULT_CUSTOM_MODELS_PATH,
        useApiKey: customUseApiKey,
        ...(customApiKey.trim() ? { apiKey: customApiKey.trim() } : {}),
        models: source.custom.models ?? [],
      });
      setCustomApiKey('');
      setCustomTestResult(null);
      setView('overview');
    } catch (failure) {
      setCustomError(failure instanceof Error ? failure.message : '保存端点参数失败。');
    } finally {
      setCustomSaving(false);
    }
  }

  const menuItems: MenuProps['items'] = (() => {
    const items: MenuProps['items'] = [];
    const apiKey = source.authType === 'api-key';
    const custom = source.provider === 'custom';
    const magpie = source.provider === 'magpie';
    items.push({ key: 'refresh', label: '刷新状态与模型' });
    if (magpie && onOpenProvider) items.push({ key: 'open-magpie', label: '打开 Magpie 配置页' });
    if (magpie && onOpenMagpieWizard) items.push({ key: 'magpie-wizard', label: '运行 Magpie 配置向导' });
    if (custom && onSaveCustomEndpoint) items.push({ key: 'edit', label: '编辑连接参数' });
    if (apiKey && source.credentialConfigured) items.push({ key: 'api-key', label: '更换 API Key' });
    if (source.status === 'ready' && !apiKey && !custom && !magpie && !source.hostKeyringAuth) {
      items.push({ key: 'relogin', label: '重新登录' });
    }
    if (source.managed && onSwitchManagedAccount) items.push({ key: 'switch', label: '切换账号' });
    if (onSourceEnabled) {
      items.push({ type: 'divider' });
      items.push({ key: 'toggle-enabled', label: source.sourceEnabled === false ? '启用供应商' : '停用供应商' });
    }
    if (source.status !== 'not-authenticated' && (source.managed ? onLogoutManaged : true)) {
      items.push({ key: 'disconnect', label: source.managed ? '退出登录' : '断开连接' });
    }
    if (!source.managed && !source.id.startsWith('new-') && onDeleteProvider) {
      items.push({ type: 'divider' });
      items.push({ key: 'delete', label: '删除供应商', danger: true });
    }
    return items;
  })();

  const modalTitle = view === 'model-settings' && editingModel
    ? editingModel.label
    : view === 'edit-custom'
      ? `编辑 ${source.providerLabel}`
      : source.providerLabel;

  const modalSubtitle = view === 'model-settings'
    ? `${source.providerLabel} · 模型高级设置`
    : view === 'edit-custom'
      ? '连接参数与探测'
      : providerSubtitle(source) || undefined;

  const headerExtra = view === 'overview' ? (
    <>
      <Button
        size="small"
        type="text"
        aria-label={`刷新${source.providerLabel}`}
        icon={<ReloadOutlined />}
        loading={refreshing}
        disabled={busy}
        onClick={() => onRefresh(source.id)}
      />
      <Dropdown
        trigger={['click']}
        menu={{
          items: menuItems,
          onClick: ({ key }) => {
            if (key === 'refresh') onRefresh(source.id);
            else if (key === 'open-magpie') onOpenProvider?.(source.id);
            else if (key === 'magpie-wizard') onOpenMagpieWizard?.(source.id);
            else if (key === 'edit') openEditCustom();
            else if (key === 'api-key') { setKeyEditing(true); setKeyDraft(''); }
            else if (key === 'relogin') onLogin(source.id);
            else if (key === 'switch') onSwitchManagedAccount?.(source.id);
            else if (key === 'toggle-enabled') onSourceEnabled?.(source.id, source.sourceEnabled === false);
            else if (key === 'disconnect') {
              if (source.managed && onLogoutManaged) onLogoutManaged(source.id);
              else onDisconnect(source.id);
            } else if (key === 'delete') setDeleteOpen(true);
          },
        }}
      >
        <Button size="small" type="text" aria-label={`${source.providerLabel}更多操作`} icon={<EllipsisOutlined />} disabled={busy} />
      </Dropdown>
    </>
  ) : undefined;

  const footerContent = (() => {
    if (view === 'model-settings' && editingModel) {
      return (
        <>
          <span className="model-modal-dirty-hint">
            {modelSettingsDirty && <><span className="model-modal-dirty-dot" />有未保存的修改</>}
          </span>
          <Space>
            <Button onClick={backToOverview}>返回</Button>
            <Button type="primary" disabled={!modelSettingsDirty || busy} onClick={handleSaveModelSettings}>
              保存设置
            </Button>
          </Space>
        </>
      );
    }
    if (view === 'edit-custom') {
      return (
        <>
          <span className="model-modal-dirty-hint">
            {customEditDirty && <><span className="model-modal-dirty-dot" />有未保存的修改</>}
          </span>
          <Space>
            <Button disabled={customSaving || customTesting} onClick={backToOverview}>取消</Button>
            <Button
              type="primary"
              loading={customSaving}
              disabled={!customEditDirty || customTesting || busy || !customLabel.trim() || !customBaseUrl.trim()}
              onClick={() => void handleSaveCustomEndpoint()}
            >
              保存连接参数
            </Button>
          </Space>
        </>
      );
    }
    return (
      <>
        <span className="model-modal-dirty-hint">
          {isDirty && <><span className="model-modal-dirty-dot" />有未保存的修改</>}
        </span>
        <Space>
          <Button onClick={() => modalRef.current?.requestClose()}>关闭</Button>
          {keyEditing && (
            <Button
              type="primary"
              loading={keySaving}
              disabled={busy || !keyDraft.trim()}
              onClick={() => void handleSaveApiKey()}
            >
              保存并验证密钥
            </Button>
          )}
        </Space>
      </>
    );
  })();

  const dirtyDescription = view === 'model-settings'
    ? '该模型的执行器或上下文设置尚未保存。退出将放弃这些修改。'
    : view === 'edit-custom'
      ? '自定义端点参数尚未保存。退出将放弃这些修改。'
      : apiKeyDirty
        ? '你输入的 API Key 尚未保存验证。退出将丢失已输入内容。'
        : '正在编辑的手动模型草稿尚未添加。退出将丢失已输入内容。';

  const modalWidth = view === 'model-settings'
    ? 'min(540px, calc(100vw - 32px))'
    : view === 'edit-custom'
      ? 'min(620px, calc(100vw - 32px))'
      : 'min(820px, calc(100vw - 32px))';

  return (
    <>
      <ModelModalShell
        ref={modalRef}
        open={open}
        width={modalWidth}
        title={modalTitle}
        subtitle={modalSubtitle}
        titleBadge={view === 'overview' ? (
          <Tooltip title={info.detail}>
            <Tag color={info.color === 'default' ? undefined : info.color}>{info.label}</Tag>
          </Tooltip>
        ) : undefined}
        leading={view === 'overview' ? (
          <span className={`amm-provider-mark is-${source.provider}`}>{source.providerLabel[0]}</span>
        ) : (
          <Button
            type="text"
            size="small"
            aria-label="返回模型列表"
            icon={<ArrowLeftOutlined />}
            onClick={backToOverview}
          />
        )}
        extra={headerExtra}
        footer={footerContent}
        dirty={isDirty}
        dirtyDescription={dirtyDescription}
        asyncTask={asyncTask}
        closeAriaLabel={`关闭${source.providerLabel}管理`}
        onBackgroundTask={onBackgroundTask}
        onDiscard={() => {
          setKeyDraft('');
          setCustomApiKey('');
          setManualId('');
          setManualLabel('');
          setManualWindow(null);
          setManualOpen(false);
        }}
        onClose={onClose}
      >
        {error && <Alert type="warning" showIcon message={error} />}

        {view === 'overview' && (
          <>
            {source.diagnostic && info.state !== 'ready' && (
              <Alert type={info.state === 'unavailable' ? 'warning' : 'info'} showIcon message={source.diagnostic} />
            )}

            <div className="sdm-summary-card">
              <div className="sdm-summary-row">
                <div className="sdm-summary-label">
                  <span className="sdm-summary-key">账号</span>
                  <span className="sdm-summary-val">
                    {source.status === 'ready'
                      ? (providerSubtitle(source) || '已连接')
                      : source.loginPending
                        ? (source.loginMessage || '正在等待浏览器授权…')
                        : source.authType === 'api-key'
                          ? '请输入 API Key 完成验证'
                          : '尚未登录'}
                  </span>
                </div>
                <Space size={6}>
                  {source.status === 'ready' && (
                    <Button
                      size="small"
                      type="text"
                      icon={quotaExpanded ? <UpOutlined /> : <DownOutlined />}
                      onClick={() => setQuotaExpanded(prev => !prev)}
                    >
                      查看额度详情
                    </Button>
                  )}
                  {source.loginPending ? (
                    <>
                      {source.loginUrl && (
                        <Button size="small" href={source.loginUrl} target="_blank" rel="noopener noreferrer">
                          打开登录页
                        </Button>
                      )}
                      {onCancelLogin && (
                        <Button size="small" onClick={() => onCancelLogin(source.id)}>取消登录</Button>
                      )}
                    </>
                  ) : source.status !== 'ready' && source.authType !== 'api-key' && source.provider !== 'custom' && source.provider !== 'magpie' ? (
                    <Button
                      size="small"
                      type="primary"
                      icon={source.program === 'missing' ? <DownloadOutlined /> : <LoginOutlined />}
                      disabled={busy}
                      onClick={() => {
                        if (source.program === 'missing' && info.fixedExecutorId && renderExecutorPreparation) {
                          setPrepExecutorId(info.fixedExecutorId);
                        } else {
                          onLogin(source.id);
                        }
                      }}
                    >
                      {source.program === 'missing' ? '安装执行器' : source.status === 'expired' ? '重新登录' : '登录账号'}
                    </Button>
                  ) : source.provider === 'magpie' && (source.status !== 'ready' || source.models.length === 0) ? (
                    <Space size={6}>
                      {onOpenProvider && source.status === 'ready' && (
                        <Button size="small" type="primary" onClick={() => onOpenProvider(source.id)}>打开配置页</Button>
                      )}
                      {onOpenMagpieWizard && (
                        <Button size="small" onClick={() => onOpenMagpieWizard(source.id)}>打开向导</Button>
                      )}
                    </Space>
                  ) : source.provider === 'custom' && source.status !== 'ready' && onSaveCustomEndpoint ? (
                    <Button size="small" type="primary" onClick={openEditCustom}>编辑连接</Button>
                  ) : null}
                </Space>
              </div>

              {source.authType === 'api-key' && (source.status !== 'ready' || keyEditing) && (
                <Space.Compact block>
                  <Input.Password
                    aria-label={`${source.providerLabel} API Key`}
                    placeholder={source.apiKeyHint || 'sk-...'}
                    autoComplete="new-password"
                    value={keyDraft}
                    disabled={busy || keySaving}
                    onChange={event => setKeyDraft(event.target.value)}
                  />
                  <Button
                    type="primary"
                    loading={keySaving}
                    disabled={busy || !onConfigureKey || !keyDraft.trim()}
                    onClick={() => void handleSaveApiKey()}
                  >
                    保存并验证
                  </Button>
                  {source.status === 'ready' && (
                    <Button onClick={() => modalRef.current?.requestGuard(apiKeyDirty, () => { setKeyDraft(''); setKeyEditing(false); }, '输入的 API Key 尚未保存，确认放弃？')}>
                      取消
                    </Button>
                  )}
                </Space.Compact>
              )}

              {source.status === 'ready' && quotaExpanded && (
                <CompactQuota
                  source={source}
                  magpieQuota={source.provider === 'magpie' && renderMagpieQuota ? renderMagpieQuota(source.id) : undefined}
                />
              )}

              <div className="sdm-summary-row">
                <div className="sdm-summary-label">
                  <span className="sdm-summary-key">默认执行器</span>
                  {info.isFixedExecutor ? (
                    <Tooltip title={info.fixedReason}>
                      <span className="sdm-summary-val">
                        <LockOutlined style={{ marginRight: 5 }} />
                        Antigravity（固定）
                      </span>
                    </Tooltip>
                  ) : info.readyExecutors.length === 0 ? (
                    <span className="sdm-summary-val" style={{ color: 'var(--soft-muted, #6b7280)' }}>缺少兼容执行器</span>
                  ) : (
                    <Select
                      size="small"
                      aria-label={`${source.providerLabel} 默认执行器`}
                      disabled={busy || source.sourceEnabled === false}
                      value={source.preferredExecutor ?? '__auto__'}
                      style={{ minWidth: 220 }}
                      options={[
                        { value: '__auto__', label: `自动推荐（${info.readyExecutors[0]?.label ?? '—'}）` },
                        ...info.compatibleExecutors.map(item => ({
                          value: item.id,
                          label: `${item.label}${item.ready ? '' : '（未准备）'}`,
                          disabled: !item.ready,
                        })),
                      ]}
                      onChange={value => onProviderExecutor(source.id, value === '__auto__' ? null : value)}
                    />
                  )}
                </div>
                {info.readyExecutors.length === 0 && renderExecutorPreparation && !prepExecutorId && (
                  <Button
                    size="small"
                    type="primary"
                    icon={<DownloadOutlined />}
                    disabled={busy}
                    onClick={() => setPrepExecutorId(info.fixedExecutorId ?? info.compatibleExecutors[0]?.id ?? 'codex')}
                  >
                    安装执行器
                  </Button>
                )}
              </div>

              {prepExecutorId && renderExecutorPreparation && (
                <div className="sdm-inline-prep">
                  {renderExecutorPreparation(prepExecutorId, setPrepAsyncTask)}
                  <div style={{ marginTop: 8, textAlign: 'right' }}>
                    <Button size="small" disabled={Boolean(prepAsyncTask)} onClick={() => { setPrepExecutorId(null); setPrepAsyncTask(null); }}>
                      收起安装面板
                    </Button>
                  </div>
                </div>
              )}
            </div>

            <div className="sdm-models-section">
              <div className="sdm-models-header">
                <h3>模型</h3>
                <span className="sdm-models-count">
                  {info.enabledCount} / {source.models.length} 已启用
                </span>
                {source.provider === 'custom' && source.custom && (
                  <Space size={4}>
                    {onCustomDiscover && (
                      <Button size="small" loading={discovering} disabled={busy} onClick={() => void handleDiscoverCustom()}>
                        读取模型
                      </Button>
                    )}
                    {onCustomModels && (
                      <Button size="small" icon={<PlusOutlined />} disabled={busy} onClick={() => setManualOpen(prev => !prev)}>
                        手动添加
                      </Button>
                    )}
                  </Space>
                )}
                {upstreamOptions.length > 0 && (
                  <Select
                    size="small"
                    aria-label="筛选上游来源"
                    value={upstreamFilter}
                    style={{ width: 120 }}
                    options={[{ value: 'all', label: '全部上游' }, ...upstreamOptions]}
                    onChange={setUpstreamFilter}
                  />
                )}
                <Input
                  size="small"
                  className="sdm-models-search"
                  allowClear
                  prefix={<SearchOutlined aria-hidden="true" />}
                  aria-label="搜索模型"
                  placeholder="搜索模型"
                  value={modelSearch}
                  onChange={event => setModelSearch(event.target.value)}
                />
              </div>

              {manualOpen && (
                <div className="sdm-manual-add-bar">
                  <Input size="small" aria-label="手动模型 ID" placeholder="模型 ID（如 qwen2.5:14b）" value={manualId} onChange={e => setManualId(e.target.value)} />
                  <Input size="small" aria-label="手动模型显示名" placeholder="显示名（可选）" value={manualLabel} onChange={e => setManualLabel(e.target.value)} />
                  <InputNumber size="small" aria-label="手动模型上下文" placeholder="上下文" min={1024} max={10000000} style={{ width: '100%' }} value={manualWindow} onChange={v => setManualWindow(v)} />
                  <Button size="small" type="primary" loading={manualSaving} disabled={!manualId.trim() || busy} onClick={() => void handleAddManual()}>
                    添加
                  </Button>
                  <Button size="small" onClick={() => modalRef.current?.requestGuard(manualDirty, () => { setManualId(''); setManualLabel(''); setManualWindow(null); setManualOpen(false); }, '手动模型草稿尚未添加，确认放弃？')}>
                    取消
                  </Button>
                </div>
              )}

              {discoveryNotice && <Alert type="info" showIcon message={discoveryNotice} closable onClose={() => setDiscoveryNotice('')} />}

              {filteredModels.length === 0 ? (
                <Empty
                  image={Empty.PRESENTED_IMAGE_SIMPLE}
                  description={source.models.length ? '没有匹配的模型' : source.status === 'ready' ? '尚未发现模型，请刷新或手动添加' : '完成账号连接后会自动获取可用模型'}
                />
              ) : (
                <div className="sdm-model-list" role="list">
                  {filteredModels.map(model => {
                    const resolved = resolveModelExecutor(model, source, connections);
                    const execText = resolved.isFixed
                      ? `${resolved.effective?.label ?? 'Antigravity'}（固定）`
                      : resolved.source === 'model'
                        ? `${resolved.effective?.label ?? model.preferredExecutor}`
                        : '跟随供应商默认';
                    return (
                      <div key={model.id} className="sdm-model-row" role="listitem" data-model-id={model.id}>
                        <div className="sdm-model-name">
                          <strong>{model.label}</strong>
                          {model.upstreamProviderLabel && <Tag>{model.upstreamProviderLabel}</Tag>}
                        </div>
                        <span className={`sdm-model-exec${resolved.source === 'model' ? ' is-override' : ''}`}>
                          {execText}
                        </span>
                        <Button
                          size="small"
                          type="text"
                          aria-label={`${model.label} 设置`}
                          icon={<SettingOutlined />}
                          onClick={() => openModelSettings(model)}
                        />
                        <Switch
                          size="small"
                          aria-label={`启用 ${model.label}`}
                          checked={model.enabled}
                          disabled={busy || source.sourceEnabled === false}
                          onChange={checked => onEnableModels([{ sourceId: source.id, modelId: model.id, enabled: checked }])}
                        />
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </>
        )}

        {view === 'model-settings' && editingModel && (() => {
          const resolved = resolveModelExecutor(editingModel, source, connections);
          const efforts = editingModel.efforts?.length
            ? sortReasoningEfforts(editingModel.efforts).map(e => reasoningEffortLabel(e)).join(' / ')
            : undefined;
          const defaultEntry = defaults.find(d => d.value.modelAccountId === source.id && d.value.model === editingModel.id);
          const isGlobalDefault = Boolean(currentDefault && currentDefault.modelAccountId === source.id && currentDefault.model === editingModel.id);
          const providerDefaultLabel = resolved.providerDefault
            ? (resolved.compatible.find(e => e.id === resolved.providerDefault)?.label ?? resolved.providerDefault)
            : (resolved.ready[0]?.label ? `自动推荐（${resolved.ready[0].label}）` : '自动推荐');
          const limitHint = editingModel.reportedContextWindow
            ? `可配置上限 ${contextWindowText(editingModel.reportedContextWindow)}`
            : '支持输入正整数或 K（如 200K）；留空恢复默认';

          return (
            <div className="sdm-subview">
              <div className="sdm-field-card">
                <div className="sdm-field">
                  <label>模型 ID</label>
                  <code style={{ fontSize: 'var(--font-size-secondary)' }}>{editingModel.id}</code>
                </div>

                <div className="sdm-field">
                  <label>执行器</label>
                  {resolved.isFixed ? (
                    <div style={{ fontSize: 'var(--font-size-secondary)', color: 'var(--soft-muted, #6b7280)' }}>
                      <LockOutlined style={{ marginRight: 6 }} />
                      {resolved.effective?.label ?? 'Antigravity'}（固定）
                      {resolved.fixedReason && <div style={{ marginTop: 4 }}>{resolved.fixedReason}</div>}
                    </div>
                  ) : (
                    <Select
                      aria-label={`${editingModel.label} 执行器`}
                      disabled={busy || !resolved.ready.length}
                      value={modelExecDraft ?? '__follow__'}
                      options={[
                        { value: '__follow__', label: `跟随供应商默认（${providerDefaultLabel}）` },
                        ...resolved.compatible.map(opt => ({
                          value: opt.id,
                          label: `${opt.label}${opt.ready ? '' : '（未准备）'}`,
                          disabled: !opt.ready,
                        })),
                      ]}
                      onChange={value => setModelExecDraft(value === '__follow__' ? null : value)}
                    />
                  )}
                  <small>默认跟随供应商设置；单独指定后不受供应商默认执行器变更影响。</small>
                </div>

                <div className="sdm-field">
                  <label>上下文窗口上限</label>
                  <Space.Compact block>
                    <Input
                      aria-label={`${editingModel.label}上下文窗口`}
                      placeholder="如 200K"
                      status={modelContextInvalid ? 'error' : undefined}
                      value={modelContextDraft}
                      disabled={busy}
                      onChange={event => {
                        setModelContextDraft(event.target.value);
                        setModelContextInvalid(false);
                      }}
                    />
                    <Button
                      disabled={busy || (editingModel.defaultContextWindow === undefined && !modelContextDraft)}
                      onClick={() => {
                        setModelContextDraft(contextWindowText(editingModel.defaultContextWindow ?? editingModel.reportedContextWindow ?? undefined));
                        setModelContextInvalid(false);
                      }}
                    >
                      恢复默认
                    </Button>
                  </Space.Compact>
                  <small style={modelContextInvalid ? { color: '#c94a4a' } : undefined}>
                    {modelContextInvalid ? `格式无效或超出限制，${limitHint}` : limitHint}
                  </small>
                </div>

                {efforts && (
                  <div className="sdm-field">
                    <label>支持推理强度</label>
                    <span style={{ fontSize: 'var(--font-size-secondary)' }}>{efforts}</span>
                  </div>
                )}

                {editingModel.enabled && defaultEntry && (
                  <div className="sdm-field">
                    <label>全局默认模型</label>
                    <div>
                      <Button
                        type={isGlobalDefault ? 'default' : 'primary'}
                        disabled={isGlobalDefault || busy}
                        onClick={() => onDefault({ ...defaultEntry.value, executorOverride: false })}
                      >
                        {isGlobalDefault ? '当前已是全局默认模型' : '设为全局默认模型'}
                      </Button>
                    </div>
                  </div>
                )}
              </div>
            </div>
          );
        })()}

        {view === 'edit-custom' && (
          <div className="sdm-subview">
            {customError && <Alert type="error" showIcon message={customError} />}
            <div className="sdm-field-card">
              <div className="sdm-field">
                <label>显示名称</label>
                <Input aria-label="显示名称" value={customLabel} onChange={e => setCustomLabel(e.target.value)} maxLength={160} />
              </div>
              <div className="sdm-field">
                <label>Base URL</label>
                <Input aria-label="Base URL" value={customBaseUrl} onChange={e => setCustomBaseUrl(e.target.value)} maxLength={2048} />
                <small>请求地址：<span className="mono">{customProviderEndpoint(customProtocol, customBaseUrl)}</span></small>
              </div>
              <div className="sdm-field">
                <label>API 协议</label>
                <Select aria-label="API 协议" value={customProtocol} options={CUSTOM_PROVIDER_PROTOCOLS.map(item => ({ value: item.value, label: item.label }))} onChange={setCustomProtocol} />
              </div>
              <div className="sdm-field">
                <label>模型列表路径</label>
                <Input aria-label="模型列表路径" value={customModelsPath} onChange={e => setCustomModelsPath(e.target.value)} maxLength={2048} />
                <small>{customProviderModelsUrl(customBaseUrl, customModelsPath)}</small>
              </div>
              <div className="sdm-field">
                <label>使用 API Key</label>
                <Space>
                  <Switch aria-label="使用 API Key" checked={customUseApiKey} onChange={setCustomUseApiKey} />
                  <small>{customUseApiKey ? '向端点发送认证密钥' : '本地或免认证端点保持关闭'}</small>
                </Space>
              </div>
              {customUseApiKey && (
                <div className="sdm-field">
                  <label>API Key</label>
                  <Input.Password
                    aria-label="API Key"
                    autoComplete="new-password"
                    placeholder={source.credentialConfigured ? '已保存，留空保持不变' : 'sk-...'}
                    value={customApiKey}
                    onChange={e => setCustomApiKey(e.target.value)}
                  />
                </div>
              )}
              <div>
                <Button icon={<ThunderboltOutlined />} loading={customTesting} disabled={customSaving || busy} onClick={() => void handleTestCustomEndpoint()}>
                  测试连接并读取模型
                </Button>
              </div>
              {customTestResult && (
                <Alert
                  type={customTestResult.status === 'ok' ? 'success' : customTestResult.status === 'no-catalog' ? 'warning' : 'error'}
                  showIcon
                  message={customTestResult.status === 'ok'
                    ? `连接成功，发现 ${customTestResult.models.length} 个模型`
                    : customTestResult.status === 'no-catalog'
                      ? '端点可达，但不支持自动读取模型列表'
                      : '连接测试未通过'}
                  description={customTestResult.diagnostic}
                />
              )}
            </div>
          </div>
        )}
      </ModelModalShell>

      <Modal
        open={deleteOpen}
        centered
        width={420}
        title={`删除 ${source.providerLabel}？`}
        okText="删除"
        okButtonProps={{ danger: true, loading: deleteBusy }}
        cancelText="取消"
        onCancel={() => !deleteBusy && setDeleteOpen(false)}
        onOk={() => {
          if (!onDeleteProvider) return;
          setDeleteBusy(true);
          void onDeleteProvider(source.id).then(() => {
            setDeleteOpen(false);
            onClose('normal');
          }).finally(() => setDeleteBusy(false));
        }}
      >
        <p style={{ margin: 0 }}>删除后该供应商的模型将不再可用，已有历史对话记录保持不变。</p>
      </Modal>
    </>
  );
}

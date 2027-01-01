import { useMemo, useState, type ReactNode } from 'react';
import {
  Alert,
  Button,
  Checkbox,
  Dropdown,
  Empty,
  Input,
  InputNumber,
  Modal,
  Popover,
  Progress,
  Select,
  Space,
  Switch,
  Tag,
  Tooltip,
  type MenuProps,
} from 'antd';
import {
  DownOutlined,
  DownloadOutlined,
  EllipsisOutlined,
  LockOutlined,
  LoginOutlined,
  PlusOutlined,
  ReloadOutlined,
  SearchOutlined,
  SettingOutlined,
  UpOutlined,
} from '@ant-design/icons';
import type { ManagedModel, ModelSourceView } from './AccountModelManager.tsx';
import { ModelContextInput } from './ModelContextInput.tsx';
import { DirectSupplierPicker } from './ProviderConnectionDrawer.tsx';
import { formatQuotaPercent, groupQuotaWindows, quotaResetCountdown } from './account-quota-view.ts';
import type { SharedModelDefaultPreference, modelDefaults } from './conversation-preferences.ts';
import { DEFAULT_CUSTOM_MODELS_PATH, upsertCustomModel, type CustomProviderDiscoverInput, type CustomProviderDiscoverResult, type CustomProviderModelInput } from './custom-provider-model.ts';
import type { DirectSupplierOption } from './provider-presets.ts';
import {
  EXECUTOR_SOURCE_LABELS,
  evaluateProviderStatus,
  hasUsableModel,
  providerSubtitle,
  resolveModelExecutor,
} from './provider-status.ts';
import { reasoningEffortLabel, sortReasoningEfforts } from './conversation-options.ts';
import type { ConnectionView } from './types.ts';
import './models-workspace.css';

export interface ModelsWorkspaceProps {
  sources: ModelSourceView[];
  connections: ConnectionView[];
  defaults: ReturnType<typeof modelDefaults>;
  currentDefault?: SharedModelDefaultPreference | null;
  configuredProviders: string[];
  selectedSourceId: string | null;
  showComponents: boolean;
  showDisabled: boolean;
  busy: boolean;
  refreshingIds: string[];
  runtimePanel: ReactNode;
  error?: string;
  renderMagpieQuota?(sourceId: string): ReactNode;
  onSelectSource(sourceId: string): void;
  onToggleComponents(open: boolean): void;
  onShowDisabled(value: boolean): void;
  onPickSupplier(option?: DirectSupplierOption): void;
  onDefault(value: SharedModelDefaultPreference): void;
  onProviderExecutor(sourceId: string, connectionId: string | null): void;
  onModelExecutor(sourceId: string, modelId: string, connectionId: string | null): void;
  onEnableModels(changes: Array<{ sourceId: string; modelId: string; enabled: boolean }>): void;
  onContext(sourceId: string, modelId: string, value: number | null): void;
  onRefresh(target: string): void;
  onLogin(sourceId: string): void;
  onCancelLogin?(sourceId: string): void;
  onDisconnect(sourceId: string): void;
  onDeleteProvider?(sourceId: string): Promise<void>;
  onConfigureKey?(sourceId: string, apiKey: string): Promise<void>;
  onEditProvider?(sourceId: string): void;
  onOpenProvider?(sourceId: string): void;
  onSourceEnabled?(sourceId: string, enabled: boolean): void;
  onPrepareExecutor(connectionId: string): void;
  onCustomModels?(sourceId: string, models: CustomProviderModelInput[]): Promise<void>;
  onCustomDiscover?(input: CustomProviderDiscoverInput): Promise<CustomProviderDiscoverResult>;
  onSwitchManagedAccount?(sourceId: string): void;
  onLogoutManaged?(sourceId: string): void;
}

function dotClass(state: string): string {
  if (state === 'ready') return 'is-ready';
  if (state === 'unavailable') return 'is-error';
  if (state === 'disabled') return 'is-disabled';
  return 'is-warning';
}

function CompactQuota({ source, magpieQuota }: { source: ModelSourceView; magpieQuota?: ReactNode }) {
  if (magpieQuota) return <div className="mw-quota-details">{magpieQuota}</div>;
  if (!source.windows.length && !source.balanceLabels?.length) {
    return (
      <div className="mw-quota-details">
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
    <div className="mw-quota-details">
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
                <Progress type="circle" percent={Number(formatQuotaPercent(w.remainingPercent))} size={16} strokeWidth={8} showInfo={false} strokeColor={w.remainingPercent > 25 ? 'var(--soft-accent, #2b6e61)' : '#b77b35'} />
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
 * Fixed master-detail model management workspace.
 * Left rail keeps all suppliers + Add + Executor Management permanently anchored.
 * Right pane edits the selected supplier in place with no back-navigation jump or dual tabs.
 */
export function ModelsWorkspace({
  sources,
  connections,
  defaults,
  currentDefault,
  configuredProviders,
  selectedSourceId,
  showComponents,
  showDisabled,
  busy,
  refreshingIds,
  runtimePanel,
  error,
  renderMagpieQuota,
  onSelectSource,
  onToggleComponents,
  onShowDisabled,
  onPickSupplier,
  onDefault,
  onProviderExecutor,
  onModelExecutor,
  onEnableModels,
  onContext,
  onRefresh,
  onLogin,
  onCancelLogin,
  onDisconnect,
  onDeleteProvider,
  onConfigureKey,
  onEditProvider,
  onOpenProvider,
  onSourceEnabled,
  onPrepareExecutor,
  onCustomModels,
  onCustomDiscover,
  onSwitchManagedAccount,
  onLogoutManaged,
}: ModelsWorkspaceProps) {
  const [railSearch, setRailSearch] = useState('');
  const [modelSearch, setModelSearch] = useState('');
  const [upstreamFilter, setUpstreamFilter] = useState('all');
  const [quotaExpanded, setQuotaExpanded] = useState<Record<string, boolean>>({});
  const [keyInputs, setKeyInputs] = useState<Record<string, string>>({});
  const [keyEditing, setKeyEditing] = useState<Record<string, boolean>>({});
  const [discovering, setDiscovering] = useState(false);
  const [discoveryNotice, setDiscoveryNotice] = useState('');
  const [manualOpen, setManualOpen] = useState(false);
  const [manualId, setManualId] = useState('');
  const [manualLabel, setManualLabel] = useState('');
  const [manualWindow, setManualWindow] = useState<number | null>(null);
  const [deleting, setDeleting] = useState<ModelSourceView | null>(null);
  const [deleteBusy, setDeleteBusy] = useState(false);

  const visibleSources = useMemo(() => {
    const base = sources.filter(item => showDisabled || item.sourceEnabled !== false);
    const q = railSearch.trim().toLowerCase();
    if (!q) return base;
    return base.filter(item => `${item.providerLabel} ${item.accountLabel} ${item.custom?.baseUrl ?? ''}`.toLowerCase().includes(q));
  }, [railSearch, showDisabled, sources]);

  const disabledCount = sources.filter(item => item.sourceEnabled === false).length;
  const usable = hasUsableModel(sources, connections, defaults.length);

  // Active global default entry + dynamically resolved executor (never shows a duplicate dropdown!)
  const defaultIndex = currentDefault
    ? defaults.findIndex(d =>
        d.value.model === currentDefault.model &&
        d.value.modelAccountId === currentDefault.modelAccountId &&
        (!currentDefault.modelAccountIdentity || d.value.modelAccountIdentity === currentDefault.modelAccountIdentity))
    : -1;
  const activeDefault = defaultIndex >= 0 ? defaults[defaultIndex] : undefined;
  const activeDefaultRoute = activeDefault
    ? (currentDefault?.executorOverride && currentDefault.connectionId
        ? activeDefault.routes.find(r => r.id === currentDefault.connectionId) ?? activeDefault.routes[0]
        : activeDefault.routes.find(r => r.id === activeDefault.value.connectionId) ?? activeDefault.routes[0])
    : undefined;
  const activeDefaultSourceLabel = activeDefault
    ? (currentDefault?.executorOverride && currentDefault.connectionId !== activeDefault.value.connectionId
        ? '手动覆盖'
        : EXECUTOR_SOURCE_LABELS[activeDefault.executorSource])
    : undefined;

  const selectedSource = !showComponents && selectedSourceId
    ? sources.find(item => item.id === selectedSourceId)
    : undefined;
  const selectedInfo = selectedSource ? evaluateProviderStatus(selectedSource, connections) : undefined;
  const isRefreshingSelected = Boolean(selectedSource && refreshingIds.includes(selectedSource.id));

  const upstreamOptions = useMemo(() => {
    if (!selectedSource || selectedSource.provider !== 'magpie') return [];
    const seen = new Map<string, string>();
    for (const model of selectedSource.models) {
      if (model.upstreamProvider && model.upstreamProviderLabel && !seen.has(model.upstreamProvider)) {
        seen.set(model.upstreamProvider, model.upstreamProviderLabel);
      }
    }
    return [...seen.entries()].map(([id, label]) => ({ value: id, label }));
  }, [selectedSource]);

  const filteredModels = useMemo(() => {
    if (!selectedSource) return [];
    const q = modelSearch.trim().toLowerCase();
    return selectedSource.models.filter(model => {
      if (selectedSource.provider === 'magpie' && upstreamFilter !== 'all' && model.upstreamProvider !== upstreamFilter) return false;
      if (!q) return true;
      return `${model.label} ${model.id} ${model.upstreamProviderLabel ?? ''}`.toLowerCase().includes(q);
    });
  }, [modelSearch, selectedSource, upstreamFilter]);

  function handleSelectSource(id: string) {
    setModelSearch('');
    setUpstreamFilter('all');
    setDiscoveryNotice('');
    onToggleComponents(false);
    onSelectSource(id);
  }

  async function handleDiscoverCustom(source: ModelSourceView) {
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
    if (!selectedSource?.custom || !onCustomModels || !manualId.trim()) return;
    const next = upsertCustomModel(selectedSource.custom.models, {
      id: manualId.trim(),
      label: manualLabel.trim() || undefined,
      ...(manualWindow ? { contextWindow: manualWindow } : {}),
    });
    await onCustomModels(selectedSource.id, next);
    setManualId('');
    setManualLabel('');
    setManualWindow(null);
    setManualOpen(false);
  }

  function menuItems(source: ModelSourceView): MenuProps['items'] {
    const items: MenuProps['items'] = [];
    const apiKey = source.authType === 'api-key';
    const custom = source.provider === 'custom';
    const magpie = source.provider === 'magpie';
    items.push({ key: 'refresh', label: '刷新状态与模型' });
    if (magpie && onOpenProvider) items.push({ key: 'open-magpie', label: '打开 Magpie 配置页' });
    if (magpie && onEditProvider) items.push({ key: 'magpie-wizard', label: '运行 Magpie 配置向导' });
    if (custom && onEditProvider) items.push({ key: 'edit', label: '编辑连接参数' });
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
  }

  function renderModelSettings(source: ModelSourceView, model: ManagedModel) {
    const resolved = resolveModelExecutor(model, source, connections);
    const efforts = model.efforts?.length ? sortReasoningEfforts(model.efforts).map(e => reasoningEffortLabel(e)).join(' / ') : undefined;
    const defaultEntry = defaults.find(d => d.value.modelAccountId === source.id && d.value.model === model.id);
    const isGlobalDefault = Boolean(currentDefault && currentDefault.modelAccountId === source.id && currentDefault.model === model.id);
    const providerDefaultLabel = resolved.providerDefault
      ? (resolved.compatible.find(e => e.id === resolved.providerDefault)?.label ?? resolved.providerDefault)
      : (resolved.ready[0]?.label ? `自动推荐（${resolved.ready[0].label}）` : '自动推荐');

    return (
      <div className="mw-model-popover">
        <div className="mw-model-popover-field">
          <label>执行器</label>
          {resolved.isFixed ? (
            <div style={{ fontSize: 'var(--font-size-secondary)', color: 'var(--soft-muted, #6b7280)' }}>
              <LockOutlined style={{ marginRight: 6 }} />
              {resolved.effective?.label ?? 'Antigravity'}（固定）
              {resolved.fixedReason && <div style={{ marginTop: 4 }}>{resolved.fixedReason}</div>}
            </div>
          ) : (
            <Select
              size="small"
              aria-label={`${model.label} 执行器`}
              disabled={busy || !resolved.ready.length}
              value={model.preferredExecutor ?? '__follow__'}
              options={[
                { value: '__follow__', label: `跟随供应商默认（${providerDefaultLabel}）` },
                ...resolved.compatible.map(opt => ({
                  value: opt.id,
                  label: `${opt.label}${opt.ready ? '' : '（未准备）'}`,
                  disabled: !opt.ready,
                })),
              ]}
              onChange={value => onModelExecutor(source.id, model.id, value === '__follow__' ? null : value)}
            />
          )}
        </div>
        <div className="mw-model-popover-field">
          <label>上下文窗口上限</label>
          <ModelContextInput
            label={model.label}
            value={model.contextWindow}
            override={model.contextOverride}
            reported={model.reportedContextWindow}
            defaultWindow={model.defaultContextWindow ?? model.contextWindow}
            disabled={busy}
            onSave={value => onContext(source.id, model.id, value)}
          />
        </div>
        {efforts && (
          <div className="mw-model-popover-field">
            <label>支持推理强度</label>
            <span style={{ fontSize: 'var(--font-size-secondary)' }}>{efforts}</span>
          </div>
        )}
        {model.enabled && defaultEntry && (
          <Button
            size="small"
            type={isGlobalDefault ? 'default' : 'primary'}
            disabled={isGlobalDefault || busy}
            onClick={() => onDefault({ ...defaultEntry.value, executorOverride: false })}
          >
            {isGlobalDefault ? '当前已是全局默认模型' : '设为全局默认模型'}
          </Button>
        )}
      </div>
    );
  }

  return (
    <div className="models-workspace" data-layout="master-detail">
      <header className="mw-topbar" aria-label="全局默认模型">
        <div className="mw-default-control">
          <span className="mw-default-label">默认模型</span>
          <Select
            className="mw-default-select"
            aria-label="默认模型"
            showSearch
            optionFilterProp="label"
            disabled={busy || !defaults.length}
            value={defaultIndex >= 0 ? defaultIndex : undefined}
            placeholder={usable ? '选择默认模型' : '添加供应商并启用模型后自动生效'}
            options={defaults.map((entry, idx) => ({ value: idx, label: entry.label }))}
            onChange={idx => {
              const chosen = defaults[idx];
              if (chosen) onDefault({ ...chosen.value, executorOverride: false });
            }}
          />
        </div>
        {activeDefault && activeDefaultRoute && (
          <div className="mw-default-executor" aria-label="生效执行器">
            <span>生效执行器</span>
            <strong>{activeDefaultRoute.label}</strong>
            <Tag color={activeDefault.executorSource === 'model' ? 'blue' : undefined}>
              {activeDefaultSourceLabel}
            </Tag>
          </div>
        )}
      </header>

      {error && <Alert type="warning" showIcon message={error} />}

      <div className="mw-split">
        <aside className="mw-rail" aria-label="供应商列表">
          <div className="mw-rail-head">
            <Input
              size="small"
              allowClear
              prefix={<SearchOutlined aria-hidden="true" />}
              aria-label="搜索供应商"
              placeholder="搜索供应商"
              value={railSearch}
              onChange={event => setRailSearch(event.target.value)}
            />
          </div>
          <div className="mw-rail-list" role="listbox" aria-label="已配置供应商">
            {visibleSources.length === 0 ? (
              <div style={{ padding: '18px 8px' }}>
                <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={railSearch.trim() ? '无匹配项' : '暂无供应商'} />
              </div>
            ) : visibleSources.map(item => {
              const st = evaluateProviderStatus(item, connections);
              const active = !showComponents && selectedSource?.id === item.id;
              const sub = st.state === 'ready'
                ? `${st.enabledCount} / ${item.models.length} 已启用`
                : st.label;
              return (
                <button
                  key={item.id}
                  type="button"
                  role="option"
                  aria-selected={active}
                  data-provider={item.provider}
                  data-state={st.state}
                  className={`mw-rail-item${active ? ' is-active' : ''}`}
                  onClick={() => handleSelectSource(item.id)}
                >
                  <span className={`mw-rail-dot ${dotClass(st.state)}`} aria-hidden="true" />
                  <span className="mw-rail-item-body">
                    <strong>{item.providerLabel}</strong>
                    <small>{sub}</small>
                  </span>
                </button>
              );
            })}
          </div>
          {disabledCount > 0 && (
            <div className="mw-rail-disabled-toggle">
              <Checkbox checked={showDisabled} onChange={event => onShowDisabled(event.target.checked)}>
                显示已停用 ({disabledCount})
              </Checkbox>
            </div>
          )}
          <div className="mw-rail-footer">
            <Button
              type="primary"
              icon={<PlusOutlined />}
              disabled={busy}
              onClick={() => onPickSupplier()}
            >
              添加供应商
            </Button>
            <Button
              type={showComponents ? 'default' : 'text'}
              icon={<SettingOutlined />}
              aria-pressed={showComponents}
              onClick={() => onToggleComponents(!showComponents)}
            >
              执行器管理
            </Button>
          </div>
        </aside>

        <section className="mw-main" aria-label={showComponents ? '执行器管理' : selectedSource ? selectedSource.providerLabel : '添加第一个供应商'}>
          {showComponents ? (
            runtimePanel
          ) : !selectedSource || !selectedInfo ? (
            <div className="mw-onboarding">
              <DirectSupplierPicker
                compact
                configuredProviders={configuredProviders}
                title={sources.length ? '选择供应商或新增接入' : '配置你的第一个模型供应商'}
                description="直接选择你要使用的供应商。Buildr 会在正常流程内完成连接、执行器检测与安装，以及推荐模型启用。"
                onSelect={option => onPickSupplier(option)}
              />
            </div>
          ) : (
            <>
              <div className="mw-detail-header">
                <div className="mw-detail-title">
                  <span className={`amm-provider-mark is-${selectedSource.provider}`}>{selectedSource.providerLabel[0]}</span>
                  <h3>{selectedSource.providerLabel}</h3>
                  <Tooltip title={selectedInfo.detail}>
                    <Tag color={selectedInfo.color === 'default' ? undefined : selectedInfo.color}>
                      {selectedInfo.label}
                    </Tag>
                  </Tooltip>
                </div>
                <Space size={6}>
                  <Button
                    size="small"
                    aria-label={`刷新${selectedSource.providerLabel}`}
                    icon={<ReloadOutlined />}
                    loading={isRefreshingSelected}
                    disabled={busy}
                    onClick={() => onRefresh(selectedSource.id)}
                  />
                  <Dropdown
                    trigger={['click']}
                    menu={{
                      items: menuItems(selectedSource),
                      onClick: ({ key }) => {
                        if (key === 'refresh') onRefresh(selectedSource.id);
                        else if (key === 'open-magpie') onOpenProvider?.(selectedSource.id);
                        else if (key === 'magpie-wizard' || key === 'edit') onEditProvider?.(selectedSource.id);
                        else if (key === 'api-key') setKeyEditing(prev => ({ ...prev, [selectedSource.id]: true }));
                        else if (key === 'relogin') onLogin(selectedSource.id);
                        else if (key === 'switch') onSwitchManagedAccount?.(selectedSource.id);
                        else if (key === 'toggle-enabled') onSourceEnabled?.(selectedSource.id, selectedSource.sourceEnabled === false);
                        else if (key === 'disconnect') {
                          if (selectedSource.managed && onLogoutManaged) onLogoutManaged(selectedSource.id);
                          else onDisconnect(selectedSource.id);
                        } else if (key === 'delete') setDeleting(selectedSource);
                      },
                    }}
                  >
                    <Button size="small" aria-label={`${selectedSource.providerLabel}更多操作`} icon={<EllipsisOutlined />} disabled={busy} />
                  </Dropdown>
                </Space>
              </div>

              {selectedSource.diagnostic && selectedInfo.state !== 'ready' && (
                <Alert type={selectedInfo.state === 'unavailable' ? 'warning' : 'info'} showIcon message={selectedSource.diagnostic} />
              )}

              <div className="mw-summary-box">
                {/* Account / Connection compact row */}
                <div className="mw-summary-row">
                  <div className="mw-summary-row-label">
                    <span className="mw-summary-key">账号</span>
                    <span className="mw-summary-val">
                      {selectedSource.status === 'ready'
                        ? (providerSubtitle(selectedSource) || '已连接')
                        : selectedSource.loginPending
                          ? (selectedSource.loginMessage || '正在等待浏览器授权…')
                          : selectedSource.authType === 'api-key'
                            ? '请输入 API Key 完成验证'
                            : '尚未登录'}
                    </span>
                  </div>
                  <Space size={6}>
                    {selectedSource.status === 'ready' && (
                      <Button
                        size="small"
                        type="text"
                        icon={quotaExpanded[selectedSource.id] ? <UpOutlined /> : <DownOutlined />}
                        onClick={() => setQuotaExpanded(prev => ({ ...prev, [selectedSource.id]: !prev[selectedSource.id] }))}
                      >
                        额度详情
                      </Button>
                    )}
                    {selectedSource.loginPending ? (
                      <>
                        {selectedSource.loginUrl && (
                          <Button size="small" href={selectedSource.loginUrl} target="_blank" rel="noopener noreferrer">
                            打开登录页
                          </Button>
                        )}
                        {onCancelLogin && (
                          <Button size="small" onClick={() => onCancelLogin(selectedSource.id)}>取消登录</Button>
                        )}
                      </>
                    ) : selectedSource.status !== 'ready' && selectedSource.authType !== 'api-key' && selectedSource.provider !== 'custom' && selectedSource.provider !== 'magpie' ? (
                      <Button
                        size="small"
                        type="primary"
                        icon={selectedSource.program === 'missing' ? <DownloadOutlined /> : <LoginOutlined />}
                        disabled={busy}
                        onClick={() => selectedSource.program === 'missing' && selectedInfo.fixedExecutorId
                          ? onPrepareExecutor(selectedInfo.fixedExecutorId)
                          : onLogin(selectedSource.id)}
                      >
                        {selectedSource.program === 'missing' ? '安装执行器' : selectedSource.status === 'expired' ? '重新登录' : '登录账号'}
                      </Button>
                    ) : selectedSource.provider === 'magpie' && (selectedSource.status !== 'ready' || selectedSource.models.length === 0) ? (
                      <Space size={6}>
                        {onOpenProvider && selectedSource.status === 'ready' && (
                          <Button size="small" type="primary" onClick={() => onOpenProvider(selectedSource.id)}>打开配置页</Button>
                        )}
                        {onEditProvider && (
                          <Button size="small" onClick={() => onEditProvider(selectedSource.id)}>打开向导</Button>
                        )}
                      </Space>
                    ) : selectedSource.provider === 'custom' && selectedSource.status !== 'ready' && onEditProvider ? (
                      <Button size="small" type="primary" onClick={() => onEditProvider(selectedSource.id)}>编辑连接</Button>
                    ) : null}
                  </Space>
                </div>

                {/* Inline API key editor only when unconfigured or explicitly replacing */}
                {selectedSource.authType === 'api-key' && (selectedSource.status !== 'ready' || keyEditing[selectedSource.id]) && (
                  <Space.Compact block>
                    <Input.Password
                      aria-label={`${selectedSource.providerLabel} API Key`}
                      placeholder={selectedSource.apiKeyHint || 'sk-...'}
                      autoComplete="new-password"
                      value={keyInputs[selectedSource.id] ?? ''}
                      disabled={busy}
                      onChange={event => setKeyInputs(prev => ({ ...prev, [selectedSource.id]: event.target.value }))}
                    />
                    <Button
                      type="primary"
                      disabled={busy || !onConfigureKey || !(keyInputs[selectedSource.id] ?? '').trim()}
                      onClick={() => {
                        const key = (keyInputs[selectedSource.id] ?? '').trim();
                        if (!key || !onConfigureKey) return;
                        void onConfigureKey(selectedSource.id, key).then(() => {
                          setKeyInputs(prev => ({ ...prev, [selectedSource.id]: '' }));
                          setKeyEditing(prev => ({ ...prev, [selectedSource.id]: false }));
                        }).catch(() => {});
                      }}
                    >
                      保存并验证
                    </Button>
                    {selectedSource.status === 'ready' && (
                      <Button onClick={() => setKeyEditing(prev => ({ ...prev, [selectedSource.id]: false }))}>取消</Button>
                    )}
                  </Space.Compact>
                )}

                {/* Expandable quota details */}
                {selectedSource.status === 'ready' && quotaExpanded[selectedSource.id] && (
                  <CompactQuota
                    source={selectedSource}
                    magpieQuota={selectedSource.provider === 'magpie' && renderMagpieQuota ? renderMagpieQuota(selectedSource.id) : undefined}
                  />
                )}

                {/* Supplier default executor compact row */}
                <div className="mw-summary-row" style={{ paddingTop: 8, borderTop: '1px solid var(--soft-border, #e2e6ea)' }}>
                  <div className="mw-summary-row-label">
                    <span className="mw-summary-key">默认执行器</span>
                    {selectedInfo.isFixedExecutor ? (
                      <Tooltip title={selectedInfo.fixedReason}>
                        <span className="mw-summary-val">
                          <LockOutlined style={{ marginRight: 5 }} />
                          Antigravity（固定）
                        </span>
                      </Tooltip>
                    ) : selectedInfo.readyExecutors.length === 0 ? (
                      <span className="mw-summary-val" style={{ color: 'var(--soft-muted, #6b7280)' }}>缺少兼容执行器</span>
                    ) : (
                      <Select
                        size="small"
                        aria-label={`${selectedSource.providerLabel} 默认执行器`}
                        disabled={busy || selectedSource.sourceEnabled === false}
                        value={selectedSource.preferredExecutor ?? '__auto__'}
                        style={{ minWidth: 200 }}
                        options={[
                          { value: '__auto__', label: `自动推荐（${selectedInfo.readyExecutors[0]?.label ?? '—'}）` },
                          ...selectedInfo.compatibleExecutors.map(item => ({
                            value: item.id,
                            label: `${item.label}${item.ready ? '' : '（未准备）'}`,
                            disabled: !item.ready,
                          })),
                        ]}
                        onChange={value => onProviderExecutor(selectedSource.id, value === '__auto__' ? null : value)}
                      />
                    )}
                  </div>
                  {selectedInfo.readyExecutors.length === 0 && (
                    <Button
                      size="small"
                      type="primary"
                      icon={<DownloadOutlined />}
                      disabled={busy}
                      onClick={() => onPrepareExecutor(selectedInfo.fixedExecutorId ?? selectedInfo.compatibleExecutors[0]?.id ?? 'codex')}
                    >
                      安装执行器
                    </Button>
                  )}
                </div>
              </div>

              {/* Models main content */}
              <div className="mw-models-section">
                <div className="mw-models-header">
                  <h4>模型</h4>
                  <span className="mw-models-count">
                    {selectedInfo.enabledCount} / {selectedSource.models.length} 已启用
                  </span>
                  {selectedSource.provider === 'custom' && selectedSource.custom && (
                    <Space size={4}>
                      {onCustomDiscover && (
                        <Button size="small" loading={discovering} disabled={busy} onClick={() => void handleDiscoverCustom(selectedSource)}>
                          读取模型
                        </Button>
                      )}
                      {onCustomModels && (
                        <Button size="small" icon={<PlusOutlined />} disabled={busy} onClick={() => setManualOpen(true)}>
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
                    className="mw-models-search"
                    allowClear
                    prefix={<SearchOutlined aria-hidden="true" />}
                    aria-label="搜索模型"
                    placeholder="搜索模型"
                    value={modelSearch}
                    onChange={event => setModelSearch(event.target.value)}
                  />
                </div>

                {discoveryNotice && <Alert type="info" showIcon message={discoveryNotice} closable onClose={() => setDiscoveryNotice('')} />}

                {filteredModels.length === 0 ? (
                  <Empty
                    image={Empty.PRESENTED_IMAGE_SIMPLE}
                    description={selectedSource.models.length ? '没有匹配的模型' : selectedSource.status === 'ready' ? '尚未发现模型，请刷新或手动添加' : '完成账号连接后会自动获取可用模型'}
                  />
                ) : (
                  <div className="mw-model-list" role="list">
                    {filteredModels.map(model => {
                      const resolved = resolveModelExecutor(model, selectedSource, connections);
                      const execText = resolved.isFixed
                        ? `${resolved.effective?.label ?? 'Antigravity'}（固定）`
                        : resolved.source === 'model'
                          ? `${resolved.effective?.label ?? model.preferredExecutor}`
                          : '跟随默认';
                      return (
                        <div key={model.id} className="mw-model-row" role="listitem" data-model-id={model.id}>
                          <div className="mw-model-name">
                            <strong>{model.label}</strong>
                            {model.upstreamProviderLabel && <Tag>{model.upstreamProviderLabel}</Tag>}
                          </div>
                          <span className={`mw-model-exec${resolved.source === 'model' ? ' is-override' : ''}`}>
                            {execText}
                          </span>
                          <Popover
                            trigger="click"
                            placement="bottomRight"
                            title={`${model.label} 设置`}
                            content={renderModelSettings(selectedSource, model)}
                          >
                            <Button
                              size="small"
                              type="text"
                              aria-label={`${model.label} 设置`}
                              icon={<SettingOutlined />}
                            />
                          </Popover>
                          <Switch
                            size="small"
                            aria-label={`启用 ${model.label}`}
                            checked={model.enabled}
                            disabled={busy || selectedSource.sourceEnabled === false}
                            onChange={checked => onEnableModels([{ sourceId: selectedSource.id, modelId: model.id, enabled: checked }])}
                          />
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            </>
          )}
        </section>
      </div>

      <Modal
        open={manualOpen}
        title="手动添加模型"
        okText="添加"
        cancelText="取消"
        okButtonProps={{ disabled: !manualId.trim() || busy }}
        onCancel={() => setManualOpen(false)}
        onOk={() => void handleAddManual()}
      >
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <div>
            <label style={{ display: 'block', marginBottom: 4, fontSize: 'var(--font-size-secondary)' }}>模型 ID</label>
            <Input placeholder="例如 gpt-4o-mini 或 qwen2.5:14b" value={manualId} onChange={e => setManualId(e.target.value)} />
          </div>
          <div>
            <label style={{ display: 'block', marginBottom: 4, fontSize: 'var(--font-size-secondary)' }}>显示名称（可选）</label>
            <Input placeholder="留空则使用模型 ID" value={manualLabel} onChange={e => setManualLabel(e.target.value)} />
          </div>
          <div>
            <label style={{ display: 'block', marginBottom: 4, fontSize: 'var(--font-size-secondary)' }}>上下文窗口（可选）</label>
            <InputNumber style={{ width: '100%' }} min={1024} max={10000000} placeholder="例如 128000" value={manualWindow} onChange={v => setManualWindow(v)} />
          </div>
        </div>
      </Modal>

      <Modal
        open={Boolean(deleting)}
        title={`删除 ${deleting?.providerLabel ?? '供应商'}？`}
        okText="删除"
        okButtonProps={{ danger: true, loading: deleteBusy }}
        cancelText="取消"
        onCancel={() => !deleteBusy && setDeleting(null)}
        onOk={() => {
          if (!deleting || !onDeleteProvider) return;
          setDeleteBusy(true);
          void onDeleteProvider(deleting.id).finally(() => {
            setDeleteBusy(false);
            setDeleting(null);
          });
        }}
      >
        <p>删除后该供应商的模型将不再可用，已有历史对话记录保持不变。</p>
      </Modal>
    </div>
  );
}

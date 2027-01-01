import { useMemo, useState } from 'react';
import { Button, Checkbox, Empty, Input, Select, Spin, Tag, Tooltip } from 'antd';
import {
  LockOutlined,
  PlusOutlined,
  ReloadOutlined,
  RightOutlined,
  SearchOutlined,
  SettingOutlined,
} from '@ant-design/icons';
import { type AccountSelection, type ModelSourceView } from './AccountModelManager.tsx';
import type { ConversationModelPreference, SharedModelDefaultPreference, modelDefaults } from './conversation-preferences.ts';
import type { ConnectionView } from './types.ts';
import { DIRECT_SUPPLIER_CATALOG, type DirectSupplierOption, type OnboardingCategory } from './provider-presets.ts';
import { EXECUTOR_SOURCE_LABELS, evaluateProviderStatus, hasUsableModel, providerSubtitle } from './provider-status.ts';
import './models-overview.css';
import './model-modal.css';

export interface BackgroundTaskBanner {
  id: string;
  label: string;
  description?: string;
  onResume(): void;
}

type Props = {
  sources: ModelSourceView[];
  connections: ConnectionView[];
  defaults: ReturnType<typeof modelDefaults>;
  current?: SharedModelDefaultPreference | null;
  disabled: boolean;
  showDisabled: boolean;
  refreshing: boolean;
  backgroundTasks?: readonly BackgroundTaskBanner[];
  onDefault(value: SharedModelDefaultPreference): void;
  onSelect(value: AccountSelection): void;
  onAdd(category?: OnboardingCategory): void;
  onPickSupplier?(option: DirectSupplierOption): void;
  onRefresh(target?: string): void;
  onShowDisabled(value: boolean): void;
  onComponents(): void;
};

const STATE_RANK: Record<string, number> = {
  ready: 0,
  'needs-models': 1,
  'needs-upstream': 2,
  'needs-executor': 3,
  'login-pending': 4,
  'needs-login': 5,
  unavailable: 6,
  disabled: 7,
};

const QUICK_SUPPLIER_IDS = ['chatgpt', 'google-ai', 'deepseek', 'claude-api', 'magpie', 'ollama', 'custom-endpoint'];

/**
 * Level-1 supplier list page for model management.
 * Pairs with large centered modals (`ProviderConnectionDrawer` wizard + `SupplierDetailModal`)
 * for all onboarding, executor preparation, connection, and per-model customization.
 */
export function ModelsOverview({
  sources,
  connections,
  defaults,
  current,
  disabled,
  showDisabled,
  refreshing,
  backgroundTasks = [],
  onDefault,
  onSelect,
  onAdd,
  onPickSupplier,
  onRefresh,
  onShowDisabled,
  onComponents,
}: Props) {
  const [search, setSearch] = useState('');

  const index = defaults.findIndex(({ value }) =>
    value.model === current?.model
    && value.modelAccountId === current?.modelAccountId
    && (!current?.modelAccountIdentity || value.modelAccountIdentity === current.modelAccountIdentity),
  );
  const selected = index >= 0 ? defaults[index] : undefined;
  const activeRoute = selected
    ? (current?.executorOverride && current.connectionId
        ? selected.routes.find(item => item.id === current.connectionId) ?? selected.routes[0]
        : selected.routes.find(item => item.id === selected.value.connectionId) ?? selected.routes[0])
    : undefined;
  const activeSourceLabel = selected
    ? (current?.executorOverride && current.connectionId !== selected.value.connectionId
        ? '手动覆盖'
        : EXECUTOR_SOURCE_LABELS[selected.executorSource])
    : undefined;

  const usable = hasUsableModel(sources, connections, defaults.length);
  const hidden = sources.filter(s => s.sourceEnabled === false).length;

  const quickSuppliers = useMemo(
    () => QUICK_SUPPLIER_IDS
      .map(id => DIRECT_SUPPLIER_CATALOG.find(item => item.id === id))
      .filter((item): item is DirectSupplierOption => Boolean(item)),
    [],
  );

  const enriched = useMemo(() => {
    const query = search.trim().toLowerCase();
    return sources
      .filter(source => showDisabled || source.sourceEnabled !== false)
      .map(source => {
        const usableCount = defaults.filter(d => d.value.modelAccountId === source.id).length;
        const info = evaluateProviderStatus(source, connections, usableCount);
        const subtitle = providerSubtitle(source);
        return { source, info, subtitle };
      })
      .filter(({ source, info, subtitle }) => {
        if (!query) return true;
        const hay = [
          source.providerLabel,
          source.accountLabel,
          source.modeLabel,
          source.groupLabel,
          subtitle,
          info.label,
          source.custom?.baseUrl,
          info.effectiveExecutor?.label,
        ].filter(Boolean).join(' ').toLowerCase();
        return hay.includes(query);
      })
      .sort((a, b) => (STATE_RANK[a.info.state] ?? 9) - (STATE_RANK[b.info.state] ?? 9));
  }, [connections, defaults, search, showDisabled, sources]);

  const options = defaults.map((item, value) => ({ value, label: item.label }));

  const openSupplierModal = (sourceId: string) => onSelect({ sourceId, tab: 'models' });

  return <div className="models-overview" data-layout="list-modal">
    {!usable && (
      <section className="model-first-guide" aria-label="配置第一个可用模型">
        <div className="model-first-guide-head">
          <div>
            <h3>配置你的第一个模型供应商</h3>
            <small>直接选择供应商后，Buildr 会在弹窗内带你完成执行器准备、连接和模型启用。</small>
          </div>
          <Button type="primary" icon={<PlusOutlined />} disabled={disabled} onClick={() => onAdd()}>
            添加供应商
          </Button>
        </div>
        <div className="model-first-guide-quick">
          {quickSuppliers.map(option => (
            <button
              key={option.id}
              type="button"
              className="model-guide-card"
              disabled={disabled}
              onClick={() => onPickSupplier ? onPickSupplier(option) : onAdd()}
            >
              <div className="model-guide-card-top">
                <strong>{option.label}</strong>
                {option.badge && <Tag>{option.badge}</Tag>}
              </div>
              <span>{option.subtitle}</span>
            </button>
          ))}
        </div>
      </section>
    )}

    {usable && (
      <section className="model-pair-summary" aria-label="全局默认模型">
        <div className="model-pair-main">
          <strong>默认模型</strong>
          <Select
            aria-label="默认模型"
            showSearch
            optionFilterProp="label"
            options={options}
            disabled={disabled || !options.length}
            value={selected ? index : undefined}
            placeholder={current ? '原选择不可用，请重新选择' : '连接供应商并启用模型'}
            onChange={key => {
              const next = defaults[key];
              if (next) {
                onDefault({ ...next.value, executorOverride: false });
              }
            }}
          />
        </div>
        {selected && activeRoute && (
          <div className="model-pair-executor-badge" aria-label="生效执行器">
            <span>生效执行器</span>
            <strong>{activeRoute.label}</strong>
            <Tag color={selected.executorSource === 'model' ? 'blue' : undefined}>
              {activeSourceLabel}
            </Tag>
          </div>
        )}
      </section>
    )}

    {backgroundTasks.length > 0 && (
      <div className="sdm-background-tasks" role="status" aria-label="后台进行中的任务">
        <Spin size="small" />
        <span style={{ flex: '1 1 auto' }}>
          后台进行中：{backgroundTasks.map(task => task.label).join('、')}
        </span>
        {backgroundTasks.map(task => (
          <Button key={task.id} size="small" onClick={task.onResume}>
            查看「{task.label}」
          </Button>
        ))}
      </div>
    )}

    <header className="model-sources-header">
      <h3>供应商</h3>
      <Input
        className="model-sources-search"
        prefix={<SearchOutlined aria-hidden="true" />}
        allowClear
        aria-label="搜索供应商"
        placeholder="搜索供应商、账号、地址或状态"
        value={search}
        onChange={event => setSearch(event.target.value)}
      />
      {hidden > 0 && (
        <Checkbox checked={showDisabled} onChange={event => onShowDisabled(event.target.checked)}>
          显示已停用 ({hidden})
        </Checkbox>
      )}
      <Button
        aria-label="执行器管理"
        icon={<SettingOutlined />}
        onClick={onComponents}
      >
        执行器管理
      </Button>
      <Button
        aria-label="刷新供应商"
        title="刷新供应商"
        icon={<ReloadOutlined />}
        loading={refreshing}
        onClick={() => onRefresh('all')}
      />
      <Button
        aria-label="添加供应商"
        type="primary"
        icon={<PlusOutlined />}
        disabled={disabled}
        onClick={() => onAdd()}
      >
        添加供应商
      </Button>
    </header>

    {enriched.length === 0 ? (
      <div className="model-sources-empty">
        <Empty
          image={Empty.PRESENTED_IMAGE_SIMPLE}
          description={search.trim() ? '没有匹配的供应商' : '还没有添加模型供应商'}
        />
      </div>
    ) : (
      <div className="model-sources" role="list">
        <div className="model-source-columns" aria-hidden="true">
          <span>供应商</span>
          <span>状态</span>
          <span>默认执行器</span>
          <span className="align-right">操作</span>
        </div>
        {enriched.map(({ source, info, subtitle }) => {
          const quota = source.windows.find(w => w.remainingPercent != null);
          return <div
            key={source.id}
            className="model-source-row is-clickable"
            data-provider={source.provider}
            data-state={info.state}
            role="listitem"
            onClick={() => openSupplierModal(source.id)}
          >
            <div className="model-source-main">
              <div className="model-source-name">
                <span className={`amm-provider-mark is-${source.provider}`}>{source.providerLabel[0]}</span>
                <span className="model-source-text">
                  <strong>{source.providerLabel}</strong>
                  <small>{subtitle || '点击管理'}</small>
                </span>
              </div>
              <div className="model-source-meta">
                <span>{info.usableCount} 可用 · {info.enabledCount} / {source.models.length} 已启用</span>
                {quota && (
                  <>
                    <span className="model-meta-sep">·</span>
                    <span>{quota.label}剩余 {quota.remainingPercent}%</span>
                  </>
                )}
              </div>
            </div>

            <div className="model-source-status">
              <Tooltip title={info.detail}>
                <Tag color={info.color === 'default' ? undefined : info.color}>{info.label}</Tag>
              </Tooltip>
            </div>

            <div className="model-source-executor">
              {info.isFixedExecutor ? (
                <Tooltip title={info.fixedReason}>
                  <span className="model-executor-fixed">
                    <LockOutlined aria-hidden="true" /> Antigravity（固定）
                  </span>
                </Tooltip>
              ) : info.readyExecutors.length === 0 ? (
                <span className="model-executor-fixed">缺少兼容执行器</span>
              ) : (
                <span className="model-source-executor-text">
                  {info.effectiveExecutor?.label ?? '自动推荐'}
                </span>
              )}
            </div>

            <div className="model-source-action">
              <Button
                type={info.state === 'ready' || info.state === 'disabled' ? 'text' : 'default'}
                size="small"
                aria-label={`${info.actionLabel} ${source.providerLabel}`}
                disabled={disabled}
                onClick={event => {
                  event.stopPropagation();
                  openSupplierModal(source.id);
                }}
              >
                {info.actionLabel} <RightOutlined />
              </Button>
            </div>
          </div>;
        })}
      </div>
    )}
  </div>;
}

export type { ConversationModelPreference };

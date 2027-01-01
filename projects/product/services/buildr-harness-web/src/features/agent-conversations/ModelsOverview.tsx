import { useMemo, useState } from 'react';
import { Button, Checkbox, Empty, Input, Select, Space, Tag, Tooltip } from 'antd';
import {
  ArrowRightOutlined,
  DownloadOutlined,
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
import { ONBOARDING_CATEGORIES, type OnboardingCategory } from './provider-presets.ts';
import { evaluateProviderStatus, hasUsableModel, providerSubtitle, type ProviderActionKind } from './provider-status.ts';
import './models-overview.css';

type Props = {
  sources: ModelSourceView[];
  connections: ConnectionView[];
  defaults: ReturnType<typeof modelDefaults>;
  current?: SharedModelDefaultPreference | null;
  disabled: boolean;
  showDisabled: boolean;
  refreshing: boolean;
  onDefault(value: SharedModelDefaultPreference): void;
  onProviderExecutor?(sourceId: string, connectionId: string | null): void;
  onSelect(value: AccountSelection): void;
  onAdd(category?: OnboardingCategory): void;
  onRefresh(target?: string): void;
  onShowDisabled(value: boolean): void;
  onComponents(): void;
  onPrepareExecutor?(connectionId: string): void;
  onSourceEnabled?(sourceId: string, enabled: boolean): void;
  onOpenMagpieConfig?(sourceId: string): void;
  onLogin?(sourceId: string): void;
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

export function ModelsOverview({
  sources,
  connections,
  defaults,
  current,
  disabled,
  showDisabled,
  refreshing,
  onDefault,
  onProviderExecutor,
  onSelect,
  onAdd,
  onRefresh,
  onShowDisabled,
  onComponents,
  onPrepareExecutor,
  onSourceEnabled,
  onOpenMagpieConfig,
  onLogin,
}: Props) {
  const [search, setSearch] = useState('');

  const index = defaults.findIndex(({ value }) =>
    value.model === current?.model
    && value.modelAccountId === current?.modelAccountId
    && value.modelAccountIdentity === current?.modelAccountIdentity,
  );
  const selected = defaults[index];
  const preferredRoute = selected?.preferredExecutor
    ? selected.routes.find(item => item.id === selected.preferredExecutor)
    : undefined;
  const activeRoute = current?.executorOverride && current.connectionId
    ? selected?.routes.find(item => item.id === current.connectionId)
    : (selected?.routes.find(item => item.id === current?.connectionId) ?? preferredRoute ?? selected?.routes[0]);
  const isOverridden = Boolean(
    current?.executorOverride
    && preferredRoute
    && activeRoute
    && activeRoute.id !== preferredRoute.id,
  );
  const selectedSource = selected ? sources.find(s => s.id === selected.value.modelAccountId) : undefined;
  const isDefaultFixed = Boolean(selectedSource?.sharing?.kind === 'executor-exclusive' || selectedSource?.exclusiveReason || selectedSource?.provider === 'antigravity');

  const usable = hasUsableModel(sources, connections, defaults.length);
  const hidden = sources.filter(s => s.sourceEnabled === false).length;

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

  function handleRowAction(source: ModelSourceView, actionKind: ProviderActionKind, fixedExecutorId?: string, firstCompatibleId?: string) {
    if (actionKind === 'enable-source' && onSourceEnabled) {
      onSourceEnabled(source.id, true);
      return;
    }
    if (actionKind === 'enable-models') {
      onSelect({ sourceId: source.id, tab: 'models' });
      return;
    }
    if (actionKind === 'install-executor' && onPrepareExecutor) {
      onPrepareExecutor(fixedExecutorId ?? firstCompatibleId ?? 'codex');
      return;
    }
    if (actionKind === 'configure-upstream') {
      if (source.provider === 'magpie' && onOpenMagpieConfig) {
        onOpenMagpieConfig(source.id);
        return;
      }
      onSelect({ sourceId: source.id, tab: 'quota' });
      return;
    }
    if (actionKind === 'login' && onLogin && source.authType !== 'api-key') {
      onLogin(source.id);
      return;
    }
    if (actionKind === 'check') {
      onRefresh(source.id);
      return;
    }
    onSelect({ sourceId: source.id, tab: 'quota' });
  }

  return <div className="models-overview">
    {!usable && (
      <section className="model-first-guide" aria-label="配置第一个可用模型">
        <div className="model-first-guide-head">
          <div>
            <h3>配置第一个可用模型</h3>
            <p className="model-first-guide-steps">
              <span>选择接入方式</span>
              <ArrowRightOutlined aria-hidden="true" />
              <span>准备执行器</span>
              <ArrowRightOutlined aria-hidden="true" />
              <span>连接账号或 API</span>
              <ArrowRightOutlined aria-hidden="true" />
              <span>启用模型</span>
            </p>
          </div>
          <Button type="primary" icon={<PlusOutlined />} disabled={disabled} onClick={() => onAdd()}>
            添加模型供应商
          </Button>
        </div>
        <div className="model-first-guide-grid">
          {ONBOARDING_CATEGORIES.map(category => (
            <button
              key={category.id}
              type="button"
              className="model-guide-card"
              disabled={disabled}
              onClick={() => onAdd(category.id)}
            >
              <strong>{category.title}</strong>
              <span>{category.subtitle}</span>
              <small>{category.steps}</small>
            </button>
          ))}
        </div>
      </section>
    )}

    {usable && (
      <section className="model-pair" aria-label="默认模型与执行器">
        <div>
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
              const inherited = next.preferredExecutor && next.routes.some(r => r.id === next.preferredExecutor)
                ? next.preferredExecutor
                : next.value.connectionId;
              onDefault({
                ...next.value,
                connectionId: inherited,
                executorOverride: false,
              } satisfies SharedModelDefaultPreference);
            }}
          />
        </div>
        <div>
          <div className="model-pair-label">
            <strong>执行器</strong>
            {selected && !isDefaultFixed && (
              isOverridden ? (
                <Space size={4}>
                  <Tag color="blue">已覆盖</Tag>
                  <Button
                    type="link"
                    size="small"
                    style={{ padding: 0, height: 'auto' }}
                    onClick={() => {
                      const inherited = preferredRoute?.id ?? selected.routes[0]?.id;
                      if (inherited) onDefault({ ...selected.value, connectionId: inherited, executorOverride: false });
                    }}
                  >
                    恢复偏好
                  </Button>
                </Space>
              ) : (
                <Tag>{preferredRoute ? '沿用供应商偏好' : '自动推荐'}</Tag>
              )
            )}
            {selected && isDefaultFixed && <Tag icon={<LockOutlined />}>固定</Tag>}
          </div>
          {selected && isDefaultFixed ? (
            <div className="model-pair-fixed">
              <span>{activeRoute?.label ?? 'Antigravity'}（固定）</span>
              <small>{selectedSource?.exclusiveReason || '受官方授权限制，此账号仅支持使用固定执行器。'}</small>
            </div>
          ) : (
            <Select
              aria-label="执行器"
              disabled={disabled || !selected}
              value={activeRoute?.id}
              placeholder={selected ? '原执行器不可用，请重选' : '随模型匹配'}
              options={selected?.routes.map(r => ({ value: r.id, label: r.label }))}
              onChange={connectionId => {
                if (!selected) return;
                const matchesPreferred = Boolean(preferredRoute && preferredRoute.id === connectionId);
                onDefault({
                  ...selected.value,
                  connectionId,
                  executorOverride: !matchesPreferred,
                } satisfies SharedModelDefaultPreference);
              }}
            />
          )}
        </div>
        <small>作用于新对话和未单独配置的助手；已有独立配置的对话与助手保持不变。仅列出与当前模型兼容且就绪的执行器。</small>
      </section>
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
          <span>执行器</span>
          <span className="align-right">操作</span>
        </div>
        {enriched.map(({ source, info, subtitle }) => {
          const quota = source.windows.find(w => w.remainingPercent != null);
          const openQuota = () => onSelect({ sourceId: source.id, tab: 'quota' });
          const openModels = () => onSelect({ sourceId: source.id, tab: 'models' });
          return <div key={source.id} className="model-source-row" data-provider={source.provider} data-state={info.state} role="listitem">
            <div className="model-source-main">
              <button type="button" className="model-source-name" onClick={openQuota}>
                <span className={`amm-provider-mark is-${source.provider}`}>{source.providerLabel[0]}</span>
                <span className="model-source-text">
                  <strong>{source.providerLabel}</strong>
                  <small>{subtitle || '点击查看详情'}</small>
                </span>
              </button>
              <div className="model-source-meta">
                <button type="button" className="model-meta-link" onClick={openModels}>
                  {info.usableCount} 可用 · {info.enabledCount} 已启用
                </button>
                <span className="model-meta-sep">·</span>
                <button type="button" className="model-meta-link" onClick={openQuota}>
                  {quota
                    ? `${quota.label}剩余 ${quota.remainingPercent}%`
                    : source.provider === 'custom'
                      ? '额度未知'
                      : '账号与用量'}
                </button>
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
                info.actionKind === 'install-executor' ? (
                  <Tooltip title={info.detail || '请先安装兼容执行器后使用。'}>
                    <span className="model-executor-fixed">缺少兼容执行器</span>
                  </Tooltip>
                ) : (
                  <Button
                    type="link"
                    size="small"
                    icon={<DownloadOutlined />}
                    disabled={disabled}
                    onClick={() => onPrepareExecutor?.(info.compatibleExecutors[0]?.id ?? 'codex')}
                  >
                    安装执行器
                  </Button>
                )
              ) : onProviderExecutor ? (
                <Select
                  size="small"
                  aria-label={`${source.providerLabel} 默认执行器`}
                  disabled={disabled || source.sourceEnabled === false}
                  value={source.preferredExecutor ?? '__auto__'}
                  style={{ width: '100%', maxWidth: 168 }}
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
              ) : (
                <span>{info.effectiveExecutor?.label ?? '自动匹配'}</span>
              )}
            </div>

            <div className="model-source-action">
              <Button
                type={info.state === 'ready' || info.state === 'disabled' ? 'text' : 'default'}
                size="small"
                aria-label={`${info.actionLabel} ${source.providerLabel}`}
                disabled={disabled}
                onClick={() => handleRowAction(source, info.actionKind, info.fixedExecutorId, info.compatibleExecutors[0]?.id)}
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

import { useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { Button, Input, Spin, Tag, Tooltip } from 'antd';
import {
  InboxOutlined,
  LockOutlined,
  PlusOutlined,
  ReloadOutlined,
  RightOutlined,
  SearchOutlined,
  SettingOutlined,
  SlidersOutlined,
} from '@ant-design/icons';
import { type AccountSelection, type ModelSourceView } from './AccountModelManager.tsx';
import type { ConversationModelPreference, SharedModelDefaultPreference, modelDefaults } from './conversation-preferences.ts';
import type { ConnectionView } from './types.ts';
import { DIRECT_SUPPLIER_CATALOG, type DirectSupplierOption, type OnboardingCategory } from './provider-presets.ts';
import { evaluateProviderStatus, hasUsableModel, providerSubtitle } from './provider-status.ts';
import { formatQuotaPercent } from './account-quota-view.ts';
import './models-overview.css';
import './model-modal.css';

export interface BackgroundTaskBanner {
  id: string;
  label: string;
  description?: string;
  onResume(): void;
}

type StatusFilter = 'all' | 'ready' | 'pending' | 'disabled';

const STATUS_FILTERS: ReadonlyArray<{ key: StatusFilter; label: string }> = [
  { key: 'ready', label: '可用' },
  { key: 'pending', label: '待处理' },
  { key: 'disabled', label: '已停用' },
  { key: 'all', label: '全部' },
];

type Props = {
  sources: ModelSourceView[];
  connections: ConnectionView[];
  defaults: ReturnType<typeof modelDefaults>;
  current?: SharedModelDefaultPreference | null;
  disabled: boolean;
  showDisabled?: boolean;
  refreshing: boolean;
  backgroundTasks?: readonly BackgroundTaskBanner[];
  headerActionsTarget?: HTMLElement | null;
  onDefault?(value: SharedModelDefaultPreference): void;
  onSelect(value: AccountSelection): void;
  onAdd(category?: OnboardingCategory): void;
  onPickSupplier?(option: DirectSupplierOption): void;
  onRefresh(target?: string): void;
  onShowDisabled?(value: boolean): void;
  onSourceEnabled?(sourceId: string, enabled: boolean): void;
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

function matchesStatusFilter(state: string, filter: StatusFilter): boolean {
  if (filter === 'all') return true;
  if (filter === 'ready') return state === 'ready';
  if (filter === 'disabled') return state === 'disabled';
  return state !== 'ready' && state !== 'disabled';
}

/**
 * Level-1 supplier list page for model management.
 * Aligns structure with Plans and Workspaces: title-row actions, status tabs + search,
 * max 2-line scannable rows without decorative underlines, and vertically centered empty states.
 */
export function ModelsOverview({
  sources,
  connections,
  defaults,
  disabled,
  refreshing,
  backgroundTasks = [],
  headerActionsTarget,
  onSelect,
  onAdd,
  onPickSupplier,
  onRefresh,
  onSourceEnabled,
  onComponents,
}: Props) {
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('ready');

  const usable = hasUsableModel(sources, connections, defaults.length);

  const quickSuppliers = useMemo(
    () => QUICK_SUPPLIER_IDS
      .map(id => DIRECT_SUPPLIER_CATALOG.find(item => item.id === id))
      .filter((item): item is DirectSupplierOption => Boolean(item)),
    [],
  );

  const searchMatched = useMemo(() => {
    const query = search.trim().toLowerCase();
    return sources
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
  }, [connections, defaults, search, sources]);

  const enriched = useMemo(
    () => searchMatched.filter(({ info }) => matchesStatusFilter(info.state, statusFilter)),
    [searchMatched, statusFilter],
  );

  const openSupplierModal = (sourceId: string) => onSelect({ sourceId, tab: 'models' });
  const empty = sources.length === 0;
  const term = search.trim();

  const headerActions = (
    <>
      <Button
        type="text"
        aria-label="刷新供应商"
        title="刷新全部供应商状态与额度"
        icon={<ReloadOutlined />}
        loading={refreshing}
        onClick={() => onRefresh('all')}
      />
      <Button
        aria-label="添加供应商"
        title="添加供应商"
        type="primary"
        icon={<PlusOutlined />}
        disabled={disabled}
        onClick={() => onAdd()}
      >
        <span className="plans-create-label">添加供应商</span>
      </Button>
    </>
  );

  return <div className="models-overview" data-layout="list-modal">
    {headerActionsTarget ? createPortal(headerActions, headerActionsTarget) : (
      <div className="plans-toolbar">
        <h2><SlidersOutlined aria-hidden="true" /> 模型</h2>
        <div className="plans-controls">{headerActions}</div>
      </div>
    )}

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

    {!empty && (
      <div className="plans-filter models-filter">
        <div className="plans-status" role="group" aria-label="供应商状态">
          {STATUS_FILTERS.map(item => (
            <button
              key={item.key}
              type="button"
              aria-pressed={item.key === statusFilter}
              onClick={() => setStatusFilter(item.key)}
            >
              {item.label} <small>{searchMatched.filter(({ info }) => matchesStatusFilter(info.state, item.key)).length}</small>
            </button>
          ))}
        </div>
        <Input
          className="model-sources-search"
          prefix={<SearchOutlined aria-hidden="true" />}
          allowClear
          aria-label="搜索供应商"
          placeholder="搜索供应商、账号、地址或执行器"
          value={search}
          onChange={event => setSearch(event.target.value)}
        />
      </div>
    )}

    <section className="plans-scroll models-scroll" aria-label="模型供应商列表" key={`${statusFilter}:${term}`}>
      {enriched.length === 0 ? (
        <div className="plans-empty model-sources-empty">
          <InboxOutlined />
          <strong>
            {empty ? '还没有添加模型供应商' : term ? '没有匹配的供应商' : `没有${STATUS_FILTERS.find(f => f.key === statusFilter)?.label ?? ''}的供应商`}
          </strong>
          {empty && <span>点击右上角「添加供应商」连接订阅账号、API Key 或本地模型服务。</span>}
          {!empty && (term || statusFilter !== 'all') && (
            <Button type="link" onClick={() => { setSearch(''); setStatusFilter('all'); }}>
              {term && statusFilter === 'all' ? '清除搜索' : '清除筛选'}
            </Button>
          )}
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
            const quotaWindows = source.windows.filter(w => w.remainingPercent != null);
            const lowestQuota = quotaWindows.length
              ? quotaWindows.reduce((lowest, item) => item.remainingPercent < lowest.remainingPercent ? item : lowest)
              : undefined;
            const modelSummary = info.usableCount !== info.enabledCount
              ? `${info.usableCount} 可用 · ${info.enabledCount} / ${source.models.length} 已启用`
              : `${info.enabledCount} / ${source.models.length} 已启用`;
            const metaParts: Array<{ key: string; text: string; low?: boolean }> = [];
            if (subtitle) metaParts.push({ key: 'subtitle', text: subtitle });
            metaParts.push({ key: 'models', text: modelSummary });
            if (lowestQuota) {
              metaParts.push({
                key: 'quota',
                text: `${lowestQuota.label}剩余 ${formatQuotaPercent(lowestQuota.remainingPercent)}%`,
                low: lowestQuota.remainingPercent <= 25,
              });
            }
            return <div
              key={source.id}
              className="model-source-row is-clickable"
              data-provider={source.provider}
              data-state={info.state}
              role="listitem"
              onClick={() => openSupplierModal(source.id)}
            >
              <div className="model-source-name">
                <span className={`amm-provider-mark is-${source.provider}`}>{source.providerLabel[0]}</span>
                <span className="model-source-text">
                  <span className="model-source-title-line">
                    <strong>{source.providerLabel}</strong>
                  </span>
                  <small className="model-source-meta-line" title={metaParts.map(part => part.text).join(' · ')}>
                    {metaParts.map((part, index) => (
                      <span key={part.key} className="model-source-meta-item">
                        {index > 0 && <span className="model-meta-sep" aria-hidden="true">·</span>}
                        <span className={part.low ? 'is-low-quota' : undefined}>{part.text}</span>
                      </span>
                    ))}
                  </small>
                </span>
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
                {info.state === 'ready' ? (
                  <RightOutlined className="model-row-chevron" aria-hidden="true" />
                ) : info.state === 'disabled' && onSourceEnabled ? (
                  <Button
                    type="default"
                    size="small"
                    aria-label={`启用 ${source.providerLabel}`}
                    disabled={disabled}
                    onClick={event => {
                      event.stopPropagation();
                      onSourceEnabled(source.id, true);
                    }}
                  >
                    启用
                  </Button>
                ) : (
                  <Button
                    type="default"
                    size="small"
                    aria-label={`${info.actionLabel} ${source.providerLabel}`}
                    disabled={disabled}
                    onClick={event => {
                      event.stopPropagation();
                      openSupplierModal(source.id);
                    }}
                  >
                    {info.actionLabel}
                  </Button>
                )}
              </div>
            </div>;
          })}
        </div>
      )}
      <div className="models-secondary-footer">
        <span>本地执行器（Codex、DSH、Claude Code、Antigravity）</span>
        <Button type="link" size="small" icon={<SettingOutlined />} onClick={onComponents}>
          执行器管理
        </Button>
      </div>
    </section>
  </div>;
}

export type { ConversationModelPreference };

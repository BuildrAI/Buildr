import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { Alert, Button, Checkbox, Progress, Select, Space, Steps, Tag } from 'antd';
import { CheckCircleOutlined, DownloadOutlined, LoginOutlined } from '@ant-design/icons';
import type { ConnectionView, ModelAccount } from './types.ts';
import type { ProviderConnectionOption } from './ProviderConnectionDrawer.tsx';
import { isExecutorReady } from './provider-status.ts';
import { balanceLines, formatQuotaPercent, quotaResetCountdown } from './account-quota-view.ts';
import type { ModalAsyncTask } from './model-modal-guard.ts';

interface Props {
  fixedOnly: boolean;
  singlePage?: boolean;
  initialProviderId?: string;
  providers: ProviderConnectionOption[];
  accounts: ModelAccount[];
  connections: ConnectionView[];
  configuredProviders: string[];
  busy?: boolean;
  onStartLogin(providerId: string): Promise<ModelAccount | undefined>;
  onPrepareExecutor(connectionId: string): void;
  renderExecutorPreparation?(connectionId: string, onStatus: (task: ModalAsyncTask | null) => void): ReactNode;
  onEnableModels(account: ModelAccount, modelIds: string[], options: { preferredExecutor?: string; setAsDefault?: boolean }): Promise<void>;
  onCancelLogin?(account: ModelAccount): void;
  onOpenExisting?(providerId: string): void;
  onDirtyChange?(dirty: boolean): void;
  onAsyncTaskChange?(task: ModalAsyncTask | null): void;
  onBack(): void;
  onClose(): void;
  onRequestClose?(): void;
}

/**
 * Unified guided flow for:
 * 1) Native account login with switchable executors
 * 2) Fixed-executor account login (Google AI personal account -> Antigravity)
 */
export function NativeAccountSetupWizard({
  fixedOnly,
  singlePage = false,
  initialProviderId,
  providers,
  accounts,
  connections,
  configuredProviders,
  busy,
  onStartLogin,
  onPrepareExecutor,
  renderExecutorPreparation,
  onEnableModels,
  onCancelLogin,
  onDirtyChange,
  onAsyncTaskChange,
  onBack,
  onClose,
  onRequestClose,
}: Props) {
  const candidates = useMemo(() => providers.filter(provider => {
    if (provider.custom || provider.authentication?.type === 'api-key') return false;
    const isFixed = provider.connectionId === 'antigravity' || provider.id === 'antigravity';
    return fixedOnly ? isFixed : !isFixed;
  }), [fixedOnly, providers]);

  const [selectedId, setSelectedId] = useState<string>(() => {
    if (initialProviderId) {
      const bare = initialProviderId.replace(/^native-/, '');
      const hit = candidates.find(item => item.id === initialProviderId || item.id === bare || item.connectionId === bare);
      if (hit) return hit.id;
    }
    return candidates[0]?.id ?? '';
  });
  const selectedProvider = candidates.find(item => item.id === selectedId) ?? candidates[0];
  const account = accounts.find(item => item.provider === selectedProvider?.id || (selectedProvider?.connectionId && item.connectionId === selectedProvider.connectionId));
  const managedConnection = selectedProvider?.connectionId
    ? connections.find(item => item.id === selectedProvider.connectionId)
    : undefined;
  const fixedExecutor = fixedOnly
    ? (connections.find(item => item.id === 'antigravity') ?? managedConnection)
    : undefined;

  const compatibleExecutors = useMemo(() => {
    if (fixedOnly) return fixedExecutor ? [fixedExecutor] : [];
    const targetProvider = selectedProvider?.id ?? '';
    return connections.filter(connection => {
      if (connection.modelPolicy?.native?.exclusive) {
        return connection.modelPolicy.native.sourceProviders.includes(targetProvider)
          || connection.modelPolicy.native.sourceProviders.includes(`native-${targetProvider}`);
      }
      return !connection.modelPolicy || Boolean(connection.modelPolicy.gateway);
    });
  }, [connections, fixedExecutor, fixedOnly, selectedProvider?.id]);

  const readyExecutors = compatibleExecutors.filter(isExecutorReady);
  const [preferredExecutor, setPreferredExecutor] = useState<string | undefined>(undefined);
  const effectiveExecutor = preferredExecutor && compatibleExecutors.some(item => item.id === preferredExecutor)
    ? preferredExecutor
    : readyExecutors[0]?.id ?? compatibleExecutors[0]?.id;

  const executorReady = fixedOnly
    ? Boolean(fixedExecutor && isExecutorReady(fixedExecutor))
    : readyExecutors.length > 0;
  const loginState = managedConnection?.loginAttempt?.state ?? account?.loginAttempt?.state;
  const loginUrl = (managedConnection?.loginAttempt?.state === 'waiting-browser' ? managedConnection.loginAttempt.url : undefined)
    ?? (account?.loginAttempt?.state === 'waiting-browser' ? account.loginAttempt.url : undefined);
  const loginPending = Boolean(loginState && ['initializing', 'waiting-browser', 'checking'].includes(loginState));
  const authenticated = account?.status === 'ready';
  const discoveredModels = account?.models.filter(model => model.kind !== 'combination') ?? [];

  const [selectedModels, setSelectedModels] = useState<string[]>([]);
  const [setAsDefault, setSetAsDefault] = useState(true);
  const [working, setWorking] = useState(false);
  const [error, setError] = useState('');
  const [prepExecutorId, setPrepExecutorId] = useState<string | null>(null);
  const [prepTask, setPrepTask] = useState<ModalAsyncTask | null>(null);

  useEffect(() => {
    if (prepExecutorId && readyExecutors.some(item => item.id === prepExecutorId)) {
      setPrepExecutorId(null);
      setPrepTask(null);
    }
  }, [prepExecutorId, readyExecutors]);

  useEffect(() => {
    onDirtyChange?.(false);
  }, [onDirtyChange]);

  useEffect(() => {
    if (!onAsyncTaskChange) return;
    if (working) {
      onAsyncTaskChange({
        kind: 'saving',
        label: '正在处理请求',
        description: '正在初始化登录或保存已选模型，请稍候。',
        canBackground: false,
        canCancel: false,
      });
    } else if (prepTask) {
      onAsyncTaskChange(prepTask);
    } else if (loginPending) {
      onAsyncTaskChange({
        kind: 'login',
        label: '等待浏览器授权登录',
        description: '请在打开的官方浏览器页面完成授权，完成后 Buildr 会自动同步模型。',
        canBackground: true,
        canCancel: Boolean(account && onCancelLogin),
        cancelLabel: '取消登录',
        onCancel: account && onCancelLogin ? () => onCancelLogin(account) : undefined,
      });
    } else {
      onAsyncTaskChange(null);
    }
  }, [account, loginPending, onAsyncTaskChange, onCancelLogin, prepTask, working]);

  useEffect(() => () => {
    onAsyncTaskChange?.(null);
    onDirtyChange?.(false);
  }, [onAsyncTaskChange, onDirtyChange]);

  const effectiveSelectedModels = useMemo(() => {
    if (selectedModels.length > 0) return selectedModels.filter(id => discoveredModels.some(m => m.id === id));
    const alreadyEnabled = discoveredModels.filter(m => m.enabled).map(m => m.id);
    if (alreadyEnabled.length > 0) return alreadyEnabled;
    return discoveredModels.slice(0, 1).map(m => m.id);
  }, [discoveredModels, selectedModels]);

  const currentStep = authenticated && discoveredModels.length > 0
    ? 3
    : loginPending || authenticated
      ? 2
      : executorReady
        ? 2
        : 1;

  async function handleStartLogin() {
    if (!selectedProvider) return;
    setWorking(true);
    setError('');
    try {
      await onStartLogin(selectedProvider.id);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : '发起登录失败，请稍后重试。');
    } finally {
      setWorking(false);
    }
  }

  async function handleFinish() {
    if (!account || !effectiveSelectedModels.length) return;
    setWorking(true);
    setError('');
    try {
      await onEnableModels(account, effectiveSelectedModels, {
        preferredExecutor: fixedOnly ? 'antigravity' : effectiveExecutor,
        setAsDefault,
      });
      onClose();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : '启用模型失败，请重试。');
    } finally {
      setWorking(false);
    }
  }

  const quotaWindows = useMemo(() => {
    if (!account?.quota?.available) return [];
    if (account.quota.windows?.length) return account.quota.windows;
    if (typeof account.quota.remainingPercent === 'number') {
      return [{ id: 'account', label: '账号额度', remainingPercent: account.quota.remainingPercent, resetsAt: account.quota.resetsAt }];
    }
    return [];
  }, [account?.quota]);
  const quotaBalances = useMemo(
    () => (account?.quota?.available ? balanceLines(account.quota.balances) : []),
    [account?.quota],
  );
  const quotaSummary = account?.quota?.summary || account?.presentation?.quotaUnavailableNote;

  return <div className="setup-wizard">
    <div className="setup-wizard-body">
      {!singlePage && (
        <Steps
          size="small"
          current={currentStep}
          items={fixedOnly
            ? [{ title: '限制说明' }, { title: '准备 Antigravity' }, { title: '授权登录' }, { title: '启用模型' }]
            : [{ title: '选择供应商' }, { title: '准备执行器' }, { title: '浏览器授权' }, { title: '启用模型' }]}
        />
      )}

      {error && <Alert type="error" showIcon message={error} />}

      {fixedOnly ? (
        <Alert
          type="info"
          showIcon
          message="Google AI 个人账号固定使用 Antigravity 执行器"
          description="受 Google 官方授权限制，无法切换到其他执行器；Antigravity 将复用系统密钥环登录，退出或切换会同步影响本机 agy。"
        />
      ) : !initialProviderId ? (
        <div className="setup-wizard-field">
          <label>选择供应商</label>
          <Select
            aria-label="选择原生供应商"
            value={selectedProvider?.id}
            options={candidates.map(item => ({
              value: item.id,
              label: `${item.label}${configuredProviders.includes(item.id) ? '（已接入）' : ''}`,
            }))}
            onChange={value => {
              setSelectedId(value);
              setSelectedModels([]);
              setError('');
            }}
          />
          {selectedProvider?.authentication?.description && <small className="amm-provider-form-hint">{selectedProvider.authentication.description}</small>}
        </div>
      ) : null}

      <section className="setup-meta-card">
        <div className="setup-meta-row">
          <div className="setup-meta-label">
            <span className="setup-meta-key">{fixedOnly ? '执行器' : '兼容执行器'}</span>
            {fixedOnly ? (
              <span className="setup-meta-value">
                <Tag style={{ marginInlineEnd: 6 }}>Antigravity（固定）</Tag>
                <span className="setup-meta-hint">{executorReady ? '已就绪' : '需先安装准备'}</span>
              </span>
            ) : (
              <span className="setup-meta-hint">
                {executorReady ? `${readyExecutors.length} 个就绪` : '缺少就绪的兼容执行器'}
              </span>
            )}
          </div>
          {!fixedOnly && compatibleExecutors.length > 0 && (
            <Select
              aria-label="默认执行器"
              size="small"
              style={{ minWidth: 160 }}
              value={effectiveExecutor}
              options={compatibleExecutors.map(item => ({
                value: item.id,
                label: `${item.label || item.id}${isExecutorReady(item) ? '' : '（未准备）'}`,
              }))}
              onChange={setPreferredExecutor}
            />
          )}
          {!executorReady && !prepExecutorId && (
            <Button
              size="small"
              type="primary"
              icon={<DownloadOutlined />}
              disabled={Boolean(busy) || working}
              onClick={() => {
                const targetId = fixedOnly ? 'antigravity' : (effectiveExecutor ?? compatibleExecutors[0]?.id ?? 'codex');
                if (renderExecutorPreparation) setPrepExecutorId(targetId);
                else onPrepareExecutor(targetId);
              }}
            >
              {fixedOnly ? '安装 Antigravity' : '安装执行器'}
            </Button>
          )}
        </div>
        {prepExecutorId && renderExecutorPreparation && (
          <div className="setup-meta-detail">
            {renderExecutorPreparation(prepExecutorId, setPrepTask)}
          </div>
        )}

        <div className="setup-meta-row">
          <div className="setup-meta-label">
            <span className="setup-meta-key">账号</span>
            <span className="setup-meta-value">
              {authenticated
                ? (account?.accountLabel || selectedProvider?.label || '已完成授权登录')
                : loginPending
                  ? '等待官方浏览器授权，完成后自动同步模型'
                  : '尚未登录，点击右侧按钮在浏览器完成授权'}
            </span>
            <Tag color={authenticated ? 'success' : loginPending ? 'processing' : 'default'}>
              {authenticated ? '已登录' : loginPending ? '登录中' : '待登录'}
            </Tag>
          </div>
          <Space size={6} wrap>
            {!authenticated && !loginPending && (
              <Button
                size="small"
                type="primary"
                icon={<LoginOutlined />}
                loading={working}
                disabled={Boolean(busy) || !executorReady}
                onClick={() => void handleStartLogin()}
              >
                {fixedOnly ? 'Google 授权登录' : `登录 ${selectedProvider?.label ?? '账号'}`}
              </Button>
            )}
            {loginPending && loginUrl && (
              <Button size="small" href={loginUrl} target="_blank" rel="noopener noreferrer">打开授权页</Button>
            )}
            {loginPending && account && onCancelLogin && (
              <Button size="small" onClick={() => onCancelLogin(account)}>取消登录</Button>
            )}
          </Space>
        </div>

        {authenticated && (quotaWindows.length > 0 || quotaBalances.length > 0 || quotaSummary) && (
          <div className="setup-quota-grid" aria-label="账号额度">
            {quotaBalances.map(line => (
              <div key={line} className="setup-quota-item">
                <span className="setup-quota-item-name">{line}</span>
              </div>
            ))}
            {quotaWindows.map(w => {
              const countdown = quotaResetCountdown(w.resetsAt);
              const pct = Number(formatQuotaPercent(w.remainingPercent));
              return (
                <div key={w.id} className="setup-quota-item">
                  <span className="setup-quota-item-name">
                    <span>{w.label}</span>
                    {countdown && <small>{countdown}</small>}
                  </span>
                  <span className="setup-quota-item-value">
                    <span>剩余 {formatQuotaPercent(w.remainingPercent)}%</span>
                    <Progress
                      type="circle"
                      percent={pct}
                      size={16}
                      strokeWidth={8}
                      showInfo={false}
                      strokeColor={w.remainingPercent > 25 ? 'var(--soft-primary)' : '#b77b35'}
                    />
                  </span>
                </div>
              );
            })}
            {quotaWindows.length === 0 && quotaBalances.length === 0 && quotaSummary && (
              <span className="setup-meta-hint">{quotaSummary}</span>
            )}
          </div>
        )}
      </section>

      {authenticated && (
        <section className="setup-wizard-card">
          <strong><CheckCircleOutlined style={{ color: 'var(--primary, #1f8a65)' }} /> 选择要启用的模型（{effectiveSelectedModels.length} / {discoveredModels.length}）</strong>
          {discoveredModels.length === 0 ? (
            <p className="amm-provider-form-hint">账号已登录，但暂未返回可用模型。请稍后点击刷新或前往账号详情查看诊断。</p>
          ) : (
            <div className="setup-wizard-models">
              {discoveredModels.map(model => {
                const checked = effectiveSelectedModels.includes(model.id);
                return <Checkbox
                  key={model.id}
                  checked={checked}
                  onChange={event => {
                    const base = new Set(effectiveSelectedModels);
                    if (event.target.checked) base.add(model.id);
                    else base.delete(model.id);
                    setSelectedModels([...base]);
                  }}
                >
                  <span>{model.label || model.id}</span>
                  <small style={{ marginLeft: 6, opacity: 0.7 }}>{model.id}</small>
                </Checkbox>;
              })}
            </div>
          )}
          {discoveredModels.length > 0 && (
            <Checkbox checked={setAsDefault} onChange={event => setSetAsDefault(event.target.checked)}>
              同时将首个选中模型设为全局默认模型
            </Checkbox>
          )}
        </section>
      )}
    </div>

    <div className="setup-wizard-footer">
      {!singlePage ? <Button disabled={working} onClick={onBack}>上一步</Button> : <span />}
      <Space>
        <Button disabled={working} onClick={onRequestClose ?? onClose}>稍后处理</Button>
        {authenticated && discoveredModels.length > 0 && (
          <Button
            type="primary"
            loading={working}
            disabled={Boolean(busy) || !effectiveSelectedModels.length || !executorReady}
            onClick={() => void handleFinish()}
          >
            启用所选模型并完成
          </Button>
        )}
      </Space>
    </div>
  </div>;
}

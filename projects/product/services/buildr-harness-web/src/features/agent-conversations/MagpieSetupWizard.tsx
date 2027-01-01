import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Alert, Button, Checkbox, Input, Progress, Select, Space, Steps, Tag } from 'antd';
import { CheckCircleOutlined, DownloadOutlined, LinkOutlined, PlayCircleOutlined, ReloadOutlined } from '@ant-design/icons';
import type { ConnectionView, ModelAccount } from './types.ts';
import { isExecutorReady } from './provider-status.ts';
import { normalizeUrlInput, type ModalAsyncTask } from './model-modal-guard.ts';

export interface MagpieProbeView {
  state: 'not-installed' | 'installed-stopped' | 'running-no-upstream' | 'running-models' | 'wrong-service' | 'unreachable';
  url?: string;
  version?: string;
  managed: boolean;
  installed: boolean;
  modelCount: number;
  diagnostic?: string;
}

export interface MagpiePrepareProgressView {
  phase: 'idle' | 'checking' | 'downloading' | 'verifying' | 'starting' | 'ready' | 'failed';
  downloadedBytes: number;
  totalBytes: number | null;
  percent: number | null;
  message: string;
  errorCode?: string;
  updatedAt: string;
}

interface Props {
  singlePage?: boolean;
  existingAccount?: ModelAccount;
  initialUrl?: string;
  connections: ConnectionView[];
  busy?: boolean;
  onProbe(url?: string): Promise<MagpieProbeView>;
  onPrepareStatus(): Promise<MagpiePrepareProgressView>;
  onConnectAndPrepare(input: { baseUrl?: string; prepareLocalGateway: boolean }): Promise<ModelAccount>;
  onOpenSettings(account: ModelAccount): Promise<void>;
  onRefreshAccount(account: ModelAccount): Promise<ModelAccount>;
  onPrepareExecutor(connectionId: string): void;
  renderExecutorPreparation?(connectionId: string, onStatus: (task: ModalAsyncTask | null) => void): ReactNode;
  onEnableModels(account: ModelAccount, modelIds: string[], options: { preferredExecutor?: string; setAsDefault?: boolean }): Promise<void>;
  onDirtyChange?(dirty: boolean): void;
  onAsyncTaskChange?(task: ModalAsyncTask | null): void;
  onBack(): void;
  onClose(): void;
  onRequestClose?(): void;
}

const formatBytes = (bytes: number) => bytes >= 1024 * 1024
  ? `${(bytes / (1024 * 1024)).toFixed(1)} MB`
  : bytes >= 1024 ? `${Math.round(bytes / 1024)} KB` : `${bytes} B`;

const probeStateMeta: Record<MagpieProbeView['state'], { label: string; color: 'success' | 'warning' | 'error' | 'default' }> = {
  'not-installed': { label: '未安装', color: 'default' },
  'installed-stopped': { label: '已安装未启动', color: 'warning' },
  'running-no-upstream': { label: '已运行 · 待配置上游', color: 'warning' },
  'running-models': { label: '已发现模型', color: 'success' },
  'wrong-service': { label: '端口被其他服务占用', color: 'error' },
  unreachable: { label: '连接不可达', color: 'error' },
};

export function MagpieSetupWizard({
  singlePage = false,
  existingAccount,
  initialUrl,
  connections,
  busy,
  onProbe,
  onPrepareStatus,
  onConnectAndPrepare,
  onOpenSettings,
  onRefreshAccount,
  onPrepareExecutor,
  renderExecutorPreparation,
  onEnableModels,
  onDirtyChange,
  onAsyncTaskChange,
  onBack,
  onClose,
}: Props) {
  const initialUrlNorm = normalizeUrlInput(initialUrl ?? existingAccount?.custom?.baseUrl);
  const [urlInput, setUrlInput] = useState(initialUrl ?? existingAccount?.custom?.baseUrl ?? '');
  const [prepExecutorId, setPrepExecutorId] = useState<string | null>(null);
  const [prepTask, setPrepTask] = useState<ModalAsyncTask | null>(null);
  const [probing, setProbing] = useState(false);
  const [probe, setProbe] = useState<MagpieProbeView | null>(null);
  const [preparing, setPreparing] = useState(false);
  const [progress, setProgress] = useState<MagpiePrepareProgressView | null>(null);
  const [account, setAccount] = useState<ModelAccount | undefined>(existingAccount);
  const [selectedModels, setSelectedModels] = useState<string[]>([]);
  const [preferredExecutor, setPreferredExecutor] = useState<string | undefined>(
    (existingAccount as (ModelAccount & { preferredExecutor?: string }) | undefined)?.preferredExecutor,
  );
  const [setAsDefault, setSetAsDefault] = useState(true);
  const [error, setError] = useState('');
  const [openedConfig, setOpenedConfig] = useState(false);
  const pollRef = useRef<number | null>(null);

  const compatibleExecutors = useMemo(
    () => connections.filter(connection => !connection.modelPolicy?.native?.exclusive && (!connection.modelPolicy || Boolean(connection.modelPolicy.gateway))),
    [connections],
  );
  const readyExecutors = compatibleExecutors.filter(isExecutorReady);
  const effectiveExecutor = preferredExecutor && compatibleExecutors.some(item => item.id === preferredExecutor)
    ? preferredExecutor
    : readyExecutors[0]?.id ?? compatibleExecutors[0]?.id;

  const isDirty = normalizeUrlInput(urlInput) !== initialUrlNorm;
  useEffect(() => {
    onDirtyChange?.(isDirty);
  }, [isDirty, onDirtyChange]);

  useEffect(() => {
    if (prepExecutorId && readyExecutors.some(item => item.id === prepExecutorId)) {
      setPrepExecutorId(null);
      setPrepTask(null);
    }
  }, [prepExecutorId, readyExecutors]);

  useEffect(() => {
    if (!onAsyncTaskChange) return;
    if (preparing) {
      onAsyncTaskChange({
        kind: 'magpie-prepare',
        label: '正在准备 Magpie 网关',
        description: progress?.message || '正在下载、启动或验证本机 Magpie 网关。',
        canBackground: true,
        canCancel: false,
      });
    } else if (prepTask) {
      onAsyncTaskChange(prepTask);
    } else {
      onAsyncTaskChange(null);
    }
  }, [onAsyncTaskChange, prepTask, preparing, progress?.message]);

  useEffect(() => () => {
    onAsyncTaskChange?.(null);
    onDirtyChange?.(false);
  }, [onAsyncTaskChange, onDirtyChange]);

  const discoveredModels = account?.models.filter(model => model.kind !== 'combination') ?? [];
  const effectiveSelectedModels = useMemo(() => {
    if (selectedModels.length > 0) return selectedModels.filter(id => discoveredModels.some(m => m.id === id));
    const alreadyEnabled = discoveredModels.filter(m => m.enabled).map(m => m.id);
    if (alreadyEnabled.length > 0) return alreadyEnabled;
    return discoveredModels.slice(0, Math.min(3, discoveredModels.length)).map(m => m.id);
  }, [discoveredModels, selectedModels]);

  async function runProbe(targetUrl?: string) {
    setProbing(true);
    setError('');
    try {
      const result = await onProbe(targetUrl !== undefined ? targetUrl.trim() || undefined : urlInput.trim() || undefined);
      setProbe(result);
      if ((result.state === 'running-models' || result.state === 'running-no-upstream') && account) {
        const refreshed = await onRefreshAccount(account).catch(() => account);
        setAccount(refreshed);
      }
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : '检测 Magpie 状态失败。');
    } finally {
      setProbing(false);
    }
  }

  // Step 1: auto-detect on mount
  useEffect(() => {
    void runProbe();
    return () => {
      if (pollRef.current !== null) window.clearInterval(pollRef.current);
    };
  }, []);

  // Step 5: auto-recheck when user returns to Buildr after configuring upstream in Magpie web UI
  useEffect(() => {
    if (!openedConfig) return;
    const onFocus = () => {
      void runProbe();
    };
    const onVisibility = () => {
      if (document.visibilityState === 'visible') void runProbe();
    };
    window.addEventListener('focus', onFocus);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      window.removeEventListener('focus', onFocus);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [openedConfig, account?.id, account?.revision, urlInput]);

  async function handlePrepareOrConnect(prepareLocalGateway: boolean) {
    setPreparing(true);
    setError('');
    if (prepareLocalGateway) {
      setProgress({ phase: 'checking', downloadedBytes: 0, totalBytes: null, percent: null, message: '正在检查本机 Magpie…', updatedAt: new Date().toISOString() });
      pollRef.current = window.setInterval(() => {
        void onPrepareStatus().then(status => setProgress(status)).catch(() => {});
      }, 300);
    }
    try {
      const connected = await onConnectAndPrepare({
        baseUrl: urlInput.trim() || undefined,
        prepareLocalGateway,
      });
      setAccount(connected);
      if (prepareLocalGateway) {
        const finalStatus = await onPrepareStatus().catch(() => null);
        if (finalStatus) setProgress(finalStatus);
      }
      await runProbe(connected.custom?.baseUrl);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : '连接 Magpie 失败，请重试。');
    } finally {
      if (pollRef.current !== null) {
        window.clearInterval(pollRef.current);
        pollRef.current = null;
      }
      setPreparing(false);
    }
  }

  async function handleOpenConfigPage() {
    setError('');
    try {
      let target = account;
      if (!target) {
        target = await onConnectAndPrepare({ baseUrl: urlInput.trim() || undefined, prepareLocalGateway: false });
        setAccount(target);
      }
      await onOpenSettings(target);
      setOpenedConfig(true);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : '未能打开 Magpie 配置页。');
    }
  }

  async function handleEnableAndFinish() {
    if (!account || !effectiveSelectedModels.length) return;
    setPreparing(true);
    setError('');
    try {
      await onEnableModels(account, effectiveSelectedModels, {
        preferredExecutor: effectiveExecutor,
        setAsDefault,
      });
      onClose();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : '启用 Magpie 模型失败。');
    } finally {
      setPreparing(false);
    }
  }

  const isRunning = probe?.state === 'running-models' || probe?.state === 'running-no-upstream';
  const hasModels = discoveredModels.length > 0 || (probe?.modelCount ?? 0) > 0;
  const needsExecutor = isRunning && hasModels && readyExecutors.length === 0;
  const currentStep = isRunning && hasModels && readyExecutors.length > 0
    ? 5
    : openedConfig || isRunning
      ? (hasModels ? 4 : 3)
      : preparing
        ? 2
        : probe?.state === 'not-installed' || probe?.state === 'installed-stopped'
          ? 1
          : 0;

  return <div className="setup-wizard">
    <div className="setup-wizard-body">
    <Alert
      type="info"
      showIcon
      message="Magpie 是模型聚合网关，负责统一接入上游账号；实际执行任务仍需搭配兼容执行器。"
    />

    {!singlePage && (
      <Steps
        size="small"
        labelPlacement="vertical"
        current={currentStep}
        items={[
          { title: '检测' },
          { title: '安装' },
          { title: '启动' },
          { title: '上游' },
          { title: '验证' },
          { title: '启用' },
        ]}
      />
    )}

    {error && <Alert type="error" showIcon message={error} />}

    <section className="setup-wizard-card">
      <div className="setup-wizard-row" style={{ alignItems: 'center' }}>
        <div style={{ minWidth: 0, flex: '1 1 auto' }}>
          <strong>① 本机网关检测</strong>
          {(!singlePage || !isRunning) && (
            <p>{probe?.diagnostic || (probing ? '正在探测本机 Magpie 状态…' : '可自动探测受管实例、XDG 配置或默认端口 3425，也可填写已有地址。')}</p>
          )}
          {singlePage && isRunning && probe?.url && (
            <small className="amm-provider-form-hint" style={{ marginLeft: 8 }}>
              <span className="mono">{probe.url}</span>{probe.version ? ` · v${probe.version}` : ''}
            </small>
          )}
        </div>
        {probe && <Tag color={probeStateMeta[probe.state].color}>{probeStateMeta[probe.state].label}</Tag>}
      </div>
      <Space.Compact block>
        <Input
          size={singlePage ? 'small' : 'middle'}
          aria-label="本机 Magpie 地址"
          placeholder="留空自动发现，例如 http://127.0.0.1:3425"
          value={urlInput}
          disabled={preparing}
          onChange={event => setUrlInput(event.target.value)}
        />
        <Button size={singlePage ? 'small' : 'middle'} icon={<ReloadOutlined />} loading={probing} disabled={preparing} onClick={() => void runProbe()}>
          重新检测
        </Button>
      </Space.Compact>
      {(!singlePage || !isRunning) && probe?.url && <small className="amm-provider-form-hint">当前地址：<span className="mono">{probe.url}</span>{probe.version ? ` · 版本 v${probe.version}` : ''}</small>}
    </section>

    {(!isRunning || preparing) && (
      <section className="setup-wizard-card">
        <strong>{probe?.state === 'installed-stopped' ? '② 启动已安装的 Magpie' : '② 下载并启动 Magpie'}</strong>
        <p>{probe?.state === 'installed-stopped'
          ? '已检测到受管 Magpie 安装，无需重复下载，点击即可启动。'
          : '将在 Buildr 隔离目录下载并校验官方 Magpie 发行包，不会修改你的外部配置或设置开机启动。'}</p>
        <Space wrap>
          <Button
            type="primary"
            icon={probe?.state === 'installed-stopped' ? <PlayCircleOutlined /> : <DownloadOutlined />}
            loading={preparing}
            disabled={Boolean(busy)}
            onClick={() => void handlePrepareOrConnect(true)}
          >
            {probe?.state === 'installed-stopped' ? '启动 Magpie' : '下载并启动 Magpie'}
          </Button>
          {urlInput.trim() && (
            <Button disabled={preparing || Boolean(busy)} onClick={() => void handlePrepareOrConnect(false)}>
              仅连接已有地址
            </Button>
          )}
        </Space>
        {progress && progress.phase !== 'idle' && (
          <div style={{ marginTop: 10 }}>
            <small role="status">{progress.message}{progress.downloadedBytes > 0 ? `（${formatBytes(progress.downloadedBytes)}${progress.totalBytes ? ` / ${formatBytes(progress.totalBytes)}` : ''}）` : ''}</small>
            <Progress
              size="small"
              percent={progress.percent ?? undefined}
              status={progress.phase === 'failed' ? 'exception' : progress.phase === 'ready' ? 'success' : 'active'}
              showInfo={progress.percent !== null}
            />
          </div>
        )}
      </section>
    )}

    {isRunning && (
      <section className="setup-wizard-card">
        <div className="setup-wizard-row" style={{ alignItems: 'center' }}>
          <div style={{ minWidth: 0, flex: '1 1 auto' }}>
            <strong>{hasModels ? '④ 上游账号与模型目录已连接' : '④ 添加上游账号'}</strong>
            <Tag color={hasModels ? 'success' : 'warning'} style={{ marginLeft: 8 }}>
              {hasModels ? `${discoveredModels.length || probe?.modelCount} 个模型` : '待配置上游'}
            </Tag>
            {(!singlePage || !hasModels) && (
              <p>{hasModels
                ? `已检测到 ${discoveredModels.length || probe?.modelCount} 个模型。如需补充更多账号，可继续打开 Magpie 配置页。`
                : '请在打开的 Magpie 配置页中添加至少一个上游账号（如 Codex、Claude、Grok、Qoder 等），完成后切回 Buildr 会自动重新检测。'}</p>
            )}
          </div>
          <Space size={6} wrap>
            <Button
              size={singlePage ? 'small' : 'middle'}
              type={hasModels ? 'default' : 'primary'}
              icon={<LinkOutlined />}
              disabled={preparing || Boolean(busy)}
              onClick={() => void handleOpenConfigPage()}
            >
              打开 Magpie 配置页
            </Button>
            <Button size={singlePage ? 'small' : 'middle'} icon={<ReloadOutlined />} loading={probing} disabled={preparing} onClick={() => void runProbe()}>
              我已配置，重新验证
            </Button>
            {!account && (
              <Button size={singlePage ? 'small' : 'middle'} disabled={preparing || Boolean(busy)} onClick={() => void handlePrepareOrConnect(false)}>
                连接该网关
              </Button>
            )}
          </Space>
        </div>
      </section>
    )}

    {isRunning && hasModels && (
      <section className={`setup-wizard-card${discoveredModels.length > 0 ? ' setup-wizard-models-card' : ''}`}>
        <div className="setup-wizard-row" style={{ alignItems: 'center' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <strong>⑥ 兼容执行器与模型启用</strong>
            {needsExecutor
              ? <Tag color="warning">缺少兼容执行器</Tag>
              : <Tag color="success"><CheckCircleOutlined /> 执行器就绪</Tag>}
          </div>
          {!needsExecutor && (
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <span className="setup-meta-hint">默认执行器</span>
              <Select
                size="small"
                style={{ minWidth: 160 }}
                aria-label="Magpie 默认执行器"
                value={effectiveExecutor}
                options={compatibleExecutors.map(item => ({
                  value: item.id,
                  label: `${item.label || item.id}${isExecutorReady(item) ? '' : '（未准备）'}`,
                }))}
                onChange={setPreferredExecutor}
              />
            </div>
          )}
        </div>

        {needsExecutor && (
          <>
            <p>已发现模型，但当前缺少就绪的兼容执行器，请先安装至少一个执行器。</p>
            {!prepExecutorId && (
              <Button
                type="primary"
                icon={<DownloadOutlined />}
                onClick={() => {
                  const targetId = compatibleExecutors[0]?.id ?? 'codex';
                  if (renderExecutorPreparation) setPrepExecutorId(targetId);
                  else onPrepareExecutor(targetId);
                }}
              >
                安装兼容执行器
              </Button>
            )}
            {prepExecutorId && renderExecutorPreparation && (
              <div className="sdm-inline-prep">
                {renderExecutorPreparation(prepExecutorId, setPrepTask)}
              </div>
            )}
          </>
        )}

        {discoveredModels.length > 0 && (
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
                {model.upstreamProviderLabel && <Tag style={{ marginLeft: 6 }}>{model.upstreamProviderLabel}</Tag>}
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
      {!singlePage ? <Button disabled={preparing} onClick={onBack}>上一步</Button> : <span />}
      <Space>
        {isRunning && account && discoveredModels.length > 0 && !needsExecutor && (
          <Button
            type="primary"
            loading={preparing}
            disabled={Boolean(busy) || !effectiveSelectedModels.length}
            onClick={() => void handleEnableAndFinish()}
          >
            启用所选模型并完成
          </Button>
        )}
      </Space>
    </div>
  </div>;
}

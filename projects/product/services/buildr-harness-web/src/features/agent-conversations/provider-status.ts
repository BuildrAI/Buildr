import type { ModelSourceView } from './AccountModelManager.tsx';
import type { ConnectionView } from './types.ts';
import { modelRoutes } from '../../lib/model-routes.ts';

export type ProviderAvailabilityState =
  | 'ready'
  | 'disabled'
  | 'login-pending'
  | 'needs-executor'
  | 'needs-upstream'
  | 'needs-login'
  | 'needs-models'
  | 'unavailable';

export type ProviderActionKind =
  | 'manage'
  | 'enable-source'
  | 'open-quota'
  | 'install-executor'
  | 'configure-upstream'
  | 'login'
  | 'enable-models'
  | 'check';

export interface CompatibleExecutorOption {
  id: string;
  label: string;
  ready: boolean;
  enabled: boolean;
  paused: boolean;
}

export interface ProviderStatusInfo {
  state: ProviderAvailabilityState;
  label: string;
  color: 'success' | 'processing' | 'warning' | 'error' | 'default';
  actionLabel: string;
  actionKind: ProviderActionKind;
  detail?: string;
  enabledCount: number;
  usableCount: number;
  isFixedExecutor: boolean;
  fixedExecutorId?: string;
  fixedReason?: string;
  compatibleExecutors: CompatibleExecutorOption[];
  readyExecutors: CompatibleExecutorOption[];
  preferredExecutor?: string;
  effectiveExecutor?: CompatibleExecutorOption;
}

export function isExecutorReady(connection: Pick<ConnectionView, 'enabled' | 'configPath' | 'sendGate' | 'capabilities'>): boolean {
  return Boolean(connection.enabled && connection.configPath && connection.sendGate?.state !== 'paused' && connection.capabilities?.text !== false);
}

/** Deduplicates subtitle fragments so API Key providers never display `API Key · API Key`. */
export function providerSubtitle(source: Pick<ModelSourceView, 'modeLabel' | 'groupLabel' | 'accountLabel' | 'providerLabel' | 'planLabel' | 'custom' | 'provider'>): string {
  const candidates: string[] = [];
  if (source.provider === 'magpie') {
    candidates.push('聚合网关');
  } else if (source.modeLabel || source.groupLabel) {
    candidates.push((source.modeLabel || source.groupLabel || '').trim());
  }
  const secondary = source.accountLabel && source.accountLabel !== source.providerLabel ? source.accountLabel : source.planLabel;
  if (secondary && secondary !== '—' && secondary !== '本机网关') {
    candidates.push(secondary.trim());
  }
  if (source.provider === 'custom' && source.custom?.baseUrl) {
    try {
      const u = new URL(source.custom.baseUrl);
      candidates.push(u.host);
    } catch {
      candidates.push(source.custom.baseUrl);
    }
  }
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of candidates) {
    const key = item.toLowerCase();
    if (!item || seen.has(key)) continue;
    // Avoid redundant prefix when secondary already contains the primary label (e.g. "个人账号 · Google 个人账号")
    if (out.length === 1 && key.includes(out[0]!.toLowerCase())) {
      out[0] = item;
      seen.add(key);
      continue;
    }
    seen.add(key);
    out.push(item);
  }
  return out.join(' · ');
}

export function compatibleExecutorsForSource(
  source: Pick<ModelSourceView, 'id' | 'provider' | 'exclusiveReason' | 'executorCompatibility' | 'sharing' | 'preferredExecutor'>,
  connections: readonly ConnectionView[],
): CompatibleExecutorOption[] {
  const exclusive = source.sharing?.kind === 'executor-exclusive' ? source.sharing.executors : undefined;
  const filtered = connections.filter(connection => {
    if (exclusive && !exclusive.includes(connection.id)) return false;
    const declared = source.executorCompatibility?.find(item => item.connectionId === connection.id);
    if (declared) return declared.compatible;
    if (source.provider === 'antigravity') return connection.id === 'antigravity';
    const native = connection.modelPolicy?.native;
    if (native?.sourceProviders?.includes(source.provider) || native?.sourceProviders?.includes(`native-${source.provider}`)) return true;
    return !native?.exclusive && (!connection.modelPolicy || Boolean(connection.modelPolicy.gateway));
  });
  const ranked = modelRoutes(
    {
      provider: source.provider,
      preferredExecutor: source.preferredExecutor,
      sharing: source.sharing,
    },
    filtered,
  );
  return ranked.map(connection => ({
    id: connection.id,
    label: connection.label || connection.id,
    ready: isExecutorReady(connection),
    enabled: Boolean(connection.enabled),
    paused: connection.sendGate?.state === 'paused',
  }));
}

export function evaluateProviderStatus(
  source: ModelSourceView,
  connections: readonly ConnectionView[],
  usableCountOverride?: number,
): ProviderStatusInfo {
  const enabledCount = source.models.filter(model => model.enabled).length;
  const compatibleExecutors = compatibleExecutorsForSource(source, connections);
  const readyExecutors = compatibleExecutors.filter(item => item.ready);
  const isFixedExecutor = Boolean(source.sharing?.kind === 'executor-exclusive' || source.exclusiveReason || source.provider === 'antigravity');
  const fixedExecutorId = isFixedExecutor
    ? (source.sharing?.kind === 'executor-exclusive' ? source.sharing.executors[0] : 'antigravity')
    : undefined;
  const preferredExecutor = source.preferredExecutor;
  const preferredReady = preferredExecutor ? readyExecutors.find(item => item.id === preferredExecutor) : undefined;
  const preferredCompat = preferredExecutor ? compatibleExecutors.find(item => item.id === preferredExecutor) : undefined;
  const effectiveExecutor = preferredReady ?? readyExecutors[0] ?? preferredCompat ?? compatibleExecutors[0];
  const fixedReason = isFixedExecutor
    ? (source.exclusiveReason || (source.sharing?.kind === 'executor-exclusive' ? source.sharing.reason : '受官方授权限制，此账号仅支持使用固定执行器。'))
    : undefined;

  const baseUsable = usableCountOverride ?? (source.sourceEnabled !== false && source.status === 'ready' && readyExecutors.length > 0 ? enabledCount : 0);
  const base = {
    enabledCount,
    usableCount: baseUsable,
    isFixedExecutor,
    fixedExecutorId,
    fixedReason,
    compatibleExecutors,
    readyExecutors,
    preferredExecutor,
    effectiveExecutor,
  };

  if (source.sourceEnabled === false) {
    return { ...base, state: 'disabled', label: '已停用', color: 'default', actionLabel: '启用', actionKind: 'enable-source', detail: '已停用，不会出现在模型选择器中。' };
  }
  if (source.loginPending) {
    return { ...base, state: 'login-pending', label: '登录中', color: 'processing', actionLabel: '查看进度', actionKind: 'open-quota', detail: source.loginMessage || '正在等待浏览器授权登录。' };
  }
  if (source.program === 'missing' && isFixedExecutor) {
    return { ...base, state: 'needs-executor', label: '待安装执行器', color: 'warning', actionLabel: '安装执行器', actionKind: 'install-executor', detail: fixedReason || '请先安装并准备对应的执行器。' };
  }
  if (source.status === 'ready') {
    if (source.provider === 'magpie' && source.models.length === 0) {
      return { ...base, state: 'needs-upstream', label: '待配置上游', color: 'warning', actionLabel: '去配置', actionKind: 'configure-upstream', detail: 'Magpie 已运行，请打开配置页添加上游账号并刷新模型。' };
    }
    if (enabledCount === 0) {
      return { ...base, state: 'needs-models', label: '待启用模型', color: 'warning', actionLabel: '启用模型', actionKind: 'enable-models', detail: source.models.length ? '已发现可用模型，但尚未启用。' : '尚未发现或添加可用模型。' };
    }
    if (readyExecutors.length === 0) {
      return { ...base, state: 'needs-executor', label: '待安装执行器', color: 'warning', actionLabel: '安装执行器', actionKind: 'install-executor', detail: '模型已就绪，但缺少可用的兼容执行器。' };
    }
    return { ...base, state: 'ready', label: '可用', color: 'success', actionLabel: '管理', actionKind: 'manage' };
  }
  if (source.status === 'failed') {
    return { ...base, state: 'unavailable', label: '暂不可用', color: 'error', actionLabel: '检查连接', actionKind: 'check', detail: source.diagnostic || '连接检查失败，请检查网络、服务或凭据。' };
  }
  if (source.authType === 'api-key' && !source.credentialConfigured) {
    return { ...base, state: 'needs-login', label: '待登录', color: 'warning', actionLabel: '填写密钥', actionKind: 'login', detail: '尚未填写 API Key。' };
  }
  if (source.program === 'missing' && readyExecutors.length === 0) {
    return { ...base, state: 'needs-executor', label: '待安装执行器', color: 'warning', actionLabel: '安装执行器', actionKind: 'install-executor', detail: '请先安装兼容的执行器。' };
  }
  return {
    ...base,
    state: 'needs-login',
    label: source.status === 'expired' ? '待登录' : '待登录',
    color: 'warning',
    actionLabel: source.status === 'expired' ? '重新登录' : source.authType === 'api-key' ? '填写密钥' : '登录',
    actionKind: 'login',
    detail: source.status === 'expired' ? '登录已过期，请重新授权。' : source.diagnostic || (source.authType === 'api-key' ? '尚未完成密钥校验。' : '尚未完成账号登录。'),
  };
}

export function hasUsableModel(sources: readonly ModelSourceView[], connections: readonly ConnectionView[], defaultsCount: number): boolean {
  if (defaultsCount > 0) return true;
  return sources.some(source => evaluateProviderStatus(source, connections).state === 'ready');
}

export type ExecutorSourceKind = 'fixed' | 'model' | 'provider' | 'auto';

export const EXECUTOR_SOURCE_LABELS: Record<ExecutorSourceKind, string> = {
  fixed: '固定',
  model: '单模型指定',
  provider: '供应商默认',
  auto: '自动推荐',
};

export interface ResolvedModelExecutor {
  effective?: CompatibleExecutorOption;
  source: ExecutorSourceKind;
  isFixed: boolean;
  fixedReason?: string;
  compatible: CompatibleExecutorOption[];
  ready: CompatibleExecutorOption[];
  modelOverride?: string;
  providerDefault?: string;
}

/**
 * Single authoritative resolution order for a model's executor:
 * 1. Fixed exclusive constraint (e.g. Google AI -> Antigravity)
 * 2. Per-model explicit executor override
 * 3. Supplier-level default executor
 * 4. Program auto-recommended compatible executor
 */
export function resolveModelExecutor(
  model: { id: string; label?: string; preferredExecutor?: string },
  source: Pick<ModelSourceView, 'id' | 'provider' | 'exclusiveReason' | 'executorCompatibility' | 'sharing' | 'preferredExecutor'>,
  connections: readonly ConnectionView[],
): ResolvedModelExecutor {
  const isFixed = Boolean(source.sharing?.kind === 'executor-exclusive' || source.exclusiveReason || source.provider === 'antigravity');
  const fixedReason = isFixed
    ? (source.exclusiveReason || (source.sharing?.kind === 'executor-exclusive' ? source.sharing.reason : '受官方授权限制，此账号仅支持使用固定执行器。'))
    : undefined;
  const compatibleBase = compatibleExecutorsForSource({ ...source, preferredExecutor: undefined }, connections);
  const ranked = modelRoutes(
    {
      provider: source.provider,
      modelId: model.id,
      label: model.label,
      preferredExecutor: model.preferredExecutor ?? source.preferredExecutor,
      sharing: source.sharing,
    },
    compatibleBase.map(item => ({ id: item.id, opt: item })),
  ).map(entry => entry.opt);
  const ready = ranked.filter(item => item.ready);
  const modelOpt = model.preferredExecutor ? ready.find(item => item.id === model.preferredExecutor) : undefined;
  const providerOpt = source.preferredExecutor ? ready.find(item => item.id === source.preferredExecutor) : undefined;
  if (isFixed) {
    return {
      effective: ready[0] ?? ranked[0],
      source: 'fixed',
      isFixed: true,
      fixedReason,
      compatible: ranked,
      ready,
      modelOverride: model.preferredExecutor,
      providerDefault: source.preferredExecutor,
    };
  }
  if (modelOpt) {
    return { effective: modelOpt, source: 'model', isFixed: false, compatible: ranked, ready, modelOverride: model.preferredExecutor, providerDefault: source.preferredExecutor };
  }
  if (providerOpt) {
    return { effective: providerOpt, source: 'provider', isFixed: false, compatible: ranked, ready, modelOverride: model.preferredExecutor, providerDefault: source.preferredExecutor };
  }
  return {
    effective: ready[0] ?? ranked[0],
    source: 'auto',
    isFixed: false,
    compatible: ranked,
    ready,
    modelOverride: model.preferredExecutor,
    providerDefault: source.preferredExecutor,
  };
}

import { restrictedRecovery } from './restricted-recovery.ts';
import { observeStream } from '../domain/turn-timing.ts';
import { withoutTools, restrictedResponse } from './restricted-responses.ts';
import { openAIBaseModelId, openAIModelOffering } from './providers/openai-api-models.ts';
import { createCipheriv, createDecipheriv, createHash, randomBytes, randomUUID } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { mkdir, chmod, lstat, readFile, rename, rm, writeFile, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { once } from 'node:events';
import { lstatSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { ModelAccessError, type CatalogModel, type CustomProviderConfig, type CustomProviderConfigureInput, type CustomProviderDiscoveryInput, type CustomProviderDiscoveryResult, type CustomProviderTestResult, type MagpiePrepareStatus, type MagpieProbeResult, type ModelAccessOptions, type ModelAccountAddInput, type ModelAccountView, type ModelDefaultPreference, type ModelDefaultsView, type ModelGatewayLease, type ModelLeaseInput, type ModelOffering, type ModelProvider, type ModelProviderObservation, type ModelProviderRuntime, type ModelProtocol, type ProtocolJson } from './contracts.ts';
import { restrictedCatalog, effectiveModel, modelContextLimit, selectedOffering, compatibleLeaseConfigurations, modelConfiguration, modelLeaseIdentity } from './model-preferences.ts';
import type {ModelPreference,ModelPreferenceUpdate} from './contracts.ts';
import { customProtocolLabel, normalizeCustomBaseUrl, normalizeCustomConfiguration, normalizeCustomLabel, normalizeCustomProtocol } from './providers/custom.ts';
import { translateRequest, translateResponse, type OpaqueReasoning } from './protocols.ts';
import { generationFailure, modelFailure, upstreamFailure } from './errors.ts';
import { modelQuotaFailure } from './quota.ts';
import {guardToolArgumentStream} from './tool-stream-guard.ts';
import { executorCompatibilityForSource, sourceCompatibility } from '../domain/model-policy.ts';

const object = (value: unknown): ProtocolJson => value !== null && typeof value === 'object' && !Array.isArray(value) ? value as ProtocolJson : {};
const safeId = (value: string) => /^[a-zA-Z0-9_-]{1,100}$/.test(value);
const digest = (value: string) => createHash('sha256').update(value).digest('hex');
// Preserve account bindings written before discovery paths became configurable.
function observedAccountIdentity(row: ModelAccountView, identity?: string, config = row.custom): string {
  if (!identity) return row.identity;
  if (row.custom && config) {
    const prefix = `custom:${config.protocol}:${config.baseUrl}:`;
    const observedPrefix = prefix + (config.modelsPath ?? '/models') + ':';
    if (identity.startsWith(observedPrefix)) {
      const credential = identity.slice(observedPrefix.length);
      if (row.identity === digest(prefix + credential)) return row.identity;
    }
  }
  return digest(identity);
}
const byId = (left: { id: string }, right: { id: string }) => left.id.localeCompare(right.id);
const selectionEfforts = (values: Array<{ id: string; label: string }> | undefined) => (values ?? []).map(({ id, label }) => ({ id, label })).sort(byId);
const selectionTiers = (values: ModelOffering['serviceTiers']) => (values ?? []).map(tier => ({ id: tier.id, label: tier.label, contextWindow: tier.contextWindow, defaultReasoningEffort: tier.defaultReasoningEffort, reasoningEfforts: selectionEfforts(tier.reasoningEfforts) })).sort(byId);
/** Stable snapshot for revision changes; observable quota and timestamps stay outside selection identity. */
const selectionModels = (models: ModelOffering[]) => models.map(model => ({
  id: model.id, label: model.label, contextWindow: model.contextWindow, reportedContextWindow: model.reportedContextWindow, defaultContextWindow:model.defaultContextWindow,
  contextWindowOverride: model.contextWindowOverride, maxOutputTokens: model.maxOutputTokens, images: model.images, tools: model.tools,
  enabled: model.enabled, kind: model.kind, family: model.family,
  upstreamProvider: model.upstreamProvider, upstreamProviderLabel: model.upstreamProviderLabel,
  defaultReasoningEffort: model.defaultReasoningEffort,
  preferredExecutor: model.preferredExecutor,
  reasoningEfforts: selectionEfforts(model.reasoningEfforts), defaultServiceTier: model.defaultServiceTier,
  serviceTiers: selectionTiers(model.serviceTiers),
})).sort(byId);
function conflict(actual: string, expected: string | undefined) { if (expected !== undefined && expected !== actual) throw new ModelAccessError('model_revision_conflict', '模型供应商已变化，请刷新后重试。'); }
interface Stored { version: 1; accounts: ModelAccountView[]; preferences?:Record<string,Record<string,ModelPreference>>; executorPreferences?:Record<string,string>; defaultModel?:ModelDefaultPreference|null; removedProviders?:string[] }
export type GenerationUsage = { native?: import('../contracts.ts').NativeTurnStats; sessionWindow?: import('../domain/cache-usage.ts').SessionWindow; sessionCache?: import('../domain/cache-usage.ts').SessionCache | null; nativeReusedBytes?:number; timings?:import('../contracts.ts').TurnTimings; input?:number; output?:number; cached?:number; reusedBytes?:number; reset?:boolean };
type GenerationInput = ModelLeaseInput & { imageDataUrl?: string; imageDataUrls?: string[]; prompt: string; signal: AbortSignal; reasoningEffort?: string; onUsage?:(usage:GenerationUsage)=>void };
type TurnTimings = import('../contracts.ts').TurnTimings;
interface LeaseRecord {
  usage?: { run: string; record: (value: unknown) => void };
  sample?: { sampled?: boolean; run: string; start: number; timings: TurnTimings };
  view: ModelGatewayLease; input: ModelLeaseInput; tokenHash: string; requests: Map<AbortController,string>; toolSignatures?: Map<string,string>; cancelledRun?:string; streamFailure?:{code:string;message:string;runId:string} }

/** Owns metadata and local routes. Upstream credentials stay inside provider runtimes. */
export class ModelAccessApplication {
  private readonly providers: Map<string, ModelAccessOptions['providers'][number]>;
  private readonly rows = new Map<string, ModelAccountView>();
  private readonly preferences = new Map<string,Record<string,ModelPreference>>();
  private readonly executorPreferences = new Map<string, string>();
  private defaultModel: ModelDefaultPreference | null = null;
  private readonly removedProviders = new Set<string>();
  private readonly runtimes = new Map<string, Promise<ModelProviderRuntime>>();
  private readonly runtimeOps = new Map<string, number>();
  private readonly runtimeClosures = new Map<string, Promise<void>>();
  private readonly checks = new Map<string, { operation: number; promise: Promise<ModelAccountView> }>();
  private readonly urls = new Map<string, { attemptId: string; url: string }>();
  private readonly recoverRestricted = restrictedRecovery();
  private readonly leasesByToken = new Map<string, LeaseRecord>();
  private readonly leasesByIdentity = new Map<string, LeaseRecord>();
  private readonly operations = new Map<string, number>();
  private readonly addingSingletons = new Set<string>();
  private readonly activePreparations = new Set<Promise<unknown>>();
  private readonly lifetime = new AbortController();
  private ready: Promise<void>;
  private writeChain: Promise<void> = Promise.resolve();
  private pendingWrites = 0;
  private server?: Server;
  private starting?: Promise<string>;
  private origin?: string;
  private closed = false;
  private key?: Buffer;
  private keyLoading?: Promise<Buffer>;
  private storageError?: ModelAccessError;
  private storedDigest?: string;
  private metadataReadOnly = false;
  private readonly options: ModelAccessOptions;
  private get now() { return (this.options.now?.() ?? new Date()).toISOString(); }
  constructor(options: ModelAccessOptions) {
    this.options = options;
    this.providers = new Map(options.providers.map(provider => [provider.id, provider]));
    if (this.providers.size !== options.providers.length || [...this.providers.keys()].some(id => !safeId(id))) throw new ModelAccessError('model_provider_invalid', '模型提供者声明无效。');
    try { this.load(); } catch (error) { this.storageError = error instanceof ModelAccessError ? error : new ModelAccessError('model_storage_unavailable','模型供应商存储不可读取。'); }
    this.ready = Promise.resolve();
  }
  private load() {
    try {
      const stat = lstatSync(join(this.options.root, 'accounts.json'));
      if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1) throw new Error('unsafe');
      const content = readFileSync(join(this.options.root, 'accounts.json'), 'utf8'); this.storedDigest = digest(content);
      const data: unknown = JSON.parse(content);
      const stored = object(data);
      if (stored.version !== 1 || !Array.isArray(stored.accounts)) throw new Error('invalid');
      const removed = stored.removedProviders;
      if (removed !== undefined && (!Array.isArray(removed) || removed.some(id => typeof id !== 'string' || !safeId(id)))) throw new Error('invalid-removed-providers');
      this.removedProviders.clear();
      for (const id of removed ?? []) this.removedProviders.add(id as string);
      this.executorPreferences.clear();
      const rawExecPrefs = stored.executorPreferences;
      if (rawExecPrefs !== undefined) {
        if (!rawExecPrefs || typeof rawExecPrefs !== 'object' || Array.isArray(rawExecPrefs)) throw new Error('invalid-executor-preferences');
        for (const [accountId, connectionId] of Object.entries(rawExecPrefs)) {
          if (safeId(accountId) && typeof connectionId === 'string' && /^[a-z][a-z0-9-]{0,63}$/.test(connectionId)) {
            this.executorPreferences.set(accountId, connectionId);
          }
        }
      }
      this.defaultModel = null;
      const rawDefault = stored.defaultModel;
      if (rawDefault && typeof rawDefault === 'object' && !Array.isArray(rawDefault)) {
        const d = rawDefault as ProtocolJson;
        if (typeof d.modelAccountId === 'string' && safeId(d.modelAccountId)
          && typeof d.modelAccountIdentity === 'string' && d.modelAccountIdentity.trim()
          && typeof d.model === 'string' && d.model.trim()) {
          this.defaultModel = {
            modelAccountId: d.modelAccountId,
            modelAccountIdentity: d.modelAccountIdentity,
            model: d.model,
            ...(typeof d.connectionId === 'string' && /^[a-z][a-z0-9-]{0,63}$/.test(d.connectionId) ? { connectionId: d.connectionId } : {}),
            ...(typeof d.executorOverride === 'boolean' ? { executorOverride: d.executorOverride } : {}),
          };
        }
      }
      let migrated = false;
      for (const raw of stored.accounts) {
        const row = object(raw);
        if (typeof row.id !== 'string' || !safeId(row.id) || typeof row.provider !== 'string' || typeof row.revision !== 'string' || !Array.isArray(row.models)) throw new Error('invalid');
        const view = row as unknown as ModelAccountView;
        // Legacy records predate credential generations; their stable account ID is isolated.
        if(!view.identity) view.identity = digest('legacy-account:'+view.id);
        // A source that now owns its credential domain no longer acts as an agent connection.
        // Keep the observation but require an explicit login in the source's own domain.
        const provider = this.providers.get(view.provider);
        if (!this.metadataReadOnly && view.connectionId && provider && typeof provider.connectionId !== 'string' && provider.linked) {
          delete view.connectionId;
          view.status = 'not-authenticated'; view.models = []; delete view.quota; delete view.accountLabel; delete view.observedAt; delete view.loginAttempt;
          row.revision = randomUUID(); migrated = true;
        }
        // Older API lists cached Astra as an unknown text-only model. Preferences
        // are applied separately, after the provider facts have been restored.
        if (!this.metadataReadOnly && view.provider === 'openai') {
          for (const model of view.models) {
            if (model.images || openAIBaseModelId(model.id) !== 'gpt-6.3-astra') continue;
            Object.assign(model, openAIModelOffering(model.id, model.label));
            view.revision = randomUUID();
            migrated = true;
          }
        }
        if(view.sourceEnabled!==undefined&&typeof view.sourceEnabled!=='boolean')throw new Error('invalid-source-preference');
        if(view.custom!==undefined){try{view.custom=normalizeCustomConfiguration(view.custom);}catch{throw new Error('invalid-custom-config');}}
        if(view.loginAttempt) delete view.loginAttempt.url;
        if (!this.metadataReadOnly && view.loginAttempt && ['initializing', 'waiting-browser', 'checking'].includes(view.loginAttempt.state)) view.loginAttempt = { ...view.loginAttempt, state: 'expired', diagnostic: '服务已重启，请重新登录。' };
        const prefs=object(object(stored.preferences)[view.id]) as Record<string,ModelPreference>;
        for(const model of view.models)if(!Object.hasOwn(prefs,model.id))Object.defineProperty(prefs,model.id,{value:{enabled:model.kind!=='combination'&&!/^fusion(?:-|$)/i.test(model.id)},enumerable:true,writable:true,configurable:true});
        for(const value of Object.values(prefs))if(!value||typeof value.enabled!=='boolean'||value.contextWindow!==undefined&&(!Number.isSafeInteger(value.contextWindow)||value.contextWindow<1||value.contextWindow>10000000))throw new Error('invalid-preference');
        this.preferences.set(view.id,prefs);this.rows.set(view.id, view);
      }
      // Retire sources this build no longer owns before exposing any account.
      if (!this.metadataReadOnly && this.retireSources()) migrated = true;
      // Legacy stores could hold several accounts for a source that now owns
      // exactly one credential domain. Keep the most usable one and retire the
      // rest with their private roots; readiness is the stable preference.
      if (!this.metadataReadOnly && this.pruneDuplicateSingletonAccounts()) migrated = true;
      if (migrated) this.persistMigrated();
    } catch (error) { if (object(error).code !== 'ENOENT') throw new ModelAccessError('model_storage_unavailable', '模型供应商存储不可读取，原数据已保留。'); }
  }
  private storedBody(): Stored {
    return {
      version: 1,
      preferences: structuredClone(Object.fromEntries(this.preferences)),
      ...(this.executorPreferences.size ? { executorPreferences: Object.fromEntries(this.executorPreferences) } : {}),
      ...(this.defaultModel ? { defaultModel: structuredClone(this.defaultModel) } : {}),
      ...(this.removedProviders.size ? { removedProviders: [...this.removedProviders].sort() } : {}),
      accounts: [...this.rows.values()].map(row => { const copy = structuredClone(row); if (copy.loginAttempt) delete copy.loginAttempt.url; return copy; }),
    };
  }
  /** One bounded write for a schema-level ownership correction; failures keep the loaded state. */
  private persistMigrated() {
    try {
      const body = this.storedBody();
      const content = JSON.stringify(body) + '\n';
      writeFileSync(join(this.options.root, 'accounts.json'), content, { mode: 0o600 });
      this.storedDigest = digest(content);
    } catch { /* The in-memory correction still applies; the next save writes it. */ }
  }
  /** Removes provider-owned rows and their private roots; conversation history stays with its own store. */
  private retireSources(): boolean {
    const retire = this.options.retire;
    if (!retire) return false;
    const providerIds = new Set(retire.providerIds ?? []);
    const accountIds = new Set(retire.accountIds ?? []);
    let changed = false;
    for (const row of [...this.rows.values()]) {
      const byProvider = providerIds.has(row.provider);
      const expectedProtocol = retire.customProtocols?.[row.id];
      const custom = row.custom;
      const byAccount = accountIds.has(row.id) && row.provider === 'custom' && Boolean(retire.customBaseUrl) &&
        custom !== undefined && custom.baseUrl === retire.customBaseUrl && custom.useApiKey === true &&
        (!expectedProtocol || custom.protocol === expectedProtocol);
      if (!byProvider && !byAccount) continue;
      this.rows.delete(row.id);
      this.preferences.delete(row.id);
      this.removeAccountRootSync(row.id);
      changed = true;
    }
    return changed;
  }
  /** Retires accounts that a current singleton source declaration no longer permits. */
  private pruneDuplicateSingletonAccounts(): boolean {
    const groups = new Map<string, ModelAccountView[]>();
    for (const row of this.rows.values()) {
      if (!this.providers.get(row.provider)?.singleton) continue;
      groups.set(row.provider, [...(groups.get(row.provider) ?? []), row]);
    }
    let changed = false;
    for (const rows of groups.values()) {
      if (rows.length < 2) continue;
      const preferred = [...rows].sort((left, right) => {
        if ((left.status === 'ready') !== (right.status === 'ready')) return left.status === 'ready' ? -1 : 1;
        if (left.models.length !== right.models.length) return right.models.length - left.models.length;
        if (Boolean(left.credentialConfigured) !== Boolean(right.credentialConfigured)) return left.credentialConfigured ? -1 : 1;
        if (Boolean(left.accountLabel) !== Boolean(right.accountLabel)) return left.accountLabel ? -1 : 1;
        return left.id.localeCompare(right.id);
      })[0]!;
      for (const row of rows) {
        if (row.id === preferred.id) continue;
        this.rows.delete(row.id);
        this.preferences.delete(row.id);
        this.removeAccountRootSync(row.id);
        changed = true;
      }
    }
    return changed;
  }
  /** Local credential cleanup during startup migration; never follows links. */
  private removeAccountRootSync(id: string) {
    const root = join(this.options.root, 'accounts', id);
    try {
      const info = lstatSync(root);
      if (info.isSymbolicLink() || !info.isDirectory()) unlinkSync(root);
      else rmSync(root, { recursive: true, force: true });
    } catch { /* An absent or busy root keeps the retired row protocol intact. */ }
  }
  private async privateRoot() {
    await mkdir(this.options.root, { recursive: true, mode: 0o700 });
    const info = await lstat(this.options.root);
    if (!info.isDirectory() || info.isSymbolicLink()) throw new ModelAccessError('model_storage_unsafe', '模型供应商目录不安全。');
    await chmod(this.options.root, 0o700);
  }
  private async save() {
    if (this.metadataReadOnly) throw new ModelAccessError('model_owner_transferred', '账号配置已交由新版维护，请使用当前入口。', 409);
    if (this.storageError) throw this.storageError;
    const body = this.storedBody();
    this.pendingWrites++;
    const work = this.writeChain.then(async () => {
      await this.privateRoot();
      const lock = join(this.options.root, 'accounts.lock');
      try { await writeFile(lock, '', {mode:0o600,flag:'wx'}); } catch { throw new ModelAccessError('model_storage_busy','另一个入口正在修改模型账号，请重新读取。'); }
      const temporary = join(this.options.root, `accounts-${randomUUID()}.tmp`);
      try {
        let current: string | undefined;
        try { current = digest(await readFile(join(this.options.root,'accounts.json'),'utf8')); } catch(error) { if (object(error).code !== 'ENOENT') throw error; }
        if (current !== this.storedDigest) throw new ModelAccessError('model_revision_conflict','模型供应商存储已被其他入口修改，请重新加载。');
        const content = JSON.stringify(body) + '\n';
        await writeFile(temporary, content, { mode: 0o600, flag: 'wx' });
        await rename(temporary, join(this.options.root, 'accounts.json')); this.storedDigest = digest(content);
      } finally { await unlink(temporary).catch(()=>{}); await unlink(lock).catch(()=>{}); }
    });
    this.writeChain = work.catch(() => {}); try { await work; } finally { this.pendingWrites--; }
  }
  private current(id: string): ModelAccountView {
    if (this.metadataReadOnly) {
      const filename=join(this.options.root,'accounts.json'),stat=lstatSync(filename);
      if(!stat.isFile()||stat.isSymbolicLink()||stat.nlink!==1)throw new ModelAccessError('model_storage_unsafe','模型供应商存储不安全。',409);
      const content = readFileSync(filename, 'utf8');
      if (digest(content) !== this.storedDigest) { this.rows.clear(); this.preferences.clear(); this.load(); }
    }
    if (this.storageError) throw this.storageError;
    const row = this.rows.get(id);
    if (!row) throw new ModelAccessError('model_account_missing', '模型供应商不存在。', 404);
    return row;
  }
  private executorDescriptors() {
    const configured = this.options.executors;
    return typeof configured === 'function' ? configured() : (configured ?? []);
  }
  private view(row: ModelAccountView): ModelAccountView {
    const result = {...structuredClone(row),sourceEnabled:row.sourceEnabled!==false}, url = this.urls.get(row.id);
    const provider = this.providers.get(row.provider);
    if (provider?.authentication) result.authType = provider.authentication.type;
    if (provider?.singleton) result.singleton = true;
    if (provider?.group) result.group = structuredClone(provider.group);
    if (provider?.custom && row.custom) result.modeLabel = customProtocolLabel(row.custom.protocol);
    else if (provider?.modeLabel) result.modeLabel = provider.modeLabel;
    if (provider?.sharing) {
      result.sharing = provider.sharing.kind === 'executor-exclusive'
        ? { kind: 'executor-exclusive', executors: [...provider.sharing.executors], reason: provider.sharing.reason }
        : { kind: 'gateway' };
    }
    if (provider?.inference) result.inference = provider.inference;
    if (provider?.presentation) result.presentation = structuredClone(provider.presentation);
    const executors = this.executorDescriptors();
    if (executors.length) {
      result.executorCompatibility = executorCompatibilityForSource(executors, {
        provider: row.provider,
        sharing: provider?.sharing,
        inference: provider?.inference,
      });
    }
    const preferredExecutor = this.executorPreferences.get(row.id);
    if (preferredExecutor) result.preferredExecutor = preferredExecutor;
    result.models=result.models.map(model=>effectiveModel(model,this.preferences.get(row.id)?.[model.id]));
    if (result.loginAttempt && result.loginAttempt.state === 'waiting-browser' && url?.attemptId === result.loginAttempt.id) result.loginAttempt.url = url.url;
    return result;
  }
  private selectionState(row: ModelAccountView): string {
    const current=this.view(row);
    return JSON.stringify({identity:current.identity,enabled:current.enabled,sourceEnabled:current.sourceEnabled,status:current.status,label:current.label,accountLabel:current.accountLabel,models:selectionModels(current.models)});
  }
  private async changed(row: ModelAccountView) { row.revision = randomUUID(); await this.save(); this.options.changed?.(structuredClone(row)); return this.view(row); }
  private async observed(row: ModelAccountView, before: string) {
    const changed=before!==this.selectionState(row);
    if(changed)row.revision=randomUUID();
    await this.save();
    if(changed)this.options.changed?.(structuredClone(row));
    return this.view(row);
  }
  private async openRuntime(row: ModelAccountView, provider: ModelProvider, custom?: CustomProviderConfig): Promise<ModelProviderRuntime> {
    await this.privateRoot(); const root = join(this.options.root, 'accounts', row.id); await mkdir(root, { recursive: true, mode: 0o700 }); const info = await lstat(root); if (!info.isDirectory() || info.isSymbolicLink()) throw new ModelAccessError('model_storage_unsafe', '账号配置目录来源不安全。');
    return await provider.open({ accountId: row.id, configRoot: root, environment: this.options.environment ?? {}, ...(custom ? { custom: structuredClone(custom) } : {}) });
  }
  private async runtime(id: string): Promise<ModelProviderRuntime> {
    while (this.runtimeClosures.has(id)) await this.runtimeClosures.get(id);
    if (this.closed) throw new ModelAccessError('model_access_closed', '模型服务已关闭。', 503);
    const row = this.current(id), provider = this.providers.get(row.provider);
    if (!provider) throw new ModelAccessError('model_provider_unavailable', '此模型来源当前不可用。', 503);
    let runtime = this.runtimes.get(id);
    if (!runtime) {
      runtime = this.openRuntime(row, provider, row.custom);
      this.runtimes.set(id, runtime);
      void runtime.catch(() => { if (this.runtimes.get(id) === runtime) this.runtimes.delete(id); });
    }
    return await runtime;
  }
  private async withRuntimeOp<T>(id: string, task: (runtime: ModelProviderRuntime) => Promise<T>): Promise<T> {
    this.runtimeOps.set(id, (this.runtimeOps.get(id) ?? 0) + 1);
    try {
      return await task(await this.runtime(id));
    } finally {
      const remaining = (this.runtimeOps.get(id) ?? 1) - 1;
      if (remaining > 0) this.runtimeOps.set(id, remaining);
      else this.runtimeOps.delete(id);
    }
  }
  private hasActiveRuntimeUse(id: string): boolean {
    const loginState = this.rows.get(id)?.loginAttempt?.state ?? '';
    return (this.runtimeOps.get(id) ?? 0) > 0
      || this.checks.has(id)
      || ['initializing', 'waiting-browser', 'checking'].includes(loginState)
      || [...this.leasesByIdentity.values()].some(lease => lease.input.accountId === id && lease.requests.size > 0);
  }
  async releaseIdleRuntime(id: string): Promise<void> {
    if (this.hasActiveRuntimeUse(id)) return;
    const existingClosure = this.runtimeClosures.get(id);
    if (existingClosure) {
      await existingClosure;
      return;
    }
    const pending = this.runtimes.get(id);
    if (!pending) return;
    this.runtimes.delete(id);
    const closing = pending.then(runtime => runtime.close()).catch(() => {});
    this.runtimeClosures.set(id, closing);
    try { await closing; }
    finally { if (this.runtimeClosures.get(id) === closing) this.runtimeClosures.delete(id); }
  }
  async releaseIdleRuntimes(): Promise<void> {
    await Promise.all([
      ...[...this.runtimes.keys()].map(id => this.releaseIdleRuntime(id)),
      ...this.runtimeClosures.values(),
    ]);
  }
  async ensureLinked() {
    await this.ready;
    for (const provider of this.providers.values()) {
      if ((!provider.connectionId && !provider.linked) || this.rows.has(provider.id) || (provider.singleton && [...this.rows.values()].some(row => row.provider === provider.id)) || this.removedProviders.has(provider.id)) continue;
      this.rows.set(provider.id, { id:provider.id, identity:randomUUID(), provider:provider.id, ...(provider.connectionId?{connectionId:provider.connectionId}:{}), label:provider.label, revision:randomUUID(),enabled:true,status:'not-authenticated',models:[] });
      await this.save();
    }
  }
  /** Status-only downgrade keeps an in-flight lease alive; explicit revocation still ends it. */
  invalidate(id:string,input:{abortActive?:boolean}={}) {
    const row=this.rows.get(id); if(!row)return;
    this.operations.set(id,(this.operations.get(id)??0)+1);
    row.status='not-authenticated';row.models=[];delete row.quota;delete row.accountLabel;delete row.observedAt;delete row.checkedAt;delete row.diagnostic;
    for(const lease of [...this.leasesByIdentity.values()])if(lease.input.accountId===id&&!(input.abortActive===false&&lease.requests.size>0))this.release(lease.view.identity);
  }
  /** Persist an explicit native logout while keeping the source row enabled for subsequent re-login. */
  async clearAuthentication(id: string): Promise<ModelAccountView | undefined> {
    await this.ready;
    const row = this.rows.get(id);
    if (!row) return undefined;
    this.operations.set(id, (this.operations.get(id) ?? 0) + 1);
    this.urls.delete(id);
    if (row.loginAttempt && ['initializing', 'waiting-browser', 'checking'].includes(row.loginAttempt.state)) {
      row.loginAttempt = { ...row.loginAttempt, state: 'cancelled', updatedAt: this.now };
    }
    row.identity = randomUUID();
    row.status = 'not-authenticated';
    row.models = [];
    delete row.quota;
    delete row.accountLabel;
    delete row.observedAt;
    delete row.checkedAt;
    delete row.diagnostic;
    for (const lease of [...this.leasesByIdentity.values()]) {
      if (lease.input.accountId === id) this.release(lease.view.identity);
    }
    return await this.changed(row);
  }
  list(input:{includeDisabled?:boolean}={}) {
    if (this.storageError) throw this.storageError;
    return {
      accounts: [...this.rows.values()].filter(row=>(input.includeDisabled||row.sourceEnabled!==false)).map(row => this.view(row)),
      providers: [...this.providers.values()].map(provider => ({
        id: provider.id,
        label: provider.label,
        ...(provider.authentication ? { authentication: structuredClone(provider.authentication) } : {}),
        ...(provider.singleton ? { singleton: true } : {}),
        ...(provider.group ? { group: structuredClone(provider.group) } : {}),
        ...(provider.modeLabel ? { modeLabel: provider.modeLabel } : {}),
        ...(provider.sharing ? {
          sharing: provider.sharing.kind === 'executor-exclusive'
            ? { kind: 'executor-exclusive' as const, executors: [...provider.sharing.executors], reason: provider.sharing.reason }
            : { kind: 'gateway' as const },
        } : {}),
        ...(provider.inference ? { inference: provider.inference } : {}),
        ...(provider.presentation ? { presentation: structuredClone(provider.presentation) } : {}),
        ...(provider.custom ? { custom: true } : {}),
        ...(provider.connectionId ? { connectionId: provider.connectionId } : {}),
        ...(provider.linked ? { linked: true } : {}),
      })),
    };
  }
  read(id: string) { return this.view(this.current(id)); }
  async add(input: ModelAccountAddInput) {
    await this.ready; if (this.storageError) throw this.storageError;
    if (this.closed || this.metadataReadOnly) throw new ModelAccessError('model_access_closed', '模型供应商配置未能保存。', 503);
    const provider = this.providers.get(input.provider);
    if (!provider || provider.connectionId) throw new ModelAccessError('model_provider_unavailable', '此模型来源由已有账号自动发现。', 404);
    if (input.prepareLocalGateway && !provider.resolveCustom) throw new ModelAccessError('model_prepare_unsupported', '此模型来源不支持准备本机网关。',400);
    if (provider.resolveCustom) {
      if (this.addingSingletons.has(provider.id) || [...this.rows.values()].some(row=>row.provider===provider.id)) throw new ModelAccessError('model_provider_already_configured', '该供应商已接入或正在连接。',409);
      this.addingSingletons.add(provider.id);
      const preparation = provider.resolveCustom(input.custom, input.prepareLocalGateway===true, this.lifetime.signal);
      this.activePreparations.add(preparation);
      try { return await this.createCustom(provider, await preparation); }
      finally { this.addingSingletons.delete(provider.id); this.activePreparations.delete(preparation); }
    }
    if (provider.custom) {
      if (!input.custom) throw new ModelAccessError('model_custom_config_required', '自定义供应商需要填写名称、Base URL 与协议。', 400);
      return await this.createCustom(provider, input.custom);
    }
    if (input.custom) throw new ModelAccessError('model_custom_unsupported', '此模型来源不支持自定义端点配置。', 400);
    if (provider.linked) {
      await this.ensureLinked();
      const existing = this.rows.get(provider.id);
      if (existing) return this.view(existing);
      this.removedProviders.delete(provider.id);
      const row: ModelAccountView = { id: provider.id, identity:randomUUID(), provider: provider.id, label: input.label?.trim().slice(0, 160) || provider.label, revision: randomUUID(), enabled: true, status: 'not-authenticated', credentialConfigured: false, models: [] };
      this.rows.set(row.id, row); await this.save(); this.options.changed?.(this.view(row)); return this.view(row);
    }
    if (provider.singleton && [...this.rows.values()].some(row=>row.provider===provider.id)) {
      throw new ModelAccessError('model_provider_already_configured', '该供应商已有账号，请在供应商列表中管理已有连接。', 409);
    }
    if (provider.singleton && this.addingSingletons.has(provider.id)) {
      throw new ModelAccessError('model_provider_already_configured', '正在添加该供应商，请稍后刷新查看。', 409);
    }
    const id = randomUUID();
    if (provider.singleton) this.addingSingletons.add(provider.id);
    try {
      if (provider.prepare) {
        const prep = provider.prepare({
          configRoot: join(this.options.root, 'accounts', id),
          environment: this.options.environment ?? {},
          signal: this.lifetime.signal,
        });
        this.activePreparations.add(prep);
        try { await prep; }
        finally { this.activePreparations.delete(prep); }
      }
      if (this.closed || this.metadataReadOnly) throw new ModelAccessError('model_access_closed', '模型供应商配置未能保存。', 503);
      if (provider.singleton && [...this.rows.values()].some(row => row.provider === provider.id)) {
        throw new ModelAccessError('model_provider_already_configured', '该供应商已有账号，请在供应商列表中管理已有连接。', 409);
      }
      this.removedProviders.delete(provider.id);
      const row: ModelAccountView = { id, identity: randomUUID(), provider: provider.id, label: input.label?.trim().slice(0, 160) || provider.label, revision: randomUUID(), enabled: true, status: 'not-authenticated', credentialConfigured: false, models: [] };
      this.rows.set(row.id, row);
      try { await this.save(); }
      catch (error) { this.rows.delete(row.id); throw error; }
      this.options.changed?.(this.view(row));
      return this.view(row);
    } finally {
      if (provider.singleton) this.addingSingletons.delete(provider.id);
    }
  }
  async configureCustom(id: string, input: CustomProviderConfigureInput) {
    await this.ready;
    if (this.closed || this.metadataReadOnly) throw new ModelAccessError('model_access_closed', '模型供应商配置未能保存。', 503);
    const row = this.current(id);
    if (row.connectionId) throw new ModelAccessError('model_managed_account', '此账号复用原生登录，请在对应账号入口操作。', 409);
    conflict(row.revision, input.expectedRevision);
    const provider=this.providers.get(row.provider);
    if(input.prepareLocalGateway && (!provider?.resolveCustom || !row.custom || normalizeCustomBaseUrl(input.baseUrl)!==row.custom.baseUrl)) {
      throw new ModelAccessError('model_prepare_unsupported','只能明确启动当前绑定的本机网关。',409);
    }
    if(provider?.resolveCustom) {
      const preparation=provider.resolveCustom(input,input.prepareLocalGateway===true,this.lifetime.signal);
      this.activePreparations.add(preparation);
      try {
        const resolved=await preparation;
        conflict(this.current(id).revision,input.expectedRevision);
        return await this.applyCustom(row,{...resolved,expectedRevision:input.expectedRevision});
      } finally {this.activePreparations.delete(preparation);}
    }
    return await this.applyCustom(row, input);
  }
  async discoverCustom(input: CustomProviderDiscoveryInput): Promise<CustomProviderDiscoveryResult> {
    await this.ready;
    if (this.closed || this.metadataReadOnly) throw new ModelAccessError('model_access_closed', '模型服务当前不可用。', 503);
    const baseUrl = normalizeCustomBaseUrl(input.baseUrl), protocol = normalizeCustomProtocol(input.protocol);
    if (typeof input.useApiKey !== 'boolean') throw new ModelAccessError('model_custom_config_invalid', '请选择是否使用 API Key。', 400);
    const apiKey = input.useApiKey && typeof input.apiKey === 'string' && input.apiKey.trim() ? input.apiKey.trim() : undefined;
    if (input.accountId !== undefined) {
      const row = this.current(input.accountId);
      const provider = this.providers.get(row.provider);
      if (!provider?.custom) throw new ModelAccessError('model_custom_unsupported', '此模型来源不支持自定义模型发现。', 400);
      return await this.withRuntimeOp(row.id, async runtime => {
        if (!runtime.discoverCustom) throw new ModelAccessError('model_custom_unsupported', '此模型来源尚未实现模型发现。', 503);
        return await runtime.discoverCustom({ accountId: row.id, baseUrl, protocol, modelsPath:input.modelsPath, useApiKey: input.useApiKey, ...(apiKey ? { apiKey } : {}) });
      });
    }
    if (input.useApiKey && !apiKey) throw new ModelAccessError('model_custom_api_key_required', '请填写 API Key 后再获取模型列表。', 400);
    const provider = [...this.providers.values()].find(candidate => candidate.custom && candidate.discover);
    if (!provider?.discover) throw new ModelAccessError('model_custom_unsupported', '当前没有可用的自定义供应商发现入口。', 503);
    return await provider.discover({ baseUrl, protocol, modelsPath:input.modelsPath, useApiKey: input.useApiKey, ...(apiKey ? { apiKey } : {}) });
  }
  async testCustom(input: CustomProviderDiscoveryInput): Promise<CustomProviderTestResult> {
    await this.ready;
    if (this.closed || this.metadataReadOnly) throw new ModelAccessError('model_access_closed', '模型服务当前不可用。', 503);
    const baseUrl = normalizeCustomBaseUrl(input.baseUrl), protocol = normalizeCustomProtocol(input.protocol);
    if (typeof input.useApiKey !== 'boolean') throw new ModelAccessError('model_custom_config_invalid', '请选择是否使用 API Key。', 400);
    const apiKey = input.useApiKey && typeof input.apiKey === 'string' && input.apiKey.trim() ? input.apiKey.trim() : undefined;
    if (input.accountId !== undefined) {
      const row = this.current(input.accountId);
      const provider = this.providers.get(row.provider);
      if (!provider?.custom) throw new ModelAccessError('model_custom_unsupported', '此模型来源不支持自定义连接测试。', 400);
      return await this.withRuntimeOp(row.id, async runtime => {
        if (!runtime.testCustom) throw new ModelAccessError('model_custom_unsupported', '此模型来源尚未实现连接测试。', 503);
        return await runtime.testCustom({ accountId: row.id, baseUrl, protocol, modelsPath: input.modelsPath, useApiKey: input.useApiKey, ...(apiKey ? { apiKey } : {}) });
      });
    }
    if (input.useApiKey && !apiKey) throw new ModelAccessError('model_custom_api_key_required', '请填写 API Key 后再测试连接。', 400);
    const provider = [...this.providers.values()].find(candidate => candidate.custom && candidate.testCustom);
    if (!provider?.testCustom) throw new ModelAccessError('model_custom_unsupported', '当前没有可用的自定义连接测试入口。', 503);
    return await provider.testCustom({ baseUrl, protocol, modelsPath: input.modelsPath, useApiKey: input.useApiKey, ...(apiKey ? { apiKey } : {}) });
  }
  async probeMagpie(input: { url?: string } = {}): Promise<MagpieProbeResult> {
    await this.ready;
    const provider = this.providers.get('magpie');
    if (!provider?.probeGateway) {
      return { state: 'not-installed', managed: false, installed: false, modelCount: 0, diagnostic: '当前环境未启用 Magpie 网关支持。' };
    }
    return await provider.probeGateway(input.url, this.lifetime.signal);
  }
  magpiePrepareStatus(): MagpiePrepareStatus {
    const provider = this.providers.get('magpie');
    return provider?.prepareGatewayStatus?.() ?? { phase: 'idle', downloadedBytes: 0, totalBytes: null, percent: null, message: '', updatedAt: new Date(0).toISOString() };
  }
  defaults(): ModelDefaultsView {
    if (this.storageError) throw this.storageError;
    let defaultModel: ModelDefaultPreference | null = null;
    if (this.defaultModel) {
      defaultModel = structuredClone(this.defaultModel);
      if (!defaultModel.executorOverride) {
        const modelPref = this.preferences.get(defaultModel.modelAccountId)?.[defaultModel.model]?.preferredExecutor;
        const providerPref = this.executorPreferences.get(defaultModel.modelAccountId);
        const livePref = modelPref ?? providerPref;
        if (livePref) defaultModel.connectionId = livePref;
        else delete defaultModel.connectionId;
      }
    }
    return {
      defaultModel,
      executorPreferences: Object.fromEntries(this.executorPreferences),
    };
  }
  async saveDefaultModel(input: { defaultModel: ModelDefaultPreference | null }): Promise<ModelDefaultsView> {
    await this.ready;
    if (this.closed || this.metadataReadOnly) throw new ModelAccessError('model_access_closed', '默认模型偏好未能保存。', 503);
    const previous = this.defaultModel;
    if (input.defaultModel === null) {
      this.defaultModel = null;
    } else {
      const value = input.defaultModel;
      if (!safeId(value.modelAccountId) || !value.modelAccountIdentity?.trim() || !value.model?.trim()) {
        throw new ModelAccessError('model_default_invalid', '默认模型参数无效。', 400);
      }
      if (value.connectionId !== undefined && !/^[a-z][a-z0-9-]{0,63}$/.test(value.connectionId)) {
        throw new ModelAccessError('model_default_invalid', '默认执行器标识无效。', 400);
      }
      this.defaultModel = {
        modelAccountId: value.modelAccountId,
        modelAccountIdentity: value.modelAccountIdentity,
        model: value.model,
        ...(value.connectionId ? { connectionId: value.connectionId } : {}),
        ...(value.executorOverride !== undefined ? { executorOverride: value.executorOverride } : {}),
      };
    }
    try { await this.save(); }
    catch (error) { this.defaultModel = previous; throw error; }
    return this.defaults();
  }
  private validateExecutorCompatibility(row: ModelAccountView, connectionId: string): void {
    const provider = this.providers.get(row.provider);
    if (typeof connectionId !== 'string' || !/^[a-z][a-z0-9-]{0,63}$/.test(connectionId)) {
      throw new ModelAccessError('model_executor_invalid', '执行器标识无效。', 400);
    }
    if (provider?.sharing?.kind === 'executor-exclusive' && !provider.sharing.executors.includes(connectionId)) {
      throw new ModelAccessError('agent_model_source_unsupported', provider.sharing.reason || '该供应商仅支持固定执行器。', 409);
    }
    const executors = this.executorDescriptors();
    const target = executors.find(item => item.id === connectionId);
    if (executors.length && !target) {
      throw new ModelAccessError('model_executor_invalid', '未找到指定的执行器。', 404);
    }
    if (target) {
      const compat = sourceCompatibility(target, { provider: row.provider, sharing: provider?.sharing, inference: provider?.inference });
      if (!compat.compatible) {
        throw new ModelAccessError(compat.reasonCode ?? 'agent_model_source_unsupported', compat.reason ?? '所选执行器与该供应商不兼容。', 409);
      }
    }
  }
  async setExecutorPreference(id: string, input: { expectedRevision: string; connectionId: string | null }): Promise<ModelAccountView> {
    await this.ready;
    if (this.closed || this.metadataReadOnly) throw new ModelAccessError('model_access_closed', '供应商执行器偏好未能保存。', 503);
    const row = this.current(id);
    conflict(row.revision, input.expectedRevision);
    if (input.connectionId !== null) this.validateExecutorCompatibility(row, input.connectionId);
    const previousPref = this.executorPreferences.get(id);
    const previousRevision = row.revision;
    if (input.connectionId === null) this.executorPreferences.delete(id);
    else this.executorPreferences.set(id, input.connectionId);
    const saving = this.changed(row), writtenRevision = row.revision;
    try { return await saving; }
    catch (error) {
      if (row.revision === writtenRevision) {
        if (previousPref !== undefined) this.executorPreferences.set(id, previousPref);
        else this.executorPreferences.delete(id);
        row.revision = previousRevision;
      }
      throw error;
    }
  }
  private async createCustom(provider: ModelProvider, input: CustomProviderConfigureInput): Promise<ModelAccountView> {
    if (this.closed || this.metadataReadOnly) throw new ModelAccessError('model_access_closed', '模型供应商配置未能保存。', 503);
    const label = normalizeCustomLabel(input.label), config = normalizeCustomConfiguration({ baseUrl: input.baseUrl, protocol: input.protocol, ...(input.modelsPath !== undefined ? { modelsPath: input.modelsPath } : {}), useApiKey: input.useApiKey, models: input.models ?? [] });
    if ([...this.rows.values()].some(row=>row.provider===provider.id&&row.custom?.baseUrl===config.baseUrl&&row.custom.protocol===config.protocol)) {
      throw new ModelAccessError('model_provider_already_configured', '该端点与协议已接入，请编辑已有供应商。', 409);
    }
    const row: ModelAccountView = { id: randomUUID(), identity: randomUUID(), provider: provider.id, label, revision: randomUUID(), enabled: true, status: 'not-authenticated', credentialConfigured: false, custom: config, models: [] };
    this.rows.set(row.id, row);
    try {
      const created = await this.applyCustom(row, { ...input, label });
      this.options.changed?.(structuredClone(row));
      return created;
    } catch (error) {
      this.rows.delete(row.id);
      const pending = this.runtimes.get(row.id); this.runtimes.delete(row.id); await pending?.then(runtime => runtime.close()).catch(() => {});
      throw error;
    }
  }
  private async applyCustom(row: ModelAccountView, input: CustomProviderConfigureInput): Promise<ModelAccountView> {
    const provider = this.providers.get(row.provider);
    if (!provider?.custom) throw new ModelAccessError('model_custom_unsupported', '此模型来源不支持自定义端点配置。', 400);
    const label = normalizeCustomLabel(input.label);
    const config = normalizeCustomConfiguration({ baseUrl: input.baseUrl, protocol: input.protocol, ...(input.modelsPath ?? row.custom?.modelsPath ? { modelsPath: input.modelsPath ?? row.custom?.modelsPath } : {}), useApiKey: input.useApiKey, models: input.models ?? row.custom?.models ?? [] });
    const candidate = await this.openRuntime(row, provider, config);
    let observation: ModelProviderObservation;
    try {
      if (!candidate.configureCustom) throw new ModelAccessError('model_custom_unsupported', '此模型来源尚未实现自定义配置。', 503);
      observation = await candidate.configureCustom({ ...input, label, baseUrl: config.baseUrl, protocol: config.protocol, useApiKey: config.useApiKey, models: config.models });
    } catch (error) { await candidate.close().catch(() => {}); throw error; }
    if (this.closed || this.metadataReadOnly) { await candidate.close().catch(() => {}); throw new ModelAccessError('model_access_closed', '模型供应商配置未能保存。', 503); }
    const before = this.selectionState(row), previousIdentity = row.identity;
    const nextIdentity = observedAccountIdentity(row, observation.identity, config);
    const discoveryPathChanged = (row.custom?.modelsPath ?? '/models') !== (config.modelsPath ?? '/models');
    row.custom = config; row.label = label; row.enabled = true;
    row.status = observation.status; row.credentialConfigured = observation.credentialConfigured ?? config.useApiKey;
    row.diagnostic = observation.diagnostic; delete row.quota;
    if (previousIdentity !== nextIdentity) {
      row.identity = nextIdentity;
      for (const lease of [...this.leasesByIdentity.values()]) if (lease.input.accountId === row.id) this.release(lease.view.identity);
    }
    if (observation.curatedModels || (provider.resolveCustom && observation.status==='ready')) {
      const preferences = this.preferences.get(row.id) ?? {};
      for (const model of observation.models) if (!Object.hasOwn(preferences, model.id)) Object.defineProperty(preferences, model.id, { value: { enabled: Boolean(provider.enableDiscoveredModelsByDefault) }, enumerable: true, writable: true, configurable: true });
      this.preferences.set(row.id, preferences); row.models = structuredClone(observation.models);
    }
    if (observation.status === 'ready') row.observedAt = this.now;
    const cached = this.runtimes.get(row.id);
    if (previousIdentity !== nextIdentity || discoveryPathChanged) {
      this.runtimes.set(row.id, Promise.resolve(candidate));
      if (cached) await cached.then(runtime => runtime.close()).catch(() => {});
    } else if (cached) await candidate.close().catch(() => {});
    else this.runtimes.set(row.id, Promise.resolve(candidate));
    return await this.observed(row, before);
  }
  async configure(id: string, input: { expectedRevision: string; apiKey: string }) {
    await this.ready;
    if (this.closed || this.metadataReadOnly) throw new ModelAccessError('model_access_closed', '模型供应商配置未能保存。', 503);
    const row = this.current(id);
    if (row.connectionId) throw new ModelAccessError('model_managed_account', '此账号复用原生登录，请在对应账号入口操作。', 409);
    conflict(row.revision, input.expectedRevision);
    const provider = this.providers.get(row.provider);
    if (provider?.authentication?.type !== 'api-key') throw new ModelAccessError('model_credential_unsupported', '此模型来源不支持 API Key 配置。', 400);
    if (typeof input.apiKey !== 'string' || !input.apiKey.trim() || input.apiKey.length > 4096) throw new ModelAccessError('model_api_key_invalid', 'API Key 不能为空且不能超过 4096 个字符。', 400);
    const operation = (this.operations.get(id) ?? 0) + 1;
    this.operations.set(id, operation);
    const observation = await this.withRuntimeOp(id, async runtime => {
      if (!runtime.configure) throw new ModelAccessError('model_credential_unsupported', '此模型来源尚未实现 API Key 配置。', 503);
      return await runtime.configure({ apiKey: input.apiKey });
    });
    if (this.closed || this.metadataReadOnly) throw new ModelAccessError('model_access_closed', '模型供应商配置未能保存。', 503);
    const before = this.selectionState(row);
    if (observation.identity && row.identity !== digest(observation.identity)) {
      row.identity = digest(observation.identity);
      for (const lease of [...this.leasesByIdentity.values()]) if (lease.input.accountId === id) this.release(lease.view.identity);
    }
    row.enabled = true;
    row.status = observation.status;
    row.credentialConfigured = observation.credentialConfigured ?? true;
    if (observation.label) row.accountLabel = observation.label;
    row.diagnostic = observation.diagnostic;
    if (observation.status === 'ready') {
      const preferences = this.preferences.get(id) ?? {};
      for (const model of observation.models) if (!Object.hasOwn(preferences, model.id)) Object.defineProperty(preferences, model.id, { value: { enabled: false }, enumerable: true, writable: true, configurable: true });
      this.preferences.set(id, preferences);
      row.models = structuredClone(observation.models);
      row.observedAt = this.now;
      if (observation.quota) row.quota = observation.quota;
      else delete row.quota;
    }
    return await this.observed(row, before);
  }
  async check(id: string, input: { expectedRevision?: string } = {}) {
    await this.ready; const row = this.current(id); conflict(row.revision, input.expectedRevision);
    const pending=this.checks.get(id);
    if(pending&&pending.operation===this.operations.get(id))return pending.promise;
    const operation = (this.operations.get(id) ?? 0) + 1; this.operations.set(id, operation);
    const promise=this.inspectAccount(row,operation).finally(()=>{if(this.checks.get(id)?.operation===operation)this.checks.delete(id);});
    this.checks.set(id,{operation,promise});return promise;
  }
  private async inspectAccount(row: ModelAccountView, operation: number): Promise<ModelAccountView> {
    const id=row.id;
    let before: string | undefined;
    try {
      const observation = await this.withRuntimeOp(id, runtime => runtime.inspect());
      if (this.closed || this.metadataReadOnly || this.operations.get(id) !== operation) return this.view(this.current(id));
      before=this.selectionState(row);
      const identity=observedAccountIdentity(row,observation.identity);
      if(row.identity!==identity){row.status='not-authenticated';row.identity=identity;row.models=[];delete row.quota;delete row.accountLabel;delete row.observedAt;for(const lease of [...this.leasesByIdentity.values()])if(lease.input.accountId===id)this.release(lease.view.identity);}
      // An incomplete observation is not evidence that a previously usable account expired.
      // Explicit authentication results and identity changes still invalidate it immediately.
      row.enabled = true; row.status = observation.status === 'failed' && observation.incomplete === true && row.status === 'ready' ? 'ready' : observation.status; if(observation.credentialConfigured!==undefined)row.credentialConfigured=observation.credentialConfigured; if(observation.label) row.accountLabel = observation.label; row.diagnostic = observation.diagnostic;
      if(observation.status==='ready') {
        const prefs=this.preferences.get(id)??{};
        const enableByDefault=Boolean(this.providers.get(row.provider)?.enableDiscoveredModelsByDefault);
        const legacyVariant = this.providers.get(row.provider)?.legacyModelVariant;
        const alias = this.providers.get(row.provider)?.modelAlias;
        for (const [id, preference] of Object.entries(prefs)) {
          const target = alias?.(id);
          if (target && !Object.hasOwn(prefs, target)) prefs[target] = { ...preference };
        }
        if (legacyVariant) {
          for (const model of observation.models) {
            if (Object.hasOwn(prefs, model.id)) continue;
            const priors = Object.entries(prefs).filter(([legacyId]) => legacyVariant(legacyId)?.family === model.id);
            if (!priors.length) continue;
            const enabled = priors.some(([, preference]) => preference.enabled);
            const contextWindow = priors.find(([, preference]) => preference.enabled && preference.contextWindow !== undefined)?.[1].contextWindow
              ?? priors.find(([, preference]) => preference.contextWindow !== undefined)?.[1].contextWindow;
            prefs[model.id] = { enabled, ...(contextWindow !== undefined ? { contextWindow } : {}) };
          }
        }
        // A curated custom catalog stays authoritative; inspections only refresh availability.
        if(!observation.curatedModels){for(const model of observation.models)if(!Object.hasOwn(prefs,model.id))Object.defineProperty(prefs,model.id,{value:{enabled:enableByDefault&&model.kind!=='combination'&&!/^fusion(?:-|$)/i.test(model.id)},enumerable:true,writable:true,configurable:true});row.models = structuredClone(observation.models);}
        this.preferences.set(id,prefs); row.observedAt = this.now;
      }
      if (this.providers.get(row.provider)?.clearCatalogOnUnauthenticated && (observation.status === 'expired' || observation.status === 'not-authenticated')) {
        row.models = [];
        delete row.quota;
        delete row.observedAt;
      }
      if(observation.quota)row.quota=!observation.quota.available&&row.quota?.available?{...row.quota,stale:true,diagnostic:'本次额度读取未完成，以下保留上次观察。'}:observation.quota;
    } catch { if (this.closed || this.metadataReadOnly || this.operations.get(id) !== operation) return this.view(this.current(id)); before??=this.selectionState(row); if (row.status !== 'ready') row.status = 'failed'; row.diagnostic = '模型供应商检查未完成，已保留上次目录。'; }
    row.checkedAt = this.now;
    return await this.observed(row, before!);
  }
  async readGatewayQuota(id:string,input:{expectedRevision:string}) {
    await this.ready;
    const row=this.current(id);conflict(row.revision,input.expectedRevision);
    const unavailable=()=>new ModelAccessError('model_gateway_quota_unavailable','该模型来源当前没有可读的网关额度。',409);
    if(this.closed||this.metadataReadOnly||!row.enabled||row.sourceEnabled===false||row.provider!=='magpie')throw unavailable();
    return await this.withRuntimeOp(id,async runtime=>{
      conflict(this.current(id).revision,input.expectedRevision);
      if(!runtime.readGatewayQuota)throw unavailable();
      const quota=await runtime.readGatewayQuota();
      conflict(this.current(id).revision,input.expectedRevision);
      return quota;
    });
  }
  async openSettings(id:string,input:{expectedRevision:string}) {
    await this.ready; const row=this.current(id); conflict(row.revision,input.expectedRevision);
    if(this.closed||this.metadataReadOnly||!this.providers.get(row.provider)?.resolveCustom||!row.enabled) throw new ModelAccessError('model_settings_unavailable','该模型来源当前不能打开本机设置。',409);
    await this.withRuntimeOp(id, async runtime=>{
      conflict(this.current(id).revision,input.expectedRevision);
      if(!runtime.openSettings)throw new ModelAccessError('model_settings_unavailable','该模型来源没有本机设置。',409);
      await runtime.openSettings();
    });
    return this.view(this.current(id));
  }
  async login(id: string, input: { expectedRevision: string }) {
    await this.ready; const row = this.current(id); if(this.providers.get(row.provider)?.resolveCustom)throw new ModelAccessError('model_managed_account','请在模型来源自身的设置中登录。',409); if(row.connectionId)throw new ModelAccessError('model_managed_account','此账号复用原生登录，请在对应账号入口操作。'); conflict(row.revision, input.expectedRevision);
    if (row.loginAttempt && ['initializing', 'waiting-browser', 'checking'].includes(row.loginAttempt.state)) return this.view(row);
    const attemptId = randomUUID(); this.operations.set(id,(this.operations.get(id)??0)+1); row.identity=randomUUID(); row.status='not-authenticated';
    for(const lease of [...this.leasesByIdentity.values()]) if(lease.input.accountId===id) this.release(lease.view.identity);
    row.enabled = true; row.loginAttempt = { id: attemptId, state: 'initializing', updatedAt: this.now };
    const result = await this.changed(row);
    const update = async (value: NonNullable<ModelAccountView['loginAttempt']> | Omit<NonNullable<ModelAccountView['loginAttempt']>, 'id' | 'updatedAt'>) => {
      const current = this.current(id);
      if (this.closed || current.loginAttempt?.id !== attemptId || ['completed', 'cancelled', 'expired', 'failed'].includes(current.loginAttempt.state)) return;
      if(value.state==='completed') {
        const identity=current.identity;
        current.loginAttempt={id:attemptId,updatedAt:this.now,state:'checking'};this.urls.delete(id);
        await this.changed(current);
        if(this.closed||this.current(id).loginAttempt?.id!==attemptId||this.current(id).loginAttempt?.state!=='checking'||this.current(id).identity!==identity)return;
        const checked=await this.check(id);
        const latest=this.current(id);
        if(this.closed||latest.loginAttempt?.id!==attemptId||latest.loginAttempt.state!=='checking'||latest.identity!==checked.identity)return;
        latest.loginAttempt={id:attemptId,updatedAt:this.now,state:checked.status==='ready'&&checked.models.length?'completed':'failed',...(checked.status==='ready'&&checked.models.length?{}:{diagnostic:checked.diagnostic??'登录后未取得可用模型，请重新检查。'})};
        await this.changed(latest);return;
      }
      if (value.state === 'waiting-browser' && value.url) { try { const url = new URL(value.url); if (url.protocol === 'https:') this.urls.set(id, { attemptId, url: url.href }); } catch {} }
      else this.urls.delete(id);
      current.loginAttempt = { id: attemptId, updatedAt: this.now, state: value.state, ...(value.diagnostic ? { diagnostic: value.diagnostic } : {}) };
      await this.changed(current);
    };
    void this.withRuntimeOp(id, runtime => runtime.beginLogin(value => { void update(value).catch(() => {}); })).catch(() => update({ state: 'failed', diagnostic: '登录未完成，请重新发起。' }).catch(() => {}));
    return result;
  }
  async attempt(id: string, attemptId: string) { const view = await this.read(id); if (view.loginAttempt?.id !== attemptId) throw new ModelAccessError('model_login_stale', '登录尝试已变化。', 404); return view; }
  async cancelLogin(id: string, attemptId: string, input: { expectedRevision: string }) {
    await this.ready; const row = this.current(id); conflict(row.revision, input.expectedRevision);
    if (row.loginAttempt?.id !== attemptId) throw new ModelAccessError('model_login_stale', '登录尝试已变化。', 404);
    this.operations.set(id,(this.operations.get(id)??0)+1);
    row.loginAttempt = { ...row.loginAttempt, state: 'cancelled', updatedAt: this.now }; this.urls.delete(id);
    const result = await this.changed(row); await this.runtimes.get(id)?.then(runtime => runtime.cancelLogin()).catch(() => {}); return result;
  }
  async disconnect(id: string, input: { expectedRevision: string }) {
    await this.ready; const row = this.current(id); conflict(row.revision, input.expectedRevision); this.operations.set(id, (this.operations.get(id) ?? 0) + 1);
    row.enabled = false; row.status = 'disconnected'; row.identity=randomUUID(); this.urls.delete(id);
    if (row.loginAttempt && ['initializing','waiting-browser','checking'].includes(row.loginAttempt.state)) row.loginAttempt.state = 'cancelled';
    for (const lease of [...this.leasesByIdentity.values()]) if (lease.input.accountId === id) this.release(lease.view.identity);
    const pending = this.runtimes.get(id); this.runtimes.delete(id); await pending?.then(runtime => runtime.close()).catch(() => {}); return await this.changed(row);
  }
  /** Removes a source-owned account and its private credentials; agent-managed logins stay with their connection. */
  async remove(id: string, input: { expectedRevision: string }) {
    await this.ready;
    if (this.closed || this.metadataReadOnly) throw new ModelAccessError('model_access_closed', '模型供应商配置未能保存。', 503);
    const row = this.current(id);
    if (row.connectionId) throw new ModelAccessError('model_managed_account', '此供应商由智能体接入维护，请在智能体设置中管理登录。', 409);
    conflict(row.revision, input.expectedRevision);
    if ([...this.leasesByIdentity.values()].some(lease => lease.input.accountId === id && lease.requests.size > 0)) {
      throw new ModelAccessError('model_account_in_use', '该供应商正在被对话使用，请先停止相关执行后再删除。', 409);
    }
    this.operations.set(id, (this.operations.get(id) ?? 0) + 1);
    if (row.loginAttempt && ['initializing', 'waiting-browser', 'checking'].includes(row.loginAttempt.state)) {
      row.loginAttempt = { ...row.loginAttempt, state: 'cancelled', updatedAt: this.now };
      await this.runtimes.get(id)?.then(runtime => runtime.cancelLogin()).catch(() => {});
    }
    const pendingCheck = this.checks.get(id)?.promise;
    if (pendingCheck) await pendingCheck.catch(() => {});
    for (const lease of [...this.leasesByIdentity.values()]) if (lease.input.accountId === id) this.release(lease.view.identity);
    const pending = this.runtimes.get(id); this.runtimes.delete(id);
    await pending?.then(runtime => runtime.close()).catch(() => {});
    this.checks.delete(id); this.urls.delete(id); this.operations.delete(id);
    // Block new leases while credentials are being removed; restore the row if cleanup fails.
    const previous = { enabled: row.enabled, status: row.status, models: row.models }, previousPreferences = this.preferences.get(id);
    row.enabled = false; row.status = 'disconnected';
    try { await this.removeAccountRoot(id); }
    catch (error) { Object.assign(row, previous); throw error; }
    this.rows.delete(id); this.preferences.delete(id);
    const previousExecutorPref = this.executorPreferences.get(id);
    this.executorPreferences.delete(id);
    const linked = Boolean(this.providers.get(row.provider)?.linked);
    if (linked) this.removedProviders.add(row.provider);
    try { await this.save(); }
    catch (error) {
      Object.assign(row, previous); this.rows.set(id, row);
      if (previousPreferences) this.preferences.set(id, previousPreferences);
      if (previousExecutorPref !== undefined) this.executorPreferences.set(id, previousExecutorPref);
      if (linked) this.removedProviders.delete(row.provider);
      throw error;
    }
    this.options.changed?.({ ...structuredClone(row), revision: randomUUID(), enabled: false, status: 'disconnected', models: [] });
    return this.list({ includeDisabled: true });
  }
  private async removeAccountRoot(id: string) {
    const root = join(this.options.root, 'accounts', id);
    try {
      const info = await lstat(root);
      if (!info.isDirectory() || info.isSymbolicLink()) throw new ModelAccessError('model_storage_unsafe', '供应商凭据目录来源不安全，未执行删除。', 409);
      await rm(root, { recursive: true, force: true });
    } catch (error) {
      if (object(error).code === 'ENOENT') return;
      throw error;
    }
  }
  async updatePreferences(id:string,input:ModelPreferenceUpdate) {
    await this.ready;const row=this.current(id);conflict(row.revision,input.expectedRevision);
    if(input.sourceEnabled!==undefined&&typeof input.sourceEnabled!=='boolean'||input.models!==undefined&&(!Array.isArray(input.models)||!input.models.length||input.models.length>2000)||input.models===undefined&&input.sourceEnabled===undefined)throw new ModelAccessError('model_preferences_invalid','请选择需要修改的模型。',400);
    const next=structuredClone(this.preferences.get(id)??{}),seen=new Set<string>();
    for(const update of input.models??[]){
      const model=row.models.find(model=>model.id===update.id);
      if(!model||seen.has(update.id))throw new ModelAccessError('model_unavailable','模型目录已变化，请刷新后重试。',409);
      seen.add(update.id);const preference=next[model.id]??{enabled:false};
      if(update.enabled!==undefined){if(typeof update.enabled!=='boolean')throw new ModelAccessError('model_preferences_invalid','模型开关无效。',400);preference.enabled=update.enabled;}
      if(update.contextWindow!==undefined){
        const value=update.contextWindow,limit=modelContextLimit(model);
        if(value===null)delete preference.contextWindow;
        else {if(!Number.isSafeInteger(value)||value<1||value>10000000||limit!=null&&value>limit)throw new ModelAccessError('model_context_invalid','上下文必须为正整数，且不能超过可配置上限。',400);preference.contextWindow=value;}
      }
      if(update.preferredExecutor!==undefined){
        if(update.preferredExecutor===null)delete preference.preferredExecutor;
        else {this.validateExecutorCompatibility(row,update.preferredExecutor);preference.preferredExecutor=update.preferredExecutor;}
      }
      Object.defineProperty(next,model.id,{value:preference,enumerable:true,writable:true,configurable:true});
    }
    const previous=this.preferences.get(id),revision=row.revision,sourceEnabled=row.sourceEnabled;this.preferences.set(id,next);
    if(input.sourceEnabled!==undefined)row.sourceEnabled=input.sourceEnabled;
    const saving=this.changed(row),writtenRevision=row.revision;
    try{return await saving;}catch(error){if(row.revision===writtenRevision&&this.preferences.get(id)===next){if(previous)this.preferences.set(id,previous);else this.preferences.delete(id);row.revision=revision;row.sourceEnabled=sourceEnabled;}throw error;}
  }
  catalog() {
    if (this.storageError) throw this.storageError;
    const models: CatalogModel[] = [];
    for (const stored of this.rows.values()) {
      if (stored.sourceEnabled === false) continue;
      const row = this.view(stored);
      for (const model of row.models) {
        models.push({
          ...structuredClone(model),
          id: `${row.id}::${model.id}`,
          accountId: row.id,
          accountIdentity: row.identity,
          provider: row.provider,
          accountLabel: row.accountLabel || row.label,
          modelId: model.id,
          accountRevision: row.revision,
          available: row.enabled && row.status === 'ready' && model.enabled !== false,
          observedAt: row.observedAt,
          ...(row.sharing ? { sharing: structuredClone(row.sharing) } : {}),
          ...(row.inference ? { inference: row.inference } : {}),
          ...(row.presentation ? { presentation: structuredClone(row.presentation) } : {}),
          ...(row.executorCompatibility ? { executorCompatibility: structuredClone(row.executorCompatibility) } : {}),
          ...((model.preferredExecutor ?? row.preferredExecutor) ? { preferredExecutor: model.preferredExecutor ?? row.preferredExecutor } : {}),
          ...(model.preferredExecutor ? { modelPreferredExecutor: model.preferredExecutor } : {}),
          ...(row.preferredExecutor ? { providerPreferredExecutor: row.preferredExecutor } : {}),
        });
      }
    }
    return { models };
  }
  private async encryptionKey() {
    if (this.key) return this.key; if(this.keyLoading)return this.keyLoading;
    this.keyLoading=(async()=>{
      await this.privateRoot(); const filename = join(this.options.root, 'reasoning.key');
      try { await writeFile(filename, randomBytes(32), { flag: 'wx', mode: 0o600 }); } catch (error) { if (object(error).code !== 'EEXIST') throw error; }
      const info = await lstat(filename); if (!info.isFile() || info.isSymbolicLink() || info.nlink !== 1) throw new ModelAccessError('model_storage_unsafe', '模型恢复密钥来源不安全。');
      this.key = await readFile(filename); if (this.key.length !== 32) throw new ModelAccessError('model_storage_unavailable', '模型恢复密钥不可用。'); return this.key;
    })().finally(()=>{this.keyLoading=undefined;});return this.keyLoading;
  }
  private opaque(key: Buffer, namespace: string): OpaqueReasoning {
    return {
      encode(value) { const nonce = randomBytes(12), cipher = createCipheriv('aes-256-gcm', key, nonce); cipher.setAAD(Buffer.from(namespace)); const data = Buffer.concat([cipher.update(JSON.stringify(value)), cipher.final()]); return 'buildr-v1.' + Buffer.concat([nonce, cipher.getAuthTag(), data]).toString('base64url'); },
      decode(value) { try { if (!value.startsWith('buildr-v1.')) throw new Error('foreign'); const data = Buffer.from(value.slice(10), 'base64url'); const decipher = createDecipheriv('aes-256-gcm', key, data.subarray(0,12)); decipher.setAAD(Buffer.from(namespace)); decipher.setAuthTag(data.subarray(12,28)); return object(JSON.parse(Buffer.concat([decipher.update(data.subarray(28)), decipher.final()]).toString('utf8'))); } catch { throw new ModelAccessError('model_reasoning_binding_mismatch', '推理恢复信息不属于当前模型来源，请使用新的执行上下文。', 400); } },
    };
  }
  private start(): Promise<string> {
    if (this.origin) return Promise.resolve(this.origin); if (this.starting) return this.starting;
    this.starting = (async () => { const server = createServer((req,res) => { void this.handle(req,res); }); this.server = server; server.requestTimeout = 30_000; server.headersTimeout = 15_000; server.keepAliveTimeout = 5_000; server.listen(0,'127.0.0.1'); await once(server,'listening'); const address = server.address(); if (!address || typeof address === 'string') throw new Error('model_gateway_listen_failed'); return this.origin = `http://127.0.0.1:${address.port}`; })().finally(() => { this.starting = undefined; });
    return this.starting;
  }
  resolveModelAlias(accountId: string, modelId: string) {
    const account = this.current(accountId);
    if (account.models.some(model => model.id === modelId)) return modelId;
    return this.providers.get(account.provider)?.modelAlias?.(modelId) ?? modelId;
  }
  resolveLegacyModelVariant(accountId: string, modelId: string) {
    const account = this.current(accountId);
    if (account.models.some(model => model.id === modelId)) return undefined;
    return this.providers.get(account.provider)?.legacyModelVariant?.(modelId);
  }
  async createLease(input: ModelLeaseInput, timings?: TurnTimings, record?: (value: unknown) => void): Promise<ModelGatewayLease> {
    // Internal observation, never a wire field on a caller-supplied lease.
    const usage = record && { run: input.runId, record };
    const sample = timings && { run: input.runId, start: performance.now(), timings };
    await this.ready; const account = this.current(input.accountId);
    if(account.sourceEnabled===false)throw new ModelAccessError('model_source_disabled','所选模型来源已停用，请重新启用或选择其他来源。');
    conflict(account.revision,input.expectedRevision);
    if(input.expectedIdentity!==undefined&&input.expectedIdentity!==account.identity) throw new ModelAccessError('model_account_identity_changed','套餐登录来源已变化，请建立新的执行上下文。');
    if (!account.enabled || account.status !== 'ready') throw new ModelAccessError('model_account_unavailable', '所选模型套餐当前不可用。');
    const provider = this.providers.get(account.provider);
    if (provider?.inference === 'none') {
      throw new ModelAccessError('model_source_inference_unavailable', '此模型来源仅支持原生直通执行器，不提供网关推理。');
    }
    if (!input.agentId || !input.conversationId || !input.runId) throw new ModelAccessError('model_binding_invalid','模型绑定缺少准确执行身份。',400);
    if (provider?.sharing?.kind === 'executor-exclusive' && !provider.sharing.executors.includes(input.agentId)) {
      throw new ModelAccessError('model_source_executor_incompatible', provider.sharing.reason);
    }
    const executor = this.executorDescriptors().find(item => item.id === input.agentId);
    if (executor) {
      const compatibility = sourceCompatibility(executor, { provider: account.provider, sharing: provider?.sharing, inference: provider?.inference });
      if (!compatibility.compatible) {
        throw new ModelAccessError(compatibility.reasonCode ?? 'model_source_executor_incompatible', compatibility.reason ?? '当前执行器不支持所选模型来源。');
      }
    }
    const offerings = this.view(account).models;
    const model = offerings.find(model => model.id === this.resolveModelAlias(input.accountId, input.modelId));
    if(model?.enabled===false)throw new ModelAccessError('model_disabled','所选模型已停用，请重新选择。');
    if (!model) throw new ModelAccessError('model_unavailable', '所选模型不在账号当前目录中。');
    const offering = selectedOffering(model,input.serviceTier);
    const quotaFailure = modelQuotaFailure(account, offering, Date.parse(this.now)); if (quotaFailure) throw quotaFailure;
    const configuration = input.leaseConfiguration ?? modelConfiguration(model, input.serviceTier);
    if (input.leaseConfiguration !== undefined && !compatibleLeaseConfigurations(model, input.serviceTier).includes(configuration))
      throw new ModelAccessError('model_binding_mismatch','模型档位与原会话能力不兼容。',409);
    const catalog = input.turnModel && input.textOnly && input.conversationId.startsWith('restricted:') &&
      executor?.runtimeTraits?.restrictedTurnModel ? restrictedCatalog(offerings, offering) : undefined;
    const identity = catalog
      ? modelLeaseIdentity(account.id,account.identity,'',input.conversationId,input.agentId,'restricted-turn')
      : modelLeaseIdentity(account.id,account.identity,input.modelId,input.conversationId,input.agentId,input.textOnly ? 'text-only:'+configuration : configuration);
    const existing = this.leasesByIdentity.get(identity);
    if (existing) {
      if (catalog) {
        // The pool serializes turns. The previous stream may still be draining
        // after turn/completed, so each request snapshots its route and run.
        existing.input.modelId = input.modelId;
        existing.view.model = catalog.route;
        existing.view.turnCatalog = catalog.turnCatalog;
      }
      this.updateRun(identity,input.runId);
      existing.sample = sample;
      existing.usage = usage;
      existing.input.promptCacheKey = input.promptCacheKey;
      existing.input.reasoningEffort = input.reasoningEffort;
      existing.input.serviceTier = input.serviceTier;
      existing.view.offering = structuredClone(offering);
      return structuredClone(existing.view);
    }
    const baseUrl = await this.start(), token = randomBytes(32).toString('base64url'); await this.encryptionKey();
    const view: ModelGatewayLease = { identity, baseUrl: baseUrl + '/v1', apiKey: token, model: catalog?.route ?? `buildr-${identity.slice(0,32)}`, turnCatalog: catalog?.turnCatalog, offering: structuredClone(offering), accountId: account.id, accountLabel: account.accountLabel || account.label, provider: account.provider };
    const lease: LeaseRecord = { sample, usage, view, input: { ...input, expectedIdentity: account.identity }, tokenHash: digest(token), requests: new Map() }; this.leasesByToken.set(lease.tokenHash,lease); this.leasesByIdentity.set(identity,lease); return structuredClone(view);
  }
  async generate(input: GenerationInput): Promise<string> {
    input.signal.throwIfAborted();
    const timings: TurnTimings = {};
    const lease = await this.createLease(input, input.onUsage ? timings : undefined);
    try {
      input.signal.throwIfAborted();
      const efforts = lease.offering.reasoningEfforts;
      const ranks: Record<string, number> = {off:0,none:0,disabled:0,minimal:1,low:2,medium:3,high:4,xhigh:5,max:6,ultra:7,persistent:8};
      if (input.reasoningEffort !== undefined && !efforts?.some(value => value.id === input.reasoningEffort)) {
        throw new ModelAccessError('model_reasoning_effort_invalid', '所选推理强度不适用于当前模型与服务档位，请重新选择。', 400);
      }
      const effort = input.reasoningEffort ?? (efforts?.length && efforts.every(value => ranks[value.id] !== undefined)
        ? [...efforts].sort((a,b) => ranks[a.id]! - ranks[b.id]!)[0]?.id : undefined);
      const images = input.imageDataUrls ?? (input.imageDataUrl === undefined ? [] : [input.imageDataUrl]);
      if (!Array.isArray(images) || images.length > 20 || images.reduce((sum,url)=>sum+(typeof url === 'string' ? url.length : 0),0)> 32 * 1024 * 1024 || (input.imageDataUrls && input.imageDataUrl !== undefined) ||
          images.some(image => !lease.offering.images || typeof image !== 'string' || image.length > 5592450 ||
            !/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/]+={0,2}$/.test(image))) {
        throw new ModelAccessError('model_image_invalid', '请检查图片格式或改用支持图片的模型。', 400);
      }
      const content = images.length ? [{type:'text',text:input.prompt}, ...images.map(url => ({type:'image_url',image_url:{url}}))] : input.prompt;
      const response = await fetch(lease.baseUrl + '/chat/completions', {
        method: 'POST', signal: input.signal,
        headers: {'Content-Type':'application/json',Authorization:'Bearer ' + lease.apiKey},
        body: JSON.stringify({model:lease.model,stream:false,messages:[{role:'user',content}],tools:[],
          max_tokens: Math.min(4096, lease.offering.maxOutputTokens ?? 4096), ...(effort ? {reasoning_effort:effort} : {})}),
      });
      if (!response.ok) { await response.body?.cancel(); throw generationFailure(response.status, response.headers.get('x-buildr-model-failure')); }
      if (!response.body) throw new ModelAccessError('model_response_empty','模型返回空响应。',502);
      const reader=response.body.getReader(); const chunks: Uint8Array[]=[]; let size=0;
      try { while(true){ input.signal.throwIfAborted(); const part=await reader.read(); if(part.done)break;size+=part.value.length;
        if(size>2*1024*1024)throw new ModelAccessError('model_response_too_large','模型结果超过本次限制。',502); chunks.push(part.value); }
      } finally { await reader.cancel().catch(()=>{}); reader.releaseLock(); }
      input.signal.throwIfAborted();
      const result = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      const message = result?.choices?.[0]?.message;
      if (result?.choices?.length !== 1 || message?.tool_calls?.length || message?.function_call || result.choices[0].finish_reason === 'length' || typeof message?.content !== 'string' || !message.content.trim()) {
        throw new ModelAccessError('model_generation_output_invalid','模型未返回完整的纯文本结果。',502);
      }
      const tokens=result.usage?.prompt_tokens, output=result.usage?.completion_tokens, cached=result.usage?.prompt_tokens_details?.cached_tokens;
      try { input.onUsage?.({timings,input:Number.isSafeInteger(tokens)&&tokens>0?tokens:undefined,
        output:Number.isSafeInteger(output)&&output>=0?output:undefined,
        cached:Number.isSafeInteger(cached)&&cached>=0&&cached<=tokens?cached:undefined}); } catch { /* telemetry cannot invalidate an answer */ }
      return message.content;
    } finally { this.release(lease.identity); }
  }
  hasActiveRequests(identity:string):boolean{return (this.leasesByIdentity.get(identity)?.requests.size??0)>0;}
  stopRun(conversationId:string,runId:string):void {
    for(const lease of this.leasesByIdentity.values())if(lease.input.conversationId===conversationId){
      if(lease.input.runId===runId)lease.cancelledRun=runId;
      for(const [request,owner] of lease.requests)if(owner===runId)request.abort();
    }
  }
  streamFailure(conversationId:string,runId:string):string|undefined {
    return [...this.leasesByIdentity.values()].find(lease=>lease.input.conversationId===conversationId&&lease.streamFailure?.runId===runId)?.streamFailure?.message;
  }
  release(identity: string) { const lease = this.leasesByIdentity.get(identity); if (!lease) return; this.leasesByIdentity.delete(identity); this.leasesByToken.delete(lease.tokenHash); for (const request of lease.requests.keys()) request.abort(); }
  /** Explicit native-fork bridge, never a gateway route or a credential export. */
  async rebindReasoning(from: string, to: string, value: string): Promise<string> {
    await this.ready;
    const key = await this.encryptionKey();
    const source = this.leasesByIdentity.get(from), target = this.leasesByIdentity.get(to);
    if (!source || !target) throw new ModelAccessError('model_binding_missing', '分叉模型绑定已失效。');
    const a = source.input, b = target.input, account = this.current(a.accountId);
    if (a.accountId !== b.accountId || a.expectedIdentity !== b.expectedIdentity || account.identity !== a.expectedIdentity ||
        !account.enabled || account.status !== 'ready' || account.sourceEnabled === false ||
        a.modelId !== b.modelId || a.agentId !== b.agentId ||
        modelConfiguration(source.view.offering,a.serviceTier) !== modelConfiguration(target.view.offering,b.serviceTier))
      throw new ModelAccessError('model_reasoning_binding_mismatch', '分叉只能恢复相同账号、模型和执行器的推理信息。', 400);
    return this.opaque(key, to).encode(this.opaque(key, from).decode(value));
  }
  updateRun(identity:string,runId:string) { const lease=this.leasesByIdentity.get(identity); if(!lease||!runId) throw new ModelAccessError('model_binding_missing','本次模型绑定已失效。'); if(lease.input.runId!==runId){delete lease.cancelledRun;delete lease.streamFailure;}lease.input.runId=runId; }
  private async body(req: IncomingMessage): Promise<ProtocolJson> { const chunks: Buffer[] = []; let size = 0; for await (const chunk of req) { const value = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk); size += value.length; if (size > 64 * 1024 * 1024) throw new ModelAccessError('model_request_too_large','模型输入超过本机限制。',413); chunks.push(value); } try { const value: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8')); if (value === null || typeof value !== 'object' || Array.isArray(value)) throw new Error('object'); return value as ProtocolJson; } catch { throw new ModelAccessError('model_request_invalid','模型请求不是有效 JSON 对象。',400); } }
  private json(res: ServerResponse, status: number, value: unknown) { res.writeHead(status, {'Content-Type':'application/json','Cache-Control':'no-store'}); res.end(JSON.stringify(value)); }
  private async handle(req: IncomingMessage,res: ServerResponse) {
    const arrived = performance.now();
    const controller = new AbortController(),upstreamController=new AbortController(); let lease: LeaseRecord | undefined;
    let phase = 'request', requestId: string | undefined, upstreamHttpStatus: number | undefined;
    let diagnostic: Record<string, unknown> | undefined;
    const reportFailure = (error: unknown, failurePhase = phase) => {
      if (!diagnostic || controller.signal.aborted) return;
      this.options.diagnostics?.({event:'model-request-failed', ...diagnostic, requestId, phase:failurePhase, upstreamHttpStatus,
        httpStatus:error instanceof ModelAccessError ? error.status : undefined, code:modelFailure(error).code});
    };
    req.once('aborted',()=>controller.abort()); res.once('close',()=>{ if (!res.writableEnded) controller.abort(); });
    try {
      if (this.closed || !this.origin || req.headers.host !== new URL(this.origin).host || req.headers.origin) throw new ModelAccessError('model_gateway_forbidden','模型入口只接受已授权本机调用。',403);
      const auth = req.headers.authorization, apiKey=req.headers['x-api-key'];
      const token=auth?.startsWith('Bearer ')?auth.slice(7):typeof apiKey==='string'?apiKey:undefined;
      if(!token || (typeof apiKey==='string'&&auth?.startsWith('Bearer ')&&apiKey!==token)) throw new ModelAccessError('model_gateway_unauthorized','模型调用缺少准确本机认证。',401);
      lease = this.leasesByToken.get(digest(token)); if (!lease) throw new ModelAccessError('model_gateway_unauthorized','模型调用的本机凭据已失效。',401);
      const account = this.current(lease.input.accountId); if (!account.enabled) throw new ModelAccessError('model_account_unavailable','所选套餐已断开。');
      if(account.identity!==lease.input.expectedIdentity)throw new ModelAccessError('model_account_identity_changed','供应商登录来源已变化，原调用不可改用新身份。',409);
      const pathname = new URL(req.url ?? '/',this.origin).pathname;
      if (req.method === 'GET' && (pathname === '/v1/models' || pathname === '/models')) { this.json(res,200,{object:'list',data:[{id:lease.view.model,object:'model',owned_by:account.provider}]}); return; }
      const protocols: Record<string,ModelProtocol> = {'/v1/responses':'responses','/v1/chat/completions':'chat-completions','/v1/messages':'anthropic-messages'};
      const protocol = protocols[pathname]; if (req.method !== 'POST' || !protocol) throw new ModelAccessError('model_route_missing','模型接口不存在。',404);
      const binding={...lease.input}, offering=lease.view.offering, route=lease.view.model;
      const body = await this.body(req); if (body.model !== route) throw new ModelAccessError('model_binding_mismatch','本机凭据不允许调用所请求的模型。',403);
      if(binding.runId!==lease.input.runId || lease.cancelledRun===binding.runId)throw new ModelAccessError('model_run_stopped','本轮已停止，不再发出模型请求。',409);
      lease.requests.set(controller,binding.runId);
      // Consume at most one sample. A late stream retains its original target.
      const sample = lease.sample?.run === binding.runId ? lease.sample : undefined;
      const usage = lease.usage?.run === binding.runId ? lease.usage : undefined;
      const completed = binding.textOnly && sample ? observeStream(sample.timings) : undefined;
      const timings = sample?.sampled ? undefined : sample?.timings;
      if (sample && !sample.sampled) {
        sample.sampled = true;
        sample.timings.gatewayArrivalMs = Math.round(arrived - sample.start);
      }
      const runtime = await this.runtime(account.id), opaque = this.opaque(await this.encryptionKey(),lease.view.identity);
      const upstreamProtocol = runtime.protocolForModel?.(binding.modelId) ?? runtime.protocol;
      if (upstreamProtocol === 'gemini') opaque.toolSignatures = lease.toolSignatures ??= new Map();
      controller.signal.throwIfAborted();
      const quotaFailure = modelQuotaFailure(account, offering, Date.parse(this.now)); if (quotaFailure) throw quotaFailure;
      requestId = randomUUID();
      diagnostic = {provider:account.provider,conversationId:binding.conversationId,runId:binding.runId};
      phase = 'request-translation';
      const translated = translateRequest(body,protocol,upstreamProtocol,opaque); translated.model = binding.modelId;
      if (binding.textOnly) {
        if (protocol !== 'responses' || upstreamProtocol !== 'responses') throw new ModelAccessError('model_restricted_protocol','受限会话协议不匹配。',409);
        withoutTools(translated);
      }
      // Capability ceiling only: leave native output defaults and context budgeting intact.
      const limit=offering.maxOutputTokens;
      if(limit)for(const key of ['max_tokens','max_completion_tokens','max_output_tokens'])if(typeof translated[key]==='number'&&translated[key]>limit)translated[key]=limit;
      delete translated.service_tier;if(binding.serviceTier)translated.service_tier=binding.serviceTier;
      if (upstreamProtocol === 'chat-completions' && Array.isArray(translated.messages)) {
        diagnostic.toolResultCount = translated.messages.filter(message => object(message).role === 'tool').length;
      }
      phase = 'provider-request';
      const sent = performance.now();
      if (timings) timings.gatewayReadyMs = Math.round(sent - arrived);
      const signal = AbortSignal.any([controller.signal, upstreamController.signal]);
      const send = () => {
        const current = this.current(account.id);
        if (!current.enabled || current.identity !== binding.expectedIdentity || lease?.input.runId !== binding.runId ||
            lease.cancelledRun === binding.runId || this.leasesByToken.get(lease.tokenHash) !== lease)
          throw new ModelAccessError('model_run_stopped','原请求已失效。',409);
        return runtime.infer({body:translated,modelId:binding.modelId,providerIdentity:binding.expectedIdentity,reasoningEffort:binding.reasoningEffort,signal,context:{accountId:account.id,agentId:binding.agentId,conversationId:binding.conversationId,runId:binding.runId,requestId:requestId!,...(binding.promptCacheKey ? {promptCacheKey:binding.promptCacheKey} : {})}});
      };
      const upstream = binding.textOnly
        ? await this.recoverRestricted(JSON.stringify([account.id, binding.expectedIdentity, binding.modelId, binding.serviceTier]),
          signal, send, (reason, attempt, durationMs, retry, pendingHeaders, advisedMs) => this.options.diagnostics?.({
            event:'restricted-rate-limit', ...diagnostic, requestId, reason, attempt, durationMs, pendingHeaders, advisedMs,
            upstreamHttpStatus:429, status:retry ? 'retry' : 'stop',
          }))
        : await send();
      // Some adapters return headers, others aggregate a complete response.
      if (timings) timings.providerReturnMs = Math.round(performance.now() - sent);
      upstreamHttpStatus = upstream.status;
      phase = 'provider-response';
      if (!upstream.ok) {
        // Read only a bounded JSON error, never expose an arbitrary upstream body.
        let size = 0, body = ''; const reader = upstream.body?.getReader(), decoder = new TextDecoder();
        try { if (reader) for (;;) { const part = await reader.read(); if (part.done) { body += decoder.decode(); break; } size += part.value.length; if (size > 8192) break; body += decoder.decode(part.value, {stream:true}); } }
        finally { await reader?.cancel().catch(()=>{}); reader?.releaseLock(); }
        let detail: unknown; try { if (size <= 8192) detail = object(JSON.parse(body)).error; } catch { /* Non-JSON error bodies stay private. */ }
        throw upstreamFailure(detail, upstream.status);
      }
      const source = binding.textOnly ? restrictedResponse(upstream, this.providers.get(account.provider)?.transportMetadata,
        {
          rejected: (eventType, reason, durationMs) => this.options.diagnostics?.({
            event: 'restricted-stream-rejected', ...diagnostic, requestId, eventType, reason, durationMs,
          }),
          firstText() { if (timings) timings.providerFirstTextMs ??= Math.round(performance.now() - sent); },
          completed(tokens) {
            completed?.();
            if (timings) timings.gatewayMs ??= Math.round(performance.now() - arrived);
            usage?.record(tokens);
          },
        }) : upstream;
      const guarded = guardToolArgumentStream(source, upstreamProtocol, error => {
        if (binding.textOnly) reportFailure(error, 'restricted-stream');
        lease!.streamFailure = { ...modelFailure(error), runId: binding.runId };
        upstreamController.abort();
      });
      phase = 'response-translation';
      const response = await translateResponse(guarded,upstreamProtocol,protocol,{reportCache:typeof (binding as GenerationInput).onUsage==='function',model:route,stream:body.stream===true,request:body,opaque,signal:controller.signal,onStreamError:error=>reportFailure(error,'response-stream')});
      if (!response.body) throw new ModelAccessError('model_response_empty','模型服务返回空响应。',502);
      res.writeHead(response.status,{'Content-Type':response.headers.get('content-type') || 'application/json','Cache-Control':'no-store'});
      const reader = response.body.getReader();
      // A translated upstream may have no SSE pings during a long reasoning
      // pause. Keep Anthropic Messages SSE consumers alive without buffering model content.
      let frameTail='',betweenFrames=true;
      const heartbeat=protocol==='anthropic-messages'&&body.stream===true&&binding.sseKeepalive!==false&&response.headers.get('content-type')?.includes('text/event-stream')
        ?setInterval(()=>{if(betweenFrames&&!controller.signal.aborted&&!res.destroyed&&!res.writableEnded&&!res.writableNeedDrain)res.write('event: ping\ndata: {"type":"ping"}\n\n');},10000):undefined;
      heartbeat?.unref();
      try { while (!controller.signal.aborted) {
        const chunk = await reader.read();
        if (chunk.done) {
          if (timings && !binding.textOnly && !controller.signal.aborted) timings.gatewayMs = Math.round(performance.now() - arrived);
          break;
        }
        // HTTP chunks can end inside a JSON token. A ping is safe only after
        // an SSE frame delimiter; keep only the bounded byte suffix.
        frameTail=(frameTail+Buffer.from(chunk.value.subarray(-4)).toString('latin1')).slice(-4);
        betweenFrames=frameTail.endsWith('\n\n')||frameTail.endsWith('\r\n\r\n');
        if (!res.write(chunk.value)) await once(res,'drain',{signal:controller.signal});
      } }
      finally { clearInterval(heartbeat);if (controller.signal.aborted) await reader.cancel().catch(()=>{}); if (!res.destroyed && !res.writableEnded) res.end(); reader.releaseLock(); }
    } catch (error) {
      reportFailure(error);
      if (!res.headersSent && !res.destroyed && error instanceof ModelAccessError && error.code === 'model_quota_exhausted')
        res.setHeader('x-buildr-model-failure', error.code);
      if (!res.headersSent && !res.destroyed) { this.json(res,error instanceof ModelAccessError ? error.status : 502,{error:modelFailure(error)}); }
      else if (!res.destroyed) res.destroy();
    } finally {
      lease?.requests.delete(controller);
      if (lease && this.metadataReadOnly) void this.releaseIdleRuntime(lease.input.accountId).catch(() => {});
    }
  }
  activity() {
    if(this.metadataReadOnly)for(const lease of [...this.leasesByIdentity.values()]){
      try{const account=this.current(lease.input.accountId);if(!account.enabled||account.identity!==lease.input.expectedIdentity)this.release(lease.view.identity);}catch{this.release(lease.view.identity);}
    }
    const requests=[...this.leasesByIdentity.values()].reduce((count,lease)=>count+lease.requests.size,0);
    const logins=this.metadataReadOnly ? 0 : [...this.rows.values()].filter(row=>['initializing','waiting-browser','checking'].includes(row.loginAttempt?.state??'')).length;
    return [{kind:'model-request',count:requests},{kind:'model-login',count:logins},{kind:'model-check',count:this.checks.size},{kind:'model-write',count:this.pendingWrites}].filter(value=>value.count>0);
  }
  freezeMetadata(value = true) {
    const wasReadOnly=this.metadataReadOnly;this.metadataReadOnly=value;
    if(wasReadOnly&&!value){
      try{this.rows.clear();this.preferences.clear();this.storedDigest=undefined;this.load();}
      catch{this.storageError=new ModelAccessError('model_storage_unavailable','配置维护恢复后账号资料未能核对，原数据已保留。',409);}
    }
  }
  async close() { if (this.closed) return; this.closed = true; this.lifetime.abort(); await this.ready.catch(()=>{}); for (const identity of [...this.leasesByIdentity.keys()]) this.release(identity); this.urls.clear(); await Promise.allSettled([...this.activePreparations]); await Promise.allSettled([...[...this.runtimes.values()].map(async pending => { await (await pending).close(); }), ...this.runtimeClosures.values()]); this.runtimes.clear(); if (this.server) { this.server.closeAllConnections(); await new Promise<void>(resolve => this.server!.close(()=>resolve())); } await this.writeChain; }
}

export function createModelAccess(options: ModelAccessOptions) {
  const application = new ModelAccessApplication(options);
  return {
    resolveModelAlias: (accountId: string, modelId: string) => application.resolveModelAlias(accountId, modelId),
    resolveLegacyModelVariant: (accountId: string, modelId: string) => application.resolveLegacyModelVariant(accountId, modelId),
    ensureLinked: () => application.ensureLinked(), invalidate: (id:string,input?:{abortActive?:boolean}) => application.invalidate(id,input), clearAuthentication: (id: string) => application.clearAuthentication(id),
    accounts: {
      list: (input?:{includeDisabled?:boolean}) => application.list(input),
      read: (id: string) => application.read(id),
      snapshot: (id:string) => application.read(id),
      preferences:(id:string,input:ModelPreferenceUpdate)=>application.updatePreferences(id,input),
      setExecutorPreference:(id:string,input:{expectedRevision:string;connectionId:string|null})=>application.setExecutorPreference(id,input),
      defaults:()=>application.defaults(),
      saveDefaultModel:(input:{defaultModel:ModelDefaultPreference|null})=>application.saveDefaultModel(input),
      add: (input: ModelAccountAddInput) => application.add(input),
      openSettings: (id:string,input:{expectedRevision:string})=>application.openSettings(id,input),
      readGatewayQuota:(id:string,input:{expectedRevision:string})=>application.readGatewayQuota(id,input),
      configure: (id:string,input:{expectedRevision:string;apiKey:string}) => application.configure(id,input),
      configureCustom: (id:string,input:CustomProviderConfigureInput) => application.configureCustom(id,input),
      discoverCustom: (input:CustomProviderDiscoveryInput) => application.discoverCustom(input),
      testCustom: (input:CustomProviderDiscoveryInput) => application.testCustom(input),
      probeMagpie: (input?:{url?:string}) => application.probeMagpie(input),
      magpiePrepareStatus: () => application.magpiePrepareStatus(),
      login: (id:string,input:{expectedRevision:string}) => application.login(id,input),
      attempt: (id:string,attemptId:string) => application.attempt(id,attemptId),
      cancelLogin: (id:string,attemptId:string,input:{expectedRevision:string}) => application.cancelLogin(id,attemptId,input),
      check: (id:string,input:{expectedRevision?:string}={}) => application.check(id,input),
      disconnect: (id:string,input:{expectedRevision:string}) => application.disconnect(id,input),
      remove: (id:string,input:{expectedRevision:string}) => application.remove(id,input),
    },
    catalog: { list: () => application.catalog() },
    activity: () => application.activity(),
    freezeMetadata: (value = true) => application.freezeMetadata(value),
    generate: (input: GenerationInput) => application.generate(input),
    leases: { rebindReasoning:(from:string,to:string,value:string)=>application.rebindReasoning(from,to,value), stopRun:(conversationId:string,runId:string)=>application.stopRun(conversationId,runId), streamFailure:(conversationId:string,runId:string)=>application.streamFailure(conversationId,runId), hasActiveRequests:(identity:string)=>application.hasActiveRequests(identity), create: (input:ModelLeaseInput, timings?:TurnTimings, record?:(value:unknown)=>void) => application.createLease(input,timings,record), release: (identity:string) => application.release(identity), updateRun:(identity:string,runId:string)=>application.updateRun(identity,runId) },
    releaseIdleRuntimes: () => application.releaseIdleRuntimes(),
    close: () => application.close(),
  };
}
export type ModelAccess = ReturnType<typeof createModelAccess>;

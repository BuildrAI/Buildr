import { executionLog } from '../storage/execution-log.ts';
import { ExecutorStorage } from './executor-storage.ts';
import { coreInteractionPolicy, composeInteractionPolicy, defaultSystemPrompt, interactionPolicy } from '../domain/interaction-policy.ts';
import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { AgentExecutor, AgentRuntime, ConnectionModelPolicyView, ConnectionSendGate, ConnectionView, ExecutorBinding, ExecutorDescriptor, ExecutorNativeSource, LoginObservation, ModelGatewayConfiguration } from '../contracts.ts';
import { expected, fail, nonempty, safeDiagnostic } from '../domain/agent-state.ts';
import type { StoredConnection } from '../domain/agent-state.ts';
import type { ConversationRepository } from '../persistence/conversation-repository.ts';

function projectModelPolicy(policy?: ExecutorDescriptor['modelPolicy']): ConnectionModelPolicyView | undefined {
  if (!policy) return undefined;
  return {
    account: policy.account,
    ...(policy.gateway ? { gateway: { protocol: policy.gateway.protocol } } : {}),
    ...(policy.native ? {
      native: {
        sourceProviders: [...policy.native.sourceProviders],
        ...(policy.native.exclusive !== undefined ? { exclusive: policy.native.exclusive } : {}),
        binding: policy.native.binding,
        ...(policy.native.defaultSourceAccountId ? { defaultSourceAccountId: policy.native.defaultSourceAccountId } : {}),
        ...(policy.native.platformLogin ? { platformLogin: typeof policy.native.platformLogin === 'string' ? policy.native.platformLogin : policy.native.platformLogin.mode } : {}),
      },
    } : {}),
  };
}

export class ConnectionApplication {
  private readonly storage: ExecutorStorage;
  private metadataReadOnly = false;
  freezeMetadata(value = true): void { this.metadataReadOnly = value; }
  private readonly executors: Map<string, AgentExecutor>;
  private readonly gatewayRuntimes = new Map<string, Promise<AgentRuntime>>();
  private readonly probeRuntimes = new Set<string>();
  private readonly probeReleases = new Map<string, Promise<void>>();
  hasAccountRuntime(id: string): boolean { return this.runtimes.has(id); }
  async releaseAccountProbes(): Promise<void> {
    await Promise.allSettled([...this.probeRuntimes].map(async id => {
      const pending = this.runtimes.get(id);
      if (['initializing', 'waiting-browser', 'checking'].includes(this.stored(id).view.loginAttempt?.state ?? '')) return;
      if (!pending || this.opening.has(id) || this.programUses.get(id) || this.programChanges.has(id) || this.checking.has(id) || this.closing) return;
      const runtime = await pending;
      if (!this.probeRuntimes.has(id) || this.runtimes.get(id) !== pending || this.programUses.get(id) || this.programChanges.has(id) || this.checking.has(id) || this.closing || this.probeReleases.has(id)) return;
      const release = Promise.resolve().then(() => runtime.close()).then(() => {
        if (this.runtimes.get(id) === pending) this.runtimes.delete(id);
      }).catch(() => {
        this.programRecovery.set(id, [runtime]);
      }).finally(() => {
        this.probeRuntimes.delete(id);
        this.probeReleases.delete(id);
      });
      this.probeReleases.set(id, release);
      await release;
    }));
  }
  private readonly runtimes = new Map<string, Promise<AgentRuntime>>();
  private readonly loginUrls = new Map<string, { attemptId: string; url: string }>();
  private readonly loginTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly checking = new Map<string, Promise<ConnectionView>>();
  private readonly opening = new Map<string, AbortController>();
  private readonly lifecycles = new Map<string, number>();
  private readonly modelEpochs = new Map<string, number>();
  private closing = false;
  private readonly programChanges = new Set<string>();
  private readonly accountChangesInFlight = new Set<string>();
  private readonly gatewayReleases = new Map<AgentRuntime,Promise<void>>();
  private readonly programRecovery = new Map<string, AgentRuntime[]>();
  private readonly programUses = new Map<string, number>();
  assertProgramAvailable(id: string): void {
    if (this.programRecovery.has(id)) fail('agent_program_recovery_unconfirmed', '程序退出未确认，已暂停该智能体；请重启智能体后台后重新检查。', 409);
    if (this.programChanges.has(id)) fail('agent_program_updating', '该智能体正在切换新版，请稍后重试；输入已保留。', 409);
  }
  async useProgram<T>(id: string, work: () => Promise<T>): Promise<T> {
    this.assertProgramAvailable(id); this.programUses.set(id, (this.programUses.get(id) ?? 0) + 1);
    let streaming = false, released = false;
    const release = () => { if (!released) { released = true; this.programUses.set(id, (this.programUses.get(id) ?? 1) - 1); } };
    try {
      const value = await work();
      if (value instanceof Response && value.body) {
        streaming = true; const reader = value.body.getReader();
        return new Response(new ReadableStream({
          async pull(controller) { try { const next = await reader.read(); if (next.done) { release(); controller.close(); } else controller.enqueue(next.value); } catch (error) { release(); controller.error(error); } },
          async cancel(reason) { try { await reader.cancel(reason); } finally { release(); } },
        }, {highWaterMark:0}), {status:value.status,statusText:value.statusText,headers:value.headers}) as T;
      }
      return value;
    } finally { if (!streaming) release(); }
  }
  acquireProgramChange(id: string): (() => void) | null {
    if (this.closing || this.metadataReadOnly) fail('agent_service_closing', '智能体后台正在切换，请稍后重试。', 503);
    if (this.programRecovery.has(id)) this.assertProgramAvailable(id);
    if (this.programChanges.has(id) || this.programUses.get(id) || this.probeReleases.has(id) || this.checking.has(id) || [...this.opening.keys()].some(key => key === id || key.startsWith(id + ':')) || ['initializing','waiting-browser','checking'].includes(this.get(id).loginAttempt?.state ?? '')) return null;
    this.programChanges.add(id);
    return () => this.programChanges.delete(id);
  }
  /** Called only while the upgrade owner holds the connection gate and proves all work released. */
  async replaceProgram(id: string, observed: ConnectionView, executable: string): Promise<ConnectionView> {
    if (!this.programChanges.has(id)) fail('agent_program_update_unowned', '程序切换缺少执行所有者。', 409);
    const original = this.stored(id);
    if (original.view.executable !== observed.executable || original.view.configPath !== observed.configPath || original.view.enabled !== observed.enabled) fail('agent_revision_conflict', '程序绑定已变化，请重新检查。', 409);
    const source = original.programSource ?? (typeof original.bindingData?.executable === 'string' ? original.bindingData.executable : original.view.executable && fs.realpathSync(original.view.executable));
    const configRoot = path.join(this.options.root, 'connections', id);
    const executor = this.executors.get(id)!;
    const open = (record: StoredConnection, selected: string, programSource?: string) => this.openExecutor(executor, {interaction: interactionPolicy, connectionId:id,configRoot,executable:selected,environment:this.options.environment,programSource,...(record.bindingIdentity ? {binding:{identity:record.bindingIdentity,data:record.bindingData,executable:record.view.executable,configRoot:record.view.configPath}} : {})});
    const owned = [...this.gatewayRuntimes].filter(([key]) => key.startsWith(id + ':'));
    const previous = this.runtimes.get(id);
    let oldReleased = false;
    let candidate: AgentRuntime | undefined;
    try {
      // There must not be two native writers of the same independent config.
      const oldRuntimes = await Promise.all([...(previous ? [previous] : []), ...owned.map(([,runtime]) => runtime)]);
      if (original.bindingIdentity && !original.bindingData && original.view.executable) {
        const native = oldRuntimes.find(runtime => runtime.bindingIdentity === original.bindingIdentity) ?? await open(original, original.view.executable, original.programSource);
        if (!oldRuntimes.includes(native)) oldRuntimes.push(native);
        original.bindingData = native.bindingData;
      }
      const closed = await Promise.allSettled(oldRuntimes.map(runtime => runtime.close()));
      const unreleased = oldRuntimes.filter((_, index) => closed[index].status === 'rejected');
      if (unreleased.length) {
        this.programRecovery.set(id, unreleased);
        fail('agent_program_recovery_unconfirmed', '旧程序退出未确认，未启动新版；请重启智能体后台后重新检查。', 409);
      }
      oldReleased = true;
      this.runtimes.delete(id);
      for (const [key] of owned) this.gatewayRuntimes.delete(key);
      candidate = await open(original, executable, source);
      const verification = executor.descriptor.runtimeTraits?.upgradeVerification;
      if (verification) {
        if(!candidate.verifyUpgrade)fail('agent_program_update_verification_failed',`${original.view.label} 缺少配套验证，保留原接入。`,409);
        if (verification === 'account-probe' && this.nativeAccountRoot(id, original) !== configRoot) {
          // The execution binding belongs to the connection. The authenticated
          // smoke check belongs to the separate model account.
          const accountProbe = await this.openExecutor(executor, {
            interaction: interactionPolicy, connectionId: id, configRoot, executable,
            environment: this.options.environment, nativeAccountConfigRoot: this.nativeAccountRoot(id, original),
          });
          try { await accountProbe.verifyUpgrade!(); }
          finally { await accountProbe.close(); }
        } else await candidate.verifyUpgrade();
      }
      if (original.bindingIdentity && candidate.bindingIdentity !== original.bindingIdentity) fail('agent_binding_changed', '新版未能延续原上下文身份，已保留旧程序。', 409);
      const current = this.stored(id);
      if (current.view.executable !== original.view.executable || current.bindingIdentity !== original.bindingIdentity || current.view.enabled !== original.view.enabled || current.view.configPath !== original.view.configPath) fail('agent_revision_conflict', '程序绑定已变化，未覆盖当前接入。', 409);
      current.programSource = source;
      current.view.executable = executable;
      current.view.configPath = configRoot;
      current.bindingIdentity = candidate.bindingIdentity; current.bindingData = candidate.bindingData;
      current.view.capabilities = candidate.capabilities; delete current.view.diagnostic;
      const result = this.save(current);
      this.runtimes.set(id, Promise.resolve(candidate)); candidate = undefined;
      return result;
    } catch (error) {
      if (candidate) {
        try { await candidate.close(); }
        catch {
          this.programRecovery.set(id, [candidate]);
          fail('agent_program_recovery_unconfirmed', '新版程序退出未确认，未重新启动旧程序；请重启智能体后台后重新检查。', 409);
        }
      }
      const current = this.stored(id);
      // A concurrent owner changing metadata is never rolled back.
      if (oldReleased && current.view.executable === original.view.executable && current.bindingIdentity === original.bindingIdentity && current.view.enabled && original.view.executable) {
        try { this.runtimes.set(id, Promise.resolve(await open(original, original.view.executable, original.programSource))); }
        catch { /* The old binding is preserved and can be opened again; never claim ready. */ }
      }
      throw error;
    }
  }


  private readonly options: {
    repository: ConversationRepository;
    root: string;
    profileId?: string;
    executors: AgentExecutor[];
    environment: Record<string, string>;
    /** Account-owned config for model-bound executions, separate from program bindings. */
    nativeAccountConfigRoots?: Record<string, string>;
    /** Compose externally visible facts whose login is owned by another source. */
    present?(view: ConnectionView): ConnectionView;
    hasObservedAccount?(id: string): boolean;
    observeAccount?(id: string): Promise<Pick<ConnectionView, 'status' | 'models' | 'diagnostic' | 'account'>> | undefined;
    onLoginChecked?(id: string, connection: ConnectionView): Promise<{ ready: boolean; diagnostic?: string } | undefined> | undefined;
    systemPrompt?(): import('../contracts.ts').HarnessSystemPrompt;
    generation: string;
    now(): string;
    changed(connection: ConnectionView): void;
  };
  constructor(options: ConnectionApplication['options']) {
    this.options = options;
    this.storage = new ExecutorStorage(options.root, { profileId: options.profileId });
    this.executors = new Map(options.executors.map(executor => {
      if (!/^[a-z][a-z0-9-]*$/.test(executor.descriptor.id)) fail('agent_provider_invalid', '执行者标识无效。');
      return [executor.descriptor.id, executor];
    }));
    if (this.executors.size !== options.executors.length) fail('agent_provider_duplicate', '执行者标识重复。');
  }

  currentSystemPrompt() { return this.options.systemPrompt?.(); }
  private async openExecutor(executor: AgentExecutor, options: import('../contracts.ts').ExecutorOpenOptions, version?: Pick<import('../contracts.ts').HarnessSystemPrompt,'revision'|'enabled'|'text'>): Promise<AgentRuntime> {
    const prompt = version ? {...defaultSystemPrompt,...version} : this.options.systemPrompt?.();
    const interaction = prompt ? composeInteractionPolicy(coreInteractionPolicy, prompt) : options.interaction;
    const runtime = this.storage.opened(await executor.open(this.storage.options(executor, {...options,interaction,diagnostics:executionLog(this.options.root,this.options.generation)})), executor, options.configRoot, options.nativeAccountConfigRoot);
    if (prompt) runtime.systemPrompt = {revision:prompt.revision,enabled:prompt.enabled,text:prompt.text,delivery:runtime.capabilities.systemPrompt?.append ? 'native' : 'unsupported'};
    return runtime;
  }

  private stored(id: string): StoredConnection {
    const executor = this.executors.get(id);
    if (!executor) fail('agent_provider_unavailable', '该执行者尚未装配。', 404);
    return this.options.repository.readConnection(id) ?? { view: {
      id, provider: id, label: executor.descriptor.label, revision: 'unconfigured', enabled: false,
      status: 'disconnected', models: [], capabilities: executor.descriptor.capabilities,
    } };
  }
  private save(record: StoredConnection): ConnectionView {
    // A retiring instance may observe its owned runtime, but shared metadata
    // belongs to the successor. Do not publish a stale runtime observation.
    if (this.metadataReadOnly) return this.get(record.view.id);
    const prior = record.view.revision === 'unconfigured' ? undefined : record.view.revision;
    record.view.revision = randomUUID();
    // Auth URLs live only in the current login attempt, never in persistent records or event diagnostics.
    if (record.view.loginAttempt) delete record.view.loginAttempt.url;
    this.options.repository.saveConnection(record, prior);
    const view = this.get(record.view.id);
    this.options.changed(structuredClone(view));
    return view;
  }
  /** Native account files can live outside the connection's private program config. */
  private nativeAccountRoot(id: string, record: StoredConnection): string {
    return this.options.nativeAccountConfigRoots?.[id] ?? record.view.configPath ?? path.join(this.options.root, 'connections', id);
  }
  descriptor(id: string): ExecutorDescriptor | undefined {
    return this.executors.get(id)?.descriptor;
  }
  descriptors(): ExecutorDescriptor[] {
    return [...this.executors.values()].map(executor => executor.descriptor);
  }
  hasNativeContent(id: string): boolean {
    return Boolean(this.executors.get(id)?.nativeContent);
  }
  get(id: string, includeLoginUrl = false): ConnectionView {
    const view = structuredClone(this.stored(id).view);
    const descriptor = this.executors.get(id)?.descriptor;
    // Product names follow the current descriptor, not cached configuration labels.
    view.label = descriptor?.label ?? view.label;
    // A saved handshake may predate native image turns. This capability is
    // implemented by the installed adapter. Never override an explicit refusal.
    const saved = view.capabilities.restrictedSessions;
    const native = descriptor?.capabilities.restrictedSessions;
    if (saved && saved.images === undefined && view.capabilities.images && native?.images &&
        saved.providers.every(provider => native.providers.includes(provider))) {
      saved.images = true;
    }
    const projectedPolicy = projectModelPolicy(descriptor?.modelPolicy);
    if (projectedPolicy) view.modelPolicy = projectedPolicy;
    else delete view.modelPolicy;
    if (descriptor?.runtimeTraits?.hostKeyringAuth) view.hostKeyringAuth = true;
    else delete view.hostKeyringAuth;
    view.capabilities.maxInputBytes = Math.min(view.capabilities.maxInputBytes, 64 * 1024);
    if (view.capabilities.images) view.capabilities.maxImageBytes = Math.min(view.capabilities.maxImageBytes ?? 8 * 1024 * 1024, 8 * 1024 * 1024);
    if (view.loginAttempt && view.loginAttempt.generation !== this.options.generation && ['initializing', 'waiting-browser', 'checking'].includes(view.loginAttempt.state)) {
      view.loginAttempt.state = 'expired'; view.loginAttempt.diagnostic = '服务已重启，请重新发起官方登录。';
    }
    const loginActive = Boolean(
      view.loginAttempt
      && view.loginAttempt.generation === this.options.generation
      && ['initializing', 'waiting-browser', 'checking'].includes(view.loginAttempt.state),
    );
    if (view.sendGate?.state === 'open') delete view.sendGate;
    else if (view.sendGate?.state === 'paused' && view.sendGate.reason === 'account-change' && !this.accountChangesInFlight.has(id) && !loginActive) {
      view.sendGate = {
        state: 'paused',
        reason: 'account-unconfirmed',
        diagnostic: '上次账号退出或切换未确认完成，已保持暂停发送；请重试退出或切换账号。',
      };
    }
    if (includeLoginUrl && view.loginAttempt && view.loginAttempt.state === 'waiting-browser') {
      const navigation = this.loginUrls.get(id);
      if (navigation?.attemptId === view.loginAttempt.id) view.loginAttempt.url = navigation.url;
    }
    const presented = this.options.present?.(view);
    return presented ?? view;
  }
  list(): ConnectionView[] { return [...this.executors.keys()].map(id => this.get(id)); }
  programUnavailable(id: string, revision: string, diagnostic: string): ConnectionView {
    this.assertProgramAvailable(id);
    const record = this.stored(id); expected(record.view.revision, revision);
    record.view.status = 'failed'; record.view.diagnostic = diagnostic;
    return this.save(record);
  }

  async connect(id: string, input: { expectedRevision: string; executable?: string; programOnly?: boolean }): Promise<ConnectionView> {
    this.assertProgramAvailable(id);
    if (this.closing) fail('agent_service_closing', '智能体服务正在退出。', 503);
    const record = this.stored(id); expected(record.view.revision, input.expectedRevision);
    if (input.executable !== undefined) {
      const executable = nonempty(input.executable, '程序路径', 4096);
      if (!path.isAbsolute(executable)) fail('agent_executable_invalid', '请指定真实程序的绝对路径。');
      const stat = fs.statSync(executable, { throwIfNoEntry: false });
      if (!stat?.isFile()) fail('agent_executable_missing', '指定的原生程序不存在。');
      if (record.view.executable && record.view.executable !== executable) fail('agent_configuration_bound', '已有接入不能静默改绑程序，请保留原配置并核对版本。', 409);
      record.view.executable = executable;
    }
    const previousStatus=record.view.status;
    record.view.enabled = true; record.view.status = input.programOnly?(['disconnected','connecting'].includes(previousStatus)?'not-authenticated':previousStatus):'connecting'; delete record.view.diagnostic;
    this.save(record);
    if (input.programOnly) {
      const transient = this.usesTransientAccountRuntime(id);
      try { await this.runtime(id, undefined, transient); }
      finally { if (transient) await this.releaseAccountProbes(); }
      return this.get(id);
    }
    return this.check(id);
  }
  private recordedVolumeDevs(record: StoredConnection): number[] {
    const data = record.bindingData;
    if (!data || typeof data.dev !== 'number' || !Number.isSafeInteger(data.dev) || data.dev < 0 || typeof data.config !== 'string' || typeof data.ino !== 'number' || data.ino <= 0) return [];
    try {
      const info = fs.statSync(fs.realpathSync(data.config));
      return info.isDirectory() && info.ino === data.ino ? [data.dev] : [];
    } catch {
      return [];
    }
  }
  async runtime(id: string, gateway?: ModelGatewayConfiguration, accountProbe = false, preferredBinding?: ExecutorBinding, prompt?: Pick<import('../contracts.ts').HarnessSystemPrompt,'revision'|'enabled'|'text'>): Promise<AgentRuntime> {
    this.assertProgramAvailable(id);
    if (gateway) return this.gatewayRuntime(id, gateway, preferredBinding, prompt);
    const releasing = this.probeReleases.get(id);
    if (releasing) await releasing;
    this.assertProgramAvailable(id);
    if (!accountProbe) this.probeRuntimes.delete(id);
    if (prompt) return this.nativePromptRuntime(id,prompt,preferredBinding);
    const record = this.stored(id);
    const existing = this.runtimes.get(id);
    if (existing) {
      const runtime = await existing;
      if (!runtime.closed) return runtime;
      if (this.runtimes.get(id) === existing) this.runtimes.delete(id);
    }
    if (this.closing) fail('agent_service_closing', '智能体服务正在退出。', 503);
    if (!record.view.enabled) fail('agent_connection_disabled', '请先连接此独立接入。', 409);
    let promise = this.runtimes.get(id);
    if (!promise) {
      const configRoot = path.join(this.options.root, 'connections', id);
      fs.mkdirSync(configRoot, { recursive: true, mode: 0o700 });
      if (fs.lstatSync(configRoot).isSymbolicLink()) fail('agent_configuration_unsafe', '独立配置不能指向符号链接。', 409);
      const executor = this.executors.get(id)!;
      const lifecycle = this.lifecycles.get(id);
      const opening = new AbortController(); this.opening.set(id, opening);
      promise = this.openExecutor(executor, { interaction: interactionPolicy, connectionId: id, configRoot, executable: record.view.executable, programSource: record.programSource, environment: this.options.environment, signal: opening.signal,
        ...(record.bindingIdentity ? { binding: { identity: record.bindingIdentity, data: record.bindingData, executable: record.view.executable, configRoot: record.view.configPath } } : {}),
      }).then(async runtime => {
        if (this.closing || opening.signal.aborted || this.lifecycles.get(id) !== lifecycle) { await runtime.close(); fail('agent_service_closing', '接入已断开或智能体服务正在退出。', 503); }
        const current = this.stored(id);
        if (current.bindingIdentity && current.bindingIdentity !== runtime.bindingIdentity) {
          void runtime.close(); fail('agent_binding_changed', '原生程序或独立配置身份已变化，原上下文已保留，请核对兼容来源。', 409);
        }
        const unchanged =
          current.bindingIdentity === runtime.bindingIdentity &&
          JSON.stringify(current.bindingData ?? null) === JSON.stringify(runtime.bindingData ?? null) &&
          current.view.configPath === configRoot &&
          JSON.stringify(current.view.capabilities ?? null) === JSON.stringify(runtime.capabilities ?? null);
        if (!unchanged) {
          current.bindingIdentity = runtime.bindingIdentity;
          current.bindingData = runtime.bindingData;
          current.view.configPath = configRoot;
          current.view.capabilities = runtime.capabilities;
          this.save(current);
        }
        return runtime;
      }).catch(error => {
        if (this.runtimes.get(id) === promise) {
          this.runtimes.delete(id);
          this.probeRuntimes.delete(id);
        }
        throw error;
      }).finally(() => { if (this.opening.get(id) === opening) this.opening.delete(id); });
      this.runtimes.set(id, promise);
      if (accountProbe) this.probeRuntimes.add(id);
    }
    return promise;
  }
  /** Work sessions are versioned separately from the shared account/probe runtime. */
  private async nativePromptRuntime(id:string, prompt: Pick<import('../contracts.ts').HarnessSystemPrompt,'revision'|'enabled'|'text'>, preferredBinding?:ExecutorBinding):Promise<AgentRuntime> {
    const key=`${id}:work-prompt:${prompt.revision}`, existing=this.gatewayRuntimes.get(key);
    if(existing){const runtime=await existing;if(!runtime.closed)return runtime;this.gatewayRuntimes.delete(key);}
    const accountRuntime=this.runtimes.get(id);
    if(accountRuntime){const runtime=await accountRuntime;if(!runtime.closed&&runtime.systemPrompt?.revision===prompt.revision)return runtime;}
    const record=this.stored(id);
    if(!record.view.enabled||this.closing)fail('agent_connection_disabled','请先连接此独立接入。',409);
    const configRoot=path.join(this.options.root,'connections',id),lifecycle=this.lifecycles.get(id);
    const opening=new AbortController();this.opening.set(key,opening);
    const promise=this.openExecutor(this.executors.get(id)!,{interaction:interactionPolicy,connectionId:id,configRoot,executable:record.view.executable,programSource:record.programSource,environment:this.options.environment,signal:opening.signal,
      ...(preferredBinding?{preferredBinding}:{}),...(record.bindingIdentity?{binding:{identity:record.bindingIdentity,data:record.bindingData,executable:record.view.executable,configRoot:record.view.configPath}}:{})},prompt)
      .then(async runtime=>{if(this.closing||opening.signal.aborted||this.lifecycles.get(id)!==lifecycle){await runtime.close();fail('agent_connection_disabled','接入已断开。',409);}return runtime;})
      .catch(error=>{if(this.gatewayRuntimes.get(key)===promise)this.gatewayRuntimes.delete(key);throw error;})
      .finally(()=>this.opening.delete(key));
    this.gatewayRuntimes.set(key,promise);return promise;
  }
  private async gatewayRuntime(id: string, gateway: ModelGatewayConfiguration, preferredBinding?: ExecutorBinding, prompt?: Pick<import('../contracts.ts').HarnessSystemPrompt,'revision'|'enabled'|'text'>): Promise<AgentRuntime> {
    const key = `${id}:${gateway.identity}:prompt:${prompt?.revision ?? this.options.systemPrompt?.().revision ?? "builtin"}`;
    const existing = this.gatewayRuntimes.get(key);
    if (existing) {
      const runtime = await existing;
      const releasing=this.gatewayReleases.get(runtime);if(releasing)await releasing;
      if (!runtime.closed) return runtime;
      if (this.gatewayRuntimes.get(key) === existing) this.gatewayRuntimes.delete(key);
      // Another observer may already have replaced this exact closed instance.
      const replacement = this.gatewayRuntimes.get(key); if (replacement) return replacement;
    }
    const record = this.stored(id);
    if (!record.view.enabled || this.closing) fail('agent_connection_disabled', '请先准备此智能体程序。', 409);
    const configRoot = path.join(this.options.root, 'connections', id, 'model-bindings', createHash('sha256').update(gateway.identity).digest('hex'));
    const lifecycle = this.lifecycles.get(id);
    const opening = new AbortController(); this.opening.set(key, opening);
    const promise = this.openExecutor(this.executors.get(id)!, {
      interaction: interactionPolicy,
      connectionId: id,
      configRoot,
      executable: record.view.executable,
      programSource: record.programSource,
      environment: this.options.environment,
      signal: opening.signal,
      gateway,
      nativeAccountConfigRoot: gateway.nativeHomeRoot ?? this.nativeAccountRoot(id, record),
      volumeDevs: this.recordedVolumeDevs(record),
      ...(preferredBinding ? { preferredBinding } : {}),
    },prompt).then(async runtime => {
      if (this.closing || opening.signal.aborted || this.lifecycles.get(id) !== lifecycle) { await runtime.close(); fail('agent_connection_disabled', '接入已断开。', 409); }
      return runtime;
    }).catch(error => { if (this.gatewayRuntimes.get(key) === promise) this.gatewayRuntimes.delete(key); throw error; }).finally(() => { this.opening.delete(key); });
    this.gatewayRuntimes.set(key, promise); return promise;
  }
  async nativeSourceRuntime(id: string, nativeSource: ExecutorNativeSource, conversationId: string, preferredBinding?: ExecutorBinding, prompt?: Pick<import('../contracts.ts').HarnessSystemPrompt,'revision'|'enabled'|'text'>): Promise<AgentRuntime> {
    this.assertProgramAvailable(id);
    const sourceHash = createHash('sha256').update(JSON.stringify([conversationId, nativeSource.accountId, nativeSource.accountIdentity])).digest('hex');
    const key = `${id}:native-source:${sourceHash}:prompt:${prompt?.revision ?? this.options.systemPrompt?.().revision ?? "builtin"}`;
    const existing = this.gatewayRuntimes.get(key);
    if (existing) {
      const runtime = await existing;
      const releasing = this.gatewayReleases.get(runtime); if (releasing) await releasing;
      if (!runtime.closed) return runtime;
      if (this.gatewayRuntimes.get(key) === existing) this.gatewayRuntimes.delete(key);
      const replacement = this.gatewayRuntimes.get(key); if (replacement) return replacement;
    }
    const record = this.stored(id);
    if (!record.view.enabled || this.closing) fail('agent_connection_disabled', '请先准备此智能体程序。', 409);
    const configRoot = path.join(this.options.root, 'connections', id);
    fs.mkdirSync(configRoot, { recursive: true, mode: 0o700 });
    if (fs.lstatSync(configRoot).isSymbolicLink()) fail('agent_configuration_unsafe', '独立配置不能指向符号链接。', 409);
    const lifecycle = this.lifecycles.get(id);
    const opening = new AbortController(); this.opening.set(key, opening);
    const promise = this.openExecutor(this.executors.get(id)!, {
      interaction: interactionPolicy,
      connectionId: id,
      configRoot,
      executable: record.view.executable,
      programSource: record.programSource,
      environment: this.options.environment,
      signal: opening.signal,
      nativeSource,
      nativeAccountConfigRoot: this.nativeAccountRoot(id, record),
      volumeDevs: this.recordedVolumeDevs(record),
      ...(record.bindingIdentity
        ? { binding: { identity: record.bindingIdentity, data: record.bindingData, executable: record.view.executable, configRoot: record.view.configPath } }
        : {}),
      ...(preferredBinding ? { preferredBinding } : {}),
    },prompt).then(async runtime => {
      if (this.closing || opening.signal.aborted || this.lifecycles.get(id) !== lifecycle) { await runtime.close(); fail('agent_connection_disabled', '接入已断开。', 409); }
      return runtime;
    }).catch(error => { if (this.gatewayRuntimes.get(key) === promise) this.gatewayRuntimes.delete(key); throw error; }).finally(() => { this.opening.delete(key); });
    this.gatewayRuntimes.set(key, promise); return promise;
  }
  binding(id: string): string | undefined { return this.stored(id).bindingIdentity; }
  bindingData(id: string): Record<string, unknown> | undefined { const data = this.stored(id).bindingData; return data ? structuredClone(data) : undefined; }
  async readReleasedControl(id:string,input:Parameters<NonNullable<AgentExecutor['readReleasedControl']>>[0]):Promise<boolean>{
    return await this.executors.get(id)?.readReleasedControl?.(input)??false;
  }
  async readPersistedExecution(id: string, input: Omit<Parameters<NonNullable<AgentExecutor['readPersistedExecution']>>[0], 'configRoot'|'nativeAccountConfigRoot'|'executable'|'programSource'|'volumeDevs'>) {
    const executor = this.executors.get(id), record = this.stored(id);
    if (!executor?.readPersistedExecution || !record.view.executable) return;
    const base = path.join(this.options.root, 'connections', id);
    const configRoot = input.gatewayIdentity ? path.join(base, 'model-bindings', createHash('sha256').update(input.gatewayIdentity).digest('hex')) : base;
    return executor.readPersistedExecution({ ...input, configRoot, nativeAccountConfigRoot: this.nativeAccountRoot(id, record), executable: record.view.executable, programSource: record.programSource, volumeDevs: this.recordedVolumeDevs(record) });
  }
  async readSupplementReceipt(id: string, input: Omit<Parameters<NonNullable<AgentExecutor['readSupplementReceipt']>>[0], 'configRoot'|'nativeAccountConfigRoot'|'executable'|'programSource'>) {
    const executor = this.executors.get(id), record = this.stored(id);
    if (!executor?.readSupplementReceipt) return;
    const base = path.join(this.options.root, 'connections', id);
    const configRoot = input.gatewayIdentity ? path.join(base, 'model-bindings', createHash('sha256').update(input.gatewayIdentity).digest('hex')) : base;
    return executor.readSupplementReceipt({ ...input, configRoot, nativeAccountConfigRoot: this.nativeAccountRoot(id, record), executable: record.view.executable ?? '', programSource: record.programSource });
  }
  nativeInputItemId(id: string, clientRequestId: string): string | undefined {
    return this.executors.get(id)?.inputItemId?.(clientRequestId);
  }
  async releaseGatewayRuntime(runtime: AgentRuntime): Promise<void> {
    const owned = [];
    for (const [key, pending] of this.gatewayRuntimes) {
      const candidate = await Promise.race([pending.catch(() => undefined), new Promise<undefined>(resolve => setImmediate(() => resolve(undefined)))]);
      if (candidate === runtime) owned.push({key,pending});
    }
    if (!owned.length) {
      if (!runtime.closed) fail('agent_runtime_release_unconfirmed', '原执行资源归属尚未确认，不能交接原对话。', 409);
      return;
    }
    const previous=this.gatewayReleases.get(runtime);if(previous){await previous;return;}
    const closing=(async()=>{await runtime.close();await this.storage.released(runtime).catch(()=>{});for(const {key,pending} of owned)if(this.gatewayRuntimes.get(key)===pending)this.gatewayRuntimes.delete(key);this.gatewayReleases.delete(runtime);})();
    this.gatewayReleases.set(runtime,closing);void closing.catch(()=>{});
    await closing;
  }
  observeModels(id: string, bindingIdentity: string, models: ConnectionView['models']): ConnectionView {
    const record = this.stored(id);
    if (!this.closing && record.view.enabled && record.bindingIdentity === bindingIdentity) {
      record.view.models = structuredClone(models);
      const view = this.save(record); this.modelEpochs.set(id, (this.modelEpochs.get(id) ?? 0) + 1); return view;
    }
    return this.get(id);
  }
  disable(id: string, revision: string): void {
    this.assertProgramAvailable(id);
    const record = this.stored(id); expected(record.view.revision, revision);
    record.view.enabled = false; record.view.status = 'disconnected'; this.save(record);
    this.lifecycles.set(id, (this.lifecycles.get(id) ?? 0) + 1);
    this.checking.delete(id); this.opening.get(id)?.abort();
    for (const [key, opening] of this.opening) if (key.startsWith(`${id}:`)) opening.abort();
  }

  async check(id: string, expectedRevision?: string): Promise<ConnectionView> {
    this.assertProgramAvailable(id);
    if (expectedRevision !== undefined) expected(this.stored(id).view.revision, expectedRevision);
    const pending = this.checking.get(id); if (pending) return pending;
    const lifecycle = this.lifecycles.get(id);
    const work = (async () => {
      try {
        const modelEpoch = this.modelEpochs.get(id) ?? 0;
        const observed = this.options.observeAccount?.(id);
        const result = observed ? await observed : await this.inspectNativeAccount(id);
        // Login and disconnect can finish while the model directory is being read.
        const record = this.stored(id);
        if (!record.view.enabled || this.closing || this.lifecycles.get(id) !== lifecycle) return this.get(id);
        record.view.status = result.status;
        record.view.account = result.account;
        // A native selection can publish a newer catalog while this older check is waiting.
        // Account observations remain useful; stale catalog results (including failures) do not.
        const currentModels = (this.modelEpochs.get(id) ?? 0) === modelEpoch;
        if (currentModels) {
          record.view.diagnostic = result.diagnostic;
          record.view.models = result.models;
        }
        if (record.view.status === 'ready' && !record.view.models.length) {
          record.view.status = 'failed'; record.view.diagnostic = result.diagnostic ?? '账号可用，但没有读取到可用模型，请重新检查。';
        }
        return this.save(record);
      } catch (error) {
        const record = this.stored(id);
        if (!record.view.enabled || this.closing || this.lifecycles.get(id) !== lifecycle) return this.get(id);
        record.view.status = 'failed'; record.view.diagnostic = safeDiagnostic(error);
        return this.save(record);
      }
    })().finally(async () => {
      if (this.checking.get(id) === work) this.checking.delete(id);
      await this.releaseAccountProbes();
    });
    this.checking.set(id, work); return work;
  }

  private usesTransientAccountRuntime(id: string): boolean {
    const descriptor = this.executors.get(id)?.descriptor;
    if (!descriptor?.runtimeTraits?.transientAccountProbe) return false;
    if (descriptor.modelPolicy?.native?.observeViaModelAccount) {
      return Boolean(this.options.hasObservedAccount ? this.options.hasObservedAccount(id) : this.options.observeAccount);
    }
    return true;
  }

  private async inspectNativeAccount(id: string): Promise<Pick<ConnectionView, 'status' | 'models' | 'diagnostic' | 'account'>> {
    const runtime = await this.runtime(id, undefined, this.usesTransientAccountRuntime(id));
    const account = await runtime.inspectAccount();
    if (this.executors.get(id)?.descriptor.modelPolicy?.account === 'source-required') {
      return {
        status: 'not-authenticated',
        models: [],
        diagnostic: account.diagnostic ?? '需在“模型”中选择可用模型来源。',
      };
    }
    let models: ConnectionView['models'] = [];
    let diagnostic = account.diagnostic;
    if (account.status === 'ready') {
      try { models = await runtime.models(); }
      catch { diagnostic = '账号可用，但模型目录尚不可读，请重新检查。'; }
    }
    return {status: account.status, models, diagnostic, account: {label: account.label, loginMethod: account.loginMethod}};
  }

  setSendGate(id: string, gate: ConnectionSendGate | undefined, inFlight = false): ConnectionView {
    if (inFlight) this.accountChangesInFlight.add(id);
    else this.accountChangesInFlight.delete(id);
    const record = this.stored(id);
    if (!gate || gate.state === 'open') delete record.view.sendGate;
    else {
      record.view.sendGate = {
        state: 'paused',
        ...(gate.reason ? { reason: gate.reason } : {}),
        ...(gate.diagnostic ? { diagnostic: gate.diagnostic } : {}),
      };
    }
    return this.save(record);
  }

  prepareSwitchLogin(id: string): ConnectionView {
    this.accountChangesInFlight.delete(id);
    const record = this.stored(id);
    record.view.enabled = true;
    record.view.status = 'not-authenticated';
    delete record.view.account;
    record.view.models = [];
    record.view.sendGate = {
      state: 'paused',
      reason: 'account-change',
      diagnostic: '已完成原账号退出，请完成新账号官方登录；核对完成前暂停新发送。',
    };
    const saved = this.save(record);
    return this.beginLogin(id, saved.revision, { reopenGateOnSettled: true });
  }

  async releaseConversationRuntimes(id: string): Promise<void> {
    for (const [key, opening] of this.opening) {
      if (key.startsWith(`${id}:`)) opening.abort();
    }
    const shared = [...this.gatewayRuntimes].filter(([key]) => key.startsWith(`${id}:`));
    for (const [key] of shared) this.gatewayRuntimes.delete(key);
    await Promise.allSettled(shared.map(async ([, item]) => (await item).close()));
  }

  beginLogin(id: string, expectedRevision: string, options?: { reopenGateOnSettled?: boolean }): ConnectionView {
    this.assertProgramAvailable(id);
    if (this.closing) fail('agent_service_closing', '智能体服务正在退出。', 503);
    const record = this.stored(id); expected(record.view.revision, expectedRevision);
    if (!record.view.enabled) fail('agent_connection_disabled', '请先连接此独立接入。', 409);
    if (record.view.loginAttempt && ['initializing', 'waiting-browser', 'checking'].includes(record.view.loginAttempt.state) && record.view.loginAttempt.generation === this.options.generation) return this.get(id, true);
    clearTimeout(this.loginTimers.get(id)); this.loginTimers.delete(id); this.loginUrls.delete(id);
    const attemptId = randomUUID();
    record.view.loginAttempt = { id: attemptId, generation: this.options.generation, state: 'initializing', updatedAt: this.options.now() };
    this.save(record);
    const maybeReopenGate = (checked?: ConnectionView) => {
      if (!options?.reopenGateOnSettled) return;
      if (checked) {
        if (checked.status === 'ready' || checked.status === 'not-authenticated') {
          this.setSendGate(id, { state: 'open' }, false);
        }
        return;
      }
      void this.check(id).then(observed => {
        if (observed.status === 'ready' || observed.status === 'not-authenticated') {
          this.setSendGate(id, { state: 'open' }, false);
        }
      }).catch(() => {});
    };
    let settling = false;
    const isActiveAttempt = (view: ConnectionView) =>
      view.loginAttempt?.id === attemptId &&
      view.loginAttempt.generation === this.options.generation &&
      !['completed', 'cancelled', 'expired', 'failed'].includes(view.loginAttempt.state);
    const finalizeCompleted = () => {
      void (async () => {
        try {
          const checked = await this.check(id);
          const accountResult = await this.options.onLoginChecked?.(id, checked);
          const preSave = this.stored(id);
          if (!isActiveAttempt(preSave.view)) return;
          maybeReopenGate(checked);
          const latest = this.stored(id);
          if (!isActiveAttempt(latest.view)) return;
          if (accountResult && !accountResult.ready) {
            latest.view.loginAttempt = {
              id: attemptId,
              generation: this.options.generation,
              state: 'failed',
              diagnostic: accountResult.diagnostic ?? '账号模型与额度同步失败，请重试。',
              updatedAt: this.options.now(),
            };
          } else {
            latest.view.loginAttempt = {
              id: attemptId,
              generation: this.options.generation,
              state: 'completed',
              updatedAt: this.options.now(),
            };
          }
          this.save(latest);
        } catch (error) {
          const latest = this.stored(id);
          if (!isActiveAttempt(latest.view)) return;
          latest.view.loginAttempt = {
            id: attemptId,
            generation: this.options.generation,
            state: 'failed',
            diagnostic: safeDiagnostic(error),
            updatedAt: this.options.now(),
          };
          this.save(latest);
        } finally {
          await this.releaseAccountProbes();
        }
      })();
    };
    const update = (observation: LoginObservation) => {
      if (settling) return;
      const current = this.stored(id);
      if (!isActiveAttempt(current.view)) return;
      if (observation.state === 'waiting-browser' && observation.url) {
        try { const url = new URL(observation.url); if (url.protocol === 'https:') this.loginUrls.set(id, { attemptId, url: url.href }); }
        catch { /* Invalid navigation is not exposed. */ }
      } else {
        this.loginUrls.delete(id);
      }
      if (observation.state === 'completed') {
        settling = true;
        clearTimeout(this.loginTimers.get(id)); this.loginTimers.delete(id); this.loginUrls.delete(id);
        current.view.loginAttempt = { id: attemptId, generation: this.options.generation, state: 'checking', diagnostic: observation.diagnostic, updatedAt: this.options.now() };
        this.save(current);
        finalizeCompleted();
        return;
      }
      current.view.loginAttempt = { id: attemptId, generation: this.options.generation, state: observation.state, diagnostic: observation.diagnostic, updatedAt: this.options.now() };
      this.save(current);
      if (['cancelled', 'expired', 'failed'].includes(observation.state)) {
        clearTimeout(this.loginTimers.get(id)); this.loginTimers.delete(id); this.loginUrls.delete(id);
        if (options?.reopenGateOnSettled) maybeReopenGate();
      }
    };
    const timer = setTimeout(() => {
      void this.useProgram(id, async () => {
        update({ state: 'expired', diagnostic: '登录等待已超时，请重新发起。' });
        await this.runtimes.get(id)?.then(runtime => runtime.cancelLogin());
      }).catch(() => {}).finally(() => this.releaseAccountProbes());
    }, 15 * 60_000); timer.unref(); this.loginTimers.set(id, timer);
    const transient = this.usesTransientAccountRuntime(id);
    void this.useProgram(id, async () => (await this.runtime(id, undefined, transient)).beginLogin(update))
      .catch(error => update({ state: 'failed', diagnostic: safeDiagnostic(error) }))
      .finally(() => this.releaseAccountProbes());
    return this.get(id, true);
  }
  loginAttempt(id: string, attemptId: string): ConnectionView {
    const view = this.get(id, true); if (view.loginAttempt?.id !== attemptId) fail('agent_login_attempt_missing', '登录尝试已变化。', 404); return view;
  }
  async cancelLogin(id: string, attemptId: string, revision: string): Promise<ConnectionView> {
    const record = this.stored(id); expected(record.view.revision, revision);
    if (record.view.loginAttempt?.id !== attemptId) fail('agent_login_attempt_missing', '登录尝试已变化。', 404);
    const wasAccountSwitch = record.view.sendGate?.state === 'paused' && record.view.sendGate.reason === 'account-change' && !this.accountChangesInFlight.has(id);
    record.view.loginAttempt.state = 'cancelled'; record.view.loginAttempt.updatedAt = this.options.now();
    if (wasAccountSwitch && record.view.status === 'not-authenticated') delete record.view.sendGate;
    this.loginUrls.delete(id); clearTimeout(this.loginTimers.get(id)); this.loginTimers.delete(id);
    this.save(record);
    await this.useProgram(id, async () => this.runtimes.get(id)?.then(runtime => runtime.cancelLogin()));
    await this.releaseAccountProbes();
    return this.get(id);
  }
  async disconnect(id: string, revision: string): Promise<ConnectionView> {
    this.assertProgramAvailable(id);
    this.accountChangesInFlight.delete(id);
    const record = this.stored(id); expected(record.view.revision, revision);
    record.view.enabled = false; record.view.status = 'disconnected'; delete record.view.sendGate;
    this.save(record);
    clearTimeout(this.loginTimers.get(id)); this.loginTimers.delete(id); this.loginUrls.delete(id);
    await this.probeReleases.get(id);
    this.probeRuntimes.delete(id);
    const runtime = this.runtimes.get(id); this.runtimes.delete(id);
    if (runtime) await runtime.then(item => item.close());
    const shared = [...this.gatewayRuntimes].filter(([key]) => key.startsWith(`${id}:`));
    for (const [key] of shared) this.gatewayRuntimes.delete(key);
    await Promise.allSettled(shared.map(async ([, item]) => (await item).close()));
    return this.get(id);
  }
  async close(): Promise<void> {
    this.closing = true;
    this.accountChangesInFlight.clear();
    for (const controller of this.opening.values()) controller.abort();
    for (const timer of this.loginTimers.values()) clearTimeout(timer);
    this.loginTimers.clear(); this.loginUrls.clear();
    await Promise.allSettled(this.probeReleases.values());
    const runtimes = [...this.runtimes.values(), ...this.gatewayRuntimes.values(), ...[...this.programRecovery.values()].flat().map(runtime => Promise.resolve(runtime))]; this.runtimes.clear(); this.gatewayRuntimes.clear();
    await Promise.allSettled(runtimes.map(async runtime => (await runtime).close()));
  }
  activity() { return [{kind:'connection-operation',count:this.opening.size+this.checking.size+this.programChanges.size+this.accountChangesInFlight.size},{kind:'runtime-release',count:this.gatewayReleases.size+this.probeReleases.size},{kind:'native-login',count:this.list().filter(value=>['initializing','waiting-browser','checking'].includes(value.loginAttempt?.state??'')).length}].filter(value=>value.count>0); }
  beginClosing(): void { this.closing = true; }
}

import { CodexAccessFailure } from '../../domain/codex-access.ts';
import { codexSessionCache } from '../../domain/cache-usage.ts';
import { attachmentLimits } from '../../domain/attachment-intake.ts';
import { regenerableToolCaches, toolCacheReclaimable } from '../../storage/tool-cache.ts';
import { codexItem } from './items.ts';
import { CodexSubagents } from './subagents.ts';
export { codexItem } from './items.ts';
import { codexFindTurn, codexLatestTurn, codexThreadMetadata, codexTurnItems, codexTurns } from './pagination.ts';
import { codexNativeContent } from './content.ts';
import { instructionParticipation } from '../../domain/participation.ts';
import { nativeParticipation, participationRequests } from '../../domain/participation.ts';
import { withExecutionFault } from '../../domain/execution-fault.ts';
import { codexUnsettledTools } from './recovery.ts';
import { codexCacheReclaimable, codexCuratedIdentity, codexDiagnosticLogs } from './storage.ts';
import { interactionPolicy, blocksExecution } from '../../domain/interaction-policy.ts';
import {createHash} from 'node:crypto';
import { errorDiagnostic, NativeObservationError } from '../../domain/error-diagnostic.ts';
import { isCompatibleProgram, nativeProgramPolicy } from '../program-policy.ts';
import { CODEX_CLIENT_VERSION, isValidCodexClientVersion, resolveCodexClientVersion } from './program.ts';
import { join, relative, sep, isAbsolute } from 'node:path';
import { lstat, readFile, writeFile, copyFile, realpath, chmod, open, unlink } from 'node:fs/promises';
import { constants } from 'node:fs';

function jwtExpiresAtMs(token: string): number | undefined {
  const parts = token.split('.');
  if (parts.length !== 3 || !parts[1]) return undefined;
  try {
    const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8')) as { exp?: unknown };
    return typeof payload.exp === 'number' && Number.isFinite(payload.exp) ? payload.exp * 1000 : undefined;
  } catch {
    return undefined;
  }
}

function codexTokenExpiringSoon(token: string, skewMs = 60_000): boolean {
  const expiresAt = jwtExpiresAtMs(token);
  return expiresAt !== undefined && expiresAt <= Date.now() + skewMs;
}

async function withCodexAuthRefreshLock<T>(configDir: string, work: () => Promise<T>): Promise<T> {
  const lockPath = join(configDir, '.buildr-auth-refresh.lock');
  const token = `${process.pid}:${Date.now()}:${Math.random().toString(16).slice(2)}`;
  const deadline = Date.now() + 15_000;
  let acquired = false;
  while (Date.now() < deadline) {
    try {
      const handle = await open(lockPath, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY, 0o600);
      try { await handle.writeFile(token, 'utf8'); } finally { await handle.close(); }
      acquired = true;
      break;
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code !== 'EEXIST') throw error;
      try {
        const info = await lstat(lockPath);
        if (info.isSymbolicLink() || info.nlink !== 1) throw new Error('codex_credential_unsafe');
        if (Date.now() - info.mtimeMs > 30_000) {
          await unlink(lockPath).catch(() => {});
          continue;
        }
        const owner = await readFile(lockPath, 'utf8').catch(() => '');
        const ownerPid = Number(owner.split(':', 1)[0]);
        if (Number.isInteger(ownerPid) && ownerPid > 0) {
          let alive = true;
          try { process.kill(ownerPid, 0); } catch (killError) { if ((killError as NodeJS.ErrnoException)?.code === 'ESRCH') alive = false; }
          if (!alive) {
            await unlink(lockPath).catch(() => {});
            continue;
          }
        }
      } catch (statError) {
        if (statError instanceof Error && statError.message === 'codex_credential_unsafe') throw statError;
      }
      await new Promise<void>(resolve => setTimeout(resolve, 40));
    }
  }
  if (!acquired) throw new Error('codex_auth_refresh_lock_timeout');
  try {
    return await work();
  } finally {
    try {
      const current = await readFile(lockPath, 'utf8');
      if (current === token) await unlink(lockPath);
    } catch { /* Lock already removed cleanly. */ }
  }
}
import type { AgentExecutor, AgentRuntime, ContextRef, ExecutionRef, ExecutorItem, ExecutorObservation, ExecutorOpenOptions, ExecutorRequest, ExecutorSendInput, ExecutorTitleInput, LoginObservation, PermissionMode } from '../../contracts.ts';
import { NativeRpc, nativePreview, nativeBinding, bounded, findExecutable, inspectVersion, accountEnvironment, ownedProcessGroupIdle, nativeCommand, nativeHome, opaqueReference, parseReference, privateDirectories, visibleText, type RpcMessage } from '../native-process.ts';
import { modelOptions } from '../model-options.ts';
import { restrictedThreads } from './restricted.ts';
import { generateCodexTitle } from './title.ts';
import { codexThreadPermissions, codexTurnPermissions } from './permissions.ts';
import { ExecutorInputRejected, type ExecutorSupplementInput, type ExecutorInputReceipt } from '../../contracts.ts';
import { checkedGateway, consumerBinding, gatewayModel, gatewayEffort, type ExecutorGateway } from '../model-gateway.ts';
import { generateGatewayTitle } from '../model-title.ts';
import type { ExecutorForkInput } from '../../contracts.ts';

const capabilities = { restrictedSessions: { providers: ['native-codex'], steer: true, images: true }, systemPrompt: { append: true }, endQuestionWait: true, interaction: { policy: interactionPolicy.version, nonBlockingQuestions: true }, supplement: true, permissionModes: ['default', 'full-access'] as PermissionMode[], text: true, images: true, maxImageBytes: attachmentLimits.image, approval: true, questions: true, stop: true, resume: true, maxInputBytes: 96 * 1024 };
// Work-thread overrides also apply on resume; auxiliary title/summary threads stay tool-free.
const conversationInteraction = {
  config: { features: { default_mode_request_user_input: true } },
  developerInstructions: interactionPolicy.instructions + '\n必要提问使用 request_user_input。',
};
function codexEffort(value?: string): string | undefined {
  if (value === 'off') return 'none';
  return value && ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra', 'persistent'].includes(value) ? value : undefined;
}
function codexGatewayCatalog(gateway: ExecutorGateway) {
  return { models: gateway.models.map((model, priority) => ({
    slug: model.id, display_name: model.label, description: 'Buildr model connection',
    visibility: 'list', supported_in_api: true, priority,
    base_instructions: 'You are a coding agent. Follow the user request and applicable project instructions. Use the supplied tools when needed.',
    shell_type: 'shell_command', apply_patch_tool_type: model.tools === true ? 'freeform' : null,
    supports_parallel_tool_calls: false, experimental_supported_tools: [], support_verbosity: false,
    prefer_websockets: false, supports_reasoning_summary_parameter: false, supports_reasoning_summaries: false,
    supports_reasoning_effort_updates: Boolean(model.reasoningEfforts?.length),
    default_reasoning_level: codexEffort(model.defaultReasoningEffort) ?? null,
    supported_reasoning_levels: (model.reasoningEfforts ?? []).filter(option => codexEffort(option.id)).map(option => ({ effort: codexEffort(option.id), description: option.label })),
    input_modalities: model.vision ? ['text', 'image'] : ['text'],
    ...(model.contextWindow ? { context_window: model.contextWindow } : {}),
    truncation_policy: { mode: 'tokens', limit: 10000 },
  })) };
}
interface ActiveTurn { contextCompaction?: import('../../contracts.ts').ContextCompaction; commandStreams?: Map<string,{command:string;output:string}>; contextId: string; id: string; input: ExecutorSendInput; tools: Map<string, { id: string; label: string; status: 'running' | 'completed' | 'unknown'; processId?: string; executionId: string }>; pending: Map<string, { nativeId: string | number; method: string; params: any }>; texts: Map<string, string>; terminal?: 'completed' | 'stopped' | 'failed'; diagnostic?: string; done: () => void; reject: (error: Error) => void; accepted: boolean; buffered: RpcMessage[] }
export function createCodexExecutor(): AgentExecutor {
  return {
    nativeContent: codexNativeContent,
    storage: { transientDirectories: [...regenerableToolCaches, 'codex-home/.tmp/plugins'], diagnostics:codexDiagnosticLogs, canReclaim: (root, relative) => toolCacheReclaimable(root, relative) && codexCacheReclaimable(root, relative), snapshots: [{ relative: 'codex-home/.tmp/plugins', key: 'curated-plugins', identity: codexCuratedIdentity }] },
    descriptor: {
      id: 'codex',
      label: 'Codex',
      capabilities,
      modelPolicy: {
        account: 'native',
        gateway: { protocol: 'responses' },
      },
      runtimeTraits: {
        restrictedTurnSettings: true,
        restrictedTurnModel: true,
        nativeArchive: true,
        sharedNativeHome: true,
        transientAccountProbe: true,
        configurationIncludesPermission: ['devin'],
      },
    },
    async open(options) { return await CodexRuntime.open(options); },
  };
}
class CodexRuntime implements AgentRuntime {
  participationInstruction?: import('../../participation-contracts.ts').ParticipationMatch;
  readonly capabilities = capabilities;
  private turns = new Map<string, ActiveTurn>();
  private contexts = new Map<string, string>();
  private login?: { id?: string; update: (value: LoginObservation) => void; done: () => void };
  readonly bindingIdentity: string;
  bindingData?: Record<string, unknown>;
  private rpc: NativeRpc;
  private interaction = conversationInteraction;
  get closed(): boolean { return this.rpc.closed; }
  private readonly titleDirectory: string;
  private readonly auxiliary = new Set<string>();
  private gateway?: ExecutorGateway;
  private modelConfig?: string;
  private programVersion = CODEX_CLIENT_VERSION;
  private authRefresh?: Promise<string | undefined>;
  private constructor(bindingIdentity: string, rpc: NativeRpc, titleDirectory: string) { this.bindingIdentity = bindingIdentity; this.rpc = rpc; this.titleDirectory = titleDirectory; rpc.onMessage(message => this.message(message)); }
  static async open(options: ExecutorOpenOptions): Promise<CodexRuntime> {
    options.signal?.throwIfAborted();
    const gateway = checkedGateway(options.gateway, { executorId: 'codex', restrictedTurnModel: true });
    const { home, temporary } = nativeHome(options.configRoot);
    const config = join(options.nativeAccountConfigRoot ?? options.configRoot, 'codex-home');
    const env = accountEnvironment(options.environment, home, temporary, { CODEX_HOME: config, ...(gateway ? { BUILDR_MODEL_GATEWAY_KEY: gateway.apiKey, NO_PROXY: '127.0.0.1,localhost,::1', no_proxy: '127.0.0.1,localhost,::1' } : {}) }, options.cacheRoot);
    await privateDirectories(options.configRoot, config, ...(env.HOME === home ? [home] : []), temporary);
    const executable = await findExecutable(options.executable, ['codex', 'codex.exe'], env);
    const version = await inspectVersion(executable, env, options.signal);
    if (!isCompatibleProgram('codex', version)) throw new Error(`codex_version_unsupported: requires ${nativeProgramPolicy('codex').compatibility}`);
    const binding = await consumerBinding('codex', executable, version, config, options);
    const launch = nativeCommand(executable);
    const overrides: string[] = [];
    if (gateway) {
      const model = gatewayModel(gateway);
      const catalog = join(options.configRoot, 'buildr-model-catalog.json');
      await writeFile(catalog, JSON.stringify(codexGatewayCatalog(gateway)), { mode: 0o600 });
      const values = { web_search: 'disabled', model_provider: 'buildr-models', model: model.id, review_model: model.id, model_catalog_json: catalog, 'model_providers.buildr-models.name': 'Buildr', 'model_providers.buildr-models.base_url': gateway.baseUrl.replace(/\/$/, ''), 'model_providers.buildr-models.env_key': 'BUILDR_MODEL_GATEWAY_KEY', 'model_providers.buildr-models.wire_api': 'responses', 'model_providers.buildr-models.requires_openai_auth': false, 'model_providers.buildr-models.supports_websockets': false, ...(!gateway.restrictedGeneration && model.contextWindow ? { model_context_window: model.contextWindow } : {}) };
      for (const [key, value] of Object.entries(values)) overrides.push('-c', `${key}=${JSON.stringify(value)}`);
    }
    // A restricted lease authenticates at the gateway. Do not load the
    // shared interactive login or wait for its remote settings on first use.
    // Keep CODEX_HOME and normal account / work-thread behavior unchanged.
    const credentials = gateway?.restrictedGeneration ? 'ephemeral' : 'file';
    // Stdio EOF lets app-server drain work and shut down its threads before exit.
    const rpc = new NativeRpc(launch.command, [...launch.prefix, 'app-server', '--listen', 'stdio://', '-c', `cli_auth_credentials_store="${credentials}"`, ...overrides], { cwd: options.configRoot, env, stdinGraceMs: 6000, diagnostics:options.diagnostics?event=>options.diagnostics!({...event,provider:'codex'}):undefined });
    const runtime = new CodexRuntime(binding.identity, rpc, join(temporary, 'title-requests'));
    runtime.interaction = { ...conversationInteraction, developerInstructions: (options.interaction ?? interactionPolicy).instructions + '\n必要提问使用 request_user_input。' };
    runtime.participationInstruction = instructionParticipation('interaction-policy',runtime.interaction.developerInstructions);
    runtime.bindingData = binding.data;
    runtime.gateway = gateway; runtime.modelConfig = config; runtime.programVersion = version;
    let abortedClose: Promise<void> | undefined; const abort = () => { abortedClose ??= rpc.close({skipStdinGrace:true}); };
    options.signal?.addEventListener('abort', abort, { once: true }); if (options.signal?.aborted) abort();
    try {
      await rpc.call('initialize', { clientInfo: { name: 'buildr', title: 'Buildr', version: '1.0.0' }, capabilities: { experimentalApi: true } });
      rpc.write({ method: 'initialized', params: {} });
      options.signal?.throwIfAborted(); return runtime;
    } catch (error) { await (abortedClose ?? rpc.close()); throw error; }
    finally { options.signal?.removeEventListener('abort', abort); }
  }
  private reference(contextRef: ContextRef, cwd?: string): string {
    const saved = this.contexts.get(contextRef.id) ?? (typeof contextRef.data?.cwd === 'string' ? contextRef.data.cwd : undefined);
    if (!saved || cwd && saved !== cwd) throw new Error('agent_context_binding_mismatch');
    const { nativeSessionId } = parseReference(String(contextRef.data?.native ?? ''), 'codex', saved, this.bindingIdentity);
    if (nativeSessionId !== contextRef.id) throw new Error('agent_context_binding_mismatch');
    this.contexts.set(contextRef.id, saved); return saved;
  }
  private context(id: string, cwd: string): ContextRef { this.contexts.set(id, cwd); return { id, data: { cwd, native: opaqueReference('codex', id, cwd, this.bindingIdentity) } }; }
  async inspectAccount() {
    if (this.gateway) return { status: 'ready' as const, label: this.gateway.models[0].label, loginMethod: 'Buildr 模型连接' };
    const result = await this.rpc.call('account/read', { refreshToken: false });
    if (result.requiresOpenaiAuth === false) return { status: 'ready' as const, label: 'Codex', loginMethod: '自定义模型连接' };
    return result.account ? { status: 'ready' as const, label: result.account.type === 'chatgpt' ? `ChatGPT${result.account.planType ? ' · ' + result.account.planType : ''}` : 'Codex', loginMethod: result.account.type === 'chatgpt' ? 'ChatGPT' : '原生配置' } : { status: 'not-authenticated' as const };
  }
  private async readAuthFile(): Promise<{ tokens?: { account_id?: unknown; access_token?: unknown } }> {
    const file = join(this.modelConfig!, 'auth.json');
    const info = await lstat(file);
    if (!info.isFile() || info.isSymbolicLink() || info.nlink !== 1) throw new Error('codex_credential_unsafe');
    return JSON.parse(await readFile(file, 'utf8')) as { tokens?: { account_id?: unknown; access_token?: unknown } };
  }
  private async tryReadStoredAccessToken(): Promise<string | undefined> {
    try {
      const data = await this.readAuthFile();
      return typeof data.tokens?.access_token === 'string' && data.tokens.access_token ? data.tokens.access_token : undefined;
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') return undefined;
      if (error instanceof Error && error.message === 'codex_credential_unsafe') throw error;
      return undefined;
    }
  }
  private refreshAuthToken(staleToken?: string): Promise<string | undefined> {
    if (!this.authRefresh) {
      const work = withCodexAuthRefreshLock(this.modelConfig!, async () => {
        const diskToken = await this.tryReadStoredAccessToken();
        if (diskToken && diskToken !== staleToken && !codexTokenExpiringSoon(diskToken)) return diskToken;
        const current = await this.rpc.call('getAuthStatus', { includeToken: true, refreshToken: false });
        if (typeof current.authToken === 'string' && current.authToken && current.authToken !== staleToken && !codexTokenExpiringSoon(current.authToken)) {
          return current.authToken;
        }
        const refreshed = await this.rpc.call('getAuthStatus', { includeToken: true, refreshToken: true });
        return typeof refreshed.authToken === 'string' && refreshed.authToken ? refreshed.authToken : undefined;
      }).catch(error => { throw CodexAccessFailure.from('refresh', error); }).finally(() => {
        if (this.authRefresh === work) this.authRefresh = undefined;
      });
      this.authRefresh = work;
    }
    return this.authRefresh;
  }
  private async resolveAccessToken(): Promise<string | undefined> {
    const diskToken = await this.tryReadStoredAccessToken();
    const auth = await this.rpc.call('getAuthStatus', { includeToken: true, refreshToken: false });
    const rpcToken = typeof auth.authToken === 'string' && auth.authToken ? auth.authToken : undefined;
    if (rpcToken && !codexTokenExpiringSoon(rpcToken)) {
      if (diskToken && diskToken !== rpcToken && !codexTokenExpiringSoon(diskToken)) {
        const diskExp = jwtExpiresAtMs(diskToken);
        const rpcExp = jwtExpiresAtMs(rpcToken);
        if (diskExp !== undefined && (rpcExp === undefined || diskExp > rpcExp)) return diskToken;
      }
      return rpcToken;
    }
    if (diskToken && !codexTokenExpiringSoon(diskToken)) return diskToken;
    return this.refreshAuthToken(rpcToken ?? diskToken);
  }
  async modelIdentity():Promise<string> {
    const data = await this.readAuthFile();
    const id=data.tokens?.account_id; if(typeof id!=='string'||!id)throw new Error('codex_account_identity_missing');
    return 'codex:'+id;
  }
  async requestModel(path:string, init:RequestInit={},expectedIdentity?:string):Promise<Response> {
    if(this.gateway)throw new Error('codex_model_target_invalid');
    let targetPath:string;
    let clientVersion=resolveCodexClientVersion(this.programVersion);
    if(path==='/codex/responses'||path==='/wham/usage'){
      targetPath=path;
    }else if(path.startsWith('/codex/models?client_version=')){
      const requested=path.slice('/codex/models?client_version='.length);
      if(requested.trim()!==requested||!isValidCodexClientVersion(requested))throw new Error('codex_model_target_invalid');
      clientVersion=resolveCodexClientVersion(requested,this.programVersion);
      targetPath=`/codex/models?client_version=${clientVersion}`;
    }else{
      throw new Error('codex_model_target_invalid');
    }
    const token = await this.resolveAccessToken().catch(error => { throw CodexAccessFailure.from('credential', error); });
    if (!token) return new Response(null, { status: 401 });
    const buildInit = async (bearer: string): Promise<RequestInit> => {
      const identity = await this.modelIdentity().catch(error => { throw CodexAccessFailure.from('identity', error); });
      if (expectedIdentity && createHash('sha256').update(identity).digest('hex') !== expectedIdentity) {
        throw new Error('model_identity_conflict');
      }
      return {
        ...init,
        headers: {
          ...Object.fromEntries(new Headers(init.headers)),
          authorization: 'Bearer ' + bearer,
          'chatgpt-account-id': identity.slice(6),
          originator: 'codex_cli_rs',
          'user-agent': `codex_cli_rs/${clientVersion}`,
        },
        redirect: 'error',
      };
    };
    const url = 'https://chatgpt.com/backend-api' + targetPath;
    const response = await fetch(url, await buildInit(token));
    const canReplayBody = init.body === undefined || init.body === null || typeof init.body === 'string' || init.body instanceof Uint8Array;
    if (response.status !== 401 || !canReplayBody) return response;
    const refreshedToken = await this.refreshAuthToken(token).catch(async error => {
      await response.body?.cancel().catch(() => {});
      throw error;
    });
    if (!refreshedToken || refreshedToken === token) return response;
    await response.body?.cancel().catch(() => {});
    return fetch(url, await buildInit(refreshedToken));
  }
  async models() {
    if (this.gateway) return structuredClone(this.gateway.models);
    const result = []; let cursor: string | undefined;
    do {
      const page = await this.rpc.call('model/list', { limit: 100, ...(cursor ? { cursor } : {}) });
      result.push(...(page.data ?? []).filter((model: any) => !model.hidden && typeof model.id === 'string').map((model: any) => modelOptions({ id: model.id, label: model.displayName ?? model.id, ...(model.isDefault === true ? { isDefault: true } : {}) }, model.supportedReasoningEfforts?.map((effort: any) => ({ id: effort.reasoningEffort, label: effort.description ?? effort.reasoningEffort })), model.defaultReasoningEffort)));
      cursor = page.nextCursor ?? undefined;
    } while (cursor && result.length < 1000);
    return result;
  }
  async beginLogin(update: (value: LoginObservation) => void): Promise<void> {
    if (this.gateway) { update({ state: 'failed', diagnostic: 'agent_gateway_login_managed_by_model_account' }); return; }
    await this.cancelLogin();
    let done!: () => void; const ended = new Promise<void>(resolve => { done = resolve; });
    const login = { id: undefined as string | undefined, update, done }; this.login = login; update({ state: 'initializing' });
    try {
      const response = await this.rpc.call('account/login/start', { type: 'chatgpt' }); login.id = response.loginId;
      if (this.login !== login) { if (login.id) await this.rpc.call('account/login/cancel', { loginId: login.id }, 2000).catch(() => {}); return; }
      const url = new URL(response.authUrl);
      if (url.protocol !== 'https:' || !['auth.openai.com', 'auth0.openai.com', 'chatgpt.com', 'login.openai.com'].includes(url.hostname)) throw new Error('codex_login_url_invalid');
      update({ state: 'waiting-browser', url: url.href });
      await bounded(ended, 15 * 60 * 1000, 'agent_login_expired');
    } catch (error) {
      if (this.login === login) {
        this.login = undefined; if (login.id) await this.rpc.call('account/login/cancel', { loginId: login.id }, 2000).catch(() => {});
        update({ state: error instanceof Error && error.message === 'agent_login_expired' ? 'expired' : 'failed', diagnostic: 'codex_login_failed' }); login.done();
      }
    }
  }
  async cancelLogin(): Promise<void> {
    const login = this.login; if (!login) return; this.login = undefined;
    if (login.id) await this.rpc.call('account/login/cancel', { loginId: login.id }, 2000).catch(() => {});
    login.update({ state: 'cancelled' }); login.done();
  }
  async createContext({ cwd, permissionMode }: { cwd: string; permissionMode?: PermissionMode }): Promise<ContextRef> {
    const result = await this.rpc.call('thread/start', { cwd, ephemeral: false, ...this.interaction, ...codexThreadPermissions(permissionMode) });
    if (!result.thread?.id || result.thread.cwd !== cwd) throw new Error('codex_context_identity_mismatch');
    return this.context(result.thread.id, cwd);
  }
  async forkContext(input: ExecutorForkInput): Promise<ContextRef> {
    const source = input.source;
    if (!(source instanceof CodexRuntime)) throw new Error('agent_context_binding_mismatch');
    source.reference(input.contextRef, input.cwd);
    const observed = await codexThreadMetadata(source.rpc, input.contextRef.id, input.cwd);
    const selected = await codexFindTurn(source.rpc, input.contextRef.id, input.executionRef.id);
    if (!selected || selected.status === 'inProgress') throw new Error('agent_fork_boundary_unavailable');
    // A paginated Codex store cannot resolve a foreign CODEX_HOME's thread from
    // path alone. Copy the native-owned opaque rollout into the destination's
    // private store first; Codex, not Buildr, interprets and slices that history.
    // Never link or mutate the original; the imported snapshot is not used for work.
    let importPath: string | undefined;
    // A shared per-connection home already holds the rollout; only a foreign
    // (legacy lease) home needs the opaque copy before Codex can slice it.
    const sameHome = !!source.modelConfig && !!this.modelConfig && await realpath(source.modelConfig) === await realpath(this.modelConfig);
    if (source !== this && !sameHome) {
      if (typeof observed.path !== 'string' || !source.modelConfig || !this.modelConfig) throw new Error('agent_fork_unavailable');
      const filename = await realpath(observed.path), root = await realpath(source.modelConfig);
      const local = relative(root, filename);
      if (!local || isAbsolute(local) || local.startsWith('..' + sep) || !['sessions','archived_sessions'].includes(local.split(sep)[0]!)) throw new Error('agent_context_binding_mismatch');
      const info = await lstat(filename);
      if (!info.isFile() || info.isSymbolicLink()) throw new Error('agent_context_binding_mismatch');
      const parts = local.split(sep).slice(1);
      let directory = join(this.modelConfig, 'sessions');
      await privateDirectories(directory);
      for (const part of parts.slice(0,-1)) { directory = join(directory, part); await privateDirectories(directory); }
      importPath = join(directory, parts.at(-1)!);
      await copyFile(filename, importPath, constants.COPYFILE_EXCL);
      await chmod(importPath, 0o600);
    }
    const forked = await this.rpc.call('thread/fork', {
      threadId: input.contextRef.id, ...(importPath ? { path: importPath } : {}),
      lastTurnId: input.executionRef.id, cwd: input.cwd, ephemeral: false, excludeTurns: true, deferGoalContinuation: true, ...this.interaction,
      ...(this.gateway ? { model: gatewayModel(this.gateway).id, modelProvider: 'buildr-models' } : {}),
    });
    if (!forked.thread?.id || forked.thread.id === input.contextRef.id || forked.thread.cwd !== input.cwd) throw new Error('agent_fork_identity_invalid');
    const ref = this.context(forked.thread.id, input.cwd);
    input.onCreated(ref);
    // Older servers can ignore unknown fields. A paginated boundary read proves
    // the fork without asking either process to hydrate the whole history.
    const boundary = await codexLatestTurn(this.rpc, ref.id);
    if (boundary?.id !== input.executionRef.id) throw new Error('agent_fork_boundary_unavailable');
    return ref;
  }
  async setContextArchived({contextRef, cwd, archived}: {contextRef:ContextRef;cwd:string;archived:boolean}): Promise<'changed'|'unchanged'> {
    this.reference(contextRef, cwd);
    const threadId = contextRef.id;
    const thread = await codexThreadMetadata(this.rpc, threadId, cwd);
    if (typeof thread.path !== 'string') throw new Error('codex_archive_state_unknown');
    const parts = thread.path.split(/[\\/]/);
    if (!parts.includes('archived_sessions') && !parts.includes('sessions')) throw new Error('codex_archive_state_unknown');
    if (parts.includes('archived_sessions') === archived) return 'unchanged';
    const result = await this.rpc.call(archived ? 'thread/archive' : 'thread/unarchive', { threadId });
    if (!archived && result.thread?.id !== threadId) throw new Error('codex_context_identity_mismatch');
    return 'changed';
  }
  async resumeContext({ contextRef, cwd, permissionMode }: { contextRef: ContextRef; cwd: string; permissionMode?: PermissionMode }): Promise<void> {
    this.reference(contextRef, cwd);
    const result = await this.rpc.call('thread/resume', { threadId: contextRef.id, cwd, excludeTurns: true, ...this.interaction, ...(permissionMode === undefined ? {} : codexThreadPermissions(permissionMode)) });
    if (result.thread?.id !== contextRef.id || result.thread.cwd !== cwd) throw new Error('codex_context_identity_mismatch');
  }
  async readHistory({ contextRef, cwd }: { contextRef: ContextRef; cwd: string }): Promise<ExecutorItem[]> {
    this.reference(contextRef, cwd);
    await codexThreadMetadata(this.rpc, contextRef.id, cwd);
    const items: ExecutorItem[] = [];
    const history = new CodexSubagents();
    for (const turn of await codexTurns(this.rpc, contextRef.id)) {
      for (const item of await codexTurnItems(this.rpc, contextRef.id, turn.id)) {
        items.push(...codexItem(item, turn.id, turn.status),...history.observe(contextRef.id,turn.id,item,false));
      }
    }
    return items;
  }
  async readTitle({ contextRef, cwd }: { contextRef: ContextRef; cwd: string }): Promise<string | undefined> {
    this.reference(contextRef, cwd);
    const result = await this.rpc.call('thread/read', { threadId: contextRef.id, includeTurns: false });
    if (result.thread?.id !== contextRef.id || result.thread.cwd !== cwd) throw new Error('codex_context_identity_mismatch');
    return typeof result.thread.name === 'string' ? result.thread.name : undefined;
  }
  private restricted?: ReturnType<typeof restrictedThreads>;
  async restrictedTurn(input: import('../../contracts.ts').RestrictedTurn) {
    if (!this.gateway?.restrictedGeneration || gatewayModel(this.gateway, input.model).tools !== false)
      throw Error('agent_session_account_changed');
    const directory = join(this.titleDirectory, 'restricted');
    await privateDirectories(directory);
    this.restricted ??= restrictedThreads(this.rpc, directory, this.auxiliary);
    return this.restricted.generate({...input, effort:codexEffort(input.effort ?? gatewayModel(this.gateway, input.model).defaultReasoningEffort), tier:undefined});
  }
  async generateTitle(input: ExecutorTitleInput): Promise<string | undefined> {
    this.reference(input.contextRef, input.cwd);
    if (this.gateway) return await generateGatewayTitle(this.gateway, input, 'chat-completions');
    return await generateCodexTitle(this.rpc, input, this.titleDirectory, this.auxiliary, false, codexEffort(input.reasoningEffort));
  }
  async summarizeHandoff(input:ExecutorTitleInput):Promise<string|undefined>{
    this.reference(input.contextRef,input.cwd);
    if(this.gateway)input={...input,model:gatewayModel(this.gateway).id};
    return generateCodexTitle(this.rpc,input,this.titleDirectory,this.auxiliary,true);
  }
  async send(input: ExecutorSendInput): Promise<void> {
    this.reference(input.contextRef, input.cwd);
    if (this.gateway) {
      const effort = gatewayEffort(this.gateway, input.model, input.reasoningEffort);
      if (input.reasoningEffort && !codexEffort(effort)) throw new Error('agent_reasoning_unavailable');
      input = { ...input, model: gatewayModel(this.gateway, input.model).id, reasoningEffort: codexEffort(effort) };
    }
    if (this.turns.get(input.contextRef.id)?.terminal === undefined && this.turns.has(input.contextRef.id)) throw new Error('agent_native_turn_active');
    const previous = this.turns.get(input.contextRef.id);
    if (previous && this.subagents.pending(previous.contextId,previous.id).length) throw new ExecutorInputRejected('agent_native_turn_active');
    let done!: () => void; let reject!: (error: Error) => void;
    const ended = new Promise<void>((resolve, fail) => { done = resolve; reject = fail; }); ended.catch(() => {});
    const turn: ActiveTurn = { contextId: input.contextRef.id, id: '', input, tools: new Map([...(previous?.tools ?? [])].filter(([,tool]) => tool.status !== 'completed')), pending: new Map(), texts: new Map(), done, reject, accepted: false, buffered: [] };
    this.turns.set(turn.contextId, turn);
    try {
      const response = await this.rpc.call('turn/start', { threadId: turn.contextId, clientUserMessageId: input.clientRequestId, input: [{ type: 'text', text: input.text }, ...input.images.map(image => ({ type: 'localImage', path: image.path }))], ...(input.model ? { model: input.model } : {}), effort: input.reasoningEffort ?? null, ...codexTurnPermissions(input.permissionMode, input.cwd) });
      if (!response.turn?.id) throw new Error('codex_turn_identity_missing');
      turn.id = response.turn.id;
      input.onEvent({ type: 'accepted', executionRef: this.rpc.executionRef(turn.id, turn.contextId, this.bindingIdentity, turn.tools.size > 0), inputItemId: response.turn.items?.find((item: any) => item.type === 'userMessage')?.id });
      turn.accepted = true;
      if (turn.tools.size) input.onEvent({ type: 'observation', observation: this.activeObservation(turn) });
      for (const message of turn.buffered.splice(0)) this.turnMessage(turn, message);
      await ended;
    } catch (error) { if (!turn.accepted) { if (previous) this.turns.set(turn.contextId, previous); else this.turns.delete(turn.contextId); } throw error; }
  }
  async supplement(input: ExecutorSupplementInput): Promise<ExecutorInputReceipt> {
    this.reference(input.contextRef, input.cwd);
    const turn = this.turns.get(input.contextRef.id);
    if (!turn?.accepted || turn.terminal || turn.id !== input.executionRef.id) throw new ExecutorInputRejected('agent_supplement_stale');
    const response = await this.rpc.call('turn/steer', { threadId: turn.contextId, expectedTurnId: turn.id, clientUserMessageId: input.clientRequestId, input: [{ type: 'text', text: input.text }, ...input.images.map(image => ({ type: 'localImage', path: image.path }))] });
    if (response.turnId !== turn.id) throw new Error('codex_steer_identity_mismatch');
    return { executionRef: { id: turn.id }, inputItemId: input.clientRequestId };
  }
  private readonly subagents = new CodexSubagents();
  private readonly readingSubagents = new Set<string>();

  private message(message: RpcMessage): void {
    if (message.method === 'buildr/eventConsumerFailed') {
      for (const turn of this.turns.values()) if (!turn.terminal && (!message.params?.threadId || turn.contextId === message.params.threadId)) turn.reject(new NativeObservationError('codex_event_observation_lost', message.params?.diagnostic));
      return;
    }
    if (message.method === 'buildr/transportClosed') { for (const turn of this.turns.values()) if (!turn.terminal) turn.reject(new Error('codex_execution_observation_lost')); return; }
    if (message.method === 'account/login/completed') {
      const login = this.login;
      if (login && message.params?.loginId === login.id) {
        this.login = undefined;
        if (!message.params.success) { login.update({ state: 'failed', diagnostic: 'codex_login_failed' }); login.done(); }
        else { login.update({ state: 'checking' }); void this.inspectAccount().then(account => login.update({ state: account.status === 'ready' ? 'completed' : 'failed' })).catch(() => login.update({ state: 'failed', diagnostic: 'codex_account_unavailable' })).finally(login.done); }
      }
      return;
    }
    const contextId = message.params?.threadId;
    if (this.auxiliary.has(contextId)) return;
    const child = typeof contextId==='string' ? this.subagents.owner(contextId) : undefined;
    const rootTurn = child && this.turns.get(child.root);
    if (child && rootTurn?.accepted && message.id === undefined) {
      const item = message.params?.item;
      const emit = (value: import('../../contracts.ts').ExecutorItem) => rootTurn.input.onEvent({type:'item',item:value});
      if (message.method==='item/started'||message.method==='item/completed') {
        const active=message.method==='item/started';
        for (const value of this.subagents.observe(contextId,child.executionId,item,true)) emit(value);
        for (const value of this.subagents.project(contextId,item,active?'inProgress':'completed')) emit(value);
      }
      if (message.method==='turn/started' || message.method==='turn/completed') {
        const marker=this.subagents.childTurn(contextId,message.params.turn);
        if (marker) {
          emit(marker);
          rootTurn.input.onEvent({type:'observation',observation:this.activeObservation(rootTurn)});
        }
        if (message.method==='turn/completed') this.readSubagent(rootTurn,contextId);
      }
      return;
    }
    const turn = this.turns.get(contextId);
    if (turn) { if (!turn.accepted) turn.buffered.push(message); else this.turnMessage(turn, message); }
    else if (message.id !== undefined && message.method) this.rpc.write({ id: message.id, error: { code: -32601, message: 'Unsupported or inactive Buildr request' } });
  }
  private readSubagent(turn: ActiveTurn, threadId: string): void {
    if (this.readingSubagents.has(threadId) || this.readingSubagents.size >= 8) return;
    this.readingSubagents.add(threadId);
    void this.subagents.read(this.rpc,threadId,turn.input.cwd).then(items=>{
      // Route late results to their original round, never another thread.
      const current=this.turns.get(turn.contextId);
      if (current?.accepted) for (const item of items) current.input.onEvent({type:'item',item});
    }).catch(()=>{/* An unavailable thread leaves the known dispatch intact. */}).finally(()=>this.readingSubagents.delete(threadId));
  }
  private turnMessage(turn: ActiveTurn, message: RpcMessage): void {
    const p = message.params ?? {}; const emit = (event: import('../../contracts.ts').ExecutorEvent) => turn.input.onEvent(withExecutionFault(event));
    if (message.method === 'thread/tokenUsage/updated') {
      if (p.turnId && p.turnId !== turn.id) return;
      const usage = p.tokenUsage;
      const used = usage?.last?.totalTokens;
      const window = usage?.modelContextWindow;
      emit({ type: 'context-usage', cache: codexSessionCache(usage),
        ...(Number.isSafeInteger(used) && used >= 0 ? { usedTokens: used } : {}),
        ...(Number.isSafeInteger(window) && window > 0 ? { windowTokens: window } : {}) });
      return;
    }
    if (message.method === 'thread/name/updated') { if (typeof p.threadName === 'string') emit({ type: 'title', title: p.threadName }); return; }
    if (p.turnId && p.turnId !== turn.id || p.turn?.id && p.turn.id !== turn.id) {
      // A prior command belongs to the same native context, not to this model
      // turn. Keep its exact receipt without letting an old turn end this one.
      const tool = p.item?.id ? turn.tools.get(p.item.id) : undefined;
      if (message.method === 'item/completed' && tool?.processId && tool.executionId === p.turnId) {
        tool.status = 'completed';
        for (const item of codexItem(p.item, tool.executionId, 'completed')) emit({ type: 'item', item });
        emit({ type: 'observation', observation: this.activeObservation(turn) });
      }
      return;
    }
    if (message.method === 'serverRequest/resolved') {
      if ((typeof p.requestId === 'string' || typeof p.requestId === 'number') && turn.pending.delete(String(p.requestId))) {
        emit({ type: 'request-resolved', requestId: String(p.requestId) });
        emit({ type: 'observation', observation: this.activeObservation(turn) });
      }
      return;
    }
    if (message.method === 'error' && !p.willRetry) turn.diagnostic = errorDiagnostic(p.error?.message, this.gateway ? [this.gateway.apiKey] : []);
    if (message.id !== undefined && message.method) {
      const request = codexRequest(String(message.id), message.method, p);
      if (!request) { this.rpc.write({ id: message.id, error: { code: -32601, message: 'Unsupported Buildr request' } }); return; }
      turn.pending.set(request.id, { nativeId: message.id, method: message.method, params: p }); emit({ type: 'request', request }); return;
    }
    if(message.method === 'item/commandExecution/outputDelta' && typeof p.delta === 'string') {
      const tool = turn.tools.get(p.itemId), stream = turn.commandStreams?.get(p.itemId);
      if(tool?.status !== 'running' || tool.executionId !== turn.id || !stream) return;
      const output = nativePreview(stream.output + p.delta);
      if(output === stream.output) return;
      stream.output = output;
      for(const item of codexItem({type:'commandExecution',id:p.itemId,command:stream.command,aggregatedOutput:stream.output,status:'inProgress'},turn.id,'inProgress')) emit({type:'item',item});
      return;
    }
    if (message.method === 'item/agentMessage/delta') {
      const text = (turn.texts.get(p.itemId) ?? '') + String(p.delta ?? ''); turn.texts.set(p.itemId, text);
      emit({ type: 'item', item: { id: p.itemId, kind: 'message', role: 'assistant', text, executionId: turn.id, status: 'running' } });
    }
    if (message.method === 'item/started' || message.method === 'item/completed') {
      const item = p.item;
      for (const value of this.subagents.observe(turn.contextId,turn.id,item,!turn.terminal)) emit({type:'item',item:value});
      if (item?.type==='collabAgentToolCall' && item.senderThreadId===turn.contextId && message.method==='item/completed' && Array.isArray(item.receiverThreadIds)) {
        for (const child of item.receiverThreadIds.slice(0,64)) if (this.subagents.owner(child)?.parent===turn.contextId) this.readSubagent(turn,child);
      }
      if (item?.type === 'contextCompaction'  && typeof item.id === 'string' && !turn.terminal) {
        if (message.method === 'item/started' && turn.contextCompaction?.id !== item.id) turn.contextCompaction = {id:item.id,startedAt:new Date().toISOString()};
        if (message.method === 'item/completed' && turn.contextCompaction?.id === item.id) delete turn.contextCompaction;
      }
      if (item?.type === 'commandExecution') {
        turn.tools.set(item.id, {id:item.id,label:'命令',status:message.method === 'item/completed'?'completed':'running',processId:item.processId,executionId:turn.id});
        if(message.method === 'item/completed') turn.commandStreams?.delete(item.id);
        else {
          turn.commandStreams ??= new Map();
          if(turn.commandStreams.size < 128) turn.commandStreams.set(item.id,{command:nativePreview(String(item.command ?? '')),output:''});
        }
      }
      else if (item?.type === 'fileChange' || item?.type === 'mcpToolCall') turn.tools.set(item.id, { id: item.id, label: item.type === 'fileChange' ? '修改文件' : String(item.tool ?? '工具'), status: message.method === 'item/completed' ? 'completed' : 'running', executionId: turn.id });
      for (const safe of codexItem(item, turn.id, message.method === 'item/completed' ? 'completed' : 'inProgress')) {
        if (item.type === 'imageGeneration') turn.tools.set(item.id,{id:item.id,label:'生成图片',executionId:turn.id,
          status:safe.status==='running'?'running':safe.status==='unknown'?'unknown':'completed'});
        emit({type:'item',item:safe});
      }
      emit({ type: 'observation', observation: this.activeObservation(turn) });
    }
    if (message.method === 'turn/completed') {
      this.subagents.endWait(turn.contextId);
      turn.terminal = p.turn?.status === 'completed' ? 'completed' : p.turn?.status === 'interrupted' ? 'stopped' : 'failed';
      if (turn.terminal === 'failed') {
        const message = errorDiagnostic(p.turn?.error?.message, this.gateway ? [this.gateway.apiKey] : []) ?? turn.diagnostic;
        turn.diagnostic = message ? `Codex · ${turn.tools.size ? '工具调用后' : '本轮执行'}：${message}` : 'codex_turn_failed';
      } else turn.diagnostic = undefined;
      try {
        for (const request of turn.pending.keys()) emit({ type: 'request-resolved', requestId: request }); turn.pending.clear();
        emit({ type: 'completed', status: turn.terminal, ...(turn.diagnostic ? { diagnostic: turn.diagnostic } : {}) });
        // Recovered observers can outlive send's rejected wait.
        emit({ type: 'observation', observation: this.activeObservation(turn) });
      } finally { turn.done(); } // A local terminal projection failure cannot strand send.
    }
  }
  private activeObservation(turn: ActiveTurn): ExecutorObservation {
    const children = this.subagents.pending(turn.contextId,turn.id);
    const tools = [...turn.tools.values()].map(({ processId, executionId, ...tool }) => ({ ...tool, canStop: Boolean(processId) && tool.status === 'running' }));
    for (const [,child] of children) tools.push({id:child.marker.subagent!.key,label:child.marker.subagent!.label,
      status:this.rpc.closed?'unknown':'running',canStop:false});
    const requests = [...turn.pending].flatMap(([id, pending]) => codexRequest(id, pending.method, pending.params) ?? []);
    const canContinue = !children.length && turn.terminal === 'completed' && !turn.pending.size && tools.some(tool => tool.status === 'running') && [...turn.tools.values()].every(tool => tool.status === 'completed' || tool.status === 'running' && Boolean(tool.processId));
    return { ...(children.length ? {backgroundWork:true}:{}), waitingSubagents:turn.terminal?[]:this.subagents.waiting(turn.contextId), contextCompaction: turn.terminal ? null : turn.contextCompaction ?? null, canContinue, status: turn.terminal ? tools.some(tool => tool.status === 'running') ? 'tools-active' : tools.some(tool => tool.status === 'unknown') ? 'unknown' : turn.terminal === 'stopped' ? 'stopped' : 'idle' : requests.some(blocksExecution) ? 'waiting' : 'running', executionRef: this.rpc.executionRef(turn.id, turn.contextId, this.bindingIdentity, children.length>0 || [...turn.tools.values()].some(tool => Boolean(tool.processId) && tool.status !== 'completed')), tools, requests, ...(turn.terminal === 'failed' && turn.diagnostic ? { diagnostic: turn.diagnostic } : {}) };
  }
  async observe({ contextRef, executionRef, knownItems }: { contextRef: ContextRef; executionRef?: ExecutionRef; knownItems?: readonly ExecutorItem[] }): Promise<ExecutorObservation> {
    this.reference(contextRef);
    const turn = this.turns.get(contextRef.id);
    if (turn && (!executionRef || executionRef.id === turn.id)) { if (turn.terminal) { await this.refreshTerminals(turn); await this.refreshChildren(turn); } return this.activeObservation(turn); }
    const thread = await codexThreadMetadata(this.rpc, contextRef.id);
    const exact = executionRef ? await codexFindTurn(this.rpc, contextRef.id, executionRef.id) : await codexLatestTurn(this.rpc, contextRef.id);
    if (!exact) return { status: 'unknown', tools: [], diagnostic: 'codex_turn_not_observed' };
    const exactItems = await codexTurnItems(this.rpc, contextRef.id, exact.id);
    let unsettled: Awaited<ReturnType<typeof codexUnsettledTools>> = [];
    if (exact.status === 'interrupted') {
      try { unsettled = await codexUnsettledTools(thread.path, this.modelConfig!, contextRef.id, exact.id);
        const received = new Set((knownItems ?? []).filter(item => item.kind === 'tool' && item.executionId === exact.id && ['completed', 'failed'].includes(item.status ?? '') && !/Process running with session ID/.test(item.text)).map(item => item.id));
        for (const item of exactItems) {
          if (['commandExecution', 'fileChange', 'mcpToolCall'].includes(item.type) && ['completed', 'failed', 'declined'].includes(item.status)) received.add(item.id);
        }
        unsettled = unsettled.filter(tool => !received.has(tool.id)); }
      catch { return { status: 'unknown', executionRef: { id: exact.id }, tools: [], diagnostic: 'codex_recovery_history_unconfirmed' }; }
    }
    // A historical running marker alone is not liveness. Without a verified
    // terminal receipt, do not promote it to a completed cold execution.
    const history = new CodexSubagents();
    for (const item of exactItems) history.observe(contextRef.id,exact.id,item,true);
    for (const [,child] of history.pending(contextRef.id,exact.id)) {
      const {key,label}=child.marker.subagent!;
      if (knownItems?.some(item=>item.executionId===exact.id && item.subagent?.key===key &&
        ['completed','failed','stopped'].includes(item.subagent.status))) continue;
      unsettled.push({id:key,label,status:'unknown',canStop:false});
    }
    for (const item of exactItems) if (item.type==='imageGeneration' && codexItem(item,exact.id,exact.status)[0]?.status==='unknown') {
      unsettled.push({id:item.id,label:'生成图片',status:'unknown',canStop:false});
    }
    return { status: exact.status === 'inProgress' || unsettled.length && exact.status === 'completed' ? 'unknown' : exact.status === 'interrupted' ? 'stopped' : 'idle', executionRef: executionRef ?? { id: exact.id }, tools: [...new Map([...unsettled, ...exactItems.filter((item: any) => ['commandExecution', 'fileChange', 'mcpToolCall'].includes(item.type) && !['completed', 'failed', 'declined'].includes(item.status)).map((item: any) => ({ id: item.id, label: item.type === 'mcpToolCall' ? String(item.tool ?? '工具') : '命令', status: 'unknown' as const, canStop: false }))].map(tool => [tool.id, tool])).values()] };
  }
  async canRelease({contextRef,executionRef}:{contextRef:ContextRef;executionRef:ExecutionRef}):Promise<boolean|{executionState:'ended'|'unknown'}>{
    this.reference(contextRef);
    const turn=this.turns.get(contextRef.id);
    if(turn&&turn.id!==executionRef.id||this.auxiliary.size||this.login)return false;
    const exited=this.rpc.child.exitCode!==null||this.rpc.child.signalCode!==null;
    if(!exited&&[...this.turns.values()].some(value=>value.pending.size||!value.terminal&&value.id!==executionRef.id))return false;
    if(turn?.pending.size || turn && !exited && this.subagents.pending(turn.contextId,turn.id).length)return false;
    if(turn?.terminal&&!this.rpc.closed)await this.refreshTerminals(turn);
    // A PTY handle cannot retain this backend after its control process has gone.
    // The command may continue independently: preserve unknown execution/results.
    const ref=turn&&!exited?this.rpc.executionRef(turn.id,turn.contextId,this.bindingIdentity,[...turn.tools.values()].some(tool=>Boolean(tool.processId)&&tool.status!=='completed')):{...executionRef,data:executionRef.data?{...executionRef.data,backgroundWork:false}:undefined};
    return this.rpc.control.releaseExecution(ref,contextRef.id,this.bindingIdentity,{ended:Boolean(turn?.terminal),executionState:turn?.terminal&&!this.subagents.pending(turn.contextId,turn.id).length&&[...turn.tools.values()].every(tool=>tool.status==='completed')?'ended':'unknown',channelClosed:this.rpc.closed});
  }
  async reply({ contextRef, executionRef, requestId, answer }: { contextRef: ContextRef; executionRef: ExecutionRef; requestId: string; answer: unknown }): Promise<void> {
    this.reference(contextRef); const turn = this.turns.get(contextRef.id); const pending = turn?.pending.get(requestId);
    if (!turn || turn.id !== executionRef.id || !pending || turn.terminal) throw new Error('agent_request_stale');
    let result: any;
    if (pending.method === 'item/tool/requestUserInput') {
      if (!answer || typeof answer !== 'object') throw new Error('agent_question_answer_invalid');
      const provided = answer as Record<string, unknown>; const answers: Record<string, { answers: string[] }> = {};
      for (const question of pending.params.questions ?? []) {
        const value = provided[question.id]; const selected = Array.isArray(value) ? value : typeof value === 'string' ? [value] : undefined;
        if (!selected?.length || selected.some(item => typeof item !== 'string')) throw new Error('agent_question_answer_invalid');
        answers[question.id] = { answers: selected as string[] };
      }
      result = { answers };
    } else {
      const approved = answer === 'approve' || answer === 'accept'; const denied = answer === 'deny' || answer === 'decline';
      if (!approved && !denied) throw new Error('agent_approval_answer_invalid');
      if (pending.method === 'item/permissions/requestApproval') {
        const requested = pending.params.permissions ?? {};
        result = { permissions: approved ? { ...(requested.network ? { network: requested.network } : {}), ...(requested.fileSystem ? { fileSystem: requested.fileSystem } : {}) } : {}, scope: 'turn' };
      } else result = { decision: approved ? 'accept' : 'decline' };
    }
    this.rpc.write({ id: pending.nativeId, result }); turn.pending.delete(requestId); turn.input.onEvent({ type: 'request-resolved', requestId });
  }
  async endQuestionWait(input: { contextRef: ContextRef; executionRef: ExecutionRef; requestIds: string[] }): Promise<ExecutorObservation | undefined> {
    this.reference(input.contextRef);
    const turn = this.turns.get(input.contextRef.id);
    if (!turn || turn.id !== input.executionRef.id || !turn.accepted || turn.terminal) return;
    await this.refreshTerminals(turn);
    const requests = [...turn.pending].map(([id, pending]) => codexRequest(id, pending.method, pending.params));
    if (this.turns.get(input.contextRef.id) !== turn || turn.terminal || !requests.length ||
        requests.some(request => !request || request.kind !== 'question' || !input.requestIds.includes(request.id)) ||
        this.subagents.pending(turn.contextId,turn.id).length ||
        [...turn.tools.values()].some(tool => tool.status !== 'completed')) return;
    // Question-only model interruption is deliberately not stop(): no background
    // terminal clean/terminate request may be issued by this primitive.
    await this.rpc.call('turn/interrupt', { threadId: input.contextRef.id, turnId: turn.id }, 5000);
    const deadline = Date.now() + 5000;
    while (!turn.terminal && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 10));
    if (!turn.terminal) throw new Error('codex_question_wait_release_unknown');
    return this.activeObservation(turn);
  }
  async stop({ contextRef, executionRef, toolId }: { contextRef: ContextRef; executionRef: ExecutionRef; toolId?: string }): Promise<ExecutorObservation> {
    this.reference(contextRef); const turn = this.turns.get(contextRef.id);
    if (!turn || turn.id !== executionRef.id) {
      if (toolId) return { status: 'unknown', tools: [], diagnostic: 'codex_exact_live_turn_unavailable' };
      return this.observe({ contextRef, executionRef });
    }
    const interrupt = !turn.terminal && !toolId ? this.rpc.call('turn/interrupt', { threadId: contextRef.id, turnId: turn.id }, 5000) : Promise.resolve();
    if (turn.terminal && !toolId) turn.terminal = 'stopped'; // An unconfirmed whole-run stop must not release queued input.
    // Stop known exact processes immediately, without putting terminal-list
    // observation ahead of cancellation. Unknown observations retain identity.
    const selected = [...turn.tools.values()].filter(tool => (toolId ? tool.status === 'running' && tool.id === toolId : tool.status !== 'completed'));
    if (toolId && !selected.some(tool => tool.processId)) throw new Error('codex_exact_tool_stop_unavailable');
    const [interrupted] = await Promise.allSettled([interrupt,...(!toolId?[this.refreshChildren(turn,true)]:[]),...selected.filter(tool=>tool.processId).map(async tool => {
      try { await this.rpc.call('thread/backgroundTerminals/terminate', { threadId: contextRef.id, processId: tool.processId }, 4000); }
      catch { tool.status = 'unknown'; }
    })]);
    if(interrupted!.status==='rejected')throw interrupted.reason;
    return await this.observe({ contextRef, executionRef });
  }
  private async refreshChildren(turn:ActiveTurn, stop=false): Promise<void> {
    if (this.rpc.closed) return;
    const pending=this.subagents.pending(turn.contextId,turn.id);
    await Promise.allSettled(pending.map(async ([id,child])=>{
      const original=child.marker;
      await codexThreadMetadata(this.rpc,id,turn.input.cwd);
      const native=await codexLatestTurn(this.rpc,id);
      if (!native?.id || this.turns.get(turn.contextId)!==turn || child.marker.subagent?.status!=='running' ||
          (child.turnId ? child.turnId!==native.id : child.marker!==original)) return;
      const marker=this.subagents.childTurn(id,native);
      if (marker) {
        turn.input.onEvent({type:'item',item:marker});
        turn.input.onEvent({type:'observation',observation:this.activeObservation(turn)});
        this.readSubagent(turn,id);
      } else if (stop && native.status==='inProgress' && child.turnId===native.id) {
        await this.rpc.call('turn/interrupt',{threadId:id,turnId:native.id},5000);
      }
    }));
  }
  private async refreshTerminals(turn: ActiveTurn): Promise<void> {
    const ownCommands = [...turn.tools.values()].filter(tool => tool.processId);
    if (!ownCommands.length) return;
    try {
      const native = await this.rpc.call('thread/backgroundTerminals/list', { threadId: turn.contextId, limit: 100 }, 4000);
      if (!Array.isArray(native.data) || native.nextCursor) { for (const tool of ownCommands) tool.status = 'unknown'; return; }
      for (const tool of ownCommands) {
        const live = native.data.some((terminal: any) => terminal.itemId === tool.id && terminal.processId === tool.processId);
        tool.status = live ? 'running' : 'completed';
      }
    } catch { for (const tool of ownCommands) tool.status = 'unknown'; }
  }
  async canReclaimStorage(): Promise<boolean> {
    const pid = this.rpc.child.pid;
    return Boolean(this.rpc.closed && pid && await ownedProcessGroupIdle(pid));
  }
  async close(): Promise<void> {
    await this.restricted?.close();
    await this.cancelLogin();
    const active = [...this.turns.values()].filter(turn => !turn.terminal || this.subagents.pending(turn.contextId,turn.id).length || [...turn.tools.values()].some(tool => tool.status === 'running'));
    await bounded(Promise.allSettled(active.map(turn => this.stop({ contextRef: turn.input.contextRef, executionRef: { id: turn.id } }))), 2500).catch(() => {});
    for (const turn of active) if (!turn.terminal) turn.reject(new Error('agent_native_process_closed'));
    await this.rpc.close();
  }
}

function codexRequest(id: string, method: string, params: any): ExecutorRequest | undefined {
  if (method === 'item/tool/requestUserInput') return { id, kind: 'question', blocking: params.isBlocking !== false, title: '需要你的回复', questions: (params.questions ?? []).map((question: any) => ({ id: question.id, label: String(question.question ?? question.header ?? ''), allowOther: Boolean(question.isOther), options: question.options?.map((option: any) => ({ id: option.label, label: option.label, ...(typeof option.description === 'string' ? { description: option.description } : {}) })) })) };
  if (method === 'item/permissions/requestApproval') return { id, kind: 'approval', title: '允许本轮所列权限？', description: String(params.reason ?? '') + '\n' + JSON.stringify(params.permissions ?? {}), options: [{ id: 'approve', label: '允许本轮所列权限' }, { id: 'deny', label: '拒绝' }] };
  if (method === 'item/commandExecution/requestApproval' || method === 'item/fileChange/requestApproval') return { id, kind: 'approval', title: method === 'item/fileChange/requestApproval' ? '允许修改文件？' : '允许运行命令？', description: String(params.command ?? params.reason ?? ''), options: [{ id: 'approve', label: '允许本次' }, { id: 'deny', label: '拒绝' }] };
  return undefined;
}

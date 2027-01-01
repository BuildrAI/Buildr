import {GenerationWindow} from './generation-window.ts';
import { HarnessCallerClient } from './caller-client.ts';
import { pendingConversationSummary } from '../domain/pending-summary.ts';
import { conversationEventDecoder, type TransferEvent } from '../domain/conversation-transfer.ts';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import type { AgentHostCapabilities, AgentLifecycleContract, AgentProcessIdentity, AgentProcessStatus, AgentRuntimeUnit, HarnessCaller, ExecutionScopeRef, SourceContinuationPolicy } from '../execution-contracts.ts';
import { AGENT_EXECUTION_CONTRACTS } from '../execution-contracts.ts';
import { AgentServiceError } from '../domain/agent-state.ts';
import { exposeAgentHost } from './host-channel.ts';
import { OPERATION_NAMES } from './operations.ts';
import type { AgentOperations, AgentSubscription } from './operations.ts';
import { claim, controlRoot, live, readLock, readPrivate, readProcessRecord, readProcessInstances, writePrivate } from './ownership.ts';
import type { ProcessRecord } from './ownership.ts';
import { canRunParallel, prepareAgentRuntime } from './runtime-unit.ts';
import { prepareAgentRuntimeAsync } from './runtime-preparation.ts';
import { launchAgentProcessHandle, resumeAgentHandoff } from './handoff.ts';
import { pruneExitedLaunchdJobs, type DetachedProcessHandle } from './detached-launch.ts';
import { request, privateToken } from './transport.ts';
import { PendingSendRepository } from '../persistence/pending-send-repository.ts';
import { normalizeSendDraft } from '../domain/send-draft.ts';
import { validateOperation } from './operations.ts';

/** These projections can be served without registering a host callback. */
const LOCAL_READS = new Set([
  'conversations.listAll', 'conversations.titlesWithin', 'conversations.searchWithin', 'conversations.listChildren', 'conversations.activityEpoch',
  'conversations.pending', 'conversations.pendingSummary', 'connections.list',
  'models.accounts.list', 'models.catalog.list',
]);

export interface AgentProcessConnectionOptions {
  dataRoot: string;
  profileId: string;
  sourceId: string;
  /** Explicit v2 negotiation. Omitted callers retain the v1 same-source contract. */
  caller?: HarnessCaller;
  host?: AgentHostCapabilities;
  runtime?: AgentRuntimeUnit;
  autoContinueInterrupted?: boolean;
  legacySourceId?: string;
  /** Activation owners wait; ordinary clients retain old-run controls during an update. */
  requireRuntime?: boolean;
  /** v1 preserves automatic alignment; new product clients explicitly reuse. */
  adoptRuntime?: boolean;
  activationTimeoutMs?: number;
  /** Cancels initialization only; disconnecting never cancels retained executions. */
  signal?: AbortSignal;
}
const pause = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));
async function reclaimAbortedLaunch(dataRoot: string, launched: number | DetachedProcessHandle): Promise<void> {
  // Cancellation can arrive after spawn but before the child publishes its
  // ownership record. There is no record for a later owner to stop, so the
  // launcher must reap the exact process group or isolated job it just created.
  const pid = typeof launched === 'number' ? launched : launched.pid;
  const handle = typeof launched === 'number' ? null : launched;
  if (!Number.isInteger(pid) || pid <= 1) {
    handle?.bootout();
    return;
  }
  if (readProcessInstances(dataRoot).some(record => record.identity.pid === pid)) return;
  if (handle && handle.isolationMode !== 'direct') {
    handle.bootout();
    for (let attempt = 0; attempt < 20 && live(pid); attempt++) await pause(50);
  }
  if (live(pid)) {
    try { process.kill(process.platform === 'win32' ? pid : -pid, 'SIGTERM'); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error; }
    for (let attempt = 0; attempt < 20 && live(pid); attempt++) await pause(50);
  }
  if (live(pid)) {
    try { process.kill(process.platform === 'win32' ? pid : -pid, 'SIGKILL'); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error; }
    for (let attempt = 0; attempt < 20 && live(pid); attempt++) await pause(50);
  }
  if (live(pid)) throw new AgentServiceError('agent_process_stop_unconfirmed', '启动取消后的执行后台停止未确认。', 409);
}
function matches(identity: AgentProcessIdentity, options: Pick<AgentProcessConnectionOptions, 'dataRoot' | 'profileId'>): void {
  if (!identity || identity.dataRoot !== path.resolve(options.dataRoot) || identity.profileId !== options.profileId || Object.entries(AGENT_EXECUTION_CONTRACTS).some(([key, value]) => identity.contracts?.[key as keyof typeof AGENT_EXECUTION_CONTRACTS] !== value)) throw new AgentServiceError('agent_process_identity_mismatch', '执行后台来源或契约不匹配，未接管已有实例。', 409);
}
async function healthy(record: ProcessRecord, options: AgentProcessConnectionOptions): Promise<boolean> {
  matches(record.identity, options);
  try {
    const identity = await request(record.origin, record.token, '/identity', undefined, AbortSignal.timeout(1000)); matches(identity, options);
    if (identity.instanceId !== record.identity.instanceId || identity.generation !== record.identity.generation || identity.pid !== record.identity.pid || identity.runtime?.digest !== record.identity.runtime.digest) throw new AgentServiceError('agent_process_identity_mismatch', '地址上的执行后台与准确持有身份不符，未接管。', 409);
    return true;
  }
  catch (error) { if (error instanceof AgentServiceError && error.code === 'agent_process_identity_mismatch') throw error; return false; }
}
/** Observe an existing coordinator without preparing, launching, adopting or
 * reconnecting it. An unknown activation outcome must not replay activation. */
export async function observeAgentProcess(input: {dataRoot: string; profileId: string}): Promise<AgentProcessStatus | undefined> {
  const record = readProcessRecord(input.dataRoot);
  if (!record) return;
  matches(record.identity, input);
  if (!live(record.identity.pid)) return;
  const status: AgentProcessStatus = await request(record.origin, record.token, '/status', undefined, AbortSignal.timeout(3000));
  matches(status.identity, input);
  const current = readProcessRecord(input.dataRoot);
  if (status.identity.instanceId !== record.identity.instanceId || status.identity.generation !== record.identity.generation
    || status.identity.pid !== record.identity.pid || current?.identity.instanceId !== record.identity.instanceId) {
    throw new AgentServiceError('agent_process_identity_mismatch', '后台观察期间身份发生变化，未重发更新。', 409);
  }
  return status;
}
async function claimStartup(dataRoot: string, signal?: AbortSignal): Promise<ReturnType<typeof claim>> {
  for (let i = 0; i < 200; i++) {
    signal?.throwIfAborted();
    try { return claim(dataRoot, 'startup'); }
    catch (error) { if (!(error instanceof AgentServiceError) || error.code !== 'agent_process_owned') throw error; await pause(100); }
  }
  throw new AgentServiceError('agent_process_start_busy', '执行后台启动尚未完成。', 503);
}
async function ensure(options: AgentProcessConnectionOptions, resolveRuntime: (signal?: AbortSignal) => Promise<AgentRuntimeUnit>, initialStartup?: ReturnType<typeof claim>): Promise<ProcessRecord> {
  let startup = initialStartup;
  try {
    options.signal?.throwIfAborted();
    const current = readProcessRecord(options.dataRoot);
    if (current && await healthy(current, options)) return current;
    startup ??= await claimStartup(options.dataRoot, options.signal);
    let resumed = false;
    for (let i = 0; i < 200; i++) {
      options.signal?.throwIfAborted();
      const record = readProcessRecord(options.dataRoot);
      if (record && await healthy(record, options)) return record;
      const owner = readLock(options.dataRoot, 'owner');
      const pendingFile = path.join(controlRoot(options.dataRoot), 'pending.json');
      const pending = readPrivate<{state:string;coordinatorPid?:number;handoffFile?:string;runtime?:AgentRuntimeUnit}>(pendingFile);
      if (pending?.state === 'switching' && pending.coordinatorPid && !live(pending.coordinatorPid) && (!owner || !live(owner.pid))) {
        if (resumed || !pending.handoffFile) throw new AgentServiceError('agent_handoff_release_unconfirmed', '版本交接进程已退出但结果未确认；原资料与版本保留，请核对后重试。', 503);
        const coordinatorPid = resumeAgentHandoff(options.dataRoot,pending.handoffFile);
        writePrivate(pendingFile,{...pending,coordinatorPid}); resumed = true;
      }
      if ((!owner || !live(owner.pid)) && pending?.state !== 'switching') {
        // A stale record is not proof of a live owner. The new process reclaims only an exact dead lock.
        const retained=readProcessInstances(options.dataRoot).filter(candidate=>!candidate.stopped&&live(candidate.identity.pid));
        let runtime=pending?.runtime&&['waiting','parallel-starting','adopted'].includes(pending.state)?pending.runtime:record?.identity.runtime??await resolveRuntime(options.signal);
        if(retained.some(candidate=>!canRunParallel(candidate.identity.runtime,runtime)))runtime=record?.identity.runtime??retained[0]!.identity.runtime;
        options.signal?.throwIfAborted();
        const launched = launchAgentProcessHandle({ dataRoot: path.resolve(options.dataRoot), profileId: options.profileId, runtime, token: privateToken(), legacySourceId: options.legacySourceId, autoContinueInterrupted: options.autoContinueInterrupted });
        // Give the successor time to claim before another loop considers launching.
        try {
          for (let attempt = 0; attempt < 200; attempt++) {
            options.signal?.throwIfAborted();
            const started = readProcessRecord(options.dataRoot);
            if (started && await healthy(started, options)) return started;
            await pause(100);
          }
        } catch (error) {
          if (options.signal?.aborted) await reclaimAbortedLaunch(options.dataRoot, launched);
          throw error;
        }
        break;
      }
      await pause(100);
    }
    throw new AgentServiceError('agent_process_start_unconfirmed', '执行后台未确认就绪；已有记录保留。', 503);
  } finally { startup?.release(); }
}

export interface AgentProcessConnection {
  operations: AgentOperations;
  sourcePolicy: { read(sourceId: string): Promise<SourceContinuationPolicy>; configure(sourceId: string, input: {expectedRevision: string; autoContinueInterrupted: boolean}): Promise<SourceContinuationPolicy> };
  scopeCatalog(): Promise<{scopes: Array<{key: string; ref: ExecutionScopeRef; authority: 'builtin' | 'registered' | 'offline';name?:string;rootPath?:string}>}>;
  /** First-party local directory registration; never accepts a programmatic bearer token. */
  directories: { workbench(operation: string, input: Record<string, unknown>): Promise<unknown>; preview(input:{conversationId:string;path:string}):Promise<import('../application/local-file-preview.ts').LocalFilePreview>; list(): Promise<import('../application/directory-host.ts').HarnessDirectory[]>; register(path: string, name?: string): Promise<import('../application/directory-host.ts').HarnessDirectory> };
  web:{rebind(input:{expectedEndpointId:string;expectedPort:number;expectedGeneration:string;port:number}):Promise<import('./web-endpoint.ts').HarnessWebStatus>;restart(input:{expectedGeneration:string}):Promise<ReturnType<typeof import('../interfaces/http/runtime-status.ts').agentRuntimeStatus>>;status():Promise<import('./web-endpoint.ts').HarnessWebStatus>;enable(input?:{port?:number;developmentRoot?:string|null}):Promise<import('./web-endpoint.ts').HarnessWebStatus>;login():Promise<{url:string;expiresAt:number;endpointId:string}>};
  lifecycle: AgentLifecycleContract;
  /** Runtime unit this client ships; a different running unit is a version-alignment window. */
  runtime: AgentRuntimeUnit;
  disconnect(): Promise<void>;
}
/** Product-neutral connection: opening an entry never implicitly activates its package. */
export function connectHarnessProcess(input: AgentProcessConnectionOptions): Promise<AgentProcessConnection> {
  return connectAgentProcess({...input, adoptRuntime: false});
}

export async function connectAgentProcess(input: AgentProcessConnectionOptions): Promise<AgentProcessConnection> {
  input.signal?.throwIfAborted();
  const dataRoot = path.resolve(input.dataRoot);
  const hasRecord = Boolean(readProcessRecord(dataRoot));
  // Cold preparation is part of isolated startup, before instance.json exists.
  // Retain its existing startup lock until the actual backend confirms ownership.
  const initialStartup = !hasRecord ? await claimStartup(dataRoot, input.signal) : undefined;
  let resolvedRuntime: AgentRuntimeUnit | undefined = input.runtime;
  const resolveRuntime = async (signal?: AbortSignal): Promise<AgentRuntimeUnit> => {
    if (resolvedRuntime) return resolvedRuntime;
    resolvedRuntime = await prepareAgentRuntimeAsync({ dataRoot }, signal);
    return resolvedRuntime;
  };
  const needsUpfrontRuntime = !resolvedRuntime && (!hasRecord || Boolean(input.requireRuntime) || input.adoptRuntime !== false);
  let host: Awaited<ReturnType<typeof exposeAgentHost>> | undefined;
  try {
    if (needsUpfrontRuntime) await resolveRuntime(input.signal);
    input.signal?.throwIfAborted();
    host = input.host ? await exposeAgentHost(input.sourceId, input.host) : undefined;
  } catch(error) { initialStartup?.release(); throw error; }
  const options = { ...input, legacySourceId: input.legacySourceId ?? 'buildr', dataRoot };
  const callerTransport = new HarnessCallerClient(input.caller);
  const sendTo = async (candidate: ProcessRecord, route: string, value?: unknown, signal?: AbortSignal) => {
    const endpoint = await callerTransport.endpoint(candidate, route, value);
    return request(candidate.origin, endpoint.token, endpoint.route, endpoint.input, signal);
  };
  let record: ProcessRecord, closed = false, reconnect = false;
  let requestedDigest: string | undefined, requestedRuntime: AgentRuntimeUnit | undefined;
  const pendingSends = new PendingSendRepository(path.join(options.dataRoot,'agent-service'));
  const withPending = (value: any): any => {
    if (!value || typeof value !== 'object') return value;
    if (typeof value.id==='string' && typeof value.workspaceId==='string' && Array.isArray(value.entries)) return {...value,pendingSend:pendingSends.view(pendingSends.read(value.workspaceId,value.id))};
    if (value.conversation) return {...value,conversation:withPending(value.conversation)};
    if (Array.isArray(value.conversations)) return {...value,conversations:value.conversations.map(withPending)};
    return value;
  };
  const attached = new Map<string, ProcessRecord>();
  const attaching = new Map<string, Promise<void>>();
  let connecting: Promise<ProcessRecord> | undefined;
  const subscriptions = new Set<AbortController>(), generating = new Map<string, ProcessRecord>();
  async function attachHost(candidate: ProcessRecord): Promise<void> {
    if (!host) return;
    if (closed) throw new AgentServiceError('agent_process_client_closed', '执行后台连接已释放。', 503);
    const instanceId = candidate.identity.instanceId;
    const pending = attaching.get(instanceId);
    if (pending) return pending;
    const registration = sendTo(candidate, '/host/attach', {
      peer: host.peer, autoContinueInterrupted: options.autoContinueInterrupted,
    }, AbortSignal.timeout(10_000)).then(() => {
      attached.set(instanceId, candidate);
    }).catch(error => {
      if (error instanceof AgentServiceError) throw error;
      // Registration failed before dispatch; no business operation was sent.
      throw new AgentServiceError('agent_host_unavailable', '执行后台宿主连接尚未确认，本次操作尚未发送，原记录与输入已保留。', 503);
    }).finally(() => { attaching.delete(instanceId); });
    attaching.set(instanceId, registration);
    return registration;
  }
  async function connected(): Promise<ProcessRecord> {
    if (closed) throw new AgentServiceError('agent_process_client_closed', '执行后台连接已释放。', 503);
    if (connecting) return connecting;
    connecting = (async () => {
      const observed = readProcessRecord(options.dataRoot);
      if (reconnect || !record || !observed || observed.identity.instanceId !== record.identity.instanceId ||
          observed.identity.runtime.digest !== record.identity.runtime.digest) { record = await ensure(options, resolveRuntime); reconnect = false; }
      matches(record.identity, options);
      if(requestedDigest===record.identity.runtime.digest||readProcessInstances(options.dataRoot).some(candidate=>candidate.identity.runtime.digest===requestedDigest&&(candidate.retiring||candidate.stopped))){requestedDigest=undefined;requestedRuntime=undefined;}
      if (host) for (const candidate of readProcessInstances(options.dataRoot).filter(candidate=>!candidate.stopped&&live(candidate.identity.pid))) {
        matches(candidate.identity, options);
        if (attached.has(candidate.identity.instanceId)) continue;
        try { await attachHost(candidate); }
        catch (error) { if (candidate.identity.instanceId===record.identity.instanceId) throw error; }
      }
      return record;
    })().finally(() => { connecting = undefined; });
    return connecting;
  }
  async function awaitRuntime(runtime: AgentRuntimeUnit, timeoutMs = 30_000, allowCurrentCoordinator = false): Promise<AgentProcessStatus> {
    const deadline = Date.now() + Math.max(1, Math.min(timeoutMs, 120_000));
    while (!closed) {
      try {
        const current = await connected();
        const status: AgentProcessStatus = await request(current.origin, current.token, '/status', undefined, AbortSignal.timeout(Math.max(1, Math.min(3_000, deadline - Date.now()))));
        matches(status.identity, options);
        if (status.identity.instanceId !== current.identity.instanceId || status.identity.runtime.digest !== current.identity.runtime.digest) throw new AgentServiceError('agent_process_identity_mismatch', '新版启用观察身份不匹配。', 409);
        if (status.identity.runtime.digest === runtime.digest && status.accepting && !status.retiring && !status.pendingRuntime) return status;
        if (status.pendingRuntime && status.pendingRuntime.digest !== runtime.digest) throw new AgentServiceError('agent_process_activation_superseded', '启用目标已被另一版本替换，请核对当前目标。', 409);
        if (status.pendingRuntime?.digest === runtime.digest) {
          // Explicit activation still requires the target. Ordinary sends may
          // use the exact owner during a deferral or after a confirmed rollback.
          if (allowCurrentCoordinator && (status.diagnostic || status.pendingReason === 'program-upgrade') &&
              status.accepting && !status.retiring &&
              readProcessRecord(options.dataRoot)?.identity.instanceId === current.identity.instanceId) {
            return status;
          }
          if (status.diagnostic) throw new AgentServiceError('agent_process_activation_failed', status.diagnostic, 503);
        }
      } catch (error) {
        if (error instanceof AgentServiceError && error.code !== 'agent_process_switching') throw error;
        // Only repeat read-only readiness observations across the handoff gap.
        reconnect = true;
      }
      if (Date.now() >= deadline) throw new AgentServiceError('agent_process_activation_pending', '新版后台就绪核对超时，原工作与输入已保留，请核对新版后台启动状态。', 503);
      await pause(Math.min(100, Math.max(1, deadline - Date.now())));
    }
    throw new AgentServiceError('agent_process_client_closed', '本机主程序连接已释放。', 503);
  }
  function needsReadyCheck(current: ProcessRecord): boolean {
    const pending = readPrivate<{runtime: AgentRuntimeUnit}>(path.join(controlRoot(options.dataRoot), 'pending.json'));
    return Boolean(requestedDigest || pending && pending.runtime.digest !== current.identity.runtime.digest);
  }
  async function readyForNewWork(current: ProcessRecord): Promise<void> {
    const status: AgentProcessStatus = await request(current.origin, current.token, '/status', undefined, AbortSignal.timeout(3000));
    matches(status.identity, options);
    if (status.identity.instanceId !== current.identity.instanceId || status.identity.generation !== current.identity.generation || status.identity.runtime.digest !== current.identity.runtime.digest) throw new AgentServiceError('agent_process_identity_mismatch', '新版就绪观察身份不匹配。', 409);
    const target = status.pendingRuntime ?? (requestedDigest ? requestedRuntime : undefined);
    if (target) await awaitRuntime(target, options.activationTimeoutMs, true);
    else if (!status.accepting || status.retiring) throw new AgentServiceError('agent_process_activation_failed', status.diagnostic || '当前执行后台未就绪，输入已保留，请核对后台启动状态。', 503);
  }
  try {
    record = await ensure(options, resolveRuntime, initialStartup); await connected();
    if (options.requireRuntime || options.adoptRuntime !== false) {
      const candidateRuntime = await resolveRuntime(options.signal);
      const retired = readPrivate<string[]>(path.join(controlRoot(options.dataRoot),'retired-runtimes.json')) ?? [];
      const retainedOlder = readProcessInstances(options.dataRoot).some(candidate=>candidate.identity.runtime.digest===candidateRuntime.digest&&(candidate.retiring||candidate.stopped));
      if (record.identity.runtime.digest !== candidateRuntime.digest && !retired.includes(candidateRuntime.digest) && !retainedOlder) {
        try { await request(record.origin, record.token, '/runtime', { expectedGeneration: record.identity.generation, runtime: candidateRuntime }); requestedDigest=candidateRuntime.digest; requestedRuntime=candidateRuntime; }
        catch (error) { if (!(error instanceof AgentServiceError) || error.code !== 'agent_process_switching') throw error; }
        if (options.requireRuntime) await awaitRuntime(candidateRuntime, options.activationTimeoutMs);
      }
    }
  } catch (error) { await host?.close(); throw error; }
  finally { initialStartup?.release(); }
  async function call(route: string, value?: unknown, signal?: AbortSignal): Promise<any> {
    let current = await connected();
    // Refresh the callback before an operation can resolve a workspace. The
    // process being alive does not prove its in-memory peer registration survived.
    // Registration is idempotent; never retry the operation itself.
    if (host && route === '/operations') {
      const operation = value as { operation: string; args: [{ refresh?: boolean }?] };
      const localRead = LOCAL_READS.has(operation.operation) &&
        !(operation.operation.startsWith('models.') && operation.args[0]?.refresh === true);
      if (!localRead) {
        try { await attachHost(current); }
        catch (error) {
          if (operation.operation !== 'conversations.read' || signal?.aborted ||
              !(error instanceof AgentServiceError) || error.code !== 'agent_host_unavailable') throw error;
          // The detail read has not been dispatched. Retry only registration,
          // using the currently selected instance if a handoff happened.
          current = await connected();
          await attachHost(current);
        }
      }
    }
    if (closed) throw new AgentServiceError('agent_process_client_closed', '执行后台连接已释放。', 503);
    try { return await sendTo(current, route, value, signal); }
    catch (error) {
      if (error instanceof AgentServiceError || signal?.aborted) throw error;
      // Never replay a mutation after a transport loss. The original request can be observed.
      attached.delete(current.identity.instanceId);
      reconnect = true;
      throw new AgentServiceError('agent_operation_result_unknown', '执行后台连接中断，操作结果尚待核对；不会自动重发。', 503);
    }
  }
  const operations: any = { computer: {}, systemPrompt: {}, programmatic: {}, pushback: {}, connections: {}, conversations: {}, models: { accounts: {}, catalog: {} } };
  Object.defineProperty(operations, 'generation', { get: () => record.identity.generation });
  for (const name of OPERATION_NAMES) {
    const parts = name.split('.'), method = parts.pop()!; let owner = operations;
    for (const part of parts) owner = owner[part];
    owner[method] = async (...original: any[]) => {
      const args = [...original];
      while(args.length && args.at(-1) === undefined)args.pop();
      const current=await connected();
      // The first upgrade cannot add operations to an already running binary.
      // Its compatible client can persist the same private next-instruction
      // record, which the successor discovers after the protected idle handoff.
      if(!current.identity.parallelCompatibility&&['conversations.queueSend','conversations.cancelPendingSend'].includes(name)){
        validateOperation(name,args);
        const conversation=await call('/operations',{contract:AGENT_EXECUTION_CONTRACTS.operations,sourceId:options.sourceId,operation:'conversations.read',args:args.slice(0,2)});
        if(name==='conversations.cancelPendingSend')pendingSends.cancel(args[0],args[1],args[2].expectedPendingRevision);
        else{
          const {clientRequestId,expectedPendingRevision,previousRunId,...raw}=args[2];
          const submitted={...normalizeSendDraft(raw),permissionMode:raw.permissionMode},existing=pendingSends.lookup(args[0],args[1],clientRequestId);
          if(existing&&expectedPendingRevision===undefined)pendingSends.submit(args[0],args[1],submitted,clientRequestId);
          else{
            if(previousRunId!==undefined&&conversation.run?.id!==previousRunId)throw new AgentServiceError('agent_revision_conflict','上一轮执行已变化，草稿保留。',409);
            const draft={...submitted};
            if(draft.modelAccountId){const account=await call('/operations',{contract:AGENT_EXECUTION_CONTRACTS.operations,sourceId:options.sourceId,operation:'models.accounts.read',args:[draft.modelAccountId]});if(draft.modelAccountIdentity&&draft.modelAccountIdentity!==account.identity)throw new AgentServiceError('agent_model_source_changed','账号来源已变化，待发送内容保留。',409);draft.modelAccountIdentity=account.identity;}
            pendingSends.submit(args[0],args[1],draft,clientRequestId,expectedPendingRevision,submitted);
          }
        }
        return withPending(conversation);
      }
      if (['conversations.fork','conversations.create','conversations.createChild','conversations.startDraft','conversations.send','conversations.prepareSend','conversations.prepareHandoff'].includes(name) && needsReadyCheck(current)) await readyForNewWork(current);
      if (name === 'conversations.addDraftImage') args[2] = { uploadId: args[2].uploadId, expectedRevision: args[2].expectedRevision, name: args[2].name, frame: args[2].frame, mimeType: args[2].mimeType, video: args[2].video, base64: Buffer.from(args[2].bytes).toString('base64') };
      if (name === 'conversations.addAttachment') args[2] = { uploadId: args[2].uploadId, expectedRevision: args[2].expectedRevision, expectedAttachmentRevision: args[2].expectedAttachmentRevision, name: args[2].name, mimeType: args[2].mimeType, video: args[2].video, base64: Buffer.from(args[2].bytes).toString('base64') };
      let result;
      try { result = await call('/operations', { contract: AGENT_EXECUTION_CONTRACTS.operations, sourceId: options.sourceId, operation: name, args }); }
      catch (error) {
        // During handoff an old binary may not implement the optional cache key.
        if (name === 'conversations.activityEpoch' && error instanceof AgentServiceError &&
            error.code === 'agent_process_operation_invalid') return undefined;
        // Legacy owners scope-check unknown conversation operations before
        // validating their name. Only this argument-free global read may use
        // the already-supported global pending projection in either case.
        if (name !== 'conversations.pendingSummary' || args.length !== 0 || !(error instanceof AgentServiceError)
          || !['agent_process_operation_invalid','agent_host_source_mismatch'].includes(error.code)) throw error;
        const legacy = await call('/operations', { contract: AGENT_EXECUTION_CONTRACTS.operations, sourceId: options.sourceId, operation: 'conversations.pending', args: [] });
        result = { conversations: legacy.conversations.map(pendingConversationSummary) };
      }
      if (name==='conversations.retireAssistant' && result.committed) windows.retire(args[0]);
      return ['conversations.readAttachment','conversations.readDraftImage'].includes(name) ? { bytes: Buffer.from(result.base64, 'base64'), mimeType: result.mimeType, name: result.name } : withPending(result);
    };
  }
  const windows = new GenerationWindow();
  operations.models.generate = async (value: { signal: AbortSignal } & Record<string, unknown>) => {
    value.signal.throwIfAborted(); const requestId = randomUUID(), { signal, onUsage, ...payload } = value;
    const current = await connected();
    if(requestedDigest&&current.identity.runtime.digest!==requestedDigest)throw new AgentServiceError('agent_process_switching','新版尚未就绪，本次模型调用未受理。',503);
    generating.set(requestId,current);
    const cancel = () => { void sendTo(current,'/cancel-generation', { requestId }).catch(() => {}); };
    signal.addEventListener('abort', cancel, { once: true });
    try {
      const prompt=payload.prompt;
      if(typeof onUsage!=='function'||typeof prompt!=='string')return await sendTo(current,'/generate',{requestId,input:payload},signal);
      const key=windows.key(current.identity.instanceId,payload);
      const delta=key?windows.prepare(key,prompt):{prompt,reused:0,ticket:undefined};
      const send=(text:string,ticket?:string)=>sendTo(current,'/generate',{requestId,input:{...payload,prompt:text},windowVersion:1,ticket},signal);
      let result=await send(delta.prompt,delta.ticket);
      // Only this explicit pre-dispatch miss is safe to repeat. A legacy server
      // returns a string on the initial full request and never issues tickets.
      const reset=!!delta.ticket && result?.windowMiss===true;
      if(reset){signal.throwIfAborted();result=await send(prompt);}
      if(typeof result==='string')return result;
      if(typeof result?.text!=='string')throw new AgentServiceError('agent_operation_result_unknown','生成结果无法核实。',409);
      if(key && result.ticket)windows.remember(key,prompt,result.ticket);
      try { onUsage({...result.usage,reusedBytes:reset?0:delta.reused,reset}); } catch { /* diagnostic only */ }
      return result.text;
    } catch(error) {
      if(error instanceof AgentServiceError)throw error;
      throw new AgentServiceError('agent_operation_result_unknown','生成连接中断，未确认结果，不自动重发。',409,{generationConnectionLost:true});
    }
    finally { signal.removeEventListener('abort', cancel); generating.delete(requestId); }
  };
  operations.conversations.subscribe = async (scope: string, id: string): Promise<AgentSubscription> => {
    const current = await connected(), controller = new AbortController(); subscriptions.add(controller);
    let response: Response;
    try {
      const endpoint = await callerTransport.endpoint(current, '/events', {sourceId: options.sourceId, scope, id, transfer: 'delta-v2'});
      response = await fetch(current.origin + endpoint.route, { method: 'POST', headers: { Authorization: 'Bearer ' + endpoint.token, 'Content-Type': 'application/json' }, body: JSON.stringify(endpoint.input), signal: controller.signal });
    }
    catch (error) { subscriptions.delete(controller); throw error; }
    if (!response.ok || !response.body) { subscriptions.delete(controller); await response.body?.cancel(); throw new AgentServiceError('agent_process_subscription_failed', '执行后台事件连接未建立。', response.status); }
    const stream = response.body;
    const close = () => { controller.abort(); subscriptions.delete(controller); };
    return { close, events: { async *[Symbol.asyncIterator]() {
      const reader = stream.getReader(), decoder = new TextDecoder(), decodeEvent = conversationEventDecoder(); let buffered = '';
      try {
        while (!controller.signal.aborted) {
          const part = await reader.read(); if (part.done) break;
          buffered += decoder.decode(part.value, { stream: true });
          if (buffered.length > 8 * 1024 * 1024) throw new Error('agent_process_event_too_large');
          let end: number;
          while ((end = buffered.indexOf('\n\n')) >= 0) { const frame = buffered.slice(0, end); buffered = buffered.slice(end + 2); if (frame.startsWith('data: ')) { const event=decodeEvent(JSON.parse(frame.slice(6)) as TransferEvent);if(event.payload.conversation)event.payload.conversation=withPending(event.payload.conversation);yield event; } }
        }
      } finally { close(); await reader.cancel().catch(() => {}); reader.releaseLock(); }
    } } };
  };
  const lifecycle: AgentLifecycleContract = {
    identity: () => call('/identity'), status: () => call('/status'),
    requestRuntime: async value => {const result=await call('/runtime', value);requestedDigest=value.runtime.digest;requestedRuntime=value.runtime;return result;},
    async activateRuntime(value) {
      await lifecycle.requestRuntime(value);
      return awaitRuntime(value.runtime, value.timeoutMs);
    },
    async shutdown(value) { await call('/shutdown', value); },
  };
  return { operations, lifecycle, web:{rebind:input=>call('/web',{operation:'rebind',...input}),restart:input=>call('/web',{operation:'restart',...input}),status:()=>call('/web',{operation:'status'}),enable:(input={})=>call('/web',{operation:'enable',...input}),login:()=>call('/web',{operation:'login'})}, scopeCatalog: () => call('/scope-catalog', {}), sourcePolicy: {
    read: policySource => call('/source-policy', {operation: 'read', policySource}),
    configure: (policySource, value) => call('/source-policy', {operation: 'configure', policySource, ...value}),
  }, directories: {
    workbench:(operation,input)=>call('/directory-workbench',{operation,input}),
    preview:input=>call('/directories',{sourceId:options.sourceId,operation:'preview',...input}),
    async list() {
      if ((await connected()).identity.capabilities?.directoryHost !== 1) throw new AgentServiceError('agent_capability_unavailable', '现有后台尚不支持目录宿主；未另起后台或更换版本。', 409);
      return call('/directories', {sourceId: options.sourceId, operation: 'list'});
    },
    async register(selectedPath, name) {
      if ((await connected()).identity.capabilities?.directoryHost !== 1) throw new AgentServiceError('agent_capability_unavailable', '现有后台尚不支持目录宿主；目录输入已保留，未更换版本。', 409);
      return call('/directories', {sourceId: options.sourceId, operation: 'register', path: selectedPath, ...(name !== undefined ? {name} : {})});
    },
  }, get runtime(): AgentRuntimeUnit { return resolvedRuntime ??= prepareAgentRuntime({ dataRoot }); }, async disconnect() {
    if (closed) return;
    closed = true;
    for (const controller of subscriptions) controller.abort();
    for (const [requestId,origin] of generating) await request(origin.origin, origin.token, '/cancel-generation', { requestId }, AbortSignal.timeout(1000)).catch(() => {});
    if (host) {
      await Promise.allSettled(attaching.values());
      await Promise.all([...attached.values()].map(origin=>sendTo(origin,'/host/detach',{peerId:host.peer.peerId},AbortSignal.timeout(1000)).catch(()=>{})));
      await host.close();
    }
    await callerTransport.close();
  } };
}

async function waitAndPruneLaunchdJobs(dataRoot: string, pids: readonly number[]): Promise<void> {
  if (process.platform !== 'darwin') return;
  const livePids = pids.filter(pid => Number.isInteger(pid) && pid > 1);
  for (let attempt = 0; attempt < 40 && livePids.some(live); attempt++) await pause(25);
  try {
    pruneExitedLaunchdJobs(path.join(controlRoot(dataRoot), 'launchd-jobs'));
  } catch { /* Best-effort launchd job cleanup. */ }
}

/** Lifecycle owners such as previews can stop an existing backend without starting one. */
export async function stopAgentProcess(input: { dataRoot: string; profileId?: string; mode?: 'if-idle' | 'stop-owned' }): Promise<void> {
  let startup: ReturnType<typeof claim> | undefined;
  for(let attempt=0;attempt<240;attempt++){
    try{startup=claim(input.dataRoot,'startup');break;}
    catch(error){if(!(error instanceof AgentServiceError)||error.code!=='agent_process_owned')throw error;await pause(50);}
  }
  if(!startup)throw new AgentServiceError('agent_process_stop_unconfirmed','后台版本采用尚未完成，未清理任何资料。',409);
  try{await stopAllProcesses(input);}finally{startup.release();}
}
async function stopAllProcesses(input: { dataRoot: string; profileId?: string; mode?: 'if-idle' | 'stop-owned' }): Promise<void> {
  const records = readProcessInstances(input.dataRoot);
  if (!records.length) {
    const owner = readLock(input.dataRoot, 'owner');
    if (owner && live(owner.pid)) throw new AgentServiceError('agent_process_stop_unconfirmed', '执行后台仍在运行，不能确认停止。', 409);
    if (readPrivate<{confirmed:boolean}>(path.join(controlRoot(input.dataRoot), 'last-stop.json'))?.confirmed === false) throw new AgentServiceError('agent_process_stop_unconfirmed', '原执行或工具释放尚未确认，数据保留。', 409);
    await waitAndPruneLaunchdJobs(input.dataRoot, []);
    return;
  }
  for (const record of records) {
    if (record.identity.dataRoot !== path.resolve(input.dataRoot) || input.profileId && record.identity.profileId !== input.profileId) throw new AgentServiceError('agent_process_identity_mismatch', '执行后台不属于此运行范围。', 409);
  }
  if(input.mode==='if-idle')for(const record of records.filter(value=>!value.stopped)){
    const status=await request(record.origin,record.token,'/status',undefined,AbortSignal.timeout(3000));
    if(status.activity.busy)throw new AgentServiceError('agent_process_busy','仍有新旧后台持有工作，未退出。',409);
  }
  // Validate every retained generation before stopping or purging a preview.
  const results = await Promise.allSettled(records.map(async record => {
    if (record.stopped && record.confirmed) return;
    try { await request(record.origin, record.token, '/shutdown', { expectedGeneration: record.identity.generation, mode: input.mode ?? 'stop-owned' }, AbortSignal.timeout(5000)); }
    catch (error) { if (live(record.identity.pid)) throw error; }
    for (let i = 0; i < 240; i++) {
      const receipt = readProcessInstances(input.dataRoot).find(value=>value.identity.instanceId===record.identity.instanceId);
      if (receipt?.stopped && receipt.confirmed) return;
      if (!receipt && readProcessRecord(input.dataRoot)?.identity.instanceId !== record.identity.instanceId) {
        const stopped=readPrivate<{instanceId:string;confirmed:boolean}>(path.join(controlRoot(input.dataRoot),'last-stop.json'));
        if (stopped?.instanceId===record.identity.instanceId&&stopped.confirmed) return;
      }
      await pause(50);
    }
    throw new AgentServiceError('agent_process_stop_unconfirmed', '仍有新旧后台或原执行释放未确认，数据保留。', 409);
  }));
  const failure=results.find((result):result is PromiseRejectedResult=>result.status==='rejected');
  if (failure) throw failure.reason;
  await waitAndPruneLaunchdJobs(input.dataRoot, records.map(record => record.identity.pid));
}

/** Explicit idle restart of the observed profile. Historical dead generations
 * remain unknown; only live, authenticated owners are asked to stop. */
export async function restartAgentProcess(input: AgentProcessConnectionOptions & { expectedGeneration: string }): Promise<AgentProcessConnection> {
  const options = { ...input, dataRoot: path.resolve(input.dataRoot) };
  const startup = claim(options.dataRoot, 'startup');
  try {
    const current = readProcessRecord(options.dataRoot);
    if (!current || current.identity.generation !== input.expectedGeneration) throw new AgentServiceError('agent_control_stale', '执行后台已变化，请重新读取后重启。', 409);
    matches(current.identity, options);
    const records = readProcessInstances(options.dataRoot).filter(record => !record.stopped && live(record.identity.pid));
    if (!records.some(record => record.identity.instanceId === current.identity.instanceId)) throw new AgentServiceError('agent_process_stop_unconfirmed', '当前执行后台尚未确认，未重启。', 409);
    // Inspect every live owner before changing any of them. Each shutdown also
    // checks idle again atomically on its own event loop.
    for (const record of records) {
      matches(record.identity, options);
      const status: AgentProcessStatus = await request(record.origin, record.token, '/status', undefined, AbortSignal.timeout(3000));
      if (status.identity.instanceId !== record.identity.instanceId || status.identity.generation !== record.identity.generation || status.identity.pid !== record.identity.pid) throw new AgentServiceError('agent_process_identity_mismatch', '重启观察身份不匹配。', 409);
      if (status.activity.busy || status.pendingRuntime) throw new AgentServiceError('agent_process_busy', '执行服务仍有任务、待处理事项或版本切换，请处理后再重启。', 409);
    }
    const results = await Promise.allSettled(records.map(async record => {
      await request(record.origin, record.token, '/shutdown', { expectedGeneration: record.identity.generation, mode: 'if-idle' }, AbortSignal.timeout(5000));
      const deadline = Date.now() + 12000;
      while (Date.now() < deadline) {
        const receipt = readProcessInstances(options.dataRoot).find(value => value.identity.instanceId === record.identity.instanceId);
        const last = readPrivate<{instanceId:string;confirmed:boolean}>(path.join(controlRoot(options.dataRoot), 'last-stop.json'));
        if (receipt?.stopped && receipt.confirmed || !receipt && last?.instanceId === record.identity.instanceId && last.confirmed) return;
        await pause(50);
      }
      throw new AgentServiceError('agent_process_stop_unconfirmed', '执行服务退出尚未确认，已有记录保留，请重新观察。', 409);
    }));
    const failure = results.find((result): result is PromiseRejectedResult => result.status === 'rejected');
    if (failure) throw failure.reason;
    await waitAndPruneLaunchdJobs(options.dataRoot, records.map(record => record.identity.pid));
  } finally { startup.release(); }
  const connection = await connectAgentProcess(options);
  try {
    const status = await connection.lifecycle.status();
    if (status.identity.generation === input.expectedGeneration || !status.accepting || status.retiring) throw new AgentServiceError('agent_process_start_unconfirmed', '新执行后台尚未确认就绪。', 503);
    return connection;
  } catch (error) { await connection.disconnect(); throw error; }
}

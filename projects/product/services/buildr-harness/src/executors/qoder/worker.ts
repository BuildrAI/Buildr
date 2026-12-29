import { nativeParticipation } from '../../domain/participation.ts';
import { withExecutionFault } from '../../domain/execution-fault.ts';
import { ExecutorEventStream } from '../event-stream.ts';
import { interactionPolicy } from '../../domain/interaction-policy.ts';
import { qoderAccountFailure } from '../../model-access/providers/qoder-auth.ts';
import { qoderFailureDiagnostic } from './failure-diagnostic.ts';
/** A dedicated process keeps SDK auth/history discovery out of the Buildr host environment. */
import { createInterface } from 'node:readline';
import { readFile } from 'node:fs/promises';
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import type { ExecutorEvent, ExecutorItem, ExecutorObservation, ExecutorRequest, PermissionMode } from '../../contracts.ts';
import { bounded, closeOwnedProcess, visibleText, nativePreview } from '../native-process.ts';
let query: any, qodercliAuth: any, ProcessTransport: any, getSessionInfo: any, getSessionMessages: any, InMemorySessionStore: any, importSessionToStore: any, forkSession: any, shutdownDaemon: any;
import { qoderHistoryItems, qoderHistoryPage, qoderResultOutcome, qoderInterruptionIds, qoderInterruptedObservation, qoderParentTool, qoderTaskResult, qoderTaskNotificationIds, reconcileUnknownSupplements, qoderUserEchoIds } from './protocol.ts';
import { qoderBackgroundOutput } from './background-output.ts';
import { qoderModel } from '../model-options.ts';
import { resolvePermissionMode } from '../../domain/permission-mode.ts';
import { safeDiagnostic } from '../../domain/agent-state.ts';
import { checkedGateway, type ExecutorGateway } from '../model-gateway.ts';
import { qoderGatewayModelId, qoderGatewayPolicy, qoderGatewaySettings } from './gateway.ts';

console.log = console.info = console.warn = console.error = console.debug = () => {};
const send = (message: unknown) => { process.stdout.write(JSON.stringify(message) + '\n'); };
let executable = '';
let workInstructions = interactionPolicy.instructions;
let gateway: ExecutorGateway | undefined;
/** A single, never-exhausted input queue belongs to one native connection. */
class ConversationInput implements AsyncIterableIterator<any> {
  private values: any[] = [];
  private waiter?: (value: IteratorResult<any>) => void;
  private ended = false;
  [Symbol.asyncIterator]() { return this; }
  next(): Promise<IteratorResult<any>> {
    if (this.values.length) return Promise.resolve({ done: false, value: this.values.shift() });
    if (this.ended) return Promise.resolve({ done: true, value: undefined });
    return new Promise(resolve => { this.waiter = resolve; });
  }
  push(value: any): void {
    if (this.ended) throw new Error('qoder_query_closed');
    if (this.waiter) { const resolve = this.waiter; this.waiter = undefined; resolve({ done: false, value }); }
    else this.values.push(value);
  }
  close(): void { this.ended = true; this.values = []; this.waiter?.({ done: true, value: undefined }); this.waiter = undefined; }
}
type NativeTool = { id: string; label: string; status: 'running' | 'completed' | 'unknown'; taskId?: string; taskPending?: boolean };
interface LiveQuery {
  contextCompaction?: import('../../contracts.ts').ContextCompaction;
  startedAt: number;
  dispatched?:boolean;
  startupFailure?:string;
  owner?: ConversationQuery;
  echoed?: boolean;
  settling?: boolean;
  ambiguous?: boolean;
  unknownSupplements: Set<string>;
  discardedInputs: Set<string>;
  unownedTasks: Set<string>;
  continuationIds?: Set<string>;
  resolve(): void;
  reject(error: unknown): void;
  inputAcks: Map<string, { resolve(value: { executionRef: { id: string }; inputItemId: string }): void; reject(error: Error): void }>;
  id: string; contextId: string; permissionMode: PermissionMode; q: any; userText?: string; child?: ChildProcessWithoutNullStreams; accepted: boolean; stopping: boolean; closing?: boolean; nativeExited?: boolean; blockedOnExit?: boolean; terminal?: 'completed' | 'stopped' | 'failed'; diagnostic?: string;
  tools: Map<string, NativeTool>;
  pending: Map<string, { request: ExecutorRequest; input: any; child?: boolean; resolve: (value: any) => void }>; texts: Map<string, string>; toolDetails: Map<string, string>; completedMessages: Set<string>; streamMessages: Map<string, string>;
}
interface ConversationQuery {
  contextId: string; cwd: string; key: string; q: any; child?: ChildProcessWithoutNullStreams;
  state: LiveQuery; input: ConversationInput; knownTools: Set<string>; fullAccessConfirmed: boolean;
  resultIds: Set<string>; commandIds: Set<string>; mirror: any[]; mirrorFailed: boolean; snapshot?: string; reusable: boolean;
  closing?: Promise<void>; exited?: boolean; rounds: number; prepared?: boolean; initialized?: any; checkedAt?: number;
}
const live = new Map<string, LiveQuery>();
const conversations = new Map<string, ConversationQuery>();
interface HistorySnapshot { token: string; contextId: string; cwd: string; items: ExecutorItem[]; expiresAt: number; timer?: ReturnType<typeof setTimeout> }
const historySnapshots = new Map<string, HistorySnapshot>();
const HISTORY_PAGE_BYTES = 4 * 1024 * 1024 - 64 * 1024;
const HISTORY_SNAPSHOT_TTL = 2 * 60 * 1000;
const MAX_HISTORY_SNAPSHOTS = 8;
const fingerprint = (records: any[]) => createHash('sha256').update(JSON.stringify(records)).digest('hex');
/** Terminal native task notifications; `killed` is what the CLI reports for a stopped command. */
const terminalTaskStatuses = new Set(['completed', 'failed', 'stopped', 'killed']);
const unresolvedTool = (tool: { status: string; taskPending?: boolean }) => Boolean(tool.taskPending) || tool.status !== 'completed';
const protectedWork = (state: LiveQuery) => state.ambiguous || state.unknownSupplements.size > 0 || state.pending.size > 0 || state.inputAcks.size > 0 || [...state.tools.values()].some(unresolvedTool);
const canClose = (state: LiveQuery) => Boolean(state.terminal) && !protectedWork(state);
const settled = (state: LiveQuery) => state.terminal === 'completed' && !state.stopping && canClose(state);
function assertPrevious(contextId: string, previous?: LiveQuery): void {
  if (live.get(contextId) !== previous || previous && (previous.settling || !previous.terminal && !previous.nativeExited || protectedWork(previous))) throw new Error('agent_native_turn_active');
}
/** Only a native queue removal proves a queued input discarded; interrupt alone leaves it alive. */
async function cancelUnknownSupplements(state: LiveQuery): Promise<void> {
  await Promise.all([...state.unknownSupplements].map(async id => {
    try {
      if (await bounded(state.q.cancelAsyncMessage(id), 5000)) { state.discardedInputs.add(id); state.unknownSupplements.delete(id); }
    } catch { /* No native proof of removal; keep protection. */ }
  }));
}
/** Unknown supplements must always keep a settlement path. While the native process lives,
 * only its queue removal proves discard; once it exited, the dead queue can never run and the
 * on-disk transcript is the authority for delivery. */
async function settlePreviousSupplements(previous: LiveQuery | undefined, cwd: string): Promise<void> {
  if (!previous?.unknownSupplements.size) return;
  if (previous.nativeExited) {
    let delivered = new Set<string>();
    try { delivered = qoderUserEchoIds((await transcript(previous.contextId, cwd)).messages); } catch { /* Missing or unreadable session: the dead queue proves nothing delivered. */ }
    previous.discardedInputs = new Set([...previous.discardedInputs, ...reconcileUnknownSupplements(previous.unknownSupplements, { delivered })]);
    previous.unknownSupplements = new Set();
    return;
  }
  if (previous.terminal) await cancelUnknownSupplements(previous);
}
async function closeConversation(owner: ConversationQuery): Promise<void> {
  if (owner.closing) return owner.closing;
  owner.reusable = false; owner.state.closing = true; owner.input.close();
  return owner.closing = (async () => {
    await bounded(Promise.resolve(owner.q?.close()), 2000).catch(() => {});
    if (owner.child) await closeOwnedProcess(owner.child, 500);
    owner.exited = Boolean(owner.child && (owner.child.exitCode !== null || owner.child.signalCode !== null));
  })();
}
async function checkHistory(contextId: string, cwd: string, records?: any[]): Promise<void> {
  const owner = conversations.get(contextId);
  if (!owner?.reusable) return;
  try { if (owner.cwd === cwd && owner.snapshot === fingerprint(records ?? (await transcript(contextId, cwd)).records)) return; }
  catch { /* Keep disk as authority; absence of proof never preserves old memory. */ }
  if (!canClose(owner.state)) throw new Error('agent_native_turn_active');
  await closeConversation(owner);
}
/** Short-lived SDK queries that own no conversation, such as upgrade verification. */
type AuxiliaryQuery={q:any;child?:ChildProcessWithoutNullStreams;closing?:Promise<void>};
const auxiliaryQueries = new Set<AuxiliaryQuery>();
function closeAuxiliary(owner:AuxiliaryQuery):Promise<void> {
  if(owner.closing)return owner.closing;
  return owner.closing=(async()=>{
    try{await bounded(Promise.resolve(owner.q?.close()),2000);}catch{/* Reap this exact auxiliary child below. */}
    if(owner.child)await closeOwnedProcess(owner.child,500);
  })();
}
const streams = new WeakMap<LiveQuery, ExecutorEventStream>();
const emit = (state: LiveQuery, event: ExecutorEvent) => {
  let stream = streams.get(state);
  if (!stream) { stream = new ExecutorEventStream(value => send({ method: 'event', params: { contextId: state.contextId, executionId: state.id, event: value } })); streams.set(state, stream); }
  stream.push(withExecutionFault(event));
};
const accepted = (state: LiveQuery) => { if (!state.accepted) { state.accepted = true; emit(state, { type: 'accepted', executionRef: { id: state.id }, inputItemId: state.id }); } };
const observe = (state: LiveQuery): ExecutorObservation => ({ contextCompaction: state.terminal || state.ambiguous || state.nativeExited ? null : state.contextCompaction ?? null, status: state.ambiguous ? 'unknown' : state.pending.size ? 'waiting' : state.nativeExited && !state.terminal ? state.blockedOnExit || state.unknownSupplements.size || [...state.tools.values()].some(tool => unresolvedTool(tool) || tool.taskId) ? 'unknown' : 'stopped' : state.terminal ? [...state.tools.values()].some(tool => tool.status === 'running' || tool.taskPending && tool.status !== 'unknown') ? 'tools-active' : [...state.tools.values()].some(tool => tool.status === 'unknown') ? 'unknown' : state.unknownSupplements.size ? 'unknown' : state.terminal === 'stopped' ? 'stopped' : 'idle' : state.pending.size ? 'waiting' : 'running', executionRef: { id: state.id }, tools: [...state.tools.values()].map(({ taskId, taskPending, ...tool }) => ({ ...tool, status: tool.status === 'unknown' ? 'unknown' : taskPending ? 'running' : tool.status, canStop: Boolean(taskId) && Boolean(taskPending || tool.status === 'running') })), backgroundWork: state.unownedTasks.size > 0 || [...state.tools.values()].some(tool => Boolean(tool.taskId) && unresolvedTool(tool)), requests: [...state.pending.values()].map(pending => pending.request), ...(state.diagnostic ? { diagnostic: state.diagnostic } : {}) });
function gatewayPolicy(context: any, selected?: string, effort?: string) {
  const policy = qoderGatewayPolicy(gateway!, selected, effort);
  assertGatewayModel(context.availableModels);
  return policy;
}
function assertGatewayModel(models: any[]) {
  if (!models?.some((model: any) => model.isEnabled !== false && (model.value ?? model.id) === qoderGatewayModelId(gateway!))) throw new Error(gateway!.nativeModel ? 'qoder_native_model_unavailable' : 'qoder_gateway_model_unavailable');
}
function options(cwd: string, state?: LiveQuery, onChild?: (child: ChildProcessWithoutNullStreams) => void, owner?: ConversationQuery): any {
  const originatingState = state;
  return {
    auth: qodercliAuth(), transport: ProcessTransport.default, pathToQoderCLIExecutable: executable, cwd, env: { ...process.env },
    settingSources: ['user', 'project', 'local'], skills: 'all', settings: { skills: { loadFromAgentsDirectory: true }, ...(gateway && !gateway.nativeModel ? qoderGatewaySettings(gateway) : {}) }, permissionMode: state?.permissionMode === 'full-access' ? 'bypassPermissions' : 'default', allowDangerouslySkipPermissions: state?.permissionMode === 'full-access',
    stderr: () => {}, includePartialMessages: true,
    ...(state ? { systemPrompt: { type: 'preset', preset: 'qodercli', append: workInstructions } } : {}),
    // Apply the lease to every purpose, including title, compaction and child agents.
    ...(gateway ? { resolveModel: (context: any) => {
      try { return gatewayPolicy(context); }
      catch (error) { const current = owner?.state ?? state; if (current) current.diagnostic = safeDiagnostic(error); throw error; }
    } } : {}),
    spawnQoderCLIProcess: (input: any) => {
      const child = spawn(input.command, input.args, { cwd: input.cwd, env: input.env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
      child.stderr.on('data', chunk => { if(state&&chunk.toString().includes('sdk_worker_removed'))state.startupFailure='qoder_sdk_worker_removed'; }); if (state) state.child = child;
      if (owner) owner.child = child;
      child.once('exit', () => {
        if (owner) { owner.exited = true; owner.reusable = false; }
        const current = owner?.state ?? state;
        if (current && !current.closing && !current.terminal) { current.nativeExited = true; current.blockedOnExit = current.pending.size > 0; }
      });
      onChild?.(child); return child;
    },
    canUseTool: async (tool: string, input: any, details: any) => {
      const current = owner?.state ?? originatingState;
      const parentToolId = typeof details?.agentID === 'string' ? [...current?.tools.values() ?? []].find(tool => tool.taskId === details.agentID)?.id : undefined;
      const child = Boolean(parentToolId);
      if (owner?.prepared || !current || current.terminal && !(child && current.terminal === 'completed' && !owner?.closing) || current.stopping || owner && owner.rounds > 1 && !current.echoed) return { behavior: 'deny', message: 'No active user execution.' };
      const state = current;
      if (!child) accepted(state);
      if (tool !== 'AskUserQuestion' && state.permissionMode === 'full-access' && owner?.fullAccessConfirmed && owner.knownTools.has(tool) && !details?.permissionKind && !details?.details?.type && !details?.signal?.aborted) return { behavior: 'allow', updatedInput: input };
      const id = details?.toolUseID ?? details?.toolUseId ?? randomUUID();
      const request: ExecutorRequest = tool === 'AskUserQuestion' ? { id, kind: 'question', blocking: true, title: '需要补充信息', questions: (input.questions ?? []).map((question: any, index: number) => ({ id: String(index), label: String(question.question ?? ''), options: question.options?.map((option: any) => ({ id: option.label, label: option.label, ...(typeof option.description === 'string' ? { description: option.description } : {}) })), multiple: Boolean(question.multiSelect), allowOther: true })) } : { id, kind: 'approval', title: `允许 ${tool}？`, description: String(input.command ?? input.file_path ?? input.path ?? input.skill ?? details?.blockedPath ?? ''), options: [{ id: 'approve', label: '允许本次' }, { id: 'deny', label: '拒绝' }] };
      if (parentToolId) request.parentToolId = parentToolId;
      return await new Promise(resolve => {
        if (owner) owner.reusable = false;
        state.pending.set(id, { request, input, child, resolve }); emit(state, { type: 'request', request });
        details?.signal?.addEventListener('abort', () => { if (state.pending.delete(id)) { resolve({ behavior: 'deny', message: 'Request cancelled.' }); emit(state, { type: 'request-resolved', requestId: id }); } }, { once: true });
      });
    },
  };
}
async function accountQuery(cwd: string, operation: 'account' | 'models'): Promise<any> {
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  async function* emptyInput(): AsyncGenerator<any> { await gate; }
  let authExpired = false; const inspectionOptions = { ...options(cwd), persistSession: false, settingSources: [], skills: [], tools: [], mcpServers: {}, onAuthExpired: () => { authExpired = true; } };
  const q: any = query({ prompt: emptyInput(), options: inspectionOptions });
  try {
    await bounded(q.initializationResult(), 30000);
    if (operation === 'account') {
      const account = await q.accountInfo();
      if (gateway && (account?.userId || account?.email || account?.name)) assertGatewayModel(await q.getAvailableModels({ fetchStrategy: 'live' }));
      return account?.userId || account?.email || account?.name ? { status: 'ready', label: 'Qoder' + (account.subscriptionType ? ' · ' + account.subscriptionType : ''), loginMethod: 'Qoder 账号' } : { status: 'not-authenticated' };
    }
    const models = await q.getAvailableModels({ fetchStrategy: 'live' });
    return models.filter((model: any) => model.isEnabled !== false && typeof (model.value ?? model.id) === 'string').map(qoderModel);
  } catch (error: any) {
    if (['qoder_gateway_model_unavailable', 'qoder_native_model_unavailable'].includes(error?.message)) throw error;
    if (operation === 'account') {
      if (authExpired) return qoderAccountFailure(error, true);
      if (error?.name === 'QoderCliInitializationError' && error.message === 'No qodercli login found. Run \"qodercli login\" first.') return { status: 'not-authenticated' };
      return qoderAccountFailure(error);
    }
    throw error;
  } finally { release(); await q.close(); }
}
async function transcript(contextId: string, cwd: string): Promise<{ messages: any[]; records: any[] }> {
  const info = await getSessionInfo(contextId, { dir: cwd });
  if (!info || info.sessionId !== contextId || info.cwd && info.cwd !== cwd) throw new Error('qoder_context_not_found');
  const store = new InMemorySessionStore(), records: any[] = [], append = store.append.bind(store);
  store.append = async (key: any, entries: any[]) => { records.push(...entries); await append(key, entries); };
  await importSessionToStore(contextId, store, { dir: cwd, includeSubagents: false });
  const messages: any[] = await getSessionMessages(contextId, { dir: cwd, sessionStore: store, view: 'historical', includeSystemMessages: true, limit: 20000 });
  return { messages, records };
}
function releaseHistorySnapshot(snapshot: HistorySnapshot): void {
  if (snapshot.timer) clearTimeout(snapshot.timer);
  snapshot.timer = undefined;
  if (historySnapshots.get(snapshot.token) === snapshot) historySnapshots.delete(snapshot.token);
}
function scheduleHistoryExpiry(snapshot: HistorySnapshot): void {
  if (snapshot.timer) clearTimeout(snapshot.timer);
  snapshot.expiresAt = Date.now() + HISTORY_SNAPSHOT_TTL;
  snapshot.timer = setTimeout(() => releaseHistorySnapshot(snapshot), HISTORY_SNAPSHOT_TTL);
  snapshot.timer.unref();
}
function pruneHistorySnapshots(): void {
  const now = Date.now();
  for (const snapshot of historySnapshots.values()) if (snapshot.expiresAt <= now) releaseHistorySnapshot(snapshot);
}
async function history(contextId: string, cwd: string, snapshotId?: string, cursor?: string): Promise<any> {
  pruneHistorySnapshots();
  let snapshot: HistorySnapshot;
  if (snapshotId !== undefined) {
    if (typeof snapshotId !== 'string' || !snapshotId || cursor === undefined) throw new Error('qoder_history_cursor_invalid');
    const found = historySnapshots.get(snapshotId);
    if (!found || found.contextId !== contextId || found.cwd !== cwd || found.expiresAt <= Date.now()) {
      if (found) releaseHistorySnapshot(found);
      throw new Error('qoder_history_snapshot_expired');
    }
    snapshot = found;
  } else {
    if (cursor !== undefined) throw new Error('qoder_history_cursor_invalid');
    const { messages, records } = await transcript(contextId, cwd);
    await checkHistory(contextId, cwd, records);
    const token = randomUUID();
    snapshot = { token, contextId, cwd, items: qoderHistoryItems(messages, contextId, qoderInterruptionIds(messages, records, contextId), records), expiresAt: 0 };
    while (historySnapshots.size >= MAX_HISTORY_SNAPSHOTS) {
      const oldest = historySnapshots.values().next().value as HistorySnapshot | undefined;
      if (!oldest) break;
      releaseHistorySnapshot(oldest);
    }
    historySnapshots.set(token, snapshot);
    scheduleHistoryExpiry(snapshot);
  }
  const offset = cursor === undefined ? 0 : Number(cursor);
  if (!Number.isSafeInteger(offset) || offset < 0) { releaseHistorySnapshot(snapshot); throw new Error('qoder_history_cursor_invalid'); }
  try {
    const page = qoderHistoryPage(snapshot.items, offset, HISTORY_PAGE_BYTES);
    if (page.nextCursor === undefined) releaseHistorySnapshot(snapshot);
    else scheduleHistoryExpiry(snapshot);
    return { data: page.data, ...(page.nextCursor === undefined ? {} : { nextCursor: page.nextCursor, snapshotId: snapshot.token }) };
  } catch (error) {
    releaseHistorySnapshot(snapshot);
    throw error;
  }
}
async function workContent(params: any): Promise<any[]> {
  return [{ type: 'text', text: params.text }, ...await Promise.all((params.images ?? []).map(async (image: { path: string; mimeType: string }) => ({ type: 'image', source: { type: 'base64', media_type: image.mimeType, data: (await readFile(image.path)).toString('base64') } })))];
}
async function checkAccount(owner: ConversationQuery, initialized?: any): Promise<void> {
  if (!gateway || gateway.nativeModel) return;
  try {
    const account = initialized?.account ?? await bounded(owner.q.accountInfo(), 10000) as any;
    if (!account?.userId && !account?.email && !account?.name) throw new Error('qoder_platform_login_required');
    assertGatewayModel(initialized?.models ?? await bounded(owner.q.getAvailableModels({ fetchStrategy: 'live' }), 10000));
    owner.checkedAt = Date.now();
  } catch (error: any) {
    if (/^qoder_(?:platform_|gateway_|native_model_)/.test(error?.message ?? '')) throw error;
    const failure = qoderAccountFailure(error);
    throw new Error(failure.status === 'expired' ? 'qoder_platform_login_expired' : failure.status === 'not-authenticated' ? 'qoder_platform_login_required' : 'qoder_platform_auth_unavailable');
  }
}
async function execute(params: any, warmOnly = false): Promise<void> {
  const previous = live.get(params.contextId);
  await settlePreviousSupplements(previous, params.cwd);
  assertPrevious(params.contextId, previous);
  const info = await getSessionInfo(params.contextId, { dir: params.cwd });
  if (info && (info.sessionId !== params.contextId || info.cwd && info.cwd !== params.cwd)) throw new Error('qoder_context_identity_mismatch');
  await checkHistory(params.contextId, params.cwd);
  assertPrevious(params.contextId, previous);
  const permissionMode = resolvePermissionMode(params.permissionMode);
  const key = JSON.stringify([params.contextId, params.cwd, params.model ?? null, params.reasoningEffort ?? null, permissionMode]);
  let owner = conversations.get(params.contextId);
  if (owner && (!owner.prepared && !owner.reusable || owner.key !== key || owner.closing || owner.exited)) { await closeConversation(owner); owner = undefined; }
  let resolve!: () => void, reject!: (error: unknown) => void;
  const completion = new Promise<void>((yes, no) => { resolve = yes; reject = no; }); completion.catch(() => {});
  const state: LiveQuery = { startedAt: Date.now(), id: params.clientRequestId, contextId: params.contextId, permissionMode, q: undefined, ...(warmOnly ? {} : { userText: params.text }), accepted: false, stopping: false, tools: new Map(), pending: new Map(), texts: new Map(), unownedTasks: new Set(), unknownSupplements: new Set(), discardedInputs: new Set(), toolDetails: new Map(), completedMessages: new Set(), streamMessages: new Map(), inputAcks: new Map(), resolve, reject };
  const content = warmOnly ? [] : await workContent(params);
  if (owner) {
    // The caller has already re-read native history. An idle query must still prove its exact baseline.
    if (warmOnly && owner.prepared) return;
    await checkAccount(owner, owner.prepared && Date.now() - (owner.checkedAt ?? 0) < 30_000 ? owner.initialized : undefined);
    assertPrevious(params.contextId, previous);
    if (conversations.get(params.contextId) !== owner || !owner.prepared && (owner.state !== previous || !owner.reusable || !settled(previous!)) || owner.closing || owner.exited) throw new Error('agent_native_turn_active');
    owner.state = state; owner.prepared = false; owner.initialized = undefined; owner.reusable = false; owner.rounds++;
    owner.commandIds.add(state.id);
    state.owner = owner; state.q = owner.q; state.child = owner.child; live.set(params.contextId, state);
    state.dispatched=true;
    owner.input.push({ type: 'user', message: { role: 'user', content }, parent_tool_use_id: null, uuid: state.id, session_id: state.contextId });
    return await completion;
  }
  assertPrevious(params.contextId, previous);
  owner = { contextId: params.contextId, cwd: params.cwd, key, q: undefined, state, input: new ConversationInput(), knownTools: new Set(), fullAccessConfirmed: false, resultIds: new Set(), commandIds: new Set(warmOnly ? [] : [state.id]), mirror: [], mirrorFailed: false, reusable: false, rounds: warmOnly ? 0 : 1, prepared:warmOnly };
  state.owner = owner; if (!warmOnly) live.set(params.contextId, state); conversations.set(params.contextId, owner);
  // Empty load retains the exact local native session; append observes post-commit records only.
  const mirror = new InMemorySessionStore();
  mirror.append = async (recordKey: any, entries: any[]) => { if (recordKey.sessionId === state.contextId && !recordKey.subpath) owner!.mirror.push(...entries); };
  const opts = { ...options(params.cwd, state, undefined, owner), sessionStore: mirror, ...(info ? { resume: params.contextId } : { sessionId: params.contextId }), ...(params.model ? { model: params.model } : {}) };
  if (gateway) Object.assign(opts, { model: qoderGatewayPolicy(gateway, params.model, params.reasoningEffort).model, resolveModel: (context: any) => {
    try { return gatewayPolicy(context, params.model, params.reasoningEffort); }
    catch (error) { owner!.state.diagnostic = safeDiagnostic(error); throw error; }
  } });
  else if (params.reasoningEffort) Object.assign(opts, { resolveModel: (context: any) => {
    if (context.purpose !== 'main' && context.purpose !== 'plan') return undefined;
    const id = params.model ?? context.resolvedModel;
    const model = context.availableModels.map(qoderModel).find((candidate: any) => candidate.id === id);
    if (!model?.reasoningEfforts?.some((effort: any) => effort.id === params.reasoningEffort)) throw new Error('agent_reasoning_unavailable');
    return { model: id, parameters: { reasoningEffort: params.reasoningEffort } };
  } });
  try {
    owner.q = state.q = query({ prompt: owner.input, options: opts });
    const initialized = await bounded(owner.q.initializationResult(), 30000) as any;
    owner.knownTools = new Set((initialized.tools ?? []).filter((tool: unknown) => typeof tool === 'string'));
    await checkAccount(owner, initialized);
    owner.initialized = warmOnly ? initialized : undefined;
    void readConversation(owner);
    if (warmOnly) return;
    state.dispatched=true;
    owner.input.push({ type: 'user', message: { role: 'user', content }, parent_tool_use_id: null, uuid: state.id, session_id: state.contextId });
  } catch (error) { await closeConversation(owner); throw error; }
  return await completion;
}
async function proveReusable(owner: ConversationQuery): Promise<boolean> {
  const original = owner.state;
  if (!settled(owner.state) || owner.mirrorFailed || !owner.state.echoed || !owner.mirror.length) return false;
  try {
    // SDK flushes the post-commit mirror before enqueueing result. Require the full committed suffix.
    const { records } = await transcript(owner.contextId, owner.cwd);
    if (owner.state !== original || !settled(original) || owner.closing || owner.exited) return false;
    if ([...owner.state.completedMessages].some(id => !records.some(record => record.type === 'assistant' && record.message?.id === id))) return false;
    const first = records.findIndex(record => record.uuid === owner.mirror[0]?.uuid);
    if (first < 0 || fingerprint(records.slice(first)) !== fingerprint(owner.mirror)) return false;
    owner.snapshot = fingerprint(records); return true;
  } catch { return false; }
}
async function endRound(owner: ConversationQuery, message: any): Promise<void> {
  const state = owner.state; state.settling = true;
  owner.resultIds.add(message.uuid);
  const outcome = qoderResultOutcome(message, state.stopping, gateway ? [gateway.apiKey] : []);
  if (outcome.status === 'failed' && !state.diagnostic) {
    const reason = await qoderFailureDiagnostic({ configRoot: process.env.QODER_CONFIG_DIR, sessionId: state.contextId, pid: owner.child?.pid, startedAt: state.startedAt, errors: message.errors, secrets: gateway ? [gateway.apiKey] : [] });
    if (reason) outcome.diagnostic = `Qoder · 本轮执行：${reason}`;
  }
  if (state.stopping) { outcome.status = 'stopped'; outcome.diagnostic = undefined; }
  state.terminal = outcome.status; state.ambiguous = state.unownedTasks.size > 0;
  state.diagnostic = outcome.status === 'failed' || state.unownedTasks.size ? state.diagnostic ?? outcome.diagnostic : outcome.diagnostic;
  const pendingAckIds = [...state.inputAcks.keys()];
  for (const ack of state.inputAcks.values()) ack.reject(new Error('agent_supplement_unknown'));
  state.inputAcks.clear();
  // Inputs the native interrupt discarded never reached the model; only the rest stay unknown.
  state.unknownSupplements = reconcileUnknownSupplements([...state.unknownSupplements, ...pendingAckIds], { discarded: state.discardedInputs });
  for (const [id, pending] of state.pending) {
    if (state.terminal === 'completed' && pending.child) continue;
    pending.resolve({ behavior: 'deny', message: 'Execution ended.' }); emit(state, { type: 'request-resolved', requestId: id }); state.pending.delete(id);
  }
  owner.reusable = await proveReusable(owner);
  // Active native background work remains controlled. A completed idle but unprovable query closes safely.
  if (!owner.reusable && canClose(state)) await closeConversation(owner);
  if (state.stopping || state.terminal === 'failed') {
    for (const tool of state.tools.values()) if (tool.status === 'running') tool.status = 'unknown';
  }
  state.settling = false;
  emit(state, { type: 'completed', status: state.terminal, ...(state.diagnostic ? { diagnostic: state.diagnostic } : {}) });
  emit(state, { type: 'observation', observation: observe(state) });
  state.resolve();
}
function emitTaskProgress(state: LiveQuery, tool: NativeTool, progress: string): void {
  const receipt = state.toolDetails.get(tool.id);
  const text = nativePreview([receipt && nativePreview(receipt, 4000), progress].filter(Boolean).join('\n\n'));
  emit(state, { type: 'item', item: { id: tool.id, kind: 'tool', nativeTool: true, backgroundProgress: true, role: 'system', text, executionId: state.id, status: 'running' } });
}

const observedTaskOutputs = new WeakMap<NativeTool, {taskId: string; file: string}>();

async function taskOutput(state: LiveQuery, tool: NativeTool): Promise<string | undefined> {
  const source = observedTaskOutputs.get(tool);
  if (!source || source.taskId !== tool.taskId) return;
  return qoderBackgroundOutput(source.file, state.contextId, source.taskId).catch(() => undefined);
}

function observeTaskOutput(owner: ConversationQuery, state: LiveQuery, tool: NativeTool, taskId: string, file: string): void {
  if (observedTaskOutputs.get(tool)?.taskId === taskId) return;
  observedTaskOutputs.set(tool, {taskId, file});
  let previous: string | undefined;
  const active = () => !owner.closing && owner.state === state && !state.stopping && !state.ambiguous && tool.taskPending && tool.taskId === taskId;
  const poll = async () => {
    if (!active()) return;
    const output = await taskOutput(state, tool);
    if (!active()) return;
    if (output && output !== previous) {
      previous = output;
      emitTaskProgress(state, tool, output);
    }
    setTimeout(() => void poll(), 500).unref();
  };
  setTimeout(() => void poll(), 500).unref();
}

async function readConversation(owner: ConversationQuery): Promise<void> {
  try {
    for await (const message of owner.q) {
      const state = owner.state, parent = qoderParentTool(message), primary = !parent.parentToolId;
      if (message.session_id && message.session_id !== state.contextId) throw new Error('qoder_context_identity_mismatch');
      if (message.type === 'system' && message.subtype === 'init') {
        owner.knownTools = new Set((message.tools ?? []).filter((tool: unknown) => typeof tool === 'string'));
        owner.fullAccessConfirmed = ['bypassPermissions', 'yolo'].includes(message.permissionMode);
        continue;
      }
      if (message.type === 'system' && message.subtype === 'mirror_error') { owner.mirrorFailed = true; owner.reusable = false; continue; }
      if (owner.prepared) { if (message.type === 'system') continue; throw new Error('qoder_preparation_unexpected_work'); }
      if (primary && message.type === 'result' && owner.resultIds.has(message.uuid)) continue;
      // Queue receipts are metadata for a known command, not new native work after its result.
      if (message.type === 'command_lifecycle' && owner.commandIds.has(message.command_uuid)) continue;
      if (primary && message.type === 'user' && message.origin?.kind === 'task-notification') {
        if (state.continuationIds?.has(message.uuid)) continue;
        const text = visibleText(message.message?.content);
        const taskId = /<task-id>([^<>]+)<\/task-id>/.exec(text)?.[1];
        const toolId = /<tool-use-id>([^<>]+)<\/tool-use-id>/.exec(text)?.[1];
        const status = /<status>([^<>]+)<\/status>/.exec(text)?.[1]?.trim();
        const tool = toolId ? state.tools.get(toolId) : undefined;
        // Text alone never establishes ownership. Require native origin and the exact launch receipt.
        const owned = !owner.closing && !state.stopping && !state.ambiguous && tool && tool.taskId === taskId && taskId && typeof message.uuid === 'string';
        // The status word says how the command ended; it never decides whether this turn owns it.
        if (owned && status && terminalTaskStatuses.has(status)) {
          owner.reusable = false; state.terminal = undefined; state.diagnostic = undefined;
          (state.continuationIds ??= new Set()).add(message.uuid);
          owner.commandIds.add(message.uuid);
          tool.taskPending = false; tool.status = 'completed';
          const output = await taskOutput(state, tool);
          if (output || status === 'failed') {
            const receipt = state.toolDetails.get(tool.id);
            const text = nativePreview([qoderTaskResult(receipt,{status}) ?? receipt, output].filter(Boolean).join('\n\n'));
            emit(state, { type: 'item', item: { id: tool.id, kind: 'tool', nativeTool: true, role: 'system', text, executionId: state.id, status: status === 'failed' ? 'failed' : 'completed' } });
          }
          emit(state, { type: 'observation', observation: observe(state) }); continue;
        }
        if (owned) {
          // An owned notification we cannot classify is not evidence of foreign work:
          // reopen the native continuation, but do not invent a terminal tool result.
          owner.reusable = false; state.terminal = undefined; state.diagnostic = undefined;
          (state.continuationIds ??= new Set()).add(message.uuid);
          owner.commandIds.add(message.uuid);
          emit(state, { type: 'observation', observation: observe(state) }); continue;
        }
        owner.reusable = false; state.ambiguous = true; state.diagnostic = 'qoder_task_owner_unconfirmed';
        state.unownedTasks.add(taskId ?? message.uuid ?? 'unidentified-notification');
        emit(state, { type: 'observation', observation: observe(state) }); continue;
      }
      if (message.type === 'system' && message.subtype === 'task_started' && !state.tools.has(message.tool_use_id)) {
        owner.reusable = false; state.ambiguous = true; state.diagnostic = 'qoder_task_owner_unconfirmed';
        if (typeof message.task_id === 'string' && message.task_id) state.unownedTasks.add(message.task_id);
        emit(state, { type: 'observation', observation: observe(state) }); continue;
      }
      if (message.type === 'system' && message.subtype === 'task_notification' && state.unownedTasks.delete(message.task_id) && !state.unownedTasks.size && state.diagnostic === 'qoder_task_owner_unconfirmed') { state.ambiguous = false; state.diagnostic = undefined; }

      if (message.type === 'system' && message.subtype === 'task_progress') {
        const tool = [...state.tools.values()].find(candidate => candidate.taskPending &&
          candidate.taskId === message.task_id && (!message.tool_use_id || candidate.id === message.tool_use_id));
        const progress = typeof message.summary === 'string' && message.summary.trim() ? message.summary : message.description;
        if (!owner.closing && !state.stopping && !state.ambiguous && tool && typeof progress === 'string' && progress.trim()) {
          emitTaskProgress(state, tool, progress);
        }
        continue;
      }

      if (state.terminal) {
        if (parent.parentToolId && state.tools.has(parent.parentToolId)) owner.reusable = false;
        else if (message.type === 'system' && message.subtype === 'task_started' && state.tools.has(message.tool_use_id)) owner.reusable = false;
        else if (message.type === 'user' && message.message?.content?.some((part: any) => part.type === 'tool_result') || message.type === 'system' && message.subtype === 'task_notification') owner.reusable = false;
        else if (message.type === 'system') continue;
        else { owner.reusable = false; state.ambiguous = true; state.diagnostic = 'qoder_late_native_activity'; emit(state, { type: 'observation', observation: observe(state) }); continue; }
      }
      // Warm reuse is admitted only by this exact native input echo, not an old child or tool event.
      if (owner.rounds > 1 && !state.echoed && !(primary && message.type === 'user' && message.uuid === state.id)) throw new Error('qoder_round_identity_unconfirmed');
      if (primary && message.type === 'system' && (message.subtype === 'status' || message.subtype === 'compact_boundary')) {
        if (message.subtype === 'status' && message.status === 'compacting') {
          accepted(state);
          state.contextCompaction ??= {id:state.id,startedAt:new Date().toISOString()};
        } else if (message.subtype === 'compact_boundary' || message.status === null) delete state.contextCompaction;
        emit(state, {type:'observation',observation:observe(state)});
      }
      if (primary && ['assistant', 'stream_event', 'result'].includes(message.type)) accepted(state);
      if (message.type === 'assistant') {
        if (primary && message.message?.id) state.completedMessages.add(message.message.id);
        const id = `message:${message.message?.id ?? message.uuid}`, text = visibleText(message.message?.content);
        if (text) emit(state, { type: 'item', item: { id, ...parent, kind: 'message', role: 'assistant', text, executionId: state.id, status: 'completed' } });
        for (const part of message.message?.content ?? []) if (part.type === 'tool_use') {
          state.tools.set(part.id, { id: part.id, label: String(part.name ?? '工具'), status: 'running' });
          emit(state, { type: 'item', item: { id: part.id, ...parent, kind: 'tool', nativeTool: true, role: 'system', name: part.name || undefined, participation: nativeParticipation(part.input===undefined?undefined:JSON.stringify(part.input),undefined,'pending'), input: nativePreview(JSON.stringify(part.input ?? {})), text: String(part.name ?? '工具') + '\n' + nativePreview(JSON.stringify(part.input ?? {})), executionId: state.id, status: 'running' } });
        }
      }
      if (message.type === 'stream_event') {
        const event = message.event, streamKey = parent.parentToolId ?? '';
        if (event?.type === 'message_start' && event.message?.id) state.streamMessages.set(streamKey, `message:${event.message.id}`);
        const id = state.streamMessages.get(streamKey);
        if (event?.type === 'content_block_delta' && event.delta?.type === 'text_delta' && id) {
          const text = (state.texts.get(id) ?? '') + String(event.delta.text ?? ''); state.texts.set(id, text);
          emit(state, { type: 'item', item: { id, ...parent, kind: 'message', role: 'assistant', text, executionId: state.id, status: 'running' } });
        }
        if (event?.type === 'message_stop' && id) {
          const text = state.texts.get(id);
          if (text) emit(state, { type: 'item', item: { id, ...parent, kind: 'message', role: 'assistant', text, executionId: state.id, status: 'completed' } });
          state.streamMessages.delete(streamKey);
        }
      }
      if (message.type === 'user') {
        const content = message.message?.content;
        if (primary && typeof message.uuid === 'string' && Array.isArray(content) && !content.some((part: any) => part.type === 'tool_result') && content.some((part: any) => part.type === 'image' || part.type === 'text' && part.text?.trim())) {
          if (message.uuid === state.id) { state.echoed = true; accepted(state); }
          state.inputAcks.get(message.uuid)?.resolve({ executionRef: { id: state.id }, inputItemId: message.uuid });
          state.unknownSupplements.delete(message.uuid);
          emit(state, { type: 'item', item: { id: message.uuid, clientRequestId: message.uuid, kind: 'message', role: 'user', text: visibleText(content), executionId: state.id, status: 'completed' } });
        }
        for (const [index, part] of (Array.isArray(content) ? content.filter((part: any) => part.type === 'tool_result') : []).entries()) {
          const tool = state.tools.get(part.tool_use_id); if (tool) tool.status = 'completed';
          const receipt = Array.isArray(message.tool_use_result) ? message.tool_use_result[index] : message.tool_use_result;
          const taskId = receipt?.kind === 'backgrounded' ? receipt.taskId : receipt?.backgroundTaskId;
          if (tool && typeof taskId === 'string' && taskId) {
            tool.taskId = taskId; tool.taskPending = true;
            if (typeof receipt.outputFile === 'string') observeTaskOutput(owner, state, tool, taskId, receipt.outputFile);
          }
          const text = nativePreview(visibleText(part.content)); state.toolDetails.set(part.tool_use_id, text);
          emit(state, { type: 'item', item: { id: part.tool_use_id, participation: nativeParticipation(undefined,part.content===undefined?undefined:visibleText(part.content),part.is_error?'failed':'unknown'), ...parent, kind: 'tool', nativeTool: true, role: 'system', text, executionId: state.id, status: part.is_error ? 'failed' : 'completed' } });
        }
      }
      if (message.type === 'system' && message.subtype === 'task_started') { const tool = state.tools.get(message.tool_use_id); if (tool) { tool.taskId = message.task_id; tool.taskPending = true; } }
      if (message.type === 'system' && message.subtype === 'task_notification') {
        const byTask = [...state.tools.values()].find(tool => tool.taskId === message.task_id);
        const byTool = typeof message.tool_use_id === 'string' ? state.tools.get(message.tool_use_id) : undefined;
        const tool = byTask ?? byTool;
        if (tool && (!message.tool_use_id || tool.id === message.tool_use_id) && (!tool.taskId || tool.taskId === message.task_id)) {
          tool.taskPending = false; tool.status = 'completed';
          const receipt = state.toolDetails.get(tool.id);
          const output = await taskOutput(state, tool);
          const result = qoderTaskResult(receipt, message);
          if (result || output) {
            const text = nativePreview([result ?? receipt, output].filter(Boolean).join('\n\n'));
            emit(state, { type: 'item', item: { id: tool.id, kind: 'tool', nativeTool: true, role: 'system', text, executionId: state.id, status: message.status === 'failed' ? 'failed' : 'completed' } });
          }
        } else if (tool) { owner.reusable = false; state.ambiguous = true; state.diagnostic = 'qoder_task_owner_unconfirmed'; }
      }
      if (primary && message.type === 'result') await endRound(owner, message);
      else emit(state, { type: 'observation', observation: observe(state) });
    }
    if (!owner.state.terminal && !owner.closing) throw new Error('qoder_terminal_observation_missing');
  } catch (error) {
    const state = owner.state;
    if (!state.stopping && state.child && state.child.exitCode === null && state.child.signalCode === null) await bounded(new Promise<void>(resolve => state.child!.once('exit', () => resolve())), 250).catch(() => {});
    if (!state.stopping && state.child && (state.child.exitCode !== null || state.child.signalCode !== null)) { state.nativeExited = true; state.blockedOnExit ||= state.pending.size > 0; }
    state.reject(state.nativeExited ? new Error('qoder_execution_observation_lost') : error);
    owner.reusable = false;
    await closeConversation(owner);
    for (const tool of state.tools.values()) if (tool.status === 'running') tool.status = 'unknown';
  }
}
async function dispatch(method: string, params: any): Promise<any> {
  if (method === 'initialize') {
    const sdk = await import(params.sdkModule ?? '@qoder-ai/qoder-agent-sdk').catch(() => { throw new Error('qoder_sdk_pair_required'); });
    for (const key of ['query', 'qodercliAuth', 'getSessionInfo', 'getSessionMessages', 'InMemorySessionStore', 'importSessionToStore', 'forkSession']) if (typeof sdk[key] !== 'function') throw new Error('qoder_sdk_pair_mismatch');
    if (!sdk.ProcessTransport) throw new Error('qoder_sdk_pair_mismatch');
    ({ query, qodercliAuth, ProcessTransport, getSessionInfo, getSessionMessages, InMemorySessionStore, importSessionToStore, forkSession } = sdk);
    shutdownDaemon = sdk.shutdownDaemon;
    executable = params.executable; workInstructions = params.interaction?.instructions ?? interactionPolicy.instructions; gateway = checkedGateway(params.gateway, { executorId: 'qoder', nativeBinding: 'gateway-lease' }); return {};
  }
  if (!executable) throw new Error('qoder_worker_not_initialized');
  if (method === 'account') return await accountQuery(params.cwd, 'account');
  if (method === 'models') return await accountQuery(params.cwd, 'models');
  if (method === 'fork') {
    const { records } = await transcript(params.contextId, params.cwd);
    const messages: any[] = await getSessionMessages(params.contextId, { dir: params.cwd, view: 'historical', includeSystemMessages: true, limit: 20000 });
    const executions = new Set([params.executionId, ...(params.inputItemIds ?? [])]);
    const item = qoderHistoryItems(messages, params.contextId, new Set(), records).find(value => !value.parentToolId && value.id === params.itemId && executions.has(value.executionId) && value.role === 'assistant');
    const selected = messages.findLastIndex(message => message.type === 'assistant' && `message:${message.message?.id ?? message.uuid}` === item?.id);
    const interruptions = qoderInterruptionIds(messages, records, params.contextId);
    const notifications = qoderTaskNotificationIds(records, params.contextId);
    let boundary = messages[selected];
    // Keep the native round's trailing tool results and interruption/closure
    // records, but never the next independent user input or its later answers.
    for (const message of messages.slice(selected + 1)) {
      const content = message.message?.content;
      const ordinary = message.type === 'user' && !message.parent_tool_use_id && !interruptions.has(message.uuid) && !notifications.has(message.uuid) && Array.isArray(content) &&
        !content.some((part: any) => part.type === 'tool_result') && content.some((part: any) => part.type === 'image' || part.type === 'text' && part.text?.trim());
      if (ordinary && !executions.has(message.uuid)) break;
      boundary = message;
    }
    if (!item || !boundary?.uuid || !records.some(record => record.uuid === boundary.uuid)) throw new Error('agent_fork_boundary_unavailable');
    return await forkSession(params.contextId, { dir: params.cwd, upToMessageId: boundary.uuid, title: '新对话' });
  }
  if (method === 'resume') { await checkHistory(params.contextId, params.cwd); const info = await getSessionInfo(params.contextId, { dir: params.cwd }); if (!info || info.sessionId !== params.contextId || info.cwd && info.cwd !== params.cwd) throw new Error('qoder_context_not_found'); return {}; }
  if (method === 'history') return await history(params.contextId, params.cwd, params.snapshotId, params.cursor);
  if (method === 'prepare') { await execute({...params,clientRequestId:randomUUID()},true); return {}; }
  if(method==='verify-upgrade') {
    const id=randomUUID();const owner:AuxiliaryQuery={q:undefined};
    auxiliaryQueries.add(owner);
    try {
      const base=options(process.cwd(),undefined,child=>{owner.child=child;});
      owner.q=query({prompt:'Reply with a short greeting. Do not use tools.',options:{...base,persistSession:false,settingSources:[],skills:[],tools:[],mcpServers:{},maxTurns:1,canUseTool:async()=>({behavior:'deny',message:'Upgrade validation cannot use tools.'})}});
      await bounded(owner.q.initializationResult(),15_000,'qoder_upgrade_conversation_failed');
      await bounded((async()=>{
        let replied=false;
        for await(const message of owner.q){
          if(message.type==='assistant'&&visibleText(message.message?.content).trim())replied=true;
          if(message.type==='result'){
            if(message.is_error||!replied)throw new Error('qoder_upgrade_conversation_failed');
            return;
          }
        }
        throw new Error('qoder_upgrade_conversation_failed');
      })(),30_000,'qoder_upgrade_conversation_failed');
      return {verified:true};
    }finally{await closeAuxiliary(owner);auxiliaryQueries.delete(owner);}
  }
  if (method === 'send') {
    try{await execute(params);return {};}
    catch(error){const state=live.get(params.contextId);if(state&&state.id===params.clientRequestId&&!state.dispatched&&!state.accepted){if(error instanceof Error&&/^(?:qoder_|agent_)[a-z0-9_]+$/.test(error.message))throw error;throw new Error(state.startupFailure??'qoder_initialization_failed');}throw error;}
  }
  if (method === 'supplement') {
    const state = live.get(params.contextId);
    if (!state?.accepted || state.terminal || state.stopping || state.id !== params.executionId) throw new Error('agent_supplement_rejected');
    const content = [{ type: 'text', text: params.text }, ...await Promise.all((params.images ?? []).map(async (image: { path: string; mimeType: string }) => ({ type: 'image', source: { type: 'base64', media_type: image.mimeType, data: (await readFile(image.path)).toString('base64') } })))];
    if (state.terminal || state.stopping) throw new Error('agent_supplement_rejected');
    let ack!: { resolve(value: { executionRef: { id: string }; inputItemId: string }): void; reject(error: Error): void };
    const received = new Promise<{ executionRef: { id: string }; inputItemId: string }>((resolve, reject) => { ack = { resolve, reject }; });
    received.catch(() => {}); state.inputAcks.set(params.clientRequestId, ack);
    state.owner!.commandIds.add(params.clientRequestId);
    try {
      state.owner!.input.push({ type: 'user', message: { role: 'user', content }, parent_tool_use_id: null, uuid: params.clientRequestId, session_id: state.contextId, priority: 'next', shouldQuery: false });
      return await bounded(received, 10000, 'agent_supplement_unknown');
    } catch (error) { state.unknownSupplements.add(params.clientRequestId); if (state.owner) state.owner.reusable = false; throw error; }
    finally { if (state.inputAcks.get(params.clientRequestId) === ack) state.inputAcks.delete(params.clientRequestId); }
  }
  if (method === 'unaccepted-release-check') {
    const state=live.get(params.contextId),owner=conversations.get(params.contextId);
    if(auxiliaryQueries.size || state && (state.id!==params.clientRequestId || state.accepted || state.pending.size || state.tools.size || state.unownedTasks.size || state.settling) || !state && owner && !owner.prepared || [...live.values()].some(item=>item!==state&&!item.nativeExited&&!item.terminal))return {released:false};
    if(owner)await closeConversation(owner);
    return {released:!owner||Boolean(owner.exited)};
  }
  if (method === 'close') {
    for (const snapshot of [...historySnapshots.values()]) releaseHistorySnapshot(snapshot);
    await Promise.allSettled([...auxiliaryQueries].map(async owner=>{await closeAuxiliary(owner);}));
    await Promise.allSettled([...live.values()].map(async item => {
      item.stopping = true; for (const pending of item.pending.values()) pending.resolve({ behavior: 'deny', message: 'Host closed.' });
      if (item.owner) await closeConversation(item.owner); else await bounded(item.q.close(), 2000).catch(() => {}); if (item.child) await closeOwnedProcess(item.child, 1000);
    }));
    // Query.close() closes a session, not the SDK's process-scoped daemon.
    // This worker owns the SDK instance; close its daemon before acknowledging
    // runtime shutdown so the exact process-group release proof can converge.
    if(shutdownDaemon)await bounded(Promise.resolve(shutdownDaemon()),2000);
    return {};
  }
  const state = live.get(params.contextId);
  if (method === 'release-check') {
    if (!state || state.id !== params.executionId) return { ended: false, blocked: true };
    if (!state.settling && canClose(state) && state.owner) await closeConversation(state.owner);
    return { ended: Boolean(state.nativeExited || state.terminal), executionState:state.terminal&&[...state.tools.values()].every(tool=>!unresolvedTool(tool))?'ended':'unknown', blocked: Boolean(state.settling || protectedWork(state)) || [...live.values()].some(item => item.id !== state.id && (!item.nativeExited && !item.terminal || protectedWork(item))) || auxiliaryQueries.size > 0 };
  }
  if (method === 'observe' && !state) {
    const { messages, records } = await transcript(params.contextId, params.cwd);
    return qoderInterruptedObservation(messages, records, params.contextId, params.executionId);
  }
  if (!state || params.executionId && state.id !== params.executionId) throw new Error('qoder_exact_live_turn_unavailable');
  if (method === 'observe') return observe(state);
  if (method === 'stop') {
    if (params.toolId) { const tool = state.tools.get(params.toolId); if (!tool?.taskId) throw new Error('qoder_exact_tool_stop_unavailable'); await bounded(state.q.stopTask(tool.taskId), 5000); }
    else {
      state.stopping = true;
      // Interrupting generation alone does not prove that owned background tasks stopped.
      // Request their native cancellation before interrupt closes this exact query channel.
      const tasks=[...state.tools.values()].filter(tool=>tool.taskId&&unresolvedTool(tool));
      await Promise.all(tasks.map(async tool=>{try{await bounded(state.q.stopTask(tool.taskId!),5000);}catch{if(tool.status!=='completed')tool.status='unknown';}}));
      if (!state.terminal || state.ambiguous || state.pending.size) await bounded(state.q.interrupt(),5000);
      // Interrupt leaves queued inputs alive by contract (still_queued survives); only a
      // confirmed native queue removal resolves their delivery unknown.
      await cancelUnknownSupplements(state);
    }
    return observe(state);
  }
  if (method === 'reply') {
    const pending = state.pending.get(params.requestId); if (!pending || state.terminal && !(pending.child && state.terminal === 'completed' && !state.owner?.closing)) throw new Error('agent_request_stale');
    if (pending.request.kind === 'approval') {
      if (params.answer !== 'approve' && params.answer !== 'deny') throw new Error('agent_approval_answer_invalid');
      pending.resolve(params.answer === 'approve' ? { behavior: 'allow', updatedInput: pending.input } : { behavior: 'deny', message: 'User declined this operation.' });
    } else {
      const answers: Record<string, string> = {};
      for (const question of pending.request.questions ?? []) {
        const value = params.answer?.[question.id]; const selected = Array.isArray(value) ? value : typeof value === 'string' ? [value] : [];
        if (!selected.length || selected.some((item: any) => typeof item !== 'string')) throw new Error('agent_question_answer_invalid'); answers[question.label] = selected.join(', ');
      }
      pending.resolve({ behavior: 'allow', updatedInput: { ...pending.input, answers } });
    }
    state.pending.delete(params.requestId); emit(state, { type: 'request-resolved', requestId: params.requestId }); return {};
  }

  throw new Error('qoder_worker_method_unsupported');
}
const lines = createInterface({ input: process.stdin });
lines.on('line', line => {
  if (Buffer.byteLength(line) > 8 * 1024 * 1024) { send({ id: null, error: { code: -32600, message: 'agent_input_too_large' } }); return; }
  let message: any; try { message = JSON.parse(line); } catch { return; }
  void dispatch(message.method, message.params ?? {}).then(result => send({ id: message.id, result })).catch(error => {
    const code = typeof error?.message === 'string' && /^(?:qoder_|agent_)[a-z0-9_]+$/.test(error.message) ? error.message : 'qoder_native_operation_failed'; send({ id: message.id, error: { code: -32000, message: code } });
  });
});
lines.on('close', () => { void dispatch('close', {}).finally(() => process.exit(0)); });
let terminating = false;
for (const signal of ['SIGTERM', 'SIGINT'] as const) process.on(signal, () => {
  if (terminating) return; terminating = true;
  void dispatch('close', {}).finally(() => process.exit(0));
});

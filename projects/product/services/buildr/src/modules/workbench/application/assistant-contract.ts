import { generationPolicy, generationInputBytes as modelBudget } from '@buildr-ai/buildr-harness';
import { requestGeneration } from '../domain/assistant-answer.ts';
import { type assistantWindows, publicBubble } from './assistant-window.ts';
import { createHash } from 'node:crypto';
import type { AgentOperations, CatalogModel } from '@buildr-ai/buildr-harness';
import type { createDevelopmentWorkbench } from './development-workbench.ts';
import { requireThat, type Event, type Selection, type FileInput, type Input } from '../domain/assistant.ts';
export { requireThat, type Selection, type FileInput, type Input, type Event, type Job } from '../domain/assistant.ts';
import { workTaskId } from './development-workbench.ts';

export type Goals = ReturnType<typeof createDevelopmentWorkbench>;
export const activityPriority = ['answer', 'thinking', 'decision', 'report', 'check'] as const;
export type AssistantPort = {
  plans?: import('./plan-chat.ts').PlanChat;
  activity?: (phase: typeof activityPriority[number]) => () => void;
  windows?: ReturnType<typeof assistantWindows>;
  catalog(): Promise<{ models: CatalogModel[] }>;
  connections: Pick<AgentOperations['connections'], 'list'>;
  generate: AgentOperations['models']['generate'];
  generateBackground?: AgentOperations['models']['generate'];
  lifetime?: AbortSignal;
  reusedTurn?: () => boolean;
  draining?: () => boolean;
  turnSignal?: (run: string, timeoutMs: number) => AbortSignal;
  onSubmit?: (run: string, claim: () => void) => void;
  subscribe?: AgentOperations['conversations']['subscribe'];
  instance?: string;
  sessionDirectory?: readonly string[];
  workspaceDirectory?: Record<string, {name: string; description?: string} | null>;
  currentScopes?: () => string[];
  onSteerSupport?: (available:boolean, budget:number) => void;
  onBatch?: (batch: Event[] | undefined) => void;
  onAudit?: (active: boolean) => void;
  onReview?: (current: () => boolean, scope?: string) => void;
  onJoin?: (lease: {claim():void; release():void}) => void;
  conversations: Pick<
    AgentOperations['conversations'],
    | 'update'
    | 'titlesWithin'
    | 'searchWithin'
    | 'retireAssistant'
    | 'readDraft'
    | 'startDraft'
    | 'lookupDraft'
    | 'read'
    | 'send'
    | 'lookupRequest'
    | 'supplement'
    | 'readRunFinalReply'
    | 'reply'
    | 'stopAll'
    | 'addDraftImage'
    | 'addAttachment'
  >;
};
export function diagnostic(error: unknown): string {
  const code = (error as { code?: string })?.code;
  return error instanceof Error && typeof code === 'string' && /^(agent_|model_|development_workbench_)/.test(code)
    ? error.message.slice(0, 500)
    : error instanceof Error && error.name === 'TimeoutError'
      ? '模型响应超时，未确认结果。'
      : '助手暂时无法核对服务结果，请检查接入与后台状态。';
}
/** True when the execution backend explicitly refused to accept a new operation
 * during a generation switch (503). Safe to defer and retry without replay. */
export function isProcessSwitching(error: unknown): boolean {
  const value = error as { code?: unknown; status?: unknown } | undefined;
  return value?.code === 'agent_process_switching' && (value.status === undefined || value.status === 503);
}
export function selection(value: Selection, execution = false, v2 = false): Selection {
  const key = (v: unknown) => typeof v === 'string' && v.length > 0 && v.length < 512;
  requireThat(
    value &&
      key(value.model) &&
      key(value.identity) &&
      ((!execution && value.connection === undefined) || key(value.connection)) &&
      (value.serviceTier === undefined || key(value.serviceTier)) &&
      (value.effort === undefined || key(value.effort)) &&
      (!v2 || value.decisionEffort === undefined || key(value.decisionEffort)),
    '请选择可用的模型和执行组合。',
  );
  return {
    model: value.model,
    identity: value.identity,
    ...(value.serviceTier ? { serviceTier: value.serviceTier } : {}),
    ...(v2 && value.decisionEffort ? { decisionEffort: value.decisionEffort } : {}),
    ...(value.effort ? { effort: value.effort } : {}),
    ...(value.connection ? { connection: value.connection } : {}),
  };
}
export type Incoming = Omit<Input, 'file' | 'files'> & { file?: FileInput; files?: FileInput[] };
export function incoming(raw: Incoming, v2 = false): Input {
  requireThat(
    raw &&
      typeof raw.id === 'string' &&
      workTaskId.test(raw.id) &&
      typeof raw.text === 'string' &&
      raw.text.trim() &&
      Buffer.byteLength(raw.text) <= 32 * 1024,
    '请提供有效的消息身份和 32 KiB 以内的内容。',
  );
  requireThat(
    ['chat', 'auto', 'review'].includes(raw.mode) &&
      Array.isArray(raw.scopes) &&
      raw.scopes.length <= 20 &&
      raw.scopes.every((id) => typeof id === 'string' && workTaskId.test(id)) &&
      new Set(raw.scopes).size === raw.scopes.length,
    '请选择有效的工作空间。',
  );
  if (raw.replyTo !== undefined)
    requireThat(typeof raw.replyTo === 'string' && !!raw.replyTo && raw.replyTo.length <= 128, '引用消息无效。');
  const { id, text, mode, scopes, goal, goalRevision, task, file, material } = raw;
  requireThat(
    !goal || (typeof goal === 'string' && workTaskId.test(goal) && Number.isSafeInteger(goalRevision)),
    '请刷新目标版本。',
  );
  requireThat(
    !task || (goal && typeof task === 'string' && workTaskId.test(task) && mode === 'auto'),
    '请核对接续的执行任务。',
  );
  const automatic = raw.routing === 'task';
  requireThat(raw.routing === undefined || (automatic && scopes.length === 0), '按任务派发不接受指定空间列表。');
  requireThat(automatic || mode === 'chat' || scopes.length, '执行前需要指定工作空间。');
  requireThat(!file || !material, '请一次转交一份资料。');
  requireThat(
    raw.forwardFile === undefined || (raw.forwardFile === true && file && mode !== 'chat'),
    '请核对附件转交范围。',
  );
  if (file && mode === 'chat') requireThat(raw.readInChat === true, '请明确将附件发给主聊。');
  // Legacy clients only supported forwarding. Reading the same file in chat is a separate grant.
  if (file && mode !== 'chat' && (automatic || raw.readInChat !== undefined || raw.forwardFile !== undefined))
    requireThat(raw.forwardFile === true, '请明确是否将附件转交给执行方。');
  if ((file && mode !== 'chat') || material)
    requireThat(mode !== 'chat' && (automatic || scopes.length === 1), '资料只能转交给单一指定工作空间。');
  const refs = raw.attachmentIds;
  if (refs !== undefined)
    requireThat(
      Array.isArray(refs) &&
        refs.length > 0 &&
        refs.length <= 20 &&
        new Set(refs).size === refs.length &&
        refs.every((id) => typeof id === 'string' && workTaskId.test(id)) &&
        !file &&
        !raw.files &&
        !material &&
        !raw.readInChat &&
        !raw.forwardFile,
      '请核对附件标识和数量（最多20份）。',
    );
  const files = raw.files;
  if (files !== undefined)
    requireThat(
      Array.isArray(files) &&
        files.length > 0 &&
        files.length <= 8 &&
        !file &&
        !material &&
        raw.readInChat === undefined &&
        raw.forwardFile === undefined,
      '一次最多添加 8 份附件，不能与目标资料混发。',
    );
  for (const file of files ?? (raw.file ? [raw.file] : []))
    requireThat(
      file &&
        typeof file.data === 'string' &&
        file.data.length <= 6 * 1024 * 1024 &&
        /^[A-Za-z0-9+/]+={0,2}$/.test(file.data) &&
        typeof file.name === 'string' &&
        file.name.trim() &&
        file.name.length <= 255 &&
        !/[\\/\0]/.test(file.name) &&
        typeof file.mimeType === 'string' &&
        file.mimeType.length <= 150,
      '请提供有效的图片或文档（不超过 4 MiB）。',
    );
  if (material) requireThat(goal && typeof material === 'string' && workTaskId.test(material), '请从目标选择资料。');
  return {
    id,
    text,
    mode,
    scopes,
    goal,
    goalRevision,
    ...(raw.replyTo ? { replyTo: raw.replyTo } : {}),
    task,
    ...(automatic ? { routing: 'task' as const } : {}),
    ...(refs ? { attachmentIds: refs } : {}),
    assistant: selection(raw.assistant, false, v2),
    material,
    ...(files
      ? {
          files: files.map(({ name, mimeType, data }) => ({ name, mimeType, size: Buffer.byteLength(data, 'base64') })),
        }
      : {}),
    ...(file && raw.readInChat === true ? { readInChat: true as const } : {}),
    ...(raw.forwardFile === true ? { forwardFile: true as const } : {}),
    ...(file ? { file: { name: file.name, mimeType: file.mimeType } } : {}),
    ...(mode !== 'chat' && (!automatic || raw.executor) ? { executor: selection(raw.executor!, true) } : {}),
  };
}
export { modelBudget };
export function directoryBytes(port: AssistantPort) {
  const directory = port.workspaceDirectory;
  if (!directory) return 0;
  const ready = Object.fromEntries(Object.entries(directory).flatMap(([id,item])=>item ? [[id,item.name]] : []));
  return Buffer.byteLength(JSON.stringify([directory,ready])) + 512;
}

export function requirePromptSpace(available: number, required: number) {
  if (required > available) throw Object.assign(
    new Error(`当前消息、必要资料和提示词超出 Buildr 本地输入预算（需要 ${required} 字节，可用 ${available} 字节），未发送给模型。请减少资料或选择更大窗口。`),
    { code: 'development_workbench_prompt_budget', status: 409 },
  );
}
export function chatIssue(model: CatalogModel, connection?: string) {
  const reason = generationPolicy(model).issue(connection);
  if (reason) return reason;
  if (modelBudget(model) < 256)
    return `当前窗口只有 ${model.contextWindow} tokens，连短消息也发不出。请另选模型，或在账号设置核对窗口大小（500K 是 50 万）。`;
}
export function choice(models: CatalogModel[], pick: Selection, chat = false) {
  const m = models.find((m) => m.id === pick.model && m.accountIdentity === pick.identity);
  requireThat(
    m?.available && m.enabled !== false && (pick.connection || generationPolicy(m).direct),
    '所选账号已变化、模型不可用或不支持无工具答复；未切换其他模型。',
    409,
  );
  const tierId = pick.serviceTier ?? m.defaultServiceTier;
  const tier = m.serviceTiers?.find((item) => item.id === tierId);
  requireThat(!tierId || tier, '服务档位已变化，请重新选择。', 409);
  const selected = tier ? {
    ...m,
    contextWindow: tier.contextWindow === undefined ? m.contextWindow
      : Math.min(tier.contextWindow, m.contextWindowOverride ?? tier.contextWindow),
    reasoningEfforts: tier.reasoningEfforts ?? m.reasoningEfforts,
  } : m;
  if (chat || !pick.connection) {
    const issue = chatIssue(selected, pick.connection);
    requireThat(!issue, issue ?? '', 409);
  }
  requireThat(
    !pick.effort || selected.reasoningEfforts?.some((item) => item.id === pick.effort),
    '推理档位已变化，请重新选择。',
    409,
  );
  if (pick.connection)
    requireThat(
      m.executorCompatibility?.find((c) => c.connectionId === pick.connection)?.compatible !== false &&
        (m.sharing?.kind !== 'executor-exclusive' || m.sharing.executors.includes(pick.connection)),
      '所选执行方与模型不兼容。',
    );
  return selected;
}
// Older selections and scheduled checks store a model and account only.
// Resolve a native route only if that exact provider has one eligible owner.
export async function assistantRoute(port: AssistantPort, model: CatalogModel, pick: Selection, images: boolean, session: boolean) {
  const connections = pick.connection || session ? (await port.connections.list()).connections : [];
  const policy = generationPolicy(model, connections);
  const options = {images, session};
  let connection = pick.connection;
  if (session && !connection) {
    const native = policy.routes.filter(c => policy.resolve(c.id,options).mode === 'restricted');
    if (native.length === 1) connection = native[0]!.id;
  }
  const route = policy.resolve(connection, options);
  if (port.instance && route.mode === 'tool-free') return {connection, ...route, mode:'unavailable' as const,
    reason: images ? '当前组合不支持常驻会话图片，请更换模型或 Harness。' : '工作助手需要支持常驻原生会话的模型和 Harness，请重新选择。'};
  return {connection, ...route};
}

// Persist only bounded categories. Provider messages may contain private data.
export function generationFailure(error: {code?:string; name?:string; status?:number; staleReview?:boolean}) {
  if (error.staleReview) return 'staleReview';
  if (error.code === 'model_rate_limited' || error.status === 429) return 'limited';
  if (error.name === 'TimeoutError' || error.code === 'agent_session_timeout' || error.code === 'agent_session_timeout_ended') return 'timeout';
  if (error.name === 'AbortError' || error.code === 'agent_session_aborted') return 'cancelled';
  if (error.name === 'Handoff' || error.code === 'agent_process_switching') return 'handoff';
  if (error.code === 'agent_operation_result_unknown' || error.code === 'agent_session_unconfirmed') return 'unconfirmed';
  if (error.code === 'agent_session_busy') return 'busy';
  if (error.status === 409) return 'conflict';
  return error.code === 'development_workbench_assistant_invalid' ? 'invalid' : 'other';
}

export async function generate(
  port: AssistantPort,
  model: CatalogModel,
  pick: Selection,
  role: 'answer' | 'decision' | 'check',
  compose: string | ((session: boolean) => string),
  imageDataUrls?: string[],
  channel?: string,
  metric: 'answer' | 'decision' | 'check' = role,
  thread?: { attempt?:import('../domain/assistant.ts').Usage['attempt']; evidenceKey?:string; consumed?: Event[]; recovery?: { current: { id:string }[]; recent: unknown[] }; recheck?: boolean; remaining?:number; fullEvidence?: boolean; lookup?:boolean; append?: number; checkpointId?:string; previousCheckpoint?:string; incremental: boolean; receipt?: { goal: string; task: string; run?:string } },
) {
  const reasoningEffort = role === 'answer' ? pick.effort : pick.decisionEffort ?? pick.effort;
  requireThat(!reasoningEffort || model.reasoningEfforts?.some(item => item.id === reasoningEffort),
    '推理强度已不可用，请重新选择。', 409);
  const route = await assistantRoute(port, model, pick, !!imageDataUrls?.length, !!port.instance && role !== 'check');
  requireThat(!route.reason, route.reason ?? '', 409);
  port.onSteerSupport?.(route.steer && !thread?.lookup && !imageDataUrls?.length, modelBudget(model));
  const prompt = typeof compose === 'string' ? compose : compose(route.mode === 'restricted');
  const runId = crypto.randomUUID();
  const recovery = thread?.incremental && thread.recovery;
  const stamp = (id: string) => createHash('sha256').update(id).digest('hex');
  const checkpoint = thread?.checkpointId ?? (recovery && JSON.stringify(recovery.current.map(item => item.id)));
  const start = prompt.indexOf('\n\n{"recent":[');
  const replay = checkpoint ? {
    current: stamp(checkpoint),
    ...(thread?.previousCheckpoint && {previous:stamp(thread.previousCheckpoint)}),
    // Current inputs are already present in the live tail. Only acknowledge
    // their exact public form after this turn succeeds on this native thread.
    consumed: thread?.consumed?.map(event => createHash('sha256')
      .update(JSON.stringify({recent:[publicBubble(event)]}), 'utf16le').digest('hex')),
    ...(thread?.append && {append:thread.append, repeatImages:thread.lookup}),
    ...(recovery && !thread?.append && start >= 0 && {historyStart: start+2}),
  } : undefined;
  const directory = route.mode === 'restricted' ? port.workspaceDirectory : undefined;
  // Bound cold recovery as well as warm turns. Only the native owner knows
  // whether a checkpoint survived a restart, failed turn or compaction.
  requirePromptSpace(modelBudget(model), Buffer.byteLength(prompt) +
    directoryBytes(port));
  const cacheChannel = directory ? metric : channel;
  const key = cacheChannel
    ? createHash('sha256')
        .update(JSON.stringify([pick, role, cacheChannel]))
        .digest('hex')
        .slice(0, 32)
    : undefined;
  const resident = !!port.instance && route.mode === 'restricted';
  let usage: Parameters<ReturnType<typeof assistantWindows>['record']>[1] = resident ? { sessionCache: null } : {};
  const started = performance.now();
  // A historical whole-goal review is a single bounded, tool-free turn.
  // Keep ordinary chat, routing and receipt turns on their original deadline.
  const extendedDecision = role === 'decision' && metric === 'check' && !!thread?.receipt && thread.recheck === true;
  const timeoutMs = extendedDecision ? 240_000 : 90_000;
  // Let the restricted turn report its terminal interrupt before the
  // transport deadline. A client-side abort alone proves no such thing.
  const boundedMs = Math.min(thread?.remaining ?? Infinity,timeoutMs + (resident && thread?.receipt && metric === 'check' ? 5000 : 0));
  const deadline = port.turnSignal?.(runId, boundedMs) ?? AbortSignal.timeout(boundedMs);
  // A directory is mutable input, never a native thread or cache identity.
  const visibility = stamp('assistant-session-v2:' + metric);
  const measure = (failure?: typeof usage.failure) => {
    if (port.reusedTurn?.()) return;
    port.windows?.record(metric, {
      ...(failure ? {} : usage), failure, model: model.modelId, tier: pick.serviceTier ?? model.defaultServiceTier,
      mode: resident ? 'resident' : 'direct',
      ...(thread?.receipt && { goal:thread.receipt.goal, task:thread.receipt.task, run:thread.receipt.run }),
      attempt:thread?.append || thread?.lookup ? 'lookup' : thread?.attempt, evidenceKey:thread?.evidenceKey,
      lookup: !!thread?.append || !!thread?.lookup, image: !!imageDataUrls?.length,
      timings: { ...usage.timings, generationMs: Math.round(performance.now() - started) },
    }, resident ? {
      account: JSON.stringify([model.accountId, model.accountIdentity]),
      selection: JSON.stringify([route.connection, model.modelId, pick.serviceTier ?? model.defaultServiceTier, reasoningEffort]),
    } : undefined, recovery && !thread?.append ? thread?.consumed?.[0]?.seq : undefined);
  };
  const text = await requestGeneration(port, {
    ...(port.instance && route.mode === 'restricted'
      ? { restricted: {
          instance: port.instance, role: role === 'answer' ? 'answer' as const : 'decision' as const,
          visibility,
          ...(extendedDecision && {extendedDecision: true}),
          keepWarm: true,
          replay: { ...(replay ?? {current: stamp(runId)}), directory, evidence:!!thread?.receipt, ...(thread?.fullEvidence && {fullEvidence:true}) },
          // A self-contained receipt routing/confirmation turn carries no
          // reusable policy and must not displace the last planning header.
          ...(thread?.incremental ? { stablePrefix: (thread.append || (metric !== 'check' && thread.receipt)
            ? 0 : prompt.lastIndexOf('\n\n') + 2) } : {}),
        } } : {}),
    onUsage: (value) => {
      const { sessionCache, ...diagnostics } = value;
      usage = resident ? { ...diagnostics, sessionCache: sessionCache ?? null } : diagnostics;
    },
    accountId: model.accountId,
    expectedIdentity: pick.identity,
    modelId: model.modelId,
    agentId: route.connection ?? 'buildr-assistant',
    ...(route.connection ? {harnessId: route.connection} : {}),
    conversationId: `assistant:${role}:${runId}`,
    ...(key ? { promptCacheKey: key } : {}),
    runId,
    serviceTier: pick.serviceTier,
    reasoningEffort,
    signal: deadline,
    ...(imageDataUrls?.length ? { imageDataUrls } : {}),
    prompt,
  }, port.instance && role === 'decision' ? thread?.receipt : undefined, !!port.instance && role==='decision' && thread?.lookup===true).catch(error => {
    if (deadline.aborted && deadline.reason?.name === 'TimeoutError' && thread?.receipt) {
      measure('timeout');
      throw Object.assign(new Error('复核请求已超时，生成结果尚未确认。'), {code:'agent_session_timeout'});
    }
    measure(generationFailure(error ?? {}));
    throw error;
  });
  measure();
  return text;
}

import { requestGeneration } from '../domain/assistant-answer.ts';
import type { assistantWindows } from './assistant-window.ts';
import { createHash } from 'node:crypto';
import type { AgentOperations, CatalogModel } from '@buildr-ai/buildr-harness';
import type { createDevelopmentWorkbench } from './development-workbench.ts';
import { requireThat, type Event, type Selection, type FileInput, type Input } from '../domain/assistant.ts';
export { requireThat, type Selection, type FileInput, type Input, type Event, type Job } from '../domain/assistant.ts';
import { workTaskId } from './development-workbench.ts';

export type Goals = ReturnType<typeof createDevelopmentWorkbench>;
export const activityPriority = ['answer', 'thinking', 'decision', 'report', 'check'] as const;
export type AssistantPort = {
  activity?: (phase: typeof activityPriority[number]) => () => void;
  windows?: ReturnType<typeof assistantWindows>;
  catalog(): Promise<{ models: CatalogModel[] }>;
  connections: Pick<AgentOperations['connections'], 'list'>;
  generate: AgentOperations['models']['generate'];
  subscribe?: AgentOperations['conversations']['subscribe'];
  instance?: string;
  onSteerSupport?: (available:boolean) => void;
  onDecision?: (batch: Event[]) => void;
  conversations: Pick<
    AgentOperations['conversations'],
    | 'update'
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
function selection(value: Selection, execution = false): Selection {
  const key = (v: unknown) => typeof v === 'string' && v.length > 0 && v.length < 512;
  requireThat(
    value &&
      key(value.model) &&
      key(value.identity) &&
      ((!execution && value.connection === undefined) || key(value.connection)) &&
      (value.serviceTier === undefined || key(value.serviceTier)) &&
      (value.effort === undefined || key(value.effort)),
    '请选择可用的模型和执行组合。',
  );
  return {
    model: value.model,
    identity: value.identity,
    ...(value.serviceTier ? { serviceTier: value.serviceTier } : {}),
    ...(value.effort ? { effort: value.effort } : {}),
    ...(value.connection ? { connection: value.connection } : {}),
  };
}
export type Incoming = Omit<Input, 'file' | 'files'> & { file?: FileInput; files?: FileInput[] };
export function incoming(raw: Incoming): Input {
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
  if (raw.recentReading !== undefined) {
    const ref = raw.recentReading;
    requireThat(!raw.replyTo && ref && typeof ref.message === 'string' && ref.message.length > 0 &&
      ref.message.length <= 128 && Number.isSafeInteger(ref.index) && ref.index >= 0, '阅读背景无效。');
  }
  if (raw.readingIndex !== undefined) requireThat(raw.replyTo && Number.isSafeInteger(raw.readingIndex) && raw.readingIndex >= 0, '材料引用无效。');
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
    ...(raw.recentReading ? { recentReading: { message: raw.recentReading.message, index: raw.recentReading.index } } : {}),
    ...(raw.readingIndex !== undefined ? { readingIndex: raw.readingIndex } : {}),
    ...(raw.replyTo ? { replyTo: raw.replyTo } : {}),
    task,
    ...(automatic ? { routing: 'task' as const } : {}),
    ...(refs ? { attachmentIds: refs } : {}),
    assistant: selection(raw.assistant),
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
type Connections = Awaited<ReturnType<AssistantPort['connections']['list']>>['connections'];
function gemini(m: CatalogModel) {
  return [m.modelId,m.label].some(value => /(?:^|\/)gemini(?=[\s\d_.-]|$)/i.test(value ?? ''));
}
export function compatibleExecutors(m: CatalogModel, connections: Connections) {
  return connections.filter(c => {
    if (gemini(m) && c.id !== 'antigravity') return false;
    if (!c.enabled || !c.configPath || c.sendGate?.state === 'paused' || !c.capabilities.text) return false;
    if (m.sharing?.kind === 'executor-exclusive' && !m.sharing.executors.includes(c.id)) return false;
    const declared = m.executorCompatibility?.find(item => item.connectionId === c.id);
    if (declared) return declared.compatible;
    const native = c.modelPolicy?.native;
    if (native?.sourceProviders.includes(m.provider)) return native.binding !== 'gateway-lease' || m.inference !== 'none';
    return !native?.exclusive && (!c.modelPolicy || !!c.modelPolicy.gateway) && m.inference !== 'none';
  });
}
export function nativeChat(m: CatalogModel) {
  return m.provider === 'native-antigravity' && m.sharing?.kind === 'executor-exclusive' && m.sharing.executors.includes('antigravity');
}
export function canGenerate(m: CatalogModel) {
  return m.available && m.inference !== 'none' && m.sharing?.kind !== 'executor-exclusive';
}
export function modelBudget(model: CatalogModel) {
  // Conservative byte allowance, reserving output and protocol space.
  return Math.min(
    96000,
    Math.max(0, (model.contextWindow ?? 64000) - Math.min(4096, model.maxOutputTokens ?? 4096) - 1024),
  );
}
// Reserves space for semantic rules, plan schema, and resource-loaded closeout rules.
export const promptReserve = 7680;
export function chatIssue(model: CatalogModel, connection?: string) {
  if (gemini(model) && !nativeChat(model)) return 'Gemini 仅支持通过 Antigravity 使用，请选择 Google AI 账号。';
  if (!canGenerate(model) && !(nativeChat(model) && connection === 'antigravity')) return '此账号只能在执行对话中使用。请为主聊选择其他模型。';
  if (modelBudget(model) < promptReserve + 256)
    return `当前窗口只有 ${model.contextWindow} tokens，连短消息也发不出。请另选模型，或在账号设置核对窗口大小（500K 是 50 万）。`;
}
export function choice(models: CatalogModel[], pick: Selection, chat = false) {
  const m = models.find((m) => m.id === pick.model && m.accountIdentity === pick.identity);
  requireThat(
    m?.available && m.enabled !== false && (pick.connection || canGenerate(m)),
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
export async function generate(
  port: AssistantPort,
  model: CatalogModel,
  pick: Selection,
  role: 'answer' | 'decision' | 'check',
  prompt: string,
  imageDataUrls?: string[],
  channel?: string,
  metric: 'answer' | 'decision' | 'check' = role,
) {
  requireThat(canGenerate(model) || (nativeChat(model) && pick.connection === 'antigravity'), '助手需要支持无工具生成的模型。');
  let restricted = false;
  if (pick.connection) {
    const { connections } = await port.connections.list();
    const selected = compatibleExecutors(model, connections).find(c=>c.id===pick.connection);
    restricted = !!selected?.capabilities.restrictedSessions?.providers.includes(model.provider);
    port.onSteerSupport?.(restricted && selected?.capabilities.restrictedSessions?.steer === true);
    requireThat(selected,
      '主聊 Harness 不可用或与模型不兼容，请重新选择。', 409);
  }
  const runId = crypto.randomUUID();
  requireThat(Buffer.byteLength(prompt) <= modelBudget(model), '主聊上下文超出模型容量，未派发。', 409);
  const key = channel
    ? createHash('sha256')
        .update(JSON.stringify([pick, role, channel]))
        .digest('hex')
        .slice(0, 32)
    : undefined;
  let usage: Parameters<ReturnType<typeof assistantWindows>['record']>[1] = {};
  const started = performance.now();
  const text = await requestGeneration(port, {
    ...(port.instance && restricted && role !== 'check' && !imageDataUrls?.length
      ? { restricted: { instance:port.instance, role:role === 'answer' ? 'answer' as const : 'decision' as const } } : {}),
    onUsage: (value) => {
      usage = value;
    },
    accountId: model.accountId,
    expectedIdentity: pick.identity,
    modelId: model.modelId,
    agentId: pick.connection ?? 'buildr-assistant',
    ...(pick.connection ? {harnessId: pick.connection} : {}),
    conversationId: `assistant:${role}:${runId}`,
    ...(key ? { promptCacheKey: key } : {}),
    runId,
    serviceTier: pick.serviceTier,
    reasoningEffort: pick.effort,
    signal: AbortSignal.timeout(90000),
    ...(imageDataUrls?.length ? { imageDataUrls } : {}),
    prompt,
  });
  port.windows?.record(metric, { ...usage, timings: { ...usage.timings, generationMs: Math.round(performance.now() - started) } });
  return text;
}

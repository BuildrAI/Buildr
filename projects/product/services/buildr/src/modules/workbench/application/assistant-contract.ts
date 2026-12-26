import type { AgentOperations, CatalogModel, ConversationView, PendingRequestView } from '@buildr-ai/buildr-harness';
import type { createDevelopmentWorkbench } from './development-workbench.ts';
import { workTaskError, workTaskId } from './development-workbench.ts';

export type Goals = ReturnType<typeof createDevelopmentWorkbench>;
export type AssistantPort = {
  catalog(): Promise<{ models: CatalogModel[] }>;
  connections: Pick<AgentOperations['connections'], 'list'>;
  generate: AgentOperations['models']['generate'];
  conversations: Pick<
    AgentOperations['conversations'],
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
export type Selection = { model: string; identity: string; effort?: string; connection?: string };
export type FileInput = { name: string; mimeType: string; data: string };
export type Input = {
  id: string;
  text: string;
  mode: 'chat' | 'auto' | 'review';
  scopes: string[];
  goal?: string;
  goalRevision?: number;
  task?: string;
  assistant: Selection;
  executor?: Selection;
  file?: Omit<FileInput, 'data'>;
  material?: string;
};
export type Event = {
  id: string;
  at: number;
  text: string;
  role: 'user' | 'assistant' | 'notice';
  task?: string;
  goal?: string;
  input?: Input;
  scopes?: string[];
  failures?: number;
  answered?: boolean;
};
export type Job = {
  id: string;
  version: number;
  title: string;
  goal: string;
  scope: string;
  sources: string[];
  selection: Selection;
  assistant: Selection;
  review: boolean;
  request: string;
  prompt: string;
  phase: 'queued' | 'sending' | 'running' | 'waiting' | 'checking' | 'delivered' | 'blocked' | 'unknown' | 'cancelled';
  conversation?: string;
  run?: string;
  revision?: string;
  goalRevision: number;
  detail?: string;
  requests: PendingRequestView[];
  links: NonNullable<ConversationView['taskLinks']>;
  attempts: number;
  closings: number;
  failures: number;
  updated: number;
  lastSequence: number;
  closeout?: 'recorded' | 'manual';
  closedRevision?: number;
  changedFiles?: boolean;
  stopping?: string;
  paused?: boolean;
  archived?: boolean;
  cancelled?: boolean;
  idleReview?: boolean;
  fileSource?: string;
  result?: string;
  checkedRun?: string;
  direct?: string;
  supplement?: boolean;
};
export function requireThat(condition: unknown, reason: string, status = 400): asserts condition {
  if (!condition) throw workTaskError(reason, status);
}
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
      (!execution || key(value.connection)) &&
      (value.effort === undefined || key(value.effort)),
    '请选择可用的模型和执行组合。',
  );
  return {
    model: value.model,
    identity: value.identity,
    ...(value.effort ? { effort: value.effort } : {}),
    ...(execution ? { connection: value.connection } : {}),
  };
}
export function incoming(raw: Input & { file?: FileInput }): Input {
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
  const { id, text, mode, scopes, goal, goalRevision, task, file, material } = raw;
  requireThat(
    !goal || (typeof goal === 'string' && workTaskId.test(goal) && Number.isSafeInteger(goalRevision)),
    '请刷新目标版本。',
  );
  requireThat(
    !task || (goal && typeof task === 'string' && workTaskId.test(task) && mode === 'auto'),
    '请核对接续的执行任务。',
  );
  requireThat(mode === 'chat' || scopes.length, '执行前需要指定工作空间。');
  requireThat(!file || !material, '请一次转交一份资料。');
  if (file || material) requireThat(mode !== 'chat' && scopes.length === 1, '资料只能转交给单一指定工作空间。');
  if (file)
    requireThat(
      typeof file.data === 'string' &&
        file.data.length <= 6 * 1024 * 1024 &&
        /^[A-Za-z0-9+/]+={0,2}$/.test(file.data) &&
        typeof file.name === 'string' &&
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
    task,
    assistant: selection(raw.assistant),
    material,
    ...(file ? { file: { name: file.name, mimeType: file.mimeType } } : {}),
    ...(mode !== 'chat' ? { executor: selection(raw.executor!, true) } : {}),
  };
}
export function canGenerate(m: CatalogModel) {
  return m.available && m.inference !== 'none' && m.sharing?.kind !== 'executor-exclusive';
}
export function choice(models: CatalogModel[], pick: Selection) {
  const m = models.find((m) => m.id === pick.model && m.accountIdentity === pick.identity);
  requireThat(
    m?.available && (pick.connection || canGenerate(m)),
    '所选账号已变化、模型不可用或不支持无工具答复；未切换其他模型。',
    409,
  );
  requireThat(
    !pick.effort || m.reasoningEfforts?.some((item) => item.id === pick.effort),
    '推理档位已变化，请重新选择。',
    409,
  );
  if (pick.connection)
    requireThat(
      m.executorCompatibility?.find((c) => c.connectionId === pick.connection)?.compatible !== false &&
        (m.sharing?.kind !== 'executor-exclusive' || m.sharing.executors.includes(pick.connection)),
      '所选执行方与模型不兼容。',
    );
  return m;
}
export function generate(port: AssistantPort, model: CatalogModel, pick: Selection, role: string, prompt: string) {
  requireThat(canGenerate(model), '助手需要支持无工具生成的模型。');
  const runId = crypto.randomUUID();
  return port.generate({
    accountId: model.accountId,
    expectedIdentity: pick.identity,
    modelId: model.modelId,
    agentId: 'buildr-assistant',
    conversationId: `assistant:${role}:${runId}`,
    runId,
    reasoningEffort: pick.effort,
    signal: AbortSignal.timeout(90000),
    prompt,
  });
}

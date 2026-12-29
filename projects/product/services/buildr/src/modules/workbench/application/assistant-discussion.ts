import { randomUUID } from 'node:crypto';
import type { ConversationView } from '@buildr-ai/buildr-harness';
import { requireThat, type DiscussionEvidence, type Job, type Selection } from '../domain/assistant.ts';
import type { AssistantStore } from '../persistence/assistant-store.ts';
import { choice, incoming, type AssistantPort, type Goals, type Incoming } from './assistant-contract.ts';
import { workTaskId } from './development-workbench.ts';

export type DiscussionAction = {
  id: string; text: string; assistant: Selection; executor?: Selection;
} & (
  | { action: 'open'; scope: string; source?: string; goal?: string; goalRevision?: number }
  | { action: 'ask' | 'handoff' | 'continue'; task: string; version: number }
);

const guidance = '【Buildr 深度讨论】在此与用户专注讨论，可只读调查。不要实施、派发或修改；如用户希望实施，请提示通过对话上方的「交给助手执行」交办，由助手统一调度。讨论记录不回传主聊。';

function excerpt(view: ConversationView, opening: string) {
  // Don't copy tool payloads, intermediate reasoning, approvals or attachments.
  const lines: string[] = [];
  let remaining = 12000, truncated = !!view.nextEntryCursor;
  for (const e of [...view.entries].reverse()) {
    if (e.kind !== 'message' || e.subagent || e.thinking || e.parentToolId ||
        (e.role !== 'assistant' && e.role !== 'user') || !e.text) continue;
    // The discussion-only host instructions do not travel to an execution session.
    const text = e.role === 'user' && e.text === opening ? opening.slice(guidance.length).trimStart() : e.text;
    const line = `${e.role === 'user' ? '用户' : '助手'}：${text}`;
    if (Buffer.byteLength(line) > remaining) {
      truncated = true;
      if (!lines.length) lines.push('…' + line.slice(-3500));
      break;
    }
    lines.push(line);
    remaining -= Buffer.byteLength(line) + 1;
  }
  return { excerpt: lines.reverse().join('\n'), truncated };
}

export async function readDiscussion(store: AssistantStore, port: AssistantPort, task: string, version: number, handoff: boolean) {
  const job = store.get(task);
  requireThat(job.discussion && job.version === version && job.conversation && !job.archived && !job.cancelled &&
    !job.stopping && !job.paused && (!handoff || !job.discussion.handedOff), '讨论已变化或已交办，请刷新。', 409);
  const view = await port.conversations.read(job.scope, job.conversation, {limit: 100, compactTools: true});
  requireThat(view.id === job.conversation && view.workspaceId === job.scope && !view.archived &&
    job.revision === view.revision && store.get(task).version === version, '讨论内容已更新，请核对后继续。', 409);
  if (handoff) requireThat(job.phase === 'restored' && !view.requests.length && !view.pendingSend &&
    view.run?.id === job.run && view.run?.status === 'completed' && !view.retainedRuns?.length &&
    !view.run.tools.some(t => t.status !== 'completed'), '请先等讨论结束并处理原对话中的待答事项。', 409);
  return { job, view };
}

export async function discuss(
  raw: DiscussionAction, store: AssistantStore, goals: Goals, port: AssistantPort,
  scopes: string[], names: Record<string, string>, v2: boolean,
  accept: (message: Incoming, evidence: DiscussionEvidence) => {id: string},
) {
  requireThat(raw && ['open', 'continue', 'ask', 'handoff'].includes(raw.action) &&
    typeof raw.id === 'string' && workTaskId.test(raw.id), '讨论操作无效。');
  const msg: Incoming = { id: raw.id, assistant: raw.assistant, executor: raw.executor,
    text: raw.text, mode: raw.action === 'ask' ? 'chat' : 'auto', routing: 'task', scopes: [] };
  const input = incoming(msg, v2);
  if (raw.action === 'open') {
    const scope = raw.scope;
    requireThat(scopes.includes(scope) && input.executor?.connection, '请选择可用的工作空间和任务模型。');
    choice((await port.catalog()).models, input.executor);
    const source = raw.source ? store.sourceMessage(raw.source) : undefined;
    const previous = raw.goal ? goals.read(raw.goal) : undefined;
    requireThat(!previous || (previous.status === 'active' && previous.revision === raw.goalRevision &&
      previous.workspaceIds?.includes(scope)), '目标已变化或工作空间不匹配，请刷新。', 409);
    requireThat(!previous || !store.managedJobs().some(j => j.goal === previous.id && !j.archived && !j.cancelled &&
      !j.replacedBy && (j.stopping || !['restored','delivered','blocked'].includes(j.phase) || j.requests.length)),
      '目标仍在推进，请先核实并停止相关执行，或等待执行结束。', 409);
    const question = input.text.trim();
    const prompt = [guidance, source && `引用主聊${source.role === 'user' ? '用户消息' : '助手回复'}（仅作背景）：\n${source.text}`,
      `讨论问题：\n${question}`].filter(Boolean).join('\n\n');
    requireThat(Buffer.byteLength(prompt) <= 60000, '引用内容过长，请缩小范围。');
    const title = previous?.title ?? question.slice(0, 64);
    requireThat(!store.managedJobs().some(j => j.id === input.id), '讨论已受理，请从任务列表打开。', 409);
    const goal = previous ?? goals.create({ title, expected: `明确方案：${title}`, workspaceIds: [scope],
      status: 'active', requestId: `discussion:${input.id}` });
    const job: Job = { id: input.id, title, version: 0, scope, workspaceName: names[scope], goal: goal.id,
      goalRevision: goal.revision, discussion: { source: source?.id, createdGoal: !previous && goal.revision === 1 },
      prompt, sources: source ? [source.id] : [],
      selection: input.executor, assistant: input.assistant, review: false, request: randomUUID(), phase: 'queued',
      attempts: 0, failures: 0, closings: 0, lastSequence: 0, requests: [], links: [], updated: Date.now() };
    store.save(job);
    return { id: job.id };
  }
  requireThat(typeof raw.task === 'string' && workTaskId.test(raw.task) && Number.isSafeInteger(raw.version), '请核对讨论任务。');
  const initial = store.get(raw.task);
  requireThat(scopes.includes(initial.scope) && initial.discussion, '讨论不在本助手可见范围。', 409);
  const {job, view} = await readDiscussion(store, port, raw.task, raw.version, raw.action !== 'ask');
  const goal = goals.read(job.goal);
  requireThat(goal.workspaceIds?.includes(job.scope) && (raw.action === 'ask' || goal.status === 'active'), '目标已变化，请刷新。', 409);
  if (raw.action === 'handoff') {
    requireThat(goal.revision === job.goalRevision, '目标要求已更新，请核对最新目标后重新发起讨论。', 409);
    requireThat(!store.jobs().some(j => j.goal === goal.id && !j.archived && !j.replacedBy && !j.cancelled &&
      (j.stopping || !['restored', 'delivered', 'blocked'].includes(j.phase) || j.requests.length)),
      '目标仍有未结束的执行，请先在任务中核对。', 409);
  }
  if (raw.action === 'continue') {
    const model = choice((await port.catalog()).models, job.selection);
    requireThat(store.get(job.id).version === job.version && goals.read(job.goal).revision === goal.revision, '讨论已变化。', 409);
    await port.conversations.send(job.scope, view.id, { model: model.modelId, modelAccountId: model.accountId,
      modelAccountIdentity: model.accountIdentity, connectionId: job.selection.connection!, serviceTier: job.selection.serviceTier,
      reasoningEffort: job.selection.effort, text: input.text, permissionMode: 'default', clientRequestId: input.id,
      expectedRevision: view.revision, attachmentIds: [] });
    return { id: job.id };
  }
  requireThat(raw.action === 'ask' || input.executor?.connection, '请先选择执行模型。');
  const evidence = { task: job.id, title: job.title, version: job.version, revision: view.revision, ...excerpt(view, job.prompt) };
  requireThat(evidence.excerpt, '当前无法读取讨论内容，请打开原讨论核对。', 409);
  return accept({ ...msg, goal: goal.id, goalRevision: goal.revision }, evidence);
}

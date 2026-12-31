import { nativeParticipation, mergeParticipation } from '../../domain/participation.ts';
import type { ExecutorItem, ExecutorObservation } from '../../contracts.ts';
import { errorDiagnostic } from '../../domain/error-diagnostic.ts';
import { visibleText, nativePreview } from '../native-process.ts';

export function qoderParentTool(message: any): { parentToolId?: string } {
  return typeof message?.parent_tool_use_id === 'string' && message.parent_tool_use_id ? { parentToolId: message.parent_tool_use_id } : {};
}

/** Resolve supplement delivery uncertainty against authoritative native evidence.
 * A delivered user echo, or an input the native queue provably dropped (a confirmed
 * cancelAsyncMessage removal, or a queue that died with its process), both end the
 * unknown. Anything else stays protected so a possibly-delivered input is never
 * silently double-sent. */
export function reconcileUnknownSupplements(unknown: Iterable<string>, evidence: { delivered?: Iterable<string>; discarded?: Iterable<string> }): Set<string> {
  const remaining = new Set(unknown);
  for (const id of evidence.delivered ?? []) remaining.delete(id);
  for (const id of evidence.discarded ?? []) remaining.delete(id);
  return remaining;
}

/** Primary-thread user echo UUIDs in a native transcript: the proof an input reached the model. */
export function qoderUserEchoIds(messages: Iterable<any>): Set<string> {
  const ids = new Set<string>();
  for (const message of messages) {
    if (qoderParentTool(message).parentToolId || message?.type !== 'user' || typeof message.uuid !== 'string') continue;
    const content = message.message?.content;
    if (Array.isArray(content) && !content.some((part: any) => part.type === 'tool_result') && content.some((part: any) => part.type === 'image' || part.type === 'text' && part.text?.trim())) ids.add(message.uuid);
  }
  return ids;
}

/** Only native completion facts enrich the existing launch receipt. Never read or guess report files. */
export function qoderTaskResult(previous: string | undefined, message: any): string | undefined {
  const summary = typeof message.summary === 'string' && message.summary.trim() ? message.summary : undefined;
  const report = typeof message.output_file === 'string' && message.output_file.trim() ? message.output_file : undefined;
  if (!summary && !report) return message.status === 'failed' ? [previous, '原生子任务执行失败（未提供摘要）。'].filter(Boolean).join('\n\n') : undefined;
  return [previous, summary && `子任务结果\n${summary}`, report && `报告文件\n${report}`].filter(Boolean).join('\n\n');
}

export function qoderResultOutcome(message:any,stopping=false,secrets:readonly string[]=[]):{status:'completed'|'stopped'|'failed';diagnostic?:string} {
  const status=stopping||message.terminal_reason==='aborted_tools'||message.terminal_reason==='aborted'?'stopped':message.subtype==='success'&&!message.is_error?'completed':'failed';
  if(status!=='failed')return{status};
  const errors=Array.isArray(message.errors)?message.errors.filter((value:unknown)=>typeof value==='string'&&value.trim()).slice(0,3).join('\n'):undefined;
  const reason=errorDiagnostic(errors,secrets);
  return {status,diagnostic:reason?`Qoder · 本轮执行：${reason}`:'qoder_turn_failed'};
}

/** Only the exact primary-chain native receipt establishes a synthetic notification. */
export function qoderTaskNotificationIds(records: any[], contextId: string): Set<string> {
  return new Set(records.filter(record => record.sessionId === contextId && record.isSidechain === false && record.type === 'user' && record.origin?.kind === 'task-notification').map(record => record.uuid));
}

/** Fold repeated native assistant snapshots by their stable message identity. */
export function qoderHistoryItems(messages: any[], contextId: string, interruptions: ReadonlySet<string> = new Set(), records: any[] = []): ExecutorItem[] {
  // The SDK historical projection omits origin. Preserve native notification provenance by UUID.
  const notifications = qoderTaskNotificationIds(records, contextId);
  const taskIds = new Map<string,string>();
  const items: ExecutorItem[] = []; let executionId: string | undefined;
  for (const message of messages) {
    if (message.session_id !== contextId) throw new Error('qoder_context_identity_mismatch');
    if (interruptions.has(message.uuid)) continue;
    if (message.type === 'system' && message.subtype === 'task_started' && message.tool_use_id && message.task_id) taskIds.set(message.tool_use_id,message.task_id);
    if (message.type === 'user' && (message.origin?.kind === 'task-notification' || notifications.has(message.uuid))) {
      const data=visibleText(message.message?.content);
      const tool=/<tool-use-id>([^<>]+)<\/tool-use-id>/.exec(data)?.[1];
      const task=/<task-id>([^<>]+)<\/task-id>/.exec(data)?.[1];
      if (tool && task && taskIds.get(tool)===task && /<status>\s*failed\s*<\/status>/.test(data)) {
        const previous=items.findLast(item=>item.kind==='tool' && item.id===tool);
        if(previous && previous.status!=='failed')items.push({...previous,status:'failed',text:qoderTaskResult(previous.text,{status:'failed'})!});
      }
      continue;
    }
    if (message.type === 'system' && message.subtype === 'task_notification' && typeof message.tool_use_id === 'string') {
      const knownTask=taskIds.get(message.tool_use_id);
      if (knownTask && message.task_id && knownTask!==message.task_id) continue;
      const previous = items.findLast(item => item.kind === 'tool' && item.id === message.tool_use_id);
      const text = qoderTaskResult(previous?.text, message);
      if (previous && text) items.push({ ...previous, text, status: message.status === 'failed' ? 'failed' : 'completed' });
      continue;
    }
    const content = message.message?.content; const text = visibleText(content), parent = qoderParentTool(message);
    const isOrdinaryInput = message.type === 'user' && (Boolean(text) || Array.isArray(content) && content.some((part: any) => part.type === 'image')) && !message.parent_tool_use_id && !(Array.isArray(content) && content.some((part: any) => part.type === 'tool_result'));
    if (isOrdinaryInput) executionId = message.uuid;
    if (text && message.type === 'assistant' || isOrdinaryInput) items.push({ id: message.type === 'assistant' ? `message:${message.message?.id ?? message.uuid}` : message.uuid, ...parent, ...(isOrdinaryInput ? { clientRequestId: message.uuid } : {}), kind: 'message', role: message.type === 'assistant' ? 'assistant' : 'user', text, executionId, status: 'completed' });
    let receiptIndex = 0;
    for (const part of Array.isArray(content) ? content : []) {
      if (part.type==='tool_result') {
        const receipt=Array.isArray(message.tool_use_result)?message.tool_use_result[receiptIndex++]:message.tool_use_result;
        const taskId=receipt?.kind==='backgrounded'?receipt.taskId:receipt?.backgroundTaskId;
        if(typeof taskId==='string'&&taskId)taskIds.set(part.tool_use_id,taskId);
      }
      if (part.type === 'tool_use') items.push({ id: part.id, ...parent, kind: 'tool', nativeTool: true, role: 'system', name: typeof part.name === 'string' && part.name ? part.name : undefined, participation: nativeParticipation(part.input===undefined?undefined:JSON.stringify(part.input),undefined,'pending'), input: nativePreview(JSON.stringify(part.input ?? {})), text: String(part.name ?? '工具') + '\n' + nativePreview(JSON.stringify(part.input ?? {})), executionId, status: 'running' });
      if (part.type === 'tool_result') items.push({ id: part.tool_use_id, ...parent, kind: 'tool', nativeTool: true, role: 'system', participation: nativeParticipation(undefined,part.content===undefined?undefined:visibleText(part.content),part.is_error?'failed':'unknown'), text: nativePreview(visibleText(part.content)), executionId, status: part.is_error ? 'failed' : 'completed' });
    }
  }
  const latest = new Map<string, ExecutorItem>(); for (const item of items) { const prior=latest.get(item.id);latest.set(item.id, { ...prior, ...item, ...(item.kind==='tool'?{participation:mergeParticipation(prior?.participation,item.participation,item.name??prior?.name,item.input??prior?.input)}:{}) }); } return [...latest.values()];
}

/** Split an already-projected history into frames that stay well below the
 * native RPC limit. A single oversized item fails explicitly instead of
 * letting the worker's response kill the control channel. */
export function qoderHistoryPage(items: readonly ExecutorItem[], offset = 0, maximumBytes = 4 * 1024 * 1024, maximumItems = 100): { data: ExecutorItem[]; nextCursor?: string } {
  if (!Number.isSafeInteger(offset) || offset < 0 || offset > items.length) throw new Error('qoder_history_cursor_invalid');
  if (!Number.isSafeInteger(maximumBytes) || maximumBytes < 1024 || !Number.isSafeInteger(maximumItems) || maximumItems < 1) throw new Error('qoder_history_page_invalid');
  let end = offset, bytes = 2;
  while (end < items.length && end - offset < maximumItems) {
    const itemBytes = Buffer.byteLength(JSON.stringify(items[end]));
    const addition = (end === offset ? 0 : 1) + itemBytes;
    if (end === offset && addition + bytes > maximumBytes) throw new Error('qoder_history_item_too_large');
    if (end > offset && bytes + addition > maximumBytes) break;
    bytes += addition;
    end++;
  }
  return { data: items.slice(offset, end), ...(end < items.length ? { nextCursor: String(end) } : {}) };
}

/** The SDK projection omits origin metadata. Match only native primary-chain receipts, never user text alone. */
export function qoderInterruptionIds(messages: any[], records: any[], contextId: string): Set<string> {
  const raw = new Map(records.filter(record => record.sessionId === contextId && record.isSidechain === false).map(record => [record.uuid, record]));
  const ids = new Set<string>();
  for (let index = 1; index < messages.length; index++) {
    const message = messages[index], record = raw.get(message.uuid), content = message.message?.content;
    if (message.session_id === contextId && message.type === 'user' && record?.type === 'user' &&
        record.parentUuid === messages[index - 1].uuid && !record.humanInput && !record.origin && !record.promptId &&
        !message.parent_tool_use_id && Array.isArray(content) && content.length === 1 &&
        content[0].type === 'text' && content[0].text === '[Request interrupted by user]') ids.add(message.uuid);
  }
  return ids;
}

/** A cold observer can prove an interrupted turn, but cannot infer the outcome of unsettled side effects. */
export function qoderInterruptedObservation(messages: any[], records: any[], contextId: string, executionId?: string): ExecutorObservation {
  const interruptions = qoderInterruptionIds(messages, records, contextId);
  const items = qoderHistoryItems(messages, contextId, interruptions, records);
  const owned = items.filter(item => item.executionId === executionId), tools = owned.filter(item => item.kind === 'tool');
  const confirmedFailures = new Set(records.flatMap(record => (typeof record.toolUseResult?.errorType === 'string' && !/interrupt|abort|cancel/i.test(record.toolUseResult.errorType) ||
    record.toolUseResult?.kind === 'completed' && Number.isInteger(record.toolUseResult.exitCode) && record.toolUseResult.interrupted === false && !record.toolUseResult.signal) &&
    record.sourceToolAssistantUUID && record.promptId ? (Array.isArray(record.message?.content) ? record.message.content : []).filter((part: any) => part.type === 'tool_result' && part.is_error).map((part: any) => part.tool_use_id) : []));
  const settled = (item: ExecutorItem) => item.status === 'completed' || item.status === 'failed' && confirmedFailures.has(item.id);
  const exactInput = executionId && items.some(item => item.role === 'user' && item.id === executionId) && records.some(record => record.sessionId === contextId && record.isSidechain === false && record.type === 'user' && record.uuid === executionId);
  // A known input identity survives a lost result. Physical release still requires the old control group to be gone.
  const unknown: ExecutorObservation = { status: 'unknown', ...(exactInput ? { executionRef: { id: executionId } } : {}), tools: tools.map(item => ({ id: item.id, label: item.name ?? '工具', status: settled(item) ? 'completed' : 'unknown' })), diagnostic: 'qoder_exact_execution_not_observed' };
  if (!executionId || !interruptions.has(messages.at(-1)?.uuid) || items.filter(item => item.role === 'user').at(-1)?.id !== executionId) return unknown;
  const start = messages.findIndex(message => message.uuid === executionId);
  if (start < 0 || tools.some(item => !settled(item))) return unknown;
  const tail = messages.slice(start), tailIds = new Set(tail.map(message => message.uuid));
  // Native background jobs may outlive their foreground tool result; do not release their execution from history alone.
  if (tail.some(message => message.subtype === 'task_started' ||
      message.tool_use_result?.backgroundTaskId || message.tool_use_result?.taskId ||
      (Array.isArray(message.message?.content) ? message.message.content : []).some((part: any) => part.type === 'tool_use' && part.input?.run_in_background === true)) ||
      records.some(record => tailIds.has(record.uuid) && (record.toolUseResult?.backgroundTaskId || record.toolUseResult?.taskId))) return unknown;
  return { status: 'stopped', executionRef: { id: executionId }, tools: unknown.tools, requests: [] };
}

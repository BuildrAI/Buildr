import fs from 'node:fs';
import { basename, join } from 'node:path';
import type { AgentExecutor, ExecutorItem } from '../../contracts.ts';
import { nativeContentFiles } from '../native-content.ts';
import { parseReference } from '../native-process.ts';

const MAX_TRANSCRIPT_BYTES = 64 * 1024 * 1024;
type ReceiptInput = Parameters<NonNullable<AgentExecutor['readSupplementReceipt']>>[0];
type PersistedInput = Parameters<NonNullable<AgentExecutor['readPersistedExecution']>>[0];

function textOf(content: unknown): string {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) return content.map(textOf).join('');
  if (content && typeof content === 'object') {
    const part = content as Record<string, unknown>;
    if (typeof part.text === 'string') return part.text;
    if (part.type === 'content') return textOf(part.content);
  }
  return '';
}

function unescapeXml(value: string): string {
  return value
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&quot;', '"')
    .replaceAll('&#39;', "'")
    .replaceAll('&amp;', '&');
}

function xmlTag(raw: string, tag: string): string | undefined {
  const escaped = tag.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = raw.match(new RegExp(`<${escaped}(?:\\s[^>]*)?>([\\s\\S]*?)</${escaped}>`));
  if (match?.[1] === undefined) return;
  const text = unescapeXml(match[1].trim());
  return text || undefined;
}

export interface QoderCnTaskNotification {
  id: string;
  taskId?: string;
  toolUseId?: string;
  status?: string;
  summary?: string;
  outputFile?: string;
  result?: string;
  promptId?: string;
  timestamp?: string;
}

export function qoderCnTaskNotification(row: any, contextId: string, cwd: string): QoderCnTaskNotification | undefined {
  if (row?.sessionId !== contextId || row.isSidechain !== false || row.cwd !== cwd || row.type !== 'user' ||
    row.origin?.kind !== 'task-notification' || typeof row.uuid !== 'string' || !row.uuid) return;
  const raw = textOf(row.message?.content);
  const taskId = xmlTag(raw, 'task-id');
  const toolUseId = xmlTag(raw, 'tool-use-id');
  const status = xmlTag(raw, 'status');
  const summary = xmlTag(raw, 'summary');
  const outputFile = xmlTag(raw, 'output-file');
  const result = xmlTag(raw, 'result');
  const promptId = typeof row.promptId === 'string' && row.promptId ? row.promptId : undefined;
  return {
    id: row.uuid,
    ...(taskId ? { taskId } : {}),
    ...(toolUseId ? { toolUseId } : {}),
    ...(status ? { status } : {}),
    ...(summary ? { summary } : {}),
    ...(outputFile ? { outputFile } : {}),
    ...(result ? { result } : {}),
    ...(promptId ? { promptId } : {}),
    ...(typeof row.timestamp === 'string' ? { timestamp: row.timestamp } : {}),
  };
}

/** A notification may supply either identity. If both are present they must
 * refer to the same launch, and a progress update cannot settle the task. */
export function qoderCnSettledTask(notif: QoderCnTaskNotification, byTool: ReadonlyMap<string,string>) {
  const taskId = notif.taskId ?? (notif.toolUseId ? byTool.get(notif.toolUseId) : undefined);
  if (!taskId || (notif.toolUseId && byTool.get(notif.toolUseId) !== taskId)) return;
  const tools = [...byTool].filter(([,task])=>task===taskId);
  if (tools.length !== 1) return;
  const toolId = tools[0]![0];
  if (notif.status === 'completed') return {taskId,toolId,status:'completed' as const};
  if (['failed','killed','stopped','cancelled','canceled'].includes(notif.status ?? '')) return {taskId,toolId,status:'failed' as const};
}

export function qoderCnBackgroundLaunch(receipt: any): { taskId: string; outputFile?: string } | undefined {
  if (!receipt || typeof receipt !== 'object') return;
  const taskId = receipt.kind === 'backgrounded' ? receipt.taskId : receipt.backgroundTaskId;
  if (typeof taskId !== 'string' || !taskId.trim()) return;
  return {
    taskId: taskId.trim(),
    ...(typeof receipt.outputFile === 'string' && receipt.outputFile ? { outputFile: receipt.outputFile } : {}),
  };
}

export function qoderCnTaskStopReceipt(receipt: any): { taskId: string; silent: boolean } | undefined {
  if (!receipt || typeof receipt !== 'object') return;
  if (typeof receipt.task_id !== 'string' || !receipt.task_id.trim()) return;
  if (typeof receipt.message !== 'string' || !receipt.message.startsWith('Successfully stopped task:')) return;
  return {
    taskId: receipt.task_id.trim(),
    silent: typeof receipt.task_type === 'string' && receipt.task_type !== 'local_bash',
  };
}

/** Buildr only prepends managed context or handoff text to the exact user input. */
function admittedTextMatches(nativeText: string, admittedText: string): boolean {
  if (nativeText === admittedText) return true;
  if (nativeText.endsWith('\n\n' + admittedText)) return true;
  const marker = '\n\n本次用户要求：\n';
  const at = nativeText.lastIndexOf(marker);
  if (at < 0) return false;
  const suffix = nativeText.slice(at + marker.length);
  return suffix === admittedText || suffix.startsWith(admittedText + '\n\n');
}

/** A native human prompt or the legacy bridge attachment can prove delivery. */
export function qoderCnPromptReceipt(row: any, contextId: string, cwd: string): {id:string;text:string;timestamp?:string;promptId?:string} | undefined {
  if (row?.sessionId !== contextId || row.isSidechain !== false || row.cwd !== cwd || typeof row.uuid !== 'string' || !row.uuid) return;
  const promptId = typeof row.promptId === 'string' && row.promptId ? row.promptId : undefined;
  if (row.type === 'attachment') {
    const attachment = row.attachment;
    if (attachment?.commandMode !== 'prompt' || attachment?.origin?.kind !== 'bridge') return;
    return { id: row.uuid, text: textOf(attachment.prompt), ...(typeof row.timestamp === 'string' ? { timestamp: row.timestamp } : {}), ...(promptId ? { promptId } : {}) };
  }
  if (row.type !== 'user') return;
  const content = row.message?.content;
  if (Array.isArray(content) && content.some((part: any) => part?.type === 'tool_result')) return;
  if (row.origin?.kind === 'task-notification') return;
  const human = row.origin?.kind === 'human' || row.humanInput === true || row.humanInput?.mode === 'prompt';
  if (!human) return;
  const text = typeof row.humanInput?.text === 'string' ? row.humanInput.text : textOf(content);
  return { id: row.uuid, text, ...(typeof row.timestamp === 'string' ? { timestamp: row.timestamp } : {}), ...(promptId ? { promptId } : {}) };
}

export interface QoderCnFinishedTurns {
  byPromptId: Map<string, {id:string;stopReason:string;text?:string;timestamp?:string;index:number}>;
  /** Exact native prompt row -> terminal assistant that descends from it. */
  byReceiptId: Map<string, {id:string;stopReason:string;text?:string;timestamp?:string;index:number}>;
  /** Exact native task-notification row -> terminal assistant that descends from it. */
  byNotificationId: Map<string, {id:string;stopReason:string;text?:string;timestamp?:string;index:number}>;
}

/** Decide how the projected terminal message should be reconciled against the
 * authoritative native end_turn text. `overwrite` repairs a truncated prefix;
 * `append` projects a wholly lost terminal message (or one after an intermediate
 * message); `noop` keeps an already-complete or longer accumulated answer. */
export function qoderCnTerminalReconciliation(lastText:string|undefined,nativeText:string,lastSuperseded:boolean):{action:'noop'|'overwrite'|'append'} {
  if(lastText!==undefined){
    if(nativeText===lastText)return{action:'noop'};
    if(nativeText.startsWith(lastText)&&nativeText.length>lastText.length)return{action:'overwrite'};
    if(!lastSuperseded)return{action:'noop'};
  }
  return{action:'append'};
}

export function qoderCnFinishedTurns(rows: any[], contextId: string, cwd: string): QoderCnFinishedTurns {
  const byUuid = new Map<string, any>();
  for (const row of rows) if (typeof row?.uuid === 'string' && row.uuid) byUuid.set(row.uuid, row);
  const receipts = new Map<string, {id:string;promptId?:string;human:boolean}>();
  const notifications = new Set<string>();
  for (const row of rows) {
    const receipt = qoderCnPromptReceipt(row, contextId, cwd);
    if (receipt) receipts.set(receipt.id, {id:receipt.id, ...(receipt.promptId ? {promptId:receipt.promptId} : {}), human:row.type === 'user'});
    if (qoderCnTaskNotification(row, contextId, cwd)) notifications.add(row.uuid);
  }
  const byPromptId = new Map<string, {id:string;stopReason:string;text?:string;timestamp?:string;index:number}>();
  const byReceiptId = new Map<string, {id:string;stopReason:string;text?:string;timestamp?:string;index:number}>();
  const byNotificationId = new Map<string, {id:string;stopReason:string;text?:string;timestamp?:string;index:number}>();
  for (let index = 0; index < rows.length; index++) {
    const row = rows[index];
    if (row?.type !== 'assistant' || row.sessionId !== contextId || row.cwd !== cwd || row.isSidechain === true ||
      typeof row.message?.stop_reason !== 'string' || row.message.stop_reason === 'tool_use') continue;
    const text = (Array.isArray(row.message.content) ? row.message.content : []).filter((part: any) => part?.type === 'text').map((part: any) => String(part.text ?? '')).join('');
    const completion = {
      id: row.uuid,
      stopReason: row.message.stop_reason,
      ...(text ? { text } : {}),
      ...(typeof row.timestamp === 'string' ? { timestamp: row.timestamp } : {}),
      index,
    };
    let current = row;
    const seen = new Set<string>();
    let promptId: string | undefined;
    const receiptIds: string[] = [];
    const notificationIds: string[] = [];
    while (current && typeof current.uuid === 'string' && !seen.has(current.uuid)) {
      seen.add(current.uuid);
      promptId ??= typeof current.promptId === 'string' && current.promptId ? current.promptId : undefined;
      if (notifications.has(current.uuid)) notificationIds.push(current.uuid);
      const receipt = receipts.get(current.uuid);
      if (receipt) {
        receiptIds.push(receipt.id);
        promptId ??= receipt.promptId;
        // The first human prompt bounds this native turn; attachments above it
        // are queued inputs consumed by the same terminal assistant.
        if (receipt.human) break;
      }
      current = byUuid.get(current.parentUuid);
    }
    if (promptId && !byPromptId.has(promptId)) byPromptId.set(promptId, completion);
    for (const receiptId of receiptIds) if (!byReceiptId.has(receiptId)) byReceiptId.set(receiptId, completion);
    for (const notificationId of notificationIds) if (!byNotificationId.has(notificationId)) byNotificationId.set(notificationId, completion);
  }
  return {byPromptId, byReceiptId, byNotificationId};
}

/** Read one immutable native transcript snapshot; partial or changed writes prove nothing. */
export function readQoderCnTranscript(file: string): any[] | undefined {
  try {
    const before = fs.lstatSync(file);
    if (!before.isFile() || before.isSymbolicLink() || before.nlink !== 1 || before.size > MAX_TRANSCRIPT_BYTES) return;
    const descriptor = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0));
    let bytes: Buffer;
    try {
      const opened = fs.fstatSync(descriptor);
      if (opened.dev !== before.dev || opened.ino !== before.ino || opened.size !== before.size || opened.nlink !== 1 || !opened.isFile()) return;
      bytes = Buffer.alloc(before.size);
      let length = 0;
      while (length < bytes.length) {
        const read = fs.readSync(descriptor, bytes, length, bytes.length - length, length);
        if (!read) break;
        length += read;
      }
      if (length !== before.size) return;
    } finally { fs.closeSync(descriptor); }
    const after = fs.lstatSync(file);
    if (after.dev !== before.dev || after.ino !== before.ino || after.size !== before.size ||
      after.mtimeMs !== before.mtimeMs || after.ctimeMs !== before.ctimeMs) return;
    if (bytes.length && bytes.at(-1) !== 10) return;
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes).split('\n').filter(Boolean).map(line => JSON.parse(line));
  } catch { return; }
}

function transcriptFile(input: ReceiptInput | PersistedInput): string | undefined {
  const account = input.nativeAccountConfigRoot ?? input.configRoot;
  const config = join(account, 'qoder-cn-config');
  const files = nativeContentFiles(
    { root: account, configRoot: account, contextId: input.contextRef.id, cwd: input.cwd },
    join(config, 'projects'),
    file => basename(file) === `${input.contextRef.id}.jsonl`,
    3,
  );
  return files.length === 1 ? files[0] : undefined;
}

/** Read only complete append-only rows after a previously observed byte offset. */
export function readQoderCnTranscriptAppend(file: string, offset: number): {rows:any[];offset:number} | undefined {
  try {
    const before = fs.lstatSync(file);
    if (!before.isFile() || before.isSymbolicLink() || before.nlink !== 1 || before.size > MAX_TRANSCRIPT_BYTES || offset < 0 || offset > before.size) return;
    if (before.size === offset) return {rows: [], offset};
    const descriptor = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0));
    let bytes: Buffer;
    try {
      const opened = fs.fstatSync(descriptor);
      if (opened.dev !== before.dev || opened.ino !== before.ino || opened.size !== before.size || opened.nlink !== 1 || !opened.isFile()) return;
      bytes = Buffer.alloc(before.size - offset);
      let length = 0;
      while (length < bytes.length) {
        const read = fs.readSync(descriptor, bytes, length, bytes.length - length, offset + length);
        if (!read) break;
        length += read;
      }
      if (length !== bytes.length) return;
    } finally { fs.closeSync(descriptor); }
    const end = bytes.lastIndexOf(10);
    if (end < 0) return;
    const rows = new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, end)).split('\n').filter(Boolean).map(line => JSON.parse(line));
    return {rows, offset: offset + end + 1};
  } catch { return; }
}

/** Historical repair uses exact text plus a strict post-admission timestamp; ambiguity proves nothing. */
export async function readQoderCnSupplementReceipt(input: ReceiptInput): Promise<{inputItemId:string} | undefined> {
  if (!input.text.trim()) return;
  const native = parseReference(String(input.contextRef.data?.native ?? ''), 'qoder-cn', input.cwd, input.bindingIdentity);
  if (native.nativeSessionId !== input.contextRef.id ||
    input.executionRef.data?.resourceContext !== input.contextRef.id ||
    input.executionRef.data?.resourceBinding !== input.bindingIdentity) return;
  const admittedAt = Date.parse(input.createdAt);
  if (!Number.isFinite(admittedAt)) return;
  const file = transcriptFile(input);
  if (!file) return;
  const rows = readQoderCnTranscript(file);
  if (!rows) return;
  const matches: Array<{id:string;text:string;timestamp:string}> = [];
  for (const row of rows) {
    const receipt = qoderCnPromptReceipt(row, input.contextRef.id, input.cwd);
    if (!receipt?.timestamp || receipt.text !== input.text) continue;
    const at = Date.parse(receipt.timestamp);
    if (!Number.isFinite(at) || at < admittedAt) continue;
    matches.push({ ...receipt, timestamp: receipt.timestamp });
  }
  return matches.length === 1 ? { inputItemId: matches[0]!.id } : undefined;
}

/** Durable completion evidence for a lost ACP terminal frame. The native
 * transcript is append-only and proves both the exact admitted inputs and the
 * final assistant stop reason without opening a process or replaying input. */
export async function readQoderCnPersistedExecution(input: PersistedInput): Promise<{items:ExecutorItem[];observation:{status:'idle';executionRef:NonNullable<PersistedInput['executionRef']>;tools:Array<{id:string;label:string;status:'completed'}>;backgroundWork:false};endedAt?:string} | undefined> {
  const nativeInputs=typeof input.nativeInputs==='object'&&input.nativeInputs?input.nativeInputs:[];
  if(!nativeInputs.length)return;
  const native = parseReference(String(input.contextRef.data?.native ?? ''), 'qoder-cn', input.cwd, input.bindingIdentity);
  if (native.nativeSessionId !== input.contextRef.id ||
    input.executionRef.data?.resourceContext !== input.contextRef.id ||
    input.executionRef.data?.resourceBinding !== input.bindingIdentity) return;
  const file=transcriptFile(input);
  if(!file)return;
  const rows=readQoderCnTranscript(file);
  if(!rows)return;
  const prompts:Array<{id:string;text:string;timestamp:string;promptId?:string;index:number}>=[];
  for(let index=0;index<rows.length;index++){
    const row=rows[index];
    const receipt=qoderCnPromptReceipt(row,input.contextRef.id,input.cwd);
    if(!receipt?.timestamp)continue;
    if(!Number.isFinite(Date.parse(receipt.timestamp)))continue;
    prompts.push({id:receipt.id,text:receipt.text,timestamp:receipt.timestamp,...(receipt.promptId?{promptId:receipt.promptId}:{}),index});
  }
  const matched:Array<{input:NonNullable<PersistedInput['nativeInputs']>[number];prompt:typeof prompts[number]}>=[];
  const used=new Set<string>();
  for(const admission of nativeInputs){
    const admittedAt=Date.parse(admission.createdAt);
    if(!Number.isFinite(admittedAt)||!admission.text.trim())return;
    const candidates=prompts.filter(prompt=>!used.has(prompt.id)&&admittedTextMatches(prompt.text,admission.text)&&
      Date.parse(prompt.timestamp)+1000>=admittedAt);
    if(candidates.length!==1)return;
    used.add(candidates[0]!.id);matched.push({input:admission,prompt:candidates[0]!});
  }
  if(!matched.length)return;
  const ordered=[...matched].sort((left,right)=>Date.parse(left.prompt.timestamp)-Date.parse(right.prompt.timestamp));
  if(ordered.some((value,index)=>index>0&&value.prompt.index<=ordered[index-1]!.prompt.index))return;
  // Every native input between the first and last admission belongs to this run.
  // A later or interleaved human/queued prompt means the completion cannot be
  // attributed without borrowing another turn's terminal fact.
  if(prompts.some(prompt=>prompt.index>=ordered[0]!.prompt.index&&!used.has(prompt.id))){
    return;
  }
  const finished=qoderCnFinishedTurns(rows,input.contextRef.id,input.cwd);
  const completions=ordered.map(value=>finished.byReceiptId.get(value.prompt.id));
  if(completions.some(value=>!value||value.stopReason!=='end_turn'))return;
  const firstIndex=ordered[0]!.prompt.index;
  const notificationCompletions:Array<NonNullable<ReturnType<typeof finished.byNotificationId.get>>>=[];
  for(const row of rows.slice(firstIndex)){
    const notif=qoderCnTaskNotification(row,input.contextRef.id,input.cwd);
    if(!notif)continue;
    const completion=finished.byNotificationId.get(notif.id);
    if(!completion||completion.stopReason!=='end_turn')return;
    notificationCompletions.push(completion);
  }
  const final=[...completions,...notificationCompletions].filter((value):value is NonNullable<typeof value>=>Boolean(value))
    .sort((left,right)=>left.index-right.index).at(-1);
  if(!final||final.index<firstIndex)return;
  if(rows.slice(final.index+1).some(row=>row?.sessionId===input.contextRef.id&&row.isSidechain===false&&row.cwd===input.cwd&&(row.type==='user'||row.type==='assistant')))return;
  const scoped=rows.slice(firstIndex,final.index+1).filter(row=>row?.sessionId===input.contextRef.id&&row.isSidechain===false&&row.cwd===input.cwd);
  const calls=new Map<string,{id:string;label:string}>(),results=new Set<string>();
  const backgroundTasks=new Map<string,boolean>(),toolToTaskId=new Map<string,string>();
  for(const row of scoped){
    const parts=Array.isArray(row.message?.content)?row.message.content:[];
    if(row.type==='assistant')for(const part of parts){
      if(part?.type==='tool_use'&&typeof part.id==='string'){
        calls.set(part.id,{id:part.id,label:typeof part.name==='string'&&part.name?part.name:'工具'});
      }
    }
    if(row.type==='user'){
      const notif=qoderCnTaskNotification(row,input.contextRef.id,input.cwd);
      if(notif){
        const terminal=qoderCnSettledTask(notif,toolToTaskId);
        if(!terminal || !backgroundTasks.has(terminal.taskId))return;
        backgroundTasks.set(terminal.taskId,true);
        continue;
      }
      for(const [idx,part] of parts.entries()){
        if(part?.type==='tool_result'&&typeof part.tool_use_id==='string'){
          results.add(part.tool_use_id);
          const rawReceipt=Array.isArray(row.toolUseResult)?row.toolUseResult[idx]:row.toolUseResult;
          const launch=qoderCnBackgroundLaunch(rawReceipt);
          if(launch){backgroundTasks.set(launch.taskId,false);toolToTaskId.set(part.tool_use_id,launch.taskId);}
          else{
            const stop=qoderCnTaskStopReceipt(rawReceipt);
            if(stop?.silent&&backgroundTasks.has(stop.taskId))backgroundTasks.set(stop.taskId,true);
          }
        }
      }
    }
  }
  if([...calls.keys()].some(id=>!results.has(id))||[...backgroundTasks.values()].some(settled=>!settled))return;
  const items:ExecutorItem[]=ordered.map(value=>({
    id:value.prompt.id,clientRequestId:value.input.clientRequestId,kind:'message',role:'user',
    text:value.input.text,executionId:input.executionRef.id,status:'completed',
  }));
  if(notificationCompletions.length&&final.text){
    items.push({id:`message:native:${final.id}`,kind:'message',role:'assistant',text:final.text,executionId:input.executionRef.id,status:'completed'});
  }
  const settledExecutionRef=input.executionRef.data?{...input.executionRef,data:{...input.executionRef.data,backgroundWork:false}}:input.executionRef;
  return {
    items,
    observation:{
      status:'idle',executionRef:settledExecutionRef,
      tools:[...calls.values()].map(value=>({...value,status:'completed' as const})),
      backgroundWork:false,
    },
    ...(final.timestamp&&Number.isFinite(Date.parse(final.timestamp))?{endedAt:final.timestamp}:{}),
  };
}

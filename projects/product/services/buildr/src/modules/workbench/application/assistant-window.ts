import type { AssistantStore } from '../persistence/assistant-store.ts';
import type { Job } from '../domain/assistant.ts';
import { cacheCounters, countCacheUsage, prefixStats, retention, type Event, type Usage, type Role, type Metric } from '../domain/assistant.ts';

export function messageFacts(event: Event) {
  return {
    reference: event.reference,
    role: event.role,
    text: event.text,
    id: event.id,
    recordedAt: Number.isFinite(event.at) ? (new Date(event.at).toJSON() ?? undefined) : undefined,
    goal: event.goal,
    task: event.task,
  };
}
// Both consumers replay the same published text. Job ownership is only
// evidence of scope for older reports which lack message-level scopes.
export function publicHistory(windows: ReturnType<typeof assistantWindows>, role: Role,
  store: Pick<AssistantStore, 'history'>, jobs: Job[], directory: readonly string[], before: number, space: number) {
  if (space <= 0) return [];
  const allowed = new Set(directory);
  const excluded = new Set(jobs.filter(job => !allowed.has(job.scope)).map(job => job.goal));
  const owners = new Map(jobs.map(job => [job.id, job.goal]));
  const identity = JSON.stringify(['public', [...allowed].sort(), [...excluded].sort()]);
  return windows.recent(role, identity, before, space, store.history, event => {
    if (event.visible === false || (event.role === 'notice' && !event.visible)) return false;
    const scopes = event.input?.scopes ?? event.scopes;
    if (scopes?.some(scope => !allowed.has(scope))) return false;
    const goal = event.goal ?? (event.task && owners.get(event.task));
    if (goal && excluded.has(goal)) return false;
    return !event.task || owners.has(event.task) || !!scopes?.length;
  }, false, true);
}

export function publicBubble(event: Event) {
  const { id, role, at, text } = event;
  const files = event.input?.files?.map(file => file.name) ?? (event.input?.file ? [event.input.file.name] : undefined);
  return {
    ...messageFacts({ id, role, at, text }),
    ...(event.quote && { quote: event.quote }),
    // The original bubble carries its own visibility. A later reply may
    // link to it, but cannot republish an attachment or a revoked quote.
    ...(event.reference && { replyTo: event.reference.id }),
    ...(files?.length && { files }),
    ...(event.discussionHandoff?.summary && { summary: event.discussionHandoff.summary }),
  };
}

type Row = { message: ReturnType<typeof messageFacts>; seq: number; size: number };
type Window = { identity: string; through: number; rows: Row[]; start: number; limited: boolean };
const stages = [
  'generationMs', 'sessionWaitMs', 'capacityMs', 'harnessMs', 'runtimeMs', 'threadMs', 'compactionStartMs', 'compactionEndMs', 'firstTextMs', 'turnMs',
  'gatewayToTurnMs', 'finalToTurnMs', 'gatewayArrivalMs', 'gatewayReadyMs', 'providerReturnMs', 'providerFirstTextMs', 'gatewayMs',
] as const;
const counters = () => ({
  ...cacheCounters(),
  stages: {} as Record<string, { samples: number; totalMs: number; lastMs: number }>,
  timings: 0, queueMs: 0, processingMs: 0, incomplete: 0,
  input: 0,
  output: 0,
  outputMissing: 0,
  historyInput:0, newInput:0, historySamples:0, lookupCalls:0, lookupInput:0,
  reasons: {} as Record<string, number>,
  inputMissing: 0,
  prefixSamples:0, previousInput:0, reusedPrefix:0, sentBytes:0, evidenceSaved:0, nativeCompactions:0,
  nativeReusedBytes: 0, nativeSamples: 0,
  reusedBytes: 0,
  resets: 0,
  anchors: 0,
  deltas: 0,
  compactions: 0,
});

function countersByRole() {
  return { answer: counters(), decision: counters(), check: counters() };
}
function count(stats: ReturnType<typeof countersByRole>, event: Metric) {
  const s = stats[event.role];
  const reason = (key: string) => { s.reasons[key] = (s.reasons[key] ?? 0) + 1; };
  function sample(name: string, ms?: number) {
    if (ms === undefined || !Number.isSafeInteger(ms) || ms < 0) return;
    const stats = s.stages[name] ??= { samples: 0, totalMs: 0, lastMs: 0 };
    stats.samples++; stats.totalMs += ms; stats.lastMs = ms;
  }
  if (event.kind === 'duration') {
    sample('readyMs', event.readyMs);
    sample('preparedMs', event.preparedMs);
    sample('queueMs', event.queued);
    sample('processingMs', event.elapsed);
    s.timings++; s.queueMs+=event.queued; s.processingMs+=event.elapsed; if (event.failed) s.incomplete++; return; }
  if (event.kind === 'clear') { reason('stopped'); return; }
  if (event.kind === 'window') {
    reason(event.reason);
    if (event.compact) s.compactions++;
    if (event.reason === 'delta') s.deltas++;
    else s.anchors++;
    return;
  }
  const u = event.usage;
  if (u.failure) {reason(u.failure);return;}
  if (u.previousInput && u.previousInput > 0 && u.input && u.cached != null && u.cached >= 0 && u.cached <= u.input) {
    s.prefixSamples++; s.previousInput += u.previousInput; s.reusedPrefix += Math.min(u.previousInput,u.cached);
  }
  if(u.historyInput!==undefined && u.newInput!==undefined) {
    s.historySamples++; s.historyInput+=u.historyInput; s.newInput+=u.newInput;
  }
  if(u.lookup){ s.lookupCalls++; s.lookupInput+=u.input ?? 0; }
  s.sentBytes += u.native?.sentBytes ?? 0;
  s.evidenceSaved += u.native?.evidenceSaved ?? 0;
  if (u.native?.compacted) s.nativeCompactions++;
  if (u.native?.reason) reason(u.native.reason);
  if (u.native?.recovered) reason('recovered');
  for (const name of stages) sample(name, u.timings?.[name]);
  const input = countCacheUsage(s, u);
  if (u.nativeReusedBytes !== undefined) { s.nativeSamples++; s.nativeReusedBytes += u.nativeReusedBytes; }
  s.reusedBytes += u.reusedBytes ?? 0;
  if (u.reset) { s.resets++; reason('transportWindowMiss'); }
  if (u.output === undefined) s.outputMissing++;
  else s.output += u.output;
  if (input === undefined) s.inputMissing++;
  else s.input += input;
}
function inputBaseline({ native, failure, input }: Usage) {
  if (native?.thread && !failure && !native.compacted && input && input > 0 && Number.isSafeInteger(input))
    return { thread: native.thread, input };
}

export function assistantWindows(history?: {
  lastCall?: AssistantStore['lastCall'];
  recordMetric(event: Metric): void;
  readMetrics(from: number, through: number, visit: (event: Metric) => void): void;
}) {
  const windows = new Map<Role, Window>();
  // Both lanes share the start of live chat, not a consumption cursor.
  // A decision may first run many answer-only turns later.
  let liveFrom: number | undefined;
  const recoveryFrom = new Map<Role, number>();
  const local = countersByRole();
  // Compare only successful native observations. Never persist account or directory identifiers.
  type Identity = { account: string; selection: string };
  const observed = new Map<Role, Identity & {thread?:string;owner?:string;used?:number;at:number}>();
  const inputs = new Map<Role,ReturnType<typeof inputBaseline>>();
  function emit(event: Metric) {
    if (!history) return count(local, event);
    try { history.recordMetric(event); }
    catch { console.warn('助手诊断写入失败，本次统计不完整。'); }
  }
  return {
    clear() {
      for (const role of windows.keys()) emit({ role, kind: 'clear' });
      windows.clear();
      inputs.clear();
      recoveryFrom.clear();
      liveFrom = undefined;
    },
    diagnostics(range: '1h' | 'today' | '7d' = '7d') {
      const now = Date.now();
      const from = range === 'today' ? new Date(now).setHours(0, 0, 0, 0) : now - (range === '1h' ? 3600000 : retention);
      const stats = history ? countersByRole() : local;
      history?.readMetrics(from, now, event => count(stats, event));
      return Object.fromEntries(Object.entries(stats).map(([role, s]) => [role, {
        ...s, from, through: now, uncached: s.reportedInput - s.cached,
        ...prefixStats(s),
        hitRate: s.reportedInput ? s.cached / s.reportedInput : null,
      }]));
    },
    result(role: Role, compact: boolean) {
      emit({ kind: 'window', role, reason: compact ? 'budget' : 'refill', compact });
    },
    record(role: Role, { goal,task,run,attempt,evidenceKey,model, tier, mode, native, lookup, image, failure, sessionCache, sessionWindow, input, output, cached, reusedBytes, reset, timings, nativeReusedBytes }: Usage, identity?: Identity, publishedBefore?: number) {
      const recordedAt=Date.now();
      let priorAt:number|undefined, priorUsed:number|undefined;
      let opening: Usage['opening'];
      if (native && identity && !failure) {
        const previous = observed.get(role);
        if (native.opened) {
          opening = !previous ? 'first' : previous.account !== identity.account ? 'account'
            : previous.selection !== identity.selection ? 'selection' : 'reopened';
        }
        let prior: {thread?:string;owner?:string;used?:number;at?:number}|undefined=previous;
        if (!prior) {
          try {
            const persisted=history?.lastCall?.(role);
            if (persisted?.native?.thread) prior={thread:persisted.native.thread,owner:persisted.native.owner,
              used:persisted.sessionWindow?.usedTokens,at:persisted.recordedAt};
          } catch { /* Diagnostics cannot change the result of a turn. */ }
        }
        priorAt=prior?.at;
        priorUsed=prior?.used;
        if (native.opened && prior?.thread)
          native={...native, previousThread:prior.thread, previousOwner:prior.owner};
        observed.set(role, {...identity,thread:native.thread,owner:native.owner,at:recordedAt,used:sessionWindow?.usedTokens});
      }
      const measured: NonNullable<Usage['timings']> = {};
      for (const key of stages) {
        const ms = timings?.[key];
        if (ms !== undefined && Number.isSafeInteger(ms) && ms >= 0) measured[key] = ms;
      }
      const through = windows.get(role)?.through;
      // A receipt, lookup or another role's completion does not acknowledge
      // public chat. Never advance past a newer window built while we waited.
      if (native?.thread && !failure && through !== undefined && through === publishedBefore) {
        recoveryFrom.set(role, through + 1);
      }
      if (native?.compacted || failure) windows.delete(role);
      // Only the immediately preceding call may supply the denominator.
      // A missing observation in this process must never revive an older one.
      if (!inputs.has(role) && native?.thread && !native.opened && !failure) {
        try {
          const prior = history?.lastCall?.(role);
          if (prior) inputs.set(role, inputBaseline(prior));
        } catch { /* Metrics must not block a completed turn. */ }
      }
      const last = inputs.get(role);
      const known = input !== undefined && cached !== undefined && input>0 && cached>=0 && cached<=input;
      const previousInput = known && native?.thread && last?.thread===native.thread && !failure &&
        !native.opened && !native.afterCompaction && !native.compacted && !native.recovered ? last.input : undefined;
      // The prior completed window includes assistant output. Cache hits
      // are an independent measurement, never a proxy for carried history.
      const carried=native?.priorWindow;
      const historyInput=!failure && !native?.compacted && !native?.afterCompaction && !native?.recovered &&
        input!=null && carried!=null && Number.isSafeInteger(carried) && carried>=0 && carried<=input ? carried : undefined;
      const newInput=historyInput!=null ? input!-historyInput : undefined;
      // Attribute observed growth by byte share. This is not tokenizer output.
      if (native?.sections && input && previousInput && !image && !native.sections.images) {
        const parts = Object.entries(native.sections);
        const bytes = parts.reduce((sum,[,n])=>sum+n,0);
        const growth = newInput ?? (input - previousInput);
        if (bytes>0 && growth>0) native={...native,sectionTokenEstimates:Object.fromEntries(
          parts.map(([key,n])=>[key,Math.round(growth*n/bytes)]))};
      }
      inputs.set(role, inputBaseline({ native, failure, input }));
      emit({ kind: 'call', role, usage: { goal,task,run, attempt,evidenceKey,recordedAt,priorAt,priorUsed, previousInput, historyInput,newInput,
        prefixReuse:previousInput ? Math.min(1,cached!/previousInput) : undefined,
        uncachedInput:known ? input-cached : undefined, model, tier, mode, native, opening, lookup, image, failure, ...(sessionCache !== undefined ? {sessionCache, sessionWindow} : {}), input, output, cached, reusedBytes, reset, nativeReusedBytes, timings: measured } });
    },
    recent(
      role: Role,
      identity: string,
      before: number,
      space: number,
      read: (before: number, after: number) => Event[],
      eligible: (event: Event) => boolean,
      refill = false,
      published = false,
    ): ReturnType<typeof messageFacts>[] {
      if (published) liveFrom = Math.min(liveFrom ?? before, before);
      let recoveryBytes = 12 * 1024;
      let recoveredExchange = false, reachedHistoryLimit = false;
      const previous = windows.get(role);
      const prior = previous?.identity === identity && previous.through <= before ? previous : undefined;
      const after = prior?.through ?? 0;
      const rows: Row[] = [];
      const reserve = Math.floor(space / 4);
      let limited = prior?.limited ?? false,
        cursor = before,
        overflow = false;
      const add = (row: Row) => {
        // Keep unconsumed messages and at least the last complete exchange.
        // Older background has a rolling budget even on a long-lived host.
        if (published && row.seq < (recoveryFrom.get(role) ?? liveFrom!)) {
          if (recoveredExchange && row.size > recoveryBytes) {
            reachedHistoryLimit = true;
            return false;
          }
          recoveryBytes -= row.size;
          if (row.message.role === 'user') recoveredExchange = true;
        }
        if (row.size > space) {
          limited = overflow = true;
          if (published) return false;
          const boundary = Math.ceil((row.seq + 1) / 16) * 16;
          while (rows.length > 1 && space < reserve && rows.at(-1)!.seq < boundary) space += rows.pop()!.size;
          return false;
        }
        rows.push(row);
        space -= row.size;
        return true;
      };
      pages: while (cursor > after) {
        const page = read(cursor, after);
        for (const event of page) {
          if (!eligible(event)) continue;
          const row = published ? publicBubble(event) : messageFacts(event);
          if (!add({ message: row, seq: event.seq!, size: Buffer.byteLength(JSON.stringify(row)) + (published ? 15 : 1) })) break pages;
        }
        if (page.length < 100) break;
        cursor = page.at(-1)!.seq!;
      }
      if (!overflow && !reachedHistoryLimit && prior) for (const row of prior.rows) if (!add(row)) break;
      // An exceptionally large input must not permanently evict the entire history.
      if (prior?.limited && !overflow && space > reserve * 2) {
        windows.delete(role);
        return this.recent(role, identity, before, space + rows.reduce((n, r) => n + r.size, 0), read, eligible, true, published);
      }
      const start = rows.at(-1)?.seq ?? before;
      const reason = refill ? 'refill' : !previous ? 'initial' : previous.identity !== identity ? 'identityChanged'
        : !prior ? 'rewind' : overflow ? 'budget' : 'delta';
      emit({ role, kind: 'window', reason, compact: overflow && start !== prior?.start });
      windows.set(role, { identity, through: before, rows, start, limited });
      return rows
        .slice()
        .reverse()
        .map(({ message }) => message);
    },
  };
}

// Rebuild from the current durable checkpoint for every result event. Only
// background may shrink. Never shift receipt indexes or clip a live requirement.
type ResultContext = {
  originalReceipt?: {task:string; run:string; final:string} | {task:string; run?:string; unavailable:true; reason?:string};
  source?: string;
  mode?: string;
  publicProgress?: string[];
  earlierFeedback?: string[];
  alreadySaid?: string[];
  workspaceNames?: Record<string, string>;
  workspaceDescriptions?: Record<string, string>;
  previousReceipts?: { task?: string; run?: string; status?: string; truncated?: boolean; feedback?: string; shown?: {text:string}; excerpt: string }[];
  tasks?: { assignment?: string; receipt?: { assignment?: string }; shown?: {text:string} }[];
};
// Never move coverage indexes. A prior answer is not proof of completion.
// Keep one substantive excerpt per task plus every outstanding or failed report.
export function receiptHistory(rows: NonNullable<ResultContext['previousReceipts']>, writer = false) {
  const seen = new Set<string>();
  return rows.map(row => {
    if (!row.task || !row.run) return row;
    const first = !seen.has(row.task);
    seen.add(row.task);
    if (first || !row.feedback || row.status !== 'completed') return row;
    const excerpt = row.excerpt.length > 240
      ? row.excerpt.slice(0,160) + '…' + row.excerpt.slice(-80) : row.excerpt;
    // The writer needs the exact disclosed text to avoid repeating it.
    return { ...row, excerpt, truncated: !!row.truncated || excerpt !== row.excerpt,
      ...(!writer && row.feedback.length > 120 && { feedback:row.feedback.slice(0,120), feedbackTruncated:true }) };
  });
}

export function resultWindow(rules: string, data: ResultContext, budget: number, project = true) {
  if (project && data.previousReceipts && (data.source === 'goal_review' || data.source === 'review_result' ||
      (data.source === 'goal_report' && data.mode === 'result'))) {
    data = { ...data, previousReceipts: receiptHistory(data.previousReceipts, data.source === 'goal_report') };
  }
  const encode = (value: ResultContext) => rules + '\n' + JSON.stringify(value);
  let prompt = encode(data);
  if (Buffer.byteLength(prompt) <= budget) return { prompt, compact: false };
  const reduced = {
    ...data,
    workspaceDescriptions: undefined,
    publicProgress: data.publicProgress?.slice(-1),
    earlierFeedback: data.earlierFeedback?.slice(-1),
    tasks: data.tasks?.map(task => ({
      ...task, shown: undefined,
      receipt: task.receipt && task.assignment === task.receipt.assignment
        ? { ...task.receipt, assignment: undefined } : task.receipt,
    })),
    previousReceipts: data.previousReceipts?.map(row => ({ ...row, shown: undefined })),
  };
  const exact = encode(reduced);
  if (Buffer.byteLength(exact) <= budget) return { prompt: exact, compact: true };
  // Keep unreported evidence intact. Incremental output is still checked against the original.
  for (const size of [480, 120, 0]) {
    prompt = encode({
      ...reduced,
      alreadySaid: data.alreadySaid?.slice(-2),
      previousReceipts: reduced.previousReceipts?.map(row => !row.feedback ? row : {
        ...row, truncated: !!row.truncated || row.excerpt.length > size, feedback: row.feedback.slice(0, 120), excerpt: row.excerpt.length <= size ? row.excerpt : row.excerpt.slice(0, size) + '…',
      }),
    });
    if (Buffer.byteLength(prompt) <= budget) break;
  }
  return { prompt, compact: true };
}

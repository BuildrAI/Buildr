import { cacheCounters, countCacheUsage, prefixStats, retention, type Role, type Usage } from '../domain/assistant.ts';
import type { AssistantStore } from '../persistence/assistant-store.ts';

function group(role: Role | 'all', model?: string, tier?: string) {
  return {
    ...cacheCounters(),
    role,
    model,
    tier,
    failed: 0,
    limited: 0,
    input: 0,
    output: 0,
    inputMissing: 0,
    outputMissing: 0,
    resident: 0,
    isolated: 0,
    direct: 0,
    nativeSamples: 0,
    opened: 0,
    compacted: 0,
    afterCompaction: 0,
    lookups: 0,
    initial:0, corrections:0, retries:0, observations:0, repeatedInputs:0, repeatedUncached:0,
    images: 0,
    savedBytes: 0,
    prefixSamples: 0,
    previousInput: 0,
    reusedPrefix: 0,
    inputGrowth: 0,
    coldUncached: 0,
    coldSamples: 0,
    sectionSamples: 0,
    sections: {instructions:0,directory:0,history:0,current:0,tasks:0,previousReceipts:0,proposal:0,lookup:0,other:0},
    evidenceSaved: 0,
    durations: [] as number[],
  };
}
function accumulate(g: ReturnType<typeof group>, u: Usage, repeated:boolean) {
  if (u.attempt==='initial') g.initial++;
  if (u.attempt==='correction') g.corrections++;
  if (u.attempt==='retry') g.retries++;
  if (u.attempt==='observation') g.observations++;
  if (u.failure) {
    g.failed++;
    if (u.failure === 'limited') g.limited++;
    return;
  }
  const input = countCacheUsage(g, u);
  const paired = u.input && u.cached != null && u.cached >= 0 && u.cached <= u.input;
  if (repeated) {
    g.repeatedInputs++;
    if (paired) g.repeatedUncached+=u.input!-u.cached!;
  }
  if (paired && u.previousInput && u.previousInput > 0) {
    g.prefixSamples++;
    g.previousInput += u.previousInput;
    g.reusedPrefix += Math.min(u.previousInput, u.cached!);
    g.inputGrowth += Math.max(0, u.input! - u.previousInput);
  }
  if (paired && u.native?.opened) {
    g.coldSamples++;
    g.coldUncached += u.input! - u.cached!;
  }
  if (u.native?.sections) {
    g.sectionSamples++;
    for (const key of Object.keys(g.sections) as (keyof typeof g.sections)[]) {
      const bytes = u.native.sections[key];
      if (bytes != null && Number.isSafeInteger(bytes) && bytes >= 0) g.sections[key] += bytes;
    }
    g.evidenceSaved += u.native.evidenceSaved ?? 0;
  }
  if (input === undefined) g.inputMissing++;
  else g.input += input;
  if (u.output === undefined) g.outputMissing++;
  else g.output += u.output;
  if (u.mode === 'resident' || u.mode === 'isolated' || u.mode === 'direct') g[u.mode]++;
  if (u.native) {
    g.nativeSamples++;
    if (u.native.opened) g.opened++;
    if (u.native.compacted) g.compacted++;
    if (u.native.afterCompaction) g.afterCompaction++;
  }
  if (u.lookup) g.lookups++;
  if (u.image) g.images++;
  g.savedBytes += u.nativeReusedBytes ?? 0;
  if (u.timings?.generationMs !== undefined) g.durations.push(u.timings.generationMs);
}
function summarize({ durations, ...g }: ReturnType<typeof group>) {
  durations.sort((a, b) => a - b);
  const n = durations.length;
  return {
    ...g,
    uncached: g.reportedInput - g.cached,
    ...prefixStats(g),
    hitRate: g.reportedInput ? g.cached / g.reportedInput : null,
    medianMs: n ? (durations[Math.floor((n - 1) / 2)]! + durations[Math.floor(n / 2)]!) / 2 : null,
    p95Ms: n ? durations[Math.ceil(n * 0.95) - 1] : null,
  };
}

// Diagnostics only. Project the fields explicitly, including when reading a legacy database.
function detail(at: number, role: Role, u: Usage, repeated:boolean) {
  const { model, tier, mode, failure, input, output, cached, lookup, image, nativeReusedBytes, sessionWindow, native } =
    u;
  const { generationMs, firstTextMs, sessionWaitMs, capacityMs, gatewayMs } = u.timings ?? {};
  const paired = input !== undefined && input > 0 && cached !== undefined && cached >= 0 && cached <= input;
  return {
    at,
    attempt:u.attempt,repeated,priorAt:u.priorAt,priorUsed:u.priorUsed,
    role,
    model,
    tier,
    mode,
    failure,
    input,
    output,
    cached: paired ? cached : undefined,
    uncached: paired ? input - cached : undefined,
    lookup,
    image,
    historyInput:u.historyInput,newInput:u.newInput,
    inputGrowth: u.previousInput && input != null ? Math.max(0,input-u.previousInput) : undefined,
    unreusedPrefix: !failure && paired && u.previousInput && u.previousInput > 0 ? Math.max(0, u.previousInput - cached) : undefined,
    prefixReuse:u.prefixReuse, sentBytes:native?.sentBytes, evidenceSaved:native?.evidenceSaved,
    recovered:native?.recovered, reason:native?.reason,
    sections:native?.sections, sectionTokenEstimates:native?.sectionTokenEstimates, thread:native?.thread?.slice(0,8),
    previousThread:native?.previousThread?.slice(0,8), owner:native?.owner?.slice(0,8),
    previousOwner:native?.previousOwner?.slice(0,8),
    goal:u.goal?.slice(0,8), task:u.task?.slice(0,8), run:u.run?.slice(0,8),
    nativeReusedBytes,
    used: sessionWindow?.usedTokens,
    window: sessionWindow?.windowTokens,
    opening: u.opening,
    opened: native?.opened,
    compacted: native?.compacted,
    afterCompaction: native?.afterCompaction,
    generationMs,
    firstTextMs,
    sessionWaitMs,
    capacityMs,
    gatewayMs,
  };
}
export function usageReport(store: Pick<AssistantStore, 'readMetrics'>, range: '1h' | 'today' | '7d') {
  const through = Date.now();
  const from =
    range === 'today' ? new Date(through).setHours(0, 0, 0, 0) : through - (range === '1h' ? 3600000 : retention);
  const total = group('all');
  const groups = new Map<string, ReturnType<typeof group>>();
  const recent: ReturnType<typeof detail>[] = [];
  const limit = 200;
  let index = 0;
  const seen=new Set<string>();
  store.readMetrics(from, through, (event, at) => {
    if (event.kind !== 'call') return;
    const { role, usage } = event;
    const key = JSON.stringify([role, usage.model, usage.tier]);
    let g = groups.get(key);
    if (!g) groups.set(key, (g = group(role, usage.model, usage.tier)));
    // Count only successful intake calls, never the reviewer, confirmation
    // or tool continuations. Repetition alone does not prove wasted work.
    const evidence=usage.evidenceKey && usage.goal && JSON.stringify([usage.goal,usage.evidenceKey]);
    const repeated=!!evidence && !usage.failure && seen.has(evidence);
    if (evidence && !usage.failure) seen.add(evidence);
    accumulate(g, usage,repeated);
    accumulate(total, usage,repeated);
    recent[index++ % limit] = detail(at, role, usage,repeated);
  });
  const split = index % limit;
  return {
    from,
    through,
    total: summarize(total),
    groups: Array.from(groups.values(), summarize),
    recent: recent.slice(split).concat(recent.slice(0, split)).reverse(),
  };
}

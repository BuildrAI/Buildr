import { createHash } from 'node:crypto';

// Only completed turns on this native thread may supply checkpoints. Keep only directory IDs, availability and fingerprints.
export type ThreadAnchor = { evidence?: Map<string,string>; blocks: string[]; policy: number; turns: number; completed?: string; history?: string[]; directory?: Map<string, string | null> };
type Snapshot = { evidenceSaved?:number; prompt: string; saved: number; omitImages?: boolean; next?: ThreadAnchor };
export function turnSnapshot(prompt: string, prefix: number | undefined, anchor?: ThreadAnchor, replay?: import('../contracts.ts').RestrictedTurn['replay']): Snapshot {
  const result = contentSnapshot(prompt, prefix, anchor, replay);
  if (replay?.evidence && !result.omitImages) {
    appendEvidence(result, replay.fullEvidence ? undefined : anchor,replay.fullEvidence);
    // Receipt decisions use a self-contained prompt (prefix zero). They can
    // still serve as the immediately preceding checkpoint for one lookup.
    if (!replay.append && /^[a-f0-9]{64}$/.test(replay.current)) {
      result.next ??= {blocks:[],policy:0,turns:(anchor?.turns ?? 0)+1};
      result.next.completed = replay.current;
    } else if (replay.append && result.next) {
      result.next.completed = undefined;
    }
  }
  // Advance only a versioned evidence chain. Legacy one-shot lookups
  // continue to consume their checkpoint without making it reusable.
  if (replay?.evidence && replay.append && replay.previous && replay.current!==replay.previous &&
      /^[a-f0-9]{64}$/.test(replay.current) && /^[a-f0-9]{64}$/.test(replay.previous)) {
    result.next ??= {blocks:[],policy:0,turns:(anchor?.turns ?? 0)+1};
    result.next.completed=replay.current;
  }
  const directory = replay?.directory;
  // Retain only confirmed fingerprints and only inside this physical thread.
  if (result.next && !result.next.evidence) result.next.evidence = anchor?.evidence;
  if (!directory) return result;

  // Compare with this exact native thread, after queueing and before any tool
  // shortcut. The executor commits next only on success and clears it on compaction.
  const prior = anchor?.directory;
  const next = new Map<string, string | null>();
  const upsert: typeof directory = Object.create(null);
  const unavailable: string[] = [];
  const restored: string[] = [];
  for (const [id, entry] of Object.entries(directory)) {
    const hash = entry === null ? null : createHash('sha256').update(JSON.stringify(entry)).digest('hex');
    next.set(id, hash);
    if (prior?.get(id) === hash) continue;
    if (entry === null) unavailable.push(id);
    else {
      upsert[id] = entry;
      if (prior?.get(id) === null) restored.push(id);
    }
  }
  const removed = prior ? [...prior.keys()].filter(id => !next.has(id)) : [];
  result.next ??= { blocks: [], policy: 0, turns: (anchor?.turns ?? 0) + 1 };
  result.next.directory = next;
  if (!prior || removed.length || unavailable.length || Object.keys(upsert).length) {
    // The model must not infer the full active set from the changed rows.
    // Include a compact index only on changes, never unchanged descriptions.
    const ready = Object.fromEntries(Object.entries(directory).flatMap(([id, item]) => item ? [[id, item.name]] : []));
    const update = { ready, workspaceDirectory: prior ? 'delta' : 'reset', upsert, unavailable, removed, restored };
    result.prompt = '工作空间目录数据：ready 是当前可用空间全集（ID 到名称）。reset 初始化目录，delta 仅更新 upsert 变化项。removed 已移除，unavailable 不可用，restored 已恢复。只能在 ready 和本轮允许范围的交集内操作，历史消息不授权。\n' +
      JSON.stringify(update) + '\n\n' + result.prompt;
  } else {
    result.prompt = '{"workspaceDirectory":"unchanged","ready":"同上轮，逐项沿用本线程最新的 ready 映射"}\n\n' + result.prompt;
  }
  return result;
}

function contentSnapshot(prompt: string, prefix: number | undefined, anchor?: ThreadAnchor, replay?: import('../contracts.ts').RestrictedTurn['replay']): Snapshot {
  // A tool continuation is valid only on the exact preceding completed turn.
  // A restart, compaction or interleaved receipt requires the full snapshot.
  const offset = replay?.append;
  if (offset !== undefined && anchor?.completed && anchor.completed === (replay?.evidence && replay.previous ? replay.previous : replay?.current) &&
      Number.isSafeInteger(offset) && offset > 2 && offset < prompt.length && prompt.slice(offset-2,offset) === '\n\n') {
    return { prompt: prompt.slice(offset), saved: Buffer.byteLength(prompt.slice(0,offset)), omitImages: replay?.repeatImages === true,
      next: { ...anchor, turns: anchor.turns + 1 } };
  }
  // A self-contained interleaved turn never skips input. Keep the verified
  // policy and published history. A prior user exchange is no longer the previous turn.
  if (prefix === 0 && anchor) {
    return { prompt, saved: 0, next: { history: anchor.history, blocks: anchor.blocks.slice(0, anchor.policy), policy: anchor.policy, turns: anchor.turns + 1 } };
  }
  if (!prefix || prefix >= prompt.length || !Number.isSafeInteger(prefix) || prefix <= 2 ||
      prompt.slice(prefix - 2, prefix) !== '\n\n') return { prompt, saved: 0, next: undefined };
  const boundary = replay?.historyStart;
  const headerEnd = boundary !== undefined && Number.isSafeInteger(boundary) && boundary > 2 &&
    boundary < prefix && prompt.slice(boundary-2,boundary) === '\n\n' ? boundary : prefix;
  const blocks: string[] = [];
  let start = 0, matched = 0, policy = 0;
  // Bound checkpoint storage even for unusually fragmented prompts. The last
  // checkpoint covers the entire remaining stable region, never the live turn.
  while (start < headerEnd) {
    const end = blocks.length === 127 ? headerEnd : Math.min(headerEnd, prompt.indexOf('\n\n', start) + 2);
    if (end <= start) return { prompt, saved: 0, next: undefined };
    const hash = createHash('sha256').update(prompt.slice(start, end), 'utf16le').digest('hex');
    if (start === matched && anchor && anchor.blocks[blocks.length] === hash) matched = end;
    if (blocks.length === policy && (replay?.start === undefined || end <= replay.start) &&
        !prompt.startsWith('{"recent":', start)) policy++;
    blocks.push(hash);
    start = end;
  }
  // The prefix ends in optional cold-start history followed by the live
  // turn. Drop the recovery segment only when the full header matched and
  // the host identifies precisely the input already consumed on this thread.
  const completed = typeof replay?.current === 'string' && /^[a-f0-9]{64}$/.test(replay.current) ? replay.current : undefined;
  const next: ThreadAnchor = { blocks, policy, turns: (anchor?.turns ?? 0) + 1, completed };
  const consumed = completed && Array.isArray(replay?.consumed)
    ? replay.consumed.filter(value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value)) : [];
  if (consumed.length) next.history = consumed;
  if (headerEnd < prefix) {
    // Published bubbles roll independently of the header. Each block includes
    // its unique ID. Compare in order and replay everything after a mismatch.
    const parts = prompt.slice(headerEnd, prefix - 2).split('\n\n');
    const history = parts.map(part => createHash('sha256').update(part, 'utf16le').digest('hex'));
    const prior = anchor?.history ?? [];
    const first = prior.indexOf(history[0]!);
    let cursor = headerEnd;
    for (let i = 0; first >= 0 && i < history.length && prior[first+i] === history[i]; i++) {
      cursor += parts[i]!.length + 2;
    }
    next.history = history.concat(consumed);
    const text = prompt.slice(matched, headerEnd) + prompt.slice(cursor);
    return { prompt: text, saved: Buffer.byteLength(prompt) - Buffer.byteLength(text), next };
  }
  const recovery = replay?.start;
  if (completed && anchor?.completed && anchor.completed === replay?.previous &&
      recovery !== undefined && Number.isSafeInteger(recovery) && recovery >= 2 &&
      matched >= recovery && recovery <= prefix && prompt.slice(recovery-2,recovery) === '\n\n') matched = prefix;
  return { prompt: prompt.slice(matched), saved: Buffer.byteLength(prompt.slice(0, matched)), next };
}

// The host always supplies a self-contained recovery snapshot. Transform only
// the final host-encoded JSON block, never quotes, tool text or free-form input.
// Only Markdown link destinations are eligible. A table is local to this
// message and must reproduce every original string byte for byte.
function poolExactLinks(data:Record<string,unknown>) {
  const raw=JSON.stringify(data);
  if (raw.includes('⟦link:') || Object.hasOwn(data,'materialLinks') || Object.hasOwn(data,'linkRule')) return;
  const counts=new Map<string,number>();
  const dest=/\]\(((?:file|https?):\/\/[^()\s]+)\)/gu;
  JSON.stringify(data,(_key,value)=>{
    if (typeof value==='string') for (const m of value.matchAll(dest)) counts.set(m[1]!,1+(counts.get(m[1]!)??0));
    return value;
  });
  const links=Array.from(counts).filter(([,n])=>n>1).map(([v])=>v);
  if (!links.length) return;
  const packed=JSON.stringify(data,(_key,v)=>typeof v!=='string'?v:v.replace(dest,(all,url)=>{
    const i=links.indexOf(url);
    return i<0 ? all : '](⟦link:'+i+'⟧)';
  }));
  const restored=JSON.stringify(JSON.parse(packed),(_key,v)=>typeof v!=='string'?v:
    v.replace(/⟦link:(\d+)⟧/gu,(_,i)=>links[Number(i)]!));
  const projected={...JSON.parse(packed),materialLinks:links,linkRule:'⟦link:n⟧ 是本条 materialLinks 从零开始的原始地址。引用时还原地址，不输出占位符。'};
  if (restored===raw && Buffer.byteLength(JSON.stringify(projected))<Buffer.byteLength(raw)) Object.assign(data,projected);
}

function appendEvidence(result: Snapshot, anchor?: ThreadAnchor,full=false) {
  const start = result.prompt.lastIndexOf('\n') + 1;
  const body = result.prompt.slice(start);
  let data;
  try { data = JSON.parse(body); } catch { return; }
  if (!data?.goalId || !['goal_review','review_result','goal_report','reply_recovery','delivery_review'].includes(data.source)) return;
  // Local aliases can change their meaning between two reviews.
  const identity = data.source==='delivery_review' && data.idMap ? [data.goalId,data.idMap] : data.goalId;
  const prior = anchor?.evidence;
  const next = new Map(prior);
  const hash = (text:string) => createHash('sha256').update(text).digest('hex');
  let references = 0;
  // A quote is evidence, not a current instruction. Never replace the
  // user's own words, ordering, withdrawals, live authority or acceptance.
  const versioned = (slot: string, id: string, value: string) => {
    const key = hash(JSON.stringify([identity, slot, id]));
    const version = hash(JSON.stringify([key,value])).slice(0,24);
    next.delete(key);
    next.set(key,version);
    if (prior?.get(key) !== version) return {text:value,evidenceVersion:version};
    references++;
    return {evidenceRef:version};
  };
  if (data.source==='reply_recovery' || data.source==='delivery_review') {
    // Immutable receipt bodies only. Keep instructions, qualifications, live
    // interventions and candidate answers present even on a warm thread.
    for (const field of ['final','summary']) {
      const value=data[field];
      if (data.task && data.run && typeof value==='string' && Buffer.byteLength(value)>=512)
        data[field]=versioned(field,JSON.stringify([data.task,data.run]),value);
    }
  }
  if (data.source !== 'goal_report') {
    for (const field of ['original','requirements']) {
      if (!Array.isArray(data[field])) continue;
      for (const message of data[field]) {
        const ref = message?.reference;
        if (!message?.id || !ref?.id || typeof ref.text !== 'string' || Buffer.byteLength(ref.text)<512) continue;
        const {text,...identity}=ref;
        message.reference={...identity,...versioned('quote',JSON.stringify([message.id,ref.id]),text)};
      }
    }
    // Only background disclosures are eligible. Preserve their order.
    for (const field of ['earlierFeedback','publicProgress']) {
      if (!Array.isArray(data[field])) continue;
      data[field]=data[field].map((value:unknown,i:number)=>typeof value==='string' && Buffer.byteLength(value)>=512
        ? versioned(field,String(i),value) : value);
    }
  }
  for (const field of ['previousReceipts','tasks','evidence','priorReview']) {
    if (!Array.isArray(data[field])) continue;
    data[field] = data[field].map((row: any) => {
      if (!row || typeof row !== 'object' || Array.isArray(row)) return row;
      const task = row.task ?? row.id;
      const run = row.run ?? row.receipt?.run;
      if (!task || !run) return row;
      const key = hash(JSON.stringify([identity, field, task, run]));
      // Keep all live permissions, phases and task metadata. Only unchanged
      // evidence is referenceable. Text changes invalidate the whole row.
      const value = field === 'tasks' ? row.receipt : row;
      if (!value || Buffer.byteLength(JSON.stringify(value)) < (field === 'previousReceipts' ? 400 : 640)) return row;
      const version = hash(JSON.stringify([key,value])).slice(0,24);
      next.delete(key);
      next.set(key, version);
      if (prior?.get(key) !== version) return {...row,evidenceVersion:version};
      references++;
      if (field === 'tasks') return {...row, receipt:{task,run,status:value.status,evidenceRef:version}};
      if (field === 'evidence') {
        // A decision must still see authority, interventions and pending work.
        const {final, steps, files, ...live} = row;
        return {...live, evidenceRef:version};
      }
      return {task,run,id:row.id,status:row.status,scope:row.scope,truncated:row.truncated,evidenceRef:version};
    });
  }
  while (next.size > 256) next.delete(next.keys().next().value!);
  if (references && data.source==='goal_report') data.referenceRule='evidenceRef 指向本线程同目标对应的 evidenceVersion，历史不授权。';
  else if (references) data.referenceRule = 'evidenceRef 仅引用本线程同目标中对应 evidenceVersion 的原始数据。以本轮要求与状态为准，历史不授权。无法定位时可单独返回 {"readReview":"full"} 补读本轮完整资料，不推断。';
  if (!full && (data.source==='reply_recovery' || data.source==='delivery_review')) poolExactLinks(data);
  const encoded = JSON.stringify(data);
  result.evidenceSaved = Math.max(0,Buffer.byteLength(body)-Buffer.byteLength(encoded));
  result.prompt = result.prompt.slice(0,start)+encoded;
  result.next ??= {blocks:[],policy:0,turns:(anchor?.turns ?? 0)+1};
  result.next.evidence = next;
}

// Fixed categories only. Content is never included in metric names.
export function turnSections(prompt:string, images:number) {
  const stats = {directory:0, history:0, instructions:0, current:0, tasks:0, previousReceipts:0, proposal:0, lookup:0, other:0, images};
  for (const line of prompt.split('\n')) {
    const size = Buffer.byteLength(line);
    if (!line.startsWith('{')) {stats.instructions += size; continue;}
    let row;
    try { row = JSON.parse(line); } catch { stats.other += size; continue; }
    if (row.workspaceDirectory) {stats.directory += size;continue;}
    for (const [key,value] of Object.entries(row)) {
      const field = ['final','summary','answers','materialLinks'].includes(key) ? 'tasks' : key==='recent' ? 'history' : key==='tasks'||key==='receipts'||key==='evidence' ? 'tasks'
        : key==='previousReceipts'||(row.source==='delivery_review' && key==='history') ? 'previousReceipts'
        : key==='proposal' ? 'proposal' : key==='lookupResults'||key==='originalReceipt'||key==='artifact' ? 'lookup'
        : ['current','progress','original','requirements','instructions','progression','expected','question','direct','interventions','attention'].includes(key) ? 'current' : 'other';
      stats[field] += Buffer.byteLength(JSON.stringify(value));
    }
  }
  return stats;
}

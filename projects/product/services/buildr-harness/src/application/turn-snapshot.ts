import { createHash } from 'node:crypto';

// Only completed turns on this native thread may supply checkpoints. Keep no text.
export type ThreadAnchor = { blocks: string[]; policy: number; turns: number; completed?: string; history?: string[] };
type Snapshot = { prompt: string; saved: number; omitImages?: boolean; next?: ThreadAnchor };
export function turnSnapshot(prompt: string, prefix: number | undefined, anchor?: ThreadAnchor, replay?: import('../contracts.ts').RestrictedTurn['replay']): Snapshot {
  // A tool continuation is valid only on the exact preceding completed turn.
  // A restart, compaction or interleaved receipt requires the full snapshot.
  const offset = replay?.append;
  if (offset !== undefined && anchor?.completed && anchor.completed === replay?.current &&
      Number.isSafeInteger(offset) && offset > 2 && offset < prompt.length && prompt.slice(offset-2,offset) === '\n\n') {
    return { prompt: prompt.slice(offset), saved: Buffer.byteLength(prompt.slice(0,offset)), omitImages: replay.repeatImages === true,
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

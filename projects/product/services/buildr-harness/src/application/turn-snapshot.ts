import { createHash } from 'node:crypto';

// Only completed turns on this native thread may supply checkpoints. Keep no text.
export type ThreadAnchor = { blocks: string[]; policy: number; turns: number; completed?: string };
export function turnSnapshot(prompt: string, prefix: number | undefined, anchor?: ThreadAnchor, replay?: import('../contracts.ts').RestrictedTurn['replay']) {
  // A tool continuation is valid only on the exact preceding completed turn.
  // A restart, compaction or interleaved receipt requires the full snapshot.
  const offset = replay?.append;
  if (offset !== undefined && anchor?.completed && anchor.completed === replay?.current &&
      Number.isSafeInteger(offset) && offset > 2 && offset < prompt.length && prompt.slice(offset-2,offset) === '\n\n') {
    return { prompt: prompt.slice(offset), saved: Buffer.byteLength(prompt.slice(0,offset)), omitImages: replay.repeatImages === true,
      next: { ...anchor, turns: anchor.turns + 1 } };
  }
  // A self-contained interleaved turn never skips input. Only the static
  // policy survives. A prior user exchange is no longer the previous turn.
  if (prefix === 0 && anchor) {
    return { prompt, saved: 0, next: { blocks: anchor.blocks.slice(0, anchor.policy), policy: anchor.policy, turns: anchor.turns + 1 } };
  }
  if (!prefix || prefix >= prompt.length || !Number.isSafeInteger(prefix) || prefix <= 2 ||
      prompt.slice(prefix - 2, prefix) !== '\n\n') return { prompt, saved: 0, next: undefined };
  const blocks: string[] = [];
  let start = 0, matched = 0, policy = 0;
  // Bound checkpoint storage even for unusually fragmented prompts. The last
  // checkpoint covers the entire remaining stable region, never the live turn.
  while (start < prefix) {
    const end = blocks.length === 127 ? prefix : Math.min(prefix, prompt.indexOf('\n\n', start) + 2);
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
  const recovery = replay?.start;
  if (completed && anchor?.completed && anchor.completed === replay?.previous &&
      recovery !== undefined && Number.isSafeInteger(recovery) && recovery >= 2 &&
      matched >= recovery && recovery <= prefix && prompt.slice(recovery-2,recovery) === '\n\n') matched = prefix;
  const next = { blocks, policy, turns: matched && anchor ? anchor.turns + 1 : 1, completed };
  return { prompt: prompt.slice(matched), saved: Buffer.byteLength(prompt.slice(0, matched)), next };
}

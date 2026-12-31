import { createHash } from 'node:crypto';

// Only completed turns on this native thread may supply checkpoints. Keep no text.
export type ThreadAnchor = { blocks: string[]; turns: number };
export function turnSnapshot(prompt: string, prefix: number | undefined, anchor?: ThreadAnchor) {
  if (!prefix || prefix >= prompt.length || !Number.isSafeInteger(prefix) || prefix <= 2 ||
      prompt.slice(prefix - 2, prefix) !== '\n\n') return { prompt, saved: 0, next: undefined };
  const blocks: string[] = [];
  let start = 0, matched = 0;
  // Bound checkpoint storage even for unusually fragmented prompts. The last
  // checkpoint covers the entire remaining stable region, never the live turn.
  while (start < prefix) {
    const end = blocks.length === 127 ? prefix : Math.min(prefix, prompt.indexOf('\n\n', start) + 2);
    if (end <= start) return { prompt, saved: 0, next: undefined };
    const hash = createHash('sha256').update(prompt.slice(start, end), 'utf16le').digest('hex');
    if (start === matched && anchor && anchor.turns < 8 && anchor.blocks[blocks.length] === hash) matched = end;
    blocks.push(hash);
    start = end;
  }
  const next = { blocks, turns: matched && anchor ? anchor.turns + 1 : 1 };
  return { prompt: prompt.slice(matched), saved: Buffer.byteLength(prompt.slice(0, matched)), next };
}

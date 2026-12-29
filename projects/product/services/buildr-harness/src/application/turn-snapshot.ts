import { createHash } from 'node:crypto';

// This checkpoint lives on the provider's actual thread, not the logical
// handle or IPC cache. It retains no message text. The last block always travels.
export type ThreadAnchor = { chars: number; digest: string; turns: number };
const digest = (text: string) => createHash('sha256').update(text).digest('hex');
export function turnSnapshot(prompt: string, prefix: number | undefined, anchor?: ThreadAnchor) {
  if (!prefix || prefix >= prompt.length || !Number.isSafeInteger(prefix) || prefix <= 2 ||
      prompt.slice(prefix - 2, prefix) !== '\n\n') return { prompt, saved: 0, next: undefined };
  const reuse = anchor && anchor.turns < 8 && prefix >= anchor.chars &&
    prompt.slice(anchor.chars - 2, anchor.chars) === '\n\n' && digest(prompt.slice(0, anchor.chars)) === anchor.digest;
  const next = { chars: prefix, digest: digest(prompt.slice(0, prefix)), turns: reuse ? anchor.turns + 1 : 1 };
  return { prompt: reuse ? prompt.slice(anchor.chars) : prompt,
    saved: reuse ? Buffer.byteLength(prompt.slice(0, anchor.chars)) : 0, next };
}

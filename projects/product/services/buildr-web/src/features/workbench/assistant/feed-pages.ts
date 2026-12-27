import type { State } from './api';

export type Page = Pick<State, 'messages' | 'earlier'>;

// The polling window slides forward. Keep the displaced prefix, but let
// the latest response replace overlapping messages (including edits).
export function mergeFeed(previous: Page, latest: Page): Page {
  const first = latest.messages[0]?.seq;
  if (!latest.earlier || first === undefined || !previous.messages.length) return latest;
  const prefix = previous.messages.filter((item) => item.seq < first);
  return prefix.length ? { messages: [...prefix, ...latest.messages], earlier: previous.earlier } : latest;
}

// A long pause can leave a gap larger than the entire polling window.
export async function bridgeFeed(latest: Page, tail: number | undefined, read: (before: number) => Promise<Page>) {
  let page = latest;
  while (tail !== undefined && page.earlier && page.messages[0]?.seq > tail) {
    const before = page.messages[0].seq;
    const older = await read(before);
    if (!older.messages.length || older.messages[0].seq >= before) throw new Error('历史游标未前进');
    page = { messages: [...older.messages, ...page.messages], earlier: older.earlier };
  }
  return page;
}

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

export type Destination = { id: string } | { goal: string };
type Position = { id: string; seq: number };

// Keep a continuous history so scrolling in either direction still works after a jump.
export async function locateFeed(page: Page, target: Destination,
  locate: (target: Destination) => Promise<Position | null>, read: (before?: number) => Promise<Page>) {
  const local = 'id' in target && page.messages.find(m => m.id === target.id);
  const position = local || await locate(target);
  if (!position || ('id' in target && position.id !== target.id)) return null;
  let result = page;
  if ((page.messages.at(-1)?.seq ?? 0) < position.seq) {
    const next = await bridgeFeed(await read(), page.messages.at(-1)?.seq, read);
    result = mergeFeed(page, next);
  }
  result = await bridgeFeed(result, position.seq, read);
  if (!result.messages.some(m => m.seq === position.seq && m.id === position.id)) return null;
  return { page: result, id: position.id };
}

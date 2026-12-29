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

// Own the read, the next wait and its fallback together. A superseded read
// cannot clear a newer timer or leave the latest revision without a listener.
export function followFeed(options: {
  signal: AbortSignal; visible: boolean; hidden(): boolean; snapshots: boolean;
  read(snapshot?: State): Promise<string | undefined>;
  wait(revision: string, signal: AbortSignal): Promise<{ changed: boolean; state?: State }>;
}) {
  const { signal, visible, hidden, read, wait, snapshots } = options;
  let cycle: AbortController | undefined;
  signal.addEventListener('abort', () => cycle?.abort(), { once: true });
  async function poll(snapshot?: State, manual = false) {
    if (signal.aborted) return;
    cycle?.abort();
    cycle = new AbortController();
    const current = cycle.signal;
    const revision = manual || !hidden() ? await read(snapshot) : undefined;
    if (current.aborted) return;
    const timer = setTimeout(() => void poll(), visible ? 2000 : 15000);
    current.addEventListener('abort', () => clearTimeout(timer), { once: true });
    if (!visible || hidden() || !revision) return;
    const start = performance.now();
    void wait(revision, current).then(result => {
      if (current.aborted) return;
      if (result.changed) void poll(snapshots ? result.state : undefined);
      // Normal server timeout is 1.8s. Reconcile immediately instead of
      // leaving a blind interval; never spin on an early empty response.
      else if (snapshots && performance.now() - start >= 1500) void poll();
    }, () => { /* Disconnected or older server: the state timer still runs. */ });
  }
  return poll;
}

export function firstNewOutput(page: Page, tail: number | undefined) {
  if (tail === undefined) return;
  return page.messages.find(message => message.seq > tail && message.role === 'assistant')?.id;
}

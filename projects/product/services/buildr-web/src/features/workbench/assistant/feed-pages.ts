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

// Historical events predate explicit visibility and confirmation flags.
export function currentReviewNotice(message: Page['messages'][number], jobs: State['jobs']) {
  if (message.role !== 'notice' || !message.reviewRun) return true;
  const job = jobs.find(j=>j.id===message.task);
  return !job || (job.reviewAlert === message.id && job.run === message.reviewRun &&
    job.phase === 'blocked' && !job.archived && !job.cancelled && !job.replacedBy);
}

export function inChat(message: State['messages'][number]) {
  if (message.role !== 'notice') return true;
  // Older explicit archives used the same count record with a visible confirmation.
  if (message.confirmation !== false && /^已完成并归档 \d+ 个执行会话，历史保留。$/.test(message.text)) return false;
  if (message.visible !== undefined) return message.visible;
  if (!message.text || message.goal || message.task) return false;
  return message.text !== '正在核对控制对象和状态。' && !/^已受理 \d+ 个目标收尾：[^\n]+。$/.test(message.text);
}

export function alertsReader(message: State['messages'][number]) {
  return message.role === 'assistant' || (message.role === 'notice' && inChat(message) && !message.confirmation);
}

export type ReadingBatch = { tail?: number; marker?: string; count: number };

// Keep the visible boundary after catching up, but start counting from the new tail.
export function readingBatch(previous: ReadingBatch, messages: Page['messages'], paused: boolean, returning: boolean): ReadingBatch {
  const end = messages.at(-1)?.seq ?? 0;
  let count = 0;
  let marker = previous.marker;
  if (previous.tail !== undefined && (paused || returning)) {
    for (let i = messages.length - 1; i >= 0; i--) {
      const message = messages[i]!;
      if (message.seq <= previous.tail) break;
      if (alertsReader(message)) {
        marker = message.id;
        count++;
      }
    }
  }
  return { tail: paused ? previous.tail ?? end : end, marker, count: paused ? count : 0 };
}

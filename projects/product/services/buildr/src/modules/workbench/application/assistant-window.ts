import type { Event } from '../domain/assistant.ts';

export function messageFacts(event: Event) {
  return {
    reference: event.reference,
    role: event.role,
    text: event.text,
    id: event.id,
    recordedAt: Number.isFinite(event.at) ? (new Date(event.at).toJSON() ?? undefined) : undefined,
    goal: event.goal,
    task: event.task,
  };
}
type Row = { message: ReturnType<typeof messageFacts>; seq: number; size: number };
type Window = { identity: string; through: number; rows: Row[]; start: number; limited: boolean };
export type Role = 'answer' | 'decision' | 'check';
const counters = () => ({
  calls: 0,
  input: 0,
  inputMissing: 0,
  reportedInput: 0,
  cached: 0,
  cacheMissing: 0,
  reusedBytes: 0,
  resets: 0,
  anchors: 0,
  deltas: 0,
  compactions: 0,
});

// Per-assistant, not process-global. Only immutable history preceding the first
// pending message may become a baseline. Live facts never enter this window.
export function assistantWindows() {
  const windows = new Map<Role, Window>();
  const stats = { answer: counters(), decision: counters(), check: counters() };
  return {
    clear() {
      windows.clear();
    },
    diagnostics() {
      return Object.fromEntries(
        Object.entries(stats).map(([role, s]) => [
          role,
          { ...s, uncached: s.reportedInput - s.cached, hitRate: s.reportedInput ? s.cached / s.reportedInput : null },
        ]),
      );
    },
    record(role: Role, u: { input?: number; cached?: number; reusedBytes?: number; reset?: boolean }) {
      const s = stats[role];
      s.calls++;
      s.reusedBytes += u.reusedBytes ?? 0;
      if (u.reset) s.resets++;
      if (u.input === undefined) {
        s.inputMissing++;
        s.cacheMissing++;
        return;
      }
      s.input += u.input;
      if (u.cached === undefined) {
        s.cacheMissing++;
        return;
      }
      s.reportedInput += u.input;
      s.cached += u.cached;
    },
    recent(
      role: Role,
      identity: string,
      before: number,
      space: number,
      read: (before: number, after: number) => Event[],
      eligible: (event: Event) => boolean,
    ): ReturnType<typeof messageFacts>[] {
      const s = stats[role],
        previous = windows.get(role);
      const prior = previous?.identity === identity && previous.through <= before ? previous : undefined;
      const after = prior?.through ?? 0;
      const rows: Row[] = [];
      const reserve = Math.floor(space / 4);
      let limited = prior?.limited ?? false,
        cursor = before,
        overflow = false;
      const add = (row: Row) => {
        if (row.size > space) {
          limited = overflow = true;
          const boundary = Math.ceil((row.seq + 1) / 16) * 16;
          while (rows.length > 1 && space < reserve && rows.at(-1)!.seq < boundary) space += rows.pop()!.size;
          return false;
        }
        rows.push(row);
        space -= row.size;
        return true;
      };
      pages: while (cursor > after) {
        const page = read(cursor, after);
        for (const event of page) {
          if (!eligible(event)) continue;
          const row = messageFacts(event);
          if (!add({ message: row, seq: event.seq!, size: Buffer.byteLength(JSON.stringify(row)) + 1 })) break pages;
        }
        if (page.length < 100) break;
        cursor = page.at(-1)!.seq!;
      }
      if (!overflow && prior) for (const row of prior.rows) if (!add(row)) break;
      // An exceptionally large input must not permanently evict the entire history.
      if (prior?.limited && !overflow && space > reserve * 2) {
        windows.delete(role);
        return this.recent(role, identity, before, space + rows.reduce((n, r) => n + r.size, 0), read, eligible);
      }
      const start = rows.at(-1)?.seq ?? before;
      if (overflow && start !== prior?.start) s.compactions++;
      if (prior && !overflow) s.deltas++;
      else s.anchors++;
      windows.set(role, { identity, through: before, rows, start, limited });
      return rows
        .slice()
        .reverse()
        .map(({ message }) => message);
    },
  };
}

import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, lstatSync, closeSync, openSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { Event, Input, Job } from '../domain/assistant.ts';
import { applyInstruction, requireThat } from '../domain/assistant.ts';

/** Only orchestration lives here. Goals and conversation histories have their own owners. */
export function assistantStore(root: () => string) {
  const filename = () => path.join(root(), 'assistant.sqlite');
  function use<T>(write: boolean, fn: (db: DatabaseSync) => T): T {
    const file = filename();
    if (write) mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    const stat = lstatSync(file, { throwIfNoEntry: false });
    requireThat(!stat || (stat.isFile() && stat.nlink === 1), '助手存储位置无法核实。', 409);
    if (!stat && write) closeSync(openSync(file, 'ax', 0o600));
    const db = new DatabaseSync(stat || write ? file : ':memory:', { readOnly: !!stat && !write });
    try {
      db.exec('PRAGMA busy_timeout=3000');
      if (write || !stat)
        db.exec(`CREATE TABLE IF NOT EXISTS messages(
        seq INTEGER PRIMARY KEY, id TEXT UNIQUE, body TEXT NOT NULL, digest TEXT, pending INTEGER DEFAULT 0, data BLOB);
        CREATE INDEX IF NOT EXISTS inbox ON messages(pending,seq);
        CREATE INDEX IF NOT EXISTS goal_instructions ON messages(json_extract(body,'$.input.instructionGoal'),seq)
          WHERE pending=0 AND digest IS NOT NULL;
        CREATE TABLE IF NOT EXISTS jobs(id TEXT PRIMARY KEY, version INTEGER, conversation TEXT UNIQUE, body TEXT NOT NULL)`);
      if (write) db.exec('BEGIN IMMEDIATE');
      const result = fn(db);
      if (write) db.exec('COMMIT');
      return result;
    } finally {
      db.close();
    }
  }
  const decode = <T>(row: Record<string, unknown>) => JSON.parse(String(row.body)) as T;
  const jobs = (db: DatabaseSync) =>
    db
      .prepare('SELECT body FROM jobs ORDER BY rowid')
      .all()
      .map(decode<Job>);
  const stamp = (db: DatabaseSync) =>
    Number(db.prepare('SELECT max(seq) AS n FROM messages WHERE digest IS NOT NULL').get()!.n ?? 0);
  function append(db: DatabaseSync, item: Partial<Event> & { text: string }) {
    const event = { id: randomUUID(), at: Date.now(), role: 'notice', ...item };
    db.prepare('INSERT OR IGNORE INTO messages (id,body) VALUES (?,?)').run(event.id, JSON.stringify(event));
  }
  function save(db: DatabaseSync, job: Job) {
    const body = JSON.stringify({ ...job, version: job.version + 1, updated: Date.now() });
    const result = job.version
      ? db
          .prepare('UPDATE jobs SET version=version+1,conversation=?,body=? WHERE id=? AND version=?')
          .run(job.conversation ?? null, body, job.id, job.version)
      : db.prepare('INSERT INTO jobs VALUES (?,1,?,?)').run(job.id, job.conversation ?? null, body);
    requireThat(result.changes, '执行任务已变化，请重新核对。', 409);
  }
  return {
    exists: () => existsSync(filename()),
    accept(input: Input, bytes: Uint8Array | undefined, verify: () => void) {
      const digest = createHash('sha256')
        .update(JSON.stringify(input))
        .update(bytes ?? '')
        .digest('hex');
      return use(true, (db) => {
        const prior = db.prepare('SELECT digest FROM messages WHERE id=?').get(input.id);
        if (prior) {
          requireThat(prior.digest === digest, '同一消息身份对应不同内容。', 409);
          return;
        }
        verify();
        // A queued decision is not a sent command. Hold it for re-evaluation
        // when a newer instruction arrives before the dispatch claim.
        for (const job of jobs(db)) {
          if (
            job.phase !== 'queued' ||
            (input.previousTasks
              ? !input.previousTasks.includes(job.id)
              : input.task
                ? job.id !== input.task
                : input.goal
                  ? job.goal !== input.goal
                  : !input.scopes.includes(job.scope))
          )
            continue;
          job.phase = 'blocked';
          job.detail = '派发前收到更新，原决定已搁置，请按最新要求接续。';
          job.checkedRun = job.run;
          save(db, job);
          append(db, { task: job.id, goal: job.goal, text: job.detail });
        }
        const event: Event = {
          id: input.id,
          input,
          role: 'user',
          at: Date.now(),
          text: input.text,
          goal: input.goal,
          task: input.task,
        };
        db.prepare('INSERT INTO messages (id,body,digest,pending,data) VALUES (?,?,?,1,?)').run(
          input.id,
          JSON.stringify(event),
          digest,
          bytes ?? null,
        );
      });
    },
    superseded(job: Job) {
      return use(false, (db) => {
        const rows = db
          .prepare(
            'SELECT body FROM messages WHERE digest IS NOT NULL AND seq>(SELECT seq FROM messages WHERE id=?) ORDER BY seq',
          )
          .iterate(job.sources.at(-1)!);
        for (const row of rows) {
          const next = decode<Event>(row).input!;
          if (
            next.previousTasks
              ? next.previousTasks.includes(job.id)
              : next.task
                ? next.task === job.id
                : next.goal
                  ? next.goal === job.goal
                  : next.scopes.includes(job.scope)
          )
            return true;
        }
        return false;
      });
    },
    files(id: string) {
      return use(false, (db) => {
        const row = db.prepare('SELECT body,data FROM messages WHERE id=?').get(id)!;
        const input = decode<Event>(row).input!;
        const data = row.data as Uint8Array;
        if (!input.files) return [{ ...input.file!, bytes: data }];
        let offset = 0;
        const files = input.files.map(({ size, ...file }) => {
          const bytes = data.subarray(offset, offset + size);
          offset += size;
          return { ...file, bytes };
        });
        requireThat(offset === data.length, '附件内容不完整。');
        return files;
      });
    },
    view(before?: number) {
      return use(false, (db) => {
        const rows = db
          .prepare('SELECT seq,body FROM messages WHERE seq<? ORDER BY seq DESC LIMIT 101')
          .all(before ?? Number.MAX_SAFE_INTEGER);
        const messages = rows
          .slice(0, 100)
          .reverse()
          .map((row) => ({ ...decode<Event>(row), seq: Number(row.seq) }));
        return {
          messages,
          earlier: rows.length > 100,
          jobs: jobs(db),
          pending: Number(db.prepare('SELECT count(*) AS n FROM messages WHERE pending=1').get()!.n),
        };
      });
    },
    history(before: number, after: number) {
      return use(false, (db) =>
        db
          .prepare('SELECT seq,body FROM messages WHERE seq<? AND seq>=? AND pending=0 ORDER BY seq DESC LIMIT 100')
          .all(before, after)
          .map((row) => ({ ...decode<Event>(row), seq: Number(row.seq) })),
      );
    },
    instructions(goal: string) {
      return use(false, (db) =>
        db
          .prepare(
            `SELECT body FROM messages WHERE pending=0 AND digest IS NOT NULL
        AND json_extract(body,'$.input.instructionGoal')=? ORDER BY seq`,
          )
          .all(goal)
          .map((row) => decode<Event>(row))
          .reduce(applyInstruction, [] as string[]),
      );
    },
    events(ids: string[]) {
      return use(false, (db) =>
        ids.map((id) => decode<Event>(db.prepare('SELECT body FROM messages WHERE id=?').get(id)!)),
      );
    },
    inbox() {
      return use(false, (db) => ({
        stamp: stamp(db),
        events: db
          .prepare('SELECT seq,body FROM messages WHERE pending=1 ORDER BY seq LIMIT 9')
          .all()
          .map((row) => ({ ...decode<Event>(row), seq: Number(row.seq) })),
      }));
    },
    batch(
      expected: number,
      events: Event[],
      done: boolean,
      work: () => Job[],
      note?: Partial<Event> & { text: string },
    ) {
      return use(true, (db) => {
        if (stamp(db) !== expected) return false;
        // work() can mutate the independent goal store. Check every pending
        // message under the write lock before permitting that side effect.
        const pending = db.prepare('SELECT 1 FROM messages WHERE id=? AND pending=1');
        if (events.some((event) => !pending.get(event.id))) return false;
        const created = work();
        const targets = new Set(created.map((j) => j.goal));
        const owner =
          targets.size === 1
            ? created[0]!.goal
            : events.find((event) => event.input?.instructionGoal)?.input?.instructionGoal;
        if (owner) {
          for (const event of events) event.goal = owner;
          db.prepare(`UPDATE messages SET body=json_set(body,'$.goal',?) WHERE id=?`).run(
            owner,
            `answer:${events[0]!.id}`,
          );
        }
        for (const event of events)
          requireThat(
            db
              .prepare('UPDATE messages SET body=?,pending=? WHERE id=? AND pending=1')
              .run(JSON.stringify(event), done ? 0 : 1, event.id).changes,
            '消息已处理。',
            409,
          );
        for (const job of created) save(db, job);
        if (note) append(db, note);
        return true;
      });
    },
    jobs: () => use(false, jobs),
    bindings: () =>
      use(false, (db) =>
        db
          .prepare(
            `SELECT json_extract(body,'$.scope') AS scope, conversation, CASE WHEN json_extract(body,'$.archived') IS NOT 1 AND json_array_length(body,'$.requests')>0 THEN 1 ELSE 0 END AS waiting FROM jobs WHERE conversation IS NOT NULL`,
          )
          .all(),
      ),
    get(id: string) {
      return use(false, (db) => {
        const row = db.prepare('SELECT body FROM jobs WHERE id=?').get(id);
        requireThat(row, '执行任务不存在。', 404);
        return decode<Job>(row);
      });
    },
    save(job: Job, text?: string, assistant = false, expected?: number) {
      return use(true, (db) => {
        if (expected !== undefined && stamp(db) !== expected) return false;
        save(db, job);
        if (text) append(db, { text, role: assistant ? 'assistant' : 'notice', task: job.id, goal: job.goal });
        return true;
      });
    },
  };
}
export type AssistantStore = ReturnType<typeof assistantStore>;

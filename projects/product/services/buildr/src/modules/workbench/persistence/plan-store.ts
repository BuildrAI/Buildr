import { DatabaseSync } from 'node:sqlite';
import { closeSync, lstatSync, mkdirSync, openSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { requireThat } from '../domain/assistant.ts';
import { nextTime, type Plan, type PlanRun, type Settings } from '../domain/local-plans.ts';

const decode = <T>(row: Record<string, unknown>) => JSON.parse(String(row.body)) as T;
export function planStore(root: () => string) {
  function use<T>(write: boolean, work: (db: DatabaseSync) => T) {
    const dir = root(),
      file = join(dir, 'plans.sqlite');
    if (write) mkdirSync(dir, { recursive: true, mode: 0o700 });
    const stat = lstatSync(file, { throwIfNoEntry: false });
    requireThat(!stat || (stat.isFile() && stat.nlink === 1), '无法核实计划存储位置。', 409);
    if (write && !stat) closeSync(openSync(file, 'ax', 0o600));
    const db = new DatabaseSync(stat || write ? file : ':memory:', { readOnly: !!stat && !write });
    try {
      db.exec('PRAGMA busy_timeout=3000');
      if (write || !stat)
        db.exec(`CREATE TABLE IF NOT EXISTS plans(id TEXT PRIMARY KEY, owner TEXT, next INTEGER, body TEXT);
        CREATE INDEX IF NOT EXISTS alarms ON plans(next);
        CREATE TABLE IF NOT EXISTS runs(id TEXT PRIMARY KEY, plan TEXT, slot INTEGER, body TEXT, UNIQUE(plan,slot));
        CREATE INDEX IF NOT EXISTS history ON runs(plan);`);
      if (write) db.exec('BEGIN IMMEDIATE');
      const result = work(db);
      if (write) db.exec('COMMIT');
      return result;
    } finally {
      db.close();
    }
  }
  function read(db: DatabaseSync, id: string, owner?: string) {
    const row = db.prepare('SELECT body FROM plans WHERE id=?').get(id);
    const plan = row && decode<Plan>(row);
    requireThat(plan && (!owner || plan.owner === owner), '找不到此计划。', 404);
    return plan;
  }
  function save(db: DatabaseSync, plan: Plan) {
    plan.version++;
    db.prepare('UPDATE plans SET next=?,body=? WHERE id=?').run(plan.next, JSON.stringify(plan), plan.id);
    return plan;
  }
  function claim(db: DatabaseSync, plan: Plan, now: number, manual: boolean) {
    const due = manual ? now : plan.next!;
    const missed = !manual && now - due >= 60000;
    const busy = db
      .prepare(`SELECT 1 FROM runs WHERE plan=? AND json_extract(body,'$.state')='running' LIMIT 1`)
      .get(plan.id);
    requireThat(!manual || !busy, '上次运行尚未结束。', 409);
    const skipped = missed || !!busy;
    const run: PlanRun = {
      id: randomUUID(),
      plan: { ...plan },
      due,
      manual,
      actual: skipped ? null : now,
      state: skipped ? 'skipped' : 'running',
      delivery: 'none',
      summary: missed ? '错过执行时间，本次及截至恢复时的过期轮次已跳过。' : busy ? '上一轮仍在运行，本次已跳过。' : '',
    };
    db.prepare('INSERT INTO runs VALUES(?,?,?,?)').run(run.id, plan.id, manual ? null : due, JSON.stringify(run));
    if (!manual) {
      plan.next = nextTime(plan.schedule, plan.zone, now);
      if (!plan.next) plan.status = 'ended';
    }
    save(db, plan);
    return run;
  }
  return {
    retirement(owner: string, purge = false) {
      return use(purge, db => {
        const owned = `plan IN (SELECT id FROM plans WHERE owner=?) OR json_extract(body,'$.plan.owner')=?`;
        const read = () => ({
          plans: db.prepare('SELECT id,body FROM plans WHERE owner=? ORDER BY id').all(owner),
          runs: db.prepare(`SELECT id,json_extract(body,'$.state') state,json_extract(body,'$.delivery') delivery FROM runs WHERE ${owned} ORDER BY id`).all(owner,owner),
        });
        const before = read();
        if (purge) {
          requireThat(!before.runs.some(run => run.state === 'running'), '计划仍在运行。',409);
          db.prepare(`DELETE FROM runs WHERE ${owned}`).run(owner,owner);
          db.prepare('DELETE FROM plans WHERE owner=?').run(owner);
          const after = read();
          requireThat(!after.plans.length && !after.runs.length, '助手计划尚未清除。',409);
        }
        return before;
      });
    },
    get: (id: string, owner?: string) => use(false, (db) => read(db, id, owner)),
    hasEditable(owner?: string) {
      return use(false, db => !!db.prepare(`SELECT 1 FROM plans WHERE (owner IS NULL OR owner=?)
        AND json_extract(body,'$.status') IN ('enabled','paused') LIMIT 1`).get(owner ?? null));
    },
    list(owner?: string) {
      return use(false, (db) =>
        db
          .prepare(
            `SELECT body, (SELECT body FROM runs WHERE plan=plans.id ORDER BY rowid DESC LIMIT 1) latest
        FROM plans WHERE ? IS NULL OR owner=? ORDER BY next IS NULL,next,rowid DESC`,
          )
          .all(owner ?? null, owner ?? null)
          .map((row) => ({
            ...decode<Plan>(row),
            last: row.latest ? (JSON.parse(String(row.latest)) as PlanRun) : null,
          })),
      );
    },
    detail(id: string, owner?: string) {
      return use(false, (db) => ({
        plan: read(db, id, owner),
        runs: db
          .prepare('SELECT body FROM runs WHERE plan=? ORDER BY rowid DESC LIMIT 100')
          .all(id)
          .map(decode<PlanRun>),
      }));
    },
    create(id: string, owner: string | null, settings: Settings, now: number) {
      const plan: Plan = {
        ...settings,
        id,
        owner,
        version: 1,
        status: 'enabled',
        next: nextTime(settings.schedule, settings.zone, now),
      };
      requireThat(plan.next, '请选择未来的执行时间。');
      return use(true, (db) => {
        requireThat(
          db.prepare('INSERT OR IGNORE INTO plans VALUES(?,?,?,?)').run(id, owner, plan.next, JSON.stringify(plan))
            .changes,
          '请求已受理，请刷新计划核对。',
          409,
        );
        return plan;
      });
    },
    change(id: string, owner: string | undefined, version: number, action: string, now: number, settings?: Settings) {
      return use(true, (db) => {
        const plan = read(db, id, owner);
        requireThat(plan.version === version && plan.status !== 'ended', '计划已变化或结束，请重新打开核对。', 409);
        if (action === 'run') return { plan, run: claim(db, plan, now, true) };
        if (action === 'edit' && settings) Object.assign(plan, settings);
        else if (action === 'pause' && plan.status === 'enabled') plan.status = 'paused';
        else if (action === 'resume' && plan.status === 'paused') plan.status = 'enabled';
        else if (action === 'end') plan.status = 'ended';
        else requireThat(false, '操作与计划状态不匹配。');
        plan.next = plan.status === 'enabled' ? nextTime(plan.schedule, plan.zone, now) : null;
        requireThat(plan.next || plan.status !== 'enabled', '一次性时间已过，请先编辑改期。');
        return { plan: save(db, plan), run: undefined };
      });
    },
    due(now: number, available: (plan: Plan) => boolean = () => true) {
      const sql = 'SELECT body FROM plans WHERE next<=? ORDER BY next';
      if (!use(false, (db) => db.prepare(sql).get(now))) return [];
      return use(true, (db) =>
        db
          .prepare(sql)
          .all(now)
          .map(decode<Plan>).filter(available).slice(0,32).map(plan => claim(db, plan, now, false)),
      );
    },
    unfinished: () =>
      use(false, (db) =>
        db
          .prepare(
            `SELECT body FROM runs WHERE json_extract(body,'$.state')='running'
      OR json_extract(body,'$.delivery')='pending'`,
          )
          .all()
          .map(decode<PlanRun>),
      ),
    update(run: PlanRun, patch: Partial<PlanRun>) {
      return use(true, (db) => {
        const next = { ...run, ...patch };
        requireThat(
          db
            .prepare('UPDATE runs SET body=? WHERE id=? AND body=?')
            .run(JSON.stringify(next), run.id, JSON.stringify(run)).changes,
          '运行回执已变化，未重复处理。',
          409,
        );
        return next;
      });
    },
  };
}

import { collectCloseouts, type CloseoutBatch } from './closeout-batch.ts';
import {
  claimReadyReleaseNotice,
  commitReleaseNotice,
  ensureReleaseNoticeTable,
  failReleaseNotice,
  hasPendingReleaseNotices,
  recordReleaseNotice,
  recordReleaseSession,
  type ReleaseNoticeClaim,
  type ReleaseNoticeEntry,
  type ReleaseNoticePublication,
} from './release-notice-batch.ts';
import { checkAnswer } from '../domain/assistant-answer.ts';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, lstatSync, closeSync, openSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { Event, Input, Job, ExecutionReceipt, ModelSelectionPreference } from '../domain/assistant.ts';
import { boundCompletion, retention, type Metric, isGoalHint, reconsider, requireThat } from '../domain/assistant.ts';

type SessionWindow = NonNullable<import('../domain/assistant.ts').Usage['sessionWindow']>;
type CacheSnapshot = { input: number; cached: number } | null;

/** Only orchestration lives here. Goals and conversation histories have their own owners. */
export function assistantStore(root: () => string, lane?: 'answer' | 'decision' | 'execution' | 'temporary', reviewGoal?: string) {
  requireThat(reviewGoal === undefined || (lane === 'execution' && !!reviewGoal), '复核范围不匹配。');
  // A durable hand-off belongs to exactly one queue. Unanswered inputs must
  // never be visible to a decision, even as a hint about later instructions.
  const queue = lane === 'answer' ? " AND json_extract(body,'$.answered') IS NOT 1"
    : lane === 'temporary' ? " AND json_extract(body,'$.temporary') IS NOT NULL"
    : lane ? " AND json_extract(body,'$.answered')=1 AND json_extract(body,'$.temporary') IS NULL" : '';
  const filename = () => path.join(root(), 'assistant.sqlite');
  function use<T>(write: boolean, fn: (db: DatabaseSync) => T): T {
    const file = filename();
    if (write) mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    const stat = lstatSync(file, { throwIfNoEntry: false });
    requireThat(!stat || (stat.isFile() && stat.nlink === 1), '助手存储位置无法核实。', 409);
    if (!stat && write) closeSync(openSync(file, 'ax', 0o600));
    const db = new DatabaseSync(stat || write ? file : ':memory:', { readOnly: !!stat && !write });
    try {
      db.exec('PRAGMA foreign_keys=ON; PRAGMA busy_timeout=3000');
      if (write || !stat)
        db.exec(`CREATE TABLE IF NOT EXISTS messages(
        seq INTEGER PRIMARY KEY, id TEXT UNIQUE, body TEXT NOT NULL, digest TEXT, pending INTEGER DEFAULT 0, data BLOB);
        CREATE INDEX IF NOT EXISTS inbox ON messages(pending,seq);
        CREATE INDEX IF NOT EXISTS goal_instructions ON messages(json_extract(body,'$.input.instructionGoal'),seq)
          WHERE pending=0 AND digest IS NOT NULL;
        CREATE TABLE IF NOT EXISTS uploads(id TEXT PRIMARY KEY, name TEXT NOT NULL, mimeType TEXT NOT NULL,
          size INTEGER NOT NULL, digest TEXT NOT NULL, created INTEGER NOT NULL, message TEXT);
        CREATE TABLE IF NOT EXISTS upload_content(id TEXT PRIMARY KEY REFERENCES uploads(id) ON DELETE CASCADE, original BLOB NOT NULL, preview BLOB);
        CREATE INDEX IF NOT EXISTS pending_uploads ON uploads(created) WHERE message IS NULL;
        CREATE TABLE IF NOT EXISTS operation_receipts(id TEXT PRIMARY KEY, action TEXT NOT NULL, confirmed INTEGER NOT NULL, created INTEGER NOT NULL);
        CREATE TABLE IF NOT EXISTS assistant_receipts(task TEXT NOT NULL, conversation TEXT NOT NULL, run TEXT NOT NULL,
          body TEXT NOT NULL, PRIMARY KEY(task,conversation,run));
        CREATE TABLE IF NOT EXISTS assistant_reports(task TEXT, conversation TEXT, run TEXT,
          message TEXT REFERENCES messages(id) ON DELETE CASCADE, PRIMARY KEY(task,conversation,run,message));
        CREATE TABLE IF NOT EXISTS assistant_disclosures(
          task TEXT, conversation TEXT, run TEXT, message TEXT REFERENCES messages(id) ON DELETE CASCADE,
          goalRevision INTEGER NOT NULL, jobVersion INTEGER NOT NULL, quote TEXT,
          PRIMARY KEY(task,conversation,run,message),
          FOREIGN KEY(task,conversation,run) REFERENCES assistant_receipts(task,conversation,run) ON DELETE CASCADE);
        CREATE TABLE IF NOT EXISTS pending_closeouts(source TEXT PRIMARY KEY,body TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS pending_release_notices(batch_key TEXT PRIMARY KEY,body TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS relay_results(run TEXT PRIMARY KEY, message TEXT UNIQUE, basis TEXT, result TEXT);
        CREATE TABLE IF NOT EXISTS goal_turns(task TEXT, version INTEGER, stage TEXT, basis TEXT, run TEXT, result TEXT,
          PRIMARY KEY(task,version,stage,basis));
        CREATE TABLE IF NOT EXISTS assistant_preference(id INTEGER PRIMARY KEY CHECK(id=1),body TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS assistant_model_clock(id INTEGER PRIMARY KEY CHECK(id=1),seq INTEGER NOT NULL);
        CREATE TABLE IF NOT EXISTS assistant_executor_preference(id INTEGER PRIMARY KEY CHECK(id=1),body TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS assistant_task_model_preferences(task TEXT PRIMARY KEY,body TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS assistant_metrics(at INTEGER NOT NULL, body TEXT NOT NULL);
        CREATE INDEX IF NOT EXISTS assistant_metrics_time ON assistant_metrics(at);
        CREATE TABLE IF NOT EXISTS assistant_session_cache(role TEXT PRIMARY KEY, body TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS jobs(id TEXT PRIMARY KEY, version INTEGER, conversation TEXT UNIQUE, body TEXT NOT NULL)`);
      if (write && lane === 'execution')
        db.exec("CREATE INDEX IF NOT EXISTS receipts_by_goal ON assistant_receipts(json_extract(body,'$.goal'))");
      if (write) db.exec('BEGIN IMMEDIATE');
      const result = fn(db);
      if (write && touched.has(db)) collectCloseouts(db,append);
      if (write) db.exec('COMMIT');
      return result;
    } finally {
      db.close();
    }
  }
  const decode = <T>(row: Record<string, unknown>) => JSON.parse(String(row.body)) as T;
  function messageReference(db: DatabaseSync, id: string): NonNullable<Event['reference']> {
    const row = db.prepare('SELECT body FROM messages WHERE id=? AND pending=0').get(id);
    requireThat(row, '引用消息未处理完或已不可用。', 409);
    const original = decode<Event>(row);
    requireThat(original.role !== 'notice' && original.visible !== false, '引用消息不可用，请重新引用。', 409);
    return {
      id: original.id, role: original.role, text: original.text,
      files: original.input?.files?.map(f => f.name) ?? (original.input?.file ? [original.input.file.name] : []),
    };
  }
  const jobs = (db: DatabaseSync) =>
    db
      .prepare('SELECT body FROM jobs ORDER BY rowid')
      .all()
      .map(decode<Job>);
  const hasReceipts = (db: DatabaseSync) =>
    !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='assistant_receipts'").get();
  // Arrival invalidates a pending external action or report, not a foreground
  // reply. Only the relay can provide new content to a decision in progress.
  const latestInput = (db: DatabaseSync) =>
    Number(db.prepare('SELECT max(seq) AS n FROM messages WHERE digest IS NOT NULL').get()!.n ?? 0);
  const unanswered = (db: DatabaseSync) => !!db
    .prepare(`SELECT 1 FROM messages WHERE pending=1 AND json_extract(body,'$.answered') IS NOT 1 LIMIT 1`)
    .get();
  // A review consumes evidence from exactly one goal. Keep the input fence
  // global: an unassigned correction may still change that goal's authority.
  const stamp = (db: DatabaseSync) => {
    if (lane === 'answer') return 0;
    const input = lane === 'decision' ? 0 : latestInput(db);
    if (!hasReceipts(db)) return input;
    const latest = reviewGoal === undefined
      ? db.prepare('SELECT max(rowid) AS n FROM assistant_receipts').get()
      : db.prepare("SELECT max(rowid) AS n FROM assistant_receipts WHERE json_extract(body,'$.goal')=?").get(reviewGoal);
    return input + Number(latest!.n ?? 0);
  };
  function goalRows(db: DatabaseSync, goal: string, before: number, limit: number) {
    return db.prepare(`SELECT m.id,m.seq,m.body FROM messages m
      LEFT JOIN jobs j ON j.id=json_extract(m.body,'$.task')
      WHERE m.seq<? AND coalesce(json_extract(m.body,'$.goal'),json_extract(j.body,'$.goal'))=?
      ORDER BY m.seq DESC LIMIT ?`).all(before, goal, limit);
  }
  function append(db: DatabaseSync, item: Partial<Event> & { text: string }) {
    checkAnswer(item);
    const event = { id: randomUUID(), at: Date.now(), role: 'notice', ...item };
    if (event.role === 'notice') event.visible ??= false;
    return db.prepare('INSERT OR IGNORE INTO messages (id,body) VALUES (?,?)').run(event.id, JSON.stringify(event));
  }
  function claimFiles(db: DatabaseSync, message: string, ids: string[]) {
    let total = 0;
    return ids.map((id) => {
      const file = db
        .prepare(
          'UPDATE uploads SET message=? WHERE id=? AND message IS NULL AND created>=? RETURNING name,mimeType,size',
        )
        .get(message, id, Date.now() - 86400000);
      requireThat(file, '附件不存在、已过期或已用于其他消息，请重新添加。', 409);
      total += Number(file.size);
      requireThat(total <= 256 * 1024 * 1024, '附件合计不能超过256 MiB。', 413);
      return { name: String(file.name), mimeType: String(file.mimeType), size: Number(file.size) };
    });
  }
  const touched = new WeakSet<DatabaseSync>();
  function save(db: DatabaseSync, job: Job) {
    touched.add(db);
    // Retire the exact notice in the same transaction as the task change.
    // Preserve the original text and sequence for history and diagnostics.
    if (job.version) {
      const prior = db.prepare("SELECT json_extract(body,'$.reviewAlert') AS alert FROM jobs WHERE id=? AND version=?")
        .get(job.id,job.version)?.alert;
      const active = job.phase === 'blocked' && !job.cancelled && !job.archived && !job.replacedBy &&
        (job.reviewInterrupted || job.rejectedReview || job.pendingReply) && job.reviewBlockedRun === job.run;
      if (!active) job.reviewAlert = undefined;
      if (prior && prior !== job.reviewAlert)
        db.prepare(`UPDATE messages SET body=json_set(body,'$.visible',json('false'),'$.confirmation',json('true'))
          WHERE id=? AND json_extract(body,'$.task')=? AND json_extract(body,'$.role')='notice'`).run(prior, job.id);
    }
    const plan = job.archivePlan;
    const archivePlan = plan?.members.some(m => m.id === job.id && m.version === job.version + 1) ? plan : undefined;
    // Keep the original question row for durable history and audit, while showing
    // pending/unknown in the inline dock and appending one idempotent confirmation
    // bubble at the tail of the chat when a receipt is accepted.
    for (const decision of job.openQuestions ?? []) {
      if (decision.status === 'pending' && (job.cancelled || job.archived || job.replacedBy)) decision.status = 'expired';
      const { id, request } = decision;
      const summaryText = request.questions?.map(q => q.label).join(' · ') || request.title;
      const visible = decision.status === 'expired';
      const row = db.prepare('SELECT body FROM messages WHERE id=?').get(id);
      if (!row) {
        append(db, { id, decision, visible, task: job.id, goal: job.goal, text: summaryText });
      } else {
        const previous = decode<Event>(row);
        if (previous.decision?.status !== decision.status || previous.visible !== visible) {
          db.prepare('UPDATE messages SET body=? WHERE id=?').run(
            JSON.stringify({ ...previous, decision, visible }),
            id,
          );
        }
      }
      if (decision.status === 'answered') {
        append(db, {
          id: `confirm:${id}`,
          role: 'notice',
          visible: true,
          confirmation: true,
          decision,
          task: job.id,
          goal: job.goal,
          text: summaryText,
        });
      }
    }
    const openQuestions = job.openQuestions?.filter(d => d.status === 'pending' || d.status === 'unknown');
    const body = JSON.stringify({ ...job, openQuestions, archivePlan, version: job.version + 1, updated: Date.now() });
    const result = job.version
      ? db
          .prepare('UPDATE jobs SET version=version+1,conversation=?,body=? WHERE id=? AND version=?')
          .run(job.conversation ?? null, body, job.id, job.version)
      : db.prepare('INSERT INTO jobs VALUES (?,1,?,?)').run(job.id, job.conversation ?? null, body);
    requireThat(result.changes, '执行任务已变化，请重新核对。', 409);
    db.prepare('DELETE FROM goal_turns WHERE task=? AND version<=?').run(job.id, job.version);
  }
  function requirementConflict(job: Job, covered?: ReadonlySet<string>, repairMessage?: string, recheck?: string): Job['reviewIssue'] {
    if (!job.sources.length) return;
    return use(false, db => {
      const anchor = job.sources.at(-1)!;
      const start = db.prepare('SELECT seq FROM messages WHERE id=?').get(anchor);
      if (!start) return { message: anchor, reason: '原分工的来源消息不可核实' };
      const rows = db.prepare('SELECT body,pending FROM messages WHERE digest IS NOT NULL AND seq>? ORDER BY seq DESC');
      for (const row of rows.iterate(Number(start.seq))) {
        const { id: message, input, goal, deliveryGoals, reviewRequest } = decode<Event>(row);
        if ((row.pending && message === recheck) || (!row.pending && reviewRequest)) continue;
        if (!input || (input.discussion && input.mode === 'chat')) continue;
        // A settled, read-only exchange has no execution assignment. Pending
        // input, explicit instruction ownership and delivery checks still fence work.
        if (!row.pending && input.mode==='chat' && !input.instructionGoal && !deliveryGoals &&
            !input.task && !input.previousTasks && input.goal===goal && goal===job.goal &&
            db.prepare(`SELECT 1 FROM messages WHERE id=? AND pending=0
              AND json_extract(body,'$.role')='assistant' AND json_extract(body,'$.goal')=?
              AND json_extract(body,'$.visible') IS NOT 0`).get('answer:'+message,goal)) continue;
        if (!row.pending && deliveryGoals) {
          if (!deliveryGoals.includes(job.goal) || covered?.has(message)) continue;
          return {message,reason:'交付核查要求尚未覆盖'};
        }
        if (input.previousTasks || input.task) {
          if (input.previousTasks ? input.previousTasks.includes(job.id) : input.task === job.id)
            return { message, reason: '新消息直接指向本任务' };
          continue;
        }
        // A catalogue hint is not an assignment. The committed owner wins
        // over workspace overlap, even for a single explicitly selected scope.
        if (isGoalHint(input) && input.instructionGoal !== job.goal && goal !== job.goal) continue;
        const owner = input.instructionGoal ?? goal ?? input.goal;
        if (owner && owner !== job.goal) continue;
        if (!owner && (input.catalog || !input.scopes.includes(job.scope))) continue;
        if (!row.pending && goal === job.goal && (covered?.has(message) || message === repairMessage)) continue;
        return { message, reason: row.pending ? '新消息尚未处理' : owner ? '目标要求缺少有效覆盖依据' : '工作空间要求尚未确定归属' };
      }
    });
  }
  function operationStatus(id: string) {
    return use(false, db => {
      const row = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='operation_receipts'").get()
        ? db.prepare('SELECT confirmed FROM operation_receipts WHERE id=?').get(id) : undefined;
      return row?.confirmed === 1 ? { confirmed: true } : { confirmed: false, registered: !!row };
    });
  }
  function instructionEvents(goal: string) {
    return use(false, (db) =>
      db
        .prepare(
          `SELECT body FROM messages WHERE pending=0 AND digest IS NOT NULL
      AND json_extract(body,'$.input.instructionGoal')=? ORDER BY seq`,
        )
        .all(goal)
        .map((row) => decode<Event>(row)),
    );
  }
  return {
    lane,
    selectAssistant(pick:Job['assistant']) {
      use(true, db=>db.prepare('INSERT OR REPLACE INTO assistant_preference VALUES (1,?)').run(JSON.stringify(pick)));
    },
    selectExecutor(pick:Job['selection']):ModelSelectionPreference {
      return use(true, db=>{
        const seq = Number(db.prepare(`INSERT INTO assistant_model_clock(id,seq) VALUES(1,1)
          ON CONFLICT(id) DO UPDATE SET seq=seq+1 RETURNING seq`).get()!.seq);
        const pref: ModelSelectionPreference = { selection: pick, updatedAt: Date.now(), seq };
        db.prepare('INSERT OR REPLACE INTO assistant_executor_preference(id,body) VALUES (1,?)').run(JSON.stringify(pref));
        return pref;
      });
    },
    currentExecutor():ModelSelectionPreference|undefined {
      return use(false, db=>{
        if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='assistant_executor_preference'").get()) return;
        const row = db.prepare('SELECT body FROM assistant_executor_preference WHERE id=1').get();
        return row ? JSON.parse(String(row.body)) as ModelSelectionPreference : undefined;
      });
    },
    selectTaskModel(taskId:string, pick:Job['selection']):ModelSelectionPreference {
      return use(true, db=>{
        const seq = Number(db.prepare(`INSERT INTO assistant_model_clock(id,seq) VALUES(1,1)
          ON CONFLICT(id) DO UPDATE SET seq=seq+1 RETURNING seq`).get()!.seq);
        const pref: ModelSelectionPreference = { selection: pick, updatedAt: Date.now(), seq };
        db.prepare('INSERT OR REPLACE INTO assistant_task_model_preferences(task,body) VALUES (?,?)').run(taskId, JSON.stringify(pref));
        return pref;
      });
    },
    taskModel(taskId:string):ModelSelectionPreference|undefined {
      return use(false, db=>{
        if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='assistant_task_model_preferences'").get()) return;
        const row = db.prepare('SELECT body FROM assistant_task_model_preferences WHERE task=?').get(taskId);
        return row ? JSON.parse(String(row.body)) as ModelSelectionPreference : undefined;
      });
    },
    taskModels():Record<string,ModelSelectionPreference> {
      return use(false, db=>{
        if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='assistant_task_model_preferences'").get()) return {};
        const rows = db.prepare('SELECT task, body FROM assistant_task_model_preferences').all();
        const result: Record<string, ModelSelectionPreference> = {};
        for (const row of rows) result[String(row.task)] = JSON.parse(String(row.body)) as ModelSelectionPreference;
        return result;
      });
    },
    currentAssistant(fallback:Job['assistant']):Job['assistant'] {
      return use(false, db=>{
        const selected = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='assistant_preference'").get()
          && db.prepare('SELECT body FROM assistant_preference WHERE id=1').get();
        // For existing instances bootstrap from the most recent accepted
        // main-chat selection, never from a historical receipt or plan.
        const row = selected || db.prepare(`SELECT json_extract(body,'$.input.assistant') body FROM messages
          WHERE json_extract(body,'$.role')='user' AND json_type(body,'$.input.assistant')='object'
          AND json_extract(body,'$.input.discussion') IS NULL ORDER BY seq DESC LIMIT 1`).get();
        return row ? JSON.parse(String(row.body)) : fallback;
      });
    },
    // New notices explicitly opt in to chat; confirmations aren't alerts.
    latestAlert(previous = { through: 0, latest: 0 }) {
      return use(false, db => {
        const rows = db.prepare(`SELECT seq, body FROM messages WHERE seq>? ORDER BY seq DESC`);
        let through = previous.through;
        for (const row of rows.iterate(previous.through)) {
          through = Math.max(through, Number(row.seq));
          const event = decode<Event>(row);
          if ((event.role === 'assistant' && event.visible !== false) || (event.role === 'notice' && event.visible && !event.confirmation &&
              !(event.confirmation === undefined && /^已完成并归档 \d+ 个执行会话，历史保留。$/.test(event.text))))
            return { through, latest: Number(row.seq) };
        }
        return { through, latest: previous.latest };
      });
    },
    currentInput(event: Event) {
      return !lane || use(false,db=>latestInput(db)===event.seq);
    },
    // Raw, tool-free model output is a checkpoint, not a published message
    // or an authorization. Re-run the normal parser and all commit guards.
    turn(job: Job, stage: 'decision' | 'answer', basis: string) {
      requireThat(lane === 'execution' && job.goal === reviewGoal, '决策检查点归属不符。');
      const key = [job.id, job.version, stage, basis] as const;
      return {
        read: () => use(false, db => {
          if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='goal_turns'").get()) return;
          return db.prepare('SELECT result FROM goal_turns WHERE task=? AND version=? AND stage=? AND basis=?').get(...key) as {result:string|null}|undefined;
        }),
        claim: (run:string, expected:number) => use(true, db => {
          requireThat(stamp(db) === expected && db.prepare('SELECT 1 FROM jobs WHERE id=? AND version=?').get(job.id,job.version),
            '决策依据已变化。',409);
          requireThat(db.prepare('INSERT OR IGNORE INTO goal_turns(task,version,stage,basis,run) VALUES(?,?,?,?,?)').run(...key,run).changes,
            '本轮生成已提交，未重复请求。',409);
        }),
        releaseUnsent: (run:string) => use(true, db => {
          requireThat(db.prepare('DELETE FROM goal_turns WHERE task=? AND version=? AND stage=? AND basis=? AND run=? AND result IS NULL')
            .run(...key,run).changes, '未确认追加状态。',409);
        }),
        complete: (run:string, result:string) => use(true, db => {
          requireThat(db.prepare('UPDATE goal_turns SET result=? WHERE task=? AND version=? AND stage=? AND basis=? AND run=? AND result IS NULL')
            .run(result,...key,run).changes, '已返回的结果不属于当前工作版本。',409);
        }),
      };
    },
    recordMetric(event: Metric) {
      use(true, db => {
        const at = Date.now();
        if (event.kind === 'call' && event.usage.sessionCache !== undefined) {
          // Keep the two readings atomic. Older snapshots contain just the cache pair or null.
          const snapshot = event.role === 'answer' && event.usage.sessionWindow
            ? { cache: event.usage.sessionCache, context: event.usage.sessionWindow }
            : event.usage.sessionCache;
          db.prepare('INSERT OR REPLACE INTO assistant_session_cache(role,body) VALUES (?,?)')
            .run(event.role, JSON.stringify(snapshot));
        }
        db.prepare('DELETE FROM assistant_metrics WHERE at < ?').run(at - retention);
        db.prepare('INSERT INTO assistant_metrics(at,body) VALUES (?,?)').run(at, JSON.stringify(event));
      });
    },
    cacheTotals() {
      return use(false, db => {
        const totals: Record<'answer' | 'decision', CacheSnapshot> & { context?: SessionWindow; check?: CacheSnapshot } = { answer: null, decision: null };
        db.exec('BEGIN');
        if (db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='assistant_session_cache'").get()) {
          for (const row of db.prepare('SELECT role,body FROM assistant_session_cache').iterate()) {
            if (row.role === 'answer') {
              const value = decode<CacheSnapshot | { cache: CacheSnapshot; context: SessionWindow }>(row);
              if (value && 'context' in value) {
                totals.answer = value.cache;
                totals.context = value.context;
              } else totals.answer = value;
            } else if (row.role === 'decision' || row.role === 'check') totals[row.role] = decode<CacheSnapshot>(row);
          }
        }
        return totals;
      });
    },
    lastCall(role: Metric['role']) {
      return use(false, db => {
        if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='assistant_metrics'").get()) return;
        const row = db.prepare(`SELECT body FROM assistant_metrics
          WHERE at >= ? AND json_extract(body,'$.role') = ? AND json_extract(body,'$.kind') = 'call'
          ORDER BY at DESC,rowid DESC LIMIT 1`).get(Date.now() - retention, role);
        if (!row) return;
        const event = decode<Metric>(row);
        if (event.kind === 'call') return event.usage;
      });
    },
    readMetrics(from: number, through: number, visit: (event: Metric, at: number) => void) {
      use(false, db => {
        if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='assistant_metrics'").get()) return;
        for (const row of db.prepare('SELECT at,body FROM assistant_metrics WHERE at BETWEEN ? AND ? ORDER BY at,rowid').iterate(from, through))
          visit(decode<Metric>(row), Number(row.at));
      });
    },
    operationReceipt: (id: string) => operationStatus(id).confirmed,
    operationStatus,
    reconcileHandoff(id: string) {
      requireThat(typeof id === 'string' && /^[a-f0-9-]{36}$/.test(id), '操作标识无效。');
      return use(true, db => {
        // Compete with operation() on the same key before any delayed body can execute.
        db.prepare("INSERT OR IGNORE INTO operation_receipts VALUES (?, 'handoff-fenced', 0, ?)").run(id, Date.now());
        const row = db.prepare('SELECT action, confirmed FROM operation_receipts WHERE id=?').get(id)!;
        if (row.action === 'handoff-fenced') return {id, confirmed:false, registered:false, fenced:true};
        return row.confirmed === 1 ? {id, confirmed:true} : {id, confirmed:false, registered:true};
      });
    },
    async operation<T>(id: string, action: string, perform: () => Promise<T>) {
      requireThat(/^[a-f0-9-]{36}$/.test(id), '操作标识无效。');
      use(true, db => {
        db.prepare('DELETE FROM operation_receipts WHERE confirmed=1 AND created<?').run(Date.now() - 30 * 86400000);
        const result = db.prepare('INSERT OR IGNORE INTO operation_receipts VALUES (?,?,0,?)').run(id, action, Date.now());
        requireThat(result.changes, '操作已提交，请核对原回执。', 409);
      });
      const result = await perform();
      use(true, db => db.prepare('UPDATE operation_receipts SET confirmed=1 WHERE id=?').run(id));
      return result;
    },
    stage(id: string, name: string, mimeType: string, original: Buffer, preview?: Buffer) {
      const digest = createHash('sha256')
        .update(JSON.stringify([name, mimeType, original.length]))
        .update(original)
        .update(preview ?? '')
        .digest('hex');
      return use(true, (db) => {
        db.prepare('DELETE FROM uploads WHERE message IS NULL AND created<?').run(Date.now() - 86400000);
        const prior = db.prepare('SELECT digest FROM uploads WHERE id=?').get(id);
        if (prior) requireThat(prior.digest === digest, '附件标识对应不同内容。', 409);
        else {
          const pending = db
            .prepare('SELECT count(*) AS n,coalesce(sum(size),0) AS bytes FROM uploads WHERE message IS NULL')
            .get()!;
          requireThat(
            Number(pending.n) < 64 && Number(pending.bytes) + original.length <= 256 * 1024 * 1024,
            '未提交附件超过暂存容量，请移除附件。',
            413,
          );
          db.prepare('INSERT INTO uploads(id,name,mimeType,size,digest,created) VALUES(?,?,?,?,?,?)').run(
            id,
            name,
            mimeType,
            original.length,
            digest,
            Date.now(),
          );
          db.prepare('INSERT INTO upload_content VALUES(?,?,?)').run(id, original, preview ?? null);
        }
        return { id };
      });
    },
    discard(id: string) {
      return use(true, (db) => {
        db.prepare('DELETE FROM uploads WHERE id=? AND message IS NULL').run(id);
        return { id };
      });
    },
    attachment(message: string, index: number) {
      const input = use(false, (db) => {
        const row = db.prepare('SELECT body FROM messages WHERE id=?').get(message);
        return row && decode<Event>(row).input;
      });
      requireThat(
        input && Number.isSafeInteger(index) && index >= 0 && index < (input.files?.length ?? (input.file ? 1 : 0)),
        '附件已不可用。',
        404,
      );
      const file = input.attachmentIds
        ? this.original(message, input.attachmentIds[index]!)
        : this.files(message)[index]!;
      return { data: Buffer.from(file.bytes).toString('base64') };
    },
    original(message: string, id: string) {
      return use(false, (db) => {
        const row = db
          .prepare(
            'SELECT name,mimeType,original AS bytes FROM uploads JOIN upload_content USING(id) WHERE message=? AND id=?',
          )
          .get(message, id);
        requireThat(row, '附件已不可用。', 409);
        return { name: String(row.name), mimeType: String(row.mimeType), bytes: row.bytes as Uint8Array };
      });
    },
    excerpt(message: string, id: string, limit: number) {
      return use(false, (db) => {
        const row = db
          .prepare(
            'SELECT preview IS NOT NULL AS scaled, CASE WHEN preview IS NOT NULL THEN preview ELSE substr(original,1,?) END AS bytes FROM uploads JOIN upload_content USING(id) WHERE message=? AND id=?',
          )
          .get(limit, message, id);
        requireThat(row, '附件已不可用。', 409);
        return { scaled: !!row.scaled, bytes: Buffer.from(row.bytes as Uint8Array) };
      });
    },
    exists: () => existsSync(filename()),
    accepted(id: string) {
      return use(false, (db) => !!db.prepare('SELECT 1 FROM messages WHERE id=? AND digest IS NOT NULL').get(id));
    },
    accept(input: Input, bytes: Uint8Array | undefined, verify: () => void, discussionHandoff?: Event['discussionHandoff']) {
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
        const reference = input.replyTo ? messageReference(db, input.replyTo) : undefined;
        verify();
        if (input.discussion && input.mode !== 'chat') {
          requireThat(!db.prepare(`SELECT 1 FROM messages WHERE pending=1 AND
            json_extract(body,'$.input.discussion.task')=? AND json_extract(body,'$.input.mode')='auto'`)
            .get(input.discussion.task), '讨论已提交，等待决策，请勿重复交办。', 409);
        }
        if (input.attachmentIds) input.files = claimFiles(db, input.id, input.attachmentIds);
        // A queued decision is not a sent command. Hold it for re-evaluation
        // when a newer instruction arrives before the dispatch claim.
        for (const job of jobs(db)) {
          if (
            job.discussion || (input.discussion && input.mode === 'chat') || job.phase !== 'queued' ||
            (input.catalog && !input.task && (!input.goal || isGoalHint(input))) ||
            (input.previousTasks
              ? !input.previousTasks.includes(job.id)
              : input.task
                ? job.id !== input.task
                : input.goal
                  ? job.goal !== input.goal
                  : !input.scopes.includes(job.scope))
          )
            continue;
          const issue = { message: input.id, reason: '派发前收到新的相关要求' };
          if (!reconsider(job, issue)) {
            job.phase = 'blocked';
            job.detail = '派发前收到更新，原决定已搁置，请按最新要求接续。';
            job.checkedRun = job.run;
          }
          save(db, job);
          append(db, { task: job.id, goal: job.goal, quoteId: input.id, text: job.detail! });
        }
        const event: Event = {
          id: input.id,
          reference,
          input,
          discussionHandoff,
          role: 'user',
          at: Date.now(),
          text: input.text,
          goal: isGoalHint(input) ? undefined : input.goal,
          task: input.task,
        };
        if (!discussionHandoff && input.assistant && !input.discussion)
          db.prepare('INSERT OR REPLACE INTO assistant_preference VALUES (1,?)').run(JSON.stringify(input.assistant));
        db.prepare('INSERT INTO messages (id,body,digest,pending,data) VALUES (?,?,?,1,?)').run(
          input.id,
          JSON.stringify(event),
          digest,
          bytes ?? null,
        );
      });
    },
    requirementConflict,
    superseded(job: Job, covered?: ReadonlySet<string>) {
      return !!requirementConflict(job, covered);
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
    timeline(goal: string, before: number) {
      return use(false, db => {
        const rows = goalRows(db, goal, before, 51);
        return {
          earlier: rows.length > 50,
          messages: rows.slice(0, 50).map(row => {
            const { id, at, role, text, task, input, visible } = decode<Event>(row);
            const files = input?.files ?? (input?.file ? [input.file] : []);
            return { id, at, role, text, task, goal, seq: Number(row.seq),
              ...(visible === false ? { visible } : {}),
              ...(files.length ? { attachments: files.map(({ name, mimeType }) => ({ name, mimeType })) } : {}) };
          }),
        };
      });
    },
    location(target: { goal: string } | { id: string }) {
      return use(false, (db) => {
        const row = 'id' in target
          ? db.prepare('SELECT id,seq FROM messages WHERE id=?').get(target.id)
          : goalRows(db, target.goal, Number.MAX_SAFE_INTEGER, 1)[0];
        return row ? { id: String(row.id), seq: Number(row.seq) } : null;
      });
    },
    view(before?: number) {
      return use(false, (db) => {
        const rows = db
          .prepare('SELECT seq,body,pending FROM messages WHERE seq<? ORDER BY seq DESC LIMIT 101')
          .all(before ?? Number.MAX_SAFE_INTEGER);
        const messages = rows
          .slice(0, 100)
          .reverse()
          .map((row) => ({ ...decode<Event>(row), seq: Number(row.seq),
            ...(row.pending ? { processing: true } : {}) }));
        return {
          messages: messages.filter(m=>m.role!=='assistant' || m.visible!==false),
          earlier: rows.length > 100,
          jobs: jobs(db).map(job => {
            const row = (job.phase === 'blocked' || (job.phase === 'delivered' && job.closeout==='manual')) && job.run && job.checkedRun === job.run && hasReceipts(db) &&
              db.prepare('SELECT body FROM assistant_receipts WHERE task=? AND conversation=? AND run=?')
                .get(job.id, job.conversation ?? '', job.run);
            return { ...job, executionCompleted: !!row && boundCompletion(job, decode<ExecutionReceipt>(row)) };
          }),
          thinking: unanswered(db),
          pending: Number(db.prepare('SELECT count(*) AS n FROM messages WHERE pending=1').get()!.n),
        };
      });
    },
    // A background turn must not cross a queued user instruction.
    publishedBoundary() {
      return use(false, db => Number(db.prepare(`SELECT coalesce(
        (SELECT min(seq) FROM messages WHERE pending=1), (SELECT max(seq)+1 FROM messages), 1) AS boundary`
      ).get()!.boundary));
    },
    history(before: number, after: number) {
      return use(false, (db) =>
        db
          .prepare(`SELECT seq,body FROM messages WHERE seq<? AND seq>=? AND ${lane === 'answer' ? "(pending=0 OR json_extract(body,'$.answered')=1)" : 'pending=0'} ORDER BY seq DESC LIMIT 100`)
          .all(before, after)
          .map((row) => ({ ...decode<Event>(row), seq: Number(row.seq) })),
      );
    },
    instructions(goal: string) {
      return instructionEvents(goal).map(m=>m.text);
    },
    instructionEvents,
    messageReference(id: string) {
      return use(false, db => messageReference(db, id));
    },
    openDiscussion(job: Job, files?: string[]) {
      return use(true, db => {
        requireThat(!db.prepare('SELECT 1 FROM jobs WHERE id=?').get(job.id), '讨论已受理，请从侧栏打开。', 409);
        if (files) {
          claimFiles(db, `discussion:${job.id}`, files);
          job.discussion!.attachments = files;
        }
        save(db, job);
        return { id: job.id };
      });
    },
    milestones(goal: string, sources: string[]) {
      if (!sources.length) return [];
      return use(false, db => {
        const find = db.prepare('SELECT body FROM messages WHERE id=?');
        return sources.flatMap(source => {
          const row = find.get(`milestone:${goal}:${source}`);
          if (!row) return [];
          const event = decode<Event>(row);
          return event.role === 'assistant' && event.visible !== false && event.goal === goal && event.quoteId === source ? [event] : [];
        });
      });
    },
    discussionPreview(message: string) {
      return use(false, db => {
        const row = db.prepare('SELECT body FROM messages WHERE id=?').get(message);
        const event = row && decode<Event>(row);
        const markdown = event?.role === 'user' && event.discussionHandoff?.preview;
        requireThat(markdown, '未找到这条交办的讨论原文。', 404);
        return { markdown };
      });
    },
    // Look for a committed, later source without loading unrelated messages or attachments.
    laterSource(goal: string, anchor: string, ids: string[]) {
      return use(false, db => !!db.prepare(`SELECT 1 FROM messages
        WHERE seq>(SELECT seq FROM messages WHERE id=?) AND pending=0 AND digest IS NOT NULL
          AND id IN (SELECT value FROM json_each(?)) AND json_extract(body,'$.goal')=? LIMIT 1`)
        .get(anchor, JSON.stringify(ids), goal));
    },
    events(ids: string[]) {
      return use(false, (db) =>
        ids.map((id) => decode<Event>(db.prepare('SELECT body FROM messages WHERE id=?').get(id)!)),
      );
    },
    managementResult(source:string, task:string) {
      return use(false,db=>{
        const row=db.prepare('SELECT body FROM messages WHERE id=?').get(`closeout:${source}`);
        if (!row) return;
        const event=decode<Event>(row);
        if (event.task===task && event.quoteId===source && event.role==='notice') return event.text;
      });
    },
    planNotice(run: import('../domain/local-plans.ts').PlanRun) {
      use(true, db => {
        const id = `plan:${run.id}`;
        const label = run.state !== 'success' ? '计划异常' : run.plan.mode === 'due' ? '计划提醒' : '计划汇报';
        append(db, { id, role: 'notice', visible: true, planIds: [run.plan.id], goal: run.goal,
          text: `${label} · ${run.plan.name}\n${run.summary}` });
        const saved = decode<Event>(db.prepare('SELECT body FROM messages WHERE id=?').get(id)!);
        requireThat(saved.visible && saved.planIds?.[0] === run.plan.id, '无法确认计划汇报。');
      });
    },
    planJob(job: Job) {
      requireThat(job.archived && job.sealed && !job.conversation && job.readOnlyRun === job.id, '计划任务不能转入执行队列。');
      use(true, db => save(db, job));
    },
    recordReleaseSession(goalId: string, outcome: 'archived' | 'issue', issue?: string, now = Date.now()) {
      return use(true, db => recordReleaseSession(db, goalId, outcome, issue, now));
    },
    hasPendingReleaseNotices() {
      return use(false, db => hasPendingReleaseNotices(db));
    },
    claimReleaseNotice(
      now: number,
      isGoalActiveReady: (goalId: string, scope: string, publicationIdentity: string) => boolean,
      getGoalTitle: (goalId: string) => string,
    ) {
      return use(true, db => claimReadyReleaseNotice(db, jobs(db), now, isGoalActiveReady, getGoalTitle));
    },
    commitReleaseNotice(
      claim: ReleaseNoticeClaim,
      message: import('../domain/assistant-answer.ts').Answer | { role: 'notice'; text: string; informational?: boolean },
      isGoalActiveReady: (goalId: string, scope: string, publicationIdentity: string) => boolean,
    ) {
      return use(true, db => commitReleaseNotice(db, claim, message, append, jobs(db), isGoalActiveReady));
    },
    failReleaseNotice(batchKey: string, claimId: string, now: number, abortOnly: boolean) {
      return use(true, db => {
        ensureReleaseNoticeTable(db);
        return failReleaseNotice(db, batchKey, claimId, now, abortOnly);
      });
    },
    restoreResult(message: string, goal: string, text: string, confirmation: boolean) {
      use(true, db => append(db, { id: `restore:${message}`, role: 'notice', visible: true, confirmation, goal, text, quoteId: message }));
    },
    // Commit before crossing the process boundary. A crash after this point
    // is ambiguous, never proof that a new turn may be sent.
    returnedDecision(event: Event) {
      if (lane !== 'decision' || !event.inFlight) return;
      return use(false,db=>{
        if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='relay_results'").get()) return;
        return db.prepare('SELECT basis,result FROM relay_results WHERE run=? AND message=?').get(event.inFlight!,event.id) as {basis:string;result:string}|undefined;
      });
    },
    rememberDecision(event: Event, basis:string, result:string) {
      if (lane !== 'decision' || !event.inFlight || event.steering) return;
      use(true,db=>{
        const row = db.prepare(`SELECT 1 FROM messages WHERE pending=1${queue} AND id=? AND json_extract(body,'$.inFlight')=? AND json_extract(body,'$.steering') IS NULL`).get(event.id,event.inFlight!);
        if (row) db.prepare('INSERT INTO relay_results VALUES(?,?,?,?)').run(event.inFlight!,event.id,basis,result);
      });
    },
    claimGeneration(expected: number, events: Event[], run: string) {
      requireThat(lane === 'answer' || lane === 'decision' || lane === 'temporary', '该队列不支持生成。');
      const claimed = use(true, db => {
        if (stamp(db) !== expected) return false;
        const available = db.prepare(`SELECT 1 FROM messages WHERE id=? AND pending=1${queue}
          AND json_extract(body,'$.inFlight') IS NULL AND json_extract(body,'$.steering') IS NULL`);
        if (!events.every(event => available.get(event.id))) return false;
        const claim = db.prepare(`UPDATE messages SET body=json_set(body,'$.inFlight',?) WHERE id=?`);
        for (const event of events) claim.run(run, event.id);
        return true;
      });
      if (claimed) for (const event of events) event.inFlight = run;
      return claimed;
    },
    inbox() {
      return use(false, (db) => ({
        stamp: stamp(db),
        // On recovery the input stamp may already include a correction
        // not yet relayed. Fence reviews without exposing its content.
        awaitingRelay: !!reviewGoal && unanswered(db),
        events: db
          .prepare(`SELECT seq,body FROM messages WHERE pending=1${queue} ORDER BY seq LIMIT 9`)
          .all()
          .map((row) => ({ ...decode<Event>(row), seq: Number(row.seq) })),
      }));
    },
    batch(
      expected: number | 'standalone',
      events: Event[],
      done: boolean,
      work: () => Job[],
      note?: Partial<Event> & { text: string },
      held: Job[] = [],
      multiGoal = false,
      dependencies?: ReadonlySet<string>,
      closeoutBatch?: CloseoutBatch,
    ) {
      return use(true, (db) => {
        // Only an explicitly independent new goal has no receipt dependencies.
        // Its durable relay and generation claim are still mandatory under lock.
        if (expected === 'standalone') {
          const event = events[0];
          requireThat(lane === 'decision' && done && events.length === 1 && event?.inFlight &&
            !event.steering && !event.control && !event.input?.goal && !event.input?.task &&
            !held.length && !multiGoal && !note, '独立分工的转述范围已变化。', 409);
        } else if (stamp(db) !== expected) {
          // A returned, tool-free assignment can survive other goals' receipts.
          // Never relax the guard for controls, restores or unscoped decisions.
          if (lane !== 'decision' || !dependencies?.size || !done || note || !events.every(e => e.inFlight)) return false;
          const changes = db.prepare("SELECT DISTINCT json_extract(body,'$.goal') AS goal FROM assistant_receipts WHERE rowid>?").all(expected);
          if (!changes.length || changes.some(r => typeof r.goal !== 'string' || dependencies.has(r.goal))) return false;
        }
        requireThat(events.every(e => e.role === 'user'), '只能处理用户输入。');
        if (note) checkAnswer(note);
        // work() can mutate the independent goal store. Check every pending
        // message under the write lock before permitting that side effect.
        const pending = db.prepare(`SELECT 1 FROM messages WHERE id=? AND pending=1${queue} AND json_extract(body,'$.inFlight') IS ?`);
        if (events.some((event) => !pending.get(event.id, event.inFlight ?? null))) return false;
        const evidence = events[0]?.input?.discussion;
        let discussion: Job | undefined;
        if (evidence && done && events[0]?.input?.mode === 'auto') {
          const row = db.prepare('SELECT body FROM jobs WHERE id=? AND version=?').get(evidence.task, evidence.version);
          if (row) discussion = decode<Job>(row);
        }
        for (const job of held) save(db, job);
        const created = work();
        if (evidence && created.length) {
          requireThat(discussion?.discussion && !discussion.discussion.handedOff && discussion.revision === evidence.revision &&
            created.every(job => job.goal === (discussion!.goal || created[0]!.goal)), '讨论已变化，未派发。', 409);
          if (!discussion.goal) {
            discussion.goal = created[0]!.goal;
            discussion.goalRevision = created[0]!.goalRevision;
          }
          discussion.discussion.handedOff = events[0]!.id;
          discussion.detail = '已交办，后续进展在主聊反馈。';
          save(db, discussion);
        }
        const targets = new Set(created.map((j) => j.goal));
        const owner = multiGoal ? undefined :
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
        const clearClaim = done || note || events[0]?.temporary || events[0]?.control || (events[0]?.lastError && !events[0]?.steering);
        if (lane === 'answer' && !done && note && events[0]?.answered) {
          for (const event of events) { event.answered = true; event.forwardedAt = Date.now(); event.relay = events[0]!.id; }
        }
        for (const event of events)
          requireThat(
            event.role === 'user' && db
              .prepare('UPDATE messages SET body=?,pending=? WHERE id=? AND pending=1')
              .run(JSON.stringify(clearClaim && event.inFlight ? { ...event, inFlight: undefined } : event), done ? 0 : 1, event.id).changes,
            '消息已处理。',
            409,
          );
        if (lane === 'decision' && clearClaim) for (const e of events)
          if (e.inFlight) db.prepare('DELETE FROM relay_results WHERE run=? AND message=?').run(e.inFlight,e.id);
        if(closeoutBatch && (lane==='decision' || lane==='temporary')) {
          db.prepare('INSERT INTO pending_closeouts VALUES(?,?)').run(closeoutBatch.source,JSON.stringify(closeoutBatch));
          touched.add(db);
        }
        for (const job of created) save(db, job);
        if (note) append(db, note);
        return true;
      });
    },
    archivePage(ids: string[], query: string, before: number, limit: number) {
      return use(false, db => {
        if (!ids.length || !hasReceipts(db)) return [];
        // Receipt insertion order is stable even for delayed replies and legacy rows without a timestamp.
        return db.prepare(`SELECT r.rowid AS position, r.body FROM assistant_receipts r
          JOIN jobs j ON j.id=r.task AND j.conversation=r.conversation
          WHERE r.rowid < ? AND json_extract(j.body,'$.archived')=1
            AND r.task IN (SELECT value FROM json_each(?))
            AND (instr(lower(json_extract(r.body,'$.final')), lower(?)) OR
              instr(lower(json_extract(r.body,'$.assignment')), lower(?)) OR
              EXISTS (SELECT 1 FROM json_each(r.body,'$.sources') s JOIN messages m ON m.id=s.value
                WHERE instr(lower(json_extract(m.body,'$.text')),lower(?))))
          ORDER BY r.rowid DESC LIMIT ?`).all(before, JSON.stringify(ids), query, query, query, limit)
          .map(row => ({ position: Number(row.position), receipt: decode<ExecutionReceipt>(row) }));
      });
    },
    // A visible explanation can accompany a rejected follow-up, a wait or a
    // milestone. It is context for writing, never a successful delivery.
    replyCandidates(job: Job, since: number) {
      return use(false,db=>db.prepare(`SELECT u.body AS question,a.body FROM messages u
        JOIN messages a ON a.id='answer:'||u.id AND a.seq>u.seq
        WHERE u.pending=0 AND a.pending=0 AND u.digest IS NOT NULL
        AND json_extract(u.body,'$.at')>=? AND json_extract(u.body,'$.role')='user'
        AND json_extract(u.body,'$.input.mode')='chat' AND json_extract(u.body,'$.input.instructionGoal') IS NULL
        AND json_extract(u.body,'$.goal')=? AND json_extract(a.body,'$.goal')=?
        AND json_extract(a.body,'$.role')='assistant' AND json_extract(a.body,'$.visible') IS NOT 0
        ORDER BY a.seq DESC LIMIT 6`).all(since,job.goal,job.goal).map(row=>{
          const user=JSON.parse(String(row.question)) as Event;
          const answer=decode<Event>(row);
          return {id:answer.id,text:answer.text,question:user.text,source:user.input?.replyTo,revision:user.input?.goalRevision};
        }));
    },
    disclosures(goal: string, ids: string[]) {
      return use(false, db => {
        if (!ids.length || !db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='assistant_disclosures'").get()) return [];
        return db.prepare(`SELECT d.*, m.seq, m.body FROM assistant_disclosures d
          JOIN messages m ON m.id=d.message
          JOIN assistant_receipts r USING(task,conversation,run)
          WHERE d.task IN (SELECT value FROM json_each(?)) AND json_extract(r.body,'$.goal')=?
            AND json_extract(m.body,'$.goal')=? AND json_extract(m.body,'$.role')='assistant'
            AND json_extract(m.body,'$.visible') IS NOT 0
          ORDER BY m.seq DESC`).all(JSON.stringify(ids), goal, goal).map(row => ({
            task: String(row.task), conversation: String(row.conversation), run: String(row.run),
            goalRevision: Number(row.goalRevision), jobVersion: Number(row.jobVersion),
            quote: typeof row.quote === 'string' ? row.quote : undefined,
            message: { ...decode<Event>(row), seq: Number(row.seq) },
          }));
      });
    },
    reportHistory(goal: string, ids: string[]) {
      return use(false, (db) => {
        if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='assistant_reports'").get()) return [];
        return db.prepare(`SELECT r.task,r.conversation,r.run,m.seq,m.body FROM assistant_reports r
          JOIN messages m ON m.id=r.message WHERE r.task IN (SELECT value FROM json_each(?))
          AND json_extract(m.body,'$.goal')=? AND json_extract(m.body,'$.role')='assistant'
          AND json_extract(m.body,'$.visible') IS NOT 0
          ORDER BY m.seq DESC`).all(JSON.stringify(ids), goal).map(row => ({
            task: String(row.task), conversation: String(row.conversation), run: String(row.run), message: { ...decode<Event>(row), seq: Number(row.seq) },
          }));
      });
    },
    receipts(ids: string[], limit: number | {goal:string} = 32) {
      if (!ids.length) return [];
      return use(false, (db) =>
        hasReceipts(db)
          ? db
              .prepare(
                `SELECT body FROM assistant_receipts
          WHERE task IN (SELECT value FROM json_each(?))
          AND (? IS NULL OR json_extract(body,'$.goal')=?) ORDER BY rowid DESC LIMIT ?`,
              )
              .all(JSON.stringify(ids), ...(typeof limit === 'number' ? [null,null,limit] : [limit.goal,limit.goal,-1]))
              .map(decode<ExecutionReceipt>)
          : [],
      );
    },
    receipt(job: Job, run: string) {
      return use(false, (db) => {
        const row =
          hasReceipts(db) &&
          db
            .prepare('SELECT body FROM assistant_receipts WHERE task=? AND conversation=? AND run=?')
            .get(job.id, job.conversation ?? '', run);
        return row ? decode<ExecutionReceipt>(row) : undefined;
      });
    },
    collect(job: Job, receipt: ExecutionReceipt) {
      return use(true, (db) => {
        requireThat(
          job.id === receipt.task &&
            job.goal === receipt.goal &&
            job.scope === receipt.scope &&
            job.conversation === receipt.conversation,
          '回报归属不符。',
          409,
        );
        const inserted = db
          .prepare('INSERT OR IGNORE INTO assistant_receipts VALUES (?,?,?,?)')
          .run(job.id, receipt.conversation, receipt.run, JSON.stringify(receipt));
        if (!inserted.changes) return false;
        save(db, job);
        return true;
      });
    },
    settle(
      expected: number,
      observed: Job[],
      updates: Job[],
      note: {
        readings?: Event["readings"];
        id?: string;
        goal: string;
        task: string;
        text: string;
        quote?: string;
        quoteId?: string;
        role: 'assistant' | 'notice';
        visible?: boolean;
        archiveCount?: number;
        confirmation?: boolean;
        informational?: boolean;
        noticeSummary?: string;
        disclosure?: { goalRevision: number; receipts: ExecutionReceipt[]; quotes?: Map<string, string> };
      },
      beforeSave?: () => void,
      background?: ReadonlySet<string>,
      reported: ExecutionReceipt[] = [],
      onlyUnreported = false,
      management?: CloseoutBatch,
      reuse?: {id:string;text:string;revision:number},
      releaseNotice?: () => { publication: ReleaseNoticePublication; entry: ReleaseNoticeEntry },
    ) {
      return use(true, (db) => {
        if (stamp(db) !== expected) return false;
        requireThat(!reviewGoal || reviewGoal === note.goal, '目标复核归属不符。', 409);
        const current = jobs(db).filter((j) => !j.discussion && j.goal === note.goal && !j.archived && !j.cancelled && !j.replacedBy);
        if (
          current.length !== observed.length ||
          !current.every((j) => {
            const o = observed.find((item) => item.id === j.id);
            if (!o || o.version === j.version) return !!o;
            // Only ignore progress churn in unrelated live runs. Never relax guards
            // on a consumed receipt, roster change, intervention or control action.
            return background?.has(j.id) && !updates.some((u) => u.id === j.id) &&
              j.phase === 'running' && o.phase === 'running' && j.run === o.run &&
              j.conversation === o.conversation && j.direct === o.direct &&
              j.paused === o.paused && j.stopping === o.stopping && j.lifecycle?.id === o.lifecycle?.id;
          })
        )
          return false;
        if (onlyUnreported) {
          if (reported.some(r => db.prepare('SELECT 1 FROM assistant_reports WHERE task=? AND conversation=? AND run=?')
            .get(r.task, r.conversation, r.run))) return false;
        }
        const source = observed[0]?.lifecycle?.id;
        const grouped = source && db.prepare("SELECT 1 FROM pending_closeouts WHERE source=? AND json_extract(body,'$.manager') IS NOT NULL").get(source);
        if (grouped) note = {...note,visible:false};
        checkAnswer(note);
        // Reserve the public reply before updating the independent goal store.
        // On SQLite failure the transaction rolls back, including the pointer.
        let reserved: number | bigint | undefined;
        if (note.role === 'assistant' && note.text) {
          const {disclosure, ...message} = note;
          try { reserved = append(db, message).changes; }
          catch (cause) { throw Object.assign(Error('答复写入失败，已保留生成检查点。',{cause}),{code:'assistant_reply_write_failed'}); }
        }
        if (reuse) {
          const r=reported[0], owner=observed.find(j=>j.id===note.task);
          requireThat(owner?.replyRecovery?.mode==='match' && reported.length===1 && boundCompletion(owner,r) &&
            !note.text && updates.length===1 && updates[0]?.lastReport?.messageId===reuse.id &&
            db.prepare(`SELECT 1 FROM messages WHERE id=? AND pending=0 AND json_extract(body,'$.goal')=?
              AND json_extract(body,'$.role')='assistant' AND json_extract(body,'$.text')=?
              AND json_extract(body,'$.visible') IS NOT 0 AND NOT EXISTS
              (SELECT 1 FROM assistant_reports WHERE message=?)`).get(reuse.id,note.goal,reuse.text,reuse.id),
            '已有答复或回执已变化。',409);
          db.prepare('INSERT INTO assistant_reports VALUES (?,?,?,?)').run(r.task,r.conversation,r.run,reuse.id);
          db.prepare('INSERT INTO assistant_disclosures VALUES (?,?,?,?,?,?,NULL)')
            .run(r.task,r.conversation,r.run,reuse.id,reuse.revision,owner.version);
        }
        beforeSave?.();
        if (management) {
          requireThat(management.manager === note.task && observed.length>0 && observed.every(j=>j.management?.source===management.source && !j.management.submitted),'管理请求已变化。',409);
          db.prepare('INSERT INTO pending_closeouts VALUES(?,?)').run(management.source,JSON.stringify(management));
        }
        for (const job of updates) save(db, job);
        if (releaseNotice) {
          const item = releaseNotice();
          recordReleaseNotice(db, item.publication, item.entry, jobs(db));
        }
        if (note.text) {
          // Do not commit a job's feedback pointer if the corresponding result was not inserted.
          // A follow-up may share an earlier milestone. INSERT OR IGNORE and
          // the job transition are one transaction; no delivery pointer uses it.
          const milestone = reviewGoal && note.role === 'assistant' && !reported.length && note.quoteId &&
            note.id === `milestone:${reviewGoal}:${note.quoteId}` && updates.some(j => j.phase === 'queued');
          const { disclosure, ...message } = note;
          const inserted = reserved ?? append(db, message).changes;
          requireThat(inserted || milestone, '答复已变化。', 409);
          if (inserted && note.role === 'assistant' && note.visible !== false && note.id) {
            // The receipt key identifies an immutable result, not just the
            // task. Record the version observed before advancing to a new run.
            for (const r of disclosure?.receipts ?? reported) {
              const owner = observed.find(j => j.id === r.task && j.conversation === r.conversation && j.scope === r.scope);
              if (!owner || r.goal !== note.goal || r.status !== 'completed') continue;
              const quote = disclosure?.quotes?.get(r.task);
              if (quote && !note.text.includes(quote)) continue;
              db.prepare('INSERT INTO assistant_disclosures VALUES (?,?,?,?,?,?,?)')
                .run(r.task, r.conversation, r.run, note.id, disclosure?.goalRevision ?? owner.goalRevision, owner.version, quote ?? null);
            }
          }
          if (note.archiveCount !== undefined) append(db, {
            role: 'notice', visible: false, goal: note.goal, task: note.task,
            text: `已完成并归档 ${note.archiveCount} 个执行会话，历史保留。`,
          });
          for (const r of reported) {
            requireThat(note.role === 'assistant' && note.id && r.goal === note.goal, '汇报来源已变化。', 409);
            db.prepare('INSERT INTO assistant_reports VALUES (?,?,?,?)').run(r.task, r.conversation, r.run, note.id);
          }
        }
        return true;
      });
    },
    // Only execution assignments participate in planning, receipt review and delivery.
    jobs: () => use(false, db => jobs(db).filter(job => !job.discussion)),
    discussionEntries: () => use(false, db => db.prepare(`
      SELECT id, json_extract(body,'$.title') AS title,
             length(json_extract(body,'$.discussion.handedOff')) > 0 AS handedOff
      FROM jobs WHERE json_type(body,'$.discussion')='object'
        AND json_extract(body,'$.archived') IS NOT 1 AND json_extract(body,'$.cancelled') IS NOT 1
      ORDER BY json_extract(body,'$.updated') DESC, rowid DESC
    `).all().map(({id,title,handedOff}) => ({id:String(id), title:String(title), handedOff:!!handedOff}))),
    retirement: () => use(false, db => {
      const count = (table:string) => db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table)
        ? Number(db.prepare(`SELECT count(*) n FROM ${table}`).get()!.n) : 0;
      return { jobs: jobs(db), messages: count('messages'), uploads: count('uploads'), receipts: count('assistant_receipts') };
    }),
    managedJobs: () => use(false, jobs),
    bindings: () =>
      use(false, (db) =>
        db
          .prepare(
            `SELECT json_extract(body,'$.scope') AS scope, conversation, CASE WHEN json_extract(body,'$.archived') IS NOT 1 AND json_extract(body,'$.discussion') IS NULL AND json_array_length(body,'$.requests')>0 THEN 1 ELSE 0 END AS waiting FROM jobs WHERE conversation IS NOT NULL`,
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
    save(job: Job, text?: string, expected?: number, display?: 'alert' | 'status' | 'review') {
      return use(true, (db) => {
        if (expected !== undefined && stamp(db) !== expected) return false;
        if (display === 'review') job.reviewAlert = randomUUID();
        save(db, job);
        // Discussion diagnostics stay in task detail, including uncertain start receipts.
        if (text && !job.discussion) append(db, { text, role: 'notice',
          ...(display === 'review' && {id:job.reviewAlert,reviewRun:job.run}), visible: !!display, confirmation: display === 'status' || undefined, task: job.id, goal: job.goal });
        return true;
      });
    },
  };
}
export type AssistantStore = ReturnType<typeof assistantStore>;

import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';

export type TeamRunScope = { workspaceId: string; projectId: string; taskId: string };
type RunRequest = TeamRunScope & {
  runId: string;
  repositoryId: string;
  baseCommit: string;
  taskRevision: string;
  requestedBy: string;
};
type Status = 'queued' | 'running' | 'recovery_required' | 'completed' | 'failed';
type Run = RunRequest & {
  status: Status;
  attempt: number;
  createdAt: number;
  updatedAt: number;
  candidateCommit: string | null;
  summary: string | null;
};
type Outcome =
  | { status: 'completed'; candidateCommit: string; summary: string }
  | { status: 'failed'; summary: string };
export type TeamRunAttempt = { runId: string; attempt: number };
type Lease = TeamRunAttempt & { token: string };

const columns = `
  run_id AS runId, workspace_id AS workspaceId, project_id AS projectId, task_id AS taskId,
  repository_id AS repositoryId, base_commit AS baseCommit, task_revision AS taskRevision,
  requested_by AS requestedBy,
  status, attempt, created_at AS createdAt, updated_at AS updatedAt,
  candidate_commit AS candidateCommit, summary
`;

const schema = `
  CREATE TABLE IF NOT EXISTS team_runs (
    run_id TEXT PRIMARY KEY NOT NULL,
    workspace_id TEXT NOT NULL,
    project_id TEXT NOT NULL,
    task_id TEXT NOT NULL,
    repository_id TEXT NOT NULL,
    base_commit TEXT NOT NULL,
    task_revision TEXT NOT NULL,
    requested_by TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('queued', 'running', 'recovery_required', 'completed', 'failed')),
    attempt INTEGER NOT NULL DEFAULT 0,
    lease_until INTEGER,
    lease_token TEXT,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    candidate_commit TEXT,
    summary TEXT,
    CHECK ((status = 'running') = (lease_until IS NOT NULL)),
    CHECK ((status = 'running') = (lease_token IS NOT NULL)),
    CHECK ((status = 'completed') = (candidate_commit IS NOT NULL))
  ) STRICT;
  CREATE UNIQUE INDEX IF NOT EXISTS team_runs_active_task
    ON team_runs (workspace_id, task_id)
    WHERE status IN ('queued', 'running', 'recovery_required');
  CREATE INDEX IF NOT EXISTS team_runs_queue
    ON team_runs (status, created_at, run_id);
  CREATE INDEX IF NOT EXISTS team_runs_scope
    ON team_runs (workspace_id, project_id, task_id, created_at);
`;

function requireId(value: string) {
  if (typeof value !== 'string' || !value.trim() || value.length > 200) {
    throw new TypeError('团队执行需要有效的对象标识。');
  }
}

function requireCommit(value: string) {
  if (typeof value !== 'string' || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(value)) {
    throw new TypeError('团队执行需要完整的 Git 提交哈希。');
  }
}

function asRun(row: object | undefined) {
  return row as Run | undefined;
}

/**
 * Server-side persistence. Callers authenticate principals, verify project
 * membership and resolve repository identities before opening this boundary.
 */
export function openTeamRunStore(
  databasePath: string,
  { now = Date.now, leaseMs = 30_000 }: { now?: () => number; leaseMs?: number } = {},
) {
  if (!Number.isInteger(leaseMs) || leaseMs <= 0 || leaseMs > 2 ** 31 - 1) {
    throw new RangeError('执行租约时长必须是系统定时器支持的正整数。');
  }

  const db = new DatabaseSync(databasePath);
  try {
    db.exec('PRAGMA busy_timeout = 5000;');
    db.exec(schema);
    db.function('team_clock', now);
  } catch (error) {
    db.close();
    throw error;
  }

  return {
    close: () => db.close(),

    enqueue(request: RunRequest) {
      const { runId, workspaceId, projectId, taskId, repositoryId, baseCommit, taskRevision, requestedBy } = request;
      for (const id of [runId, workspaceId, projectId, taskId, repositoryId, taskRevision, requestedBy]) requireId(id);
      requireCommit(baseCommit);
      const time = now();
      const inserted = asRun(db.prepare(`
        INSERT INTO team_runs (
          run_id, workspace_id, project_id, task_id, repository_id, base_commit, task_revision,
          requested_by, status, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'queued', ?, ?)
        ON CONFLICT DO NOTHING
        RETURNING ${columns}
      `).get(runId, workspaceId, projectId, taskId, repositoryId, baseCommit, taskRevision, requestedBy, time, time));
      if (inserted) return { status: 'accepted' as const, run: inserted };

      const existing = asRun(db.prepare(`
        SELECT ${columns} FROM team_runs
        WHERE run_id = ? AND workspace_id = ? AND project_id = ? AND task_id = ?
          AND repository_id = ? AND base_commit = ? AND task_revision = ? AND requested_by = ?
      `).get(runId, workspaceId, projectId, taskId, repositoryId, baseCommit, taskRevision, requestedBy));
      return existing ? { status: 'accepted' as const, run: existing } : { status: 'conflict' as const };
    },

    read(scope: TeamRunScope, runId: string) {
      return asRun(db.prepare(`
        SELECT ${columns} FROM team_runs
        WHERE workspace_id = ? AND project_id = ? AND task_id = ? AND run_id = ?
      `).get(scope.workspaceId, scope.projectId, scope.taskId, runId));
    },

    readLatest(scope: TeamRunScope) {
      return asRun(db.prepare(`
        SELECT ${columns} FROM team_runs
        WHERE workspace_id = ? AND project_id = ? AND task_id = ?
        ORDER BY created_at DESC, rowid DESC LIMIT 1
      `).get(scope.workspaceId, scope.projectId, scope.taskId));
    },

    claimNext(scope: Pick<TeamRunScope, 'workspaceId' | 'projectId'>) {
      const token = randomUUID();
      const run = asRun(db.prepare(`
        WITH clock AS MATERIALIZED (SELECT team_clock() AS time)
        UPDATE team_runs SET status = 'running', attempt = attempt + 1,
          lease_until = (SELECT time FROM clock) + ?, lease_token = ?, updated_at = (SELECT time FROM clock)
        WHERE run_id = (
          SELECT run_id FROM team_runs
          WHERE workspace_id = ? AND project_id = ? AND status = 'queued'
          ORDER BY created_at, run_id LIMIT 1
        ) AND status = 'queued'
        RETURNING ${columns}
      `).get(leaseMs, token, scope.workspaceId, scope.projectId));
      return run && { run, lease: { runId: run.runId, attempt: run.attempt, token }, leaseMs };
    },

    renew({ runId, attempt, token }: Lease) {
      return db.prepare(`
        WITH clock AS MATERIALIZED (SELECT team_clock() AS time)
        UPDATE team_runs SET lease_until = (SELECT time FROM clock) + ?, updated_at = (SELECT time FROM clock)
        WHERE run_id = ? AND attempt = ? AND lease_token = ? AND status = 'running'
          AND lease_until > (SELECT time FROM clock)
      `).run(leaseMs, runId, attempt, token).changes === 1;
    },

    finish({ runId, attempt, token }: Lease, outcome: Outcome) {
      if (outcome.status === 'completed') requireCommit(outcome.candidateCommit);
      else if (outcome.status !== 'failed') throw new TypeError('执行结果必须是已完成或已失败。');
      if (typeof outcome.summary !== 'string' || !outcome.summary.trim() || outcome.summary.length > 8_000) {
        throw new TypeError('执行结果需要长度在 1 到 8000 字符之间的摘要。');
      }
      return asRun(db.prepare(`
        WITH clock AS MATERIALIZED (SELECT team_clock() AS time)
        UPDATE team_runs
        SET status = ?, candidate_commit = ?, summary = ?, lease_until = NULL, lease_token = NULL,
          updated_at = (SELECT time FROM clock)
        WHERE run_id = ? AND attempt = ? AND lease_token = ? AND status = 'running'
          AND lease_until > (SELECT time FROM clock)
        RETURNING ${columns}
      `).get(outcome.status, outcome.status === 'completed' ? outcome.candidateCommit : null,
        outcome.summary, runId, attempt, token));
    },

    observeExpired() {
      const time = now();
      return db.prepare(`
        UPDATE team_runs SET status = 'recovery_required', lease_until = NULL, lease_token = NULL, updated_at = ?
        WHERE status = 'running' AND lease_until <= ?
      `).run(time, time).changes;
    },

    retry(scope: TeamRunScope, { runId, attempt }: TeamRunAttempt) {
      return asRun(db.prepare(`
        UPDATE team_runs SET status = 'queued', updated_at = ?
        WHERE workspace_id = ? AND project_id = ? AND task_id = ? AND run_id = ?
          AND attempt = ? AND status = 'recovery_required'
        RETURNING ${columns}
      `).get(now(), scope.workspaceId, scope.projectId, scope.taskId, runId, attempt));
    },
  };
}

import { createHash, randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { Answer } from '../domain/assistant-answer.ts';
import type { Event, Job, Selection } from '../domain/assistant.ts';

export const RELEASE_NOTICE_TIMEOUT_MS = 180_000;
export const RELEASE_NOTICE_LEASE_MS = 60_000;
export const RELEASE_NOTICE_RETRY_MS = 30_000;
export const RELEASE_NOTICE_MAX_ATTEMPTS = 3;

export type ReleaseNoticeOutcome = 'complete' | 'keep' | 'gap' | 'retry' | 'acceptance' | 'decision';

export type ReleaseNoticeInclusion = 'included' | 'partial' | 'excluded' | 'unknown';

export type ReleaseNoticePublication = {
  identity: string;
  tag: string;
  version: string;
  method: string;
  publishedAt: string;
  platforms?: string[];
};

export type ReleaseNoticeEntry = {
  goalId: string;
  title: string;
  scope: string;
  outcome: ReleaseNoticeOutcome;
  goalStatus: 'active' | 'completed';
  delivery?: 'ready' | 'keep' | 'idle';
  attention?: 'acceptance' | 'decision';
  inclusion?: ReleaseNoticeInclusion;
  inclusionMissing?: string[];
  actionRequired?: boolean;
  summary: string;
  gap?: string;
  evidenceKey?: string;
  immediateNotified: boolean;
  sessionOutcome?: 'pending' | 'archived' | 'issue';
  sessionIssue?: string;
  checkedAt: number;
  revision: number;
  assistant: Selection;
};

export type ReleaseNoticeBatch = {
  key: string;
  scope: string;
  publication: ReleaseNoticePublication;
  createdAt: number;
  updatedAt: number;
  deadlineAt: number;
  expectedGoals: string[];
  entries: Record<string, ReleaseNoticeEntry>;
  reported: Record<string, { signature: string; title: string }>;
  reportedPending?: string[];
  rounds: number;
  attempts: number;
  retryAt?: number;
  claim?: { id: string; at: number };
};

export type ReleaseNoticeClaim = {
  batchKey: string;
  claimId: string;
  scope: string;
  publication: ReleaseNoticePublication;
  round: number;
  attempts: number;
  timedOut: boolean;
  entries: ReleaseNoticeEntry[];
  pendingGoals: { goalId: string; title: string }[];
  alreadyReportedTitles: string[];
  assistant: Selection;
  signatures: Record<string, string>;
};

export function ensureReleaseNoticeTable(db: DatabaseSync) {
  db.exec('CREATE TABLE IF NOT EXISTS pending_release_notices(batch_key TEXT PRIMARY KEY,body TEXT NOT NULL)');
}

export function hasPendingReleaseNotices(db: DatabaseSync): boolean {
  if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='pending_release_notices'").get()) {
    return false;
  }
  return !!db.prepare('SELECT 1 FROM pending_release_notices LIMIT 1').get();
}

export function releaseNoticeKey(scope: string, identity: string) {
  return `${scope}:${identity}`;
}

export function entrySignature(entry: ReleaseNoticeEntry) {
  const retryByEvidence = entry.outcome === 'retry' && !!entry.evidenceKey;
  return createHash('sha256')
    .update(
      JSON.stringify([
        entry.outcome,
        entry.goalStatus,
        entry.delivery ?? null,
        entry.attention ?? null,
        entry.inclusion ?? null,
        entry.actionRequired ?? null,
        retryByEvidence ? entry.evidenceKey : entry.summary,
        retryByEvidence ? null : (entry.gap ?? null),
        entry.immediateNotified,
        entry.sessionOutcome === 'issue' ? 'issue' : null,
        entry.sessionIssue ?? null,
      ]),
    )
    .digest('hex');
}

function readBatch(db: DatabaseSync, key: string): ReleaseNoticeBatch | undefined {
  const row = db.prepare('SELECT body FROM pending_release_notices WHERE batch_key=?').get(key);
  return row ? (JSON.parse(String(row.body)) as ReleaseNoticeBatch) : undefined;
}

function writeBatch(db: DatabaseSync, batch: ReleaseNoticeBatch) {
  db.prepare('INSERT INTO pending_release_notices(batch_key,body) VALUES(?,?) ON CONFLICT(batch_key) DO UPDATE SET body=excluded.body')
    .run(batch.key, JSON.stringify(batch));
}

function isJobEligibleForRelease(job: Job, scope: string) {
  return (
    !job.discussion &&
    !job.archived &&
    !job.cancelled &&
    !job.replacedBy &&
    !job.paused &&
    !job.stopping &&
    !job.cleanup &&
    !job.lifecycle &&
    !job.requests.length &&
    job.scope === scope &&
    job.delivery === 'ready' &&
    job.closeout === 'recorded' &&
    job.phase === 'delivered'
  );
}

function goalHasPendingArchive(goalId: string, jobs: Job[]) {
  return jobs.some(
    (j) =>
      j.goal === goalId &&
      !j.discussion &&
      !j.archived &&
      !j.cancelled &&
      !j.replacedBy &&
      !j.paused &&
      !j.stopping &&
      !j.cleanup &&
      j.archiveAfterDelivery === true &&
      j.delivery === 'idle',
  );
}

function isUnreported(batch: ReleaseNoticeBatch, entry: ReleaseNoticeEntry) {
  const prior = batch.reported[entry.goalId];
  return !prior || prior.signature !== entrySignature(entry);
}

export function recordReleaseNotice(
  db: DatabaseSync,
  publication: ReleaseNoticePublication,
  entry: ReleaseNoticeEntry,
  allJobs: Job[],
  now = Date.now(),
) {
  ensureReleaseNoticeTable(db);
  const key = releaseNoticeKey(entry.scope, publication.identity);
  const existing = readBatch(db, key);
  const batch: ReleaseNoticeBatch = existing ?? {
    key,
    scope: entry.scope,
    publication,
    createdAt: now,
    updatedAt: now,
    deadlineAt: now + RELEASE_NOTICE_TIMEOUT_MS,
    expectedGoals: [],
    entries: {},
    reported: {},
    rounds: 0,
    attempts: 0,
  };
  const expected = new Set(batch.expectedGoals);
  expected.add(entry.goalId);
  for (const job of allJobs) {
    if (isJobEligibleForRelease(job, entry.scope)) expected.add(job.goal);
  }
  batch.expectedGoals = [...expected];
  batch.entries[entry.goalId] = entry;
  batch.updatedAt = now;
  writeBatch(db, batch);
  return key;
}

export function recordReleaseSession(
  db: DatabaseSync,
  goalId: string,
  outcome: 'archived' | 'issue',
  issue: string | undefined,
  now = Date.now(),
): boolean {
  ensureReleaseNoticeTable(db);
  const rows = db.prepare('SELECT body FROM pending_release_notices').all();
  let matched = false;
  for (const row of rows) {
    const batch = JSON.parse(String(row.body)) as ReleaseNoticeBatch;
    const entry = batch.entries[goalId];
    if (!entry) continue;
    if (outcome === 'archived') {
      if (entry.sessionOutcome !== 'pending' && entry.sessionOutcome !== 'issue') continue;
      entry.sessionOutcome = 'archived';
      entry.sessionIssue = undefined;
      batch.updatedAt = now;
      if (batch.reported[goalId]) {
        batch.reported[goalId] = { signature: entrySignature(entry), title: entry.title };
      }
      writeBatch(db, batch);
      matched = true;
    } else {
      entry.sessionOutcome = 'issue';
      entry.sessionIssue = issue?.slice(0, 1000);
      batch.updatedAt = now;
      writeBatch(db, batch);
      matched = true;
    }
  }
  return matched;
}

export function claimReadyReleaseNotice(
  db: DatabaseSync,
  allJobs: Job[],
  now: number,
  isGoalActiveReady: (goalId: string, scope: string, publicationIdentity: string) => boolean,
  getGoalTitle: (goalId: string) => string,
): ReleaseNoticeClaim | undefined {
  ensureReleaseNoticeTable(db);
  const rows = db.prepare('SELECT body FROM pending_release_notices ORDER BY rowid').all();
  for (const row of rows) {
    const batch = JSON.parse(String(row.body)) as ReleaseNoticeBatch;
    if (batch.claim && now - batch.claim.at < RELEASE_NOTICE_LEASE_MS) continue;
    if (batch.retryAt && now < batch.retryAt) continue;

    const entriesList = Object.values(batch.entries);
    const unreported = entriesList.filter((entry) => isUnreported(batch, entry));
    const pendingGoalIds = batch.expectedGoals.filter(
      (goalId) =>
        !batch.entries[goalId] &&
        allJobs.some((j) => j.goal === goalId && isJobEligibleForRelease(j, batch.scope)) &&
        isGoalActiveReady(goalId, batch.scope, batch.publication.identity),
    );
    const stillArchiving = entriesList.some(
      (entry) => entry.sessionOutcome === 'pending' && goalHasPendingArchive(entry.goalId, allJobs),
    );
    const timedOut = now >= batch.deadlineAt;
    const settled = pendingGoalIds.length === 0 && !stillArchiving;
    if (!settled && !timedOut) continue;

    if (!unreported.length) {
      if (!pendingGoalIds.length) {
        db.prepare('DELETE FROM pending_release_notices WHERE batch_key=?').run(batch.key);
        continue;
      }
      // After a timeout flush has already reported all known results (or once
      // an all-pending timeout notice has already listed these goals), stay
      // silent until a genuinely new result arrives or pending goals clear.
      const reportedPending = new Set(batch.reportedPending ?? []);
      const hasNewPending =
        timedOut &&
        Object.keys(batch.reported).length === 0 &&
        pendingGoalIds.some((goalId) => !reportedPending.has(goalId));
      if (!hasNewPending) continue;
    }
    // Single or all goals already sent immediate user-facing alerts and have no
    // additional session archival issues or unreported goals to summarize.
    if (
      unreported.length > 0 &&
      pendingGoalIds.length === 0 &&
      unreported.every((entry) => entry.immediateNotified && entry.sessionOutcome !== 'issue')
    ) {
      db.prepare('DELETE FROM pending_release_notices WHERE batch_key=?').run(batch.key);
      continue;
    }

    const assistant = unreported[0]?.assistant ?? entriesList[0]?.assistant;
    if (!assistant) {
      db.prepare('DELETE FROM pending_release_notices WHERE batch_key=?').run(batch.key);
      continue;
    }
    const claimId = randomUUID();
    batch.claim = { id: claimId, at: now };
    writeBatch(db, batch);
    const signatures = Object.fromEntries(unreported.map((entry) => [entry.goalId, entrySignature(entry)]));
    return {
      batchKey: batch.key,
      claimId,
      scope: batch.scope,
      publication: batch.publication,
      round: batch.rounds + 1,
      attempts: batch.attempts,
      timedOut: !settled && timedOut,
      entries: unreported,
      pendingGoals: pendingGoalIds.map((goalId) => ({ goalId, title: getGoalTitle(goalId) })),
      alreadyReportedTitles: Object.values(batch.reported).map((item) => item.title),
      assistant,
      signatures,
    };
  }
}

export function commitReleaseNotice(
  db: DatabaseSync,
  claim: ReleaseNoticeClaim,
  message: Answer | { role: 'notice'; text: string; informational?: boolean },
  append: (db: DatabaseSync, event: Partial<Event> & { text: string }) => {changes:number|bigint},
  allJobs: Job[],
  isGoalActiveReady: (goalId: string, scope: string, publicationIdentity: string) => boolean,
): boolean {
  ensureReleaseNoticeTable(db);
  const batch = readBatch(db, claim.batchKey);
  if (!batch || batch.claim?.id !== claim.claimId) return false;
  if (!claim.entries.length && claim.pendingGoals.length && Object.keys(batch.reported).length > 0) {
    batch.claim = undefined;
    writeBatch(db, batch);
    return false;
  }
  const id = `release-notice:${createHash('sha256').update(claim.batchKey).digest('hex').slice(0, 16)}:${claim.claimId}`;
  const singleGoal =
    claim.entries.length === 1 && claim.pendingGoals.length === 0 && claim.alreadyReportedTitles.length === 0
      ? claim.entries[0]!.goalId
      : undefined;
  const result = append(db, {
    ...message,
    id,
    visible: true,
    goal: singleGoal,
    scopes: [claim.scope],
  });
  // The store runs this under BEGIN IMMEDIATE. Never advance a batch after
  // an ignored INSERT. Throwing rolls back every effect of this settlement.
  if (Number(result.changes)!==1)
    throw new Error('发版汇总写入未确认。');
  for (const entry of claim.entries) {
    batch.reported[entry.goalId] = {
      signature: claim.signatures[entry.goalId]!,
      title: entry.title,
    };
  }
  if (claim.timedOut && claim.pendingGoals.length) {
    const merged = new Set(batch.reportedPending ?? []);
    for (const pending of claim.pendingGoals) merged.add(pending.goalId);
    batch.reportedPending = [...merged];
  }
  batch.claim = undefined;
  batch.rounds += 1;
  batch.attempts = 0;
  batch.retryAt = undefined;

  const remainingEntries = Object.values(batch.entries).filter((entry) => isUnreported(batch, entry));
  const remainingPending = batch.expectedGoals.filter(
    (goalId) =>
      !batch.entries[goalId] &&
      allJobs.some((j) => j.goal === goalId && isJobEligibleForRelease(j, batch.scope)) &&
      isGoalActiveReady(goalId, batch.scope, batch.publication.identity),
  );
  if (!remainingEntries.length && !remainingPending.length) {
    db.prepare('DELETE FROM pending_release_notices WHERE batch_key=?').run(batch.key);
  } else {
    writeBatch(db, batch);
  }
  return true;
}

export function failReleaseNotice(
  db: DatabaseSync,
  batchKey: string,
  claimId: string,
  now: number,
  abortOnly: boolean,
): boolean {
  ensureReleaseNoticeTable(db);
  const batch = readBatch(db, batchKey);
  if (!batch || batch.claim?.id !== claimId) return false;
  batch.claim = undefined;
  if (!abortOnly) {
    batch.attempts += 1;
    batch.retryAt = now + RELEASE_NOTICE_RETRY_MS;
  }
  writeBatch(db, batch);
  return true;
}

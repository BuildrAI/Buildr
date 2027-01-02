import assert from 'node:assert/strict';
import test from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import type { Event, Job, Selection } from '../../src/modules/workbench/domain/assistant.ts';
import {
  RELEASE_NOTICE_LEASE_MS,
  RELEASE_NOTICE_TIMEOUT_MS,
  claimReadyReleaseNotice,
  commitReleaseNotice,
  ensureReleaseNoticeTable,
  failReleaseNotice,
  hasPendingReleaseNotices,
  recordReleaseNotice,
  recordReleaseSession,
  type ReleaseNoticeEntry,
  type ReleaseNoticePublication,
} from '../../src/modules/workbench/persistence/release-notice-batch.ts';
import {
  flushReleaseNotices,
  formatImmediateReleaseNotice,
  formatReleaseFallback,
  parseReleaseSummary,
  releaseSummaryPayload,
} from '../../src/modules/workbench/application/release-notice-summary.ts';

const assistant: Selection = { model: 'm', identity: 'id' };
const publication: ReleaseNoticePublication = {
  identity: 'pub-hash-1',
  tag: 'v0.1.4',
  version: '0.1.4',
  method: 'GitHub Pre-release',
  publishedAt: '2027-01-02T00:00:00.000Z',
  platforms: ['darwin-arm64', 'win32-x64'],
};

function makeJob(overrides: Partial<Job>): Job {
  return {
    id: overrides.id ?? 'job-1',
    version: 1,
    title: 'task',
    goal: overrides.goal ?? 'goal-a',
    scope: 'scope-1',
    sources: [],
    selection: assistant,
    assistant,
    review: false,
    request: 'req-1',
    prompt: 'p',
    phase: 'delivered',
    goalRevision: 1,
    requests: [],
    links: [],
    attempts: 0,
    closings: 0,
    failures: 0,
    updated: 1,
    lastSequence: 0,
    closeout: 'recorded',
    delivery: 'ready',
    ...overrides,
  };
}

function makeEntry(overrides: Partial<ReleaseNoticeEntry>): ReleaseNoticeEntry {
  return {
    goalId: 'goal-a',
    title: '目标A',
    scope: 'scope-1',
    outcome: 'complete',
    goalStatus: 'completed',
    delivery: 'idle',
    summary: '已核实上线',
    immediateNotified: false,
    sessionOutcome: 'pending',
    checkedAt: 1000,
    revision: 2,
    assistant,
    ...overrides,
  };
}

function setupDb() {
  const db = new DatabaseSync(':memory:');
  ensureReleaseNoticeTable(db);
  const messages: (Partial<Event> & { text: string })[] = [];
  const append = (_db: DatabaseSync, event: Partial<Event> & { text: string }) => {
    messages.push(event);
    return { changes: 1 };
  };
  return { db, messages, append };
}

test('相同发布重新建批使用不同投递 ID，忽略的写入不能确认成功', () => {
  const {db,messages,append}=setupDb();
  try {
    for (const goal of ['a','b']) {
      const jobs = [makeJob({goal,delivery:'idle'})];
      recordReleaseNotice(db,publication,makeEntry({goalId:goal,sessionOutcome:undefined}),jobs,1000);
      const claim=claimReadyReleaseNotice(db,jobs,2000,()=>false,()=>goal)!;
      assert.ok(claim);
      const body={role:'notice' as const,text:goal};
      assert.throws(()=>commitReleaseNotice(db,claim,body,()=>({changes:0}),jobs,()=>false),/写入未确认/);
      assert.ok(commitReleaseNotice(db,claim,body,append,jobs,()=>false));
      assert.equal(commitReleaseNotice(db,claim,body,append,jobs,()=>false),false);
    }
    assert.equal(new Set(messages.map(m=>m.id)).size,2);
  } finally { db.close(); }
});

test('发版通知批次：等待全部预计目标及会话归档后合并发送一次', () => {
  const { db, messages, append } = setupDb();
  try {
    const jobA = makeJob({ id: 'ja', goal: 'goal-a', delivery: 'idle', archiveAfterDelivery: true });
    const jobB = makeJob({ id: 'jb', goal: 'goal-b', delivery: 'ready' });
    const jobs = [jobA, jobB];
    const titles: Record<string, string> = { 'goal-a': '目标A', 'goal-b': '目标B' };

    recordReleaseNotice(db, publication, makeEntry({ goalId: 'goal-a', title: '目标A' }), jobs, 1000);
    assert.equal(hasPendingReleaseNotices(db), true);
    assert.equal(claimReadyReleaseNotice(db, jobs, 2000, () => true, (id) => titles[id]!), undefined);

    recordReleaseNotice(
      db,
      publication,
      makeEntry({
        goalId: 'goal-b',
        title: '目标B',
        outcome: 'gap',
        goalStatus: 'active',
        delivery: 'ready',
        gap: '未包含提交 abc',
        sessionOutcome: undefined,
      }),
      jobs,
      3000,
    );
    // Goal A's sessionOnly archive is still pending.
    assert.equal(claimReadyReleaseNotice(db, jobs, 4000, () => true, (id) => titles[id]!), undefined);

    // Goal A session finishes archiving silently.
    assert.equal(recordReleaseSession(db, 'goal-a', 'archived', undefined, 5000), true);
    jobA.archiveAfterDelivery = false;

    const claim = claimReadyReleaseNotice(db, jobs, 6000, () => true, (id) => titles[id]!);
    assert.ok(claim);
    assert.equal(claim.timedOut, false);
    assert.deepEqual(claim.entries.map((e) => e.goalId), ['goal-a', 'goal-b']);
    assert.deepEqual(claim.pendingGoals, []);

    assert.equal(commitReleaseNotice(db, claim, { role: 'notice', text: '统一汇总内容' }, append, jobs, () => true), true);
    assert.equal(messages.length, 1);
    assert.equal(messages[0]!.role, 'notice');
    assert.equal(messages[0]!.visible, true);
    assert.equal(messages[0]!.goal, undefined);
    assert.equal(hasPendingReleaseNotices(db), false);
  } finally {
    db.close();
  }
});

test('发版通知批次：超时先发并保留已汇报记录，后续不重复播报', () => {
  const { db, messages, append } = setupDb();
  try {
    const jobA = makeJob({ id: 'ja', goal: 'goal-a', delivery: 'idle', archiveAfterDelivery: false });
    const jobB = makeJob({ id: 'jb', goal: 'goal-b', delivery: 'ready' });
    const jobs = [jobA, jobB];
    const titles: Record<string, string> = { 'goal-a': '目标A', 'goal-b': '目标B' };

    recordReleaseNotice(
      db,
      publication,
      makeEntry({ goalId: 'goal-a', title: '目标A', sessionOutcome: 'archived' }),
      jobs,
      1000,
    );
    assert.equal(claimReadyReleaseNotice(db, jobs, 1000 + RELEASE_NOTICE_TIMEOUT_MS - 1, () => true, (id) => titles[id]!), undefined);

    const first = claimReadyReleaseNotice(db, jobs, 1000 + RELEASE_NOTICE_TIMEOUT_MS, () => true, (id) => titles[id]!);
    assert.ok(first);
    assert.equal(first.timedOut, true);
    assert.deepEqual(first.entries.map((e) => e.goalId), ['goal-a']);
    assert.deepEqual(first.pendingGoals, [{ goalId: 'goal-b', title: '目标B' }]);
    assert.equal(commitReleaseNotice(db, first, { role: 'notice', text: '先发 A，B 仍在核查' }, append, jobs, () => true), true);

    // No new results after timeout flush: repeated ticks must stay silent (no spam).
    assert.equal(
      claimReadyReleaseNotice(db, jobs, 1000 + RELEASE_NOTICE_TIMEOUT_MS + 1000, () => true, (id) => titles[id]!),
      undefined,
    );
    assert.equal(
      claimReadyReleaseNotice(db, jobs, 1000 + RELEASE_NOTICE_TIMEOUT_MS + 120_000, () => true, (id) => titles[id]!),
      undefined,
    );
    assert.equal(messages.length, 1);

    // Goal B finishes later; Goal A must not be repeated.
    jobB.delivery = 'keep';
    recordReleaseNotice(
      db,
      publication,
      makeEntry({ goalId: 'goal-b', title: '目标B', outcome: 'keep', delivery: 'keep', sessionOutcome: undefined }),
      jobs,
      1000 + RELEASE_NOTICE_TIMEOUT_MS + 5000,
    );
    const second = claimReadyReleaseNotice(db, jobs, 1000 + RELEASE_NOTICE_TIMEOUT_MS + 6000, () => true, (id) => titles[id]!);
    assert.ok(second);
    assert.deepEqual(second.entries.map((e) => e.goalId), ['goal-b']);
    assert.deepEqual(second.alreadyReportedTitles, ['目标A']);
    assert.deepEqual(second.pendingGoals, []);
    assert.equal(commitReleaseNotice(db, second, { role: 'notice', text: '补报 B' }, append, jobs, () => true), true);
    assert.equal(messages.length, 2);
    assert.equal(hasPendingReleaseNotices(db), false);
  } finally {
    db.close();
  }
});

test('发版通知批次：超时先发后若剩余目标已即时提醒且无会话异常则静默关闭', () => {
  const { db, messages, append } = setupDb();
  try {
    const jobA = makeJob({ id: 'ja', goal: 'goal-a', delivery: 'idle', archiveAfterDelivery: false });
    const jobB = makeJob({ id: 'jb', goal: 'goal-b', delivery: 'ready' });
    const jobs = [jobA, jobB];
    const titles: Record<string, string> = { 'goal-a': '目标A', 'goal-b': '目标B' };

    recordReleaseNotice(
      db,
      publication,
      makeEntry({ goalId: 'goal-a', title: '目标A', sessionOutcome: 'archived' }),
      jobs,
      1000,
    );
    const first = claimReadyReleaseNotice(db, jobs, 1000 + RELEASE_NOTICE_TIMEOUT_MS, () => true, (id) => titles[id]!);
    assert.ok(first);
    assert.equal(commitReleaseNotice(db, first, { role: 'notice', text: '先发 A，B 仍在核查' }, append, jobs, () => true), true);

    recordReleaseNotice(
      db,
      publication,
      makeEntry({
        goalId: 'goal-b',
        title: '目标B',
        outcome: 'gap',
        goalStatus: 'active',
        delivery: 'ready',
        gap: '提交未纳入发布',
        immediateNotified: true,
        sessionOutcome: undefined,
      }),
      jobs,
      1000 + RELEASE_NOTICE_TIMEOUT_MS + 5000,
    );
    assert.equal(
      claimReadyReleaseNotice(db, jobs, 1000 + RELEASE_NOTICE_TIMEOUT_MS + 6000, () => true, (id) => titles[id]!),
      undefined,
    );
    assert.equal(messages.length, 1);
    assert.equal(hasPendingReleaseNotices(db), false);
  } finally {
    db.close();
  }
});

test('发版通知批次：仅含已即时提醒目标且无异常时静默关闭不重复发送', () => {
  const { db } = setupDb();
  try {
    const jobA = makeJob({ id: 'ja', goal: 'goal-a', delivery: undefined });
    recordReleaseNotice(
      db,
      publication,
      makeEntry({
        goalId: 'goal-a',
        title: '目标A',
        outcome: 'decision',
        goalStatus: 'active',
        delivery: undefined,
        attention: 'decision',
        immediateNotified: true,
        sessionOutcome: undefined,
      }),
      [jobA],
      1000,
    );
    assert.equal(claimReadyReleaseNotice(db, [jobA], 2000, () => false, () => '目标A'), undefined);
    assert.equal(hasPendingReleaseNotices(db), false);
  } finally {
    db.close();
  }
});

test('发版通知批次：租约防止并发领取，abort 释放租约不耗次数', () => {
  const { db } = setupDb();
  try {
    const jobA = makeJob({ id: 'ja', goal: 'goal-a', delivery: 'idle', archiveAfterDelivery: false });
    recordReleaseNotice(db, publication, makeEntry({ goalId: 'goal-a', sessionOutcome: 'archived' }), [jobA], 1000);

    const claim = claimReadyReleaseNotice(db, [jobA], 2000, () => false, () => '目标A');
    assert.ok(claim);
    assert.equal(claimReadyReleaseNotice(db, [jobA], 2000 + RELEASE_NOTICE_LEASE_MS - 1, () => false, () => '目标A'), undefined);

    assert.equal(failReleaseNotice(db, claim.batchKey, claim.claimId, 3000, true), true);
    const retried = claimReadyReleaseNotice(db, [jobA], 3001, () => false, () => '目标A');
    assert.ok(retried);
    assert.equal(retried.attempts, 0);

    assert.equal(failReleaseNotice(db, retried.batchKey, retried.claimId, 4000, false), true);
    assert.equal(claimReadyReleaseNotice(db, [jobA], 5000, () => false, () => '目标A'), undefined);
    const afterBackoff = claimReadyReleaseNotice(db, [jobA], 4000 + 30_000, () => false, () => '目标A');
    assert.ok(afterBackoff);
    assert.equal(afterBackoff.attempts, 1);
  } finally {
    db.close();
  }
});

test('发版通知批次：会话归档异常区分于开放批次与已结束批次', () => {
  const { db, messages, append } = setupDb();
  try {
    const jobA = makeJob({ id: 'ja', goal: 'goal-a', delivery: 'idle', archiveAfterDelivery: true });
    recordReleaseNotice(db, publication, makeEntry({ goalId: 'goal-a', sessionOutcome: 'pending' }), [jobA], 1000);
    assert.equal(recordReleaseSession(db, 'goal-a', 'issue', '会话仍被占用', 2000), true);

    const claim = claimReadyReleaseNotice(db, [jobA], 2100, () => false, () => '目标A');
    assert.ok(claim);
    const payload = releaseSummaryPayload(claim);
    assert.equal(payload.entries[0]!.goalStatus, 'completed');
    assert.equal(payload.entries[0]!.sessionOutcome, 'issue');
    assert.equal(payload.entries[0]!.sessionIssue, '会话仍被占用');
    assert.equal(payload.pendingDeliveryGoals, undefined);
    assert.match(formatReleaseFallback(claim), /「目标A」已完成.*后续会话归档未完成：会话仍被占用/);

    assert.equal(commitReleaseNotice(db, claim, { role: 'notice', text: 'A 已发布，关联会话暂未归档' }, append, [jobA], () => false), true);
    assert.equal(messages.length, 1);
    assert.equal(recordReleaseSession(db, 'goal-a', 'issue', '再次失败', 3000), false);
  } finally {
    db.close();
  }
});

test('发版总结载荷：显式列出仍待交付目标并在兜底文案区分已即时提醒', () => {
  const { db } = setupDb();
  try {
    const jobA = makeJob({ id: 'ja', goal: 'goal-a', delivery: 'idle', archiveAfterDelivery: false });
    const jobB = makeJob({ id: 'jb', goal: 'goal-b', delivery: 'ready' });
    const jobC = makeJob({ id: 'jc', goal: 'goal-c', delivery: 'ready' });
    const jobs = [jobA, jobB, jobC];
    recordReleaseNotice(db, publication, makeEntry({ goalId: 'goal-a', title: '目标A', sessionOutcome: 'archived' }), jobs, 1000);
    recordReleaseNotice(
      db,
      publication,
      makeEntry({
        goalId: 'goal-b',
        title: '目标B',
        outcome: 'gap',
        goalStatus: 'active',
        delivery: 'ready',
        gap: '提交未纳入发布',
        immediateNotified: true,
        sessionOutcome: undefined,
      }),
      jobs,
      1100,
    );
    recordReleaseNotice(
      db,
      publication,
      makeEntry({
        goalId: 'goal-c',
        title: '目标C',
        outcome: 'retry',
        goalStatus: 'active',
        delivery: 'ready',
        gap: '待补验升级证据',
        immediateNotified: false,
        sessionOutcome: undefined,
      }),
      jobs,
      1200,
    );
    const claim = claimReadyReleaseNotice(db, jobs, 1300, () => false, (id) => id);
    assert.ok(claim);
    const payload = releaseSummaryPayload(claim);
    assert.deepEqual(payload.pendingDeliveryGoals, ['目标B', '目标C']);
    const fallback = formatReleaseFallback(claim);
    assert.equal(payload.newActionRequired, false);
    assert.deepEqual(payload.alreadyNotifiedTitles, ['目标B']);
    const bPayload = payload.entries.find((e) => e.title === '目标B')!;
    assert.equal(bPayload.immediateNotified, true);
    assert.equal(bPayload.summary, undefined);
    assert.equal(bPayload.gap, undefined);
    assert.equal(bPayload.inclusionMissing, undefined);
    const cPayload = payload.entries.find((e) => e.title === '目标C')!;
    assert.equal(cPayload.gap, '待补验升级证据');
    assert.match(fallback, /「目标B」仍待交付（已即时提醒，不重复展开）/);
    assert.doesNotMatch(fallback, /提交未纳入发布/);
    assert.match(fallback, /「目标C」仍待交付：待补验升级证据/);
  } finally {
    db.close();
  }
});

test('发版总结载荷与即时反馈：区分未纳入、已纳入待核对与未知，明确是否需要用户操作', () => {
  const { db } = setupDb();
  try {
    const jobA = makeJob({ id: 'ja', goal: 'goal-a', delivery: 'ready' });
    const jobB = makeJob({ id: 'jb', goal: 'goal-b', delivery: 'ready' });
    const jobC = makeJob({ id: 'jc', goal: 'goal-c', delivery: 'ready' });
    const jobs = [jobA, jobB, jobC];
    recordReleaseNotice(
      db,
      publication,
      makeEntry({
        goalId: 'goal-a',
        title: '目标A',
        outcome: 'gap',
        goalStatus: 'active',
        delivery: 'ready',
        inclusion: 'excluded',
        inclusionMissing: ['未包含 task-a abcdef123456'],
        actionRequired: false,
        gap: '未包含 task-a abcdef123456',
        immediateNotified: true,
        sessionOutcome: undefined,
      }),
      jobs,
      1000,
    );
    recordReleaseNotice(
      db,
      publication,
      makeEntry({
        goalId: 'goal-b',
        title: '目标B',
        outcome: 'retry',
        goalStatus: 'active',
        delivery: 'ready',
        inclusion: 'included',
        actionRequired: false,
        gap: '缺升级验收回执',
        immediateNotified: false,
        sessionOutcome: undefined,
      }),
      jobs,
      1100,
    );
    recordReleaseNotice(
      db,
      publication,
      makeEntry({
        goalId: 'goal-c',
        title: '目标C',
        outcome: 'retry',
        goalStatus: 'active',
        delivery: 'ready',
        inclusion: 'unknown',
        actionRequired: false,
        gap: '任务提交证据不足',
        immediateNotified: false,
        sessionOutcome: undefined,
      }),
      jobs,
      1200,
    );
    const claim = claimReadyReleaseNotice(db, jobs, 1300, () => false, (id) => id);
    assert.ok(claim);
    const payload = releaseSummaryPayload(claim);
    assert.equal(payload.actionRequired, false);
    assert.equal(payload.newActionRequired, false);
    assert.deepEqual(payload.alreadyNotifiedTitles, ['目标A']);
    assert.equal(payload.actionRequiredGoals, undefined);
    assert.equal(payload.entries[0]!.inclusion, 'excluded');
    assert.equal(payload.entries[0]!.inclusionMissing, undefined);
    assert.equal(payload.entries[0]!.summary, undefined);
    assert.equal(payload.entries[0]!.gap, undefined);
    assert.equal(payload.entries[1]!.inclusion, 'included');
    assert.equal(payload.entries[2]!.inclusion, 'unknown');

    const fallback = formatReleaseFallback(claim);
    assert.match(fallback, /^无需你处理。/);
    assert.match(fallback, /「目标A」仍待交付（已即时提醒，不重复展开）/);
    assert.doesNotMatch(fallback, /未包含 task-a abcdef123456/);
    assert.match(fallback, /已纳入但无法完成最终核对/);
    assert.match(fallback, /尚不能确认是否纳入/);
    assert.match(fallback, /仍待交付/);
    assert.doesNotMatch(fallback,/请补齐|重新发版/);

    const partialNotice = formatImmediateReleaseNotice({
      title: '目标P', tag: 'v0.1.4', outcome: 'gap', summary: '未包含 task-p 1234567890ab', inclusion: 'partial', manual: false,
    });
    assert.equal(partialNotice.informational, true);
    assert.match(partialNotice.text, /^无需你处理。.*部分纳入本次版本.*仍待交付/);

    const excludedNotice = formatImmediateReleaseNotice({
      title: '目标A', tag: 'v0.1.4', outcome: 'gap', summary: '未包含 task-a abcdef123456', inclusion: 'excluded', manual: false,
    });
    assert.equal(excludedNotice.informational, true);
    assert.match(excludedNotice.text, /^无需你处理。.*未纳入本次版本.*仍待交付/);

    const includedNotice = formatImmediateReleaseNotice({
      title: '目标B', tag: 'v0.1.4', outcome: 'gap', summary: '缺少升级回执', inclusion: 'included', manual: false,
    });
    assert.equal(includedNotice.informational, true);
    assert.match(includedNotice.text, /^无需你处理。.*已纳入但无法完成最终核对.*仍待交付/);

    const decisionNotice = formatImmediateReleaseNotice({
      title: '目标D', tag: 'v0.1.4', outcome: 'decision', summary: '需确认放行例外', inclusion: 'included', manual: false,
    });
    assert.equal(decisionNotice.informational, false);
    assert.match(decisionNotice.text, /^需要你决定：.*已纳入但无法完成最终核对.*在主聊直接回复/);

    const acceptanceNotice = formatImmediateReleaseNotice({
      title: '目标E', tag: 'v0.1.4', outcome: 'acceptance', summary: '发布核查通过', inclusion: 'included', manual: false,
    });
    assert.equal(acceptanceNotice.informational, false);
    assert.match(acceptanceNotice.text, /^需要你验收：.*右侧「目标」面板/);

    const manualDone = formatImmediateReleaseNotice({
      title: '目标F', tag: '交付核查', outcome: 'complete', summary: '生产可用', manual: true,
    });
    assert.equal(manualDone.informational, true);
    assert.match(manualDone.text, /^无需你处理。/);
  } finally {
    db.close();
  }
});

test('发版通知批次：同一 retry 证据键若纳入状态变化仍正常补报', () => {
  const { db, messages, append } = setupDb();
  try {
    const jobA = makeJob({ id: 'ja', goal: 'goal-a', delivery: 'ready' });
    const jobB = makeJob({ id: 'jb', goal: 'goal-b', delivery: 'ready' });
    const jobs = [jobA, jobB];
    const titles: Record<string, string> = { 'goal-a': '目标A', 'goal-b': '目标B' };
    recordReleaseNotice(
      db,
      publication,
      makeEntry({
        goalId: 'goal-a', title: '目标A', outcome: 'retry', goalStatus: 'active', delivery: 'ready',
        inclusion: 'unknown', evidenceKey: 'ev-key-1', summary: '暂无法确认', gap: '暂无法确认', sessionOutcome: undefined,
      }),
      jobs,
      1000,
    );
    const first = claimReadyReleaseNotice(db, jobs, 1000 + RELEASE_NOTICE_TIMEOUT_MS, () => true, (id) => titles[id]!);
    assert.ok(first);
    assert.equal(commitReleaseNotice(db, first, { role: 'notice', text: '首轮未知', informational: true }, append, jobs, () => true), true);

    recordReleaseNotice(
      db,
      publication,
      makeEntry({
        goalId: 'goal-a', title: '目标A', outcome: 'retry', goalStatus: 'active', delivery: 'ready',
        inclusion: 'excluded', evidenceKey: 'ev-key-1', summary: '确认未纳入', gap: '确认未纳入', sessionOutcome: undefined,
      }),
      jobs,
      1000 + RELEASE_NOTICE_TIMEOUT_MS + 1000,
    );
    const second = claimReadyReleaseNotice(db, jobs, 1000 + RELEASE_NOTICE_TIMEOUT_MS + 2000, () => true, (id) => titles[id]!);
    assert.ok(second);
    assert.equal(commitReleaseNotice(db, second, { role: 'notice', text: '补报未纳入', informational: true }, append, jobs, () => true), true);
    assert.equal(messages.length, 2);
    assert.equal(messages[0]!.informational, true);
  } finally {
    db.close();
  }
});

test('发版通知批次：同一 retry 证据键仅措辞变化不重复补报，证据或结果变化正常补报', () => {
  const { db, messages, append } = setupDb();
  try {
    const jobA = makeJob({ id: 'ja', goal: 'goal-a', delivery: 'ready' });
    const jobB = makeJob({ id: 'jb', goal: 'goal-b', delivery: 'ready' });
    const jobs = [jobA, jobB];
    const titles: Record<string, string> = { 'goal-a': '目标A', 'goal-b': '目标B' };
    recordReleaseNotice(
      db,
      publication,
      makeEntry({
        goalId: 'goal-a',
        title: '目标A',
        outcome: 'retry',
        goalStatus: 'active',
        delivery: 'ready',
        summary: '尚缺验证回执（表述一）',
        gap: '尚缺验证回执（表述一）',
        evidenceKey: 'ev-key-1',
        sessionOutcome: undefined,
      }),
      jobs,
      1000,
    );
    const first = claimReadyReleaseNotice(db, jobs, 1000 + RELEASE_NOTICE_TIMEOUT_MS, () => true, (id) => titles[id]!);
    assert.ok(first);
    assert.equal(commitReleaseNotice(db, first, { role: 'notice', text: '首轮待补查' }, append, jobs, () => true), true);

    // Same evidenceKey, rephrased summary/gap: must NOT re-report while batch stays open.
    recordReleaseNotice(
      db,
      publication,
      makeEntry({
        goalId: 'goal-a',
        title: '目标A',
        outcome: 'retry',
        goalStatus: 'active',
        delivery: 'ready',
        summary: '仍未取得验证记录，暂无进展（表述二）',
        gap: '仍未取得验证记录，暂无进展（表述二）',
        evidenceKey: 'ev-key-1',
        sessionOutcome: undefined,
      }),
      jobs,
      1000 + RELEASE_NOTICE_TIMEOUT_MS + 1000,
    );
    assert.equal(claimReadyReleaseNotice(db, jobs, 1000 + RELEASE_NOTICE_TIMEOUT_MS + 2000, () => true, (id) => titles[id]!), undefined);
    assert.equal(hasPendingReleaseNotices(db), true);

    // Different evidenceKey: MUST report again.
    recordReleaseNotice(
      db,
      publication,
      makeEntry({
        goalId: 'goal-a',
        title: '目标A',
        outcome: 'retry',
        goalStatus: 'active',
        delivery: 'ready',
        summary: '新回执仍缺升级验证',
        gap: '新回执仍缺升级验证',
        evidenceKey: 'ev-key-2',
        sessionOutcome: undefined,
      }),
      jobs,
      1000 + RELEASE_NOTICE_TIMEOUT_MS + 3000,
    );
    const second = claimReadyReleaseNotice(db, jobs, 1000 + RELEASE_NOTICE_TIMEOUT_MS + 4000, () => true, (id) => titles[id]!);
    assert.ok(second);
    assert.equal(commitReleaseNotice(db, second, { role: 'notice', text: '证据变化补报' }, append, jobs, () => true), true);

    // Outcome changed from retry to complete: MUST report.
    jobA.delivery = 'idle';
    recordReleaseNotice(
      db,
      publication,
      makeEntry({
        goalId: 'goal-a',
        title: '目标A',
        outcome: 'complete',
        goalStatus: 'completed',
        delivery: 'idle',
        summary: '验证已通过并完成发布确认',
        evidenceKey: 'ev-key-2',
        sessionOutcome: 'archived',
      }),
      jobs,
      1000 + RELEASE_NOTICE_TIMEOUT_MS + 5000,
    );
    const third = claimReadyReleaseNotice(db, jobs, 1000 + RELEASE_NOTICE_TIMEOUT_MS + 6000, () => true, (id) => titles[id]!);
    assert.ok(third);
    assert.equal(commitReleaseNotice(db, third, { role: 'notice', text: '完成补报' }, append, jobs, () => true), true);
    assert.equal(messages.length, 3);
  } finally {
    db.close();
  }
});

test('发版通知批次：批次建立前已核查同版本的目标不计入 pendingGoals，已收齐时不误标超时', () => {
  const { db, messages, append } = setupDb();
  try {
    const jobA = makeJob({ id: 'ja', goal: 'goal-a', delivery: 'ready' });
    const jobB = makeJob({ id: 'jb', goal: 'goal-b', delivery: 'idle', archiveAfterDelivery: false });
    const jobs = [jobA, jobB];
    const titles: Record<string, string> = { 'goal-a': '目标A（已核查）', 'goal-b': '目标B（新结果）' };
    const checked = new Map<string, string>([['goal-a', publication.identity]]);
    const isPending = (goalId: string, _scope: string, pubId: string) => checked.get(goalId) !== pubId;

    recordReleaseNotice(
      db,
      publication,
      makeEntry({ goalId: 'goal-b', title: '目标B（新结果）', sessionOutcome: 'archived' }),
      jobs,
      1000,
    );
    // Even before timeout, Goal A is already checked for this exact publication so Goal B settles immediately.
    const claim = claimReadyReleaseNotice(db, jobs, 1000 + RELEASE_NOTICE_TIMEOUT_MS + 5000, isPending, (id) => titles[id]!);
    assert.ok(claim);
    assert.equal(claim.timedOut, false);
    assert.deepEqual(claim.pendingGoals, []);
    assert.deepEqual(claim.entries.map((e) => e.goalId), ['goal-b']);
    assert.equal(commitReleaseNotice(db, claim, { role: 'notice', text: '仅汇报 B', informational: true }, append, jobs, isPending), true);
    assert.equal(messages.length, 1);
    assert.equal(hasPendingReleaseNotices(db), false);

    // If Goal C is genuinely NOT checked for this publication yet, it MUST still be waited for and reported on timeout.
    const jobC = makeJob({ id: 'jc', goal: 'goal-c', delivery: 'ready' });
    const jobsWithC = [jobA, jobB, jobC];
    titles['goal-c'] = '目标C（未核查）';
    recordReleaseNotice(
      db,
      publication,
      makeEntry({ goalId: 'goal-b', title: '目标B（新结果）', sessionOutcome: 'archived' }),
      jobsWithC,
      2000,
    );
    assert.equal(claimReadyReleaseNotice(db, jobsWithC, 2100, isPending, (id) => titles[id]!), undefined);
    const timedOutClaim = claimReadyReleaseNotice(db, jobsWithC, 2000 + RELEASE_NOTICE_TIMEOUT_MS, isPending, (id) => titles[id]!);
    assert.ok(timedOutClaim);
    assert.equal(timedOutClaim.timedOut, true);
    assert.deepEqual(timedOutClaim.pendingGoals, [{ goalId: 'goal-c', title: '目标C（未核查）' }]);
  } finally {
    db.close();
  }
});

test('发版总结解析：仅接受合法 text JSON，拒绝决策对象与多余字段', () => {
  assert.equal(parseReleaseSummary('{"text":"v0.1.4 已完成核查。"}'), 'v0.1.4 已完成核查。');
  assert.equal(parseReleaseSummary('```json\n{"text":"汇总内容"}\n```'), '汇总内容');
  assert.equal(parseReleaseSummary('{"verdict":"deliver","summary":"不应直发"}'), undefined);
  assert.equal(parseReleaseSummary('{"text":"ok","extra":true}'), undefined);
  assert.equal(parseReleaseSummary('{"text":"   "}'), undefined);
  assert.equal(parseReleaseSummary('plain text'), undefined);
});

test('flushReleaseNotices：仅等待已确认 included 的目标，忽略 excluded/partial/unknown', async () => {
  const { db, messages, append } = setupDb();
  try {
    const jobDone = makeJob({ id: 'jd', goal: 'goal-done', delivery: 'idle', archiveAfterDelivery: false });
    const jobExcl = makeJob({ id: 'je', goal: 'goal-excl', delivery: 'ready' });
    const jobPart = makeJob({ id: 'jp', goal: 'goal-part', delivery: 'ready' });
    const jobUnkn = makeJob({ id: 'ju', goal: 'goal-unkn', delivery: 'ready' });
    const jobIncl = makeJob({ id: 'ji', goal: 'goal-incl', delivery: 'ready' });
    const jobs = [jobDone, jobExcl, jobPart, jobUnkn, jobIncl];
    const inclusions: Record<string, 'included' | 'partial' | 'excluded' | 'unknown'> = {
      'goal-excl': 'excluded',
      'goal-part': 'partial',
      'goal-unkn': 'unknown',
      'goal-incl': 'included',
    };
    const store = {
      claimReleaseNotice: (now: number, isPending: (g: string, s: string, p: string) => boolean, title: (g: string) => string) =>
        claimReadyReleaseNotice(db, jobs, now, isPending, title),
      commitReleaseNotice: (claim: any, msg: any, isPending: (g: string, s: string, p: string) => boolean) =>
        commitReleaseNotice(db, claim, msg, append, jobs, isPending),
      failReleaseNotice: (key: string, id: string, now: number, release: boolean) =>
        failReleaseNotice(db, key, id, now, release),
      currentAssistant: (s: Selection) => s,
    };
    const goals = {
      read: (id: string) => ({
        id,
        title: id,
        status: 'active',
        delivery: 'ready',
        workspaceIds: ['scope-1'],
        deliveryPlan: undefined,
        deliveryFact: undefined,
      }),
      deliveryEvidence: {
        classifyGoalPublication: (goal: { id: string }) => inclusions[goal.id] ?? 'unknown',
      },
    };
    const port = {
      catalog: async () => ({
        models: [{
          id: 'm',
          modelId: 'm',
          accountId: 'a',
          accountIdentity: 'id',
          provider: 'test',
          available: true,
          enabled: true,
          contextWindow: 128000,
          generationCapabilities: { direct: true, session: false, images: false },
          directGeneration: { supported: true, mode: 'tool-free' },
        }],
      }),
      connections: { list: async () => ({ connections: [] }) },
      generate: async ({ prompt }: { prompt: string }) => {
        const data = JSON.parse(prompt.split('\n').at(-1)!);
        assert.deepEqual(data.pendingGoals, ['goal-incl']);
        return JSON.stringify({ text: '汇总：等待已纳入目标。' });
      },
    };
    recordReleaseNotice(
      db,
      publication,
      makeEntry({ goalId: 'goal-done', title: '已完成', sessionOutcome: 'archived' }),
      jobs,
      1000,
    );
    // Before timeout: waits ONLY for goal-incl.
    assert.equal(await flushReleaseNotices(store as any, goals as any, port as any, 2000), 0);
    // After timeout: pendingGoals lists ONLY goal-incl (never excluded/partial/unknown).
    assert.equal(await flushReleaseNotices(store as any, goals as any, port as any, 1000 + RELEASE_NOTICE_TIMEOUT_MS), 1);
    assert.equal(messages.length, 1);

    // Without goal-incl, settles immediately (timedOut: false) with no pendingGoals.
    const jobsNoIncl = [jobDone, jobExcl, jobPart, jobUnkn];
    const storeNoIncl = {
      ...store,
      claimReleaseNotice: (now: number, isPending: (g: string, s: string, p: string) => boolean, title: (g: string) => string) =>
        claimReadyReleaseNotice(db, jobsNoIncl, now, isPending, title),
      commitReleaseNotice: (claim: any, msg: any, isPending: (g: string, s: string, p: string) => boolean) =>
        commitReleaseNotice(db, claim, msg, append, jobsNoIncl, isPending),
    };
    const portNoIncl = {
      catalog: port.catalog,
      connections: port.connections,
      generate: async ({ prompt }: { prompt: string }) => {
        const data = JSON.parse(prompt.split('\n').at(-1)!);
        assert.equal(data.timedOut, false);
        assert.equal(data.pendingGoals, undefined);
        return JSON.stringify({ text: '汇总：全部已纳入目标已核查完成。' });
      },
    };
    recordReleaseNotice(
      db,
      { ...publication, identity: 'pub-hash-2' },
      makeEntry({ goalId: 'goal-done', title: '已完成', sessionOutcome: 'archived' }),
      jobsNoIncl,
      2000 + RELEASE_NOTICE_TIMEOUT_MS,
    );
    assert.equal(await flushReleaseNotices(storeNoIncl as any, goals as any, portNoIncl as any, 2100 + RELEASE_NOTICE_TIMEOUT_MS), 1);
    assert.equal(messages.length, 2);
  } finally {
    db.close();
  }
});

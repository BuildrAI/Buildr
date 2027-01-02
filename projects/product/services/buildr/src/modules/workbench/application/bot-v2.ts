import { choice, generate, requireThat } from './assistant-contract.ts';
import { displayTitles } from './assistant-task-search.ts';
import { assistantCore } from './assistant.ts';
import { assistantStore } from '../persistence/assistant-store.ts';
import { answerBatch } from './assistant-reply.ts';
import { decideBatch } from './assistant-planner.ts';
import { advance } from './assistant-execution.ts';
import { reviewGoal, type Host } from './assistant-goal-loop.ts';
import { flushReleaseNotices } from './release-notice-summary.ts';
import { detectResumeEvidence } from './assistant-blocked-review.ts';
import { blocksGoal, boundCompletion } from '../domain/assistant.ts';
import { completionSources } from './assistant-lifecycle.ts';
import type { AssistantPort, Job } from './assistant-contract.ts';
import { botSessions, planningPort } from './bot-sessions.ts';

/** Wake delivered jobs at their deadline, not on a polling interval. Each lane owns a single consumer; the
 * execution lane observes exact conversation events and reconciles by id. */
export function createBotV2(instance: string, ...args: Parameters<typeof assistantCore>) {
  const [root, goals, scopes, , names = () => ({}), descriptions = () => ({})] = args;
  const core = assistantCore(root, goals, scopes, args[3], names, descriptions, port => sessions.bind(port));
  const { app, changed, problem } = core;
  const answer = assistantStore(root, 'answer');
  const decision = assistantStore(root, 'decision');
  const temporary = assistantStore(root, 'temporary');
  const execution = assistantStore(root, 'execution');
  let lifetime = new AbortController();
  let sessions = botSessions(instance, decision, lifetime.signal, answer, scopes, names, descriptions);
  const ready = async (planning = false) => {
    const clear = planning ? core.activity('thinking') : undefined;
    try {
      const port = await core.ready();
      return planning ? sessions.bind(planningPort(port)) : sessions.bind({ ...port, draining: () => draining }, true);
    } finally {
      clear?.();
    }
  };
  let running = false;
  let draining = false;
  // Explicit stepping is also used by offline verification. Capture the roster
  // before planning so callers can observe a queued action before dispatch.
  function retireLegacy() {
    const {stamp,events} = temporary.inbox();
    for (const event of events) temporary.batch(stamp,[event],true,()=>[],{
      role:'notice',visible:true,quoteId:event.id,text:'旧版盘点未确认结果，未自动重放。请核对历史后再决定是否接续。',
    });
  }
  let unsubscribeEvidence: (() => void) | undefined;
  function ensureEvidenceSubscription() {
    if (unsubscribeEvidence || !goals.onEvidenceChange) return;
    unsubscribeEvidence = goals.onEvidenceChange((event) => {
      if (!running) return;
      if (event.kind === 'signal') reevaluateBlocked({signal:event.key});
      else if (event.kind === 'desktop-ready') reevaluateBlocked({desktop:true});
      else if (event.kind === 'goal') reevaluateBlocked({ goalId: event.goalId });
      else if (event.kind === 'progression') reevaluateBlocked({ scope: event.scope });
      else if (event.kind === 'formal-task-verification') {
        reevaluateBlocked({ verification: { workspaceId: event.workspaceId, taskId: event.taskId } });
      }
    });
  }
  async function step() {
    reevaluateBlocked();
    if (running) {
      wake();
      await Promise.all([...active.values()]);
      return;
    }
    const roster = execution.managedJobs().filter(observable);
    const events = execution.inbox().events;
    const cycle = async () => {
      if (answer.inbox().events.length)
        await answerBatch(answer, goals, await ready(true), names(), descriptions());
      if (decision.inbox().events.length)
        await decideBatch(decision, goals, await ready(true), app.restore, control, names(), descriptions());
      retireLegacy();
    };
    const work = [cycle()];
    for (const job of roster) {
      if (active.has(job.id)) continue;
      if (
        job.phase === 'queued' &&
        !job.cleanup &&
        job.goal &&
        (answer.inbox().events.length || blocksGoal(events, job.goal))
      )
        continue;
      work.push(
        launch(
          job.id,
          () => progress(job),
          () => wakeJob(job.id),
        )!,
      );
    }
    await Promise.all(work);
    if (execution.hasPendingReleaseNotices()) {
      await flushReleaseNotices(execution, goals, await ready(true));
    }
    changed();
  }
  const active = new Map<string, Promise<void>>();
  const alarms = new Map<string, NodeJS.Timeout>();
  const watches = new Map<string, { close(): void }>();
  const dirty = new Set<string>();
  function cancel(key: string) {
    clearTimeout(alarms.get(key));
    alarms.delete(key);
  }
  function later(key: string, ms: number, wake: () => void) {
    if (!running || alarms.has(key)) return;
    const timer = setTimeout(() => {
      alarms.delete(key);
      wake();
    }, ms);
    timer.unref();
    alarms.set(key, timer);
  }
  function launch(key: string, work: () => Promise<void>, again: () => void) {
    if (active.has(key)) {
      dirty.add(key);
      return;
    }
    cancel(key);
    const signal = lifetime.signal;
    const task = Promise.resolve()
      .then(work)
      .catch((error) => {
        if (!signal.aborted) {
          problem(error);
          changed();
          later(key, 5000, again);
        }
      })
      .finally(() => {
        active.delete(key);
        if (dirty.delete(key) && running) again();
      });
    active.set(key, task);
    return task;
  }
  function wakeLane(store: typeof answer) {
    if (!running) return;
    const key = store.lane!;
    const wake = () => wakeLane(store);
    launch(
      key,
      async () => {
        const first = store.inbox().events[0];
        if (!first) return;
        const wait = (first.retryAt ?? 0) - Date.now();
        if (wait > 0) {
          later(key, wait, wake);
          return;
        }
        const start = Date.now();
        const port = await ready(true);
        if (!running) return;
        const readyMs = Date.now() - start;
        let preparedMs: number | undefined;
        const generate = port.generate;
        port.generate = request => {
          preparedMs ??= Date.now() - start;
          return generate(request);
        };
        if (store === answer) await answerBatch(store, goals, port, names(), descriptions());
        else await decideBatch(store, goals, port, app.restore, control, names(), descriptions());
        if (!running) return;
        if (store === answer) later('relay', 1500, reconcileDelivery);
        const next = store.inbox().events[0];
        changed();
        if (store === answer && next?.id !== first.id) {
          if (decision.inbox().events.some(event => event.relay === first.id)) {
            wakeLane(decision);
          } else syncJobs();
        }
        if (store === decision) { syncJobs(); }
        if (next) {
          if (next.id === first.id && next.control) later(key, 1500, wake);
          else dirty.add(key);
        }
        const queued = start - (first.forwardedAt ?? first.at);
        try {
          store.recordMetric({
            kind: 'duration',
            role: store === answer ? 'answer' : 'decision',
            readyMs, preparedMs, queued: Math.max(0, queued),
            elapsed: Date.now() - start,
            failed: next?.id === first.id || !!store.events([first.id])[0]?.failures,
          });
        } catch {
          /* diagnostics only */
        }
      },
      wake,
    );
  }
  const observable = (job: Job) => !job.archived && !job.paused && !job.replacedBy && (!job.cancelled || job.stopping);
  async function watch(job: Job, port: AssistantPort) {
    if (!job.conversation || !port.subscribe || watches.has(job.id) || !running) return;
    const signal = lifetime.signal;
    const watch = { close: () => {} };
    watches.set(job.id, watch);
    try {
      const subscription = await port.subscribe(job.scope, job.conversation);
      watch.close = () => subscription.close();
      if (signal.aborted || watches.get(job.id) !== watch) return;
      wakeJob(job.id); // close the snapshot -> subscription gap
      for await (const event of subscription.events) {
        if (signal.aborted || watches.get(job.id) !== watch) break;
        if (event) wakeJob(job.id);
      }
    } catch {
      /* bounded reconnection below */
    } finally {
      watch.close();
      if (watches.get(job.id) === watch) {
        watches.delete(job.id);
        later(job.id, 5000, () => wakeJob(job.id));
      }
    }
  }
  function retire(id: string) {
    const watch = watches.get(id);
    watches.delete(id);
    watch?.close();
    cancel(id);
  }
  // Bound snapshots, not receipt collection. A check and a report can overlap;
  // everyone else waits before taking a possibly stale snapshot or starting
  // the generation timeout. reviewGoal rechecks the leader and its version.
  const waiting: Array<() => void> = [];
  let reviewing = 0;
  async function review(host: Host, job: Job) {
    const signal = lifetime.signal;
    if (reviewing < 2) reviewing++;
    else await new Promise<void>(resolve => waiting.push(resolve));
    try {
      if (!signal.aborted && !draining) await reviewGoal({ ...host, store: assistantStore(root, 'execution', job.goal) }, job);
    } finally {
      const next = waiting.shift();
      if (next) next();
      else reviewing--;
    }
  }
  // Archive writes emit conversation events before the batch is committed.
  // Coalesce observers, never the archive's own live reads or user actions.
  const archives = new Map<string, Set<string>>();
  function beginArchive(goal: string) {
    if (archives.has(goal)) throw Error('本目标正在归档。');
    const deferred = new Set<string>();
    archives.set(goal, deferred);
    return () => {
      archives.delete(goal);
      for (const id of deferred) wakeJob(id);
    };
  }
  // A standalone discussion has no goal. Never suspend all standalone
  // discussions together, or let our own visibility event advance its version.
  async function control(...args: Parameters<typeof app.control>) {
    const input = args[0];
    if (input.action !== 'archive' || !execution.get(input.id).discussion) return app.control(...args);
    const release = beginArchive(`discussion:${input.id}`);
    try {
      return await app.control(...args);
    } finally {
      release();
    }
  }
  function deferObservation(job: Job) {
    const deferred = archives.get(job.goal) ?? archives.get(`discussion:${job.id}`);
    if (!deferred) return false;
    deferred.add(job.id);
    return true;
  }
  async function progress(job: Job, port?: AssistantPort) {
    if (deferObservation(job)) return;
    await advance({
      store: execution, goals, port: port ?? (await ready()), scopes, names, descriptions,
      beginArchive, deferObservation, published: changed,
    }, job, review);
  }
  function wakeJob(id: string) {
    if (!running) return;
    const wake = () => wakeJob(id);
    launch(
      id,
      async () => {
        const job = execution.get(id);
        if (!observable(job) || (job.lifecycle?.mode === 'idle' && !job.archiveAfterDelivery)) return retire(id);
        if (job.goal) {
          const target = goals.read(job.goal);
          if (target.status==='abandoned' || (target.status==='completed' && job.delivery!=='ready' &&
            (!target.deliveryFact || target.deliveryFact.keep || job.delivery!=='idle' || !job.archiveAfterDelivery))) return retire(id);
        }
        if (job.phase === 'queued' && !job.cleanup && job.goal && blocksGoal(execution.inbox().events, job.goal)) return;
        const port = await ready();
        if (!running) return;
        const before = job.version,
          oldPhase = job.phase;
        await progress(job, port);
        if (!running) return;
        const latest = execution.get(id);
        if (!observable(latest)) {
          retire(id);
          changed();
          syncJobs(latest.goal);
          if (decision.inbox().events[0]?.control) wakeLane(decision);
          triggerReleaseNotices();
          return;
        }
        void watch(latest, port);
        if (before !== latest.version) {
          changed();
          // Release settlement is already recorded, so syncJobs skips it.
          const archiveReady = latest.phase === 'delivered' && latest.closeout === 'recorded' &&
            latest.archiveAfterDelivery && !latest.idleReview;
          if (archiveReady && job.deliveryCheck) {
            const leader = execution.jobs().find(j=>j.goal===job.goal && !j.archived && !j.cancelled && !j.replacedBy);
            if (leader && leader.id!==id) wakeJob(leader.id);
          }
          if (latest.phase === 'queued' || latest.phase === 'checking' || archiveReady) dirty.add(id);
          if (decision.inbox().events[0]?.control) wakeLane(decision);
          if (latest.management?.submitted && !job.management?.submitted) syncJobs();
          if (oldPhase !== latest.phase || latest.phase === 'delivered') syncJobs(latest.goal);
          if ((job.delivery === 'ready' && latest.delivery !== 'ready') || (job.idleReview && !latest.idleReview) || latest.phase === 'delivered' || latest.phase === 'blocked')
            triggerReleaseNotices();
        }
        if (
          (latest.phase === 'queued' && !!latest.handoffRun) ||
          latest.phase === 'unknown' ||
          latest.phase === 'sending' ||
          latest.missingSince ||
          latest.stopping ||
          (!port.subscribe && ['running', 'waiting'].includes(latest.phase)) ||
          (latest.phase === 'checking' && before === latest.version)
        )
          later(id, latest.missingSince ? 30000 : 3000, wake);
      },
      wake,
    );
  }
  function reevaluateBlocked(filter?: { signal?:string; desktop?:boolean; goalId?: string; scope?: string; verification?: { workspaceId: string; taskId: string } }) {
    try {
      const inbox = execution.inbox();
      if (inbox.events.length || inbox.awaitingRelay) return [] as string[];
      const all = execution.jobs();
      const byGoal = new Map<string, Job[]>();
      for (const job of all) {
        if (!job.goal || job.archived || job.cancelled || job.replacedBy || job.discussion) continue;
        if (filter?.goalId && job.goal !== filter.goalId) continue;
        let list = byGoal.get(job.goal);
        if (!list) {
          list = [];
          byGoal.set(job.goal, list);
        }
        list.push(job);
      }
      const allowedScopes = new Set(scopes());
      const woken: string[] = [];
      for (const [goalId, peers] of byGoal) {
        const candidates = peers.filter((j) => {
          const watches = j.reviewBlocked?.resumeCondition?.watches;
          if (j.phase !== 'blocked' || !watches?.length) return false;
          if (filter?.signal && !watches.some(w => w.kind === 'signal' && w.key === filter.signal)) return false;
          if (filter?.desktop && !watches.some(w => w.kind === 'desktop-ready')) return false;
          if (filter?.scope && !watches.some((w) => w.kind === 'progression-revision' && w.scope === filter.scope)) return false;
          if (filter?.verification && !watches.some((w) =>
            w.kind === 'formal-task-verification' &&
            w.workspaceId === filter.verification!.workspaceId &&
            w.taskId === filter.verification!.taskId)) return false;
          return true;
        });
        if (!candidates.length || peers.some(j=>j.phase==='blocked' &&
            (j.reviewBlocked?.kind==='decision' || j.reviewInterrupted || j.reviewIssue || j.pendingReply ||
             j.replyRecovery || j.rejectedReview))) continue;
        let goal;
        try {
          goal = goals.read(goalId);
        } catch {
          continue;
        }
        if (goal.status !== 'active' || goal.attention || goal.delivery === 'keep') continue;
        if (!peers.every((j) =>
          ['blocked', 'delivered'].includes(j.phase) &&
          !j.stopping && !j.cleanup && !j.paused && !j.lifecycle && !j.requests.length &&
          j.conversation && j.run && goal.workspaceIds?.includes(j.scope) && allowedScopes.has(j.scope))) continue;
        const receipts = peers.map((j) => execution.receipt(j, j.run!));
        if (!peers.every((j, i) => boundCompletion(j, receipts[i]))) continue;
        const getReceipt = (job: Job) => receipts[peers.indexOf(job)];
        let evidence: { job: Job; summary: string } | undefined;
        for (const job of candidates) {
          const summary = detectResumeEvidence(job, {
            goal,
            signals: job.reviewBlocked?.resumeCondition?.watches?.some(w=>w.kind==='signal')
              ? goals.reviewSignals(job.scope) : undefined,
            desktopStatus: () => goals.desktopStatus(job.scope),
            progressionRevision: (scope) => goals.readProgression(scope).revision,
            peers,
            getReceipt,
            readVerificationDigest: goals.readVerificationDigest,
          });
          if (summary) {
            evidence = { job, summary };
            break;
          }
        }
        if (!evidence) continue;
        const sources = completionSources(peers, receipts);
        if (peers.some((peer) => execution.requirementConflict(peer, sources))) continue;
        const detail = `检测到新证据，自动重新评估：${evidence.summary}`;
        const updates = peers.map((j, i) => ({
          ...j,
          goalRevision: goal.revision,
          recheckRun: j.run,
          // Only a host-observed change begins a new budget for its owner.
          // Ordinary receipt review, manual rechecks and restarts do not.
          actions: j.id === evidence.job.id ? undefined : j.actions,
          signalWake: (() => {
            const watch = j.reviewBlocked?.resumeCondition?.watches?.find(w => w.kind === 'signal');
            if (!watch || watch.scope !== j.scope || !j.run || j.reviewBlocked?.run !== j.run) return;
            if (goals.reviewSignals(j.scope).some(s=>s.key===watch.key && s.ready)) return {run:j.run,key:watch.key};
          })(),
          desktopWake: (() => {
            const watch = j.reviewBlocked?.resumeCondition?.watches?.find(w => w.kind === 'desktop-ready');
            if (!watch || !j.run || j.reviewBlocked?.run !== j.run) return;
            const status = goals.desktopStatus(j.scope);
            if (status?.current && status.generation !== watch.generation) return {run:j.run,generation:status.generation};
          })(),
          phase: 'checking' as const,
          failures: 0,
          checkedRun: undefined,
          reviewBlockedRun: undefined,
          reviewBlocked: undefined,
          reviewInterrupted: undefined,
          reviewIssue: undefined,
          reviewError: undefined,
          result: receipts[i]!.final,
          detail,
        })).filter((_, i) => peers[i]!.phase === 'blocked');
        if (!updates.length) continue;
        const settled = execution.settle(inbox.stamp, peers, updates, {
          goal: goalId,
          task: evidence.job.id,
          role: 'notice',
          text: detail,
        });
        if (settled) {
          woken.push(updates[0]!.id);
          changed();
          if (running) wakeJob(updates[0]!.id);
        }
      }
      return woken;
    } catch {
      /* Event-driven re-evaluation must never interrupt normal scheduling or writes. */
      return [] as string[];
    }
  }
  function syncJobs(affectedGoal?: string) {
    if (!running) return;
    reevaluateBlocked(affectedGoal ? { goalId: affectedGoal } : undefined);
    const jobs = execution.managedJobs();
    for (const j of jobs) {
      if (!observable(j)) {
        retire(j.id);
        continue;
      }
      if (!affectedGoal || j.phase === 'queued' || ((j.phase === 'checking' || (j.phase === 'delivered' && !j.closeout)) && j.goal === affectedGoal)) wakeJob(j.id);
    }
  }
  // Receipt recovery is bounded to this instance. A second delivery while a
  // consumer is running is handled by its dirty flag, never a parallel turn.
  // Re-discover durable waiting goals after startup and late readbacks. Only
  // their leader enters the bounded review lane; errors stay local to that job.
  function triggerReleaseNotices() {
    if (!running || !execution.hasPendingReleaseNotices()) return;
    launch(
      'release-notices',
      async () => {
        const port = await ready(true);
        if (!running) return;
        const count = await flushReleaseNotices(execution, goals, port);
        if (count > 0) changed();
      },
      triggerReleaseNotices,
    );
  }
  function checkDeliveries() {
    if (!running) return;
    later('delivery-events', 60000, checkDeliveries);
    const seen = new Set<string>();
    for (const job of execution.jobs()) {
      if (!observable(job) || !job.goal || seen.has(job.goal)) continue;
      seen.add(job.goal);
      if (job.phase==='delivered' && job.closeout==='recorded' && job.delivery==='ready') wakeJob(job.id);
    }
    triggerReleaseNotices();
  }
  function reconcileDelivery() {
    if (!running) return;
    for (const store of [answer, decision]) {
      const key = store.lane!;
      if (!active.has(key) && !alarms.has(key) && store.inbox().events.length) wakeLane(store);
    }
  }
  function wake() {
    if (!running) return;
    wakeLane(answer);
    wakeLane(decision);
    retireLegacy();
    syncJobs();
  }
  function view(before?: number) {
    const state = app.view(before);
    if (state.pending && running) reconcileDelivery();
    return state;
  }
  return {
    ...app,
    deletionBusy: () => active.size,
    async checkPlan(run: import('../domain/local-plans.ts').PlanRun, prompt: string, audit: boolean) {
      const {owner,scope,model} = run.plan;
      const directory = scopes();
      requireThat(owner === instance && scope && directory.includes(scope) && model, '助手计划范围已变化。',409);
      const port = await ready();
      port.onAudit?.(audit);
      return generate(port, choice((await port.catalog()).models,model,true), model, 'decision', prompt,
        undefined, undefined, audit ? 'check' : 'decision',
        {incremental:false});
    },
    planNotice(run: import('../domain/local-plans.ts').PlanRun) {
      if (run.plan.owner !== instance) throw Error('助手不匹配。');
      execution.planNotice(run);
      changed();
    },
    planResult(run: import('../domain/local-plans.ts').PlanRun) {
      if (run.plan.owner !== instance || !run.goal || !run.plan.model || !run.plan.scope) throw Error('助手计划不匹配。');
      const ok = run.state === 'success';
      // A sealed, conversation-free receipt. A plan never enters the full-access worker queue.
      execution.planJob({ id: run.id, version: 0, goal: run.goal, goalRevision: 1, title: run.plan.name,
        scope: run.plan.scope, selection: run.plan.model, assistant: run.plan.model, review: true,
        prompt: run.plan.instruction, request: run.id, phase: ok ? 'delivered' : 'blocked', result: run.summary,
        detail: run.summary, archived: true, sealed: true, readOnlyRun: run.id, sources: [], requests: [], links: [],
        updated: Date.now(), lastSequence: 0, closings: 0, attempts: 1, failures: ok ? 0 : 1 });
      goals.update(run.goal, { expectedRevision: 1, status: ok ? 'completed' : 'abandoned', result: { summary: run.summary } });
      changed();
    },
    view,
    async displayView(before?: number) {
      const state = view(before);
      await displayTitles(state.jobs, scopes(), args[3], goals.linkedTaskTitle);
      return state;
    },
    accept(input: Parameters<typeof app.accept>[0]) {
      later('delivery', 1500, reconcileDelivery);
      const receipt = core.acceptV2(input);
      wakeLane(answer);
      return receipt;
    },
    async discuss(input: Parameters<typeof app.discuss>[0]) {
      try { return await core.discussion(input, true); }
      finally { wake(); }
    },
    async control(...input: Parameters<typeof app.control>) {
      try {
        return await control(...input);
      } finally {
        changed();
        syncJobs();
      }
    },
    async restore(...input: Parameters<typeof app.restore>) {
      try {
        return await app.restore(...input);
      } finally {
        changed();
        syncJobs();
      }
    },
    notifyVerificationRecorded(workspaceId: string, taskId: string) {
      if (!running) return;
      reevaluateBlocked({ verification: { workspaceId, taskId } });
    },
    start() {
      if (running) return;
      if (lifetime.signal.aborted) {
        lifetime = new AbortController();
        sessions = botSessions(instance, decision, lifetime.signal, answer, scopes, names, descriptions);
      }
      draining = false;
      running = true;
      ensureEvidenceSubscription();
      core.resume();
      later('delivery-events', 60000, checkDeliveries);
      wake();
    },
    // Normal host handoff only. Stop launching work but let an active reply
    // commit its durable relay. Do not wait for unrelated goal reviews.
    async drain(timeoutMs = 30000) {
      running = false;
      draining = true;
      const front = [active.get('answer'), active.get('decision')].filter(Boolean);
      // With no foreground call, use the same bounded grace to retain a
      // returned result. Never start a fresh background turn during handoff.
      if (!front.length) front.push(...active.values());
      if (!front.length) return;
      let timer: NodeJS.Timeout | undefined;
      try {
        await Promise.race([
          Promise.allSettled(front),
          new Promise<void>(resolve => { timer = setTimeout(resolve, timeoutMs); }),
        ]);
      } finally {
        clearTimeout(timer);
      }
    },
    stop() {
      running = false;
      unsubscribeEvidence?.();
      unsubscribeEvidence = undefined;
      lifetime.abort();
      app.stop();
      for (const id of watches.keys()) retire(id);
      for (const key of alarms.keys()) cancel(key);
      dirty.clear();
    },
    step,
  };
}

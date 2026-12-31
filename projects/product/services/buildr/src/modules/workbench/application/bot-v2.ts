import { displayTitles } from './assistant-task-search.ts';
import { assistantCore } from './assistant.ts';
import { assistantStore } from '../persistence/assistant-store.ts';
import { answerBatch } from './assistant-reply.ts';
import { decideBatch } from './assistant-planner.ts';
import { advance } from './assistant-execution.ts';
import { reviewGoal, type Host } from './assistant-goal-loop.ts';
import { blocksGoal, idleDeadline } from '../domain/assistant.ts';
import type { AssistantPort, Job } from './assistant-contract.ts';
import { botSessions, planningPort } from './bot-sessions.ts';

/** Wake delivered jobs at their deadline, not on a polling interval. Each lane owns a single consumer; the
 * execution lane observes exact conversation events and reconciles by id. */
export function createBotV2(instance: string, ...args: Parameters<typeof assistantCore>) {
  const [root, goals, scopes, , names = () => ({}), descriptions = () => ({})] = args;
  const core = assistantCore(...args);
  const { app, changed, problem } = core;
  const answer = assistantStore(root, 'answer');
  const decision = assistantStore(root, 'decision');
  const temporary = assistantStore(root, 'temporary');
  const execution = assistantStore(root, 'execution');
  let lifetime = new AbortController();
  let sessions = botSessions(instance, decision, lifetime.signal);
  const ready = async (planning = false, secondary = false) => {
    const clear = planning ? core.activity('thinking') : undefined;
    try {
      const port = await core.ready();
      return planning ? sessions.bind(planningPort(port), false, secondary) : sessions.bind({ ...port, draining: () => draining }, true);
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
  async function step() {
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
  // One extra isolated answer slot. Only explicit, distinct assistant sources
  // may overlap. The second output waits for publication of its predecessor.
  function overlapReply() {
    const prior = active.get('answer');
    if (!prior || active.has('overlap') || !running) return;
    const [head, next] = answer.inbox().events;
    if (!head?.inFlight || !next || next.inFlight || [head,next].some(e =>
      e.reference?.role !== 'assistant' || e.failures || e.retryAt || e.input?.mode !== 'auto' ||
      e.input.goal || e.input.task || e.input.previousTasks || e.input.discussion || e.input.material ||
      e.input.files || e.input.file || e.input.attachmentIds || e.reference.files.length)) return;
    const [left,right] = answer.events([head.reference!.id,next.reference!.id]);
    if (!left?.goal || !right?.goal || left.goal === right.goal) return;
    const start = Date.now();
    const work = launch('overlap',async()=>{
      const port = await ready(true,true);
      if (!running) return;
      await answerBatch(answer,goals,port,names(),descriptions(),{id:next.id,prior});
      if (!running) return;
      answer.recordMetric({kind:'duration',role:'answer',queued:start-next.at,elapsed:Date.now()-start,
        failed:!!answer.events([next.id])[0]?.failures});
      changed();
    },wake);
    void work?.then(()=>{ if (running) wake(); });
  }
  function wakeLane(store: typeof answer) {
    if (!running) return;
    if (store === answer && active.has('overlap')) return;
    if (store === answer && active.has('answer')) overlapReply();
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
          const result = generate(request);
          if (store === answer && running) later('overlap-check', 0, overlapReply);
          return result;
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
        if (!observable(job)) return retire(id);
        if (job.goal) {
          const target = goals.read(job.goal);
          if (target.status==='abandoned' || (target.status==='completed' && job.delivery!=='ready' &&
            (!target.deliveryFact || target.deliveryFact.keep || job.delivery!=='idle'))) return retire(id);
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
          return;
        }
        void watch(latest, port);
        if (latest.phase === 'delivered' && latest.closeout === 'recorded' && latest.delivery === 'idle' && !latest.idleReview) {
          const remaining = idleDeadline(latest) - Date.now();
          if (remaining > 0) later(id, remaining, () => syncJobsForDeadline(latest.goal));
          else if (before!==latest.version) dirty.add(id);
        }
        if (before !== latest.version) {
          changed();
          if (latest.phase === 'queued' || latest.phase === 'checking') dirty.add(id);
          if (decision.inbox().events[0]?.control) wakeLane(decision);
          if (latest.management?.submitted && !job.management?.submitted) syncJobs();
          if (oldPhase !== latest.phase || latest.phase === 'delivered') syncJobs(latest.goal);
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
  // The last sibling to settle may not be the leader that starts the review.
  function syncJobsForDeadline(goal: string) {
    const leader = execution.jobs().find(j => j.goal === goal && !j.archived && !j.replacedBy && !j.cancelled);
    if (leader) wakeJob(leader.id);
  }
  function syncJobs(affectedGoal?: string) {
    if (!running) return;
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
  function checkPublications() {
    if (!running) return;
    later('desktop-publications', 60000, checkPublications);
    const seen = new Set<string>();
    for (const job of execution.jobs()) {
      if (!observable(job) || !job.goal || seen.has(job.goal)) continue;
      seen.add(job.goal);
      if (job.phase==='delivered' && job.closeout==='recorded' && job.delivery==='ready') wakeJob(job.id);
    }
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
    start() {
      if (running) return;
      if (lifetime.signal.aborted) {
        lifetime = new AbortController();
        sessions = botSessions(instance, decision, lifetime.signal);
      }
      draining = false;
      running = true;
      core.resume();
      later('desktop-publications', 60000, checkPublications);
      wake();
    },
    // Normal host handoff only. Stop launching work but let an active reply
    // commit its durable relay. Do not wait for unrelated goal reviews.
    async drain(timeoutMs = 30000) {
      running = false;
      draining = true;
      const front = [active.get('answer'), active.get('overlap'), active.get('decision')].filter(Boolean);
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
      lifetime.abort();
      app.stop();
      for (const id of watches.keys()) retire(id);
      for (const key of alarms.keys()) cancel(key);
      dirty.clear();
    },
    step,
  };
}

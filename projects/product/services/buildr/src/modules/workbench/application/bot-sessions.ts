import { requireCurrentReview } from '../domain/assistant.ts';
import { createHash } from 'node:crypto';
import { sessionQueue } from './bot-decision-loop.ts';
import { type AssistantPort, type Event } from './assistant-contract.ts';
import type { AssistantStore } from '../persistence/assistant-store.ts';


// The snapshot can be consumed once, by this batch only. Later operations
// refresh against the live port; no timeout grants stale account access.
export function planningPort(port: AssistantPort): AssistantPort {
  let routes: ReturnType<AssistantPort['connections']['list']> | undefined;
  return {
    ...port,
    catalog() {
      const catalog = port.catalog();
      routes = Promise.resolve().then(() => port.connections.list());
      void routes.catch(() => {}); // A direct route may not need the connection snapshot.
      return catalog;
    },
    connections: { list() {
      const current = routes;
      routes = undefined;
      return current ?? port.connections.list();
    } },
  };
}

type Generate = AssistantPort['generate'];
export function botSessions(instance: string, decisions: AssistantStore, signal: AbortSignal, answers = decisions, scopes: () => string[] = () => [],
  names: () => Record<string,string> = () => ({}), descriptions: () => Record<string,string> = () => ({})) {
  // Three owners. A review uses the decision wire format with a separate
  // visibility key. Reports share the user's answer thread and queue.
  const decide = sessionQueue(instance, decisions, signal);
  const check = sessionQueue(instance, decisions, signal);
  const answer = sessionQueue(instance, answers, signal, 'answer');
  function bind(port: AssistantPort, background = false): AssistantPort {
    const directory = port.workspaceDirectory ?? (() => {
      const labels = names(), details = descriptions();
      return Object.fromEntries(scopes().map(id => [id, {name: labels[id] ?? id, description: details[id]}]));
    })();
    const available = Object.keys(directory).filter(id => directory[id] !== null).sort();
    let audit = false;
    let admission: { run: string; start?: () => void } | undefined;
    let scope: string | undefined;
    let join: Parameters<NonNullable<AssistantPort['onJoin']>>[0] | undefined;
    let currentReview: (() => boolean) | undefined;
    const submit: Generate = background ? request => {
      requireCurrentReview(currentReview);
      return (port.generateBackground ?? port.generate)(request);
    } : port.generate;
    let batch: Event[] | undefined;
    let canSteer = false;
    let budget = 0;
    const generate: Generate = async (request) => {
      // The per-role queue precedes account capacity. Measure only through
      // admission, not the time spent generating or waiting for usage.
      const queued = performance.now();
      const start: Generate = input => {
        const observe = input.onUsage;
        if (!observe) return submit(input);
        const sessionWaitMs = Math.round(performance.now() - queued);
        return submit({ ...input, onUsage(usage) {
          const timings = { ...usage.timings, sessionWaitMs };
          observe({ ...usage, timings });
        } });
      };
      const bound = {
        ...request,
        signal: AbortSignal.any([signal, request.signal]),
        promptCacheKey:
          request.promptCacheKey &&
          createHash('sha256')
            .update(instance + request.promptCacheKey)
            .digest('hex')
            .slice(0, 32),
      };
      // A stateless fallback owns no native thread. It need not queue behind
      // a long-running report, and cannot receive an in-turn steer.
      const isDecision = request.conversationId.startsWith('assistant:decision:');
      if (!isDecision && !request.restricted) return start(bound);
      const run = isDecision ? (audit ? check : decide) : answer;
      const onStart = (notify: () => void) => {
        if (admission?.run === request.runId) admission.start = notify;
        else notify();
      };
      return run({ request: bound, start, onStart, batch: background ? undefined : batch,
        canSteer, review: currentReview, budget, scope: audit ? scope : undefined, join: audit ? join : undefined });
    };
    return {
      ...port,
      instance,
      sessionDirectory: available,
      currentScopes: scopes,
      workspaceDirectory: directory,
      lifetime: signal,
      generate,
      onSubmit: port.onSubmit && ((run, claim) => {
        const gate: NonNullable<typeof admission> = { run };
        admission = gate;
        port.onSubmit!(run, () => {
          claim();
          gate.start?.();
        });
      }),
      onSteerSupport: (available, bytes) => {
        budget = bytes;
        canSteer = available;
      },
      onReview: (current, space) => { currentReview = current; scope = space; },
      onJoin: lease => { join = lease; },
      onAudit: active => { audit = active; },
      onBatch: (events) => {
        batch = events;
      },
    };
  }
  return { bind };
}

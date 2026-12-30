import { openRestrictedSession } from '@buildr-ai/buildr-harness';
import { createHash } from 'node:crypto';
import { decisionLoop } from './bot-decision-loop.ts';
import { requireThat, type AssistantPort, type Event } from './assistant-contract.ts';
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
export function botSessions(instance: string, decisions: AssistantStore, signal: AbortSignal) {
  const decide = decisionLoop(instance, decisions, signal);
  const answer = openRestrictedSession(instance, 'answer', signal);
  const overlap = openRestrictedSession(instance, 'answer', signal);
  const report = openRestrictedSession(instance, 'answer', signal);
  const tails = new Map<ReturnType<typeof openRestrictedSession>, Promise<void>>();
  function bind(port: AssistantPort, background = false, secondary = false): AssistantPort {
    let scope: string | undefined;
    let join: Parameters<NonNullable<AssistantPort['onJoin']>>[0] | undefined;
    let currentReview: (() => boolean) | undefined;
    const start: Generate = background ? request => {
      requireThat(!currentReview || currentReview(), '待复核工作已变化。', 409);
      return (port.generateBackground ?? port.generate)(request);
    } : port.generate;
    let batch: Event[] | undefined;
    let canSteer = false;
    let budget = 0;
    const generate: Generate = async (request) => {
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
      if (request.conversationId.startsWith('assistant:decision:'))
        return decide({ request: bound, start, batch, canSteer, review: currentReview, budget, scope, join });
      if (!request.restricted) return start(bound);
      const session = background ? report : secondary ? overlap : answer;
      const prior = tails.get(session);
      const gate = Promise.withResolvers<void>();
      tails.set(session, gate.promise);
      try {
        await prior;
        signal.throwIfAborted();
        return await session.startTurn(start, bound);
      } finally {
        gate.resolve();
        if (tails.get(session) === gate.promise) tails.delete(session);
      }
    };
    return {
      ...port,
      instance,
      lifetime: signal,
      generate,
      onSteerSupport: (available, bytes) => {
        budget = bytes;
        canSteer = available;
      },
      onReview: (current, space) => { currentReview = current; scope = space; },
      onJoin: lease => { join = lease; },
      onDecision: (events) => {
        batch = events;
      },
    };
  }
  return { bind };
}

import { openRestrictedSession } from '@buildr-ai/buildr-harness';
import { createHash, randomUUID } from 'node:crypto';
import { batchOf } from './assistant-context.ts';
import { controlIntent } from './assistant-control.ts';
import { requireThat, type AssistantPort, type Event } from './assistant-contract.ts';
import type { AssistantStore } from '../persistence/assistant-store.ts';
import { messageFacts } from './assistant-window.ts';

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
/** User relays and goal receipts have distinct visibility and turns. Only
 * the former may receive steer. Neither queue owns the other one's tail. */
export function botSessions(instance: string, decisions: AssistantStore, signal: AbortSignal) {
  const pair = () => ({
    answer: openRestrictedSession(instance, 'answer', signal),
    decision: openRestrictedSession(instance, 'decision', signal),
  });
  const user = pair(), receipts = pair();
  const tails = new Map<ReturnType<typeof openRestrictedSession>, Promise<void>>();
  let extend: (() => void) | undefined;
  function bind(port: AssistantPort, background = false): AssistantPort {
    let currentReview: (() => boolean) | undefined;
    const start: Generate = background ? request => {
      requireThat(!currentReview || currentReview(), '待复核工作已变化。', 409);
      return (port.generateBackground ?? port.generate)(request);
    } : port.generate;
    let batch: Event[] | undefined;
    let canSteer = false;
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
      if (!request.restricted) return start(bound);
      const role = request.restricted.role;
      const session = (background ? receipts : user)[role];
      const prior = tails.get(session);
      const gate = Promise.withResolvers<void>();
      tails.set(session, gate.promise);
      try {
        await prior;
        signal.throwIfAborted();
        if (background || role !== 'decision' || !batch || !canSteer) return await session.startTurn(start, bound);
        const current = batch;
        let pending = Promise.resolve();
        let failed = false;
        let closed = false;
        const append = async () => {
          const { stamp, events } = decisions.inbox();
          if (closed || failed || current[0]?.inFlight !== request.runId ||
              current.some((e, i) => events[i]?.id !== e.id)) return;
          const group = batchOf(events);
          for (const next of group.slice(current.length)) {
            if (
              closed ||
              signal.aborted ||
              next.control ||
              controlIntent(next.input!) ||
              controlIntent(current[0]!.input!)
            )
              break;
            const runId = randomUUID();
            // A crash in the transport/receipt gap must not turn into a fresh dispatch.
            // Never split an answer group: all of its messages refer to the
            // same public bubble. Larger groups continue on a fresh turn.
            if (events.some((e) => e.id !== next.id && e.relay === next.relay)) break;
            next.steering = request.runId;
            for (const item of current) item.steering = request.runId;
            if (!decisions.batch(stamp, [...current, next], false, () => [])) break;
            current.push(next);
            const result = await session.steerTurn(request.runId, runId,
              '答复会话转述的追加要求，按序并入 current，按最新更正返回一个最终决定。\n' +
              JSON.stringify(messageFacts(next)));
            if (result === 'not-active') {
              current.pop();
              delete next.steering;
              if (current.every((item) => item.relay === current[0]!.relay))
                for (const item of current) delete item.steering;
              requireThat(
                decisions.batch(stamp, [...current, next], false, () => []),
                '追加状态已变化。',
                409,
              );
              break;
            }
          }
        };
        extend = () => {
          pending = pending.then(append).catch(() => {
            failed = true;
          });
        };
        const initialSize = current.length;
        let result: string | undefined;
        try {
          result = await session.startTurn(start, bound);
        } finally {
          closed = true;
          extend = undefined;
          await pending;
          requireThat(
            !failed && (result !== undefined || current.length === initialSize),
            '追加结果未确认，未派发，请核对原消息。',
            409,
          );
        }
        return result;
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
      onSteerSupport: (available) => {
        canSteer = available;
      },
      onReview: current => { currentReview = current; },
      onDecision: (events) => {
        batch = events;
      },
    };
  }
  return { bind, forwarded: () => extend?.() };
}

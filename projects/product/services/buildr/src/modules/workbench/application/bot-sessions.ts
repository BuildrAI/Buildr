import { createHash, randomUUID } from 'node:crypto';
import { batchOf } from './assistant-planner.ts';
import { controlIntent } from './assistant-control.ts';
import { requireThat, type AssistantPort, type Event } from './assistant-contract.ts';
import type { AssistantStore } from '../persistence/assistant-store.ts';
import { messageFacts } from './assistant-window.ts';

type Generate = AssistantPort['generate'];
/** Serialize access to each role, not to the whole assistant. Reports use
 * the answer thread, and goal reviews use the decision thread. */
export function botSessions(instance: string, decisions: AssistantStore, signal: AbortSignal) {
  const tails = new Map<string, Promise<void>>();
  let extend: (() => void) | undefined;
  function bind(port: AssistantPort): AssistantPort {
    let batch: Event[] | undefined;
    let canSteer = false;
    const generate: Generate = async (request) => {
      const role = request.conversationId.includes(':answer:') ? 'answer' : 'decision';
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
      if (!request.restricted) return port.generate(bound);
      const prior = tails.get(role);
      const gate = Promise.withResolvers<void>();
      tails.set(role, gate.promise);
      try {
        await prior;
        signal.throwIfAborted();
        if (role !== 'decision' || !batch || !canSteer) return await port.generate(bound);
        const current = batch;
        let pending = Promise.resolve();
        let failed = false;
        let closed = false;
        const append = async () => {
          const { stamp, events } = decisions.inbox();
          if (closed || failed || current.some((e, i) => events[i]?.id !== e.id)) return;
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
            const result = await port.generate({
              ...bound,
              runId,
              conversationId: `assistant:decision:${runId}`,
              restricted: { instance, role, steerRun: request.runId },
              prompt:
                '答复会话转述的追加要求，按序并入 current，按最新更正返回一个最终决定。\n' +
                JSON.stringify(messageFacts(next)),
            });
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
            requireThat(result === `accepted:${runId}`, '未核实追加回执。', 409);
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
          result = await port.generate(bound);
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
        if (tails.get(role) === gate.promise) tails.delete(role);
      }
    };
    return {
      ...port,
      instance,
      generate,
      onSteerSupport: (available) => {
        canSteer = available;
      },
      onDecision: (events) => {
        batch = events;
      },
    };
  }
  return { bind, forwarded: () => extend?.() };
}

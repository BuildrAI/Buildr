import { receiptBatches, type ReceiptTurn } from './bot-receipt-batch.ts';
import { openRestrictedSession } from '@buildr-ai/buildr-harness';
import { randomUUID } from 'node:crypto';
import { restoreContext } from './assistant-restore.ts';
import { batchOf } from './assistant-context.ts';
import { controlIntent, quotedCancellation } from './assistant-control.ts';
import { requireThat, type Event } from './assistant-contract.ts';
import type { AssistantStore } from '../persistence/assistant-store.ts';
import { messageFacts } from './assistant-window.ts';

type Candidate = Omit<ReceiptTurn, 'resolve' | 'reject' | 'promise'> & { batch?: Event[] };
type Entry = Candidate & ReturnType<typeof Promise.withResolvers<string>>;

// The persistent sources are the relayed inbox and unconsumed task receipts.
// This queue owns only the model turn, never execution, report or archive I/O.
export function decisionLoop(instance: string, store: AssistantStore, signal: AbortSignal) {
  const session = openRestrictedSession(instance, 'decision', signal);
  const combine = receiptBatches(session);
  const queue: Entry[] = [];
  let running = false;
  let preferRelay = true;

  async function run(event: Entry) {
    const { request, start, batch, canSteer, review } = event;
    signal.throwIfAborted();
    requireThat(!review || review(), '待复核工作已变化。', 409);
    // Never discard an abort propagated by the calling host.
    const input = { ...request, signal: AbortSignal.any([signal, request.signal]) };
    if (!input.restricted) return start(input);
    if (review && event.scope && canSteer && event.join) return combine({ ...event, request: input }, queue);
    if (
      !batch ||
      !canSteer ||
      batch.some((e) => e.lastError || e.retryAt || e.input?.attachmentIds || restoreContext(e.input!)) ||
      controlIntent(batch[0]!.input!) ||
      quotedCancellation(batch[0]!.input!)
    )
      return session.startTurn(start, input);
    const original = batch.length;
    let closed = false;
    let pending = Promise.resolve();
    let uncertain = false;
    const append = async () => {
      if (closed || signal.aborted || batch[0]?.inFlight !== input.runId) return;
      const { stamp, events } = store.inbox();
      if (batch.some((e, i) => e.id !== events[i]?.id)) return;
      const additions: Event[] = [];
      for (const e of batchOf(events).slice(original)) {
        if (
          e.inFlight ||
          e.steering ||
          e.control ||
          e.lastError ||
          e.retryAt ||
          e.input?.attachmentIds ||
          restoreContext(e.input!) ||
          controlIntent(e.input!) ||
          quotedCancellation(e.input!)
        )
          break;
        additions.push(e);
      }
      // Never split a relay at an input, attachment or size boundary.
      if (
        !additions.length ||
        events.slice(original + additions.length).some((e) => e.relay === additions.at(-1)?.relay)
      )
        return;
      const prompt =
        '本轮追加，仅并入 current。按顺序结合原消息和最新更正，覆盖全部消息；多项独立新目标按 decisions 返回。不得只返回 standalone。\n' +
        JSON.stringify(additions.map(messageFacts));
      if (Buffer.byteLength(prompt) + Buffer.byteLength(input.prompt) > event.budget) return;
      const all = batch.concat(additions);
      if (
        !store.batch(
          stamp,
          all.map((e) => ({ ...e, steering: input.runId })),
          false,
          () => [],
        )
      )
        return;
      batch.push(...additions);
      for (const e of batch) e.steering = input.runId;
      const status = await session.steerTurn(input.runId, randomUUID(), prompt);
      if (status === 'not-active') {
        for (const e of batch) delete e.steering;
        requireThat(
          store.batch(stamp, batch, false, () => []),
          '追加状态已变化。',
          409,
        );
        batch.splice(original);
      }
    };
    // One fixed window. Completing early never waits for the timer.
    const timer = setTimeout(() => {
      pending = append().catch(() => {
        uncertain = true;
      });
    }, 2000);
    let result: string | undefined;
    try {
      result = await session.startTurn(start, input);
    } finally {
      clearTimeout(timer);
      closed = true;
      await pending;
      requireThat(
        !uncertain && (result !== undefined || batch.length === original),
        '追加结果未确认，未派发，请核对原消息。',
        409,
      );
    }
    return result;
  }

  async function consume() {
    running = true;
    try {
      while (queue.length) {
        const preferred = queue.findIndex((e) => !!e.batch === preferRelay);
        const [event] = queue.splice(Math.max(0, preferred), 1);
        preferRelay = !event!.batch;
        try {
          event!.resolve(await run(event!));
        } catch (error) {
          event!.reject(error);
        }
      }
    } finally {
      running = false;
    }
  }
  return (candidate: Candidate) => {
    const event = { ...candidate, ...Promise.withResolvers<string>() };
    queue.push(event);
    if (!running) void consume();
    return event.promise;
  };
}

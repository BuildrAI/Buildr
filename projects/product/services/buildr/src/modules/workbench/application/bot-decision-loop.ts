import { requireCurrentReview } from '../domain/assistant.ts';
import { steerWindow, receiptBatches, type ReceiptTurn } from './bot-receipt-batch.ts';
import { openRestrictedSession } from '@buildr-ai/buildr-harness';
import { randomUUID } from 'node:crypto';
import { batchOf } from './assistant-context.ts';
import { requireThat, type Event } from './assistant-contract.ts';
import type { AssistantStore } from '../persistence/assistant-store.ts';
import { messageFacts } from './assistant-window.ts';

type Candidate = Omit<ReceiptTurn, 'resolve' | 'reject' | 'promise'> & { batch?: Event[] };
type Entry = Candidate & ReturnType<typeof Promise.withResolvers<string>>;

// The persistent sources are the relayed inbox and unconsumed task receipts.
// This queue owns only the model turn, never execution, report or archive I/O.
export function sessionQueue(instance: string, store: AssistantStore, signal: AbortSignal, role: 'answer' | 'decision' = 'decision') {
  const session = openRestrictedSession(instance, role, signal);
  const combine = receiptBatches(session);
  const queue: Entry[] = [];
  let running = false;

  async function run(event: Entry) {
    const { request, start, batch, canSteer, review } = event;
    signal.throwIfAborted();
    requireCurrentReview(review);
    // Never discard an abort propagated by the calling host.
    const input = { ...request, signal: AbortSignal.any([signal, request.signal]) };
    if (!input.restricted) return start(input);
    if (review && event.scope && canSteer && event.join) return combine({ ...event, request: input }, queue);
    if (
      !batch ||
      !canSteer ||
      batch.some((e) => e.planRequest || e.lastError || e.retryAt || e.input?.attachmentIds || e.operation)
    )
      return session.startTurn(start, input);
    const original = batch.length;
    let uncertain = false;
    const append = async () => {
      if (signal.aborted || batch[0]?.inFlight !== input.runId) return;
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
          e.operation
        )
          break;
        additions.push(e);
      }
      // Never split a relay at an input, attachment or size boundary.
      if (
        !additions.length ||
        (role === 'decision' && events.slice(original + additions.length).some((e) => e.relay === additions.at(-1)?.relay))
      )
        return;
      const prompt =
        (batch[0]?.input?.mode === 'chat'
          ? '以下是同一轮追加的内容，合并更正后一并作答，不派发。\n'
          : role === 'answer'
          ? '本轮追加到 current，按顺序合并更正，答复全部有效消息。需要任何实际工作时 needsDecision:true。只返回一份答复 JSON。\n'
          : '本轮追加，仅并入 current。按顺序结合原消息和最新更正，覆盖全部消息；多项独立新目标按 decisions 返回。不得只返回 standalone。\n') +
        JSON.stringify(additions.map(e => ({
          ...messageFacts(e),
          ...(role === 'decision' && e.relay === e.id && {publicAnswer: store.events(['answer:' + e.id])[0]?.text}),
        })));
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
      // Keep the durable steer fence until the answer is published and the
      // entire relay is committed. A crash must not replay the additions.
      if (role === 'answer' && status === 'accepted') {
        for (const e of batch) delete e.steering;
      }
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
    const close = steerWindow(event, append, () => { uncertain = true; });
    let result: string | undefined;
    try {
      result = await session.startTurn(start, input);
    } finally {
      await close();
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
        const event = queue.shift()!;
        try {
          event.resolve(await run(event));
        } catch (error) {
          event.reject(error);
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

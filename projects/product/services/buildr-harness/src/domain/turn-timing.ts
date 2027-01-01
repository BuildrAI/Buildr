import type { TurnTimings } from '../contracts.ts';

// Both callbacks run in the Harness process. Keep monotonic timestamps private.
// A native retry or steer can open a second stream under the same run.
const streams = new WeakMap<TurnTimings, { completed?: number }>();
export function observeStream(timings: TurnTimings) {
  const stream: { completed?: number } = {};
  streams.set(timings, stream);
  return () => { stream.completed ??= performance.now(); };
}

export function observeTurnEnd(timings: TurnTimings, finalAt: number | undefined) {
  const now = performance.now();
  const completed = streams.get(timings)?.completed;
  if (completed !== undefined) timings.gatewayToTurnMs = Math.round(now - completed);
  if (finalAt !== undefined) timings.finalToTurnMs = Math.round(now - finalAt);
}

import { ModelAccessError } from './contracts.ts';
import { setTimeout as wait } from 'node:timers/promises';

type Cause = 'concurrency' | 'tokens' | 'requests' | 'quota' | 'unknown';
type Limit = { cause: Cause; delay: number };
const limits = new WeakMap<Response, Limit>();

// Provider adapters opt in only after recognizing an upstream rejection.
export function markRateLimit(response: Response, limit: Limit) {
  if (response.status === 429) limits.set(response, limit);
}

// Retry only a definite pre-stream rejection, inside the same tool-free
// request. Never re-run a turn, consume a receipt again or replace a lease.
export function restrictedRecovery() {
  const cooldown = new Map<string, number>();
  const active = new Map<string, number>();
  return async (key: string, signal: AbortSignal, send: () => Promise<Response>,
    observe: (reason: Cause, attempt: number, durationMs: number, retry: boolean, inFlight: number, advisedMs: number) => void) => {
    const now = Date.now();
    for (const [id, until] of cooldown) if (until <= now) cooldown.delete(id);
    const deadline = now + 62_000;
    for (let attempt = 1; ; attempt++) {
      while ((cooldown.get(key) ?? 0) > Date.now()) {
        const remaining = (cooldown.get(key) ?? 0) - Date.now();
        if (remaining > deadline - Date.now()) throw new ModelAccessError('model_rate_limited','上游限流，当前请求无法在等待预算内恢复。',429);
        await wait(Math.max(1, remaining) + Math.floor(Math.random()*350), undefined, {signal});
      }
      signal.throwIfAborted();
      active.set(key, (active.get(key) ?? 0) + 1);
      let response: Response;
      let inFlight: number;
      try {
        response = await send();
      } finally {
        inFlight = active.get(key)!;
        if (inFlight === 1) active.delete(key);
        else active.set(key, inFlight - 1);
      }
      const limit = limits.get(response);
      if (!limit) return response;
      const delay = Math.max(limit.delay, [2000, 6000, 16000, 16000][attempt - 1]!);
      const retry = limit.cause !== 'quota' && attempt <= 3 && Date.now() + delay + 350 <= deadline;
      observe(limit.cause, attempt, delay, retry, inFlight, limit.delay);
      if (limit.cause !== 'quota' && Number.isSafeInteger(delay))
        cooldown.set(key, Math.max(cooldown.get(key) ?? 0, Date.now() + delay));
      if (!retry) return response;
      await response.body?.cancel();
    }
  };
}

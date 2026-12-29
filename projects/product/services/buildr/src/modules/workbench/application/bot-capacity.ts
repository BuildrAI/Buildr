import type { AssistantPort } from './assistant-contract.ts';

type Generate = AssistantPort['generate'];
type Request = Parameters<Generate>[0];
type Waiting = { request: Request; foreground: boolean; admit: () => void };

/** Shared by one V2 host. Keep one slot free for a reply. Prefer at most
 * three replies in a row while background work is eligible. FIFO per class. */
export function botCapacity() {
  const queue: Waiting[] = [];
  const accounts = new Map<string, {total: number; background: number}>();
  let active = 0, background = 0, burst = 0;
  function pump() {
    while (active < 8) {
      const first = (foreground: boolean) => queue.findIndex(item => {
        if (item.foreground !== foreground) return false;
        const account = accounts.get(item.request.accountId);
        return (account?.total ?? 0) < 4 && (foreground || (background < 7 && (account?.background ?? 0) < 3));
      });
      const reply = first(true), work = first(false);
      const index = reply >= 0 && (work < 0 || burst < 3) ? reply : work;
      if (index === -1) return;
      burst = index === reply && work >= 0 ? burst + 1 : 0;
      queue.splice(index, 1)[0]!.admit();
    }
  }
  function bind(generate: Generate): Generate {
    return async (request) => {
      request.signal.throwIfAborted();
      // A steer belongs to a turn which already holds its slot.
      if (request.restricted?.steerRun) return generate(request);
      const waiting = performance.now();
      const id = request.accountId;
      const foreground = request.conversationId.startsWith('assistant:answer:');
      await new Promise<void>((resolve, reject) => {
        const item: Waiting = {
          request,
          foreground,
          admit() {
            request.signal.removeEventListener('abort', cancel);
            active++;
            const account = accounts.get(id) ?? {total:0, background:0};
            account.total++;
            if (!foreground) { account.background++; background++; }
            accounts.set(id, account);
            resolve();
          },
        };
        function cancel() {
          const index = queue.indexOf(item);
          if (index >= 0) queue.splice(index, 1);
          reject(request.signal.reason);
        }
        request.signal.addEventListener('abort', cancel, { once: true });
        queue.push(item);
        pump();
      });
      try {
        request.signal.throwIfAborted();
        const capacityMs = Math.round(performance.now() - waiting);
        const observe = request.onUsage;
        if (!observe) return await generate(request);
        return await generate({ ...request, onUsage(usage) {
          const timings = { ...usage.timings, capacityMs };
          observe({ ...usage, timings });
        } });
      } finally {
        active--;
        const account = accounts.get(id)!;
        if (!foreground) { account.background--; background--; }
        if (!--account.total) accounts.delete(id);
        pump();
      }
    };
  }
  return bind;
}

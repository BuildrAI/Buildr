import type { AssistantPort } from './assistant-contract.ts';

type Generate = AssistantPort['generate'];
type Request = Parameters<Generate>[0];
type Waiting = { request: Request; foreground: boolean; admit: () => void };

/** Shared by one V2 host. Keep one slot free for a reply. Among eligible
 * requests FIFO prevents an active foreground conversation starving work. */
export function botCapacity() {
  const queue: Waiting[] = [];
  const accounts = new Map<string, number>();
  let active = 0;
  function pump() {
    while (active < 8) {
      const index = queue.findIndex(
        ({ request, foreground }) =>
          (foreground || active < 7) && (accounts.get(request.accountId) ?? 0) < (foreground ? 4 : 3),
      );
      if (index === -1) return;
      queue.splice(index, 1)[0]!.admit();
    }
  }
  function bind(generate: Generate): Generate {
    return async (request) => {
      request.signal.throwIfAborted();
      // A steer belongs to a turn which already holds its slot.
      if (request.restricted?.steerRun) return generate(request);
      const id = request.accountId;
      await new Promise<void>((resolve, reject) => {
        const item: Waiting = {
          request,
          foreground: request.conversationId.startsWith('assistant:answer:'),
          admit() {
            request.signal.removeEventListener('abort', cancel);
            active++;
            accounts.set(id, (accounts.get(id) ?? 0) + 1);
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
        return await generate(request);
      } finally {
        active--;
        const left = accounts.get(id)! - 1;
        if (left) accounts.set(id, left);
        else accounts.delete(id);
        pump();
      }
    };
  }
  return bind;
}

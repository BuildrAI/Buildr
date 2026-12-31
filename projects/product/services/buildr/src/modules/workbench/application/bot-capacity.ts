import type { AssistantPort } from './assistant-contract.ts';

type Generate = AssistantPort['generate'];
type Request = Parameters<Generate>[0];
type Class = 'answer' | 'decision' | 'receipt';
type Waiting = { request: Request; kind: Class; admit: () => void };
type Counts = { total: number; work: number; receipts: number };
const empty = (): Counts => ({ total: 0, work: 0, receipts: 0 });

// Shared by one V2 host. Receipts (including reports) cannot take the last
// decision slot, and neither kind of work can take the last answer slot.
export function botCapacity() {
  const queue: Waiting[] = [];
  const accounts = new Map<string, Counts>();
  const active = empty();
  let answers = 0, decisions = 0;
  function pump() {
    while (active.total < 8) {
      const first = (kind: Class) => queue.findIndex(item => {
        if (item.kind !== kind) return false;
        const account = accounts.get(item.request.accountId);
        if ((account?.total ?? 0) >= 4) return false;
        if (kind === 'answer') return true;
        if (active.work >= 7 || (account?.work ?? 0) >= 3) return false;
        return kind === 'decision' || (active.receipts < 6 && (account?.receipts ?? 0) < 2);
      });
      // FIFO within each class. Bound overtaking at both choices; an
      // ineligible request never consumes a fairness turn.
      const reply = first('answer'), plan = first('decision'), review = first('receipt');
      const work = plan >= 0 && (review < 0 || decisions < 3) ? plan : review;
      const index = reply >= 0 && (work < 0 || answers < 3) ? reply : work;
      if (index === -1) return;
      answers = index === reply && work >= 0 ? answers + 1 : 0;
      if (index === work) decisions = index === plan && review >= 0 ? decisions + 1 : 0;
      queue.splice(index, 1)[0]!.admit();
    }
  }
  function bind(generate: Generate, source: 'user' | 'receipt' = 'user'): Generate {
    return async (request) => {
      request.signal.throwIfAborted();
      // A steer belongs to a turn which already holds its slot.
      if (request.restricted?.steerRun) return generate(request);
      const waiting = performance.now();
      const id = request.accountId;
      const kind = source === 'receipt' ? 'receipt' :
        request.conversationId.startsWith('assistant:answer:') ? 'answer' : 'decision';
      const count = (account: Counts, delta: number) => {
        for (const counts of [active, account]) {
          counts.total += delta;
          if (kind !== 'answer') counts.work += delta;
          if (kind === 'receipt') counts.receipts += delta;
        }
      };
      await new Promise<void>((resolve, reject) => {
        const item: Waiting = {
          request,
          kind,
          admit() {
            request.signal.removeEventListener('abort', cancel);
            const account = accounts.get(id) ?? empty();
            count(account, 1);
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
        const account = accounts.get(id)!;
        count(account, -1);
        if (!account.total) accounts.delete(id);
        pump();
      }
    };
  }
  return bind;
}

// Each batch gets a fresh port. Local queueing is not a submission. Keep the
// checkpoint out of the Harness payload and never claim an in-turn steer.
export function scheduledPort(port: AssistantPort, limit: ReturnType<typeof botCapacity>): AssistantPort {
  let pending: { run: string; claim(): void } | undefined;
  let review: { run: string; timeoutMs: number; controller: AbortController } | undefined;
  const submit: Generate = async request => {
    if (pending && !request.restricted?.steerRun) {
      if (pending.run !== request.runId) throw Error('生成批次已变化。');
      pending.claim();
      pending = undefined;
    }
    // Queue time is not model time. Only the admitted primary turn starts
    // the clock. Steers inherit that turn's signal and cannot reset it.
    if (!review || request.restricted?.steerRun || review.run !== request.runId)
      return port.generate(request);
    const { controller, timeoutMs } = review;
    review = undefined;
    const timer = setTimeout(() => controller.abort(new DOMException('Review timed out', 'TimeoutError')), timeoutMs);
    timer.unref();
    try { return await port.generate(request); }
    finally { clearTimeout(timer); }
  };
  return {
    ...port,
    reviewSignal(run, timeoutMs) {
      review = { run, timeoutMs, controller: new AbortController() };
      return review.controller.signal;
    },
    onSubmit(run, claim) { pending = { run, claim }; },
    generate: limit(submit),
    generateBackground: limit(submit, 'receipt'),
  };
}

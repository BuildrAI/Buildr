export function temporary(error: unknown) {
  return (
    error instanceof TypeError ||
    error instanceof SyntaxError ||
    (error instanceof Error &&
      (error.name === 'TimeoutError' || [502, 503, 504].includes((error as { status?: number }).status ?? 0)))
  );
}

// Never use this for controls. Uploads are identified by content and id;
// messages additionally need a negative receipt before another submission.
export async function recover<T>(
  send: () => Promise<T>,
  accepted?: () => Promise<boolean>,
  wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)),
  source: Source = accepted ? 'messages' : 'attachments',
) {
  const started = performance.now();
  let failure: unknown;
  const delays = [0, 500, 1500, 3000, 5000, 5000, 5000, 5000, 5000];
  for (const [index, delay] of delays.entries()) {
    if (delay && performance.now() - started >= quietMs) break;
    if (delay) await wait(delay);
    try {
      if (delay && accepted && (await accepted())) {
        trace(source);
        return;
      }
      if (index === delays.length - 1 && accepted) break;
      const result = await send();
      if (delay) trace(source);
      return result;
    } catch (error) {
      trace(source, error);
      if (!interrupted(error)) throw error;
      failure = error;
    }
  }
  throw failure;
}

export const quietMs = 30_000;
type Source = 'state' | 'bindings' | 'choices' | 'goal' | 'panel' | 'receipt' | 'messages' | 'attachments';
const diagnosticKey = 'buildr.assistant.network.v1';
// Fixed fields only: never serialize an exception, request URL, payload or identifier.
export function trace(source: Source, error?: unknown) {
  try {
    const status = (error as { status?: number })?.status;
    const kind =
      error === undefined
        ? 'restored'
        : Number.isInteger(status)
          ? `http-${status}`
          : error instanceof Error && error.name === 'TimeoutError'
            ? 'timeout'
            : error instanceof SyntaxError
              ? 'invalid-response'
              : 'transport';
    const events = JSON.parse(sessionStorage.getItem(diagnosticKey) ?? '[]');
    sessionStorage.setItem(diagnosticKey, JSON.stringify([...events.slice(-39), { at: Date.now(), source, kind }]));
  } catch {
    /* optional diagnostics */
  }
}
export function interrupted(error: unknown) {
  return temporary(error) || (error as { code?: string })?.code === 'session_forbidden';
}
export function outage(source: Source, report: (message: string) => void, message: string) {
  let since: number | undefined;
  return (error?: unknown) => {
    if (error === undefined) {
      if (since !== undefined) trace(source);
      since = undefined;
      report('');
      return;
    }
    trace(source, error);
    if (!interrupted(error)) {
      since = undefined;
      report(error instanceof Error ? error.message : '读取失败，请检查服务。');
      return;
    }
    since ??= performance.now();
    if (performance.now() - since >= quietMs) report(message);
  };
}

// Only for observers, never for writes. Abort stale reads when the selection changes.
export function observeRead<T>(
  source: Source,
  read: (signal: AbortSignal) => Promise<T>,
  apply: (result: T) => void,
  report: (message: string) => void,
  message: string,
  delay = 0,
) {
  const controller = new AbortController();
  const status = outage(source, report, message);
  let timer: number,
    backoff = 500;
  const run = async () => {
    let result: T;
    try {
      result = await read(AbortSignal.any([controller.signal, AbortSignal.timeout(15000)]));
    } catch (error) {
      if (controller.signal.aborted) return;
      status(error);
      if (interrupted(error)) {
        timer = window.setTimeout(run, backoff);
        backoff = Math.min(5000, backoff * 2);
      }
      return;
    }
    if (!controller.signal.aborted) {
      status();
      apply(result);
    }
  };
  timer = window.setTimeout(run, delay);
  return () => {
    controller.abort();
    clearTimeout(timer);
  };
}

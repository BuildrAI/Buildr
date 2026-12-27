/** Shared across the embedded and standalone clients. Never store URLs or error text. */
export const reconnecting = '连接暂时中断，正在自动重连。';
export const uncertain = '操作结果尚未确认，请核对后再操作。';
const temporaryCodes = new Set([
  'app_starting',
  'agent_service_aligning',
  'app_shutting_down',
  'agent_process_switching',
  'agent_process_activation_pending',
  'agent_first_send_result_unknown',
  'transport_interrupted',
]);
export function transient(error: unknown) {
  const e = error as { status?: number; code?: string; name?: string };
  if (e?.status) return [502, 503, 504].includes(e.status) && (!e.code || temporaryCodes.has(e.code));
  return (
    error instanceof TypeError ||
    error instanceof SyntaxError ||
    e?.name === 'TimeoutError' ||
    e?.code === 'transport_interrupted'
  );
}
function record(stage: 'read' | 'write' | 'restored' | 'quit' | 'restart', error?: unknown) {
  try {
    const key = 'buildr.network.v1';
    const status = (error as { status?: number })?.status;
    const kind = status === 502 || status === 503 || status === 504 ? status : error ? 'transport' : 'ok';
    const prior = JSON.parse(sessionStorage.getItem(key) ?? '[]');
    sessionStorage.setItem(key, JSON.stringify([...prior.slice(-39), { at: Date.now(), stage, kind }]));
  } catch {
    /* diagnostics are optional */
  }
}
const lifetime = new AbortController();
const warnings = new Set<symbol>();
let notice: HTMLElement | undefined;
function display() {
  if (typeof document === 'undefined' || !document.body?.append) return;
  if (!warnings.size && !lifetime.signal.aborted) {
    notice?.remove();
    notice = undefined;
    return;
  }
  if (!notice) {
    notice = document.createElement('div');
    notice.setAttribute('role', 'status');
    notice.style.cssText =
      'position:fixed;top:12px;left:50%;transform:translateX(-50%);z-index:9999;padding:8px 16px;background:Canvas;color:CanvasText;border-radius:8px;box-shadow:0 2px 12px #0002';
    document.body.append(notice);
  }
  notice.textContent = lifetime.signal.aborted ? '本机服务已退出。' : reconnecting;
}
export const exited = lifetime.signal;
const waiting = new Set<() => void>();
function applyLifecycle(event: 'quit' | 'restart' | 'ready') {
  if (event === 'quit') {
    lifetime.abort(new DOMException('本机服务已退出。', 'AbortError'));
    record('quit');
    display();
    return;
  }
  if (event === 'restart') {
    record('restart');
    return;
  }
  for (const resume of waiting) resume();
}
let channel: BroadcastChannel | undefined;
if (typeof window !== 'undefined' && typeof window.BroadcastChannel === 'function') {
  channel = new BroadcastChannel('buildr.web.lifecycle.v1');
  channel.onmessage = ({ data }) => {
    if (data === 'quit' || data === 'restart' || data === 'ready') applyLifecycle(data);
  };
}
export function lifecycle(event: 'quit' | 'restart' | 'ready') {
  applyLifecycle(event);
  try {
    channel?.postMessage(event);
  } catch {
    /* Local recovery remains available. */
  }
}
export function pause(ms: number, signal: AbortSignal, wakeOnReady = false) {
  return new Promise<void>((resolve, reject) => {
    signal.throwIfAborted();
    const clear = () => {
      clearTimeout(timer);
      waiting.delete(done);
      signal.removeEventListener('abort', abort);
    };
    const abort = () => {
      clear();
      reject(signal.reason);
    };
    const done = () => {
      clear();
      resolve();
    };
    const timer = setTimeout(done, ms);
    if (wakeOnReady) waiting.add(done);
    signal.addEventListener('abort', abort, { once: true });
  });
}
export async function safeRead<T>(read: (signal: AbortSignal) => Promise<T>, caller?: AbortSignal | null) {
  const signal = caller ? AbortSignal.any([caller, lifetime.signal]) : lifetime.signal;
  const key = Symbol();
  let warning: ReturnType<typeof setTimeout> | undefined,
    delay = 500;
  try {
    for (;;) {
      signal.throwIfAborted();
      try {
        const value = await read(AbortSignal.any([signal, AbortSignal.timeout(15000)]));
        signal.throwIfAborted();
        if (warning) record('restored');
        return value;
      } catch (error) {
        signal.throwIfAborted();
        if (!transient(error)) throw error;
        record('read', error);
        warning ??= setTimeout(() => {
          warnings.add(key);
          display();
        }, 30000);
        await pause(delay, signal, true);
        delay = Math.min(5000, delay * 2);
      }
    }
  } finally {
    clearTimeout(warning);
    if (warnings.delete(key)) display();
  }
}
export function writeFailure(error: unknown) {
  if (!transient(error)) return error;
  record('write', error);
  const e = error as { status?: number; code?: string };
  return Object.assign(new Error(uncertain), {
    status: e.status,
    code: e.status ? e.code : 'transport_interrupted',
  });
}
export function checkActive() {
  lifetime.signal.throwIfAborted();
}

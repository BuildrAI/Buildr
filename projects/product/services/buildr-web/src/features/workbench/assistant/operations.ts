// One ledger per assistant in this tab, including callbacks from a previous mount.
const ledgers = new Map<string, ReturnType<typeof createLedger>>();
export function operationLedger(suffix: string) {
  const key = 'buildr.assistant.operations.v1' + suffix;
  if (!ledgers.has(key)) ledgers.set(key, createLedger(key));
  return ledgers.get(key)!;
}

export function discussionKey(action: 'ask' | 'handoff' | 'archive', task: string) {
  return `${action}:${task}`;
}

// Distinguish independent new discussions without retaining the question or file names.
export async function openKey(scope: string, text: string, files: {id:string}[], replyTo?: string) {
  const input = JSON.stringify([scope, text.trim(), files.map(f => f.id), ...(replyTo ? [replyTo] : [])]);
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(input));
  return 'open:' + btoa(String.fromCharCode(...new Uint8Array(bytes)));
}

export type Receipt = {id: string; confirmed: boolean; registered?: boolean; fenced?: boolean};
const labels = { control: '任务控制', restore: '恢复', discard: '丢弃', discussion: '讨论' };
type Route = keyof typeof labels;
export const bannerMs = 30_000;
export type ReceiptItem = { id: string; label: string; until: number; registered?: boolean };
export function receiptView(items: ReceiptItem[], now = Date.now()) {
  const fresh = items.filter(item => item.until > now && item.until <= now + bannerMs);
  return { count: fresh.length, next: Math.min(...fresh.map(item => item.until - now)),
    interval: fresh.length ? 3000 : 60000 };
}
export function createLedger(key: string) {
  const pending = new Map<string, string>();
  const sending = new Set<string>();
  const details = new Map<string, ReceiptItem>();
  const listeners = new Set<() => void>();
  try {
    for (const id of JSON.parse(sessionStorage.getItem(key) ?? '[]'))
      if (typeof id === 'string' && /^[a-f0-9-]{36}$/.test(id)) pending.set(id, '');
    // Keep the original id list readable by older clients. Never infer a target from it.
    for (const [id, target] of Object.entries(JSON.parse(sessionStorage.getItem(key + ':targets') ?? '{}')))
      if (pending.has(id) && typeof target === 'string') pending.set(id, target);
  } catch { /* Memory only. */ }
  // Legacy ids have no reliable timestamp. Keep them accessible without restarting a banner.
  for (const id of pending.keys()) details.set(id, { id, label: '历史操作', until: 0 });
  try {
    for (const [id, value] of Object.entries(JSON.parse(sessionStorage.getItem(key + ':notices') ?? '{}'))) {
      const item = value as ReceiptItem;
      if (details.has(id) && item && Number.isSafeInteger(item.until) && Object.values(labels).includes(item.label))
        details.set(id, { id, label: item.label, until: item.until });
    }
  } catch { /* Incomplete metadata must not discard ids. */ }
  const snapshot = () => [...pending].filter(([id]) => !sending.has(id)).map(([,target]) => target);
  let unknown = snapshot();
  let items = [...details.values()];
  function notify() {
    items = [...details.values()].filter(item => !sending.has(item.id));
    listeners.forEach(listener => listener());
  }
  function publish() {
    try {
      if (retiredLedgers.has(key)) return;
      sessionStorage.setItem(key, JSON.stringify([...pending.keys()]));
      sessionStorage.setItem(key + ':targets', JSON.stringify(Object.fromEntries(pending)));
      sessionStorage.setItem(key + ':notices', JSON.stringify(Object.fromEntries(details)));
    } catch { /* Memory only. */ }
    unknown = snapshot();
    notify();
  }
  function settle(id: string, resolved: boolean) {
    const wasSending = sending.delete(id);
    if (resolved) {
      pending.delete(id);
      details.delete(id);
    } else if (wasSending) {
      details.get(id)!.until = Date.now() + bannerMs;
    }
    publish();
  }
  return {
    subscribe(notify: () => void) {
      listeners.add(notify);
      return () => { listeners.delete(notify); };
    },
    snapshot: () => unknown,
    items: () => items,
    begin(id: string, target = '', route: Route = 'control') {
      if (target && [...pending.values()].includes(target)) return false;
      pending.set(id, target);
      sending.add(id);
      details.set(id, { id, label: labels[route], until: 0 });
      publish();
      return true;
    },
    settle,
    async reconcile(signal: AbortSignal, read: (id: string, signal: AbortSignal, handoff: boolean) => Promise<Receipt>) {
      await Promise.all([...pending.keys()].map(async id => {
        if (sending.has(id) || signal.aborted) return;
        const bounded = AbortSignal.any([signal, AbortSignal.timeout(10000)]);
        const handoff = pending.get(id)?.startsWith('handoff:') === true;
        const receipt = await read(id, bounded, handoff).catch(() => undefined);
        if (bounded.aborted || !pending.has(id)) return;
        if (handoff && receipt?.id === id && receipt.confirmed === false &&
            receipt.registered === false && receipt.fenced === true) return settle(id, true);
        if (receipt?.id === id && receipt.confirmed === true) return settle(id, true);
        const item = details.get(id)!;
        const registered = receipt?.id === id && receipt.confirmed === false ? receipt.registered : undefined;
        if (item.registered !== registered) {
          details.set(id, { ...item, registered });
          notify();
        }
      }));
    },
  };
}

const retiredLedgers = new Set<string>();
export function forgetOperations(suffix:string) {
  const key = 'buildr.assistant.operations.v1'+suffix;
  retiredLedgers.add(key);
  ledgers.delete(key);
}

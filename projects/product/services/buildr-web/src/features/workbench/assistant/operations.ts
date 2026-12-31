// One ledger per assistant in this tab, including callbacks from a previous mount.
const ledgers = new Map<string, ReturnType<typeof createLedger>>();
export function operationLedger(suffix: string) {
  const key = 'buildr.assistant.operations.v1' + suffix;
  if (!ledgers.has(key)) ledgers.set(key, createLedger(key));
  return ledgers.get(key)!;
}

export function discussionKey(action: 'ask' | 'handoff', task: string) {
  return `${action}:${task}`;
}

// Distinguish independent new discussions without retaining the question or file names.
export async function openKey(scope: string, text: string, files: {id:string}[]) {
  const input = JSON.stringify([scope, text.trim(), files.map(f => f.id)]);
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(input));
  return 'open:' + btoa(String.fromCharCode(...new Uint8Array(bytes)));
}

type Receipt = {id: string; confirmed: boolean};
export function createLedger(key: string) {
  const pending = new Map<string, string>();
  const sending = new Set<string>();
  const listeners = new Set<() => void>();
  try {
    for (const id of JSON.parse(sessionStorage.getItem(key) ?? '[]'))
      if (typeof id === 'string' && /^[a-f0-9-]{36}$/.test(id)) pending.set(id, '');
    // Keep the original id list readable by older clients. Never infer a target from it.
    for (const [id, target] of Object.entries(JSON.parse(sessionStorage.getItem(key + ':targets') ?? '{}')))
      if (pending.has(id) && typeof target === 'string') pending.set(id, target);
  } catch { /* Memory only. */ }
  const snapshot = () => [...pending].filter(([id]) => !sending.has(id)).map(([,target]) => target);
  let unknown = snapshot();
  function publish() {
    try {
      sessionStorage.setItem(key, JSON.stringify([...pending.keys()]));
      sessionStorage.setItem(key + ':targets', JSON.stringify(Object.fromEntries(pending)));
    } catch { /* Memory only. */ }
    unknown = snapshot();
    listeners.forEach(notify => notify());
  }
  function settle(id: string, resolved: boolean) {
    sending.delete(id);
    if (resolved) pending.delete(id);
    publish();
  }
  return {
    subscribe(notify: () => void) {
      listeners.add(notify);
      return () => { listeners.delete(notify); };
    },
    snapshot: () => unknown,
    begin(id: string, target = '') {
      if (target && [...pending.values()].includes(target)) return false;
      pending.set(id, target);
      sending.add(id);
      publish();
      return true;
    },
    settle,
    async reconcile(signal: AbortSignal, read: (id: string, signal: AbortSignal) => Promise<Receipt>) {
      await Promise.all([...pending.keys()].map(async id => {
        if (sending.has(id) || signal.aborted) return;
        const bounded = AbortSignal.any([signal, AbortSignal.timeout(10000)]);
        const receipt = await read(id, bounded).catch(() => undefined);
        if (!signal.aborted && receipt?.id === id && receipt.confirmed === true && pending.has(id)) settle(id, true);
      }));
    },
  };
}

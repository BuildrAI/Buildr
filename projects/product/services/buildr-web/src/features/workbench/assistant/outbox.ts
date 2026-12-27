import { localStore } from './localStore.ts';
import type { Attachment } from './draft';
import { interrupted, recover, trace } from './recovery.ts';

export type Pending = {
  id: string;
  body: { text: string };
  files: Attachment[];
  created: number;
  until: number;
  version: number;
  uploaded: Record<string, number>;
  phase: 'queued' | 'uploading' | 'sending' | 'waiting' | 'failed';
  error?: string;
  attempted?: boolean;
};
export const lifetime = 5 * 60_000;
export function queued(id: string, body: Pending['body'], files: Attachment[]): Pending {
  const created = Date.now();
  return { id, body, files, created, until: created + lifetime, version: 0, uploaded: {}, phase: 'queued' };
}

// Each transaction owns the complete snapshot, including structured-cloned File handles.
// A cancellation in any tab invalidates even an upload already in progress.
export function outbox(profile: string) {
  const name = 'buildr.assistant.outbox.v1:' + profile;
  const start = localStore(name, 'messages', (db) =>
    db.createObjectStore('messages', { keyPath: 'id' }).createIndex('created', 'created'),
  );
  async function transaction<T>(
    mode: IDBTransactionMode,
    run: (store: IDBObjectStore, result: (value: T) => void) => void,
  ) {
    const tx = await start(mode);
    return new Promise<T>((resolve, reject) => {
      let value: T;
      tx.oncomplete = () => resolve(value);
      tx.onabort = () => reject(tx.error);
      run(tx.objectStore('messages'), (v) => {
        value = v;
      });
    });
  }
  return {
    name,
    list: () =>
      transaction<Pending[]>('readonly', (store, done) => {
        const req = store.index('created').getAll();
        req.onsuccess = () => done(req.result);
      }),
    add: (item: Pending) =>
      transaction<void>('readwrite', (store) => {
        store.add(item);
      }),
    change: (item: Pending, next?: Pending) =>
      transaction<boolean>('readwrite', (store, done) => {
        const req = store.get(item.id);
        req.onsuccess = () => {
          if (req.result?.version !== item.version) return done(false);
          if (next) store.put(next);
          else store.delete(item.id);
          done(true);
        };
      }),
  };
}

type Transport = {
  received: (id: string) => Promise<boolean>;
  upload: (file: Attachment) => Promise<void>;
  send: (id: string, body: object) => Promise<void>;
};
// On failure the composer still owns the original draft, not a volatile queue.
export async function enqueueOrSend(item: Pending, add: ReturnType<typeof outbox>['add'], api: Transport, remember: () => void) {
  try {
    await add(item);
    return true;
  } catch (error) {
    if (error instanceof DOMException && error.name === 'ConstraintError')
      throw Error('这条消息已在待发队列中，请核对发送状态。');
  }
  remember();
  if (await api.received(item.id)) return false;
  for (const file of item.files) await recover(() => api.upload(file));
  await recover(() => api.send(item.id, item.body), () => api.received(item.id));
  return false;
}

export async function deliver(item: Pending, change: ReturnType<typeof outbox>['change'], api: Transport) {
  async function update(patch: Partial<Pending>) {
    const next = { ...item, ...patch, version: item.version + 1 };
    if (!(await change(item, next))) return false;
    item = next;
    return true;
  }
  const expired = () => Date.now() >= item.until;
  const timeout = () => update({ phase: 'failed', error: '等待超时，已停止自动发送' });
  let source: 'messages' | 'attachments' | 'receipt' = 'receipt';
  try {
    if (await api.received(item.id)) return change(item);
    for (const file of item.files) {
      if (expired()) return timeout();
      const age = Date.now() - item.uploaded[file.id];
      if (age >= 0 && age < 23 * 3600000) continue;
      source = 'attachments';
      if (!(await update({ phase: 'uploading' }))) return false;
      await api.upload(file);
      if (!(await update({ uploaded: { ...item.uploaded, [file.id]: Date.now() } }))) return false;
    }
    if (expired()) return timeout();
    source = 'messages';
    if (!(await update({ phase: 'sending', attempted: true }))) return false;
    await api.send(item.id, item.body);
    return change(item);
  } catch (e) {
    trace(source, e);
    if (interrupted(e)) return expired() ? timeout() : update({ phase: 'waiting' });
    return update({ phase: 'failed', error: e instanceof Error ? e.message : '请核对后重试', uploaded: {} });
  }
}

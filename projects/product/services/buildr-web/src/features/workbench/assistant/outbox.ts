import { localStore } from './localStore.ts';
import type { Attachment } from './draft';
import { interrupted, recover, trace } from './recovery.ts';

export type Pending = {
  id: string;
  body: { text: string; goal?: string; task?: string; replyTo?: string };
  retryUploadAt?: number;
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
// Only defer uploads that have not reached message submission. A pending receipt
// is an ordering barrier; related tasks, goals and replies cannot overtake.
export function nextPending(rows: Pending[], now = Date.now()) {
  const deferred: Pending[] = [];
  for (const row of rows) {
    if (row.phase === 'failed') continue;
    if (row.phase === 'waiting' && !row.attempted && (row.retryUploadAt ?? 0) > now && row.until > now) {
      deferred.push(row);
      continue;
    }
    const {goal, task, replyTo} = row.body;
    if (!deferred.some(({body, id}) => (goal && goal === body.goal) || (task && task === body.task) ||
      (replyTo && (replyTo === body.replyTo || replyTo === id)))) return row;
    deferred.push(row);
  }
}

export async function checkReceipt(read: () => Promise<boolean>, wait?: (ms: number) => Promise<void>) {
  try {
    const accepted = await recover(read, undefined, wait, 'receipt');
    if (typeof accepted === 'boolean') return accepted;
  } catch (error) {
    if (!interrupted(error)) throw error;
  }
  throw Error('暂时无法确认消息是否送达，已保留草稿。重试时会先核对回执。');
}

// On failure the composer still owns the original draft, not a volatile queue.
export async function enqueueOrSend(item: Pending, add: ReturnType<typeof outbox>['add'], api: Transport, remember: () => void, wait?: (ms: number) => Promise<void>) {
  try {
    await add(item);
    return true;
  } catch (error) {
    if (error instanceof DOMException && error.name === 'ConstraintError')
      throw Error('这条消息已在待发队列中，请核对发送状态。');
  }
  remember();
  if (await checkReceipt(() => api.received(item.id), wait)) return false;
  for (const file of item.files) {
    try {
      await recover(() => api.upload(file));
    } catch (error) {
      if (!interrupted(error)) throw error;
      throw Error(`“${file.name}”上传中断，消息未提交。已保留草稿，请重试。`);
    }
  }
  try {
    await recover(() => api.send(item.id, item.body), () => api.received(item.id));
  } catch (error) {
    if (!interrupted(error)) throw error;
    throw Error('消息送达状态未确认，已保留草稿。重试时会先核对回执。');
  }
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
  const timeout = () => update({ phase: 'failed', error: item.attempted ? '回执未确认，已停止自动重试' : '等待超时，已停止自动发送' });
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
    if (interrupted(e)) return expired() ? timeout() : update({
      phase: 'waiting',
      retryUploadAt: source === 'attachments' && !item.attempted ? Date.now() + 3000 : undefined,
    });
    return update({ phase: 'failed', error: e instanceof Error ? e.message : '请核对后重试', uploaded: {} });
  }
}

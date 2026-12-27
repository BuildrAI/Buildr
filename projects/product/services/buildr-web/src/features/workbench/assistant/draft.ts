import type { Goal } from './api';
export type Attachment = { id: string; file: File; name: string; size: number; mimeType: string };
export type FileRef = Omit<Attachment, 'file'>;
export type Attempt = { key: string; id: string; snapshot: string };
export type Draft = {
  text: string;
  files: FileRef[];
  goal?: Goal;
  material?: string;
  continuing?: string;
  review: boolean;
  reply?: { id: string; summary: string };
  attempt?: Attempt;
  staged?: Record<string, number>;
};
const key = 'buildr.assistant.draft.v1';
export function readDraft(profile: string): Draft {
  try {
    const value = JSON.parse(sessionStorage.getItem(key + profile) ?? 'null');
    if (
      typeof value?.text === 'string' &&
      Array.isArray(value.files) &&
      value.files.every((f: FileRef) => typeof f?.id === 'string' && typeof f.name === 'string')
    )
      return value;
  } catch {
    /* storage may be disabled */
  }
  return { text: '', files: [], review: false };
}
export function saveDraft(profile: string, value: Draft) {
  try {
    if (value.text || value.files.length || value.attempt) sessionStorage.setItem(key + profile, JSON.stringify(value));
    else sessionStorage.removeItem(key + profile);
    return true;
  } catch {
    return false;
  }
}

// Never put original bytes into synchronous Web Storage. Session entries only
// reference random file ids. Sweep leftovers from closed tabs on the next open.
let database: Promise<IDBDatabase> | undefined;
function open() {
  return (database ??= new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open('buildr-assistant-drafts', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('files').createIndex('saved', 'saved');
    request.onerror = () => reject(request.error);
    request.onsuccess = () => resolve(request.result);
  }));
}
export async function changeFiles(add: Attachment[], remove: string[]) {
  const db = await open();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction('files', 'readwrite');
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error);
    const store = tx.objectStore('files');
    for (const id of remove) store.delete(id);
    for (const { id, file } of add) store.put({ file, saved: Date.now() }, id);
    const old = store.index('saved').openCursor(IDBKeyRange.upperBound(Date.now() - 86400000));
    old.onsuccess = () => {
      const cursor = old.result;
      if (cursor) {
        cursor.delete();
        cursor.continue();
      }
    };
  });
}
export async function restoreFiles(refs: FileRef[]) {
  const db = await open();
  return Promise.all(
    refs.map(
      (ref) =>
        new Promise<Attachment>((resolve, reject) => {
          const req = db.transaction('files').objectStore('files').get(ref.id);
          req.onerror = () => reject(req.error);
          req.onsuccess = () => {
            const file = req.result?.file;
            if (file instanceof File && file.name === ref.name && file.size === ref.size) resolve({ ...ref, file });
            else reject(Error('附件不可用'));
          };
        }),
    ),
  );
}

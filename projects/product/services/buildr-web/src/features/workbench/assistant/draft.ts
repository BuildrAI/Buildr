import { localStore } from './localStore.ts';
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
  reply?: { id: string; summary: string; readingIndex?: number };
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
const start = localStore('buildr-assistant-drafts', 'files', (db) =>
  db.createObjectStore('files').createIndex('saved', 'saved'),
);
export async function changeFiles(add: Attachment[], remove: string[]) {
  const tx = await start('readwrite');
  await new Promise<void>((resolve, reject) => {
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
// A File selected from disk can lose its backing path while its thumbnail remains visible.
export async function snapshotFile(file: File) {
  try {
    const bytes = await file.arrayBuffer();
    if (bytes.byteLength !== file.size) throw Error();
    return new File([bytes], file.name, { type: file.type, lastModified: file.lastModified });
  } catch {
    throw Error(`无法读取“${file.name}”，请重新添加该附件。`);
  }
}

export async function snapshotFiles(items: Attachment[]) {
  const available: Attachment[] = [], missing: FileRef[] = [];
  for (const {file, ...ref} of items) {
    try {
      available.push({ ...ref, file: await snapshotFile(file) });
    } catch {
      missing.push(ref);
    }
  }
  return { available, missing };
}

export async function restoreFiles(refs: FileRef[]) {
  const tx = await start('readonly');
  const results = await Promise.allSettled(
    refs.map(
      (ref) =>
        new Promise<Attachment>((resolve, reject) => {
          const req = tx.objectStore('files').get(ref.id);
          req.onerror = () => reject(req.error);
          req.onsuccess = () => {
            const file = req.result?.file;
            if (file instanceof File && file.name === ref.name && file.size === ref.size) resolve({ ...ref, file });
            else reject(Error('附件不可用'));
          };
        }),
    ),
  );
  const items: Attachment[] = [], absent: FileRef[] = [];
  results.forEach((result, i) => {
    if (result.status === 'fulfilled') items.push(result.value);
    else absent.push(refs[i]);
  });
  const { available, missing } = await snapshotFiles(items);
  return { available, missing: [...absent, ...missing] };
}

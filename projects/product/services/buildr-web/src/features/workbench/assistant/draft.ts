import { localStore } from './localStore.ts';
import type { Goal } from './api';
export type Attachment = { id: string; file: File; name: string; size: number; mimeType: string };
export type FileRef = Omit<Attachment, 'file'>;
export type Attempt = { key: string; id: string; snapshot: string; keepMissing?: boolean };
export type Draft = {
  workspace?: string;
  pendingDiscussionGoal?: string;
  text: string;
  files: FileRef[];
  unavailable?: FileRef[];
  goal?: Goal;
  material?: string;
  continuing?: string;
  review: boolean;
  reply?: { id: string; summary: string };
  attempt?: Attempt;
  staged?: Record<string, number>;
};
const keys = { chat: 'buildr.assistant.draft.v1', discussion: 'buildr.assistant.discussion.draft.v1:' };
export function readDraft(profile: string, kind: keyof typeof keys = 'chat'): Draft {
  try {
    const value = JSON.parse(sessionStorage.getItem(keys[kind] + profile) ?? 'null');
    if (
      typeof value?.text === 'string' &&
      Array.isArray(value.files) &&
      (value.unavailable === undefined || (Array.isArray(value.unavailable) && value.unavailable.every((f: FileRef) => typeof f?.id === 'string' && typeof f.name === 'string'))) &&
      value.files.every((f: FileRef) => typeof f?.id === 'string' && typeof f.name === 'string')
    )
      return value;
  } catch {
    /* storage may be disabled */
  }
  return { text: '', files: [], review: false };
}
export function saveDraft(profile: string, value: Draft, kind: keyof typeof keys = 'chat') {
  try {
    if ([...retired].some(suffix=>profile.endsWith(suffix))) return false;
    if (value.text || value.files.length || value.unavailable?.length || value.attempt || (kind === 'discussion' && value.reply)) sessionStorage.setItem(keys[kind] + profile, JSON.stringify(value));
    else sessionStorage.removeItem(keys[kind] + profile);
    return true;
  } catch {
    return false;
  }
}

// Never put original bytes into synchronous Web Storage. Session entries only
// reference random file ids. Age alone cannot prove a different tab has released a file.
const start = localStore('buildr-assistant-drafts', 'files', (db) =>
  db.createObjectStore('files').createIndex('saved', 'saved'),
);
export async function changeFiles(add: Attachment[], remove: string[], suffix = '') {
  const records = await Promise.all(add.map(async ({id, file}) => ({
    id, bytes: await file.arrayBuffer(), name: file.name, type: file.type, lastModified: file.lastModified,
  })));
  const tx = await start('readwrite');
  if (retired.has(suffix)) throw Error('助手已删除。');
  await new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error);
    const store = tx.objectStore('files');
    for (const id of remove) store.delete(suffix + id);
    for (const {id, ...record} of records) store.put(record, suffix + id);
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

async function readFiles(refs: FileRef[], suffix = '') {
  const tx = await start('readonly');
  const results = await Promise.allSettled(
    refs.map(
      (ref) =>
        new Promise<Attachment>((resolve, reject) => {
          const req = tx.objectStore('files').get(suffix + ref.id);
          req.onerror = () => reject(req.error);
          req.onsuccess = () => {
            const record = req.result;
            // Existing drafts use File, new drafts own the bytes, not a backing file handle.
            const file = record?.bytes instanceof ArrayBuffer && typeof record.name === 'string'
              ? new File([record.bytes], record.name, {type: record.type, lastModified: record.lastModified})
              : record?.file;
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

// Keep successful reads even if the next transaction fails. Never retry a write.
export async function restoreFiles(refs: FileRef[], load = readFiles, suffix = '') {
  const recovered = new Map<string, Attachment>();
  let missing = refs;
  let transient = false;
  for (let attempt = 0; attempt < 3 && missing.length; attempt++) {
    if (attempt) await new Promise(resolve => setTimeout(resolve, 100 * attempt));
    try {
      const result = await load(missing,suffix);
      for (const item of result.available) recovered.set(item.id, item);
      missing = result.missing;
      transient = false;
    } catch {
      transient = true;
    }
  }
  return {available: refs.flatMap(ref => recovered.get(ref.id) ?? []), missing, transient};
}

const retired = new Set<string>();
export async function clearDraftFiles(suffix:string) {
  if (!suffix) throw Error('缺少助手身份。');
  retired.add(suffix);
  const tx = await start('readwrite');
  return new Promise<void>((resolve,reject)=>{
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error);
    tx.objectStore('files').delete(IDBKeyRange.bound(suffix,suffix+'\uffff'));
  });
}

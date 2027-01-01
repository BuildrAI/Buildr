// Retry only before starting a transaction. Never replay an uncertain write.
export function localStore(name: string, store: string, upgrade: (db: IDBDatabase) => void) {
  let connection: Promise<IDBDatabase> | undefined;
  function open() {
    return new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open(name, 1);
      request.onupgradeneeded = () => upgrade(request.result);
      request.onerror = () => reject(request.error);
      request.onsuccess = () => resolve(request.result);
    });
  }
  return async function start(mode: IDBTransactionMode, retry = true): Promise<IDBTransaction> {
    if (retired.has(name)) throw Error('助手已删除。');
    const pending = connection ??= open();
    function reset() {
      if (connection === pending) connection = undefined;
    }
    let db: IDBDatabase | undefined;
    try {
      db = await pending;
      db.onclose = reset;
      db.onversionchange = () => { reset(); db?.close(); };
      return db.transaction(store, mode);
    } catch (error) {
      reset();
      db?.close();
      if (retry) return start(mode, false);
      throw error;
    }
  };
}

const retired = new Set<string>();
export function retireLocalStore(name:string) {
  retired.add(name);
  return new Promise<void>((resolve,reject)=>{
    const request = indexedDB.deleteDatabase(name);
    request.onsuccess = () => resolve();
    request.onblocked = request.onerror = () => reject(Error('本地队列尚未清除。'));
  });
}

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

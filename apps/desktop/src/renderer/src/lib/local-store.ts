/**
 * Values kept by key in this window's own profile (IndexedDB, in the app's data folder): they stay on this computer,
 * unlike view state, which the host shares with other windows and devices.
 */
export interface LocalStore {
  all(): Promise<[key: string, value: unknown][]>;
  put(key: string, value: unknown): Promise<void>;
  delete(key: string): Promise<void>;
}

const TABLE = 'values';

export function localStore(name: string): LocalStore {
  let db: IDBDatabase | undefined;
  let opening: Promise<IDBDatabase> | undefined;

  const open = () =>
    (opening ??= new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open(name, 1);
      request.onupgradeneeded = () => request.result.createObjectStore(TABLE);
      request.onsuccess = () => resolve((db = request.result));
      request.onerror = () => reject(request.error);
    }));

  /**
   * Runs `act` in a transaction. Once the database is open it starts and commits it before returning, so a write made
   * as the page goes away still lands.
   */
  function run<T>(
    mode: IDBTransactionMode,
    act: (table: IDBObjectStore) => () => T,
  ): Promise<T> {
    const start = (opened: IDBDatabase) =>
      new Promise<T>((resolve, reject) => {
        const tx = opened.transaction(TABLE, mode);
        const result = act(tx.objectStore(TABLE));
        tx.oncomplete = () => resolve(result());
        tx.onabort = () => reject(tx.error);
        tx.commit();
      });

    return db ? start(db) : open().then(start);
  }

  return {
    all: () =>
      run('readonly', table => {
        const keys = table.getAllKeys();
        const values = table.getAll();

        return () =>
          keys.result.map((key, i): [string, unknown] => [
            String(key),
            values.result[i],
          ]);
      }),
    put: (key, value) =>
      run('readwrite', table => {
        table.put(value, key);

        return () => undefined;
      }),
    delete: key =>
      run('readwrite', table => {
        table.delete(key);

        return () => undefined;
      }),
  };
}

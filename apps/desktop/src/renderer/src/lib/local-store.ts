/**
 * Values kept by key in this window's own profile (IndexedDB, in the app's data folder): they stay on this computer,
 * unlike view state, which the host shares with other windows and devices.
 */
export interface LocalStore {
  /** Everything kept; a value that can't be read is undefined, and doesn't keep the others from being read. */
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

      request.onsuccess = () => {
        db = request.result;

        // Chromium drops the connection when its storage fails: the next call opens a new one.
        db.onclose = () => {
          db = undefined;
          opening = undefined;
        };

        resolve(db);
      };

      request.onerror = () => {
        opening = undefined;
        reject(request.error);
      };
    }));

  /**
   * Makes one change. Once the database is open it's started and committed before this returns, so a small
   * value written as the page goes away still lands. A large one may not: Chromium stores it apart, after this returns.
   */
  function change(act: (table: IDBObjectStore) => void): Promise<void> {
    const start = (opened: IDBDatabase) =>
      new Promise<void>((resolve, reject) => {
        const tx = opened.transaction(TABLE, 'readwrite');
        tx.oncomplete = () => resolve();
        tx.onabort = () => reject(tx.error ?? new Error('The write failed.'));
        act(tx.objectStore(TABLE));
        tx.commit();
      });

    return db ? start(db) : open().then(start);
  }

  return {
    async all() {
      const opened = db ?? (await open());

      return new Promise((resolve, reject) => {
        const found: [string, unknown][] = [];
        // Never committed by hand: Chromium loads a large value apart from its request, and a transaction told to
        // commit completes without waiting for it. Left alone, it completes once every request was answered.
        const tx = opened.transaction(TABLE, 'readonly');
        const table = tx.objectStore(TABLE);
        const keys = table.getAllKeys();

        keys.onsuccess = () => {
          for (const key of keys.result) {
            const value = table.get(key);
            value.onsuccess = () => found.push([String(key), value.result]);

            value.onerror = event => {
              // Or the whole transaction is aborted, and the other values with it.
              event.preventDefault();
              console.error(`Couldn't read ${name}:`, value.error);
              found.push([String(key), undefined]);
            };
          }
        };

        tx.oncomplete = () => resolve(found);
        tx.onabort = () => reject(tx.error ?? new Error('The read failed.'));
      });
    },
    put: (key, value) => change(table => table.put(value, key)),
    delete: key => change(table => table.delete(key)),
  };
}

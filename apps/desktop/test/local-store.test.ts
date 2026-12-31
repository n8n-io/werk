import assert from 'node:assert/strict';
import {afterEach, beforeEach, test} from 'node:test';

import {localStore} from '../src/renderer/src/lib/local-store.ts';

/**
 * As much of Chromium's IndexedDB as the store uses, with what it does to a large value: it's loaded apart from its
 * request, so its answer comes late, and a transaction told to commit completes without waiting for it.
 */
const LARGE = 64 * 1024;
const UNREADABLE = 'unreadable';

class FakeRequest {
  onsuccess?: () => void;
  onerror?: (event: {preventDefault(): void}) => void;
  onupgradeneeded?: () => void;
  error: Error | null = null;
  #result: unknown;
  #done = false;

  get result(): unknown {
    if (!this.#done)
      throw new DOMException(
        'The request has not finished.',
        'InvalidStateError',
      );

    return this.#result;
  }

  finish(result: unknown) {
    this.#done = true;
    this.#result = result;
  }
}

class FakeTransaction {
  oncomplete?: () => void;
  onabort?: () => void;
  error: Error | null = null;
  #waiting = 0;
  #over = false;

  constructor(readonly values: Map<string, unknown>) {
    this.#completeWhenIdle();
  }

  objectStore() {
    const {values} = this;

    return {
      getAllKeys: () => this.#ask([...values.keys()]),
      getAll: () => this.#ask([...values.values()]),
      get: (key: string) => this.#ask(values.get(key)),
      put: (value: unknown, key: string) => {
        values.set(key, structuredClone(value));

        return this.#ask(key);
      },
      delete: (key: string) => {
        values.delete(key);

        return this.#ask(undefined);
      },
    };
  }

  commit() {
    setTimeout(() => this.#end('oncomplete'), 1);
  }

  #end(how: 'oncomplete' | 'onabort') {
    if (this.#over) return;
    this.#over = true;
    this[how]?.();
  }

  #completeWhenIdle() {
    setTimeout(() => {
      if (this.#waiting === 0) this.#end('oncomplete');
    });
  }

  #ask(result: unknown) {
    const request = new FakeRequest();
    this.#waiting++;

    setTimeout(
      () => {
        if (JSON.stringify(result)?.includes(UNREADABLE) && !isKeys(result)) {
          let handled = false;
          request.error = new Error('Failed to read large IndexedDB value');
          request.onerror?.({preventDefault: () => (handled = true)});
          if (!handled) this.#end('onabort');
        } else {
          request.finish(result);
          request.onsuccess?.();
        }

        this.#waiting--;
        this.#completeWhenIdle();
      },
      JSON.stringify(result)?.length > LARGE ? 20 : 0,
    );

    return request;
  }
}

const isKeys = (v: unknown) => Array.isArray(v) && typeof v[0] === 'string';

let opens: {onclose?: () => void}[] = [];
let failOpen = false;

beforeEach(() => {
  const values = new Map<string, unknown>();
  opens = [];
  failOpen = false;

  Object.defineProperty(globalThis, 'indexedDB', {
    configurable: true,
    value: {
      open() {
        const request = new FakeRequest();

        setTimeout(() => {
          if (failOpen) {
            request.error = new Error('no storage');
            request.onerror?.({preventDefault() {}});

            return;
          }

          const db: {onclose?: () => void; [key: string]: unknown} = {
            transaction: () => new FakeTransaction(values),
            createObjectStore() {},
          };

          opens.push(db);
          request.finish(db);
          request.onupgradeneeded?.();
          request.onsuccess?.();
        });

        return request;
      },
    },
  });
});

afterEach(() => {
  Reflect.deleteProperty(globalThis, 'indexedDB');
});

test('a large value is read back, and the small ones beside it', async () => {
  const store = localStore('drafts');
  const large = {text: 'x'.repeat(300_000)};
  await store.put('large', large);
  await store.put('small', {text: 'y'});

  assert.deepEqual(
    new Map(await store.all()),
    new Map<string, unknown>([
      ['large', large],
      ['small', {text: 'y'}],
    ]),
  );

  await store.delete('large');
  assert.deepEqual(await store.all(), [['small', {text: 'y'}]]);
});

test("a value that can't be read doesn't take the others with it", async t => {
  t.mock.method(console, 'error', () => {});
  const store = localStore('drafts');
  await store.put('a', {text: UNREADABLE});
  await store.put('b', {text: 'y'});

  assert.deepEqual(
    new Map(await store.all()),
    new Map<string, unknown>([
      ['a', undefined],
      ['b', {text: 'y'}],
    ]),
  );
});

test('it opens again after failing to, and after its connection is lost', async () => {
  const store = localStore('drafts');
  failOpen = true;
  await assert.rejects(store.put('a', 1), /no storage/);

  failOpen = false;
  await store.put('a', 1);
  opens[0]?.onclose?.();
  await store.put('b', 2);
  assert.equal(opens.length, 2);
  assert.equal((await store.all()).length, 2);
});

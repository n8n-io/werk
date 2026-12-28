/// <reference lib="dom" />
import assert from 'node:assert/strict';
import {test} from 'node:test';

import {
  getFinishChime,
  setFinishChime,
  subscribeFinishChime,
} from '../src/renderer/src/lib/finish-chime.ts';

test('finish chime defaults to on and persists choices', async t => {
  const saved = new Map<string, string>();
  let readBlocked = false;
  let writeBlocked = false;
  const storage = {
    getItem: (key: string) => {
      if (readBlocked) throw new Error('blocked');

      return saved.get(key) ?? null;
    },
    setItem: (key: string, value: string) => {
      if (writeBlocked) throw new Error('quota exceeded');
      saved.set(key, value);
    },
  };

  const originalStorage = Object.getOwnPropertyDescriptor(
    globalThis,
    'localStorage',
  );

  Object.defineProperty(globalThis, 'localStorage', {
    value: storage,
    configurable: true,
  });

  const storageListeners = new Set<(event: StorageEvent) => void>();
  const originalWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
  Object.defineProperty(globalThis, 'window', {
    value: {
      addEventListener: (
        type: string,
        listener: (event: StorageEvent) => void,
      ) => {
        if (type === 'storage') storageListeners.add(listener);
      },
      removeEventListener: (
        type: string,
        listener: (event: StorageEvent) => void,
      ) => {
        if (type === 'storage') storageListeners.delete(listener);
      },
    },
    configurable: true,
  });

  t.after(() => {
    if (originalStorage) {
      Object.defineProperty(globalThis, 'localStorage', originalStorage);
    } else {
      Reflect.deleteProperty(globalThis, 'localStorage');
    }

    if (originalWindow) {
      Object.defineProperty(globalThis, 'window', originalWindow);
    } else {
      Reflect.deleteProperty(globalThis, 'window');
    }
  });

  await t.test('defaults to on when unset or invalid', () => {
    assert.equal(getFinishChime(), true);
    saved.set('rokura:finish-chime', 'bogus');
    assert.equal(getFinishChime(), true);
  });

  await t.test('persists explicit choices', () => {
    setFinishChime(false);
    assert.equal(getFinishChime(), false);
    assert.equal(saved.get('rokura:finish-chime'), '0');

    setFinishChime(true);
    assert.equal(getFinishChime(), true);
    assert.equal(saved.get('rokura:finish-chime'), '1');
  });

  await t.test('keeps session choice when storage is unavailable', () => {
    saved.clear();
    readBlocked = true;
    writeBlocked = true;
    setFinishChime(false);
    assert.equal(getFinishChime(), false);
    setFinishChime(true);
    assert.equal(getFinishChime(), true);
    readBlocked = false;
    writeBlocked = false;
  });

  await t.test(
    'keeps session choice when setItem fails while getItem still works',
    () => {
      saved.set('rokura:finish-chime', '1');
      writeBlocked = true;

      setFinishChime(false);
      assert.equal(getFinishChime(), false);

      // Once writes succeed again, the persisted value takes over.
      writeBlocked = false;
      setFinishChime(true);
      assert.equal(getFinishChime(), true);
      assert.equal(saved.get('rokura:finish-chime'), '1');
    },
  );

  await t.test(
    'syncs cross-window storage events and clears session override',
    () => {
      let notifications = 0;
      const unsubscribe = subscribeFinishChime(() => {
        notifications += 1;
      });

      // Set a failed-write override first.
      saved.set('rokura:finish-chime', '1');
      writeBlocked = true;
      setFinishChime(false);
      assert.equal(getFinishChime(), false);
      assert.equal(notifications, 1);

      // Unrelated storage keys should not trigger notifications or clear override.
      for (const listener of storageListeners) {
        listener({key: 'other-key'} as StorageEvent);
      }

      assert.equal(notifications, 1);
      assert.equal(getFinishChime(), false);

      // Matching key from another window clears override and notifies.
      saved.set('rokura:finish-chime', '1');

      for (const listener of storageListeners) {
        listener({key: 'rokura:finish-chime'} as StorageEvent);
      }

      assert.equal(notifications, 2);
      assert.equal(getFinishChime(), true);

      // Storage clear (key === null) also notifies and falls back to default.
      saved.clear();
      writeBlocked = false;

      for (const listener of storageListeners) {
        listener({key: null} as StorageEvent);
      }

      assert.equal(notifications, 3);
      assert.equal(getFinishChime(), true);

      unsubscribe();
      assert.equal(storageListeners.size, 0);
    },
  );
});

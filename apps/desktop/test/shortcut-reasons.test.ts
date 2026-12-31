import assert from 'node:assert/strict';
import {mock, test} from 'node:test';

// What the hook gives a component that renders now.
mock.module('react', {
  namedExports: {
    useSyncExternalStore: (_subscribe: unknown, get: () => unknown) => get(),
  },
});

let full = false;
const stored = new Map<string, string>();

Object.defineProperty(globalThis, 'localStorage', {
  value: {
    getItem: (key: string) => stored.get(key) ?? null,
    setItem: (key: string, value: string) => {
      if (full) throw new DOMException('Full', 'QuotaExceededError');
      stored.set(key, value);
    },
  },
});

test('the choice counts for this session when it could not be stored', async () => {
  const {setShortcutReasons, useShortcutReasons} =
    await import('../src/renderer/src/lib/shortcut-reasons.ts');

  setShortcutReasons(false);
  full = true;
  setShortcutReasons(true);
  assert.equal(useShortcutReasons(), true);
  full = false;
  setShortcutReasons(false);
  assert.equal(useShortcutReasons(), false);
});

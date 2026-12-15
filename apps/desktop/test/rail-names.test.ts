/// <reference lib="dom" />
import assert from 'node:assert/strict';
import {test} from 'node:test';

import {
  getRailNames,
  setRailNames,
} from '../src/renderer/src/lib/rail-names.ts';

test('rail names default to off and persist choices', async t => {
  const saved = new Map<string, string>();
  let blocked = false;
  const storage = {
    getItem: (key: string) => {
      if (blocked) throw new Error('blocked');

      return saved.get(key) ?? null;
    },
    setItem: (key: string, value: string) => {
      if (blocked) throw new Error('blocked');
      saved.set(key, value);
    },
  };

  const original = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', {
    value: storage,
    configurable: true,
  });

  t.after(() => {
    if (original) Object.defineProperty(globalThis, 'localStorage', original);
    else Reflect.deleteProperty(globalThis, 'localStorage');
  });

  await t.test('defaults to off when unset or invalid', () => {
    assert.equal(getRailNames(), false);
    saved.set('rokura:rail-names', 'bogus');
    assert.equal(getRailNames(), false);
  });

  await t.test('persists explicit choices', () => {
    setRailNames(false);
    assert.equal(getRailNames(), false);
    assert.equal(saved.get('rokura:rail-names'), '0');

    setRailNames(true);
    assert.equal(getRailNames(), true);
    assert.equal(saved.get('rokura:rail-names'), '1');
  });

  await t.test('keeps session choice when storage is unavailable', () => {
    saved.clear();
    blocked = true;
    setRailNames(true);
    assert.equal(getRailNames(), true);
    blocked = false;
  });
});

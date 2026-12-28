/// <reference lib="dom" />
import assert from 'node:assert/strict';
import {test} from 'node:test';

import {
  getFinishChime,
  setFinishChime,
} from '../src/renderer/src/lib/finish-chime.ts';

test('finish chime defaults to on and persists choices', async t => {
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
    blocked = true;
    setFinishChime(false);
    assert.equal(getFinishChime(), false);
    setFinishChime(true);
    assert.equal(getFinishChime(), true);
    blocked = false;
  });
});

/// <reference lib="dom" />
import assert from 'node:assert/strict';
import {test} from 'node:test';

import {
  getSendKey,
  isSendKey,
  isSubmitEnter,
  sendKeyLabel,
  setSendKey,
} from '../src/renderer/src/lib/send-key.ts';

function press(init: {
  key?: string;
  shiftKey?: boolean;
  metaKey?: boolean;
  ctrlKey?: boolean;
  isComposing?: boolean;
}) {
  const {isComposing = false, ...keys} = init;

  return {
    key: 'Enter',
    shiftKey: false,
    metaKey: false,
    ctrlKey: false,
    ...keys,
    nativeEvent: {isComposing},
  };
}

test('touch starts a new line with enter until a key is chosen', async t => {
  const saved = new Map<string, string>();
  let coarse = true;
  const globals = {
    localStorage: {
      getItem: (key: string) => saved.get(key) ?? null,
      setItem: (key: string, value: string) => saved.set(key, value),
    },
    window: {
      matchMedia: (query: string) => ({
        matches: query === '(pointer: coarse)' && coarse,
      }),
    },
  };

  for (const [name, value] of Object.entries(globals)) {
    const original = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, {value, configurable: true});
    t.after(() => {
      if (original) Object.defineProperty(globalThis, name, original);
      else Reflect.deleteProperty(globalThis, name);
    });
  }

  await t.test('enter does not send or submit on touch', () => {
    assert.equal(getSendKey(), 'mod-enter');
    assert.equal(isSubmitEnter(press({})), false);
    assert.equal(isSubmitEnter(press({ctrlKey: true})), true);
    assert.equal(isSubmitEnter(press({metaKey: true})), true);
  });

  await t.test('enter still sends and submits with a mouse', () => {
    coarse = false;
    assert.equal(getSendKey(), 'enter');
    assert.equal(isSubmitEnter(press({})), true);
    assert.equal(isSubmitEnter(press({shiftKey: true})), false);
    assert.equal(isSubmitEnter(press({isComposing: true})), false);
    assert.equal(isSubmitEnter(press({key: 'a'})), false);
  });

  await t.test('a chosen key wins over the touch default', () => {
    coarse = true;
    setSendKey('enter');
    assert.equal(getSendKey(), 'enter');
    assert.equal(isSubmitEnter(press({})), true);
  });

  await t.test('ctrl+enter to send leaves small boxes alone on desktop', () => {
    coarse = false;
    setSendKey('mod-enter');
    assert.equal(getSendKey(), 'mod-enter');
    assert.equal(isSubmitEnter(press({})), true);
  });
});

test('send key defaults to enter and persists choices', async t => {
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

  await t.test('defaults to enter when unset or invalid', () => {
    assert.equal(getSendKey(), 'enter');
    saved.set('rokura:send-key', 'bogus');
    assert.equal(getSendKey(), 'enter');
    assert.equal(isSendKey('enter'), true);
    assert.equal(isSendKey('mod-enter'), true);
    assert.equal(isSendKey('bogus'), false);
  });

  await t.test('persists explicit choices', () => {
    setSendKey('mod-enter');
    assert.equal(getSendKey(), 'mod-enter');
    assert.equal(saved.get('rokura:send-key'), 'mod-enter');

    setSendKey('enter');
    assert.equal(getSendKey(), 'enter');
    assert.equal(saved.get('rokura:send-key'), 'enter');
  });

  await t.test('keeps session choice when storage is unavailable', () => {
    blocked = true;
    setSendKey('mod-enter');
    assert.equal(getSendKey(), 'mod-enter');
    blocked = false;
  });

  await t.test('returns human-readable labels', () => {
    assert.equal(sendKeyLabel('enter'), 'Enter');
    assert.match(sendKeyLabel('mod-enter'), /^(⌘Enter|Ctrl\+Enter)$/);
  });
});

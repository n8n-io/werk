/// <reference lib="dom" />
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {test} from 'node:test';

import {applyTheme} from '../src/renderer/src/lib/theme.ts';

test('applyTheme({syncHost: false}) applies cached custom theme without calling host IPC', async t => {
  const saved = new Map<string, string>([
    ['rokura:theme', 'dark'],
    ['rokura:theme-name', 'solarized'],
    ['rokura:theme-css', ':root { --color-surface: #002b36; }'],
  ]);

  const storage = {
    getItem: (key: string) => saved.get(key) ?? null,
    setItem: (key: string, value: string) => void saved.set(key, value),
    removeItem: (key: string) => void saved.delete(key),
  };

  let ipcCalls = 0;
  const fakeHost = {
    getSettings: () => {
      ipcCalls++;

      return Promise.reject(new Error('Blocked IPC from an untrusted sender.'));
    },
    onSettingsChanged: () => () => {},
    themes: () => {
      ipcCalls++;

      return Promise.reject(new Error('Blocked IPC from an untrusted sender.'));
    },
    onThemesChanged: () => () => {},
  };

  const media = Object.assign(new EventTarget(), {matches: true});
  const win = Object.assign(new EventTarget(), {
    matchMedia: () => media,
    n8nWerk: fakeHost,
    n8nLoop: fakeHost,
  });

  const dataset: Record<string, string> = {};
  const appended: {id?: string; textContent: string}[] = [];
  const doc = {
    documentElement: {
      dataset,
      classList: {toggle: () => {}},
    },
    head: {
      append: (el: {id?: string; textContent: string}) => appended.push(el),
    },
    createElement: () => ({id: '', textContent: ''}),
    getElementById: () => null,
  };

  const globals = {window: win, document: doc, localStorage: storage};
  const originals = new Map(
    Object.keys(globals).map(key => [
      key,
      Object.getOwnPropertyDescriptor(globalThis, key),
    ]),
  );

  for (const [key, value] of Object.entries(globals))
    Object.defineProperty(globalThis, key, {value, configurable: true});
  t.after(() => {
    for (const [key, descriptor] of originals) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  });

  applyTheme({syncHost: false});
  await new Promise(resolve => setTimeout(resolve, 10));

  assert.equal(ipcCalls, 0);
  assert.equal(dataset.userTheme, 'solarized');
  assert.equal(appended[0]?.textContent, ':root { --color-surface: #002b36; }');

  // Verify find.tsx opts out of host theme IPC.
  const findEntry = readFileSync(
    join(import.meta.dirname, '..', 'src', 'renderer', 'src', 'find.tsx'),
    'utf8',
  );

  assert.match(findEntry, /applyTheme\(\{syncHost:\s*false\}\)/);
});

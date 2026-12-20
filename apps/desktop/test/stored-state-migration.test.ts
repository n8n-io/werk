import assert from 'node:assert/strict';
import test from 'node:test';

import {readMigratedStorage} from '../src/renderer/src/app/use-stored-state.ts';

function mockLocalStorage(initial: Record<string, string>) {
  const store = new Map(Object.entries(initial));
  const prev = globalThis.localStorage;

  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => {
        store.set(k, v);
      },
      removeItem: (k: string) => {
        store.delete(k);
      },
    },
  });

  return {
    store,
    restore() {
      Object.defineProperty(globalThis, 'localStorage', {
        configurable: true,
        value: prev,
      });
    },
  };
}

test('readMigratedStorage moves legacy n8n-loop: and n8n-loop. keys to n8n-werk', () => {
  const mock = mockLocalStorage({
    'n8n-loop:diff-layout': 'split',
    'n8n-loop.explorer.show-ignored': 'false',
  });

  try {
    assert.equal(readMigratedStorage('n8n-werk:diff-layout'), 'split');
    assert.equal(mock.store.get('n8n-werk:diff-layout'), 'split');
    assert.equal(mock.store.has('n8n-loop:diff-layout'), false);

    assert.equal(
      readMigratedStorage('n8n-werk.explorer.show-ignored'),
      'false',
    );

    assert.equal(mock.store.get('n8n-werk.explorer.show-ignored'), 'false');
    assert.equal(mock.store.has('n8n-loop.explorer.show-ignored'), false);
  } finally {
    mock.restore();
  }
});

test('readMigratedStorage prefers an existing n8n-werk value over legacy', () => {
  const mock = mockLocalStorage({
    'n8n-werk:diff-layout': 'inline',
    'n8n-loop:diff-layout': 'split',
  });

  try {
    assert.equal(readMigratedStorage('n8n-werk:diff-layout'), 'inline');
    assert.equal(mock.store.get('n8n-werk:diff-layout'), 'inline');
  } finally {
    mock.restore();
  }
});

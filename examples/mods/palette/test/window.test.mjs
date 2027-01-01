// The built window.js as Werk loads it, with a `werk` that only records.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {it} from 'node:test';
import vm from 'node:vm';

function load(overrides = {}) {
  const got = {keys: [], stops: [], styles: [], replace: null};
  const werk = {
    mod: {id: 'palette', name: 'My palette'},
    onStop: fn => got.stops.push(fn),
    commands: {list: () => [], ...overrides},
    keys: {on: keys => got.keys.push(keys)},
    ui: {style: css => got.styles.push(css)},
    palette: {replace: fn => (got.replace = fn), open: () => true},
    storage: {get: () => undefined},
    host: {call: () => Promise.reject(new Error('no host'))},
  };

  const document = {querySelectorAll: () => [], activeElement: null};
  const code = readFileSync(new URL('../window.js', import.meta.url), 'utf8');
  vm.runInNewContext(code, {
    werk,
    document,
    HTMLElement: class {},
    clearTimeout,
  });

  return got;
}

it('takes Cmd+K, and Cmd+Shift+K for a terminal', () => {
  const got = load();
  assert.equal(typeof got.replace, 'function');
  assert.deepEqual(got.keys, ['Cmd+Shift+K']);
  assert.equal(got.styles.length, 1);
  got.stops.forEach(stop => stop());
});

it('lets a failure out, so Werk opens its own palette', () => {
  const got = load({
    list: () => {
      throw new Error('no list');
    },
  });

  assert.throws(got.replace, /no list/);
});

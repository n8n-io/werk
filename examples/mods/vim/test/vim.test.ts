import assert from 'node:assert/strict';
import {readFileSync, statSync} from 'node:fs';
import {test} from 'node:test';

import {configOf} from '../src/config.ts';
import {ACTIONS, DEFAULTS, defaultsOn, type When} from '../src/keymap.ts';
import {countWith, hintLabels, matchKeys, tokenOf} from '../src/keys.ts';
import {contextsAt, suggesting} from '../src/page.ts';

const press = (key: string, more: Partial<KeyboardEvent> = {}) => ({
  key,
  code: '',
  ctrlKey: false,
  metaKey: false,
  altKey: false,
  shiftKey: false,
  ...more,
});

/** An element that is inside what matches `inside`, and nothing else. */
const inside = (part: string) =>
  ({
    closest: (selector: string) => (selector.includes(part) ? {} : null),
  }) as unknown as Element;

const run = (contexts: readonly When[], keys: string, raw?: unknown) => {
  const match = matchKeys(configOf(raw).keymaps, contexts, keys);

  return match.kind === 'run' ? match.action : match.kind;
};

test('a Cmd key is never read, so the app keeps its shortcuts', () => {
  assert.equal(tokenOf(press('k', {metaKey: true})), null);
  assert.equal(tokenOf(press('h', {ctrlKey: true})), 'C-h');
  assert.equal(tokenOf(press(' ')), 'SPC');
  assert.equal(tokenOf(press('Shift')), null);
});

test('counts and runs of keys', () => {
  assert.equal(countWith(undefined, '0'), undefined);
  assert.equal(countWith(1, '0'), 10);
  assert.equal(run(['text', 'normal'], 'g'), 'pending');
  assert.equal(run(['text', 'normal'], 'g g'), 'cursor.top');
  assert.equal(run(['text', 'normal'], 'g t'), 'werk:next-tab');
  assert.equal(run(['normal'], 'SPC'), 'pending');
  assert.equal(run(['normal'], '/'), 'search.open');
});

test('hint labels are distinct, and none begins another', () => {
  const labels = hintLabels(60);
  assert.equal(new Set(labels).size, 60);
  assert.ok(labels.every(a => labels.every(b => a === b || !b.startsWith(a))));
});

test('a terminal keeps every key, an editor all but the way out', () => {
  assert.deepEqual(contextsAt(inside('.xterm'), false), []);
  assert.deepEqual(contextsAt(inside('.monaco-editor'), false), ['editor']);
  assert.deepEqual(
    DEFAULTS.editor.map(([keys]) => keys),
    ['C-['],
  );
});

test('while typing, only Esc and Ctrl+[ are bound', () => {
  for (const when of ['insert', 'field', 'overlay'] as const)
    for (const [keys] of DEFAULTS[when])
      assert.match(keys, /^(Esc|C-\S+)$/, `${when}: ${keys}`);
  assert.equal(run(['insert'], 'j'), 'none');
  assert.equal(run(['insert'], 'SPC'), 'none');
});

test('a list open over the message box keeps its keys', () => {
  class Shown {
    tabIndex = 0;
    closest() {
      return null;
    }
    contains() {
      return false;
    }
    matches() {
      return false;
    }
    getBoundingClientRect() {
      return {width: 9, height: 9, right: 9, bottom: 9};
    }
  }

  const before = {...globalThis} as Record<string, unknown>;
  const fakes = {
    HTMLElement: Shown,
    getComputedStyle: () => ({visibility: 'visible'}),
    document: {querySelectorAll: () => [new Shown()]},
  };

  Object.assign(globalThis, fakes);

  try {
    const typing = {
      closest: (selector: string) =>
        selector === '[data-composer-input]' || selector.startsWith('input')
          ? {}
          : null,
    } as unknown as Element;

    assert.equal(suggesting(typing), true);
    assert.deepEqual(contextsAt(typing, false), ['insert']);
    assert.equal(run(['insert'], 'C-j'), 'none');
  } finally {
    for (const name of Object.keys(fakes))
      if (name in before) Reflect.set(globalThis, name, before[name]);
      else Reflect.deleteProperty(globalThis, name);
  }
});

test('no key of the mod’s answers an approval', () => {
  for (const key of ['a', 'A', 'r'])
    assert.doesNotMatch(run(['approval', 'normal'], key), /control|card/);
  assert.deepEqual(
    DEFAULTS.approval.map(([, action]) => action),
    ['mode.normal', 'mode.normal'],
  );
});

test('every key runs an action of the mod or a command of the app', () => {
  for (const apple of [true, false])
    for (const bindings of Object.values(defaultsOn(apple)))
      for (const [, action] of bindings)
        assert.ok(
          Object.hasOwn(ACTIONS, action) || action.startsWith('werk:'),
          action,
        );
});

test('the user’s own keys win, and a mistake is said, not thrown', () => {
  const raw = {
    insertEscape: 'jk',
    map: {normal: {H: 'werk:settings'}, insert: {x: 'mode.normal'}},
    unmap: {normal: ['f']},
    nonsense: true,
  };

  const config = configOf(raw);
  assert.equal(run(['normal'], 'H', raw), 'werk:settings');
  assert.equal(run(['normal'], 'f', raw), 'none');
  assert.deepEqual(config.insertEscape, ['j', 'k']);
  assert.equal(config.problems.length, 2, config.problems.join('\n'));
});

test('window.js is one plain script with the settings at its top', () => {
  const at = new URL('../window.js', import.meta.url);
  const script = readFileSync(at, 'utf8');
  assert.ok(statSync(at).size < 2 * 1024 * 1024);
  assert.doesNotMatch(script, /^\s*(import|export) /m);
  assert.match(script.slice(0, 600), /const VIM_SETTINGS = \{/);
  assert.doesNotThrow(() => new Function(script));
});

test("another mod's panel keeps every key, such as the numbers and Enter of a form", () => {
  assert.deepEqual(contextsAt(inside('data-werk-mod'), false), []);
});

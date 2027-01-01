import assert from 'node:assert/strict';
import {readFileSync, statSync} from 'node:fs';
import {test} from 'node:test';

import {configOf, settingsOf} from '../src/config.ts';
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

test('the settings are read line by line, and a line that is no key is said', () => {
  const read = (settings: Record<string, unknown>) => {
    const {raw, problems} = settingsOf(key => settings[key]);
    const config = configOf(raw);

    return {config, raw, problems: [...problems, ...config.problems]};
  };

  const manifest = JSON.parse(
    readFileSync(new URL('../mod.json', import.meta.url), 'utf8'),
  ) as {settings: {key: string; default?: unknown; placeholder?: string}[]};

  // As installed, and with every example shown in the fields: nothing to complain about.
  const as = (part: 'default' | 'placeholder') =>
    read(Object.fromEntries(manifest.settings.map(s => [s.key, s[part]])));

  assert.deepEqual(as('default').problems, []);
  assert.deepEqual(as('default').config, configOf(undefined));
  assert.deepEqual(as('placeholder').problems, []);

  const mine = read({
    leader: ',',
    insertEscape: 'jk',
    defaults: true,
    map: 'normal Leader z = werk:settings (My settings)\n\n  normal = = werk:close-tab | werk:new-tab\nnormal H',
    unmap: 'normal f',
    groups: 'Leader z = mine',
  });

  assert.equal(run(['normal'], ', z', mine.raw), 'werk:settings');
  assert.equal(run(['normal'], '=', mine.raw), 'werk:close-tab|werk:new-tab');
  assert.equal(run(['normal'], 'f', mine.raw), 'none');
  assert.deepEqual(mine.config.insertEscape, ['j', 'k']);
  assert.deepEqual(mine.problems, [
    'Your own keys, line 4: "normal H" isn\'t one',
  ]);

  // Keys mapped twice: the first counts.
  const twice = read({
    map: 'normal H = werk:close-tab\nnormal H = werk:settings',
  });

  assert.equal(run(['normal'], 'H', twice.raw), 'werk:close-tab');
  assert.deepEqual(twice.problems, [
    'Your own keys, line 2: "normal H = werk:settings" is mapped already, further up',
  ]);

  // Names every object has are no contexts or keys, and change nothing.
  const odd = read({
    map: '__proto__ f = werk:settings\nnormal __proto__ = werk:settings',
    unmap: 'constructor f\n__proto__ f',
    groups: '__proto__ = mine',
  });

  assert.equal(Object.hasOwn(Object.prototype, 'f'), false);
  assert.equal(odd.problems.length, 5, odd.problems.join('\n'));
  for (const problem of odd.problems)
    assert.match(problem, /isn't a (context|key)/);

  // The mod's own keys can be turned off.
  assert.equal(run(['normal'], 'f', read({defaults: false}).raw), 'none');
});

test('window.js is one plain script', () => {
  const at = new URL('../window.js', import.meta.url);
  const script = readFileSync(at, 'utf8');
  assert.ok(statSync(at).size < 2 * 1024 * 1024);
  assert.doesNotMatch(script, /^\s*(import|export) /m);
  assert.doesNotThrow(() => new Function(script));
});

test("a plugin's command can be given keys, brackets included", () => {
  const lines = {
    map: 'text ] c = werk:mod:vim-code/next (Next code block)\nvisual ] c = werk:mod:vim-code/next',
  } as Record<string, string>;

  const {raw, problems} = settingsOf(key => lines[key]);
  const config = configOf(raw);
  assert.deepEqual([...problems, ...config.problems], []);
  for (const when of ['text', 'visual'] as const) {
    const match = matchKeys(config.keymaps, [when], '] c');
    assert.equal(
      match.kind === 'run' && match.action,
      'werk:mod:vim-code/next',
    );
  }
});

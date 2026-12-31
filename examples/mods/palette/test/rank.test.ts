import assert from 'node:assert/strict';
import {describe, it} from 'node:test';

import {
  frecency,
  HALF_LIFE,
  keyLabel,
  marks,
  match,
  type Prefs,
  readPrefs,
  recordUse,
  setAlias,
} from '../src/rank';

const empty = (): Prefs => readPrefs(() => undefined);

describe('what fits', () => {
  it('puts a whole word before the start of a longer one', () => {
    const whole = match('pr', 'PR inbox');
    const start = match('pr', 'Previous tab');
    assert.deepEqual(
      [whole, start],
      [
        [4, 4],
        [4, 3],
      ],
    );
  });

  it('finds by keywords, and by letters in order only where that is asked for', () => {
    assert.deepEqual(
      match('pull', 'PR inbox', {keywords: 'pull requests'}),
      [2, 0],
    );

    assert.deepEqual(match('tgsb', 'Toggle sidebar', {loose: true}), [1, 0]);
    assert.equal(match('tgsb', 'Toggle sidebar'), null);
  });

  it('marks the words, else the letters', () => {
    assert.deepEqual(marks('side', 'Toggle sidebar'), [[7, 11]]);
    assert.deepEqual(marks('bar tog', 'Toggle sidebar'), [
      [0, 3],
      [11, 14],
    ]);

    assert.deepEqual(marks('tgsb', 'Toggle sidebar'), [
      [0, 1],
      [2, 3],
      [7, 8],
      [11, 12],
    ]);

    assert.deepEqual(marks('zz', 'Toggle sidebar'), []);
    assert.deepEqual(marks('', 'Toggle sidebar'), []);
  });
});

describe('aliases and use', () => {
  it('lets use fade', () => {
    const prefs = recordUse(empty(), 'sidebar', 0);
    assert.equal(frecency(prefs, 'sidebar', HALF_LIFE), 0.5);
  });

  it('gives an alias to one command, and removes an empty one', () => {
    let prefs = setAlias(empty(), 'sidebar', 'x');
    prefs = setAlias(prefs, 'prev-tab', 'X');
    assert.deepEqual(prefs.aliases, {'prev-tab': 'x'});
    assert.deepEqual(setAlias(prefs, 'prev-tab', '  ').aliases, {});
    assert.equal(
      setAlias(prefs, 'sidebar', ' My   Side ').aliases.sidebar,
      'my side',
    );
  });
});

describe('key names', () => {
  it('are the ones on this keyboard', () => {
    assert.equal(keyLabel('⌥S', true), '⌥S');
    assert.equal(keyLabel('⌥S', false), 'Alt+S');
    assert.equal(keyLabel('⌘K', false), 'Ctrl+K');
  });
});

describe('what was stored', () => {
  it('is dropped where it is not the right shape', () => {
    const bad: Record<string, unknown> = {
      pinned: 'sidebar',
      hidden: [1, 'ok'],
      aliases: ['a'],
      usage: {sidebar: {score: 'many'}, ok: {score: 1, at: 2}, no: null},
    };

    assert.deepEqual(
      readPrefs(key => bad[key]),
      {
        pinned: [],
        hidden: ['ok'],
        aliases: {},
        usage: {ok: {score: 1, at: 2}},
      },
    );
  });

  it('forgets the oldest use past 300 commands', () => {
    let prefs = empty();
    for (let i = 0; i < 305; i++) prefs = recordUse(prefs, `c${i}`, i);
    assert.equal(Object.keys(prefs.usage).length, 300);
    assert.equal(prefs.usage.c0, undefined);
  });
});

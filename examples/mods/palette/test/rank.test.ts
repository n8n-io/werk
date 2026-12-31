import assert from 'node:assert/strict';
import {describe, it} from 'node:test';

import {
  HALF_LIFE,
  keyLabel,
  type Prefs,
  readPrefs,
  recordUse,
  sections,
  setAlias,
  toggleHidden,
  togglePin,
} from '../src/rank';

const commands = [
  {id: 'prev-tab', title: 'Previous tab'},
  {id: 'mod:inbox/open', title: 'PR inbox', keywords: 'mod pull requests'},
  {id: 'sidebar', title: 'Toggle sidebar', shortcut: '⌘B'},
  {id: 'toggle-terminal', title: 'Toggle terminal'},
  {id: 'split-right', title: 'Split right', unavailable: 'Open a thread.'},
];

const empty = (): Prefs => readPrefs(() => undefined);
const list = (prefs: Prefs, query = '', showHidden = false, now = 0) =>
  Object.fromEntries(
    sections(commands, prefs, query, {showHidden, now}).map(s => [
      s.name,
      s.rows.map(r => r.command.id),
    ]),
  );

const first = (prefs: Prefs, query: string, now = 0) =>
  list(prefs, query, false, now).Matches?.[0];

describe('the list', () => {
  it('keeps the app’s order, with what can’t run last', () => {
    assert.deepEqual(list(empty()), {
      All: [
        'prev-tab',
        'mod:inbox/open',
        'sidebar',
        'toggle-terminal',
        'split-right',
      ],
    });
  });

  it('shows pinned, then recent, then the rest, each command once', () => {
    let prefs = togglePin(empty(), 'sidebar');
    prefs = recordUse(prefs, 'sidebar', 0);
    prefs = recordUse(prefs, 'toggle-terminal', 0);
    assert.deepEqual(list(prefs), {
      Pinned: ['sidebar'],
      Recent: ['toggle-terminal'],
      All: ['prev-tab', 'mod:inbox/open', 'split-right'],
    });
  });

  it('keeps hidden commands away until asked, also from a search', () => {
    const prefs = toggleHidden(togglePin(empty(), 'sidebar'), 'sidebar');
    assert.deepEqual(prefs.pinned, []);
    assert.equal(list(prefs, 'sidebar').Matches, undefined);
    assert.deepEqual(list(prefs, 'sidebar', true), {Hidden: ['sidebar']});
    assert.deepEqual(togglePin(prefs, 'sidebar').hidden, []);
    assert.deepEqual(toggleHidden(prefs, 'sidebar').hidden, []);
  });
});

describe('ranking', () => {
  it('puts a whole word before the start of a longer one', () => {
    assert.equal(first(empty(), 'pr'), 'mod:inbox/open');
  });

  it('puts what is used often and lately first', () => {
    assert.equal(first(empty(), 'toggle'), 'sidebar');
    const prefs = recordUse(empty(), 'toggle-terminal', 0);
    assert.equal(first(prefs, 'toggle'), 'toggle-terminal');
  });

  it('lets old use fade behind new', () => {
    let prefs = recordUse(empty(), 'sidebar', 0);
    prefs = recordUse(prefs, 'sidebar', 0);
    prefs = recordUse(prefs, 'toggle-terminal', 2 * HALF_LIFE);
    assert.equal(first(prefs, 'toggle', 2 * HALF_LIFE), 'toggle-terminal');
  });

  it('puts an alias before everything, however much the rest is used', () => {
    let prefs = setAlias(empty(), 'sidebar', ' PR ');
    prefs = recordUse(prefs, 'mod:inbox/open', 0);
    assert.equal(first(prefs, 'pr'), 'sidebar');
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

  it('finds by keywords and by letters in order', () => {
    assert.equal(first(empty(), 'pull'), 'mod:inbox/open');
    assert.equal(first(empty(), 'tgsb'), 'sidebar');
    assert.equal(list(empty(), 'zzz').Matches, undefined);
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

import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {test} from 'node:test';
import vm from 'node:vm';

import {matchCommands} from '../../../../apps/desktop/src/renderer/src/features/command-palette/match-commands.ts';
import {THEMES} from '../src/themes.ts';
import {cssOf, sideOf, variablesOf} from '../src/variables.ts';
import {report} from './contrast.mjs';

const read = path => readFileSync(new URL(path, import.meta.url), 'utf8');
const STYLES = '../../../../apps/desktop/src/renderer/src/styles/themes';
const COLOUR = /^\s*(--(?:color|syntax|ansi)-[\w-]+)\s*:/gm;

test('every side of every theme sets each colour Werk’s own theme has', () => {
  for (const file of ['n8n-light.css', 'n8n-dark.css']) {
    const names = [...read(`${STYLES}/${file}`).matchAll(COLOUR)].map(
      m => m[1],
    );

    assert.ok(names.length > 80, `${file} was read`);

    for (const theme of THEMES)
      for (const mode of ['light', 'dark']) {
        const vars = variablesOf(sideOf(theme, mode));
        assert.deepEqual(
          names.filter(n => !(n in vars)),
          [],
          `${theme.id} ${mode}`,
        );
      }
  }
});

test('text and controls are readable in every theme', () => {
  const failed = report().flatMap(r =>
    r.failures.map(
      f => `${r.theme} ${r.mode}: ${f.fg} on ${f.bg} ${f.ratio.toFixed(2)}`,
    ),
  );

  assert.deepEqual(failed, []);
});

test('a theme of 12 colours is enough, and faint ones are made readable', () => {
  const grey = {
    bg: '#ffffff',
    surface: '#ffffff',
    text: '#999999',
    muted: '#bbbbbb',
    accent: '#ffee00',
    red: '#ffaaaa',
    green: '#aaffaa',
    yellow: '#ffffaa',
    blue: '#aaaaff',
    purple: '#ffaaff',
    cyan: '#aaffff',
    orange: '#ffccaa',
  };

  assert.equal(Object.keys(grey).length, 12);
  assert.deepEqual(report([{id: 'x', name: 'X', light: grey}])[0].failures, []);
});

test('follows light and dark, and leaves "Increase contrast" its colours', () => {
  const css = cssOf(THEMES[1]);
  assert.match(css, /data-color-mode='light'/);
  assert.match(css, /data-color-mode='dark'/);

  for (const rule of css.split('}'))
    if (rule.includes('--color-muted:'))
      assert.match(rule, /:not\(\[data-increased-contrast\]\)/);
});

/** Runs window.js, as built, over a `werk` that keeps what it's told. */
function start(stored = {}) {
  const styles = new Set();
  const commands = new Map();
  const events = [];
  const stops = [];
  const store = new Map(Object.entries(stored));

  const werk = {
    onStop: fn => stops.push(fn),
    commands: {register: c => commands.set(c.id, c)},
    ui: {
      style(css) {
        const style = {css};
        styles.add(style);

        return () => styles.delete(style);
      },
    },
    storage: {
      get: k => store.get(k),
      set: (k, v) => store.set(k, v),
      delete: k => store.delete(k),
    },
  };

  class StorageEvent {
    constructor(type, init) {
      Object.assign(this, init, {type});
    }
  }

  vm.runInNewContext(read('../window.js'), {
    werk,
    StorageEvent,
    dispatchEvent: e => events.push(e.key),
    setTimeout,
    clearTimeout,
  });

  /** The theme's own CSS, without the picker's. */
  const themeCss = () =>
    [...styles].map(s => s.css).filter(c => c.includes('--color-canvas:'));

  const stop = () => stops.forEach(fn => fn());

  return {commands, events, store, themeCss, stop};
}

test('a command picks a theme and keeps it; Werk’s own takes it all out', () => {
  const mod = start();
  assert.deepEqual(mod.themeCss(), []);
  assert.deepEqual(
    [...mod.commands.keys()],
    ['choose', ...THEMES.map(t => `use-${t.id}`), 'own'],
  );

  mod.commands.get('use-dracula').run();
  mod.commands.get('use-gruvbox').run();
  assert.equal(mod.themeCss().length, 1);
  assert.match(mod.themeCss()[0], /#282828/);
  assert.equal(mod.store.get('theme'), 'gruvbox');
  assert.deepEqual(mod.events, ['rokura:theme', 'rokura:theme']);

  mod.commands.get('own').run();
  assert.deepEqual(mod.themeCss(), []);
  assert.equal(mod.store.has('theme'), false);
});

test('the palette puts the theme you type first, with or without the colon', () => {
  const rows = [...start().commands.values()].map(c => ({
    id: c.id,
    label: c.title,
    keywords: c.keywords,
  }));

  const first = typed => matchCommands(rows, typed).shown[0]?.id;

  const asks = {
    theme: 'choose',
    themes: 'choose',
    'theme ch': 'choose',
    'theme own': 'own',
    'theme werk': 'own',
    'theme default': 'own',
  };

  for (const {id, name} of THEMES)
    for (const typed of [
      name,
      `theme ${name.slice(0, 3)}`,
      `theme ${name}`,
      `theme: ${name}`,
      `${name} theme`,
    ])
      asks[typed] = `use-${id}`;

  assert.deepEqual(
    Object.keys(asks).map(typed => [typed, first(typed)]),
    Object.entries(asks),
  );
});

test('starts in the kept theme, and stopping takes it out but keeps the choice', () => {
  const mod = start({theme: 'one-dark'});
  assert.equal(mod.themeCss().length, 1);
  mod.stop();
  assert.deepEqual(mod.themeCss(), []);
  assert.equal(mod.store.get('theme'), 'one-dark');
  // Told the app to repaint after taking its CSS out.
  assert.equal(mod.events.length, 2);
});

test('a kept theme that is gone shows Werk’s own', () => {
  assert.deepEqual(start({theme: 'solarized'}).themeCss(), []);
});

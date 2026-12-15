import assert from 'node:assert/strict';
import {mkdirSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test, type TestContext} from 'node:test';

import {readGhosttyAppearance} from '../src/main/ghostty-appearance.ts';
import {terminalOptions} from '../src/renderer/src/features/terminal/xterm-style.ts';
import {
  getTerminalSettings,
  applyTerminalDefaults,
  isDefaultTerminalSettings,
  normalizeTerminalSettings,
  resetTerminalSettings,
  setTerminalSettings,
} from '../src/renderer/src/lib/terminal-settings.ts';

function fixture(t: TestContext) {
  const home = mkdtempSync(join(tmpdir(), 'loop-ghostty-'));
  t.after(() => rmSync(home, {recursive: true, force: true}));
  const xdg = join(home, 'xdg');
  const dir = join(xdg, 'ghostty');
  const mac = join(
    home,
    'Library',
    'Application Support',
    'com.mitchellh.ghostty',
  );

  mkdirSync(join(dir, 'themes'), {recursive: true});
  mkdirSync(mac, {recursive: true});

  return {
    dir,
    mac,
    read: () => readGhosttyAppearance(home, {XDG_CONFIG_HOME: xdg}, 'darwin'),
  };
}

test('use the terminal defaults without a custom Ghostty appearance', async t => {
  const {dir, mac, read} = fixture(t);
  assert.equal(await read(), null);
  writeFileSync(
    join(dir, 'config'),
    'scrollback-limit = 100000000\nkeybind = shift+cmd+t=unbind',
  );

  writeFileSync(join(mac, 'config.ghostty'), '');
  assert.deepEqual(await read(), {});

  const options = terminalOptions();
  assert.equal(options.theme.background, '#282c34');
  assert.equal(options.theme.blue, '#81a2be');
  assert.equal(options.theme.green, '#b5bd68');
  assert.equal(options.minimumContrastRatio, 3);
  assert.match(
    options.fontFamily,
    /^"SF Mono".*"Symbols Nerd Font Mono".*monospace$/,
  );

  assert.equal(options.fontWeight, 500);
  assert.equal(options.fontSize, 14);
  assert.equal(options.lineHeight, 1);
});

test('merge local appearance files and apply explicit colors after the named theme', async t => {
  const {dir, mac, read} = fixture(t);
  writeFileSync(
    join(dir, 'themes', 'Evening'),
    'background = #101820\npalette = 4=#3377aa\nfont-size = 23',
  );

  writeFileSync(
    join(dir, 'config'),
    [
      'theme = light:Day,dark:Evening',
      'font-family = "My Mono"',
      'font-family = Fallback',
      'palette = 1=cc1020',
      'cursor-style = bar',
      'command = ignored',
      'env = EXAMPLE=ignored',
    ].join('\n'),
  );

  writeFileSync(
    join(dir, 'config.ghostty'),
    'adjust-cell-height = +20%\nfont-size = 12',
  );

  writeFileSync(
    join(mac, 'config.ghostty'),
    'font-size = 16\ncursor-style-blink = false\npalette = 4=#5566ee',
  );

  assert.deepEqual(await read(), {
    colors: {background: '#101820', red: '#cc1020', blue: '#5566ee'},
    fontFamily: 'My Mono',
    fontSize: 16,
    lineHeight: 1.2,
    cursorStyle: 'bar',
    cursorBlink: false,
  });
});

test('ignore unsupported fields, invalid values and paths outside theme folders', async t => {
  const {dir, read} = fixture(t);
  writeFileSync(join(dir, 'secret'), 'foreground = #abad1d');
  writeFileSync(
    join(dir, 'config'),
    [
      'theme = ../secret',
      'config-file = secret',
      'palette = 16=#ffaabb',
      'background = invalid',
      'font-size = 15px',
      'cursor-style = invalid',
      'adjust-cell-height = 4',
      'cursor-style-blink = invalid',
    ].join('\n'),
  );

  assert.deepEqual(await read(), {});
  writeFileSync(
    join(dir, 'config'),
    'font-size = 12\n' + ' '.repeat(256 * 1024),
  );

  assert.equal(await read(), null);
});

test('import only the selected visual fields and keep the other terminal preferences', t => {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  const store = new Map<string, string>();
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => store.set(key, value),
      removeItem: (key: string) => store.delete(key),
    },
  });

  t.after(() => {
    applyTerminalDefaults(null);
    resetTerminalSettings();
    if (original) Object.defineProperty(globalThis, 'localStorage', original);
    else Reflect.deleteProperty(globalThis, 'localStorage');
  });

  // An existing user only changed the scrollback size.
  store.set(
    'rokura:terminal-settings',
    JSON.stringify({
      fontFamily: '',
      fontSize: null,
      lineHeight: null,
      ligatures: true,
      scrollback: 5000,
      macOptionIsMeta: true,
      cursorStyle: 'block',
      cursorBlink: true,
    }),
  );

  applyTerminalDefaults({
    fontFamily: 'Config Mono',
    fontSize: 15,
    cursorStyle: 'underline',
  });

  assert.equal(getTerminalSettings().fontFamily, 'Config Mono');
  assert.equal(getTerminalSettings().fontSize, 15);
  assert.equal(getTerminalSettings().cursorStyle, 'underline');
  assert.equal(getTerminalSettings().scrollback, 5000);

  setTerminalSettings({
    fontFamily: 'Test Mono',
    scrollback: 5000,
    macOptionIsMeta: false,
  });

  applyTerminalDefaults({
    colors: {background: '#fefefe', foreground: '#121212'},
    fontSize: 17,
    cursorStyle: 'bar',
  });

  const options = terminalOptions();
  assert.equal(options.theme.background, '#fefefe');
  assert.equal(options.theme.cursor, '#121212');
  assert.equal(options.theme.cursorAccent, '#fefefe');
  assert.equal(options.minimumContrastRatio, 4.5);
  assert.match(options.fontFamily, /^"Test Mono", /);
  assert.equal(options.fontSize, 17);
  assert.equal(options.cursorStyle, 'bar');
  assert.equal(options.scrollback, 5000);
  assert.equal(options.macOptionIsMeta, false);
  setTerminalSettings({theme: 'ghostty'});
  assert.equal(terminalOptions().theme.background, '#282c34');
  setTerminalSettings({theme: 'auto'});
  assert.equal(terminalOptions().theme.background, '#fefefe');
  assert.deepEqual(JSON.parse(store.get('rokura:terminal-settings') ?? '{}'), {
    fontFamily: 'Test Mono',
    scrollback: 5000,
    macOptionIsMeta: false,
  });

  resetTerminalSettings();
  assert.ok(isDefaultTerminalSettings(getTerminalSettings()));
});

test('existing terminal preferences survive without any new fields', () => {
  const settings = normalizeTerminalSettings({
    fontFamily: 'Menlo',
    lineHeight: 1.5,
    cursorBlink: false,
  });

  assert.equal(settings.theme, 'auto');
  assert.equal(settings.fontFamily, 'Menlo');
  assert.equal(settings.cursorBlink, false);
  assert.equal(settings.lineHeight, 1.5);
  const invalid = normalizeTerminalSettings({
    theme: 'imported',
    colors: {background: 'bad', extra: '#ffffff'},
  });

  assert.equal(invalid.theme, 'auto');
  assert.equal(invalid.colors, null);
});

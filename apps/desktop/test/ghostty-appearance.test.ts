import assert from 'node:assert/strict';
import {mkdirSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test, type TestContext} from 'node:test';

import {
  readGhosttyAppearance,
  withGhosttyDefaults,
} from '../src/main/ghostty-appearance.ts';
import {terminalOptions} from '../src/renderer/src/features/terminal/xterm-style.ts';
import {
  applyTerminalDefaults,
  getExplicitTerminalSettings,
  getTerminalSettings,
  isDefaultTerminalSettings,
  normalizeTerminalSettings,
  resetTerminalSettings,
  setTerminalSettings,
  subscribeTerminalSettings,
} from '../src/renderer/src/lib/terminal-settings.ts';
import {GHOSTTY_DARK} from '../src/shared/terminal-themes.ts';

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

function mockLocalStorage(t: TestContext) {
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

  return store;
}

test('use neutral defaults without hardcoding Ghostty when no config is present', async t => {
  mockLocalStorage(t);
  const {dir, mac, read} = fixture(t);
  assert.equal(await read(), null);

  writeFileSync(
    join(dir, 'config'),
    'scrollback-limit = 100000000\nkeybind = shift+cmd+t=unbind',
  );

  writeFileSync(join(mac, 'config.ghostty'), '');
  assert.deepEqual(await read(), {});

  const options = terminalOptions();
  // Neutral defaults: preserve original colors (contrast ratio 1), normal weight, 13px, 1.2 line height.
  assert.equal(options.minimumContrastRatio, 1);
  assert.equal(options.fontWeight, 'normal');
  assert.equal(options.fontSize, 13);
  assert.equal(options.lineHeight, 1.2);
  assert.match(options.fontFamily, /"Symbols Nerd Font Mono".*monospace$/);
});

test('merge Ghostty files, safe config-file includes, font stacks, light/dark themes, and behavior keys', async t => {
  const {dir, mac, read} = fixture(t);
  writeFileSync(
    join(dir, 'themes', 'Evening'),
    'background = #101820\npalette = 4=#3377aa\nfont-size = 23',
  );

  writeFileSync(
    join(dir, 'themes', 'Day'),
    'background = #f5f7fa\nforeground = #1c2026\npalette = 4=#1144aa',
  );

  writeFileSync(
    join(dir, 'extra.conf'),
    'macos-option-as-alt = left\ncopy-on-select = clipboard\nbold-is-bright = false\nfont-feature = -liga',
  );

  writeFileSync(
    join(dir, 'config'),
    [
      'config-file = ?extra.conf',
      'theme = light:Day,dark:Evening',
      'font-family = "My Mono"',
      'font-family = Fallback',
      'font-variation = wght=500',
      'font-style-bold = ExtraBold',
      'palette = 1=cc1020',
      'cursor-style = bar',
      'command = ignored',
      'env = EXAMPLE=ignored',
    ].join('\n'),
  );

  writeFileSync(
    join(dir, 'config.ghostty'),
    'adjust-cell-height = +20%\nfont-size = 13.5',
  );

  writeFileSync(
    join(mac, 'config.ghostty'),
    'font-size = 15.5\ncursor-style-blink = false\npalette = 4=#5566ee',
  );

  assert.deepEqual(await read(), {
    colors: {background: '#101820', red: '#cc1020', blue: '#5566ee'},
    lightColors: {
      background: '#f5f7fa',
      foreground: '#1c2026',
      red: '#cc1020',
      blue: '#5566ee',
    },
    fontFamily: '"My Mono", "Fallback"',
    fontSize: 15.5,
    fontWeight: 500,
    fontWeightBold: 800,
    lineHeight: 1.2,
    cursorStyle: 'bar',
    cursorBlink: false,
    macOptionIsMeta: true,
    copyOnSelect: true,
    drawBoldTextInBrightColors: false,
    ligatures: false,
  });
});

test('Ghostty reads includes last and keeps the other default colors', async t => {
  const {dir, read} = fixture(t);
  writeFileSync(
    join(dir, 'config'),
    'config-file = colors\nbackground = #000000',
  );

  writeFileSync(join(dir, 'colors'), 'background = #222222');
  const profile = await read();
  assert.ok(profile);
  assert.deepEqual(withGhosttyDefaults(profile).colors, {
    ...GHOSTTY_DARK,
    background: '#222222',
  });
});

test('ignore unsupported fields, invalid values and paths outside theme/config folders', async t => {
  const {dir, read} = fixture(t);
  writeFileSync(join(dir, '..', 'secret'), 'foreground = #abad1d');
  writeFileSync(
    join(dir, 'config'),
    [
      'theme = ../secret',
      'config-file = ../secret',
      'palette = 16=#ffaabb',
      'background = invalid',
      'font-size = 15px',
      'cursor-style = invalid',
      'cursor-style-blink = invalid',
    ].join('\n'),
  );

  assert.deepEqual(await read(), {});

  // Resetting font-family with an empty value clears earlier families.
  writeFileSync(
    join(dir, 'config'),
    'font-family = First\nfont-family =\nfont-family = Second\nadjust-cell-height = 2',
  );

  assert.deepEqual(await read(), {
    fontFamily: 'Second',
    lineHeight: 1.15,
  });

  writeFileSync(
    join(dir, 'config'),
    'font-size = 12\n' + ' '.repeat(256 * 1024),
  );

  assert.equal(await read(), null);
});

test('switch between detected terminals cleanly without leaking stale fields or affecting explicit overrides', t => {
  const store = mockLocalStorage(t);

  // Legacy 8-key user who only customized scrollback.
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
    recommended: 'Ghostty',
    profiles: [
      {
        source: 'Ghostty',
        fontFamily: 'Ghostty Mono',
        fontSize: 14.5,
        cursorStyle: 'bar',
        colors: {background: '#111111', foreground: '#eeeeee'},
      },
      {
        source: 'kitty',
        fontFamily: 'Kitty Mono',
        fontSize: 16,
        cursorStyle: 'underline',
        colors: {background: '#fefefe', foreground: '#121212'},
      },
    ],
  });

  // Automatically picks Ghostty while preserving user's scrollback=5000.
  assert.equal(getTerminalSettings().fontFamily, 'Ghostty Mono');
  assert.equal(getTerminalSettings().fontSize, 14.5);
  assert.equal(getTerminalSettings().cursorStyle, 'bar');
  assert.equal(getTerminalSettings().scrollback, 5000);

  // Explicit overrides for inline chat terminals exclude imported defaults.
  assert.deepEqual(getExplicitTerminalSettings(), {scrollback: 5000});

  // Switching syncSource to kitty adopts kitty's font/size/colors cleanly (no stale Ghostty fields!).
  setTerminalSettings({syncSource: 'kitty'});
  assert.equal(getTerminalSettings().fontFamily, 'Kitty Mono');
  assert.equal(getTerminalSettings().fontSize, 16);
  assert.equal(getTerminalSettings().cursorStyle, 'underline');
  assert.equal(terminalOptions().theme.background, '#fefefe');
  assert.equal(terminalOptions().theme.cursor, '#121212');
  assert.equal(terminalOptions().minimumContrastRatio, 1);

  // Explicit override persists across source switches.
  setTerminalSettings({fontFamily: 'My Override', macOptionIsMeta: false});
  setTerminalSettings({syncSource: 'Ghostty'});
  assert.equal(getTerminalSettings().fontFamily, 'My Override');
  assert.equal(getTerminalSettings().fontSize, 14.5);
  assert.equal(getTerminalSettings().macOptionIsMeta, false);

  assert.deepEqual(JSON.parse(store.get('rokura:terminal-settings') ?? '{}'), {
    version: 2,
    syncSource: 'Ghostty',
    fontFamily: 'My Override',
    scrollback: 5000,
    macOptionIsMeta: false,
  });

  // Switching to 'none' stops syncing external colors/fonts while keeping explicit overrides.
  setTerminalSettings({syncSource: 'none'});
  assert.equal(getTerminalSettings().colors, null);
  assert.equal(getTerminalSettings().fontSize, null);
  assert.equal(getTerminalSettings().fontFamily, 'My Override');

  resetTerminalSettings();
  assert.ok(isDefaultTerminalSettings());
  assert.equal(getTerminalSettings().syncSource, 'auto');
});

test('a manual choice survives a matching profile and edits before profile discovery', t => {
  mockLocalStorage(t);
  const ghostty = {source: 'Ghostty', cursorStyle: 'bar'} as const;
  applyTerminalDefaults(ghostty);
  setTerminalSettings({cursorStyle: 'block'});
  setTerminalSettings({syncSource: 'none'});
  setTerminalSettings({syncSource: 'auto'});
  assert.equal(getTerminalSettings().cursorStyle, 'block');
  applyTerminalDefaults(null);
  setTerminalSettings({fontSize: 17});
  applyTerminalDefaults(ghostty);
  assert.equal(getTerminalSettings().cursorStyle, 'block');
  setTerminalSettings({cursorStyle: 'bar'});
  assert.deepEqual(getExplicitTerminalSettings(), {fontSize: 17});
});

test('eight explicit settings survive a read from another window', t => {
  const store = mockLocalStorage(t);
  const original = Object.getOwnPropertyDescriptor(globalThis, 'window');
  const target = new EventTarget();
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: target,
  });

  let notifications = 0;
  const off = subscribeTerminalSettings(() => notifications++);
  t.after(() => {
    if (original) Object.defineProperty(globalThis, 'window', original);
    else Reflect.deleteProperty(globalThis, 'window');
  });

  const choices = {
    fontFamily: '',
    fontSize: null,
    lineHeight: null,
    ligatures: true,
    scrollback: 10000,
    macOptionIsMeta: true,
    cursorStyle: 'block',
    cursorBlink: true,
  } as const;

  applyTerminalDefaults({
    source: 'Ghostty',
    fontFamily: 'Menlo',
    fontSize: 15,
    lineHeight: 1.2,
    ligatures: false,
    scrollback: 5000,
    macOptionIsMeta: false,
    cursorStyle: 'bar',
    cursorBlink: false,
  });

  setTerminalSettings(choices);
  const key = 'rokura:terminal-settings';
  const saved = store.get(key);
  assert.ok(saved);
  resetTerminalSettings();
  store.set(key, saved);
  notifications = 0;
  const notify = (key: string | null) =>
    target.dispatchEvent(Object.assign(new Event('storage'), {key}));

  notify('unrelated');
  assert.equal(notifications, 0);
  notify(key);
  assert.equal(notifications, 1);
  assert.deepEqual(getExplicitTerminalSettings(), choices);
  store.clear();
  notify(null);
  assert.equal(notifications, 2);
  assert.equal(getTerminalSettings().cursorStyle, 'bar');
  off();
  notify(key);
  assert.equal(notifications, 2);
});

test('invalid saved settings cannot supply a font object or an imported palette', t => {
  const store = mockLocalStorage(t);
  store.set(
    'rokura:terminal-settings',
    JSON.stringify({
      version: 2,
      fontFamily: {name: 'Menlo'},
      fontSize: 500,
      colors: {red: '#123456'},
      lightColors: {green: '#ff00ff'},
    }),
  );

  applyTerminalDefaults({source: 'Ghostty', colors: {red: '#abcdef'}});
  assert.deepEqual(getExplicitTerminalSettings(), {
    fontFamily: '',
    fontSize: 24,
  });

  assert.deepEqual(getTerminalSettings().colors, {red: '#abcdef'});
  assert.equal(getTerminalSettings().lightColors, null);
});

test('existing terminal preferences survive and preserve fractional font sizes', () => {
  const settings = normalizeTerminalSettings({
    fontFamily: 'Menlo',
    fontSize: 13.5,
    lineHeight: 1.5,
    cursorBlink: false,
  });

  assert.equal(settings.theme, 'auto');
  assert.equal(settings.syncSource, 'auto');
  assert.equal(settings.fontFamily, 'Menlo');
  assert.equal(settings.fontSize, 13.5);
  assert.equal(settings.cursorBlink, false);
  assert.equal(settings.lineHeight, 1.5);

  const invalid = normalizeTerminalSettings({
    theme: 'imported',
    colors: {background: 'bad', extra: '#ffffff'},
  });

  assert.equal(invalid.theme, 'auto');
  assert.equal(invalid.colors, null);
});

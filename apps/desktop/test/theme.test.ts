/// <reference lib="dom" />
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {test} from 'node:test';

import {
  applyTheme,
  getColorMode,
  getThemePreference,
  isThemePreference,
  setThemePreference,
  subscribeTheme,
} from '../src/renderer/src/lib/theme.ts';

test('theme defaults to dark and preserves explicit choices', async t => {
  const saved = new Map<string, string>();
  let blocked = false;
  const storage = {
    getItem: (key: string) => {
      if (blocked) throw new Error('blocked');

      return saved.get(key) ?? null;
    },
    setItem: (key: string, value: string) => {
      if (blocked) throw new Error('blocked');
      saved.set(key, value);
    },
    removeItem: (key: string) => {
      if (blocked) throw new Error('blocked');
      saved.delete(key);
    },
  };

  const media = Object.assign(new EventTarget(), {matches: true});
  let mediaCalls = 0;
  const win = Object.assign(new EventTarget(), {
    matchMedia: () => {
      mediaCalls++;

      return media;
    },
  });

  const dataset: Record<string, string> = {};
  let darkClass = false;
  const doc = {
    documentElement: {
      dataset,
      classList: {
        toggle: (_name: string, enabled: boolean) => {
          darkClass = enabled;
        },
      },
    },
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

  const system = (dark: boolean) => {
    media.matches = dark;
    media.dispatchEvent(new Event('change'));
  };

  await t.test(
    'missing preference uses dark mode and initialization is idempotent',
    () => {
      applyTheme();
      applyTheme();
      assert.equal(mediaCalls, 1);
      assert.equal(getThemePreference(), 'dark');
      assert.equal(getColorMode(), 'dark');
      assert.equal(dataset.theme, 'n8n');
      assert.equal(dataset.colorMode, 'dark');
      assert.equal(darkClass, true);
      system(false);
      assert.equal(dataset.colorMode, 'dark');
      assert.equal(darkClass, true);
    },
  );

  await t.test(
    'explicit choices persist, ignore OS changes and notify after CSS updates',
    () => {
      const seen: string[] = [];
      const off = subscribeTheme(() => seen.push(dataset.colorMode!));
      setThemePreference('dark');
      assert.equal(saved.get('rokura:theme'), 'dark');
      system(true);
      system(false);
      assert.equal(dataset.colorMode, 'dark');
      setThemePreference('light');
      system(true);
      assert.equal(dataset.colorMode, 'light');
      assert.equal(saved.get('rokura:theme'), 'light');
      assert.deepEqual(seen, ['dark', 'light']);
      off();
      setThemePreference('system');
      assert.deepEqual(seen, ['dark', 'light']);
      assert.equal(saved.get('rokura:theme'), 'system');
      assert.equal(dataset.colorMode, 'dark');
      system(false);
      assert.equal(dataset.colorMode, 'light');
      assert.equal(darkClass, false);
      system(true);
      assert.equal(dataset.colorMode, 'dark');
    },
  );

  await t.test(
    'storage changes restore saved choices and reject invalid values',
    () => {
      const sync = () =>
        win.dispatchEvent(
          Object.assign(new Event('storage'), {key: 'rokura:theme'}),
        );

      saved.set('rokura:theme', 'light');
      sync();
      assert.equal(getThemePreference(), 'light');
      saved.set('rokura:theme', 'invalid');
      sync();
      assert.equal(getThemePreference(), 'dark');
      assert.equal(dataset.colorMode, 'dark');
      saved.set('rokura:theme', 'system');
      sync();
      assert.equal(getThemePreference(), 'system');
      system(false);
      assert.equal(dataset.colorMode, 'light');
      assert.equal(isThemePreference('invalid'), false);
      assert.equal(isThemePreference(null), false);
    },
  );

  await t.test('unavailable storage does not prevent a session choice', () => {
    blocked = true;
    assert.doesNotThrow(() => setThemePreference('light'));
    assert.equal(dataset.colorMode, 'light');
    assert.doesNotThrow(() =>
      win.dispatchEvent(Object.assign(new Event('storage'), {key: null})),
    );

    assert.equal(getThemePreference(), 'dark');
    assert.equal(getColorMode(), 'dark');
  });
});

test('user themes layer over n8n, fix their mode and fall back when gone', async t => {
  const saved = new Map<string, string>([
    ['rokura:theme', 'light'],
    ['rokura:theme-name', 'ember'],
    ['rokura:theme-css', ':root{color-scheme: dark; --color-canvas: #000}'],
  ]);

  const storage = {
    getItem: (key: string) => saved.get(key) ?? null,
    setItem: (key: string, value: string) => void saved.set(key, value),
    removeItem: (key: string) => void saved.delete(key),
  };

  const media = Object.assign(new EventTarget(), {matches: false});
  let pushed: (() => void) | undefined;
  // The host keeps the choice; changes from the agent's card arrive as a settings push.
  let hostTheme = 'ember';
  let settingsPushed: ((s: {theme: string}) => void) | undefined;
  const sent: unknown[] = [];
  let themes = [
    {id: 'ember', name: 'Ember', css: ':root{color-scheme: dark;}'},
    {id: 'both', name: 'Both', css: ':root{--color-primary: red}'},
  ];

  const n8nWerk = {
    capabilities: {local: true},
    themes: async () => themes,
    onThemesChanged: (listener: () => void) => {
      pushed = listener;

      return () => {};
    },
    getSettings: async () => ({theme: hostTheme}),
    onSettingsChanged: (listener: (s: {theme: string}) => void) => {
      settingsPushed = listener;

      return () => {};
    },
    settings: async (req: {theme: string}) => {
      sent.push(req);
      hostTheme = req.theme;
    },
  };

  const win = Object.assign(new EventTarget(), {
    matchMedia: () => media,
    n8nWerk,
  });

  const dataset: Record<string, string> = {};
  const styles: {id: string; textContent: string}[] = [];
  const doc = {
    documentElement: {dataset, classList: {toggle: () => {}}},
    head: {append: (el: {id: string; textContent: string}) => styles.push(el)},
    createElement: () => ({id: '', textContent: ''}),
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

  // A fresh copy of the module, so the first test's state doesn't carry over.
  const theme = (await import(
    `../src/renderer/src/lib/theme.ts?user=${Date.now()}`
  )) as typeof import('../src/renderer/src/lib/theme.ts');

  const settle = () => new Promise(resolve => setTimeout(resolve, 5));

  // The cached CSS applies before the host answers, and its color-scheme beats the light preference.
  theme.applyTheme();
  assert.equal(dataset.theme, 'n8n');
  assert.equal(dataset.userTheme, 'ember');
  assert.equal(dataset.colorMode, 'dark');
  assert.match(styles[0]!.textContent, /#000/);

  await settle();
  assert.deepEqual(
    theme.getUserThemes().map(x => x.id),
    ['ember', 'both'],
  );

  assert.equal(styles[0]!.textContent, ':root{color-scheme: dark;}');

  theme.setTheme('both');
  assert.equal(dataset.colorMode, 'light');
  assert.equal(saved.get('rokura:theme-name'), 'both');
  assert.equal(saved.get('rokura:theme-css'), ':root{--color-primary: red}');
  assert.deepEqual(sent, [{type: 'settings.setTheme', theme: 'both'}]);

  // The agent switching theme (or another window) restyles this one through the host.
  settingsPushed!({theme: 'ember'});
  assert.equal(theme.getThemeId(), 'ember');
  assert.equal(dataset.colorMode, 'dark');
  settingsPushed!({theme: 'both'});
  assert.equal(theme.getThemeId(), 'both');

  // Deleting the picked theme's folder goes back to n8n.
  themes = themes.filter(x => x.id !== 'both');
  pushed!();
  await settle();
  assert.equal(theme.getThemeId(), 'n8n');
  assert.equal(dataset.userTheme, undefined);
  assert.equal(styles[0]!.textContent, '');
  assert.equal(saved.has('rokura:theme-css'), false);

  theme.setTheme('nope');
  assert.equal(theme.getThemeId(), 'n8n');
  assert.equal(theme.themeMode(':root { color-scheme: light dark; }'), null);
  assert.equal(theme.themeMode(':root{color-scheme:light}'), 'light');
});

test('light and dark provide the same semantic colour roles', () => {
  const tokens = (mode: string) => {
    const css = readFileSync(
      new URL(
        `../src/renderer/src/styles/themes/n8n-${mode}.css`,
        import.meta.url,
      ),
      'utf8',
    );

    return [...css.matchAll(/(--[\w-]+):/g)].map(match => match[1]).sort();
  };

  assert.deepEqual(tokens('light'), tokens('dark'));
  assert.ok(tokens('dark').length > 85);
});

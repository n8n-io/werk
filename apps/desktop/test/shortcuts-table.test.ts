import assert from 'node:assert/strict';
import {readFileSync, readdirSync} from 'node:fs';
import {join, relative} from 'node:path';
import {test} from 'node:test';

import {windowKeyPush, windowTabKey} from '../src/main/window-keys.ts';
import {tabShortcut} from '../src/renderer/src/app/tab-shortcut.ts';
import {buildShortcutEntries} from '../src/renderer/src/features/settings/shortcut-catalog.ts';
import {
  type KeyPress,
  SHORTCUTS,
  SHORTCUT_IDS,
  chordMatches,
  matchesShortcut,
  shortcutAccelerator,
  shortcutKeys,
  shortcutLabel,
} from '../src/shared/shortcuts.ts';

const SRC = join(import.meta.dirname, '..', 'src');

/** Files that check modifier keys without the shortcut table, and why that's fine. Keep it short. */
const NOT_SHORTCUTS: Record<string, string> = {
  'renderer/src/lib/transcript-links.ts':
    'a modified click opens a link elsewhere',
  'renderer/src/features/terminal/terminal-links.ts':
    'Cmd/Ctrl-click opens a terminal link',
  'renderer/src/features/explorer/content-search.tsx':
    'Cmd/Ctrl-click opens a match to the side',
  'renderer/src/features/artifacts/project-tree.tsx':
    'Cmd/Ctrl with click or Enter opens a file to the side',
  'renderer/src/features/sidebar/branch-picker.tsx':
    "Cmd/Ctrl with Enter picks the row's other action",
  'renderer/src/lib/tab-keys.ts':
    'arrow keys in a tab list step aside for modified presses',
  'renderer/src/features/command-palette/command-palette.tsx':
    "Ctrl+N/P move in the palette's list",
  'renderer/src/features/sidebar/new-worktree-dialog.tsx':
    "Ctrl+N/P move in the dialog's list",
  'renderer/src/features/sidebar/manage-worktrees-dialog.tsx':
    "Ctrl+N/P and Cmd+A in the dialog's list",
  'renderer/src/features/find/find-bar.tsx':
    "the find field's own Enter, Cmd+G and Cmd+F",
  'renderer/src/features/find/web-find-bar.tsx':
    "the find field's own Enter, Cmd+G and Cmd+F",
  'renderer/src/features/onboarding/welcome-step.tsx':
    "onboarding's keys step aside for modified presses",
  'renderer/src/features/onboarding/appearance-step.tsx':
    "onboarding's keys step aside for modified presses",
  'renderer/src/features/onboarding/onboarding.tsx':
    "onboarding's keys step aside for modified presses",
  'renderer/src/features/settings/use-shortcuts-view.ts':
    "the shortcuts page's own key capture",
};

const MODIFIER_CHECK =
  /\b(?:metaKey|ctrlKey|altKey)\b|\binput\.(?:meta|control|alt)\b|\bKeyMod\./;

const TABLE_IMPORT = /from '(?:[./]+\/shared\/shortcuts|@\/lib\/shortcuts)'/;
/** A shortcut id passed to the table's functions, first or second argument. */
const ID_ARGUMENT =
  /\b(?:isShortcut|matchesShortcut|shortcutHint|shortcutLabel|shortcutAccelerator|shortcutChords|monacoKeys)\(\s*(?:[^,()]+,\s*)?'([a-z0-9-]+)'/g;

function sources(): {path: string; text: string}[] {
  return readdirSync(SRC, {recursive: true, encoding: 'utf8'})
    .filter(f => /\.tsx?$/.test(f) && !f.endsWith('.d.ts'))
    .map(f => ({
      path: relative(SRC, join(SRC, f)).split('\\').join('/'),
      text: readFileSync(join(SRC, f), 'utf8'),
    }));
}

const press = (
  key: string,
  code: string,
  mods: Partial<KeyPress> = {},
): KeyPress => ({
  key,
  code,
  metaKey: false,
  ctrlKey: false,
  altKey: false,
  shiftKey: false,
  ...mods,
});

test('every file that checks modifier keys goes through the shortcut table, or says why not', () => {
  const files = sources();
  const offenders = files
    .filter(f => MODIFIER_CHECK.test(f.text) && !TABLE_IMPORT.test(f.text))
    .map(f => f.path)
    .filter(path => path !== 'shared/shortcuts.ts' && !(path in NOT_SHORTCUTS));

  assert.deepEqual(
    offenders,
    [],
    'Match shortcuts with matchesShortcut / isShortcut (shared/shortcuts.ts), or add the file to NOT_SHORTCUTS with a reason',
  );

  for (const path of Object.keys(NOT_SHORTCUTS)) {
    const file = files.find(f => f.path === path);
    assert.ok(file, `${path} is on NOT_SHORTCUTS but no longer exists`);
    assert.ok(
      MODIFIER_CHECK.test(file.text) && !TABLE_IMPORT.test(file.text),
      `${path} no longer needs to be on NOT_SHORTCUTS`,
    );
  }
});

test('every shortcut in the table has a handler that asks for it, unless it is a convention', () => {
  const used = new Set<string>();

  for (const {path, text} of sources()) {
    if (
      path === 'shared/shortcuts.ts' ||
      path.startsWith('renderer/src/features/settings/')
    )
      continue;
    if (!TABLE_IMPORT.test(text)) continue;
    for (const [, id] of text.matchAll(ID_ARGUMENT)) if (id) used.add(id);

    // Tables of ids, e.g. panel-shortcut.ts's PANEL_SHORTCUTS, typed as ShortcutId.
    if (text.includes('ShortcutId')) {
      for (const id of SHORTCUT_IDS) if (text.includes(`'${id}'`)) used.add(id);
    }
  }

  for (const id of SHORTCUT_IDS) {
    if (SHORTCUTS[id].convention) {
      assert.ok(
        !used.has(id),
        `${id} is a convention but a handler asks for it`,
      );
    } else assert.ok(used.has(id), `no handler asks for shortcut ${id}`);
  }
});

test('Settings lists every shortcut in the table where it has keys, unless it says listed: false', () => {
  const listed = new Set(
    buildShortcutEntries({voiceControl: true}).map(e => e.id),
  );

  for (const id of SHORTCUT_IDS) {
    const expected =
      SHORTCUTS[id].listed !== false && shortcutKeys(id) !== null;

    assert.equal(listed.has(id), expected, id);
  }

  assert.equal(
    buildShortcutEntries().some(e => SHORTCUTS[e.id].flag === 'voiceControl'),
    false,
  );
});

test('a chord needs its modifiers, refuses others unless optional, and matches its key by character or position', () => {
  const chord = {
    mods: ['meta'] as const,
    optional: ['shift'] as const,
    chars: ['k', 'K'],
  };

  assert.equal(chordMatches(chord, press('k', 'KeyK', {metaKey: true})), true);
  assert.equal(
    chordMatches(chord, press('K', 'KeyK', {metaKey: true, shiftKey: true})),
    true,
  );

  assert.equal(chordMatches(chord, press('k', 'KeyK')), false);
  assert.equal(
    chordMatches(chord, press('k', 'KeyK', {metaKey: true, altKey: true})),
    false,
  );
  // By character: wherever the layout puts K.

  assert.equal(chordMatches(chord, press('k', 'KeyV', {metaKey: true})), true);
  assert.equal(chordMatches(chord, press('v', 'KeyK', {metaKey: true})), false);

  const byCode = {mods: ['ctrl'] as const, codes: ['Backquote']};
  assert.equal(
    chordMatches(byCode, press('²', 'Backquote', {ctrlKey: true})),
    true,
  );

  assert.equal(
    chordMatches(byCode, press('`', 'IntlBackslash', {ctrlKey: true})),
    false,
  );

  // Exactly the character typed: comment-selection's 'c' isn't 'C'.
  assert.equal(
    matchesShortcut('comment-selection', press('c', 'KeyC'), {mac: true}),
    true,
  );

  assert.equal(
    matchesShortcut('comment-selection', press('C', 'KeyC', {shiftKey: true}), {
      mac: true,
    }),
    false,
  );
});

test('window keys match the character typed on desktop and the key position on the web', () => {
  // AZERTY: the key printed W sits where QWERTY has Z.
  const azertyW = {
    type: 'keyDown',
    key: 'w',
    code: 'KeyZ',
    meta: true,
    control: false,
    alt: false,
    shift: false,
  };

  assert.equal(windowKeyPush(azertyW, 'darwin'), 'closeKey');
  assert.equal(windowKeyPush({...azertyW, shift: true}, 'darwin'), null);
  assert.equal(windowKeyPush({...azertyW, type: 'keyUp'}, 'darwin'), null);
  assert.equal(
    windowKeyPush({...azertyW, key: ',', code: 'KeyM'}, 'darwin'),
    'settingsKey',
  );

  const web = {mac: true, local: false};
  assert.equal(
    matchesShortcut('close-tab', press('z', 'KeyW', {altKey: true}), web),
    true,
  );

  assert.equal(
    matchesShortcut('close-tab', press('w', 'KeyZ', {altKey: true}), web),
    false,
  );

  assert.equal(
    matchesShortcut('close-tab', press('z', 'KeyW', {metaKey: true}), web),
    true,
  );
});

test('Cmd+1–9 takes the digit row on the web and the number pad as well on desktop', () => {
  const numpad3 = {
    type: 'keyDown',
    key: '3',
    code: 'Numpad3',
    meta: true,
    control: false,
    alt: false,
    shift: false,
  };

  assert.deepEqual(windowTabKey(numpad3, 'darwin'), {
    kind: 'workspace',
    index: 3,
  });

  assert.deepEqual(
    windowTabKey({...numpad3, code: 'Digit3', key: '"'}, 'darwin'),
    {kind: 'workspace', index: 3},
  );

  assert.equal(tabShortcut(press('3', 'Numpad3', {metaKey: true}), true), null);
  assert.deepEqual(tabShortcut(press('"', 'Digit3', {metaKey: true}), true), {
    kind: 'workspace',
    index: 3,
  });

  assert.deepEqual(
    tabShortcut(
      press('}', 'BracketRight', {metaKey: true, shiftKey: true}),
      true,
    ),
    {kind: 'cycle', step: 1},
  );

  assert.deepEqual(
    tabShortcut(press('Tab', 'Tab', {ctrlKey: true, shiftKey: true}), false),
    {kind: 'cycle', step: -1},
  );
});

test('labels for tooltips come from the table', () => {
  const mac = {mac: true};
  const win = {mac: false};
  assert.equal(shortcutLabel('panel-search', mac), '⇧⌘F');
  assert.equal(shortcutLabel('panel-search', win), 'Ctrl+Shift+F');
  assert.equal(shortcutLabel('panel-changes', mac), '⌃⇧G');
  assert.equal(shortcutLabel('panel-changes', win), undefined);
  assert.equal(shortcutLabel('next-tab', mac), '⇧⌘]');
  assert.equal(shortcutLabel('toggle-terminal', win), 'Ctrl+`');
  assert.equal(shortcutLabel('close-tab', {mac: true, local: false}), '⌥W');
  assert.equal(shortcutLabel('pick-project', win, '3'), 'Ctrl+3');
  assert.equal(shortcutLabel('voice-global', mac), '⇧⌘Space');
  assert.equal(
    shortcutLabel('send-message', {mac: true, sendKey: 'mod-enter'}),
    '⌘Enter',
  );

  assert.equal(
    shortcutAccelerator('voice-global'),
    'CommandOrControl+Shift+Space',
  );
});

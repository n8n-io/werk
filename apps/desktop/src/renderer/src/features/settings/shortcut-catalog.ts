import {
  type KeyChord,
  type KeyPress,
  SHORTCUTS,
  SHORTCUT_IDS,
  type SendKey,
  type ShortcutCategory,
  type ShortcutIconName,
  type ShortcutId,
  chordKeyLabel,
  chordMatches,
  chordTokens,
  shortcutKeys,
} from '../../../../shared/shortcuts';

export type {ShortcutCategory, ShortcutIconName};

export type ShortcutFilter = 'all' | ShortcutCategory;

type ShortcutModifier = 'primary' | 'ctrl' | 'shift' | 'alt';

export interface ShortcutBinding {
  readonly modifiers: readonly ShortcutModifier[];
  /** Visual keycap id(s) on the keyboard map (e.g. `['k']` or `['1'..'9']`). */
  readonly keyIds: readonly string[];
  /** Human-readable label for the main keycap token, e.g. `'K'`, `'1–9'`, `'`'`. */
  readonly keyLabel: string;
  /** The chord in the shortcut table this binding shows. */
  readonly chord: KeyChord;
}

export interface ShortcutEntry {
  readonly id: ShortcutId;
  readonly category: ShortcutCategory;
  readonly label: string;
  readonly description: string;
  readonly icon: ShortcutIconName;
  /** Binding on macOS, or `null` when unavailable on macOS. */
  readonly mac: ShortcutBinding | null;
  /** Binding on Windows / Linux, or `null` when unavailable there. */
  readonly win: ShortcutBinding | null;
  /** Other ways to press it, shown after the binding (Ctrl+Tab as well as Cmd+Shift+]). */
  readonly alternates: {
    readonly mac: readonly ShortcutBinding[];
    readonly win: readonly ShortcutBinding[];
  };
  /** Every chord the handler matches, quiet ones included. */
  readonly chords: {
    readonly mac: readonly KeyChord[];
    readonly win: readonly KeyChord[];
  };
}

export interface KeyboardKey {
  readonly id: string;
  readonly label: string;
  readonly secondary?: string;
  /** Relative keycap width in standard 1u key units (each row sums to 15u). */
  readonly width?: number;
  readonly kind?: 'key' | 'modifier' | 'space' | 'arrow';
}

export interface ShortcutCatalogOptions {
  /** Composer submit preference (`enter` or `mod-enter`). Defaults to `'enter'`. */
  readonly sendKey?: SendKey;
  /** Whether the `voiceControl` feature flag is enabled. Defaults to `false`. */
  readonly voiceControl?: boolean;
  /** Whether running in the local desktop Electron app (`true`) or web build (`false`). Defaults to `true`. */
  readonly local?: boolean;
}

export const SHORTCUT_CATEGORIES: readonly {
  id: ShortcutCategory;
  label: string;
}[] = [
  {id: 'navigation', label: 'Navigation'},
  {id: 'tabs', label: 'Tabs & Panes'},
  {id: 'panels', label: 'Panels & Find'},
  {id: 'composer', label: 'Chat & Composer'},
  {id: 'terminal', label: 'Terminal'},
  {id: 'editor', label: 'Files & Artefacts'},
  {id: 'voice', label: 'Voice'},
];

/** A table chord as the map shows it: its modifiers, keycap(s) and key label. */
function toBinding(chord: KeyChord, isMac: boolean): ShortcutBinding {
  const modifiers: ShortcutModifier[] = [];

  for (const mod of chord.mods) {
    if (mod === 'shift' || mod === 'alt') modifiers.push(mod);
    else if (mod === (isMac ? 'meta' : 'ctrl')) modifiers.push('primary');
    else if (mod === 'ctrl') modifiers.push('ctrl');
  }

  const keyIds = new Set<string>();

  for (const code of chord.codes ?? []) {
    const id = eventToKeyId({key: '', code});
    if (id) keyIds.add(id);
  }

  for (const key of chord.chars ?? []) {
    const id = eventToKeyId({key, code: ''});
    if (id) keyIds.add(id);
  }

  return {
    modifiers,
    keyIds: [...keyIds],
    keyLabel: chordKeyLabel(chord),
    chord,
  };
}

/**
 * The shortcuts Settings lists, read from the shortcut table (shared/shortcuts.ts) for where Loop runs, the user's
 * send-key preference and active feature flags.
 */
export function buildShortcutEntries(
  options: ShortcutCatalogOptions = {},
): readonly ShortcutEntry[] {
  const context = {
    local: options.local ?? true,
    sendKey: options.sendKey ?? 'enter',
  };

  const entries: ShortcutEntry[] = [];

  for (const id of SHORTCUT_IDS) {
    const def = SHORTCUTS[id];
    if (def.listed === false) continue;
    if (def.flag === 'voiceControl' && !options.voiceControl) continue;
    const keys = shortcutKeys(id, context);
    if (!keys) continue;

    const shown = (isMac: boolean) =>
      (isMac ? keys.mac : keys.win)
        .filter(chord => !chord.quiet)
        .map(chord => toBinding(chord, isMac));

    const [mac = null, ...macAlternates] = shown(true);
    const [win = null, ...winAlternates] = shown(false);

    entries.push({
      id,
      category: def.category,
      label: def.label,
      description: def.description,
      icon: def.icon,
      mac,
      win,
      alternates: {mac: macAlternates, win: winAlternates},
      chords: keys,
    });
  }

  return entries;
}

// Every row sums to 15u so the visual keyboard aligns flush on both edges.
const ROW_NUMBERS: readonly KeyboardKey[] = [
  {id: 'esc', label: 'Esc', width: 0.9, kind: 'modifier'},
  {id: 'backquote', label: '`', width: 0.9},
  {id: '1', label: '1'},
  {id: '2', label: '2'},
  {id: '3', label: '3'},
  {id: '4', label: '4'},
  {id: '5', label: '5'},
  {id: '6', label: '6'},
  {id: '7', label: '7'},
  {id: '8', label: '8'},
  {id: '9', label: '9'},
  {id: '0', label: '0'},
  {id: 'minus', label: '-', width: 0.9},
  {id: 'equal', label: '=', width: 0.9},
  {id: 'backspace', label: '⌫', width: 1.4, kind: 'modifier'},
];

const ROW_QWERTY: readonly KeyboardKey[] = [
  {id: 'tab', label: 'Tab', width: 1.5, kind: 'modifier'},
  {id: 'q', label: 'Q'},
  {id: 'w', label: 'W'},
  {id: 'e', label: 'E'},
  {id: 'r', label: 'R'},
  {id: 't', label: 'T'},
  {id: 'y', label: 'Y'},
  {id: 'u', label: 'U'},
  {id: 'i', label: 'I'},
  {id: 'o', label: 'O'},
  {id: 'p', label: 'P'},
  {id: 'bracket-left', label: '['},
  {id: 'bracket-right', label: ']'},
  {id: 'backslash', label: '\\', width: 1.5},
];

const ROW_HOME: readonly KeyboardKey[] = [
  {id: 'caps', label: 'Caps', width: 1.75, kind: 'modifier'},
  {id: 'a', label: 'A'},
  {id: 's', label: 'S'},
  {id: 'd', label: 'D'},
  {id: 'f', label: 'F'},
  {id: 'g', label: 'G'},
  {id: 'h', label: 'H'},
  {id: 'j', label: 'J'},
  {id: 'k', label: 'K'},
  {id: 'l', label: 'L'},
  {id: 'semicolon', label: ';'},
  {id: 'quote', label: "'"},
  {id: 'enter', label: 'Enter', secondary: '↵', width: 2.25, kind: 'modifier'},
];

const ROW_SHIFT: readonly KeyboardKey[] = [
  {
    id: 'shift-left',
    label: 'Shift',
    secondary: '⇧',
    width: 2.25,
    kind: 'modifier',
  },
  {id: 'z', label: 'Z'},
  {id: 'x', label: 'X'},
  {id: 'c', label: 'C'},
  {id: 'v', label: 'V'},
  {id: 'b', label: 'B'},
  {id: 'n', label: 'N'},
  {id: 'm', label: 'M'},
  {id: 'comma', label: ','},
  {id: 'period', label: '.'},
  {id: 'slash', label: '/'},
  {
    id: 'shift-right',
    label: 'Shift',
    secondary: '⇧',
    width: 2.75,
    kind: 'modifier',
  },
];

/** Builds the 5-row compact ANSI keyboard layout with platform-appropriate modifier labels. */
export function buildKeyboardRows(
  isMac: boolean,
): readonly (readonly KeyboardKey[])[] {
  const bottomRow: readonly KeyboardKey[] = isMac
    ? [
        {
          id: 'ctrl-left',
          label: '⌃',
          secondary: 'Ctrl',
          width: 1.25,
          kind: 'modifier',
        },
        {
          id: 'alt-left',
          label: '⌥',
          secondary: 'Opt',
          width: 1.25,
          kind: 'modifier',
        },
        {
          id: 'meta-left',
          label: '⌘',
          secondary: 'Cmd',
          width: 1.5,
          kind: 'modifier',
        },
        {id: 'space', label: 'Space', width: 5.75, kind: 'space'},
        {id: 'meta-right', label: '⌘', width: 1.25, kind: 'modifier'},
        {id: 'arrow-left', label: '←', width: 1, kind: 'arrow'},
        {id: 'arrow-up', label: '↑', width: 1, kind: 'arrow'},
        {id: 'arrow-down', label: '↓', width: 1, kind: 'arrow'},
        {id: 'arrow-right', label: '→', width: 1, kind: 'arrow'},
      ]
    : [
        {id: 'ctrl-left', label: 'Ctrl', width: 1.5, kind: 'modifier'},
        {id: 'meta-left', label: 'Win', width: 1.25, kind: 'modifier'},
        {id: 'alt-left', label: 'Alt', width: 1.25, kind: 'modifier'},
        {id: 'space', label: 'Space', width: 5.75, kind: 'space'},
        {id: 'alt-right', label: 'Alt', width: 1.25, kind: 'modifier'},
        {id: 'arrow-left', label: '←', width: 1, kind: 'arrow'},
        {id: 'arrow-up', label: '↑', width: 1, kind: 'arrow'},
        {id: 'arrow-down', label: '↓', width: 1, kind: 'arrow'},
        {id: 'arrow-right', label: '→', width: 1, kind: 'arrow'},
      ];

  return [ROW_NUMBERS, ROW_QWERTY, ROW_HOME, ROW_SHIFT, bottomRow];
}

/** Returns the active binding for a shortcut on the selected platform, or `null` if unavailable. */
export function bindingForPlatform(
  entry: ShortcutEntry,
  isMac: boolean,
): ShortcutBinding | null {
  return isMac ? entry.mac : entry.win;
}

/** Every shown binding for a shortcut on the selected platform: its binding, then its alternates. */
function allBindings(
  entry: ShortcutEntry,
  isMac: boolean,
): readonly ShortcutBinding[] {
  const binding = bindingForPlatform(entry, isMac);
  if (!binding) return [];

  return [binding, ...(isMac ? entry.alternates.mac : entry.alternates.win)];
}

/** Filters shortcuts by category and platform availability. */
export function filterShortcuts(
  entries: readonly ShortcutEntry[],
  filter: ShortcutFilter,
  isMac: boolean,
): readonly ShortcutEntry[] {
  return entries.filter(entry => {
    if (!bindingForPlatform(entry, isMac)) return false;

    return filter === 'all' || entry.category === filter;
  });
}

function modifierKeyId(modifier: ShortcutModifier, isMac: boolean): string {
  switch (modifier) {
    case 'primary':
      return isMac ? 'meta-left' : 'ctrl-left';
    case 'ctrl':
      return 'ctrl-left';
    case 'shift':
      return 'shift-left';
    case 'alt':
      return 'alt-left';
  }
}

/** Returns the shortcuts associated with a given keycap id (including modifiers), by any of their bindings. */
export function shortcutsForKey(
  entries: readonly ShortcutEntry[],
  keyId: string,
  isMac: boolean,
  filter: ShortcutFilter = 'all',
): readonly ShortcutEntry[] {
  const visible = filterShortcuts(entries, filter, isMac);
  const anyBinding = (
    entry: ShortcutEntry,
    test: (binding: ShortcutBinding) => boolean,
  ) => allBindings(entry, isMac).some(test);

  if (keyId === 'meta-left' || keyId === 'meta-right') {
    if (!isMac) return [];

    return visible.filter(entry =>
      anyBinding(entry, b => b.modifiers.includes('primary')),
    );
  }

  if (keyId === 'ctrl-left') {
    return visible.filter(entry =>
      anyBinding(entry, b =>
        isMac
          ? b.modifiers.includes('ctrl')
          : b.modifiers.includes('primary') || b.modifiers.includes('ctrl'),
      ),
    );
  }

  if (keyId === 'shift-left' || keyId === 'shift-right') {
    return visible.filter(entry =>
      anyBinding(entry, b => b.modifiers.includes('shift')),
    );
  }

  if (keyId === 'alt-left' || keyId === 'alt-right') {
    return visible.filter(entry =>
      anyBinding(entry, b => b.modifiers.includes('alt')),
    );
  }

  return visible.filter(entry =>
    anyBinding(entry, b => b.keyIds.includes(keyId)),
  );
}

function bindingKeyIds(binding: ShortcutBinding, isMac: boolean): string[] {
  return [
    ...binding.modifiers.map(mod => modifierKeyId(mod, isMac)),
    ...binding.keyIds,
  ];
}

/** Returns every keycap id involved in triggering `entry` (its modifier(s) plus its main key(s)). */
export function activeKeyIdsForShortcut(
  entry: ShortcutEntry,
  isMac: boolean,
): readonly string[] {
  const binding = bindingForPlatform(entry, isMac);

  return binding ? [...new Set(bindingKeyIds(binding, isMac))] : [];
}

/** Every keycap id any of `entry`'s bindings uses, alternates included: the keys that lead to it on the map. */
export function boundKeyIdsForShortcut(
  entry: ShortcutEntry,
  isMac: boolean,
): readonly string[] {
  return [
    ...new Set(
      allBindings(entry, isMac).flatMap(binding =>
        bindingKeyIds(binding, isMac),
      ),
    ),
  ];
}

/** Formats a shortcut as individual keycap tokens for display, e.g. `['⌘', 'K']` or `['Ctrl', 'K']`. */
export function formatShortcutKeys(
  entry: ShortcutEntry,
  isMac: boolean,
): readonly string[] {
  const binding = bindingForPlatform(entry, isMac);

  return binding ? chordTokens(binding.chord, isMac, binding.keyLabel) : [];
}

/** Formats a shortcut's alternates as keycap tokens, e.g. `[['⌃', 'Tab']]` for Next tab on macOS. */
export function formatAlternateKeys(
  entry: ShortcutEntry,
  isMac: boolean,
): readonly (readonly string[])[] {
  if (!bindingForPlatform(entry, isMac)) return [];

  return (isMac ? entry.alternates.mac : entry.alternates.win).map(binding =>
    chordTokens(binding.chord, isMac, binding.keyLabel),
  );
}

const CODE_EVENT_MAP: Readonly<Record<string, string>> = {
  Escape: 'esc',
  Backquote: 'backquote',
  Minus: 'minus',
  Equal: 'equal',
  Backspace: 'backspace',
  Tab: 'tab',
  BracketLeft: 'bracket-left',
  BracketRight: 'bracket-right',
  Backslash: 'backslash',
  CapsLock: 'caps',
  Semicolon: 'semicolon',
  Quote: 'quote',
  Enter: 'enter',
  NumpadEnter: 'enter',
  ShiftLeft: 'shift-left',
  ShiftRight: 'shift-right',
  Comma: 'comma',
  Period: 'period',
  Slash: 'slash',
  ControlLeft: 'ctrl-left',
  ControlRight: 'ctrl-left',
  AltLeft: 'alt-left',
  AltRight: 'alt-right',
  MetaLeft: 'meta-left',
  MetaRight: 'meta-right',
  Space: 'space',
  ArrowLeft: 'arrow-left',
  ArrowUp: 'arrow-up',
  ArrowDown: 'arrow-down',
  ArrowRight: 'arrow-right',
};

const KEY_EVENT_MAP: Readonly<Record<string, string>> = {
  Escape: 'esc',
  '`': 'backquote',
  '~': 'backquote',
  Backspace: 'backspace',
  Tab: 'tab',
  CapsLock: 'caps',
  Enter: 'enter',
  ' ': 'space',
  ArrowLeft: 'arrow-left',
  ArrowRight: 'arrow-right',
  ArrowUp: 'arrow-up',
  ArrowDown: 'arrow-down',
  '-': 'minus',
  _: 'minus',
  '=': 'equal',
  '+': 'equal',
  '[': 'bracket-left',
  ']': 'bracket-right',
  '\\': 'backslash',
  ';': 'semicolon',
  "'": 'quote',
  ',': 'comma',
  '.': 'period',
  '/': 'slash',
};

/** Maps a DOM KeyboardEvent to the corresponding visual keyboard key id, if present on the layout. */
export function eventToKeyId(
  event: Pick<KeyboardEvent, 'key' | 'code'>,
): string | null {
  if (event.code) {
    const byCode = CODE_EVENT_MAP[event.code];
    if (byCode) return byCode;
    if (/^Key[A-Z]$/.test(event.code)) return event.code.slice(3).toLowerCase();
    if (/^Digit[0-9]$/.test(event.code)) return event.code.slice(5);
  }

  const mapped = KEY_EVENT_MAP[event.key];
  if (mapped) return mapped;

  const lower = event.key.toLowerCase();
  if (/^[a-z0-9]$/.test(lower)) return lower;

  return null;
}

/** Returns true when a DOM KeyboardEvent is any entry's shortcut on the given platform, as its handler matches it. */
export function matchesAnyShortcut(
  event: KeyPress,
  entries: readonly ShortcutEntry[],
  isMac: boolean,
): boolean {
  return entries.some(entry =>
    (isMac ? entry.chords.mac : entry.chords.win).some(chord =>
      chordMatches(chord, event),
    ),
  );
}

/** The catalog with the default options; built last, after the key maps it reads. */
export const SHORTCUT_ENTRIES: readonly ShortcutEntry[] =
  buildShortcutEntries();

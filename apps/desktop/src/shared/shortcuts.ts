/**
 * Every keyboard shortcut in Loop, defined once. Handlers ask `matchesShortcut(id, event, env)` instead of comparing
 * keys themselves, tooltips ask `shortcutLabel`, and Settings → Keyboard shortcuts lists this table, so the page can't
 * miss or misdescribe a shortcut. test/shortcuts-table.test.ts fails when an entry has no handler, or when a file
 * checks modifier keys without coming here (or being on its list of reasoned exceptions).
 *
 * Each entry says how its key is matched, and that is what the handler does: by the character typed (`chars`, which
 * follows the keyboard layout) or by the key's position (`codes`, the same physical key on every layout).
 */

export type ShortcutCategory =
  | 'navigation'
  | 'tabs'
  | 'panels'
  | 'composer'
  | 'terminal'
  | 'editor'
  | 'voice';

export type ShortcutIconName =
  | 'search'
  | 'threads'
  | 'file-search'
  | 'compose'
  | 'settings'
  | 'terminal'
  | 'tab-plus'
  | 'close'
  | 'split-right'
  | 'split-down'
  | 'tab-next'
  | 'tab-prev'
  | 'hash'
  | 'panel'
  | 'folder'
  | 'git'
  | 'ports'
  | 'find'
  | 'arrow-down'
  | 'arrow-up'
  | 'arrow-left'
  | 'arrow-right'
  | 'send'
  | 'newline'
  | 'expand'
  | 'undo'
  | 'redo'
  | 'quote'
  | 'comment'
  | 'eraser'
  | 'save'
  | 'copy'
  | 'zoom-in'
  | 'zoom-out'
  | 'zoom-reset'
  | 'reorder'
  | 'mic';

type ShortcutModifier = 'meta' | 'ctrl' | 'alt' | 'shift';

const MODIFIERS: readonly ShortcutModifier[] = ['meta', 'ctrl', 'alt', 'shift'];

/** One way to press a shortcut. */
export interface KeyChord {
  /** Modifiers that must be held. Any other must not be, unless it's in `optional`. */
  readonly mods: readonly ShortcutModifier[];
  /** Modifiers that may be held or not. */
  readonly optional?: readonly ShortcutModifier[];
  /** Matches when the character typed (`KeyboardEvent.key`, exactly) is one of these: follows the keyboard layout. */
  readonly chars?: readonly string[];
  /** Matches when the key's position (`KeyboardEvent.code`) is one of these: the same physical key on every layout. */
  readonly codes?: readonly string[];
  /** The key's label when its own name won't do, e.g. `'1–9'`. */
  readonly label?: string;
  /** Matched but never shown: a leniency (Ctrl as well as Cmd), not a way to press it worth listing. */
  readonly quiet?: boolean;
}

/** A shortcut's chords on macOS and elsewhere, the first shown one being how it's listed; none where it's absent. */
export interface ShortcutKeys {
  readonly mac: readonly KeyChord[];
  readonly win: readonly KeyChord[];
}

export type SendKey = 'enter' | 'mod-enter';

/** Where Loop runs and how it's set up, which some shortcuts' keys depend on. */
export interface ShortcutContext {
  /** The desktop app (true) or the web build (false). */
  readonly local: boolean;
  /** The composer's send key preference. */
  readonly sendKey: SendKey;
}

export interface ShortcutEnv extends Partial<ShortcutContext> {
  readonly mac: boolean;
}

export interface ShortcutDef {
  readonly category: ShortcutCategory;
  readonly label: string;
  readonly description: string;
  readonly icon: ShortcutIconName;
  /** Its keys, or a function of the context for keys that depend on it; null where it has none. */
  readonly keys:
    | ShortcutKeys
    | ((context: ShortcutContext) => ShortcutKeys | null);
  /** False to keep it working but out of Settings. */
  readonly listed?: boolean;
  /** Only while this feature flag is on. */
  readonly flag?: 'voiceControl';
  /**
   * Done by the browser, or by many widgets each its own way (Esc closes, Shift+Enter breaks a line), so no handler
   * asks for it here.
   */
  readonly convention?: boolean;
  /** For a system-wide shortcut, the Electron accelerator main registers. */
  readonly accelerator?: string;
}

/** What a shortcut is matched against: a DOM or React keyboard event, or main's input mapped by `fromElectronInput`. */
export interface KeyPress {
  readonly key: string;
  readonly code?: string;
  readonly metaKey: boolean;
  readonly ctrlKey: boolean;
  readonly altKey: boolean;
  readonly shiftKey: boolean;
}

type KeySpec = Pick<KeyChord, 'chars' | 'codes' | 'label'>;

/** Keys matched by exactly the character typed: `typed('q')` doesn't match `'Q'`. */
const typed = (...chars: string[]): KeySpec => ({chars});
/** A letter, matched by the character typed in either case. */
const letter = (l: string): KeySpec => ({chars: [l, l.toUpperCase()]});
/** Keys matched by where they sit (`KeyboardEvent.code`), whatever the layout prints on them. */
const at = (...codes: string[]): KeySpec => ({codes});

const both = (...chords: KeyChord[]): ShortcutKeys => ({
  mac: chords,
  win: chords,
});

const macOnly = (keys: ShortcutKeys): ShortcutKeys => ({
  mac: keys.mac,
  win: [],
});

const either = (...keys: ShortcutKeys[]): ShortcutKeys => ({
  mac: keys.flatMap(k => k.mac),
  win: keys.flatMap(k => k.win),
});

const quietly = (keys: ShortcutKeys): ShortcutKeys => ({
  mac: keys.mac.map(c => ({...c, quiet: true})),
  win: keys.win.map(c => ({...c, quiet: true})),
});

/** Cmd on macOS, Ctrl elsewhere, with `extra` held too and nothing else (but `rest.optional`). */
function cmd(
  key: KeySpec,
  extra: ShortcutModifier[] = [],
  rest: Partial<KeyChord> = {},
): ShortcutKeys {
  return {
    mac: [{mods: ['meta', ...extra], ...key, ...rest}],
    win: [{mods: ['ctrl', ...extra], ...key, ...rest}],
  };
}

/** Cmd or Ctrl (or both) on every platform: the platform's own is shown, the other matched quietly. */
function cmdOrCtrl(
  key: KeySpec,
  extra: ShortcutModifier[] = [],
  optional: ShortcutModifier[] = [],
): ShortcutKeys {
  const meta: KeyChord = {
    mods: ['meta', ...extra],
    optional: ['ctrl', ...optional],
    ...key,
  };

  const ctrl: KeyChord = {
    mods: ['ctrl', ...extra],
    optional: ['meta', ...optional],
    ...key,
  };

  return {
    mac: [meta, {...ctrl, quiet: true}],
    win: [ctrl, {...meta, quiet: true}],
  };
}

/**
 * Cmd+W, Cmd+N and Cmd+T: on desktop main takes them by the character typed. A browser keeps those for itself, so on
 * the web Alt+ stands in (and Cmd+ is taken too, should the browser ever let it through), by the key's position.
 */
function windowKey(char: string, code: string): ShortcutDef['keys'] {
  return ({local}) =>
    local
      ? cmd(letter(char))
      : either(both({mods: ['alt'], ...at(code)}), quietly(cmd(at(code))));
}

/** The terminal's own keys: Cmd on macOS (Shift or not), Ctrl+Shift elsewhere (the Windows key or not). */
const terminalKey = (key: KeySpec): ShortcutKeys => ({
  mac: [{mods: ['meta'], optional: ['shift'], ...key}],
  win: [{mods: ['ctrl', 'shift'], optional: ['meta'], ...key}],
});

const DIGITS = ['1', '2', '3', '4', '5', '6', '7', '8', '9'];
const DIGIT_CODES = DIGITS.map(d => `Digit${d}`);

const SHORTCUT_DEFS = {
  // Navigation
  palette: {
    category: 'navigation',
    label: 'Command palette',
    description: 'Jump to threads, actions, or settings from anywhere.',
    icon: 'search',
    keys: cmd(letter('k')),
  },
  'switch-thread': {
    category: 'navigation',
    label: 'Switch thread',
    description: 'Open the command palette directly on the thread switcher.',
    icon: 'threads',
    keys: cmd(at('KeyE')),
  },
  'quick-open': {
    category: 'navigation',
    label: 'Quick open file',
    description: 'Find and open a file in the current project by name.',
    icon: 'file-search',
    keys: cmd(letter('p')),
  },
  'new-thread': {
    category: 'navigation',
    label: 'New thread',
    description: 'Start a fresh thread in the current project or worktree.',
    icon: 'compose',
    keys: windowKey('n', 'KeyN'),
  },
  settings: {
    category: 'navigation',
    label: 'Open settings',
    description: 'Open Settings on your last visited tab.',
    icon: 'settings',
    keys: cmd(typed(',')),
  },
  'toggle-terminal': {
    category: 'navigation',
    label: 'Toggle terminal',
    description: 'Flip between the conversation and a terminal.',
    icon: 'terminal',
    keys: both({mods: ['ctrl'], optional: ['shift'], ...at('Backquote')}),
  },
  'pick-project': {
    category: 'navigation',
    label: 'Go to project 1–9',
    description: 'Open the project at that place in the app rail.',
    icon: 'hash',
    // Main also takes the digit typed, so the number pad works; the web's handler only ever took the digit row.
    keys: ({local}) =>
      cmd(
        local
          ? {codes: DIGIT_CODES, chars: DIGITS, label: '1–9'}
          : {codes: DIGIT_CODES, label: '1–9'},
      ),
  },

  // Tabs & Panes
  'new-tab': {
    category: 'tabs',
    label: 'New tab',
    description: 'Open the New Artefact tab in the focused pane.',
    icon: 'tab-plus',
    keys: windowKey('t', 'KeyT'),
  },
  'close-tab': {
    category: 'tabs',
    label: 'Close tab',
    description:
      'Close the active tab or covering view, or start a new thread from chat.',
    icon: 'close',
    keys: windowKey('w', 'KeyW'),
  },
  'split-right': {
    category: 'tabs',
    label: 'Split pane right',
    description: 'Split the focused pane to the right with a new tab.',
    icon: 'split-right',
    keys: cmd(at('KeyD')),
  },
  'split-down': {
    category: 'tabs',
    label: 'Split pane down',
    description: 'Split the focused pane to the bottom with a new tab.',
    icon: 'split-down',
    keys: cmd(at('KeyD'), ['shift']),
  },
  'next-tab': {
    category: 'tabs',
    label: 'Next tab',
    description: 'Cycle forward through open tabs in the tab strip.',
    icon: 'tab-next',
    keys: either(
      cmd({codes: ['BracketRight'], chars: [']', '}']}, ['shift']),
      both({mods: ['ctrl'], ...typed('Tab')}),
    ),
  },
  'prev-tab': {
    category: 'tabs',
    label: 'Previous tab',
    description: 'Cycle backward through open tabs in the tab strip.',
    icon: 'tab-prev',
    keys: either(
      cmd({codes: ['BracketLeft'], chars: ['[', '{']}, ['shift']),
      both({mods: ['ctrl', 'shift'], ...typed('Tab')}),
    ),
  },

  // Panels & Find
  'toggle-panel': {
    category: 'panels',
    label: 'Toggle right panel',
    description: 'Show or hide the right-hand panel.',
    icon: 'panel',
    keys: cmd(letter('l')),
  },
  'panel-files': {
    category: 'panels',
    label: 'Explorer',
    description: 'Open or toggle the Files tab in the right panel.',
    icon: 'folder',
    keys: cmd(letter('e'), ['shift']),
  },
  'panel-search': {
    category: 'panels',
    label: 'Search in files',
    description: 'Open the right panel to Files and focus content search.',
    icon: 'search',
    keys: cmd(letter('f'), ['shift']),
  },
  'panel-changes': {
    category: 'panels',
    label: 'Source control',
    description: 'Open or toggle the Changes tab in the right panel.',
    icon: 'git',
    // Cmd+Shift+G is find's, so source control takes the editor's Ctrl chord on macOS and has none elsewhere.
    keys: macOnly(both({mods: ['ctrl', 'shift'], ...letter('g')})),
  },
  'panel-ports': {
    category: 'panels',
    label: 'Ports',
    description: 'Open or toggle the Ports tab in the right panel.',
    icon: 'ports',
    // Ctrl+Shift+I is Chromium's dev tools off macOS.
    keys: macOnly(cmd(letter('i'), ['shift'])),
  },
  find: {
    category: 'panels',
    label: 'Find',
    description: 'Search in the current page, open file, or browser tab.',
    icon: 'find',
    keys: ({local}) => (local ? cmd(letter('f')) : null),
  },
  'find-next': {
    category: 'panels',
    label: 'Find next',
    description: 'Jump to the next search match.',
    icon: 'arrow-down',
    keys: ({local}) => (local ? cmd(letter('g')) : null),
  },
  'find-prev': {
    category: 'panels',
    label: 'Find previous',
    description: 'Jump to the previous search match.',
    icon: 'arrow-up',
    keys: ({local}) => (local ? cmd(letter('g'), ['shift']) : null),
  },

  // Chat & Composer
  'send-message': {
    category: 'composer',
    label: 'Send message',
    description: 'Send or queue your message from the composer.',
    icon: 'send',
    keys: ({sendKey}) =>
      sendKey === 'mod-enter'
        ? cmdOrCtrl(typed('Enter'))
        : both({
            mods: [],
            optional: ['meta', 'ctrl', 'alt'],
            ...typed('Enter'),
          }),
  },
  'new-line': {
    category: 'composer',
    label: 'Insert new line',
    description: 'Add a line break inside the composer without sending.',
    icon: 'newline',
    keys: ({sendKey}) =>
      both({mods: sendKey === 'mod-enter' ? [] : ['shift'], ...typed('Enter')}),
    convention: true,
  },
  'accept-suggestion': {
    category: 'composer',
    label: 'Accept suggestion',
    description: 'Take the suggested prompt shown in an empty composer.',
    icon: 'arrow-right',
    keys: both({mods: [], ...typed('Tab')}, {mods: [], ...typed('ArrowRight')}),
  },
  'focus-composer': {
    category: 'composer',
    label: 'Expand composer',
    description: 'Toggle expanded editor mode for writing longer prompts.',
    icon: 'expand',
    keys: cmdOrCtrl(letter('x'), ['shift']),
  },
  'composer-undo': {
    category: 'composer',
    label: 'Undo',
    description: 'Undo the last edit in the composer.',
    icon: 'undo',
    keys: cmdOrCtrl(letter('z')),
  },
  'composer-redo': {
    category: 'composer',
    label: 'Redo',
    description: 'Redo an undone edit in the composer.',
    icon: 'redo',
    keys: either(cmdOrCtrl(letter('z'), ['shift']), {
      mac: [
        {
          mods: ['ctrl'],
          optional: ['meta', 'shift'],
          ...letter('y'),
          quiet: true,
        },
      ],
      win: [{mods: ['ctrl'], optional: ['meta', 'shift'], ...letter('y')}],
    }),
  },
  'quote-selection': {
    category: 'composer',
    label: 'Quote selection',
    description:
      'Quote highlighted text into the composer when the selection pill is visible.',
    icon: 'quote',
    keys: both({mods: [], optional: ['shift'], ...typed('q')}),
  },
  'comment-selection': {
    category: 'composer',
    label: 'Comment on selection',
    description:
      'Attach an inline comment to highlighted text when the selection pill is visible.',
    icon: 'comment',
    keys: both({mods: [], optional: ['shift'], ...typed('c')}),
  },
  'submit-field': {
    category: 'composer',
    label: 'Submit a note',
    description:
      'Commit, send a review note, answer a question, or save a memory, to-do, schedule or export note.',
    icon: 'send',
    keys: cmdOrCtrl(typed('Enter'), [], ['shift', 'alt']),
  },
  dismiss: {
    category: 'composer',
    label: 'Dismiss or return',
    description:
      'Close dialogs, find bar, or expanded composer, or return to chat.',
    icon: 'close',
    keys: both({mods: [], ...typed('Escape')}),
    convention: true,
  },

  // Terminal
  'terminal-clear': {
    category: 'terminal',
    label: 'Clear terminal',
    description: 'Clear the terminal screen and scrollback buffer.',
    icon: 'eraser',
    keys: terminalKey(letter('k')),
  },
  'terminal-search': {
    category: 'terminal',
    label: 'Search terminal',
    description: 'Open the in-terminal search bar.',
    icon: 'find',
    keys: terminalKey(letter('f')),
  },
  'terminal-prev-prompt': {
    category: 'terminal',
    label: 'Previous prompt',
    description: 'Jump to the previous shell prompt (OSC 133).',
    icon: 'arrow-up',
    keys: terminalKey(typed('ArrowUp')),
  },
  'terminal-next-prompt': {
    category: 'terminal',
    label: 'Next prompt',
    description: 'Jump to the next shell prompt (OSC 133).',
    icon: 'arrow-down',
    keys: terminalKey(typed('ArrowDown')),
  },
  'terminal-blur': {
    category: 'terminal',
    label: 'Exit terminal focus',
    description:
      'Blur the terminal so window-wide shortcuts take over (normal buffer).',
    icon: 'close',
    keys: both({mods: [], ...typed('Escape')}),
  },

  // Files & Artefacts
  'save-file': {
    category: 'editor',
    label: 'Save file or artefact',
    description: 'Save edits in the code editor, diff viewer, or artefact.',
    icon: 'save',
    keys: cmd(at('KeyS')),
  },
  'zoom-in': {
    category: 'editor',
    label: 'Zoom in canvas',
    description: 'Zoom in while viewing an artefact canvas.',
    icon: 'zoom-in',
    keys: cmd(typed('=', '+'), [], {optional: ['shift']}),
  },
  'zoom-out': {
    category: 'editor',
    label: 'Zoom out canvas',
    description: 'Zoom out while viewing an artefact canvas.',
    icon: 'zoom-out',
    keys: cmd(typed('-', '_'), [], {optional: ['shift']}),
  },
  'zoom-reset': {
    category: 'editor',
    label: 'Reset canvas zoom',
    description: 'Reset artefact canvas zoom and pan to default.',
    icon: 'zoom-reset',
    keys: cmd(typed('0'), [], {optional: ['shift']}),
  },
  'artefact-prev-page': {
    category: 'editor',
    label: 'Previous artefact page',
    description: 'Flip to the previous page in a multi-page artefact.',
    icon: 'arrow-left',
    keys: both({mods: [], optional: MODIFIERS, ...typed('ArrowLeft')}),
  },
  'artefact-next-page': {
    category: 'editor',
    label: 'Next artefact page',
    description: 'Flip to the next page in a multi-page artefact.',
    icon: 'arrow-right',
    keys: both({mods: [], optional: MODIFIERS, ...typed('ArrowRight')}),
  },
  'artefact-page': {
    category: 'editor',
    label: 'Go to artefact page 1–9',
    description: 'Show that page of a multi-page artefact.',
    icon: 'hash',
    keys: both({mods: [], optional: MODIFIERS, chars: DIGITS, label: '1–9'}),
  },
  'artefact-comment': {
    category: 'editor',
    label: 'Comment on artefact',
    description: 'Turn commenting on or off while viewing an artefact.',
    icon: 'comment',
    // Anything but the platform's Cmd (Ctrl elsewhere) on its own, which is the artefact's own modified keys.
    keys: {
      mac: [
        {mods: [], optional: ['ctrl', 'shift'], ...letter('c')},
        {
          mods: ['meta', 'ctrl'],
          optional: ['shift'],
          ...letter('c'),
          quiet: true,
        },
      ],
      win: [
        {mods: [], optional: ['meta', 'shift'], ...letter('c')},
        {
          mods: ['ctrl', 'meta'],
          optional: ['shift'],
          ...letter('c'),
          quiet: true,
        },
      ],
    },
  },
  'image-copy': {
    category: 'editor',
    label: 'Copy image',
    description: 'Copy the image open in the image viewer.',
    icon: 'copy',
    keys: cmd(at('KeyC')),
  },
  'image-save': {
    category: 'editor',
    label: 'Save image',
    description: 'Save the image open in the image viewer to a file.',
    icon: 'save',
    keys: cmd(at('KeyS')),
  },
  'reorder-item': {
    category: 'editor',
    label: 'Reorder project, worktree or bot',
    description:
      'Move the focused project in the app rail, worktree in the sidebar, or bot in the bots list.',
    icon: 'reorder',
    keys: both({
      mods: ['alt', 'shift'],
      optional: ['meta', 'ctrl'],
      chars: ['ArrowUp', 'ArrowDown'],
      label: '↑ / ↓',
    }),
  },

  // Voice
  'voice-global': {
    category: 'voice',
    label: 'Wake & toggle voice',
    description:
      'System-wide shortcut to focus Loop and toggle realtime voice control.',
    icon: 'mic',
    keys: cmd(at('Space'), ['shift']),
    flag: 'voiceControl',
    accelerator: 'CommandOrControl+Shift+Space',
  },
  'voice-toggle': {
    category: 'voice',
    label: 'Toggle voice control',
    description: 'Start or stop realtime voice control inside Loop.',
    icon: 'mic',
    keys: {
      mac: [{mods: ['meta', 'shift'], optional: ['ctrl'], ...letter('v')}],
      win: [{mods: ['ctrl', 'shift'], optional: ['meta'], ...letter('v')}],
    },
    flag: 'voiceControl',
  },
  'voice-ptt': {
    category: 'voice',
    label: 'Push to talk',
    description: 'Hold Space while voice is active in push-to-talk mode.',
    icon: 'mic',
    keys: both({mods: [], optional: MODIFIERS, ...at('Space')}),
    flag: 'voiceControl',
  },
} satisfies Record<string, ShortcutDef>;

export type ShortcutId = keyof typeof SHORTCUT_DEFS;

/** The table, in the order Settings lists it. */
export const SHORTCUTS: Readonly<Record<ShortcutId, ShortcutDef>> =
  SHORTCUT_DEFS;

export const SHORTCUT_IDS = Object.keys(SHORTCUTS) as ShortcutId[];

/** A shortcut's keys where Loop runs, or null where it has none. */
export function shortcutKeys(
  id: ShortcutId,
  {local = true, sendKey = 'enter'}: Partial<ShortcutContext> = {},
): ShortcutKeys | null {
  const {keys} = SHORTCUTS[id];

  return typeof keys === 'function' ? keys({local, sendKey}) : keys;
}

/** A shortcut's chords on the given platform, quiet ones included; empty where it has none. */
export function shortcutChords(
  id: ShortcutId,
  env: ShortcutEnv,
): readonly KeyChord[] {
  const keys = shortcutKeys(id, env);
  if (!keys) return [];

  return env.mac ? keys.mac : keys.win;
}

/** Whether a key press is this chord: its modifiers held, no others but optional ones, and its key. */
export function chordMatches(chord: KeyChord, e: KeyPress): boolean {
  const held: Record<ShortcutModifier, boolean> = {
    meta: e.metaKey,
    ctrl: e.ctrlKey,
    alt: e.altKey,
    shift: e.shiftKey,
  };

  for (const mod of MODIFIERS) {
    if (chord.mods.includes(mod)) {
      if (!held[mod]) return false;
    } else if (held[mod] && !chord.optional?.includes(mod)) return false;
  }

  return Boolean(
    (e.code && chord.codes?.includes(e.code)) || chord.chars?.includes(e.key),
  );
}

/** Whether a key press is the shortcut `id` where Loop runs (`local` defaults to the desktop app). */
export function matchesShortcut(
  id: ShortcutId,
  e: KeyPress,
  env: ShortcutEnv,
): boolean {
  return shortcutChords(id, env).some(chord => chordMatches(chord, e));
}

/** The Electron accelerator main registers for a system-wide shortcut. */
export function shortcutAccelerator(id: ShortcutId): string {
  const {accelerator} = SHORTCUTS[id];
  if (!accelerator) throw new Error(`Shortcut ${id} has no accelerator`);

  return accelerator;
}

/** The fields of Electron's `Input` a shortcut is matched against. */
export interface ElectronKeyInput {
  key: string;
  code?: string;
  meta: boolean;
  control: boolean;
  alt: boolean;
  shift: boolean;
}

/** Main's `before-input-event` input as a key press. */
export function fromElectronInput(input: ElectronKeyInput): KeyPress {
  return {
    key: input.key,
    code: input.code,
    metaKey: input.meta,
    ctrlKey: input.control,
    altKey: input.alt,
    shiftKey: input.shift,
  };
}

const KEY_NAMES: Readonly<Record<string, string>> = {
  Enter: 'Enter',
  Escape: 'Esc',
  Tab: 'Tab',
  ' ': 'Space',
  Space: 'Space',
  ArrowUp: '↑',
  ArrowDown: '↓',
  ArrowLeft: '←',
  ArrowRight: '→',
  Backquote: '`',
  BracketLeft: '[',
  BracketRight: ']',
  Comma: ',',
  Period: '.',
  Slash: '/',
  Backslash: '\\',
  Minus: '-',
  Equal: '=',
  Semicolon: ';',
  Quote: "'",
};

/** The label of a chord's key: `'K'`, `'Enter'`, `'↑'`, or its own `label`. */
export function chordKeyLabel(chord: KeyChord): string {
  if (chord.label) return chord.label;
  const char = chord.chars?.[0];
  if (char !== undefined) return KEY_NAMES[char] ?? char.toUpperCase();
  const code = chord.codes?.[0] ?? '';

  return KEY_NAMES[code] ?? code.replace(/^(Key|Digit)/, '');
}

/** A chord as keycap tokens: `['⇧', '⌘', 'F']` on macOS, `['Ctrl', 'Shift', 'F']` elsewhere. */
export function chordTokens(
  chord: KeyChord,
  mac: boolean,
  keyLabel = chordKeyLabel(chord),
): string[] {
  const has = (mod: ShortcutModifier) => chord.mods.includes(mod);
  const names: [ShortcutModifier, string, string][] = [
    ['ctrl', '⌃', 'Ctrl'],
    ['alt', '⌥', 'Alt'],
    ['shift', '⇧', 'Shift'],
    ['meta', '⌘', 'Win'],
  ];

  return [
    ...names.filter(([mod]) => has(mod)).map(([, m, w]) => (mac ? m : w)),
    keyLabel,
  ];
}

/**
 * A shortcut as a tooltip shows it, `'⇧⌘F'` or `'Ctrl+Shift+F'`; undefined where it has none. `keyLabel` names one key
 * of a range, e.g. `'3'` for Cmd+3 of Cmd+1–9.
 */
export function shortcutLabel(
  id: ShortcutId,
  env: ShortcutEnv,
  keyLabel?: string,
): string | undefined {
  const chord = shortcutChords(id, env).find(c => !c.quiet);
  if (!chord) return undefined;
  const tokens = chordTokens(chord, env.mac, keyLabel);

  return env.mac ? tokens.join('') : tokens.join('+');
}

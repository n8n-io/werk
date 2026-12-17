export type ShortcutCategory =
  | 'navigation'
  | 'tabs'
  | 'panels'
  | 'composer'
  | 'terminal'
  | 'editor'
  | 'voice';

export type ShortcutFilter = 'all' | ShortcutCategory;

type ShortcutModifier = 'primary' | 'ctrl' | 'shift' | 'alt';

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
  | 'zoom-in'
  | 'zoom-out'
  | 'zoom-reset'
  | 'reorder'
  | 'mic';

export interface ShortcutBinding {
  readonly modifiers: readonly ShortcutModifier[];
  /** Visual keycap id(s) on the keyboard map (e.g. `['k']` or `['1'..'8']`). */
  readonly keyIds: readonly string[];
  /** Human-readable label for the main keycap token, e.g. `'K'`, `'1–8'`, `'`'`. */
  readonly keyLabel: string;
}

export interface ShortcutEntry {
  readonly id: string;
  readonly category: ShortcutCategory;
  readonly label: string;
  readonly description: string;
  readonly icon: ShortcutIconName;
  /** Binding on macOS, or `null` when unavailable on macOS. */
  readonly mac: ShortcutBinding | null;
  /** Binding on Windows / Linux, or `null` when unavailable there. */
  readonly win: ShortcutBinding | null;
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
  readonly sendKey?: 'enter' | 'mod-enter';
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

function same(
  modifiers: readonly ShortcutModifier[],
  keyIds: readonly string[],
  keyLabel: string,
): {mac: ShortcutBinding; win: ShortcutBinding} {
  const binding: ShortcutBinding = {modifiers, keyIds, keyLabel};

  return {mac: binding, win: binding};
}

const DIGITS_1_TO_8 = ['1', '2', '3', '4', '5', '6', '7', '8'] as const;

/**
 * Builds the full catalog of keyboard shortcuts implemented across Loop,
 * adapting to the user's send-key preference and active feature flags.
 */
export function buildShortcutEntries(
  options: ShortcutCatalogOptions = {},
): readonly ShortcutEntry[] {
  const sendWithMod = options.sendKey === 'mod-enter';
  const isLocal = options.local ?? true;
  const windowMod: ShortcutModifier = isLocal ? 'primary' : 'alt';

  const entries: ShortcutEntry[] = [
    // Navigation
    {
      id: 'palette',
      category: 'navigation',
      label: 'Command palette',
      description: 'Jump to threads, actions, or settings from anywhere.',
      icon: 'search',
      ...same(['primary'], ['k'], 'K'),
    },
    {
      id: 'switch-thread',
      category: 'navigation',
      label: 'Switch thread',
      description: 'Open the command palette directly on the thread switcher.',
      icon: 'threads',
      ...same(['primary'], ['e'], 'E'),
    },
    {
      id: 'quick-open',
      category: 'navigation',
      label: 'Quick open file',
      description: 'Find and open a file in the current project by name.',
      icon: 'file-search',
      ...same(['primary'], ['p'], 'P'),
    },
    {
      id: 'new-thread',
      category: 'navigation',
      label: 'New thread',
      description: 'Start a fresh thread in the current project or worktree.',
      icon: 'compose',
      ...same([windowMod], ['n'], 'N'),
    },
    {
      id: 'settings',
      category: 'navigation',
      label: 'Open settings',
      description: 'Open Settings on your last visited tab.',
      icon: 'settings',
      ...same(['primary'], ['comma'], ','),
    },
    {
      id: 'toggle-terminal',
      category: 'navigation',
      label: 'Toggle terminal',
      description: 'Flip between the conversation and a terminal.',
      icon: 'terminal',
      ...same(['ctrl'], ['backquote'], '`'),
    },

    // Tabs & Panes
    {
      id: 'new-tab',
      category: 'tabs',
      label: 'New tab',
      description: 'Open the New Artefact tab in the focused pane.',
      icon: 'tab-plus',
      ...same([windowMod], ['t'], 'T'),
    },
    {
      id: 'close-tab',
      category: 'tabs',
      label: 'Close tab',
      description:
        'Close the active tab or covering view, or start a new thread from chat.',
      icon: 'close',
      ...same([windowMod], ['w'], 'W'),
    },
    {
      id: 'split-right',
      category: 'tabs',
      label: 'Split pane right',
      description: 'Split the focused pane to the right with a new tab.',
      icon: 'split-right',
      ...same(['primary'], ['d'], 'D'),
    },
    {
      id: 'split-down',
      category: 'tabs',
      label: 'Split pane down',
      description: 'Split the focused pane to the bottom with a new tab.',
      icon: 'split-down',
      ...same(['primary', 'shift'], ['d'], 'D'),
    },
    {
      id: 'next-tab',
      category: 'tabs',
      label: 'Next tab',
      description: 'Cycle forward through open tabs in the tab strip.',
      icon: 'tab-next',
      ...same(['ctrl'], ['tab'], 'Tab'),
    },
    {
      id: 'prev-tab',
      category: 'tabs',
      label: 'Previous tab',
      description: 'Cycle backward through open tabs in the tab strip.',
      icon: 'tab-prev',
      ...same(['ctrl', 'shift'], ['tab'], 'Tab'),
    },
    {
      id: 'jump-tab',
      category: 'tabs',
      label: 'Jump to tab 1–8',
      description: 'Switch directly to tabs 1 through 8 (1 is always chat).',
      icon: 'hash',
      ...same(['primary'], DIGITS_1_TO_8, '1–8'),
    },
    {
      id: 'last-tab',
      category: 'tabs',
      label: 'Jump to last tab',
      description: 'Switch directly to the rightmost tab in the tab strip.',
      icon: 'hash',
      ...same(['primary'], ['9'], '9'),
    },

    // Panels & Find
    {
      id: 'toggle-panel',
      category: 'panels',
      label: 'Toggle right panel',
      description: 'Show or hide the right-hand panel.',
      icon: 'panel',
      ...same(['primary'], ['l'], 'L'),
    },
    {
      id: 'panel-files',
      category: 'panels',
      label: 'Explorer',
      description: 'Open or toggle the Files tab in the right panel.',
      icon: 'folder',
      ...same(['primary', 'shift'], ['e'], 'E'),
    },
    {
      id: 'panel-search',
      category: 'panels',
      label: 'Search in files',
      description: 'Open the right panel to Files and focus content search.',
      icon: 'search',
      ...same(['primary', 'shift'], ['f'], 'F'),
    },
    {
      id: 'panel-changes',
      category: 'panels',
      label: 'Source control',
      description: 'Open or toggle the Changes tab in the right panel.',
      icon: 'git',
      mac: {modifiers: ['ctrl', 'shift'], keyIds: ['g'], keyLabel: 'G'},
      win: null,
    },
    {
      id: 'panel-ports',
      category: 'panels',
      label: 'Ports',
      description: 'Open or toggle the Ports tab in the right panel.',
      icon: 'ports',
      mac: {modifiers: ['primary', 'shift'], keyIds: ['i'], keyLabel: 'I'},
      win: null,
    },
    ...(isLocal
      ? ([
          {
            id: 'find',
            category: 'panels',
            label: 'Find',
            description:
              'Search in the current page, open file, or browser tab.',
            icon: 'find',
            ...same(['primary'], ['f'], 'F'),
          },
          {
            id: 'find-next',
            category: 'panels',
            label: 'Find next',
            description: 'Jump to the next search match.',
            icon: 'arrow-down',
            ...same(['primary'], ['g'], 'G'),
          },
          {
            id: 'find-prev',
            category: 'panels',
            label: 'Find previous',
            description: 'Jump to the previous search match.',
            icon: 'arrow-up',
            ...same(['primary', 'shift'], ['g'], 'G'),
          },
        ] satisfies ShortcutEntry[])
      : []),

    // Chat & Composer
    {
      id: 'send-message',
      category: 'composer',
      label: 'Send message',
      description: 'Send or queue your message from the composer.',
      icon: 'send',
      ...same(sendWithMod ? ['primary'] : [], ['enter'], 'Enter'),
    },
    {
      id: 'new-line',
      category: 'composer',
      label: 'Insert new line',
      description: 'Add a line break inside the composer without sending.',
      icon: 'newline',
      ...same(sendWithMod ? [] : ['shift'], ['enter'], 'Enter'),
    },
    {
      id: 'focus-composer',
      category: 'composer',
      label: 'Expand composer',
      description: 'Toggle expanded editor mode for writing longer prompts.',
      icon: 'expand',
      ...same(['primary', 'shift'], ['x'], 'X'),
    },
    {
      id: 'composer-undo',
      category: 'composer',
      label: 'Undo',
      description: 'Undo the last edit in the composer.',
      icon: 'undo',
      ...same(['primary'], ['z'], 'Z'),
    },
    {
      id: 'composer-redo',
      category: 'composer',
      label: 'Redo',
      description: 'Redo an undone edit in the composer.',
      icon: 'redo',
      ...same(['primary', 'shift'], ['z'], 'Z'),
    },
    {
      id: 'quote-selection',
      category: 'composer',
      label: 'Quote selection',
      description:
        'Quote highlighted text into the composer when the selection pill is visible.',
      icon: 'quote',
      ...same([], ['q'], 'Q'),
    },
    {
      id: 'comment-selection',
      category: 'composer',
      label: 'Comment on selection',
      description:
        'Attach an inline comment to highlighted text when the selection pill is visible.',
      icon: 'comment',
      ...same([], ['c'], 'C'),
    },
    {
      id: 'dismiss',
      category: 'composer',
      label: 'Dismiss or return',
      description:
        'Close dialogs, find bar, or expanded composer, or return to chat.',
      icon: 'close',
      ...same([], ['esc'], 'Esc'),
    },

    // Terminal
    {
      id: 'terminal-clear',
      category: 'terminal',
      label: 'Clear terminal',
      description: 'Clear the terminal screen and scrollback buffer.',
      icon: 'eraser',
      mac: {modifiers: ['primary'], keyIds: ['k'], keyLabel: 'K'},
      win: {modifiers: ['ctrl', 'shift'], keyIds: ['k'], keyLabel: 'K'},
    },
    {
      id: 'terminal-search',
      category: 'terminal',
      label: 'Search terminal',
      description: 'Open the in-terminal search bar.',
      icon: 'find',
      mac: {modifiers: ['primary'], keyIds: ['f'], keyLabel: 'F'},
      win: {modifiers: ['ctrl', 'shift'], keyIds: ['f'], keyLabel: 'F'},
    },
    {
      id: 'terminal-prev-prompt',
      category: 'terminal',
      label: 'Previous prompt',
      description: 'Jump to the previous shell prompt (OSC 133).',
      icon: 'arrow-up',
      mac: {modifiers: ['primary'], keyIds: ['arrow-up'], keyLabel: '↑'},
      win: {
        modifiers: ['ctrl', 'shift'],
        keyIds: ['arrow-up'],
        keyLabel: '↑',
      },
    },
    {
      id: 'terminal-next-prompt',
      category: 'terminal',
      label: 'Next prompt',
      description: 'Jump to the next shell prompt (OSC 133).',
      icon: 'arrow-down',
      mac: {modifiers: ['primary'], keyIds: ['arrow-down'], keyLabel: '↓'},
      win: {
        modifiers: ['ctrl', 'shift'],
        keyIds: ['arrow-down'],
        keyLabel: '↓',
      },
    },
    {
      id: 'terminal-blur',
      category: 'terminal',
      label: 'Exit terminal focus',
      description:
        'Blur the terminal so window-wide shortcuts take over (normal buffer).',
      icon: 'close',
      ...same([], ['esc'], 'Esc'),
    },

    // Files & Artefacts
    {
      id: 'save-file',
      category: 'editor',
      label: 'Save file or artefact',
      description: 'Save edits in the code editor, diff viewer, or artefact.',
      icon: 'save',
      ...same(['primary'], ['s'], 'S'),
    },
    {
      id: 'submit-review',
      category: 'editor',
      label: 'Commit or submit review',
      description: 'Commit staged changes or submit a diff review note.',
      icon: 'send',
      ...same(['primary'], ['enter'], 'Enter'),
    },
    {
      id: 'zoom-in',
      category: 'editor',
      label: 'Zoom in canvas',
      description: 'Zoom in while viewing an artefact canvas.',
      icon: 'zoom-in',
      ...same(['primary'], ['equal'], '='),
    },
    {
      id: 'zoom-out',
      category: 'editor',
      label: 'Zoom out canvas',
      description: 'Zoom out while viewing an artefact canvas.',
      icon: 'zoom-out',
      ...same(['primary'], ['minus'], '-'),
    },
    {
      id: 'zoom-reset',
      category: 'editor',
      label: 'Reset canvas zoom',
      description: 'Reset artefact canvas zoom and pan to default.',
      icon: 'zoom-reset',
      ...same(['primary'], ['0'], '0'),
    },
    {
      id: 'artefact-prev-page',
      category: 'editor',
      label: 'Previous artefact page',
      description: 'Flip to the previous page in a multi-page artefact.',
      icon: 'arrow-left',
      ...same([], ['arrow-left'], '←'),
    },
    {
      id: 'artefact-next-page',
      category: 'editor',
      label: 'Next artefact page',
      description: 'Flip to the next page in a multi-page artefact.',
      icon: 'arrow-right',
      ...same([], ['arrow-right'], '→'),
    },
    {
      id: 'reorder-item',
      category: 'editor',
      label: 'Reorder project or worktree',
      description:
        'Move the focused project in the app rail or worktree in the sidebar.',
      icon: 'reorder',
      ...same(['alt', 'shift'], ['arrow-up', 'arrow-down'], '↑ / ↓'),
    },
  ];

  if (options.voiceControl) {
    entries.push(
      {
        id: 'voice-global',
        category: 'voice',
        label: 'Wake & toggle voice',
        description:
          'System-wide shortcut to focus Loop and toggle realtime voice control.',
        icon: 'mic',
        ...same(['primary', 'shift'], ['space'], 'Space'),
      },
      {
        id: 'voice-toggle',
        category: 'voice',
        label: 'Toggle voice control',
        description: 'Start or stop realtime voice control inside Loop.',
        icon: 'mic',
        ...same(['primary', 'shift'], ['v'], 'V'),
      },
      {
        id: 'voice-ptt',
        category: 'voice',
        label: 'Push to talk',
        description: 'Hold Space while voice is active in push-to-talk mode.',
        icon: 'mic',
        ...same([], ['space'], 'Space'),
      },
    );
  }

  return entries;
}

export const SHORTCUT_ENTRIES: readonly ShortcutEntry[] =
  buildShortcutEntries();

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

/** Returns the shortcuts associated with a given keycap id (including modifiers). */
export function shortcutsForKey(
  entries: readonly ShortcutEntry[],
  keyId: string,
  isMac: boolean,
  filter: ShortcutFilter = 'all',
): readonly ShortcutEntry[] {
  const visible = filterShortcuts(entries, filter, isMac);

  if (keyId === 'meta-left' || keyId === 'meta-right') {
    if (!isMac) return [];

    return visible.filter(entry =>
      bindingForPlatform(entry, isMac)?.modifiers.includes('primary'),
    );
  }

  if (keyId === 'ctrl-left') {
    return visible.filter(entry => {
      const mods = bindingForPlatform(entry, isMac)?.modifiers;
      if (!mods) return false;

      return isMac
        ? mods.includes('ctrl')
        : mods.includes('primary') || mods.includes('ctrl');
    });
  }

  if (keyId === 'shift-left' || keyId === 'shift-right') {
    return visible.filter(entry =>
      bindingForPlatform(entry, isMac)?.modifiers.includes('shift'),
    );
  }

  if (keyId === 'alt-left' || keyId === 'alt-right') {
    return visible.filter(entry =>
      bindingForPlatform(entry, isMac)?.modifiers.includes('alt'),
    );
  }

  return visible.filter(entry =>
    bindingForPlatform(entry, isMac)?.keyIds.includes(keyId),
  );
}

/** Returns every keycap id involved in triggering `entry` (its modifier(s) plus its main key(s)). */
export function activeKeyIdsForShortcut(
  entry: ShortcutEntry,
  isMac: boolean,
): readonly string[] {
  const binding = bindingForPlatform(entry, isMac);
  if (!binding) return [];

  const ids = new Set<string>();

  for (const mod of binding.modifiers) {
    ids.add(modifierKeyId(mod, isMac));
  }

  for (const keyId of binding.keyIds) {
    ids.add(keyId);
  }

  return [...ids];
}

/** Formats a shortcut as individual keycap tokens for display, e.g. `['⌘', 'K']` or `['Ctrl', 'K']`. */
export function formatShortcutKeys(
  entry: ShortcutEntry,
  isMac: boolean,
): readonly string[] {
  const binding = bindingForPlatform(entry, isMac);
  if (!binding) return [];

  const parts: string[] = [];
  const mods = binding.modifiers;

  if (isMac) {
    if (mods.includes('ctrl')) parts.push('⌃');
    if (mods.includes('alt')) parts.push('⌥');
    if (mods.includes('shift')) parts.push('⇧');
    if (mods.includes('primary')) parts.push('⌘');
  } else {
    if (mods.includes('primary') || mods.includes('ctrl')) parts.push('Ctrl');
    if (mods.includes('alt')) parts.push('Alt');
    if (mods.includes('shift')) parts.push('Shift');
  }

  parts.push(binding.keyLabel);

  return parts;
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

/** Returns true when a DOM KeyboardEvent matches a shortcut binding's key and exact modifier set. */
function matchesShortcutBinding(
  event: Pick<
    KeyboardEvent,
    'key' | 'code' | 'metaKey' | 'ctrlKey' | 'altKey' | 'shiftKey'
  >,
  binding: ShortcutBinding,
  isMac: boolean,
): boolean {
  const keyId = eventToKeyId(event);
  if (!keyId || !binding.keyIds.includes(keyId)) return false;

  const mods = binding.modifiers;
  const needMeta = isMac && mods.includes('primary');
  const needCtrl =
    mods.includes('ctrl') || (!isMac && mods.includes('primary'));

  const needAlt = mods.includes('alt');
  const needShift = mods.includes('shift');

  return (
    event.metaKey === needMeta &&
    event.ctrlKey === needCtrl &&
    event.altKey === needAlt &&
    event.shiftKey === needShift
  );
}

/** Returns true when a DOM KeyboardEvent matches any entry's full binding on the given platform. */
export function matchesAnyShortcut(
  event: Pick<
    KeyboardEvent,
    'key' | 'code' | 'metaKey' | 'ctrlKey' | 'altKey' | 'shiftKey'
  >,
  entries: readonly ShortcutEntry[],
  isMac: boolean,
): boolean {
  return entries.some(entry => {
    const binding = bindingForPlatform(entry, isMac);

    return binding ? matchesShortcutBinding(event, binding, isMac) : false;
  });
}

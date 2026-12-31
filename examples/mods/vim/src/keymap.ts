// The keys the mod comes with: pi-vim's, on Werk's page. Yours go in `VIM_SETTINGS` at the top of window.js, over
// these (`README.md`, "Your own keys"; `config.ts` reads it).
//
// A binding is `[keys, action, label]` under the context it works in. An action is one of the mod's own (`ACTIONS`), or
// `werk:<id>`: any command of the app or of a mod, by the id `werk.commands.list()` gives it.

/** Where a binding applies. The contexts in force at a press, and which wins, are decided in `page.ts` (`contextsAt`). */
export type When =
  /** A dialog is open and a field that moves a list has the keyboard: it keeps its keys but for these. */
  | 'overlay'
  /** A menu or a list without a field to type in. */
  | 'menu'
  /** A dialog or sheet with no field focused. */
  | 'sheet'
  /** An approval has the keyboard: only the way out. */
  | 'approval'
  /** Typing in a field of a dialog. */
  | 'field'
  /** Typing: the message box, a field. */
  | 'insert'
  /** Typing in an editor (a file, a document): every key is its own but these. */
  | 'editor'
  /** The sidebar has the keyboard. */
  | 'rail'
  /** A file tree has the keyboard. */
  | 'tree'
  /** A selection under way. */
  | 'visual'
  /** The cursor in a text (the conversation, a document, a code file). */
  | 'text'
  /** Normal mode anywhere. */
  | 'normal';

/** This plugin's own actions, and what each does. */
export const ACTIONS = {
  'mode.normal': 'Normal mode',
  'mode.insert': 'Write',
  'list.down': 'Next',
  'list.up': 'Previous',
  'list.in': 'Open the folder',
  'list.out': 'Close the folder',
  'list.open': 'Open',
  'list.first': 'First',
  'list.last': 'Last',
  'control.next': 'Next choice',
  'control.previous': 'Previous choice',
  'control.left': 'Choice to the left',
  'control.right': 'Choice to the right',
  'control.first': 'First choice',
  'control.last': 'Last choice',
  'control.pick': 'Pick it',
  'control.press': 'Press it, or send what is picked',
  'control.write': 'Write in the field',
  'palette.open': 'Command palette',
  'search.open': 'Search',
  'search.next': 'Next match',
  'search.previous': 'Previous match',
  'pane.left': 'Pane to the left',
  'pane.down': 'Pane below',
  'pane.up': 'Pane above',
  'pane.right': 'Pane to the right',
  'session.previous': 'Previous session',
  'session.next': 'Next session',
  'rail.focus': 'Go to the sidebar',
  'rail.down': 'Next row',
  'rail.up': 'Previous row',
  'rail.first': 'First row',
  'rail.last': 'Last row',
  'rail.open': 'Open',
  'cursor.left': 'Left',
  'cursor.down': 'Down',
  'cursor.up': 'Up',
  'cursor.right': 'Right',
  'cursor.wordNext': 'Next word',
  'cursor.wordBack': 'Back a word',
  'cursor.wordEnd': 'End of the word',
  'cursor.lineStart': 'Start of the line',
  'cursor.lineEnd': 'End of the line',
  'cursor.blockNext': 'Next paragraph',
  'cursor.blockBack': 'Previous paragraph',
  'cursor.messageNext': 'Next message',
  'cursor.messageBack': 'Previous message',
  'cursor.top': 'Top',
  'cursor.bottom': 'Bottom',
  'cursor.press': 'Open what is under the cursor',
  'scroll.down': 'Scroll down',
  'scroll.up': 'Scroll up',
  'scroll.halfDown': 'Half a page down',
  'scroll.halfUp': 'Half a page up',
  'scroll.pageDown': 'A page down',
  'scroll.pageUp': 'A page up',
  'visual.chars': 'Select characters',
  'visual.lines': 'Select lines',
  'visual.swap': 'Other end',
  'visual.cancel': 'Stop selecting',
  'visual.copy': 'Copy',
  'visual.quote': 'Quote in your message',
  'copy.line': 'Copy the paragraph',
  'hints.show': 'Press by hint',
  'help.show': 'All keys here',
} as const;

export type Own = keyof typeof ACTIONS;

export type Action = Own | `werk:${string}`;
export type Binding = readonly [keys: string, action: Action, label: string];
export type Keymap = Readonly<Record<When, readonly Binding[]>>;

/** What a run of keys is about, for the hints, by the keys typed so far. */
export type Groups = Readonly<Record<string, string>>;
export const GROUPS: Groups = {
  Leader: 'leader',
  g: 'go to',
  y: 'copy',
  'Leader w': 'window',
};

/** Among the controls of a dialog or a request. */
const CONTROLS: readonly Binding[] = [
  ['j', 'control.next', 'Next choice'],
  ['k', 'control.previous', 'Previous choice'],
  ['h', 'control.left', 'Choice to the left'],
  ['l', 'control.right', 'Choice to the right'],
  ['g g', 'control.first', 'First choice'],
  ['G', 'control.last', 'Last choice'],
  ['Space', 'control.pick', 'Pick it'],
  ['Enter', 'control.press', 'Press it, or send what is picked'],
  ['i', 'control.write', 'Write in the field'],
  ['a', 'control.write', 'Write in the field'],
];

export const DEFAULTS: Keymap = {
  // Empty: a list you type in keeps every key. Add `C-j`/`C-k` here (`list.down`, `list.up`) if you want them.
  overlay: [],
  menu: [
    ['j', 'list.down', 'Next'],
    ['k', 'list.up', 'Previous'],
    ['l', 'list.in', 'Open the submenu'],
    ['h', 'list.out', 'Close the submenu'],
    ['g g', 'list.first', 'First'],
    ['G', 'list.last', 'Last'],
  ],
  sheet: [
    ...CONTROLS,
    ['f', 'hints.show', 'Press by hint'],
    ['?', 'help.show', 'All keys here'],
    ['C-e', 'scroll.down', 'Scroll down'],
    ['C-y', 'scroll.up', 'Scroll up'],
    ['C-d', 'scroll.halfDown', 'Half a page down'],
    ['C-u', 'scroll.halfUp', 'Half a page up'],
  ],
  field: [
    ['Esc', 'mode.normal', 'Stop writing'],
    ['C-[', 'mode.normal', 'Stop writing'],
    ['C-j', 'control.next', 'Next choice'],
    ['C-n', 'control.next', 'Next choice'],
    ['C-k', 'control.previous', 'Previous choice'],
    ['C-p', 'control.previous', 'Previous choice'],
  ],
  insert: [
    ['Esc', 'mode.normal', 'Normal mode'],
    ['C-[', 'mode.normal', 'Normal mode'],
  ],
  approval: [
    ['Esc', 'mode.normal', 'Back to the conversation'],
    ['C-[', 'mode.normal', 'Back to the conversation'],
  ],
  editor: [['C-[', 'mode.normal', 'Leave the editor']],
  rail: [
    ['j', 'rail.down', 'Next row'],
    ['k', 'rail.up', 'Previous row'],
    ['g g', 'rail.first', 'First row'],
    ['G', 'rail.last', 'Last row'],
    ['Enter', 'rail.open', 'Open'],
    ['l', 'rail.open', 'Open'],
    ['o', 'rail.open', 'Open'],
  ],
  tree: [
    ['j', 'list.down', 'Next'],
    ['k', 'list.up', 'Previous'],
    ['l', 'list.in', 'Open the folder'],
    ['h', 'list.out', 'Close the folder'],
    ['Enter', 'list.open', 'Open'],
    ['o', 'list.open', 'Open'],
  ],
  visual: [
    ['Esc', 'visual.cancel', 'Stop selecting'],
    ['C-[', 'visual.cancel', 'Stop selecting'],
    // As in Vim; stopping the agent takes a second one.
    ['C-c', 'visual.cancel', 'Stop selecting'],
    ['v', 'visual.chars', 'Select characters'],
    ['V', 'visual.lines', 'Select lines'],
    ['o', 'visual.swap', 'Other end'],
    ['y', 'visual.copy', 'Copy'],
    ['q', 'visual.quote', 'Quote in your message'],
    ['c', 'visual.quote', 'Comment on it'],
  ],
  text: [
    ['h', 'cursor.left', 'Left'],
    ['j', 'cursor.down', 'Down'],
    ['k', 'cursor.up', 'Up'],
    ['l', 'cursor.right', 'Right'],
    ['w', 'cursor.wordNext', 'Next word'],
    ['b', 'cursor.wordBack', 'Back a word'],
    ['e', 'cursor.wordEnd', 'End of the word'],
    ['0', 'cursor.lineStart', 'Start of the line'],
    ['^', 'cursor.lineStart', 'Start of the line'],
    ['$', 'cursor.lineEnd', 'End of the line'],
    [')', 'cursor.blockNext', 'Next paragraph'],
    ['(', 'cursor.blockBack', 'Previous paragraph'],
    ['}', 'cursor.messageNext', 'Next message'],
    ['{', 'cursor.messageBack', 'Previous message'],
    ['g g', 'cursor.top', 'Top'],
    ['G', 'cursor.bottom', 'Bottom'],
    ['Enter', 'cursor.press', 'Open what is under the cursor'],
    ['v', 'visual.chars', 'Select characters'],
    ['V', 'visual.lines', 'Select lines'],
    ['y y', 'copy.line', 'Copy the paragraph'],
  ],
  normal: [
    ['i', 'mode.insert', 'Write'],
    ['a', 'mode.insert', 'Write'],
    ['A', 'mode.insert', 'Write'],
    ['f', 'hints.show', 'Press by hint'],
    ['?', 'help.show', 'All keys here'],
    [':', 'palette.open', 'Command palette'],
    ['/', 'search.open', 'Search'],
    ['n', 'search.next', 'Next match'],
    ['N', 'search.previous', 'Previous match'],
    ['C-h', 'pane.left', 'Pane to the left'],
    ['C-j', 'pane.down', 'Pane below'],
    ['C-k', 'pane.up', 'Pane above'],
    ['C-l', 'pane.right', 'Pane to the right'],
    // A pane without a text scrolls.
    ['j', 'scroll.down', 'Scroll down'],
    ['k', 'scroll.up', 'Scroll up'],
    ['C-e', 'scroll.down', 'Scroll down'],
    ['C-y', 'scroll.up', 'Scroll up'],
    ['C-d', 'scroll.halfDown', 'Half a page down'],
    ['C-u', 'scroll.halfUp', 'Half a page up'],
    ['C-f', 'scroll.pageDown', 'A page down'],
    ['C-b', 'scroll.pageUp', 'A page up'],
    ['g t', 'werk:next-tab', 'Next tab'],
    ['g T', 'werk:prev-tab', 'Previous tab'],
    ['g s', 'rail.focus', 'Sidebar'],
    ['H', 'session.previous', 'Previous thread'],
    ['L', 'session.next', 'Next thread'],

    ['Leader Leader', 'palette.open', 'Command palette'],
    ['Leader n', 'werk:new-thread', 'New thread'],
    ['Leader j', 'werk:threads', 'Go to a thread…'],
    ['Leader u', 'werk:next-needy', 'Next unread thread'],
    ['Leader f', 'werk:explorer:files', 'Find a file'],
    ['Leader /', 'werk:explorer:search', 'Search in files'],
    ['Leader e', 'werk:toggle-panel', 'Side panel'],
    ['Leader b', 'werk:sidebar', 'Sidebar'],
    ['Leader t', 'werk:toggle-terminal', 'Terminal'],
    ['Leader m', 'werk:model', 'Model…'],
    ['Leader ,', 'werk:settings', 'Settings'],
    ['Leader w v', 'werk:split-right', 'Split right'],
    ['Leader w s', 'werk:split-down', 'Split down'],
    ['Leader w t', 'werk:new-tab', 'New tab'],
    ['Leader w n', 'werk:new-worktree', 'New worktree…'],
  ],
};

/**
 * Off a Mac Ctrl is what Cmd is on one (Ctrl+K opens the palette, Ctrl+F finds), so these keys are Alt's there.
 */
const OFF_MAC: Readonly<Record<string, string>> = {
  'C-h': 'A-h',
  'C-j': 'A-j',
  'C-k': 'A-k',
  'C-l': 'A-l',
  'C-n': 'A-n',
  'C-p': 'A-p',
  'C-f': 'A-f',
  'C-b': 'A-b',
};

/** The mod's keys on this kind of computer. */
export function defaultsOn(apple: boolean): Keymap {
  if (apple) return DEFAULTS;

  return Object.fromEntries(
    Object.entries(DEFAULTS).map(([when, bindings]) => [
      when,
      bindings.map(
        ([keys, ...rest]) => [OFF_MAC[keys] ?? keys, ...rest] as const,
      ),
    ]),
  ) as unknown as Keymap;
}

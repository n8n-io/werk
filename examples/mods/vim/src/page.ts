// What the engine finds on Werk's page, and how: every selector is here and nowhere else. The `data-nav-*`,
// `data-chrome` and `data-composer-input` marks are the ones Werk promises mods (nav-targets.ts); the rest may change.

import type {When} from './keymap.ts';

const AT = {
  pane: '[data-pane-content], [data-nav-region=panel]',
  focusedPane: '[data-pane-content]:not([inert])',
  /** A text the cursor reads in: the conversation, or a document open as a file. */
  text: '[data-nav-region=transcript], .ProseMirror:not([data-composer-input])',
  composer: '[data-composer-input]',
  terminal: '.xterm',
  /** An editor keeps every key while the keyboard is in it. */
  editor:
    '.monaco-editor, .cm-editor, [contenteditable]:not([contenteditable="false"]):not([data-composer-input])',
  code: '.monaco-editor',
  rail: '[data-chrome=sidebar]',
  railRow: '[data-nav-row]',
  sessionRow: '[data-archive-row] [data-nav-row]',
  activeRow: '[data-active]',
  panel: '[data-nav-region=panel]',
  tree: '[role=tree]',
  /** A file or folder in the side panel's explorer: plain buttons, not a tree to the page. */
  fileRow: '[data-file-row]',
  treeItem: '[role=tree] [role=treeitem]',
  /** One that is closing stays in the page for a moment, and is no longer in the way. */
  overlay:
    ':is([role="dialog"], [role="alertdialog"], [role="menu"]):not([data-closed])',
  combobox: '[role="combobox"]',
  menu: '[role="menu"], [role="listbox"]',
  /** What waits for an answer in the conversation: approvals and proposals. */
  card: '[data-nav-card]',
  /** A button that allows or rejects what the agent wants to run: the mod never goes near one. */
  approval: '[data-card-answer]',
  unusable:
    ':disabled, [data-disabled], [aria-disabled=true], [aria-hidden=true]',
  picked:
    '[role="radio"], [role="checkbox"], [role="switch"], [type="radio"], [type="checkbox"]',
  /** What `{` and `}` go between. */
  message: '[data-turn]',
  block: 'p, li, pre, h1, h2, h3, h4, h5, h6, tr, blockquote',
  typing:
    'input:not([type="button"], [type="checkbox"], [type="radio"], [type="submit"], [type="range"]), textarea, select, [contenteditable]:not([contenteditable="false"]), [role="textbox"], .monaco-editor, .xterm',
  pressable:
    'a[href], button, [role="button"], [role="tab"], [role="menuitem"], [role="checkbox"], [role="switch"], [role="radio"], [role="option"], [role="combobox"], [contenteditable="true"], input, textarea, select, summary, [role="treeitem"]',
} as const;

export const MESSAGE = AT.message;
export const BLOCK = AT.block;

export function focused(): Element | null {
  return document.activeElement;
}

export function shown(
  element: Element | null | undefined,
): element is HTMLElement {
  if (!(element instanceof HTMLElement) || element.closest('[inert]') !== null)
    return false;
  const box = element.getBoundingClientRect();

  return (
    box.width > 0 &&
    box.height > 0 &&
    box.right > 0 &&
    getComputedStyle(element).visibility !== 'hidden'
  );
}

const all = (root: ParentNode, selector: string): HTMLElement[] => [
  ...root.querySelectorAll<HTMLElement>(selector),
];

export const isTyping = (element: Element | null): boolean =>
  element?.closest(AT.typing) != null;
export const isTerminal = (element: Element | null): boolean =>
  element?.closest(AT.terminal) != null;
export const isEditor = (element: Element | null): boolean =>
  element?.closest(AT.editor) != null;
export const isComposer = (element: Element | null): boolean =>
  element?.closest(AT.composer) != null;
export const inRail = (element: Element | null): boolean =>
  element?.closest(AT.rail) != null;
/** On an approval, or a card like it: allowing is the person's own click or the app's own key. */
export const inApproval = (element: Element | null): boolean =>
  element?.closest(AT.approval) != null ||
  element?.closest(AT.card)?.querySelector(AT.approval) != null;

export const isPicked = (element: Element | null): boolean =>
  element?.matches(AT.picked) === true;

export const isControl = (element: Element | null): boolean =>
  element?.matches(AT.pressable) === true &&
  !element.matches(`${AT.railRow}, ${AT.treeItem}`) &&
  !isTyping(element);

/** The topmost open dialog or menu. */
export const overlay = (): HTMLElement | undefined =>
  all(document, AT.overlay).filter(shown).at(-1);

/** A list such as that of `@` is open over the message box, which keeps the keyboard: the list's keys are its own. */
export function suggesting(element: Element | null): boolean {
  if (!isComposer(element)) return false;
  const open = overlay();

  return open !== undefined && !open.contains(element);
}

export type Mode = 'normal' | 'insert' | 'visual';

/** The mode is where the keyboard is, never a flag of its own: it can't disagree with what a key would do. */
export function modeAt(element: Element | null, selecting: boolean): Mode {
  if (isTyping(element)) return 'insert';

  return selecting ? 'visual' : 'normal';
}

/** Whether another mod's own part of the window has the keyboard, such as a form: its keys are its own. */
const inOtherMod = (element: Element | null): boolean =>
  element?.closest('[data-werk-mod]:not([data-werk-mod="vim"])') != null;

/** The contexts in force for a press at `element`, the most specific first. None: the key is not the mod's. */
export function contextsAt(
  element: Element | null,
  selecting: boolean,
): readonly When[] {
  if (isTerminal(element) || inOtherMod(element)) return [];
  if (isEditor(element)) return ['editor'];
  const open = overlay();

  if (isTyping(element)) {
    if (open !== undefined && !suggesting(element))
      return element?.closest(AT.combobox) != null
        ? ['overlay']
        : ['field', 'overlay'];

    return ['insert'];
  }

  if (element?.closest(AT.menu) != null || open?.matches(AT.menu))
    return ['menu', 'overlay'];
  if (open !== undefined) return ['sheet'];
  // An approval is answered by its own keys or the pointer: here only the way out.
  if (inRail(element)) return ['rail', 'normal'];
  if (element?.closest(`${AT.tree}, ${AT.fileRow}`) != null)
    return ['tree', 'normal'];
  const own: When[] = inApproval(element) ? ['approval'] : [];
  if (textRegion() === null && codeRegion() === null) return [...own, 'normal'];
  const text: When[] = selecting ? ['visual', 'text'] : ['text'];

  return [...own, ...text, 'normal'];
}

/** The pane the keyboard is in, else the one the layout focuses, else the page's main area. */
export function pane(): HTMLElement | null {
  const around = focused()?.closest<HTMLElement>(AT.pane);

  return (
    around ??
    all(document, AT.focusedPane).find(shown) ??
    document.querySelector<HTMLElement>('[data-chrome=main]')
  );
}

export function textRegion(): HTMLElement | null {
  const root = pane();

  return root === null ? null : (all(root, AT.text).find(shown) ?? null);
}

/** A code file in the pane, when it shows no text of its own. */
export function codeRegion(): HTMLElement | null {
  if (textRegion() !== null) return null;
  const root = pane();

  return root === null ? null : (all(root, AT.code).find(shown) ?? null);
}

export function scrollerOf(from: HTMLElement): HTMLElement | null {
  for (let at: HTMLElement | null = from; at !== null; at = at.parentElement)
    if (scrolls(at)) return at;

  return null;
}

export function scrollerIn(root: HTMLElement): HTMLElement | null {
  if (scrolls(root)) return root;
  const area = (element: HTMLElement) =>
    element.clientWidth * element.clientHeight;

  return (
    all(root, '*')
      .filter(scrolls)
      .sort((a, b) => area(b) - area(a))[0] ?? null
  );
}

const scrolls = (element: HTMLElement): boolean =>
  element.scrollHeight > element.clientHeight + 1 &&
  /auto|scroll/.test(getComputedStyle(element).overflowY);

/** Gives the keyboard to `element`, which may not have taken it before. */
export function focusOn(element: HTMLElement): void {
  if (element.tabIndex < 0 && !element.hasAttribute('tabindex')) {
    element.tabIndex = -1;
    marked.add(element);
  }

  element.focus({preventScroll: true});
}

/** The page's elements given a `tabindex` here, to take the keyboard. */
const marked = new Set<HTMLElement>();

export function unmark(): void {
  for (const element of marked) element.removeAttribute('tabindex');
  marked.clear();
}

/** Takes the keyboard out of a field and gives it to the pane. */
export function focusPane(): void {
  const at = focused();
  const region = textRegion() ?? codeRegion();
  const root = pane();
  const item =
    root === null
      ? undefined
      : all(root, AT.treeItem).find(each => each.tabIndex >= 0);

  // A document scrolls inside its own frame; a conversation is its own scroller.
  const target =
    (region === null
      ? null
      : scrollerOf(
          region.isContentEditable
            ? (region.parentElement as HTMLElement)
            : region,
        )) ??
    item ??
    root;

  if (target !== null) focusOn(target);
  const now = document.activeElement;
  if (
    now instanceof HTMLElement &&
    ((now === at && now !== target) || isTyping(now))
  )
    now.blur();
}

/** A part of the window the keyboard can move to. */
export interface Area {
  readonly kind: 'sidebar' | 'pane' | 'panel';
  readonly element: HTMLElement;
}

export function areas(): Area[] {
  const panes = all(document, '[data-pane-content]').filter(shown);
  const sidebar = all(document, AT.rail).find(
    each => shown(each) && each.closest('[data-pane-content]') === null,
  );

  const panel = all(document, AT.panel).find(shown);

  return [
    ...(sidebar ? [{kind: 'sidebar' as const, element: sidebar}] : []),
    ...panes.map(element => ({kind: 'pane' as const, element})),
    ...(panel ? [{kind: 'panel' as const, element: panel}] : []),
  ];
}

export type Direction = 'left' | 'right' | 'up' | 'down';

/** The area beside the one the keyboard is in, by where they are drawn. */
export function neighbour(direction: Direction): Area | undefined {
  const list = areas();
  const at = focused();
  const from =
    list.find(each => at !== null && each.element.contains(at)) ??
    list.find(each => each.kind === 'pane' && each.element === pane());

  if (from === undefined) return list.find(each => each.kind === 'pane');
  const box = from.element.getBoundingClientRect();
  const mid = (r: DOMRect) => [r.left + r.width / 2, r.top + r.height / 2];
  const [x = 0, y = 0] = mid(box);
  const across = direction === 'left' || direction === 'right';
  const sign = direction === 'left' || direction === 'up' ? -1 : 1;

  return list
    .filter(each => each !== from)
    .map(each => {
      const [ox = 0, oy = 0] = mid(each.element.getBoundingClientRect());
      const ahead = (across ? ox - x : oy - y) * sign;
      const aside = Math.abs(across ? oy - y : ox - x);

      return {each, ahead, off: ahead + aside};
    })
    .filter(({ahead}) => ahead > 20)
    .sort((a, b) => a.off - b.off)[0]?.each;
}

/** Puts the keyboard in `area`, in normal mode. */
export function enterArea(area: Area): void {
  if (area.kind === 'sidebar') {
    const rows = railRows();
    (rows.find(isActiveRow) ?? rows[0])?.focus();

    return;
  }

  // The layout hears of its focused pane by a pointer's press on it.
  const init = {
    bubbles: true,
    composed: true,
    button: 0,
    isPrimary: true,
    pointerId: 1,
    pointerType: 'mouse',
  };

  area.element.dispatchEvent(
    new PointerEvent('pointerdown', {...init, buttons: 1}),
  );

  area.element.dispatchEvent(new PointerEvent('pointerup', init));

  if (area.kind === 'panel') {
    // A tree first, else the tab that's open, else whatever can be pressed.
    const first = [
      AT.fileRow,
      '[role="treeitem"][tabindex="0"]',
      '[role="treeitem"]',
      '[role="tab"][aria-selected="true"]',
      'button[aria-pressed="true"]',
      'button:not([disabled])',
    ]
      .map(selector => all(area.element, selector).find(shown))
      .find(each => each !== undefined);

    if (first) first.focus();
    else focusOn(area.element);

    return;
  }

  const region = all(area.element, AT.text).find(shown);
  const code = all(area.element, AT.code).find(shown);
  const target = region
    ? scrollerOf(
        region.isContentEditable
          ? (region.parentElement as HTMLElement)
          : region,
      )
    : null;

  focusOn(
    target ?? (code ? (code.parentElement as HTMLElement) : area.element),
  );
}

/** Where typing goes in the pane: its composer, else its editor or first field. */
export function field(): HTMLElement | null {
  const root = pane();
  if (root === null) return null;
  const found = [
    root.querySelector<HTMLElement>(AT.composer),
    root.querySelector<HTMLElement>(
      '.monaco-editor textarea, .monaco-editor .native-edit-context',
    ),
    ...all(root, AT.typing),
  ];

  return found.find(each => each != null && shown(each.parentElement)) ?? null;
}

/** The explorer's rows around the one with the keyboard. */
export function fileRows(): HTMLElement[] {
  const panel = focused()?.closest<HTMLElement>(AT.panel);

  return panel ? all(panel, AT.fileRow).filter(shown) : [];
}

export const composer = (): HTMLElement | null =>
  all(document, AT.composer).find(shown) ?? null;

export const railRows = (): HTMLElement[] =>
  all(document, `${AT.rail} :is(${AT.railRow})`).filter(shown);

export const sessionRows = (): HTMLElement[] =>
  all(document, `${AT.rail} ${AT.sessionRow}`).filter(shown);

export const isActiveRow = (row: Element): boolean =>
  row.closest(AT.activeRow) !== null;

/** The dialog or menu whose controls the keys move between. */
export const choices = (): HTMLElement | null => overlay() ?? null;

export const controlsIn = (root: HTMLElement): HTMLElement[] =>
  all(root, AT.pressable).filter(
    each =>
      shown(each) && each.closest(AT.unusable) === null && !inApproval(each),
  );

export const isOn = (element: Element): boolean =>
  element instanceof HTMLInputElement
    ? element.checked
    : element.getAttribute('aria-checked') === 'true';

/** Everything a pointer could press now, on screen and not covered. Never an approval's buttons. */
export function pressables(): HTMLElement[] {
  const root: ParentNode = overlay() ?? document;

  return all(root, AT.pressable).filter(element => {
    if (!shown(element) || element.closest(AT.unusable) !== null) return false;
    if (inApproval(element)) return false;
    const box = element.getBoundingClientRect();
    const x = box.left + Math.min(box.width / 2, 12);
    const y = box.top + box.height / 2;
    if (y < 0 || y > innerHeight || x < 0 || x > innerWidth) return false;
    const top = document.elementFromPoint(x, y);

    return top !== null && (element.contains(top) || top.contains(element));
  });
}

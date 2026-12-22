import type {SkillInfo} from '@n8n-werk/protocol';
import {
  forwardRef,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';

import {
  linkChipClass,
  linkLabel,
  useChipSelection,
} from '@/components/link-chips';
import {
  type Mention,
  MENTION_CHIP,
  mentionChipNode,
  type MentionDirectory,
  mentionOfNode,
  MentionPicker,
  type MentionScope,
  useMentionDirectory,
  useMentionResults,
} from '@/features/mentions';
import {isSteppedSidebarRowFocused} from '@/lib/focus';
import {isShortcut} from '@/lib/shortcuts';
import {cn} from '@/lib/utils';

import {
  History,
  placeCaret,
  readCaret,
  type Snapshot,
} from './composer-history';
import {acceptsPromptSuggestion} from './prompt-suggestion';
import {
  type ImageRef,
  imageLabel,
  type Segment,
  segmentsToText,
} from './segments';
import {SkillPicker} from './skill-picker';
import {matchSkills} from './skill-search';

/** Clipboard type holding the copied segments, so image chips paste back as chips in the composer. */
const SEGMENTS_MIME = 'application/x-n8n-werk-segments';

/** A paste that is a single URL and nothing else becomes a chip; anything more stays plain text. */
const LONE_URL_RE = /^https?:\/\/[^\s<>"'`]+$/;

const LINK_ICON_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/></svg>';

/** Builds a chip node. It's not editable, so the caret skips it and one Backspace deletes it whole. */
function chipNode(url: string): HTMLElement {
  const chip = document.createElement('span');
  chip.contentEditable = 'false';
  chip.dataset.url = url;
  chip.title = url;
  chip.className = cn(linkChipClass.root, 'mx-px');

  const icon = document.createElement('span');
  icon.className = linkChipClass.icon;
  icon.innerHTML = LINK_ICON_SVG;
  const label = document.createElement('span');
  label.className = linkChipClass.label;
  label.textContent = linkLabel(url);
  const arrow = document.createElement('span');
  arrow.className = cn(linkChipClass.arrow, 'group-hover/chip:hidden');
  arrow.textContent = '↗';
  const remove = document.createElement('span');
  remove.dataset.chipRemove = '';
  remove.title = 'Remove link';
  remove.textContent = '×';
  // Takes the ↗'s place inside the chip on hover, so it's never clipped by the box's scroll edge or drawn over the caret.
  remove.className =
    'hidden size-[1.1em] shrink-0 items-center justify-center self-center rounded-full bg-blue-500/20 text-[12px] leading-none hover:bg-blue-500/35 group-hover/chip:inline-flex';

  chip.append(icon, label, arrow, remove);

  return chip;
}

/**
 * Builds an image chip: the image's thumbnail and its label, e.g. `Image 2`. The label and thumbnail are filled in by
 * `refreshImageChips`, since both follow the attached images.
 */
function imageChipNode(key: string): HTMLElement {
  const chip = document.createElement('span');
  chip.contentEditable = 'false';
  chip.dataset.imageKey = key;
  chip.className =
    'mx-px inline cursor-default rounded-[6px] box-decoration-clone bg-ink/[0.06] py-px pr-1.5 pl-[3px] align-baseline text-ink transition-colors duration-(--duration-fast) selection:bg-transparent hover:bg-ink/10 data-selected:bg-(--color-selection)';

  const img = document.createElement('img');
  img.alt = '';
  img.className =
    'mr-1 inline-block size-[15px] -translate-y-px rounded-[3px] bg-ink/10 object-cover align-middle ring-1 ring-hairline';

  chip.append(img, document.createElement('span'));

  return chip;
}

const IMAGE_CHIP = '[data-image-key]';
/** The chips the box draws itself, besides link chips. */
const OWN_CHIPS = `${IMAGE_CHIP}, ${MENTION_CHIP}`;
const NO_IMAGES: readonly ImageRef[] = [];

/**
 * Brings the image chips in line with the attached images: renumbers them and sets their thumbnails, and takes out
 * the chips of images no longer attached. True when a chip was taken out.
 */
function refreshImageChips(el: HTMLElement, images: readonly ImageRef[]) {
  let removed = false;

  for (const chip of el.querySelectorAll<HTMLElement>(IMAGE_CHIP)) {
    const at = images.findIndex(i => i.key === chip.dataset.imageKey);

    if (at < 0) {
      // Don't leave two spaces where the chip was.
      const next = chip.nextSibling;
      const prev = chip.previousSibling;
      if (
        next?.nodeType === Node.TEXT_NODE &&
        next.textContent?.startsWith(' ') &&
        (!prev || /\s$/.test(prev.textContent ?? ''))
      )
        next.textContent = next.textContent.slice(1);
      chip.remove();
      removed = true;
      continue;
    }

    const img = chip.querySelector('img');
    const preview = images[at]?.preview;
    if (img && preview && img.getAttribute('src') !== preview)
      img.src = preview;
    const label = chip.lastElementChild;
    if (label && label.textContent !== `Image ${at + 1}`)
      label.textContent = `Image ${at + 1}`;
  }

  return removed;
}

const isImage = (s: Segment): s is {image: string} =>
  typeof s !== 'string' && 'image' in s;

const chipCount = (segments: Segment[]) =>
  segments.filter(s => typeof s !== 'string').length;

/** Two lists of segments hold the same thing. */
function sameSegments(a: Segment[], b: Segment[]): boolean {
  return (
    a.length === b.length &&
    a.every((s, i) => JSON.stringify(s) === JSON.stringify(b[i]))
  );
}

/** Takes out the image chips whose image isn't attached, as `refreshImageChips` does to the box. */
function dropImages(
  segments: Segment[],
  images: readonly ImageRef[],
): Segment[] {
  const out: Segment[] = [];
  const list = [...segments];

  list.forEach((s, i) => {
    if (isImage(s) && !images.some(img => img.key === s.image)) {
      const next = list[i + 1];
      const prev = out[out.length - 1];
      // Don't leave two spaces where the chip was.
      if (
        typeof next === 'string' &&
        next.startsWith(' ') &&
        (prev === undefined || (typeof prev === 'string' && /\s$/.test(prev)))
      )
        list[i + 1] = next.slice(1);

      return;
    }

    const prev = out[out.length - 1];
    if (typeof s === 'string' && typeof prev === 'string')
      out[out.length - 1] = prev + s;
    else out.push(s);
  });

  return out.filter(s => s !== '');
}

function segmentNode(s: Segment, dir: MentionDirectory): Node {
  if (typeof s === 'string') return document.createTextNode(s);
  if ('mention' in s) return mentionChipNode(s.mention, dir);

  return 'url' in s ? chipNode(s.url) : imageChipNode(s.image);
}

function render(el: HTMLElement, segments: Segment[], dir: MentionDirectory) {
  el.replaceChildren(...segments.map(s => segmentNode(s, dir)));
}

/** Reads the box back into segments; line breaks the browser added as elements become newlines. */
function read(el: HTMLElement): Segment[] {
  const out: Segment[] = [];

  const push = (s: Segment) => {
    const prev = out[out.length - 1];
    if (typeof s === 'string' && typeof prev === 'string')
      out[out.length - 1] = prev + s;
    else if (s !== '') out.push(s);
  };

  const walk = (node: Node) => {
    node.childNodes.forEach(child => {
      if (child.nodeType === Node.TEXT_NODE) push(child.textContent ?? '');
      else if (child instanceof HTMLElement) {
        const mention = mentionOfNode(child);

        if (mention) push({mention});
        else if (child.dataset.url) push({url: child.dataset.url});
        else if (child.dataset.imageKey) push({image: child.dataset.imageKey});
        else if (child.tagName === 'BR') push('\n');
        else {
          if (/^(DIV|P)$/.test(child.tagName) && out.length) push('\n');
          walk(child);
        }
      }
    });
  };

  walk(el);
  // A lone trailing <br> is the browser keeping an empty line open, not text.
  const last = out[out.length - 1];
  if (
    typeof last === 'string' &&
    last.endsWith('\n') &&
    el.lastChild?.nodeName === 'BR'
  )
    out[out.length - 1] = last.slice(0, -1) || '';

  return out.filter(s => s !== '');
}

/** Puts nodes where the caret is, replacing any selection, and leaves the caret after them. */
function insertAtCaret(el: HTMLElement, nodes: Node[]) {
  const sel = window.getSelection();
  let range: Range;

  if (
    sel &&
    sel.rangeCount &&
    el.contains(sel.getRangeAt(0).commonAncestorContainer)
  )
    range = sel.getRangeAt(0);
  else {
    range = document.createRange();
    range.selectNodeContents(el);
    range.collapse(false);
  }

  wholeChips(el, range);
  range.deleteContents();
  const frag = document.createDocumentFragment();
  frag.append(...nodes);
  const lastNode = nodes[nodes.length - 1];
  range.insertNode(frag);
  if (lastNode) range.setStartAfter(lastNode);
  range.collapse(true);
  sel?.removeAllRanges();
  sel?.addRange(range);
}

/** Widens a range whose edge is inside a chip to take in the whole chip, so a chip is never cut in half. */
function wholeChips(el: HTMLElement, range: Range) {
  const chipOf = (n: Node) => {
    const chip = (n instanceof HTMLElement ? n : n.parentElement)?.closest(
      `[data-url], ${OWN_CHIPS}`,
    );

    return chip && chip !== el && el.contains(chip) ? chip : null;
  };

  const start = chipOf(range.startContainer);
  if (start) range.setStartBefore(start);
  const end = chipOf(range.endContainer);
  if (end) range.setEndAfter(end);
}

/** Deletes the selection inside `el`, chips whole. */
function deleteSelection(el: HTMLElement) {
  const sel = window.getSelection();
  if (!sel?.rangeCount) return;
  const range = sel.getRangeAt(0);
  if (!el.contains(range.commonAncestorContainer)) return;
  wholeChips(el, range);
  range.deleteContents();
  range.collapse(true);
  sel.removeAllRanges();
  sel.addRange(range);
}

/** The text right before a collapsed caret inside `el`, to tell whether a chip put there needs a space first. */
function textBeforeCaret(el: HTMLElement): string {
  const sel = window.getSelection();
  if (!sel?.rangeCount) return '';
  const range = sel.getRangeAt(0);
  if (!el.contains(range.startContainer)) return el.textContent ?? '';
  const before = document.createRange();
  before.selectNodeContents(el);
  before.setEnd(range.startContainer, range.startOffset);

  return before.toString();
}

/** The selection inside `root` as segments, chips whole even when its edge cuts one; null when nothing is selected. */
function selectedSegments(root: HTMLElement): Segment[] | null {
  const selection = window.getSelection();
  if (!selection || selection.isCollapsed || selection.rangeCount === 0)
    return null;
  const range = selection.getRangeAt(0);
  if (!root.contains(range.commonAncestorContainer)) return null;

  const common = range.commonAncestorContainer;
  const inside = (
    common instanceof HTMLElement ? common : common.parentElement
  )?.closest<HTMLElement>(`[data-url], ${OWN_CHIPS}`);

  const holder = document.createElement('div');
  holder.append(
    inside && inside !== root ? inside.cloneNode(true) : range.cloneContents(),
  );

  return read(holder);
}

/** A `/` or `@` at the start of a word, typed up to the caret: the skills search, or the mentions search. */
interface Slash {
  /** `/` for skills, `@` for mentions. */
  char: '/' | '@';
  /** Covers the `/` or `@` and the query, so a pick replaces both. */
  range: Range;
  query: string;
  /** Where the `/` or `@` is, so Esc keeps the picker shut for that one. */
  node: Node;
  offset: number;
}

/**
 * The `/word` or `@word` right before a collapsed caret, if it starts a word. A mention's query may hold `/` and `.`,
 * so a path can be typed after the `@`.
 */
function slashBeforeCaret(
  el: HTMLElement,
  chars: {slash: boolean; at: boolean},
): Slash | null {
  const sel = window.getSelection();
  if (!sel?.rangeCount || !sel.isCollapsed) return null;
  const {startContainer: node, startOffset: end} = sel.getRangeAt(0);
  if (node.nodeType !== Node.TEXT_NODE || !el.contains(node)) return null;
  const before = (node.textContent ?? '').slice(0, end);
  const at = chars.at ? /(?:^|\s)@([^\s@]*)$/.exec(before) : null;
  const m = at ?? (chars.slash ? /(?:^|\s)\/([^\s/]*)$/.exec(before) : null);

  if (!m) return null;
  const query = m[1] ?? '';
  const offset = end - query.length - 1;
  const range = document.createRange();
  range.setStart(node, offset);
  range.setEnd(node, end);

  return {char: at ? '@' : '/', range, query, node, offset};
}

export interface ComposerInputHandle {
  set(segments: Segment[]): void;
  get(): Segment[];
  focus(): void;
  /** Puts a chip for each image where the caret is, or at the end when the box isn't being typed in. */
  insertImages(keys: string[]): void;
  /**
   * Types text where the caret is, or at the end when the box isn't being typed in, as if typed. `segmentStart` puts
   * a space before it when it would run into the word before.
   */
  insertText(text: string, segmentStart?: boolean): void;
}

const BTW_COMMAND: SkillInfo = {
  name: 'btw',
  description:
    'Ask a quick side question about this conversation without interrupting the agent or saving to the transcript.',
  preview: '',
  scope: 'app',
  file: '',
  location: '',
};

/**
 * The composer's text box. Rich enough to hold link chips among the text; the DOM is the source of truth while
 * typing and is read back into segments on every change.
 */
/**
 * When a box that held the focus was last taken down. The app puts up another in its place as a thread changes state
 * (a new thread's first message moves the composer to the dock, under the thread's own key), and that one takes the
 * focus back so the user can go on typing.
 */
let focusTakenDownAt = -Infinity;
const CARRY_FOCUS_MS = 500;

export const ComposerInput = forwardRef<
  ComposerInputHandle,
  {
    initial: Segment[];
    disabled: boolean;
    placeholder: string;
    autoFocus?: boolean;
    onChange: (segments: Segment[]) => void;
    /** What Enter does; without it, Enter starts a new line like Shift+Enter. */
    onSubmit?: () => void;
    /** When true, Cmd/Ctrl+Enter submits and plain Enter inserts a newline. */
    submitWithMod?: boolean;
    /** Fill the available vertical space inside the focus-mode editor. */
    fill?: boolean;
    onPasteFiles: (files: FileList) => void;
    /** What a screen reader calls the box. */
    label?: string;
    /** Taller boxes for longer writing, e.g. a bot's job. */
    minLines?: 2 | 4;
    /** Offered in a picker when `/` is typed at the start of a word. */
    skills?: SkillInfo[];
    /** Whether `/btw` is offered in the `/` picker. */
    allowBtw?: boolean;
    /** Where the message is written, which decides what `@` offers; without it, `@` is plain text. */
    mentions?: MentionScope;
    /** The attached images, which image chips point at; a chip whose image goes is taken out. */
    images?: readonly ImageRef[];
    /**
     * The agent's guess at the next message, shown as the placeholder with a Tab badge after it; Tab, Right Arrow or
     * the badge puts it in the box without sending. Only given while the box is empty.
     */
    suggestion?: string | null;
  }
>(function ComposerInput(
  {
    initial,
    disabled,
    placeholder,
    autoFocus,
    onChange,
    onSubmit,
    submitWithMod = false,
    fill = false,
    onPasteFiles,
    skills,
    allowBtw = false,
    mentions,
    images = NO_IMAGES,
    label = 'Message',
    minLines = 2,
    suggestion = null,
  },
  ref,
) {
  const el = useRef<HTMLDivElement>(null);
  const changed = useRef(onChange);
  useChipSelection(el, OWN_CHIPS);
  const directory = useMentionDirectory();
  const dir = useRef(directory);
  dir.current = directory;
  changed.current = onChange;
  const imagesRef = useRef(images);
  imagesRef.current = images;
  /**
   * The box's own undo history. The browser's can't be used: it doesn't know about chips put in or taken out by
   * hand, so undoing after one replays its edits against the wrong text.
   */
  const [history] = useState(
    () => new History<Segment>({segments: initial, caret: null}, sameSegments),
  );

  /** The `/query` being typed, while the skills picker is open for it. */
  const [slash, setSlash] = useState<Slash | null>(null);
  const [active, setActive] = useState(0);
  /** The `/` the picker was closed for with Esc or a click away; it stays shut until another `/`. */
  const dismissed = useRef<{node: Node; offset: number} | null>(null);
  const slashItems = useMemo(() => {
    const base = skills ?? [];
    if (!allowBtw) return base;
    if (base.some(s => s.name === 'btw')) return base;

    return [BTW_COMMAND, ...base];
  }, [skills, allowBtw]);

  const matches =
    slash?.char === '/' && slashItems.length > 0
      ? matchSkills(slashItems, slash.query)
      : [];

  const mentioned = useMentionResults(
    mentions,
    slash?.char === '@' ? slash.query : null,
  );

  const mentionRows = mentioned.sections.flatMap(s => s.rows);
  const count = slash?.char === '@' ? mentionRows.length : matches.length;
  const at = Math.max(0, Math.min(active, count - 1));

  /** Opens, updates or closes the picker from the text before the caret. */
  const detect = () => {
    const node = el.current;
    const chars = {slash: slashItems.length > 0, at: Boolean(mentions)};
    const found =
      node && (chars.slash || chars.at) ? slashBeforeCaret(node, chars) : null;

    const shut =
      found &&
      dismissed.current?.node === found.node &&
      dismissed.current.offset === found.offset;

    const next = found && !shut ? found : null;
    setSlash(prev => {
      if (next?.query !== prev?.query || next?.char !== prev?.char)
        setActive(0);

      return next;
    });
  };

  /**
   * Reads the box after an edit and records it for undo. `kind` is the edit's input type, or a name for the box's own
   * edits; `data` the text typed, so a space can end an undo step.
   */
  const sync = (kind: string, data?: string | null) => {
    const node = el.current;
    if (!node) return;
    const segments = read(node);
    // Leave it truly empty so the placeholder shows again.
    if (segments.length === 0 && node.childNodes.length) node.replaceChildren();
    const h = history;
    // Deleting a chip is its own undo step, not part of the run of Backspaces around it.
    const chips = chipCount(segments) !== chipCount(h.now.segments);
    h.record(
      {segments, caret: readCaret(node)},
      chips ? `${kind}:chip` : kind,
      data,
    );

    keepUndoEnabled();
    changed.current(segments);
    detect();
  };

  /** Set while the box makes an edit of its own that isn't the user's, so it isn't read as one. */
  const muted = useRef(false);

  /**
   * The Edit menu's Undo only reaches the box while the browser has something of its own to undo, and edits the box
   * makes by hand (chips, pastes, cuts) don't count. When that leaves it with nothing, type a space and take it out
   * again, which the browser records, so the menu's Undo still comes through and the box's history answers it.
   */
  const keepUndoEnabled = () => {
    const node = el.current;
    const sel = window.getSelection();
    if (
      !node ||
      !history.canUndo ||
      document.queryCommandEnabled('undo') ||
      document.activeElement !== node ||
      !sel?.isCollapsed
    )
      return;
    muted.current = true;

    try {
      document.execCommand('insertText', false, ' ');
      document.execCommand('delete');
    } finally {
      muted.current = false;
    }
  };

  /**
   * Before the box is drawn again from its history: makes sure the Edit menu's Undo and Redo both still come through
   * while the history has steps either way, the same way as `keepUndoEnabled`. Leaves a stray space behind, which
   * drawing the box again takes away.
   */
  const keepUndoRedoEnabled = (node: HTMLElement) => {
    const h = history;
    if (
      (!h.canUndo || document.queryCommandEnabled('undo')) &&
      (!h.canRedo || document.queryCommandEnabled('redo'))
    )
      return;
    placeCaret(node, null);
    muted.current = true;

    try {
      for (let i = 0; i < 2; i++) {
        document.execCommand('insertText', false, ' ');
        document.execCommand('delete');
      }

      document.execCommand('undo');
    } finally {
      muted.current = false;
    }
  };

  /** Puts the box back to a step from its history. */
  const restore = (step: Snapshot<Segment> | null) => {
    const node = el.current;
    if (!node || !step) return;
    node.focus();
    keepUndoRedoEnabled(node);
    render(node, step.segments, dir.current);
    refreshImageChips(node, imagesRef.current);
    placeCaret(node, step.caret);
    changed.current(read(node));
    detect();
  };

  const undo = () => restore(history.undo());
  const redo = () => restore(history.redo());

  /** Replaces the typed `/query` with the skill, through the editing command so undo works. */
  const pick = (skill: SkillInfo) => {
    const node = el.current;
    if (!slash || !node) return;
    setSlash(null);
    node.focus();
    const sel = window.getSelection();
    sel?.removeAllRanges();
    sel?.addRange(slash.range);
    document.execCommand('insertText', false, `/${skill.name} `);
  };

  /** Replaces the typed `@query` with the mention's chip and a space after it. */
  const pickMention = (mention: Mention) => {
    const node = el.current;
    if (!slash || !node) return;
    setSlash(null);
    node.focus();
    const sel = window.getSelection();
    sel?.removeAllRanges();
    sel?.addRange(slash.range);
    insertAtCaret(node, [
      mentionChipNode(mention, dir.current),
      document.createTextNode(' '),
    ]);

    sync('insertMention');
  };

  /** Picks the highlighted row of whichever list is open. */
  const pickAt = (i: number) => {
    if (slash?.char === '@') {
      const row = mentionRows[i];
      if (row) pickMention(row.mention);
    } else {
      const skill = matches[i];
      if (skill) pick(skill);
    }
  };

  const dismiss = () => {
    if (slash) dismissed.current = {node: slash.node, offset: slash.offset};
    setSlash(null);
  };

  /** Puts the suggested next prompt in the box as if typed, as its own undo step. Never sends. */
  const acceptSuggestion = () => {
    const node = el.current;
    if (!node || !suggestion || disabled) return;
    node.focus();
    history.breakRun();
    const range = document.createRange();
    range.selectNodeContents(node);
    range.collapse(false);
    const sel = window.getSelection();
    sel?.removeAllRanges();
    sel?.addRange(range);
    document.execCommand('insertText', false, suggestion);
    // Typing right after it starts a new step, so undo takes that back before the suggestion.
    history.breakRun();
  };

  useImperativeHandle(ref, () => ({
    set(segments) {
      if (!el.current) return;
      render(el.current, segments, dir.current);
      const now = read(el.current);
      // Something else filled the box, e.g. it was cleared after sending: undo starts over from here.
      history.reset({segments: now, caret: null});
      changed.current(now);
    },
    get: () => (el.current ? read(el.current) : []),
    focus: () => el.current?.focus(),
    insertImages(keys) {
      const node = el.current;
      if (!node || !keys.length) return;
      const nodes: Node[] = [];
      const before = textBeforeCaret(node);
      if (before && !/\s$/.test(before))
        nodes.push(document.createTextNode(' '));
      for (const key of keys)
        nodes.push(imageChipNode(key), document.createTextNode(' '));
      insertAtCaret(node, nodes);
      refreshImageChips(node, imagesRef.current);
      sync('insertImage');
    },
    insertText(text, segmentStart) {
      const node = el.current;
      if (!node || disabled || !text) return;
      const sel = window.getSelection();
      const kept =
        sel?.rangeCount && node.contains(sel.getRangeAt(0).startContainer)
          ? sel.getRangeAt(0)
          : null;

      // Focus moves to whatever was clicked (the mic button), and execCommand only types into the focused box.
      node.focus();
      const range = kept ?? document.createRange();

      if (!kept) {
        range.selectNodeContents(node);
        range.collapse(false);
      }

      sel?.removeAllRanges();
      sel?.addRange(range);
      const before = textBeforeCaret(node);
      const typed = segmentStart
        ? (before && !/\s$/.test(before) ? ' ' : '') + text.trimStart()
        : text;

      // Each spoken phrase is its own undo step.
      if (segmentStart) history.breakRun();
      document.execCommand('insertText', false, typed);
      history.breakRun();
    },
  }));

  // Filled once per mount; the composer remounts it when another thread's draft is shown.
  // Reads `history.now.segments` rather than `initial` so a parent effect calling `set()` on mount
  // (e.g. restoring a stopped prompt) is not wiped when StrictMode re-runs this effect.
  useEffect(() => {
    const node = el.current;

    if (node) {
      render(node, history.now.segments, dir.current);

      if (refreshImageChips(node, imagesRef.current)) {
        const now = read(node);
        history.reset({segments: now, caret: null});
        changed.current(now);
      }
    }

    if (
      node &&
      !isSteppedSidebarRowFocused() &&
      (autoFocus || performance.now() - focusTakenDownAt < CARRY_FOCUS_MS)
    ) {
      node.focus();

      if (node.childNodes.length) {
        const range = document.createRange();
        range.selectNodeContents(node);
        range.collapse(false);
        const sel = window.getSelection();
        sel?.removeAllRanges();
        sel?.addRange(range);
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // A layout effect: its cleanup runs while the box is still in the page, so it can tell whether it had the focus.
  useLayoutEffect(() => {
    const node = el.current;

    return () => {
      if (node && document.activeElement === node)
        focusTakenDownAt = performance.now();
    };
  }, []);

  // Renumber the chips as images come and go, and take out the chip of an image removed from the strip, from the
  // undo history too, so undo never brings back a chip for an image that's gone.
  useEffect(() => {
    const node = el.current;
    if (!node || !refreshImageChips(node, images)) return;
    const h = history;
    h.rewrite(segments => dropImages(segments, images));
    h.moveCaret(readCaret(node));
    changed.current(read(node));
    detect();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [images]);

  useEffect(() => {
    const node = el.current;
    if (!node) return;

    // The Edit menu's Undo and Redo reach the box as these; the box's own history answers them instead.
    const beforeInput = (e: InputEvent) => {
      if (
        muted.current ||
        (e.inputType !== 'historyUndo' && e.inputType !== 'historyRedo')
      )
        return;
      e.preventDefault();
      if (e.inputType === 'historyUndo') undo();
      else redo();
    };

    // Keeps the caret of the current step up to date, so undo puts it back where the edit was made.
    const selectionChange = () => {
      const caret = readCaret(node);
      if (caret) history.moveCaret(caret);
    };

    node.addEventListener('beforeinput', beforeInput);
    document.addEventListener('selectionchange', selectionChange);

    return () => {
      node.removeEventListener('beforeinput', beforeInput);
      document.removeEventListener('selectionchange', selectionChange);
    };
  });

  /**
   * Copies the selection as plain text (full URLs for link chips, `[Image n]` for image chips) and as segments, to
   * paste back as chips.
   */
  const copy = (e: React.ClipboardEvent<HTMLElement>): boolean => {
    const node = el.current;
    const copied = node && selectedSegments(node);
    if (!copied) return false;
    e.preventDefault();
    e.clipboardData.setData(
      'text/plain',
      segmentsToText(copied, imagesRef.current),
    );

    // Each image chip keeps its label, to paste as text where its image isn't attached.
    e.clipboardData.setData(
      SEGMENTS_MIME,
      JSON.stringify(
        copied.map(s =>
          typeof s !== 'string' && 'image' in s
            ? {...s, label: imageLabel(imagesRef.current, s.image)}
            : s,
        ),
      ),
    );

    return true;
  };

  /** Pastes copied segments: an image chip comes back as a chip while its image is attached, else as its label. */
  const pasteSegments = (raw: string, plain: string): boolean => {
    const node = el.current;
    if (!node) return false;
    let pasted: (Segment | {image: string; label: string})[];

    try {
      pasted = JSON.parse(raw) as typeof pasted;
    } catch {
      return false;
    }

    if (!Array.isArray(pasted) || !plain) return false;
    const nodes = pasted.map(s =>
      typeof s !== 'string' &&
      'image' in s &&
      !imagesRef.current.some(i => i.key === s.image)
        ? document.createTextNode('label' in s ? s.label : '')
        : segmentNode(s, dir.current),
    );

    insertAtCaret(node, nodes);
    refreshImageChips(node, imagesRef.current);
    sync('paste');

    return true;
  };

  const pickerAnchor = useMemo(() => {
    // The box the input sits in, past the wrapper that lays the suggestion's badge over it.
    if (!fill) return el.current?.parentElement?.parentElement ?? null;
    if (!slash) return el.current;

    return {
      getBoundingClientRect: () => {
        try {
          const range = document.createRange();
          const maxOffset = slash.node.nodeValue?.length ?? 0;
          const start = Math.min(slash.offset, maxOffset);
          const end = Math.min(slash.offset + 1, maxOffset);
          range.setStart(slash.node, start);
          range.setEnd(slash.node, end);
          const rect = range.getBoundingClientRect();
          if (rect.width > 0 || rect.height > 0) return rect;
        } catch {
          // Fall back to the editor's top-left when the text node is no longer attached.
        }

        const box = el.current?.getBoundingClientRect();

        return box
          ? new DOMRect(box.left, box.top, 0, 24)
          : new DOMRect(0, 0, 0, 0);
      },
    };
  }, [fill, slash]);

  const pickerSide = fill ? 'bottom' : 'top';

  return (
    <>
      {mentions && slash?.char === '@' && (
        <MentionPicker
          anchor={pickerAnchor}
          side={pickerSide}
          sections={mentioned.sections}
          searching={mentioned.searching}
          active={at}
          onActive={setActive}
          onPick={pickMention}
          onDismiss={dismiss}
        />
      )}
      {slashItems.length > 0 && slash?.char === '/' && (
        <SkillPicker
          // The composer box when docked, or the `/` caret position in focus mode.
          anchor={pickerAnchor}
          side={pickerSide}
          skills={slashItems}
          matches={matches}
          active={at}
          onActive={setActive}
          onPick={pick}
          onDismiss={dismiss}
        />
      )}
      <div className={cn('relative', fill && 'flex min-h-0 flex-1 flex-col')}>
        <div
          ref={el}
          role="textbox"
          tabIndex={disabled ? -1 : 0}
          aria-label={label}
          aria-multiline
          aria-placeholder={placeholder}
          aria-disabled={disabled}
          data-composer-input=""
          data-placeholder={placeholder}
          contentEditable={disabled ? false : 'plaintext-only'}
          suppressContentEditableWarning
          // Grows with what's typed, from two lines up to about twelve (or 40% of the window), then scrolls.
          className={cn(
            'py-1 whitespace-pre-wrap wrap-break-word text-ink outline-none',
            'empty:before:pointer-events-none empty:before:text-muted-soft empty:before:content-[attr(data-placeholder)]',
            fill
              ? 'min-h-0 flex-1 overflow-y-auto text-[14px]/[1.55] max-md:text-[16px]/[1.55]'
              : cn(
                  'max-h-[min(40vh,calc(12lh+0.5rem))] overflow-y-auto text-[14px]/[1.5] max-md:text-[16px]/[1.45]',
                  minLines === 4
                    ? 'min-h-[calc(4lh+0.5rem)]'
                    : 'min-h-[calc(2lh+0.5rem)]',
                ),
            disabled && 'cursor-not-allowed opacity-50',
          )}
          onInput={e => {
            if (muted.current) return;
            const input = e.nativeEvent as InputEvent;
            const h = history;

            // The browser undid or redid one of its own steps without asking first (it doesn't always send
            // `beforeinput`); put the box to the step its own history says instead, or back as it was.
            if (input.inputType === 'historyUndo') restore(h.undo() ?? h.now);
            else if (input.inputType === 'historyRedo')
              restore(h.redo() ?? h.now);
            else sync(input.inputType, input.data);
          }}
          // Moving the caret in or out of a `/word` opens or closes the picker.
          onKeyUp={e => {
            const moves = ['ArrowLeft', 'ArrowRight', 'Home', 'End'];
            // Up and down move through the list while it's open.
            if (!slash) moves.push('ArrowUp', 'ArrowDown');
            if (moves.includes(e.key)) detect();
          }}
          onClick={detect}
          onBlur={() => setSlash(null)}
          onMouseDown={e => {
            // Typing after a click starts a new undo step.
            history.breakRun();
            const target = e.target as HTMLElement;
            const chip = target.closest<HTMLElement>('[data-url]');
            if (!chip) return;
            e.preventDefault();
            if (target.closest('[data-chip-remove]')) {
              chip.remove();
              sync('removeLink');
            } else window.open(chip.dataset.url, '_blank');
          }}
          // Link chips copy and cut as their full URL and image chips as `[Image n]`; both paste back as chips.
          onCopy={copy}
          onCut={e => {
            if (!el.current || !copy(e)) return;
            deleteSelection(el.current);
            sync('cut');
          }}
          onPaste={e => {
            e.preventDefault();

            if (e.clipboardData.files.length) {
              onPasteFiles(e.clipboardData.files);

              return;
            }

            const pasted = e.clipboardData.getData('text/plain');
            const segments = e.clipboardData.getData(SEGMENTS_MIME);
            if (segments && pasteSegments(segments, pasted)) return;
            if (!pasted || !el.current) return;
            const url = pasted.trim();
            insertAtCaret(
              el.current,
              LONE_URL_RE.test(url)
                ? [chipNode(url), document.createTextNode(' ')]
                : [document.createTextNode(pasted)],
            );

            sync('paste');
          }}
          onKeyDown={e => {
            if (e.nativeEvent.isComposing) return;

            // ⌘Z, ⇧⌘Z and Ctrl+Y (Ctrl+Z, Ctrl+Shift+Z elsewhere) go to the box's own history.
            if (isShortcut('composer-undo', e)) {
              e.preventDefault();
              undo();

              return;
            }

            if (isShortcut('composer-redo', e)) {
              e.preventDefault();
              redo();

              return;
            }

            // Moving the caret by hand ends the run of typing, so the next edit is its own undo step.
            if (/^(Arrow|Home|End|Page)/.test(e.key)) history.breakRun();

            if (slash) {
              if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && count) {
                e.preventDefault();
                const step = e.key === 'ArrowDown' ? 1 : -1;
                setActive((at + step + count) % count);

                return;
              }

              if ((e.key === 'Enter' || e.key === 'Tab') && count) {
                e.preventDefault();
                pickAt(at);

                return;
              }

              if (e.key === 'Escape') {
                e.preventDefault();
                e.stopPropagation();
                dismiss();

                return;
              }
            }

            // Only with a suggestion to accept: the box is read on every key otherwise, for nothing.
            if (
              suggestion &&
              el.current &&
              acceptsPromptSuggestion(e, {
                suggestion,
                empty: read(el.current).every(s => s === ''),
                pickerOpen: Boolean(slash && count),
              })
            ) {
              e.preventDefault();
              acceptSuggestion();

              return;
            }

            if (
              onSubmit &&
              isShortcut('send-message', e, {
                sendKey: submitWithMod ? 'mod-enter' : 'enter',
              })
            ) {
              e.preventDefault();
              onSubmit();
            }
          }}
        />
        {suggestion && (
          // A copy of the text, laid out as the placeholder is but unseen, puts the badge right where the text ends.
          <div
            aria-hidden
            data-prompt-suggestion=""
            className={cn(
              // No taller than the box, so a badge that wraps past it is cut off rather than lying over the toolbar.
              'pointer-events-none absolute inset-x-0 top-0 max-h-full overflow-hidden py-1 whitespace-pre-wrap wrap-break-word',
              fill
                ? 'text-[14px]/[1.55] max-md:text-[16px]/[1.55]'
                : 'text-[14px]/[1.5] max-md:text-[16px]/[1.45]',
            )}
          >
            <span className="invisible">{suggestion}</span>
            <button
              type="button"
              tabIndex={-1}
              title="Use this suggestion (Tab)"
              data-prompt-suggestion-accept=""
              className="pointer-events-auto ml-1.5 cursor-pointer rounded-[3px] border border-hairline-soft bg-surface-card px-1 py-px align-[1px] font-mono text-[10px] leading-3.5 font-normal text-muted-soft hover:text-ink"
              // Keep the focus (and caret) in the box.
              onMouseDown={e => e.preventDefault()}
              onClick={acceptSuggestion}
            >
              Tab
            </button>
          </div>
        )}
      </div>
    </>
  );
});

// A Vim cursor in a text nobody can type in (a conversation, a file, a diff). Its motions are its own: they walk the
// text a reader sees, a character at a time, and up and down by where the lines are drawn. (`Selection.modify` would do
// both, but it sticks on a page that isn't editable: at chips, buttons, and between messages.) The page's selection is
// only what visual mode shows and copies: from `anchor` to `head`, both inside, as in Vim. The block is one element of
// ours over the character (`block.ts`), so there is never a second one.

import {drawBlock, hideBlock} from './block.ts';
import {toClipboard} from './clipboard.ts';
import {BLOCK, focusPane, MESSAGE, scrollerOf, shown} from './page.ts';

/** A character of the text: `node`'s at `offset`. */
export interface Point {
  readonly node: Text;
  readonly offset: number;
}
type Way = 'forward' | 'backward';
export type Selecting = 'chars' | 'lines';

/** How much text stays in view around the cursor, in px. */
const MARGIN = 56;
/** How far below the nearest line the search for it goes on: cells of one row are drawn beside each other. */
const BESIDE = 240;
const VISUAL = 'werk-vim-visual';

export class TextCursor {
  readonly #region: () => HTMLElement | null;
  #head: Point | undefined;
  /** Where the cursor was drawn, in characters from its turn's start: an answer streaming in replaces its text. */
  #kept: {turn: Element; index: number} | undefined;
  #anchor: Point | undefined;
  #selecting: Selecting | undefined;
  /** The column `j` and `k` keep to over shorter lines, in px from the window's left. */
  #column: number | undefined;
  /** Whether the page's selection is a pointer's, to be left as it was drawn until a key moves it. */
  #drawn = false;
  /** The page's selection as the keyboard last moved. */
  #given:
    | Pick<
        Selection,
        'anchorNode' | 'anchorOffset' | 'focusNode' | 'focusOffset'
      >
    | undefined;

  constructor(region: () => HTMLElement | null) {
    this.#region = region;
  }

  get selecting(): Selecting | undefined {
    return this.#selecting;
  }

  /** Draws the cursor, placing it on the last text in view the first time, or where its text was drawn anew. */
  show(): void {
    const region = this.#region();
    const head = this.#at();

    if (region === null || head === undefined) {
      this.hide();

      return;
    }

    this.#select();
    this.#keep(head);
    drawBlock(charRange(head), this.#scroller(region), () => this.show());
  }

  #keep(head: Point): void {
    const turn = head.node.parentElement?.closest(MESSAGE);
    if (turn == null) return void (this.#kept = undefined);
    const before = document.createRange();
    before.setStart(turn, 0);
    before.setEnd(head.node, head.offset);
    this.#kept = {turn, index: before.toString().length};
  }

  /** The character the cursor stood on, in the text drawn in place of the one it knew. */
  #again(region: HTMLElement): Point | undefined {
    const kept = this.#kept;
    if (kept === undefined || !region.contains(kept.turn)) return undefined;
    const walker = document.createTreeWalker(kept.turn, NodeFilter.SHOW_TEXT);
    let left = kept.index;

    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const {length} = node as Text;
      if (left < length) return {node: node as Text, offset: left};
      left -= length;
    }

    return undefined;
  }

  /** What scrolls the text: never inside a document's own element, which its editor keeps to itself. */
  #scroller(region: HTMLElement): HTMLElement {
    const from = region.isContentEditable
      ? (region.parentElement ?? region)
      : region;

    return scrollerOf(from) ?? from;
  }

  hide(): void {
    hideBlock();
    CSS.highlights.delete(VISUAL);
  }

  /** Stands on `node` at `offset`, and brings it into view. */
  goTo(node: Text, offset: number): void {
    this.#drawn = false;
    this.#column = undefined;
    this.#head = {node, offset};
    this.#reveal();
  }

  get point(): Point | undefined {
    return this.#at();
  }

  /**
   * Shows another mod where the cursor is, in the one place every mod can read and write: the page's selection. It is
   * collapsed on the cursor, or in visual mode what is selected. Returns what takes the cursor to where it was put
   * since; `false`: nowhere else. A document can't be written in meanwhile, or each selection would give it the
   * keyboard.
   */
  lend(): () => boolean {
    const region = this.#region();
    const head = this.#at();
    const selection = getSelection();
    if (region === null || head === undefined || selection === null)
      return () => false;
    const written = region.isContentEditable;
    if (written) region.contentEditable = 'false';
    if (this.#selecting === undefined)
      selection.collapse(head.node, head.offset);
    else this.#select();
    const lent = placeOf(selection);

    return () => {
      const now = placeOf(selection);
      const moved = now.some((part, i) => part !== lent[i]);
      const went = moved && this.#follow(region, selection);
      if (written) region.contentEditable = 'true';
      if (written) this.#clear(selection);

      return went;
    };
  }

  /**
   * Goes where another mod put the page's selection by itself, after its command. In a document that gave it the
   * keyboard, and the editor then moved the selection: `focusing` saw where it had been put.
   */
  follow(): boolean {
    const region = this.#region();
    const selection = getSelection();
    if (region === null || selection === null) return false;
    if (!region.isContentEditable) return this.#follow(region, selection);
    const at = this.#given;
    if (at?.anchorNode && at.focusNode && region.contains(at.focusNode))
      selection.setBaseAndExtent(
        at.anchorNode,
        at.anchorOffset,
        at.focusNode,
        at.focusOffset,
      );
    const went = this.#follow(region, selection);
    if (region.contains(document.activeElement)) focusPane();
    this.#clear(selection);

    return went;
  }

  /** The keyboard goes somewhere, and what is there hasn't heard of it yet. */
  focusing(): void {
    const selection = getSelection();
    if (selection === null) return;
    const {anchorNode, anchorOffset, focusNode, focusOffset} = selection;
    this.#given = {anchorNode, anchorOffset, focusNode, focusOffset};
  }

  /** A collapsed selection moves the cursor (and the end of a selection), another selects. */
  #follow(region: HTMLElement, selection: Selection): boolean {
    if (!selection.isCollapsed) {
      if (!this.adopt()) return false;
      this.#reveal();

      return true;
    }

    const {focusNode, focusOffset} = selection;
    if (focusNode === null || !region.contains(focusNode)) return false;
    const to = drawnNear(region, focusNode, focusOffset);
    if (to === undefined) return false;
    this.goTo(to.node, to.offset);

    return true;
  }

  /** In a document Vim paints what is selected itself, so none of the page's selection stays. */
  #clear(selection: Selection): void {
    this.#drawn = false;
    this.#given = undefined;
    selection.removeAllRanges();
  }

  /** Takes the place a pointer chose: a press moves the cursor, a drag is a visual selection. */
  adopt(): boolean {
    const selection = getSelection();
    const region = this.#region();
    if (
      region === null ||
      selection?.focusNode == null ||
      !region.contains(selection.focusNode)
    )
      return false;
    const {focusNode, focusOffset, anchorNode, anchorOffset} = selection;
    this.#column = undefined;
    this.cancel();

    if (selection.isCollapsed || anchorNode === null) {
      this.#head = drawnNear(region, focusNode, focusOffset) ?? this.#head;

      return this.#head !== undefined;
    }

    // The page's selection ends before its end; the cursor and the anchor are characters inside it.
    const {startContainer, startOffset} = selection.getRangeAt(0);
    const forward =
      anchorNode === startContainer && anchorOffset === startOffset;

    const [first, last] = forward
      ? [
          drawnNear(region, anchorNode, anchorOffset),
          drawnBefore(region, focusNode, focusOffset),
        ]
      : [
          drawnNear(region, focusNode, focusOffset),
          drawnBefore(region, anchorNode, anchorOffset),
        ];

    if (first === undefined || last === undefined) return false;
    [this.#anchor, this.#head] = forward ? [first, last] : [last, first];
    this.#selecting = 'chars';
    this.#drawn = true;

    return true;
  }

  select(kind: Selecting): void {
    this.#drawn = false;

    if (this.#selecting === kind) {
      this.cancel();

      return;
    }

    this.#anchor ??= this.#at();
    this.#selecting = kind;
  }

  cancel(): void {
    this.#drawn = false;
    this.#anchor = undefined;
    this.#selecting = undefined;
  }

  swap(): void {
    [this.#head, this.#anchor] = [this.#anchor, this.#head];
  }

  /** `h` and `l`: within the paragraph, as Vim's stay in their line. */
  chars(way: Way): void {
    this.#move((from, region) => {
      const next = nextChar(region, from, way);

      return next === undefined || next.breaks ? undefined : next.point;
    });
  }

  /** `j` and `k`: to the nearest line drawn below or above, at the column the run of them began in. */
  line(way: Way): void {
    this.#drawn = false;
    const region = this.#region();
    const from = this.#at();
    const box = from === undefined ? undefined : boxOf(from);
    if (region === null || from === undefined || box === undefined) return;
    this.#column ??= box.left;
    const to = lineBeyond(region, from, box, way, this.#column);
    if (to !== undefined) this.#head = to;
    this.#reveal();
  }

  /** `0` and `$`: the ends of the line as drawn. */
  lineEdge(way: Way): void {
    this.#move((from, region) => {
      const box = boxOf(from);
      let at = from;

      while (box !== undefined) {
        const next = nextChar(region, at, way);
        const there =
          next === undefined || next.breaks ? undefined : boxOf(next.point);

        if (next === undefined || there === undefined || !sameLine(box, there))
          break;
        at = next.point;
      }

      return at;
    });
  }

  wordNext(): void {
    this.#move((from, region) => {
      const kind = kindOf(from);
      let apart = kind === 'space';
      let at = from;

      for (
        let next = nextChar(region, at, 'forward');
        next !== undefined;
        next = nextChar(region, at, 'forward')
      ) {
        at = next.point;
        apart ||= next.breaks;
        const now = kindOf(at);
        if (now === 'space') apart = true;
        else if (apart || now !== kind) return at;
      }

      return at;
    });
  }

  wordEnd(): void {
    this.#move((from, region) => wordEdge(region, from, 'forward'));
  }

  wordBack(): void {
    this.#move((from, region) => wordEdge(region, from, 'backward'));
  }

  /** To the start of the next or previous paragraph (`BLOCK`) or message; back, first to the start of this one. */
  part(way: Way, what: 'block' | 'message'): void {
    this.#move((from, region) => {
      const parts = [
        ...region.querySelectorAll<HTMLElement>(
          what === 'block' ? BLOCK : MESSAGE,
        ),
      ];

      const ordered = way === 'forward' ? parts : parts.reverse();

      for (const part of ordered) {
        if (part.contains(from.node) && way === 'forward' && what === 'message')
          continue;
        const start = edgeChar(part, 'forward');
        if (start === undefined) continue;
        if (way === 'forward' ? isBefore(from, start) : isBefore(start, from))
          return start;
      }

      return edgeChar(region, way === 'forward' ? 'backward' : 'forward');
    });
  }

  edge(which: 'first' | 'last'): void {
    const region = this.#region();
    if (region === null) return;
    // The last message's end: after it, while scrolled up, comes the app's button to go there.
    const end =
      which === 'last'
        ? [...region.querySelectorAll<HTMLElement>(MESSAGE)].at(-1)
        : undefined;

    this.#move(
      () =>
        (end && edgeChar(end, 'backward')) ??
        edgeChar(region, which === 'first' ? 'forward' : 'backward'),
    );

    const scroller = this.#scroller(region);
    scroller.scrollTo({top: which === 'first' ? 0 : scroller.scrollHeight});
  }

  /** Scrolls, the cursor going as far down the text as the text went up, as Vim's Ctrl+D does. */
  scroll(by: (height: number) => number): void {
    this.#drawn = false;
    const region = this.#region();
    const scroller = region === null ? null : this.#scroller(region);
    const from = this.#at();
    const box = from === undefined ? undefined : boxOf(from);
    if (
      region === null ||
      scroller === null ||
      from === undefined ||
      box === undefined
    )
      return;
    this.#column ??= box.left;
    const way = by(scroller.clientHeight) > 0 ? 'forward' : 'backward';
    const before = scroller.scrollTop;
    scroller.scrollBy({top: by(scroller.clientHeight), behavior: 'instant'});
    const went = scroller.scrollTop - before;

    if (went === 0) {
      this.#head =
        edgeChar(region, way === 'forward' ? 'backward' : 'forward') ?? from;

      return;
    }

    // A line at a time from where it was, until as high in the window as before.
    let at = from;

    for (let now = boxOf(at); now !== undefined; now = boxOf(at)) {
      if (way === 'forward' ? now.top >= box.top : now.top <= box.top) break;
      const next = lineBeyond(region, at, now, way, this.#column);
      if (next === undefined) break;
      at = next;
    }

    this.#head = at;
  }

  /** The element under the cursor that a press would act on. */
  pressable(): HTMLElement | undefined {
    return (
      this.#at()?.node.parentElement?.closest<HTMLElement>(
        'a[href], button, [role=button], summary',
      ) ?? undefined
    );
  }

  /** The element whose text the cursor is on. */
  element(): HTMLElement | null {
    return this.#at()?.node.parentElement ?? null;
  }

  /** Stands on the first text of `element`, unless it is on some of it already. */
  placeIn(element: HTMLElement): void {
    if (element.contains(this.element())) return;
    this.#column = undefined;
    this.#head = edgeChar(element, 'forward') ?? this.#head;
  }

  /** Stands on the first text of `element`, wherever in it the cursor was. */
  placeAt(element: HTMLElement): void {
    this.#drawn = false;
    this.#column = undefined;
    this.#head = edgeChar(element, 'forward') ?? this.#head;
  }

  /** Steps past `element`, to the text right after or before it; `false`: there is none. */
  passBy(element: HTMLElement, way: Way): boolean {
    const region = this.#region();
    const edge = edgeChar(element, way === 'forward' ? 'backward' : 'forward');
    const next =
      region === null || edge === undefined
        ? undefined
        : nextChar(region, edge, way);

    if (next === undefined) return false;
    this.#column = undefined;
    this.#head = next.point;
    this.#reveal();

    return true;
  }

  /** Copies the selection as the page's own Copy does (a transcript writes its file chips as paths). */
  copy(): boolean {
    this.#select();
    if (this.#region()?.isContentEditable !== true)
      return document.execCommand('copy');

    return toClipboard(this.#range()?.toString() ?? '');
  }

  copyLine(): boolean {
    this.#drawn = false;
    this.#anchor = this.#at();
    this.#selecting = 'lines';
    const copied = this.copy();
    this.cancel();

    return copied;
  }

  text(): string {
    this.#select();

    return this.#region()?.isContentEditable === true
      ? (this.#range()?.toString() ?? '')
      : (getSelection()?.toString() ?? '');
  }

  /**
   * Whether some of what is selected isn't on the page: the app empties the turns far from view, all but the last. It
   * may be where the selection began that is gone.
   */
  hasHoles(): boolean {
    if (this.#selecting === undefined) return false;
    const range = this.#range();

    return (
      range === undefined ||
      [...(this.#region()?.querySelectorAll('[data-turn]:empty') ?? [])].some(
        turn => range.intersectsNode(turn),
      )
    );
  }

  /** From the anchor to the cursor, both inside; `undefined` in normal mode. */
  #range(): Range | undefined {
    const region = this.#region();
    const head = this.#head;
    const anchor = this.#anchor;
    if (
      region === null ||
      head === undefined ||
      this.#selecting === undefined ||
      anchor?.node.isConnected !== true
    )
      return undefined;
    let [start, end] = !isBefore(head, anchor)
      ? [anchor, head]
      : [head, anchor];

    if (this.#selecting === 'lines') {
      start = writtenEdge(region, start, 'backward');
      end = writtenEdge(region, end, 'forward');
    }

    const range = document.createRange();
    range.setStart(start.node, start.offset);
    range.setEnd(end.node, charEnd(end.node, end.offset));

    return range;
  }

  /** The cursor's character now, placed anew where its text is gone. */
  #at(): Point | undefined {
    const region = this.#region();
    if (region === null) return undefined;
    const head = this.#head;
    if (
      head?.node.isConnected &&
      region.contains(head.node) &&
      head.offset < head.node.length
    )
      return head;
    this.cancel();
    this.#column = undefined;
    this.#head = this.#again(region) ?? lastInView(region);

    return this.#head;
  }

  #move(motion: (from: Point, region: HTMLElement) => Point | undefined): void {
    const region = this.#region();
    const from = this.#at();
    if (region === null || from === undefined) return;
    this.#drawn = false;
    this.#column = undefined;
    this.#head = motion(from, region) ?? from;
    this.#reveal();
  }

  /** Puts the page's selection from the anchor to the cursor, both inside; none in normal mode. */
  #select(): void {
    const selection = getSelection();
    const region = this.#region();
    const head = this.#head;
    const anchor = this.#anchor;
    CSS.highlights.delete(VISUAL);

    // A selection set in a document would give it the keyboard: there the selection is only painted.
    if (region?.isContentEditable === true) {
      const range = this.#range();
      if (range !== undefined) CSS.highlights.set(VISUAL, new Highlight(range));

      return;
    }

    if (
      selection === null ||
      region === null ||
      head === undefined ||
      this.#drawn
    )
      return;

    if (this.#selecting === undefined || anchor?.node.isConnected !== true) {
      // Its own alone: one drawn elsewhere on the page is none of the cursor's.
      if (!selection.isCollapsed && region.contains(selection.anchorNode))
        selection.removeAllRanges();

      return;
    }

    const forward = !isBefore(head, anchor);
    let [start, end] = forward ? [anchor, head] : [head, anchor];

    if (this.#selecting === 'lines') {
      start = writtenEdge(region, start, 'backward');
      end = writtenEdge(region, end, 'forward');
    }

    const after = charEnd(end.node, end.offset);
    if (forward)
      selection.setBaseAndExtent(start.node, start.offset, end.node, after);
    else selection.setBaseAndExtent(end.node, after, start.node, start.offset);
  }

  #reveal(): void {
    const region = this.#region();
    if (region === null || this.#head === undefined) return;

    // Code too wide for its box scrolls sideways in it.
    for (
      let at = this.#head.node.parentElement;
      at !== null && at !== region;
      at = at.parentElement
    ) {
      if (
        at.scrollWidth <= at.clientWidth + 1 ||
        !/auto|scroll/.test(getComputedStyle(at).overflowX)
      )
        continue;
      const box = boxOf(this.#head);
      const view = at.getBoundingClientRect();
      if (box !== undefined && box.left < view.left + 8)
        at.scrollLeft += box.left - view.left - 40;
      else if (box !== undefined && box.right > view.right - 8)
        at.scrollLeft += box.right - view.right + 40;
      break;
    }

    const scroller = this.#scroller(region);
    const box = boxOf(this.#head);
    if (box === undefined) return;
    const view = scroller.getBoundingClientRect();
    const above = box.top - (view.top + MARGIN);
    const below = box.bottom - (view.bottom - MARGIN);
    if (above < 0) scroller.scrollBy({top: above, behavior: 'instant'});
    else if (below > 0) scroller.scrollBy({top: below, behavior: 'instant'});
  }
}

const placeOf = (selection: Selection) => [
  selection.anchorNode,
  selection.anchorOffset,
  selection.focusNode,
  selection.focusOffset,
];

// The text a reader sees, as its characters.

/** Whether the cursor may stand in `text`: drawn, and neither a time, a label the page keeps from selections, nor hidden. */
function readable(text: Text): boolean {
  const parent = text.parentElement;
  if (
    parent === null ||
    !/\S/.test(text.data) ||
    parent.closest('time, [aria-hidden=true]') !== null
  )
    return false;
  // What a closed `<details>` holds has boxes and styles as if it showed, and a message's footer is there at no
  // opacity until the pointer comes.
  if (!parent.checkVisibility({opacityProperty: true})) return false;
  if (unseen(parent)) return false;
  if (parent.closest('button') !== null) return shown(parent);

  return shown(parent) && getComputedStyle(parent).webkitUserSelect !== 'none';
}

/** Whether `element` hides its words from sight alone, for a screen reader or a copy: clipped away, or a pixel wide. */
function unseen(element: Element): boolean {
  const {clipPath, overflowX} = getComputedStyle(element);
  const box = element.getBoundingClientRect();

  return (
    clipPath.startsWith('inset(50%') ||
    (overflowX !== 'visible' && (box.width <= 1.5 || box.height <= 1.5))
  );
}

/** Whether a blank text is part of a line: the spaces and line breaks between highlighted words of code. */
function blankInLine(text: Text): boolean {
  return (
    !/\S/.test(text.data) &&
    text.data !== '' &&
    text.parentElement?.closest('pre') != null
  );
}

function* textsFrom(
  region: HTMLElement,
  node: Node,
  way: Way,
): Generator<Text> {
  const walker = document.createTreeWalker(region, NodeFilter.SHOW_TEXT);
  walker.currentNode = node;
  const step = () =>
    way === 'forward' ? walker.nextNode() : walker.previousNode();

  for (let next = step(); next !== null; next = step())
    if (next instanceof Text && (readable(next) || blankInLine(next)))
      yield next;
}

/** The first text of `region`, or its last. */
export function textsOf(region: HTMLElement, way: Way): Generator<Text> {
  if (way === 'forward') return textsFrom(region, region, way);
  const end = document.createTreeWalker(region, NodeFilter.SHOW_ALL);
  while (end.lastChild() !== null);
  const last = end.currentNode;

  return (function* () {
    if (last instanceof Text && readable(last)) yield last;
    yield* textsFrom(region, last, way);
  })();
}

/** The paragraph `node` is drawn in; a file's chip is a word of its line, whatever boxes it is made of. */
export function blockOf(node: Node): Element | null {
  const inner = node.parentElement;
  const chip = inner?.closest('button') ?? null;
  let at =
    chip !== null && getComputedStyle(chip).display.startsWith('inline')
      ? chip
      : inner;

  while (at !== null && getComputedStyle(at).display.startsWith('inline'))
    at = at.parentElement;

  return at;
}

/** The next character drawn after (or before) `from`; `breaks` where a line break or a paragraph's end lies between. */
function nextChar(
  region: HTMLElement,
  from: Point,
  way: Way,
): {readonly point: Point; readonly breaks: boolean} | undefined {
  const sign = way === 'forward' ? 1 : -1;
  let breaks = from.node.data[from.offset] === '\n';

  const inText = (node: Text, start: number): Point | undefined => {
    for (
      let offset = start;
      offset >= 0 && offset < node.length;
      offset += sign
    ) {
      if (node.data[offset] === '\n')
        breaks ||=
          node.parentElement?.closest('pre') != null || preserves(node);
      else if (startsChar(node, offset) && boxOf({node, offset}) !== undefined)
        return {node, offset};
    }

    return undefined;
  };

  const here = inText(from.node, from.offset + sign);
  if (here !== undefined) return {point: here, breaks};
  const block = blockOf(from.node);

  for (const node of textsFrom(region, from.node, way)) {
    const point = inText(node, way === 'forward' ? 0 : node.length - 1);
    if (point !== undefined)
      return {point, breaks: breaks || blockOf(node) !== block};
  }

  return undefined;
}

const preserves = (node: Text): boolean =>
  node.parentElement !== null &&
  getComputedStyle(node.parentElement).whiteSpace.startsWith('pre');

/** The first (or, `backward`, last) character drawn in `root`. */
function edgeChar(root: HTMLElement, way: Way): Point | undefined {
  for (const node of textsOf(root, way)) {
    if (!/\S/.test(node.data)) continue;
    const from =
      way === 'forward'
        ? node.data.search(/\S/)
        : node.data.trimEnd().length - 1;

    if (boxOf({node, offset: from}) !== undefined) return {node, offset: from};
  }

  return undefined;
}

/** The end of the word `way` from `from`, past the spaces before it: Vim's `e` and `b`. */
function wordEdge(region: HTMLElement, from: Point, way: Way): Point {
  let next = nextChar(region, from, way);
  while (next !== undefined && kindOf(next.point) === 'space')
    next = nextChar(region, next.point, way);
  if (next === undefined) return from;
  let at = next.point;
  const kind = kindOf(at);

  for (
    let on = nextChar(region, at, way);
    on !== undefined;
    on = nextChar(region, at, way)
  ) {
    if (on.breaks || kindOf(on.point) !== kind) break;
    at = on.point;
  }

  return at;
}

/** The end of the line as written: its paragraph's however often it wraps, or in code the line break's. */
function writtenEdge(region: HTMLElement, from: Point, way: Way): Point {
  let at = from;
  for (
    let next = nextChar(region, at, way);
    next !== undefined && !next.breaks;
    next = nextChar(region, at, way)
  )
    at = next.point;

  return at;
}

/** The character drawn at or right after a place of the selection. */
function drawnNear(
  region: HTMLElement,
  node: Node,
  offset: number,
): Point | undefined {
  if (!(node instanceof Text)) {
    const child = node.childNodes[offset] ?? node;

    return child instanceof HTMLElement
      ? edgeChar(child, 'forward')
      : undefined;
  }

  const point = {node, offset: Math.min(offset, node.length - 1)};

  return boxOf(point) !== undefined && readable(node)
    ? point
    : nextChar(region, point, 'forward')?.point;
}

/** The last character drawn before a place of the selection. */
function drawnBefore(
  region: HTMLElement,
  node: Node,
  offset: number,
): Point | undefined {
  if (!(node instanceof Text)) {
    const child = node.childNodes[offset - 1];
    if (child instanceof HTMLElement) return edgeChar(child, 'backward');
    const after = drawnNear(region, node, offset);

    return after === undefined
      ? undefined
      : nextChar(region, after, 'backward')?.point;
  }

  for (let at = offset - 1; at >= 0; at--)
    if (
      startsChar(node, at) &&
      boxOf({node, offset: at}) !== undefined &&
      readable(node)
    )
      return {node, offset: at};

  return nextChar(region, {node, offset: 0}, 'backward')?.point;
}

// Where it is drawn.

function charRange({node, offset}: Point): Range {
  const range = document.createRange();
  range.setStart(node, offset);
  range.setEnd(node, charEnd(node, offset));

  return range;
}

const CHARACTERS = new Intl.Segmenter(undefined, {granularity: 'grapheme'});
/** The longest character looked at, in code units: a family emoji. */
const LONGEST = 16;

/** Where the character at `offset` ends: an emoji or an accented letter takes several places of the text. */
function charEnd(node: Text, offset: number): number {
  if (
    !joins(node.data.charCodeAt(offset + 1)) &&
    !joins(node.data.charCodeAt(offset))
  )
    return offset + 1;
  const [first] = CHARACTERS.segment(node.data.slice(offset, offset + LONGEST));

  return offset + (first?.segment.length ?? 1);
}

/** Whether a character may start at `offset`, rather than go on there. */
function startsChar(node: Text, offset: number): boolean {
  if (!joins(node.data.charCodeAt(offset))) return true;
  const from = Math.max(0, offset - LONGEST);
  for (const {index} of CHARACTERS.segment(
    node.data.slice(from, offset + LONGEST),
  ))
    if (from + index >= offset) return from + index === offset;

  return false;
}

/** Whether `code` may be part of a longer character: past Latin, Greek and Cyrillic letters. */
const joins = (code: number): boolean =>
  code >= 0x300 && !(code >= 0x370 && code < 0x483);

/** The box of the character at `point`; `undefined` for one that isn't drawn (a collapsed space, a zero-width mark). */
function boxOf(point: Point): DOMRect | undefined {
  const boxes = charRange(point).getClientRects();
  for (const box of boxes) if (box.width > 0.5 && box.height > 0) return box;

  return undefined;
}

type Box = Pick<DOMRect, 'top' | 'bottom' | 'left' | 'right'>;
const middle = (box: Box): number => (box.top + box.bottom) / 2;
const sameLine = (a: Box, b: Box): boolean =>
  (middle(b) > a.top && middle(b) < a.bottom) ||
  (middle(a) > b.top && middle(a) < b.bottom);

/** The character at `column` of the nearest line drawn beyond `box`, `way` from `from`. */
function lineBeyond(
  region: HTMLElement,
  from: Point,
  box: Box,
  way: Way,
  column: number,
): Point | undefined {
  const forward = way === 'forward';
  const beyond = (each: Box) =>
    forward ? middle(each) > box.bottom : middle(each) < box.top;

  const nearer = (a: Box, b: Box) =>
    forward ? middle(a) < middle(b) : middle(a) > middle(b);

  const found: {readonly node: Text; readonly box: DOMRect}[] = [];
  let nearest: DOMRect | undefined;

  const look = (node: Text): boolean => {
    const range = document.createRange();
    range.selectNodeContents(node);
    let past = nearest !== undefined;

    for (const each of range.getClientRects()) {
      if (each.width <= 0.5 || each.height === 0) continue;
      if (
        nearest === undefined ||
        Math.abs(middle(each) - middle(nearest)) < BESIDE
      )
        past = false;
      if (!beyond(each)) continue;
      found.push({node, box: each});
      if (nearest === undefined || nearer(each, nearest)) nearest = each;
    }

    return past;
  };

  look(from.node);
  for (const node of textsFrom(region, from.node, way)) if (look(node)) break;
  const line = nearest;
  if (line === undefined) return undefined;
  const away = (each: Box) =>
    Math.max(0, each.left - column, column - each.right);

  const beside = found
    .filter(each => sameLine(line, each.box))
    .sort((a, b) => away(a.box) - away(b.box));

  for (const {node, box: at} of beside) {
    const point = charIn(node, at, column);
    if (point !== undefined) return point;
  }

  return undefined;
}

/** The character of `node` nearest `column` on the line `line` is drawn on. */
function charIn(node: Text, line: Box, column: number): Point | undefined {
  // The first character on the line or after it, by halves: a file's text may be one node of many lines.
  let low = 0;
  let high = node.length;

  while (low < high) {
    const half = (low + high) >> 1;
    let at = half;
    let box = boxOf({node, offset: at});
    while (box === undefined && ++at < high) box = boxOf({node, offset: at});
    if (box === undefined || middle(box) >= line.top) high = half;
    else low = at + 1;
  }

  let best: Point | undefined;

  for (let offset = low; offset < node.length; offset++) {
    const box = startsChar(node, offset) ? boxOf({node, offset}) : undefined;
    if (box === undefined) continue;
    if (middle(box) > line.bottom) break;
    if (best !== undefined && box.left > column + 1) break;
    best = {node, offset};
  }

  return best;
}

function kindOf({node, offset}: Point): 'space' | 'word' | 'mark' {
  const character = node.data[offset] ?? ' ';

  return /\s/.test(character)
    ? 'space'
    : /[\p{L}\p{N}_]/u.test(character)
      ? 'word'
      : 'mark';
}

export function isBefore(a: Point, b: Point): boolean {
  if (a.node === b.node) return a.offset < b.offset;

  return (
    (a.node.compareDocumentPosition(b.node) &
      Node.DOCUMENT_POSITION_FOLLOWING) !==
    0
  );
}

/** The start of the last text in view: where reading is when the cursor first shows. */
function lastInView(region: HTMLElement): Point | undefined {
  const view = (scrollerOf(region) ?? region).getBoundingClientRect();

  for (const node of textsOf(region, 'backward')) {
    const offset = node.data.search(/\S/);
    const box = offset === -1 ? undefined : boxOf({node, offset});
    if (box !== undefined && box.top >= view.top && box.bottom <= view.bottom)
      return {node, offset};
  }

  return edgeChar(region, 'backward');
}

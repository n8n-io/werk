// The cursor in a code file. Werk shows code in Monaco, which draws only the lines in view and gives a mod no way to
// its model: the cursor is a line number and a column, read from the drawn lines, and moving past them scrolls the
// editor with wheel events. The whole text, for searching, copying and plugins, comes from Monaco's own Copy (`#read`);
// should that fail, lines seen are kept, and read by scrolling.

import {toClipboard} from './clipboard.ts';
import {type At, columnIn, type Places, placesIn} from './file.ts';
import {folded} from './search.ts';

type Way = 'forward' | 'backward';
export type Selecting = 'chars' | 'lines';

const VISUAL = 'werk-vim-visual';
/** Lines kept in view above and below the cursor. */
const MARGIN = 3;
/** Lines asked for at once while a file is read. */
const READ_AHEAD = 25;
/** Frames given to the editor to get somewhere before giving up. */
const TRIES = 400;

const frame = () =>
  new Promise<void>(resolve => requestAnimationFrame(() => resolve()));

/** One line of the page. A long line of the file is several. */
interface Row {
  readonly element: HTMLElement;
  /** Where in the file's line it begins, and how much is drawn before that to indent it. */
  readonly from: number;
  readonly indent: number;
  readonly length: number;
}

interface Line {
  readonly line: number;
  readonly text: string;
  /** Its first row. */
  readonly element: HTMLElement;
  readonly rows: readonly Row[];
}

/** The file as a plugin has it (README.md, "Plugins"), and the selection in it that Vim knows of. */
interface Lent {
  readonly field: HTMLTextAreaElement;
  readonly places: Places;
  known: string;
}

const selectionOf = (field: HTMLTextAreaElement) =>
  `${field.selectionStart} ${field.selectionEnd} ${field.selectionDirection}`;

const kindOf = (char: string) =>
  /\s/.test(char) ? 'space' : /[\p{L}\p{N}_]/u.test(char) ? 'word' : 'mark';

/** `line` with one more row, drawn as `text`. */
function wrapped(line: Line, element: HTMLElement, text: string): Line {
  const own = text.trimStart();
  const row = {
    element,
    from: line.text.length,
    indent: text.length - own.length,
    length: own.length,
  };

  return {...line, text: line.text + own, rows: [...line.rows, row]};
}

const rowAt = ({rows}: Line, col: number): Row | undefined =>
  rows.find(row => col >= row.from && col < row.from + row.length) ??
  // An empty line.
  rows.find(row => row.length === 0);

/** From the first of two places to the last, both inside; in whole lines, up to the last's line break. */
const rangeOf = (
  places: Places,
  [from, to]: readonly [At, At],
  whole: boolean,
): [number, number] =>
  whole
    ? [
        places.offsetOf({line: from.line, col: 0}),
        places.offsetOf({line: to.line, col: Infinity}),
      ]
    : places.rangeOf(from, to);

export class CodeCursor {
  #root: HTMLElement | undefined;
  #head: At = {line: 1, col: 0};
  #anchor: At | undefined;
  #selecting: Selecting | undefined;
  #column = 0;
  #seen = new Map<number, string>();
  #block: HTMLElement | undefined;
  #following: Promise<void> | undefined;
  /** Goes up with each move, so that reading the file for a search or a copy gives way to it. */
  #moves = 0;
  /** A line known to be in the file: the way there needs no looking out for its end. */
  #sure = 0;
  #lent: Lent | undefined;
  /** The first and the last line drawn when that was last known. */
  #near: readonly number[] = [];
  /** Whether the editor shows line numbers, seen once it did. */
  #numbered = false;
  #observer: MutationObserver | undefined;
  readonly #host: () => HTMLElement;
  /** Set for good once the mod stops: a scroll under way must draw nothing more. */
  #gone = false;

  constructor(host: () => HTMLElement) {
    this.#host = host;
  }

  get selecting(): Selecting | undefined {
    return this.#selecting;
  }

  /** Takes the editor `root` as the one the keys move in. */
  at(root: HTMLElement): this {
    if (root === this.#root) return this;
    this.hide();
    this.cancel();
    this.#root = root;
    this.#seen.clear();
    this.#sure = 0;
    this.#near = [];
    this.#numbered = false;
    this.#lent = undefined;
    const first = this.#lines()[0]?.line ?? 1;
    this.#head = {line: first, col: 0};
    this.#column = 0;

    return this;
  }

  /** The drawn lines, top to bottom, with their numbers. */
  #lines(): Line[] {
    const root = this.#root;
    if (root === undefined) return [];
    const numbers = new Map<number, number>();

    for (const row of root.querySelectorAll<HTMLElement>(
      '.margin-view-overlays > div',
    )) {
      const number = Number.parseInt(row.textContent ?? '', 10);
      if (number > 0) numbers.set(Number.parseFloat(row.style.top), number);
    }

    const rows = [...root.querySelectorAll<HTMLElement>('.view-line')]
      .map(element => ({element, top: Number.parseFloat(element.style.top)}))
      .sort((a, b) => a.top - b.top);

    const height = rows[0]?.element.offsetHeight || 20;
    this.#numbered ||= numbers.size > 0;
    const known = rows.find(each => numbers.has(each.top));
    const base = known
      ? (numbers.get(known.top) ?? 1) - Math.round(known.top / height)
      : 1;

    // A wrapped line is several rows, only the first with a number. Those after it are drawn indented.
    const lines: Line[] = [];
    let orphans: {element: HTMLElement; text: string}[] = [];

    for (const {element, top} of rows) {
      const line = numbers.get(top) ?? base + Math.round(top / height);
      const text = (element.textContent ?? '').replaceAll('\u00a0', ' ');
      const last = lines.at(-1);

      if (this.#numbered && !numbers.has(top)) {
        if (last) lines[lines.length - 1] = wrapped(last, element, text);
        else orphans.push({element, text});
        continue;
      }

      const above = this.#within([line - 1], orphans);
      if (above) lines.push(above);
      orphans = [];
      const row = {element, from: 0, indent: 0, length: text.length};
      lines.push({line, text, element, rows: [row]});
    }

    // A line taller than the view: nothing says which, but it was in view before.
    const alone =
      lines.length > 0 ? undefined : this.#within(this.#near, orphans);

    if (alone) lines.push(alone);
    const [first, last] = [lines[0], lines.at(-1)];
    if (first && last) this.#near = [first.line, last.line];

    for (const each of lines) {
      // The last may go on below the view.
      const cut =
        each === lines.at(-1) &&
        this.#seen.get(each.line)?.startsWith(each.text) === true;

      if (!cut) this.#seen.set(each.line, each.text);
    }

    return lines;
  }

  /** Rows without the first of their line, as a part of that one of `lines` which has their text. */
  #within(
    lines: readonly number[],
    rows: readonly {element: HTMLElement; text: string}[],
  ): Line | undefined {
    const [first] = rows;
    const text = rows.map(each => each.text.trimStart()).join('');
    if (first === undefined || text === '') return undefined;

    for (const line of lines) {
      const whole = this.#seen.get(line) ?? '';
      const from = whole.lastIndexOf(text);
      if (from === -1) continue;
      const before = whole.slice(0, from);
      const none = {line, text: before, element: first.element, rows: []};

      return rows.reduce<Line>(
        (to, each) => wrapped(to, each.element, each.text),
        none,
      );
    }

    return undefined;
  }

  #box(): DOMRect | undefined {
    return this.#root
      ?.querySelector('.monaco-scrollable-element')
      ?.getBoundingClientRect();
  }

  /** What is drawn of a line from `from` up to `to`, a range for each row. */
  #ranges({rows}: Line, from: number, to: number): Range[] {
    return rows.flatMap(row => {
      const start = Math.max(from - row.from, 0);
      const end = Math.min(to - row.from, row.length);

      return start < end
        ? (this.#range(row.element, row.indent + start, row.indent + end) ?? [])
        : [];
    });
  }

  #range(element: HTMLElement, col: number, to: number): Range | undefined {
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    const range = document.createRange();
    let seen = 0;
    let started = false;

    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const length = (node as Text).length;

      if (!started && col < seen + length) {
        range.setStart(node, col - seen);
        started = true;
      }

      if (started && to <= seen + length) {
        range.setEnd(node, to - seen);

        return range;
      }

      if (started) range.setEnd(node, length);
      seen += length;
    }

    return started ? range : undefined;
  }

  show(): void {
    if (this.#gone || this.#root?.isConnected !== true) return this.hide();

    if (this.#observer === undefined) {
      this.#observer = new MutationObserver(() => this.#draw());
      this.#observer.observe(
        this.#root.querySelector('.monaco-scrollable-element') ?? this.#root,
        {
          childList: true,
          subtree: true,
          attributes: true,
          attributeFilter: ['style'],
        },
      );
    }

    this.#draw();
  }

  hide(): void {
    this.#observer?.disconnect();
    this.#observer = undefined;
    this.#block?.remove();
    this.#block = undefined;
    CSS.highlights.delete(VISUAL);
  }

  /** Presses the editor where the cursor is, which puts its caret there. False when the cursor is out of view. */
  press(): boolean {
    const block = this.#block;
    if (block === undefined || block.hidden) return false;
    const box = block.getBoundingClientRect();
    const init = {
      bubbles: true,
      cancelable: true,
      composed: true,
      clientX: box.left + 1,
      clientY: box.top + box.height / 2,
      detail: 1,
      pointerId: 1,
      pointerType: 'mouse',
      isPrimary: true,
    };

    const target = document.elementFromPoint(init.clientX, init.clientY);
    if (target === null || !this.#root?.contains(target)) return false;
    target.dispatchEvent(
      new PointerEvent('pointerdown', {...init, buttons: 1}),
    );

    target.dispatchEvent(new MouseEvent('mousedown', {...init, buttons: 1}));
    target.dispatchEvent(new PointerEvent('pointerup', init));
    target.dispatchEvent(new MouseEvent('mouseup', init));

    return this.#root.contains(document.activeElement);
  }

  dispose(): void {
    this.#gone = true;
    this.cancel();
    this.hide();
  }

  #draw(): void {
    if (this.#gone) return;
    const lines = this.#lines();
    const view = this.#box();
    const at = lines.find(each => each.line === this.#head.line);
    let block = this.#block;

    if (block === undefined) {
      block = this.#block = document.createElement('div');
      block.className = 'vim-mod-block vim-mod-code';
    }

    if (!block.isConnected) this.#host().append(block);
    block.hidden = true;

    if (at !== undefined && view !== undefined) {
      const text = this.#seen.get(at.line) ?? at.text;
      const col = Math.min(this.#head.col, Math.max(0, text.length - 1));
      const row = rowAt(at, col);
      const [range] = this.#ranges(at, col, col + 1);
      const box = range?.getBoundingClientRect();
      const line = (row ?? at).element.getBoundingClientRect();
      const [left, width] = box?.width ? [box.left, box.width] : [line.left, 8];

      if (row && line.top >= view.top - 1 && line.bottom <= view.bottom + 1) {
        block.hidden = false;
        Object.assign(block.style, {
          left: `${left}px`,
          top: `${line.top}px`,
          width: `${width}px`,
          height: `${line.height}px`,
        });
      }
    }

    this.#paint(lines);
  }

  #ends(): [At, At] | undefined {
    const anchor = this.#anchor;
    if (anchor === undefined || this.#selecting === undefined) return undefined;
    const head = this.#head;
    const forward =
      head.line > anchor.line ||
      (head.line === anchor.line && head.col >= anchor.col);

    return forward ? [anchor, head] : [head, anchor];
  }

  #drawnAt(at: At): At {
    return this.#seen.has(at.line) ? columnIn(at, this.#seen.get(at.line)) : at;
  }

  #paint(lines: readonly Line[]): void {
    const ends = this.#ends();
    if (ends === undefined) return void CSS.highlights.delete(VISUAL);
    const [from, to] = ends.map(at => this.#drawnAt(at)) as [At, At];
    const whole = this.#selecting === 'lines';
    const ranges = lines.flatMap(each => {
      if (each.line < from.line || each.line > to.line) return [];
      const start = !whole && each.line === from.line ? from.col : 0;
      const end =
        !whole && each.line === to.line ? to.col + 1 : each.text.length;

      return this.#ranges(each, start, end);
    });

    CSS.highlights.set(VISUAL, new Highlight(...ranges));
  }

  /** Scrolls the editor `pixels` down, as a wheel does: Monaco reads the legacy `wheelDeltaY`. */
  #wheel(pixels: number): void {
    const init: WheelEventInit & {wheelDeltaY: number} = {
      deltaY: pixels,
      wheelDeltaY: -pixels * 2.4,
      bubbles: true,
      cancelable: true,
    };

    this.#root
      ?.querySelector('.monaco-scrollable-element')
      ?.dispatchEvent(new WheelEvent('wheel', init));
  }

  /** Scrolls until the line `target` gives is drawn well inside the view, or the file has no more. */
  async #reveal(target: () => number): Promise<void> {
    let stuck = 0;
    let before: number | undefined;
    let way = 0;

    for (let tries = 0; tries < TRIES; tries++) {
      const view = this.#box();
      if (view === undefined || this.#gone || !this.#root?.isConnected) return;
      const line = target();
      if (line < 1) return;
      const sure = line <= this.#sure;
      const inside = this.#lines().flatMap(each => {
        const box = each.rows
          .map(({element}) => element.getBoundingClientRect())
          .find(
            ({top, bottom}) => top >= view.top - 1 && bottom <= view.bottom + 1,
          );

        return box ? [{line: each.line, element: each.element, box}] : [];
      });

      const [first, last] = [inside[0]?.line ?? 1, inside.at(-1)?.line ?? 1];
      const height = inside[0]?.element.offsetHeight || 20;
      const at = inside.find(each => each.line === line);
      let by = 0;

      // Nothing but the middle of a line: on, the way it was going.
      if (inside.length === 0)
        by = way || (line > (this.#near[0] ?? Infinity) ? 1 : -1);
      else if (line < first) by = line - first - MARGIN;
      else if (line > last) by = line - last + MARGIN;
      else if (at) {
        const above = Math.floor((at.box.top - view.top) / height);
        const below = Math.floor((view.bottom - at.box.bottom) / height);
        if (above < MARGIN && first > 1) by = above - MARGIN;
        else if (below < MARGIN) by = MARGIN - below;
      }

      // Room left under the last line is the file's end: Monaco would scroll on into nothing.
      const tail = this.#lines()
        .at(-1)
        ?.rows.at(-1)
        ?.element.getBoundingClientRect();

      if (by > 0 && tail !== undefined && tail.bottom < view.bottom - height)
        return;
      // Upward the editor stops at the first line by itself, so only the way down is taken in steps.
      if (!sure) by = Math.min(Math.max(1, inside.length - MARGIN), by);
      // Among long lines there may be no room for the margin on both sides.
      if (by * way < 0 && at) return;
      way = Math.sign(by);
      if (inside.length === 0) by *= Math.floor(view.height / height) - MARGIN;
      const top = this.#top();
      stuck = top === before ? stuck + 1 : 0;
      if (by === 0 || stuck > 2) return;
      before = top;
      this.#wheel(by * height);
      await frame();
      if (this.#top() === top) await frame();
    }
  }

  /** Of a line that wraps, brings the row the cursor is on into view. */
  async #revealRow(): Promise<void> {
    for (let tries = 0; tries < 20; tries++) {
      const by = this.#beyond();
      if (!by || this.#gone) return;
      const top = this.#top();
      this.#wheel(by);
      await frame();
      if (this.#top() === top) await frame();
      if (this.#top() === top) return;
    }
  }

  /** How far out of view the cursor's row is, in px; `undefined` when none of its line is drawn. */
  #beyond(): number | undefined {
    const view = this.#box();
    const line = this.#lines().find(each => each.line === this.#head.line);
    if (view === undefined || line === undefined) return undefined;
    const col = this.#col();
    const row = rowAt(line, col);
    const [first, last] = [line.rows[0], line.rows.at(-1)];

    if (row) {
      const {top, bottom, height} = row.element.getBoundingClientRect();
      if (top < view.top - 1) return top - view.top - height;

      return bottom > view.bottom + 1 ? bottom - view.bottom + height : 0;
    }

    if (first === undefined || last === undefined) return undefined;
    // The row isn't drawn: about as many rows away as its text is.
    const up = col < first.from;
    const away = up ? first.from - col : col + 1 - last.from - last.length;
    const {top, bottom, height} = (
      up ? first : last
    ).element.getBoundingClientRect();

    const rows = Math.ceil(
      away / Math.max(1, ...line.rows.map(each => each.length)),
    );

    return up
      ? top - view.top - rows * height
      : bottom - view.bottom + rows * height;
  }

  /** Where the file's beginning is, in px: it changes as the editor has scrolled. */
  #top(): number | undefined {
    return this.#root?.querySelector('.lines-content')?.getBoundingClientRect()
      .top;
  }

  async #go(line: number, col: number): Promise<void> {
    this.#moves++;
    // Below what was seen may be the file's end: a copy right after this must not find the cursor past it.
    if (line > this.#head.line && !this.#seen.has(line))
      line = Math.min(line, this.#readLines()?.lines.length ?? line);
    this.#head = {line: Math.max(1, line), col: Math.max(0, col)};
    this.#draw();
    await (this.#following ??= this.#follow());
  }

  /** One scroll at a time, after the cursor wherever it goes meanwhile: `40j` is 40 moves in one press. */
  async #follow(): Promise<void> {
    await Promise.resolve();
    let to: At;

    do {
      to = this.#head;
      const long =
        (this.#lines().find(each => each.line === to.line)?.rows.length ?? 1) >
        1;

      // On another row of a line that is taller than the view, going to its start would only be a way back.
      if (!long || this.#beyond() !== 0)
        await this.#reveal(() => this.#head.line);
      await this.#revealRow();
    } while (to !== this.#head && !this.#gone);

    this.#following = undefined;
    this.#sure = 0;
    const lines = this.#lines();
    const last = lines.at(-1)?.line;
    if (last !== undefined && this.#head.line > last)
      this.#head = {...this.#head, line: last};
    this.#draw();
  }

  /**
   * The file as it is in the editor, edits included; `undefined` when the editor doesn't say. Its own keys select all
   * of it and put the selection back, and its own Copy writes into data made here: the clipboard isn't touched, and
   * nothing of this is drawn, as it's over before the page is. With all of it selected already there is nothing to put
   * back: the editor's undo would take back what the user selected before.
   */
  #read(): string | undefined {
    const input = this.#root?.querySelector<HTMLElement>(
      'textarea, .native-edit-context',
    );

    const back = document.activeElement;
    if (input == null || this.#gone) return undefined;
    const mac = /Mac/.test(navigator.platform);
    const event = {bubbles: true, cancelable: true, composed: true};
    const press = (key: string) =>
      !input.dispatchEvent(
        new KeyboardEvent('keydown', {
          ...event,
          key,
          code: `Key${key.toUpperCase()}`,
          keyCode: key.toUpperCase().charCodeAt(0),
          metaKey: mac,
          ctrlKey: !mac,
        } as KeyboardEventInit),
      );

    const copy = () => {
      const clipboardData = new DataTransfer();
      input.dispatchEvent(
        new ClipboardEvent('copy', {...event, clipboardData}),
      );

      return {
        text: clipboardData.getData('text/plain'),
        // With nothing selected the editor copies the caret's line, and says so.
        line: /"isFromEmptySelection":(true|false)/.exec(
          clipboardData.getData('vscode-editor-data'),
        )?.[1],
      };
    };

    input.focus({preventScroll: true});

    try {
      const before = copy();
      if (!press('a')) return undefined;
      const all = copy();
      const had =
        all.line !== undefined &&
        all.line === before.line &&
        all.text === before.text;

      if (!had) press('u');
      const text = all.text.replace(/\r\n?/g, '\n');

      return this.#shows(text) ? text : undefined;
    } finally {
      if (back !== input) {
        input.blur();
        if (back instanceof HTMLElement) back.focus({preventScroll: true});
      }
    }
  }

  /** Whether `text` is this file, and not a part of it: the lines drawn, or their beginnings, are where they are in it. */
  #shows(text: string): boolean {
    const bare = (line = '') => line.replaceAll(/\s/g, '');
    const lines = text.split('\n');
    const seen = this.#lines().filter(({text: own}) => bare(own) !== '');

    return (
      seen.length === 0 ||
      seen.some(each => bare(lines[each.line - 1]).startsWith(bare(each.text)))
    );
  }

  /** `#read`, with every line known from it. */
  #readLines(): (Places & {text: string}) | undefined {
    const text = this.#read();
    if (text === undefined) return undefined;
    const places = placesIn(text);
    this.#seen = new Map(places.lines.map((line, at) => [at + 1, line]));

    return {...places, text};
  }

  /**
   * Shows another mod the file and where the cursor is, in a text field: the page's selection can't be in lines that
   * aren't drawn. Returns what takes the field back and goes where its selection was put; `undefined`: no file to show.
   */
  lend(): (() => void) | undefined {
    const places = this.#readLines();
    if (places === undefined) return undefined;
    const field = document.createElement('textarea');
    field.hidden = true;
    field.dataset.vimFile =
      this.#root?.closest<HTMLElement>('[data-mode-id]')?.dataset.modeId ?? '';

    field.value = places.text;
    const ends = this.#ends();

    if (ends === undefined) {
      const at = places.offsetOf({line: this.#head.line, col: this.#col()});
      field.setSelectionRange(at, at);
    } else
      field.setSelectionRange(
        ...rangeOf(places, ends, this.#selecting === 'lines'),
        ends[0] === this.#head ? 'backward' : 'forward',
      );

    this.#host().append(field);
    this.#lent = {field, places, known: selectionOf(field)};

    return () => {
      field.remove();
      this.follow();
    };
  }

  /** Goes where the selection of the field lent last was put since. */
  follow(): void {
    const lent = this.#lent;
    if (lent === undefined || selectionOf(lent.field) === lent.known) return;
    const {field, places} = lent;
    const {selectionStart, selectionEnd, selectionDirection} = field;
    lent.known = selectionOf(field);
    let to = places.placeOf(selectionStart);

    if (selectionStart !== selectionEnd) {
      const last = places.placeBefore(selectionEnd);
      const back = selectionDirection === 'backward';
      this.#anchor = back ? last : to;
      this.#selecting = 'chars';
      if (!back) to = last;
    }

    this.#column = to.col;
    this.#sure = places.lines.length;
    void this.#go(to.line, to.col);
  }

  #text(line: number): string {
    const last = this.#lines().at(-1);
    const end = last?.rows.at(-1)?.element.getBoundingClientRect().bottom ?? 0;
    // Its end is below the view.
    if (last?.line === line && end > (this.#box()?.bottom ?? 0) - 1)
      this.#readLines();

    return this.#seen.get(line) ?? '';
  }

  #col(): number {
    return Math.min(
      this.#head.col,
      Math.max(0, this.#text(this.#head.line).length - 1),
    );
  }

  chars(way: Way): void {
    this.#column = Math.max(0, this.#col() + (way === 'forward' ? 1 : -1));
    const most = Math.max(0, this.#text(this.#head.line).length - 1);
    this.#column = Math.min(this.#column, most);
    void this.#go(this.#head.line, this.#column);
  }

  line(way: Way): void {
    void this.#go(this.#head.line + (way === 'forward' ? 1 : -1), this.#column);
  }

  lineEdge(way: Way): void {
    const end = Math.max(0, this.#text(this.#head.line).length - 1);
    this.#column = way === 'forward' ? Number.MAX_SAFE_INTEGER : 0;
    void this.#go(this.#head.line, way === 'forward' ? end : 0);
  }

  /** `w`, `b`, `e`: over the drawn lines, a line's end being a space. */
  #word(motion: 'w' | 'b' | 'e'): void {
    this.#lines();
    const step = motion === 'b' ? -1 : 1;
    let {line} = this.#head;
    let col = this.#col();

    const next = (): boolean => {
      const text = this.#seen.get(line) ?? '';

      if (step > 0 && col < text.length - 1) col++;
      else if (step < 0 && col > 0) col--;
      else {
        const other = this.#seen.get(line + step);
        if (other === undefined) return false;
        line += step;
        col = step > 0 ? 0 : Math.max(0, other.length - 1);
      }

      return true;
    };

    const kind = () => kindOf((this.#seen.get(line) ?? '')[col] ?? ' ');

    if (motion === 'w') {
      const from = kind();
      const start = line;

      while (next())
        if (kind() !== 'space' && (kind() !== from || line !== start)) break;
        else if (kind() === 'space') {
          while (next() && kind() === 'space');
          break;
        }
    } else {
      while (next() && kind() === 'space');
      const word = kind();

      for (;;) {
        const [atLine, atCol] = [line, col];
        if (!next()) break;

        if (kind() !== word || line !== atLine) {
          [line, col] = [atLine, atCol];
          break;
        }
      }
    }

    this.#column = col;
    void this.#go(line, col);
  }

  wordNext(): void {
    this.#word('w');
  }

  wordBack(): void {
    this.#word('b');
  }

  wordEnd(): void {
    this.#word('e');
  }

  /** `( )` and `{ }`: to the next or previous empty line. */
  part(way: Way): void {
    const step = way === 'forward' ? 1 : -1;
    this.#lines();
    let line = this.#head.line;

    for (let next = line + step; this.#seen.has(next); next += step) {
      line = next;
      if (this.#seen.get(next)?.trim() === '') break;
    }

    void this.#go(line, 0);
  }

  /** Goes there at once; where the editor doesn't say how long the file is, once it was scrolled to its end. */
  edge(which: 'first' | 'last'): Promise<void> | undefined {
    this.#column = 0;
    if (which === 'first') return void this.#go(1, 0);
    const end = this.#readLines()?.lines.length;

    if (end !== undefined) {
      this.#sure = end;

      return void this.#go(end, 0);
    }

    return (async () => {
      this.#wheel(1e7);
      await frame();
      await frame();
      const lines = this.#lines();
      const height = lines[0]?.element.offsetHeight || 20;
      // The bottom of the file at the bottom of the view, not at its top.
      this.#wheel(-((this.#box()?.height ?? 0) - height * (MARGIN + 1)));
      await frame();
      await frame();
      await this.#go(this.#lines().at(-1)?.line ?? 1, 0);
    })();
  }

  scroll(by: (height: number) => number): void {
    const view = this.#box();
    if (view === undefined) return;
    const height = this.#lines()[0]?.element.offsetHeight || 20;
    const lines = Math.round(by(view.height) / height);
    void this.#go(this.#head.line + lines, this.#column);
  }

  select(kind: Selecting): void {
    if (this.#selecting === kind) return this.cancel();
    this.#anchor ??= {line: this.#head.line, col: this.#col()};
    this.#selecting = kind;
    this.#draw();
  }

  cancel(): void {
    this.#anchor = undefined;
    this.#selecting = undefined;
    CSS.highlights.delete(VISUAL);
  }

  swap(): void {
    const anchor = this.#anchor;
    if (anchor === undefined) return;
    this.#anchor = this.#head;
    void this.#go(anchor.line, anchor.col);
  }

  /** Reads the lines from `from` to `to` into `#seen`, scrolling through them. False when a move came between. */
  async #gather(from: number, to: number): Promise<boolean> {
    const moves = this.#moves;

    for (let line = from; line <= to; line++) {
      // A screen at a time, then the line alone if the way there didn't pass it.
      for (const ahead of [READ_AHEAD, 0]) {
        if (this.#seen.has(line)) break;
        const next = Math.min(line + ahead, to);
        await this.#reveal(() => (moves === this.#moves ? next : 0));
        if (moves !== this.#moves) return false;
        this.#lines();
      }
    }

    return true;
  }

  /** The selection, empty in normal mode and when a move came between: never a part of it. */
  async #selected(): Promise<string> {
    const ends = this.#ends();
    if (ends === undefined) return '';
    const [from, to] = ends;
    const whole = this.#selecting === 'lines';
    const back = this.#head.line;
    const file = this.#read();

    if (file !== undefined) {
      const text = file.slice(...rangeOf(placesIn(file), ends, whole));

      return whole ? `${text}\n` : text;
    }

    await this.#following;
    if (!(await this.#gather(from.line, to.line))) return '';
    await this.#reveal(() => back);
    const lines: string[] = [];
    const [first, last] = [this.#drawnAt(from), this.#drawnAt(to)];

    for (let line = from.line; line <= to.line; line++) {
      const text = this.#seen.get(line);
      // Folded away: better nothing than a copy with a hole.
      if (text === undefined) return '';
      const start = !whole && line === from.line ? first.col : 0;
      const end = !whole && line === to.line ? last.col + 1 : text.length;
      lines.push(text.slice(start, end));
    }

    return lines.join('\n') + (whole ? '\n' : '');
  }

  async copy(): Promise<boolean> {
    const text = await this.#selected();

    return text !== '' && toClipboard(text);
  }

  async copyLine(): Promise<boolean> {
    const line = this.#read()?.split('\n')[this.#head.line - 1];

    return toClipboard(`${line ?? this.#text(this.#head.line)}\n`);
  }

  text(): Promise<string> {
    return this.#selected();
  }

  /** Moves to the next place `query` is, reading the whole file the first time. A move meanwhile ends it. */
  async search(query: string, way: Way, fromHere: boolean): Promise<boolean> {
    await this.#following;
    const moves = this.#moves;
    const read = this.#readLines();
    let end = read?.lines.length ?? 0;
    if (!read) for (const line of this.#seen.keys()) end = Math.max(end, line);

    // Past the lines seen there may be more: read on until the editor has none.
    for (let tries = 0; !read && tries < TRIES; tries++) {
      await this.#reveal(() => (moves === this.#moves ? Infinity : 0));
      if (moves !== this.#moves) return true;
      this.#lines();
      let now = end;
      while (this.#seen.has(now + 1)) now++;
      if (now === end) break;
      end = now;
    }

    if (!(await this.#gather(1, end))) return true;
    const found: At[] = [];

    for (let line = 1; line <= end; line++) {
      const text = folded(this.#seen.get(line) ?? '', query);
      for (
        let col = text.indexOf(query);
        col !== -1;
        col = text.indexOf(query, col + query.length)
      )
        found.push({line, col});
    }

    const head = this.#head;
    const after = (each: At) =>
      each.line > head.line ||
      (each.line === head.line &&
        (fromHere ? each.col >= head.col : each.col > head.col));

    const before = (each: At) =>
      each.line < head.line || (each.line === head.line && each.col < head.col);

    const next =
      way === 'forward'
        ? (found.find(after) ?? found[0])
        : (found.findLast(before) ?? found.at(-1));

    if (next === undefined) {
      await this.#go(head.line, head.col);

      return false;
    }

    this.#column = next.col;
    if (read) this.#sure = end;
    await this.#go(next.line, next.col);

    return true;
  }
}

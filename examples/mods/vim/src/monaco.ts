// The cursor in a code file. Werk shows code in Monaco, which draws only the lines in view and gives a mod no way to
// its model: the cursor is a line number and a column, read from the drawn lines, and moving past them scrolls the
// editor with wheel events. Lines seen are kept, for copying and searching.

import {toClipboard} from './clipboard.ts';
import {folded} from './search.ts';

interface At {
  readonly line: number;
  readonly col: number;
}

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

interface Line {
  readonly line: number;
  readonly text: string;
  readonly element: HTMLElement;
}

const kindOf = (char: string) =>
  /\s/.test(char) ? 'space' : /[\p{L}\p{N}_]/u.test(char) ? 'word' : 'mark';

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

    const drawn = [...root.querySelectorAll<HTMLElement>('.view-line')]
      .map(element => ({element, top: Number.parseFloat(element.style.top)}))
      .sort((a, b) => a.top - b.top);

    const height = drawn[0]?.element.offsetHeight || 20;
    const known = drawn.find(each => numbers.has(each.top));
    const base = known
      ? (numbers.get(known.top) ?? 1) - Math.round(known.top / height)
      : 1;

    // A wrapped line is several drawn ones under one number: they are joined, the first standing for it.
    const lines: Line[] = [];

    for (const {element, top} of drawn) {
      const line = numbers.get(top) ?? base + Math.round(top / height);
      const text = (element.textContent ?? '').replaceAll('\u00a0', ' ');
      const last = lines.at(-1);

      if (numbers.size > 0 && !numbers.has(top) && last !== undefined) {
        lines[lines.length - 1] = {...last, text: last.text + text};
        continue;
      }

      lines.push({line, text, element});
    }

    for (const each of lines) this.#seen.set(each.line, each.text);

    return lines;
  }

  #box(): DOMRect | undefined {
    return this.#root
      ?.querySelector('.monaco-scrollable-element')
      ?.getBoundingClientRect();
  }

  /** The range of `length` characters of a drawn line from `col`. */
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
      const col = Math.min(this.#head.col, Math.max(0, at.text.length - 1));
      const range = this.#range(at.element, col, col + 1);
      const box = range?.getBoundingClientRect();
      const line = at.element.getBoundingClientRect();
      const [left, width] = box?.width ? [box.left, box.width] : [line.left, 8];

      if (line.top >= view.top - 1 && line.bottom <= view.bottom + 1) {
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

  #paint(lines: readonly Line[]): void {
    const ends = this.#ends();
    if (ends === undefined) return void CSS.highlights.delete(VISUAL);
    const [from, to] = ends;
    const whole = this.#selecting === 'lines';
    const ranges = lines.flatMap(each => {
      if (each.line < from.line || each.line > to.line) return [];
      const start = !whole && each.line === from.line ? from.col : 0;
      const end =
        !whole && each.line === to.line ? to.col + 1 : each.text.length;

      return this.#range(each.element, start, end) ?? [];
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
    let before = '';

    for (let tries = 0; tries < TRIES; tries++) {
      const view = this.#box();
      if (view === undefined || this.#gone || !this.#root?.isConnected) return;
      const line = target();
      if (line < 1) return;
      const inside = this.#lines().filter(each => {
        const box = each.element.getBoundingClientRect();

        return box.top >= view.top - 1 && box.bottom <= view.bottom + 1;
      });

      const [first, last] = [inside[0]?.line ?? 1, inside.at(-1)?.line ?? 1];
      const height = inside[0]?.element.offsetHeight || 20;
      let by = 0;
      if (line < first + (first > 1 ? MARGIN : 0)) by = line - first - MARGIN;
      else if (line > last - MARGIN) by = line - last + MARGIN;
      // Room left under the last line is the file's end: Monaco would scroll on into nothing.
      const tail = this.#lines().at(-1)?.element.getBoundingClientRect();
      if (by > 0 && tail !== undefined && tail.bottom < view.bottom - height)
        return;
      // Upward the editor stops at the first line by itself, so only the way down is taken in steps.
      by = Math.min(Math.max(1, inside.length - MARGIN), by);
      const now = `${first}:${last}`;
      stuck = now === before ? stuck + 1 : 0;
      if (by === 0 || stuck > 2) return;
      before = now;
      const top = this.#top();
      this.#wheel(by * height);
      await frame();
      if (this.#top() === top) await frame();
    }
  }

  /** Where the first drawn line stands: it changes as the editor has scrolled. */
  #top(): number | undefined {
    return this.#root?.querySelector('.view-line')?.getBoundingClientRect().top;
  }

  async #go(line: number, col: number): Promise<void> {
    this.#moves++;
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
      await this.#reveal(() => this.#head.line);
    } while (to !== this.#head && !this.#gone);

    this.#following = undefined;
    const lines = this.#lines();
    const last = lines.at(-1)?.line;
    if (last !== undefined && this.#head.line > last)
      this.#head = {...this.#head, line: last};
    this.#draw();
  }

  #text(line: number): string {
    this.#lines();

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

  edge(which: 'first' | 'last'): void {
    this.#column = 0;
    if (which === 'first') return void this.#go(1, 0);

    void (async () => {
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
    await this.#following;
    if (!(await this.#gather(from.line, to.line))) return '';
    await this.#reveal(() => back);
    const lines: string[] = [];

    for (let line = from.line; line <= to.line; line++) {
      const text = this.#seen.get(line);
      // Folded away: better nothing than a copy with a hole.
      if (text === undefined) return '';
      const start = !whole && line === from.line ? from.col : 0;
      const end = !whole && line === to.line ? to.col + 1 : text.length;
      lines.push(text.slice(start, end));
    }

    return lines.join('\n') + (whole ? '\n' : '');
  }

  async copy(): Promise<boolean> {
    const text = await this.#selected();

    return text !== '' && toClipboard(text);
  }

  async copyLine(): Promise<boolean> {
    return toClipboard(`${this.#text(this.#head.line)}\n`);
  }

  async text(): Promise<string> {
    return (await this.#selected()).trimEnd();
  }

  /** Moves to the next place `query` is, reading the whole file the first time. A move meanwhile ends it. */
  async search(query: string, way: Way, fromHere: boolean): Promise<boolean> {
    await this.#following;
    const moves = this.#moves;
    let end = 0;
    for (const line of this.#seen.keys()) end = Math.max(end, line);

    // Past the lines seen there may be more: read on until the editor has none.
    for (let tries = 0; tries < TRIES; tries++) {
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
    await this.#go(next.line, next.col);

    return true;
  }
}

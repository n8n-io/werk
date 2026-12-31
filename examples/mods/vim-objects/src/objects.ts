// The objects: each gives its ranges around the cursor, the smallest first.

import {lineAt, pairs} from './pairs.ts';
import {all, around, flat, join, whole} from './text.ts';

/** A reason to show instead of a selection. */
export class No extends Error {}

/** A paragraph: the outermost of these. */
const PARAGRAPH = 'p, ul, ol, pre, table, blockquote, h1, h2, h3, h4, h5, h6';
/** The smallest blocks of words: what sentences, quotes and brackets stay within. */
const LEAF = 'p, li, pre, td, th, h1, h2, h3, h4, h5, h6';
const HEADING = 'h1, h2, h3, h4, h5, h6';
/** One message. Werk promises no mark for this (nor `data-turn`, one exchange), so an update could break `i m`. */
const MESSAGE = '[data-quote=reply], [data-quote=message], [data-quote=bot]';
export const TEXT = '[data-nav-region=transcript], [data-pane-content]';

/** A range is null where the object has no words. */
type Ranges = Generator<Range | null>;
export type Objects = (at: Node, outer: boolean, cursor: Range) => Ranges;

/** Several in a row: the one the cursor is in, then with the next one, and so on. */
function* row<T extends Node | Range>(
  items: T[],
  index: number,
  rangeOf: (item: T) => Range | null,
): Generator<Range> {
  const first = rangeOf(items[index]!);
  if (!first) return;
  yield first;

  const turnOf = (item: T | undefined) =>
    around(item instanceof Range ? item.startContainer : item, '[data-turn]');

  for (const item of items.slice(index + 1)) {
    const turn = turnOf(item);
    // The app leaves a turn far from view empty: a selection over one would miss its text.
    for (
      let at: Element | null = turnOf(items[index]);
      at && turn && at !== turn;
      at = at.nextElementSibling
    )
      if (!at.textContent)
        throw new No('Scroll down first: more is not drawn yet');
    const last = rangeOf(item);
    if (last) yield join(first, last);
  }
}

/** The elements that match in the text around `at`, the outermost or each; and which of them holds `at`. */
function among(at: Node, selector: string, outermost: boolean) {
  const region = around(at, TEXT);
  const items = [
    ...(region?.querySelectorAll<HTMLElement>(selector) ?? []),
  ].filter(each => !outermost || !each.parentElement?.closest(selector));

  const index = items.findLastIndex(each => each.contains(at));

  return {items, index};
}

function* paragraph(at: Node, outer: boolean): Ranges {
  const {items, index} = among(at, PARAGRAPH, true);
  const block = items[index];

  // Words outside any paragraph, such as a line of a tool's row.
  if (!block) {
    const line = around(at, 'div, li, summary');
    if (line) yield all(line);

    return;
  }

  const title = block.previousElementSibling;

  const head = outer && title?.matches(HEADING) ? all(title) : null;
  for (const range of row(items, index, all))
    yield head ? join(head, range) : range;
}

function* code(at: Node, outer: boolean): Ranges {
  const block = around(at, 'pre');
  if (!block) throw new No('No code block here');
  const range = all(block);
  if (!range) return;
  // A reply wraps its blocks, with the language; a tool's output is a bare `pre`.
  const box = block.parentElement?.matches('[data-lang], .group\\/code')
    ? block.parentElement
    : block;

  const lead = box.previousElementSibling;
  const intro = lead?.matches(`p, ${HEADING}`) ? all(lead) : null;

  if (!outer || !intro) yield range;
  else {
    const both = intro.cloneRange();
    both.setEndAfter(box);
    yield both;
  }
}

function* message(at: Node, outer: boolean): Ranges {
  const selector = outer ? '[data-turn]' : MESSAGE;
  const {items, index} = among(at, selector, true);
  if (index < 0) throw new No('No message here');
  yield* row(items, index, all);
}

function* sentence(at: Node, outer: boolean, cursor: Range): Ranges {
  const {items, index} = among(at, LEAF, false);
  if (index < 0) throw new No('No sentence here');
  const segmenter = new Intl.Segmenter(undefined, {granularity: 'sentence'});
  /** Every sentence from the cursor's block on. */
  const found: Range[] = [];
  let first = -1;

  for (const [n, block] of items.slice(index).entries()) {
    const text = flat(block, 'ul, ol');
    const here = n ? -1 : text.indexOf(cursor);

    for (const part of segmenter.segment(text.text)) {
      const end = part.index + part.segment.length;
      // Around keeps the blanks after it, as in Vim.
      const range = text.range(part.index, end, outer);
      if (!range) continue;
      if (part.index <= here && here < end) first = found.length;
      found.push(range);
    }

    // Enough to grow by; a long conversation isn't gone through for one sentence.
    if (found.length > first + 50) break;
  }

  if (first >= 0) yield* row(found, first, range => range);
}

/** `chars`: the opening and closing character, then other such couples, e.g. `""“”`. */
const enclosed = (chars: string, what: string) =>
  function* (at: Node, outer: boolean, cursor: Range): Ranges {
    // Inline code is drawn without its backticks.
    const span = chars === '``' && !around(at, 'pre') && around(at, 'code');
    if (span) return void (yield all(span));
    const block = around(at, LEAF) ?? around(at, 'div');
    if (!block) return;
    const text = flat(block, 'ul, ol');
    const index = text.indexOf(cursor);
    const quote = chars[0] === chars[1];
    // A quote is one line's; brackets may span a code block.
    const [from, to] = quote ? lineAt(text.text, index) : [0, text.text.length];
    const found: [number, number][] = [];

    for (let i = 0; i < chars.length; i += 2)
      found.push(
        ...pairs(
          text.text.slice(from, to),
          index - from,
          chars[i]!,
          chars[i + 1]!,
        ),
      );

    found.sort((a, b) => a[1] - a[0] - (b[1] - b[0]));
    if (!found.length) throw new No(what);

    for (const [start, end] of found) {
      const inner = outer ? null : text.range(from + start + 1, from + end - 1);
      if (inner) yield inner;
      // Again on the words between two quotes takes the quotes too.
      if (outer || quote) yield text.range(from + start, from + end);
    }
  };

function* cell(at: Node, outer: boolean): Ranges {
  const td = around(at, 'td, th');
  if (!td) throw new No('No table cell here');
  const range = !outer && all(td);
  if (range) yield range;
  yield all(around(td, 'tr')!);
  yield all(around(td, 'table')!);
}

function* item(at: Node, outer: boolean): Ranges {
  let li = around(at, 'li');
  if (!li) throw new No('No list item here');

  if (!outer) {
    const text = flat(li, 'ul, ol');
    yield text.range(0, text.text.length);

    // Again takes the item this one is in; its own nested items are the next step for one that has them.
    if (!li.querySelector('ul, ol')) {
      const parent = around(li.parentElement, 'li');
      if (!parent) return void (yield whole(li.parentElement!));
      li = parent;
    }
  }

  while (li) {
    yield whole(li);
    const list: HTMLElement | null = li.parentElement;
    li = around(list, 'li');
    if (!li && list) yield whole(list);
  }
}

export const OBJECTS: Readonly<Record<string, readonly [string, Objects]>> = {
  paragraph: ['paragraph', paragraph],
  code: ['code block', code],
  message: ['message', message],
  sentence: ['sentence', sentence],
  'double-quote': ['" quotes', enclosed('""“”', 'Not in "quotes" here')],
  'single-quote': ["' quotes", enclosed("''‘’", "Not in 'quotes' here")],
  backtick: ['backticks', enclosed('``', 'No code in backticks here')],
  paren: ['( )', enclosed('()', 'Not inside ( ) here')],
  square: ['[ ]', enclosed('[]', 'Not inside [ ] here')],
  curly: ['{ }', enclosed('{}', 'Not inside { } here')],
  angle: ['< >', enclosed('<>', 'Not inside < > here')],
  cell: ['table cell', cell],
  item: ['list item', item],
};

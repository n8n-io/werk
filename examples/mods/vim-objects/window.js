// Text objects for the Vim mod of n8n Werk. Built from src/ by build.mjs; its keys are in README.md.
(() => {
  // src/pairs.ts
  function pairs(text, index, open, close) {
    const found = [];
    const opened = [];

    for (let i = 0; i < text.length; i++) {
      const c = text[i];
      if (
        (c === "'" || c === '’') &&
        new RegExp('\\p{L}', 'u').test(text[i - 1] ?? '') &&
        new RegExp('\\p{L}', 'u').test(text[i + 1] ?? '')
      )
        continue;
      if (c === close && opened.length) found.push([opened.pop(), i + 1]);
      else if (c === open) opened.push(i);
    }

    const around2 = found
      .filter(([from, to]) => from <= index && index < to)
      .sort((a, b) => a[1] - a[0] - (b[1] - b[0]));

    const next = found
      .filter(([from]) => from > index)
      .sort((a, b) => a[0] - b[0]);

    return around2.length ? around2 : next.slice(0, 1);
  }

  function pairsOf(text, index, chars) {
    const found = [];
    for (let i = 0; i < chars.length; i += 2)
      found.push(...pairs(text, index, chars[i], chars[i + 1]));
    const around2 = found
      .filter(([from, to]) => from <= index && index < to)
      .sort((a, b) => a[1] - a[0] - (b[1] - b[0]));

    return around2.length
      ? around2
      : found.sort((a, b) => a[0] - b[0]).slice(0, 1);
  }

  function choose(
    ranges,
    {now, fresh, again, count, same: same2, covers: covers2},
  ) {
    const more = again || !fresh;
    let found = null;

    for (const range of ranges) {
      if (range === null) continue;
      if (found === null && more && (same2(range, now) || !covers2(range, now)))
        continue;
      found = range;
      if (--count <= 0) break;
    }

    return found;
  }

  function lineAt(text, index) {
    const from = text.lastIndexOf('\n', index - 1) + 1;
    const to = text.indexOf('\n', index);

    return [from, to < 0 ? text.length : to];
  }

  // src/text.ts
  function around(node, selector, outermost = false) {
    const element = node instanceof Element ? node : node?.parentElement;
    let found = element?.closest(selector) ?? null;
    while (outermost && found?.parentElement?.closest(selector))
      found = found.parentElement.closest(selector);

    return found;
  }

  function seen(text) {
    const parent = text.parentElement;
    if (!parent || parent.closest('time, [aria-hidden=true]')) return false;
    if (parent.closest('button') && !parent.closest('[data-file-path]'))
      return false;
    if (!parent.checkVisibility({opacityProperty: true})) return false;

    return parent.getBoundingClientRect().width > 1.5;
  }

  function flat(root, skip) {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    const parts = [];
    let text = '';

    while (walker.nextNode()) {
      const node = walker.currentNode;
      const skipped = skip ? node.parentElement?.closest(skip) : null;
      if (
        (skipped && skipped !== root && root.contains(skipped)) ||
        !seen(node)
      )
        continue;
      parts.push({node, start: text.length});
      text += node.data;
    }

    const at = index => {
      const part = parts.findLast(p => p.start <= index) ?? parts[0];

      return [part.node, index - part.start];
    };

    return {
      text,
      /** From `from` to `to` (not included), without blanks at the ends unless `keep` keeps the last; null: nothing. */
      range(from, to, keep = false) {
        while (from < to && /\s/.test(text[from])) from++;
        while (!keep && to > from && /\s/.test(text[to - 1])) to--;
        if (from >= to) return null;
        const range = document.createRange();
        const [last2, offset] = at(to - 1);
        range.setStart(...at(from));
        range.setEnd(last2, offset + 1);

        return range;
      },
      /** How many of its characters are before the cursor. */
      indexOf(cursor) {
        for (const {node, start} of parts) {
          if (node === cursor.startContainer) return start + cursor.startOffset;
          if (cursor.comparePoint(node, 0) > 0) return start;
        }

        return text.length - 1;
      },
    };
  }

  const all = root => {
    const {text, range} = flat(root);

    return range(0, text.length);
  };

  function join(first, last2) {
    const range = first.cloneRange();
    range.setEnd(last2.endContainer, last2.endOffset);

    return range;
  }

  function whole(element) {
    const range = all(element);
    const parent = element.parentNode;
    range?.setEnd(parent, [...parent.childNodes].indexOf(element) + 1);

    return range;
  }

  // src/objects.ts
  const No = class extends Error {};
  const PARAGRAPH = 'p, ul, ol, pre, table, blockquote, h1, h2, h3, h4, h5, h6';
  const LEAF = 'p, li, pre, td, th, h1, h2, h3, h4, h5, h6';
  const HEADING = 'h1, h2, h3, h4, h5, h6';
  const MESSAGE = '[data-quote=reply], [data-quote=message], [data-quote=bot]';
  const TEXT = '[data-nav-region=transcript], [data-pane-content]';

  function* row(items, index, rangeOf) {
    const first = rangeOf(items[index]);
    if (!first) return;
    yield first;
    const turnOf = item2 =>
      around(
        item2 instanceof Range ? item2.startContainer : item2,
        '[data-turn]',
      );

    for (const item2 of items.slice(index + 1)) {
      const turn = turnOf(item2);
      for (
        let at = turnOf(items[index]);
        at && turn && at !== turn;
        at = at.nextElementSibling
      )
        if (!at.textContent)
          throw new No('Scroll down first: more is not drawn yet');
      const last2 = rangeOf(item2);
      if (last2) yield join(first, last2);
    }
  }

  function among(at, selector, outermost) {
    const region = around(at, TEXT);
    const items = [...(region?.querySelectorAll(selector) ?? [])].filter(
      each => !outermost || !each.parentElement?.closest(selector),
    );

    const index = items.findLastIndex(each => each.contains(at));

    return {items, index};
  }

  function* paragraph(at, outer) {
    const {items, index} = among(at, PARAGRAPH, true);
    const block = items[index];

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

  function* code(at, outer) {
    const block = around(at, 'pre');
    if (!block) throw new No('No code block here');
    const range = all(block);
    if (!range) return;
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

  function* message(at, outer) {
    const selector = outer ? '[data-turn]' : MESSAGE;
    const {items, index} = among(at, selector, true);
    if (index < 0) throw new No('No message here');
    yield* row(items, index, all);
  }

  function* sentence(at, outer, cursor) {
    const {items, index} = among(at, LEAF, false);
    if (index < 0) throw new No('No sentence here');
    const segmenter = new Intl.Segmenter(void 0, {granularity: 'sentence'});
    const found = [];
    let first = -1;

    for (const [n, block] of items.slice(index).entries()) {
      const text = flat(block, 'ul, ol');
      const here = n ? -1 : text.indexOf(cursor);

      for (const part of segmenter.segment(text.text)) {
        const end = part.index + part.segment.length;
        const range = text.range(part.index, end, outer);
        if (!range) continue;
        if (part.index <= here && here < end) first = found.length;
        found.push(range);
      }

      if (found.length > first + 50) break;
    }

    if (first >= 0) yield* row(found, first, range => range);
  }

  const enclosed = (chars, what) =>
    function* (at, outer, cursor) {
      const span = chars === '``' && !around(at, 'pre') && around(at, 'code');
      if (span) return void (yield all(span));
      const block = around(at, LEAF) ?? around(at, 'div');
      if (!block) return;
      const text = flat(block, 'ul, ol');
      const index = text.indexOf(cursor);
      const quote = chars[0] === chars[1];
      const [from, to] = quote
        ? lineAt(text.text, index)
        : [0, text.text.length];

      const found = pairsOf(text.text.slice(from, to), index - from, chars);
      if (!found.length) throw new No(what);

      for (const [start, end] of found) {
        const inner = outer
          ? null
          : text.range(from + start + 1, from + end - 1);

        if (inner) yield inner;
        if (outer || quote) yield text.range(from + start, from + end);
      }
    };

  function* cell(at, outer) {
    const td = around(at, 'td, th');
    if (!td) throw new No('No table cell here');
    const range = !outer && all(td);
    if (range) yield range;
    yield all(around(td, 'tr'));
    yield all(around(td, 'table'));
  }

  function* item(at, outer) {
    let li = around(at, 'li');
    if (!li) throw new No('No list item here');

    if (!outer) {
      const text = flat(li, 'ul, ol');
      yield text.range(0, text.text.length);

      if (!li.querySelector('ul, ol')) {
        const parent = around(li.parentElement, 'li');
        if (!parent) return void (yield whole(li.parentElement));
        li = parent;
      }
    }

    while (li) {
      yield whole(li);
      const list = li.parentElement;
      li = around(list, 'li');
      if (!li && list) yield whole(list);
    }
  }

  const OBJECTS = {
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

  // src/main.ts
  let shown;
  let timer;

  function say(text) {
    clearTimeout(timer);
    shown ??= document.createElement('div');
    shown.className = 'vim-objects-note';
    shown.setAttribute('role', 'status');
    shown.textContent = text;
    werk.ui.root().append(shown);
    timer = setTimeout(() => shown?.remove(), 2e3);
  }

  werk.ui.style(`.vim-objects-note {
  position: fixed; right: 10px; bottom: 32px; padding: 1px 7px;
  font: 11px/16px var(--font-sans); color: var(--color-ink);
  background: var(--color-surface); border: 1px solid var(--color-hairline);
  border-radius: var(--radius-xs);
}`);

  werk.onStop(() => clearTimeout(timer));
  const PANE = '[data-pane-content], [data-nav-region=panel]';
  const OWN_CURSOR = '.monaco-editor, .ProseMirror:not([data-composer-input])';
  const TRANSCRIPT = '[data-nav-region=transcript]';
  const same = (a, b) =>
    a.compareBoundaryPoints(Range.START_TO_START, b) === 0 &&
    a.compareBoundaryPoints(Range.END_TO_END, b) === 0;

  const covers = (a, b) =>
    a.compareBoundaryPoints(Range.START_TO_START, b) <= 0 &&
    a.compareBoundaryPoints(Range.END_TO_END, b) >= 0;

  let last;

  const forget = () => {
    const selection = getSelection();
    if (!last || !selection?.rangeCount || !same(selection.getRangeAt(0), last))
      last = void 0;
  };

  document.addEventListener('selectionchange', forget);
  werk.onStop(() => document.removeEventListener('selectionchange', forget));

  function select(object, outer) {
    const pane =
      around(document.activeElement, PANE) ??
      [...document.querySelectorAll('[data-pane-content]:not([inert])')].find(
        each => each.checkVisibility({visibilityProperty: true}),
      );

    if (pane?.querySelector(OWN_CURSOR) && !pane.querySelector(TRANSCRIPT))
      throw new No('Not in the code editor or documents');
    const selection = getSelection();
    if (
      !selection?.rangeCount ||
      !around(selection.getRangeAt(0).startContainer, TEXT)
    )
      throw new No('Press its Vim key with the cursor in a conversation');
    const now = selection.getRangeAt(0).cloneRange();
    const at = now.startContainer;
    const fresh = now.toString().length <= 1;
    const again = last !== void 0 && same(last, now);
    const found = choose(object(at, outer, now), {
      now,
      fresh,
      again,
      count: Number(document.documentElement.dataset.vimCount ?? 1),
      same,
      covers,
    });

    if (!found)
      throw new No(
        fresh && !again ? 'Nothing to select here' : 'Nothing bigger here',
      );
    last = found;
    selection.setBaseAndExtent(
      found.startContainer,
      found.startOffset,
      found.endContainer,
      found.endOffset,
    );
  }

  for (const [id, [name, object]] of Object.entries(OBJECTS))
    for (const [which, outer] of [
      ['inner', false],
      ['around', true],
    ])
      werk.commands.register({
        id: `${which}-${id}`,
        title: `Vim: select ${which} ${name}`,
        keywords: 'text object',
        run: () => {
          try {
            select(object, outer);
          } catch (err) {
            if (!(err instanceof No)) throw err;
            say(err.message);
          }
        },
      });
  werk.ui.root().dataset.vimKeys = [
    'visual i p = inner-paragraph (Paragraph)',
    'visual i c = inner-code (Code block)',
    'visual i m = inner-message (Message)',
    'visual i s = inner-sentence (Sentence)',
    'visual i " = inner-double-quote (Double quotes)',
    "visual i ' = inner-single-quote (Single quotes)",
    'visual i ` = inner-backtick (Backticks)',
    'visual i ( = inner-paren (Round brackets)',
    'visual i ) = inner-paren (Round brackets)',
    'visual i [ = inner-square (Square brackets)',
    'visual i { = inner-curly (Curly braces)',
    'visual i < = inner-angle (Angle brackets)',
    'visual i t = inner-cell (Table cell)',
    'visual i l = inner-item (List item)',
    'visual a p = around-paragraph (Paragraph)',
    'visual a c = around-code (Code block)',
    'visual a m = around-message (Message)',
    'visual a s = around-sentence (Sentence)',
    'visual a " = around-double-quote (Double quotes)',
    "visual a ' = around-single-quote (Single quotes)",
    'visual a ` = around-backtick (Backticks)',
    'visual a ( = around-paren (Round brackets)',
    'visual a ) = around-paren (Round brackets)',
    'visual a [ = around-square (Square brackets)',
    'visual a { = around-curly (Curly braces)',
    'visual a < = around-angle (Angle brackets)',
    'visual a t = around-cell (Table cell)',
    'visual a l = around-item (List item)',
  ].join('\n');
})();

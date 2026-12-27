/** Plain-text paste gets Markdown; rich editors still get the selected HTML. */
export function copyReplySelection(event: ClipboardEvent): void {
  const selection = getSelection();
  if (event.defaultPrevented || !event.clipboardData || !selection?.rangeCount)
    return;
  const range = selection.getRangeAt(0);
  if (range.collapsed) return;

  const el = elementOf(range.commonAncestorContainer);
  const inReply = Boolean(el?.closest('[data-quote="reply"]'));

  // A selection inside a single shortened file chip copies its full workspace path.
  if (copySingleFileChip(event, el)) return;

  // Triple-clicking a trailing code block at the end of a reply can land endContainer at
  // offset 0 of the reply footer (outside [data-quote="reply"]); still allow the single-code check.
  const trailingReplyEdge =
    !inReply &&
    range.endOffset === 0 &&
    Boolean(elementOf(range.startContainer)?.closest('[data-quote="reply"]'));

  // Keep native copy outside a single reply, for code on its own and for spreadsheet cells.
  if ((!inReply && !trailingReplyEdge) || el?.closest('code, pre, table'))
    return;

  const box = buildSelectionBox(range, el, inReply);
  if (!box) return;

  if (inReply) restoreOrderedListStarts(box, range, el);

  // Triple-clicking or dragging past a code block's edge can land the range boundary on an
  // adjacent empty element, lifting commonAncestorContainer out of <pre>/<code>. Keep plain code.
  const code = singleCode(box);

  if (code) {
    copySingleCode(event, box, code, inReply);

    return;
  }

  if (!inReply) return;

  const text = markdown(box).replace(/^\n+|\n+$/g, '');
  if (!text) return;
  expandFileChips(box);
  event.preventDefault();
  event.clipboardData.setData('text/plain', text);
  event.clipboardData.setData('text/html', box.innerHTML);
}

function elementOf(node: Node): Element | null {
  return node instanceof Element ? node : node.parentElement;
}

function copySingleFileChip(
  event: ClipboardEvent,
  el: Element | null,
): boolean {
  const fileChip = el?.closest<HTMLElement>('[data-file-path]');
  if (!fileChip?.dataset.filePath || !event.clipboardData) return false;

  event.preventDefault();
  event.clipboardData.setData('text/plain', fileChip.dataset.filePath);

  return true;
}

function buildSelectionBox(
  range: Range,
  el: Element | null,
  inReply: boolean,
): HTMLDivElement | null {
  const fragment = range.cloneContents();
  // Custom file icon themes render decorative <img> inside file chips; strip them before checking for content images.
  for (const img of fragment.querySelectorAll('[data-file-path] img'))
    img.remove();
  pruneEmptyFileChips(fragment);
  if (fragment.querySelector('table, img')) return null;

  const box = document.createElement('div');
  const wrapAncestor =
    inReply &&
    el &&
    (el.matches('ol, ul') ||
      (el.matches('a, strong, em, del, h1, h2, h3, h4, h5, h6, blockquote') &&
        range.toString() === el.textContent));

  // cloneContents leaves out the common ancestor, e.g. the list around two selected items.
  // Keep a whole link or bold phrase, but don't wrap a word taken out of it.
  if (wrapAncestor) {
    const wrapper = el.cloneNode(false) as Element;
    wrapper.append(fragment);
    box.append(wrapper);
  } else {
    box.append(fragment);
  }

  for (const button of box.querySelectorAll('button')) button.remove();

  return box.childElementCount ? box : null;
}

function restoreOrderedListStarts(
  box: Element,
  range: Range,
  el: Element | null,
): void {
  // A selection can clip several nested lists. Walk up its left edge, then match
  // each starting number to the cloned lists in document order (outermost first).
  const starts: number[] = [];

  for (
    let n: Node | null = range.startContainer;
    n && n !== el;
    n = n.parentNode
  ) {
    const list = n.parentElement;
    if (n instanceof HTMLLIElement && list instanceof HTMLOListElement)
      starts.unshift(list.start + Array.from(list.children).indexOf(n));
  }

  const lists = box.querySelectorAll('ol');
  starts.forEach((start, i) => {
    if (lists[i]) lists[i].start = start;
  });
}

function copySingleCode(
  event: ClipboardEvent,
  box: Element,
  code: Element,
  inReply: boolean,
): void {
  const text =
    (code instanceof HTMLElement ? code.dataset.filePath : undefined) ??
    code.textContent;

  if (!text || !event.clipboardData) return;
  expandFileChips(box);
  event.preventDefault();
  event.clipboardData.setData('text/plain', text);
  event.clipboardData.setData(
    'text/html',
    inReply ? box.innerHTML : code.outerHTML,
  );
}

/** Returns the sole code/pre element if every non-empty text node in `box` lives inside it. */
function singleCode(box: Element): Element | null {
  const walker = document.createTreeWalker(box, NodeFilter.SHOW_TEXT);
  let target: Element | null = null;

  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    if (!n.textContent?.trim()) continue;
    const host =
      n.parentElement?.closest('pre') ?? n.parentElement?.closest('code');

    if (!host) return null;
    if (!target) target = host;
    else if (target !== host) return null;
  }

  if (!target) return null;

  for (const el of box.querySelectorAll('input, hr, br')) {
    if (!target.contains(el)) return null;
  }

  return target;
}

/** Render only the clipped fragment, not the whole reply. Block boundaries aren't in Range.toString(). */
function markdown(node: Node): string {
  if (!(node instanceof Element)) {
    // Drop only the redundant newline after a rendered break or block. A newline
    // after inline text can be the only separator before a nested list.
    const text = node.textContent ?? '';
    const prev = node.previousSibling;

    return prev instanceof Element &&
      prev.matches('br, p, div, h1, h2, h3, h4, h5, h6, ul, ol, blockquote, hr')
      ? text.replace(/^\n/, '')
      : text;
  }

  if (node instanceof HTMLPreElement) {
    const code = node.textContent;
    const fence = backticks(code, 3);

    return `${fence}${node.parentElement?.dataset.lang ?? ''}\n${code}\n${fence}\n\n`;
  }

  if (node.matches('ul, ol')) return markdownList(node);

  if (node instanceof HTMLElement && node.dataset.filePath)
    return format(node, node.dataset.filePath);

  return format(node, Array.from(node.childNodes, markdown).join(''));
}

function format(node: Element, text: string): string {
  if (!text && !node.matches('br, hr, input')) return '';
  if (node.matches('h1, h2, h3, h4, h5, h6'))
    return `${'#'.repeat(Number(node.tagName[1]))} ${text}\n\n`;

  switch (node.tagName) {
    case 'P':
      return `${text}\n\n`;
    case 'BR':
      return '  \n';
    case 'HR':
      return '---\n\n';
    case 'BLOCKQUOTE':
      return text.trim().replace(/^/gm, '> ') + '\n\n';
    case 'STRONG':
      return emphasis(text, '**');
    case 'EM':
      return emphasis(text, '*');
    case 'DEL':
      return emphasis(text, '~~');

    case 'CODE': {
      const ticks = backticks(text, 1);
      const pad = /^`|`$/.test(text) ? ' ' : '';

      return ticks + pad + text + pad + ticks;
    }

    case 'A': {
      const url = node.getAttribute('href');

      return url && url !== node.textContent ? `[${text}](${url})` : text;
    }

    case 'INPUT':
      return node.hasAttribute('checked') ? '[x]' : '[ ]';
    default:
      return text;
  }
}

/** A clipped phrase can start or end with a space, which must stay outside the markers. */
function emphasis(text: string, marker: string): string {
  const inner = text.trim();

  return inner ? text.replace(inner, () => marker + inner + marker) : text;
}

function markdownList(list: Element): string {
  const start = list instanceof HTMLOListElement ? list.start : null;
  const items = Array.from(list.children, (li, i) => {
    const marker = start === null ? '- ' : `${start + i}. `;
    const body = markdown(li)
      .trim()
      .replaceAll('\n', '\n' + ' '.repeat(marker.length));

    return body ? marker + body : '';
  });

  return items.filter(Boolean).join('\n') + '\n\n';
}

/** Removes boundary-clipped file chips that contain no selected text so they aren't expanded. */
function pruneEmptyFileChips(root: ParentNode): void {
  for (const chip of root.querySelectorAll<HTMLElement>('[data-file-path]')) {
    if (!chip.textContent?.trim()) chip.remove();
  }
}

/** Replaces shortened file chips in a cloned HTML fragment with their full paths for rich-text paste. */
export function expandFileChips(root: Element): void {
  for (const chip of root.querySelectorAll<HTMLElement>('[data-file-path]')) {
    if (chip.dataset.filePath) chip.textContent = chip.dataset.filePath;
  }
}

/**
 * Serializes a cloned selection fragment containing shortened file chips into plain Markdown
 * (preserving block boundaries, ordered list numbering, and line breaks) and HTML with every chip expanded.
 */
export function serializeFileChipFragment(
  fragment: DocumentFragment,
  range: Range,
): {plain: string; html: string} | null {
  for (const img of fragment.querySelectorAll('[data-file-path] img'))
    img.remove();
  pruneEmptyFileChips(fragment);
  if (!fragment.querySelector('[data-file-path]')) return null;

  const el = elementOf(range.commonAncestorContainer);
  const box = document.createElement('div');

  if (el?.matches('ol, ul')) {
    const wrapper = el.cloneNode(false) as Element;
    wrapper.append(fragment);
    box.append(wrapper);
  } else {
    box.append(fragment);
  }

  for (const button of box.querySelectorAll('button')) button.remove();
  restoreOrderedListStarts(box, range, el);

  // When a single file chip holds all selected text, copy its raw path without Markdown backticks.
  const code = singleCode(box);
  const plain = code
    ? ((code instanceof HTMLElement ? code.dataset.filePath : undefined) ??
      code.textContent ??
      '')
    : markdown(box).replace(/^\n+|\n+$/g, '');

  expandFileChips(box);

  return {plain, html: box.innerHTML};
}

/** Expands any shortened file chips in `range` to their full paths, falling back to `fallback` when none are touched. */
export function expandRangeFilePaths(range: Range, fallback: string): string {
  const el = elementOf(range.commonAncestorContainer);
  const inside = el?.closest<HTMLElement>('[data-file-path]');
  if (inside?.dataset.filePath) return inside.dataset.filePath;

  const serialized = serializeFileChipFragment(range.cloneContents(), range);

  return serialized?.plain || fallback;
}

function backticks(text: string, min: number): string {
  for (const m of text.matchAll(/`+/g)) min = Math.max(min, m[0].length + 1);

  return '`'.repeat(min);
}

// The words a reader sees on the page, and ranges over them.

/** The element around `node` that matches, the outermost one with `outermost`. */
export function around(
  node: Node | null | undefined,
  selector: string,
  outermost = false,
): HTMLElement | null {
  const element = node instanceof Element ? node : node?.parentElement;
  let found = element?.closest<HTMLElement>(selector) ?? null;

  while (outermost && found?.parentElement?.closest(selector))
    found = found.parentElement.closest<HTMLElement>(selector);

  return found;
}

/** Whether a reader sees `text`: not a time, a button's label (a file's chip is a word), or words kept for copying. */
function seen(text: Text): boolean {
  const parent = text.parentElement;
  if (!parent || parent.closest('time, [aria-hidden=true]')) return false;
  if (parent.closest('button') && !parent.closest('[data-file-path]'))
    return false;
  if (!parent.checkVisibility({opacityProperty: true})) return false;

  return parent.getBoundingClientRect().width > 1.5;
}

/** The text in `root` as one string, and where each of its characters is. `skip` leaves out the elements it matches. */
export function flat(root: Element, skip?: string) {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const parts: {node: Text; start: number}[] = [];
  let text = '';

  while (walker.nextNode()) {
    const node = walker.currentNode as Text;
    const skipped = skip ? node.parentElement?.closest(skip) : null;
    if ((skipped && skipped !== root && root.contains(skipped)) || !seen(node))
      continue;
    parts.push({node, start: text.length});
    text += node.data;
  }

  const at = (index: number): [Text, number] => {
    const part = parts.findLast(p => p.start <= index) ?? parts[0];

    return [part!.node, index - part!.start];
  };

  return {
    text,
    /** From `from` to `to` (not included), without blanks at the ends unless `keep` keeps the last; null: nothing. */
    range(from: number, to: number, keep = false): Range | null {
      while (from < to && /\s/.test(text[from]!)) from++;
      while (!keep && to > from && /\s/.test(text[to - 1]!)) to--;
      if (from >= to) return null;
      const range = document.createRange();
      const [last, offset] = at(to - 1);
      range.setStart(...at(from));
      range.setEnd(last, offset + 1);

      return range;
    },
    /** How many of its characters are before the cursor. */
    indexOf(cursor: Range): number {
      for (const {node, start} of parts) {
        if (node === cursor.startContainer) return start + cursor.startOffset;
        if (cursor.comparePoint(node, 0) > 0) return start;
      }

      return text.length - 1;
    },
  };
}

export const all = (root: Element): Range | null => {
  const {text, range} = flat(root);

  return range(0, text.length);
};

/** From the start of `first` to the end of `last`. */
export function join(first: Range, last: Range): Range {
  const range = first.cloneRange();
  range.setEnd(last.endContainer, last.endOffset);

  return range;
}

/** The whole of `element` with its marker: a list's copy then starts with "- " or its number. */
export function whole(element: Element): Range | null {
  const range = all(element);
  const parent = element.parentNode!;
  range?.setEnd(parent, [...parent.childNodes].indexOf(element) + 1);

  return range;
}

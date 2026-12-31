// Where quotes and brackets pair up in a text. No DOM here, so Node tests it.

/**
 * The pairs of `open` and `close` in `text` around `index`, the smallest first, as [start, end after]. With none around
 * it, the next pair to its right.
 */
export function pairs(
  text: string,
  index: number,
  open: string,
  close: string,
): [number, number][] {
  const found: [number, number][] = [];
  const opened: number[] = [];

  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    // An apostrophe, as in "don't", is no quote.
    if (
      (c === "'" || c === '’') &&
      /\p{L}/u.test(text[i - 1] ?? '') &&
      /\p{L}/u.test(text[i + 1] ?? '')
    )
      continue;
    if (c === close && opened.length) found.push([opened.pop()!, i + 1]);
    else if (c === open) opened.push(i);
  }

  const around = found
    .filter(([from, to]) => from <= index && index < to)
    .sort((a, b) => a[1] - a[0] - (b[1] - b[0]));

  const next = found
    .filter(([from]) => from > index)
    .sort((a, b) => a[0] - b[0]);

  return around.length ? around : next.slice(0, 1);
}

/** The line of `text` that `index` is on, as [start, end]. */
export function lineAt(text: string, index: number): [number, number] {
  const from = text.lastIndexOf('\n', index - 1) + 1;
  const to = text.indexOf('\n', index);

  return [from, to < 0 ? text.length : to];
}

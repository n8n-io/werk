/** How much of a value to keep: characters of a text, entries of a list, entries of a list inside a list. */
type Level = readonly [text: number, list: number, inner: number];

const LEVELS: readonly Level[] = [
  [2000, 60, 60],
  [400, 60, 20],
  [160, 40, 8],
  [100, 25, 4],
  [80, 12, 3],
  [60, 6, 2],
  [60, 3, 2],
];

const isLink = (text: string): boolean =>
  /^(https?:\/\/\S+|[0-9a-f]{32,})$/i.test(text);

/**
 * The value with less in it, so that it fits. Its shape stays, so a script can go back for the parts it needs, and
 * what is left out is said, so a cut list is never taken for a whole one.
 */
export function fitResult(value: unknown, max: number): unknown {
  const cut = (
    part: unknown,
    [text, list, inner]: Level,
    nested = false,
  ): unknown => {
    if (typeof part === 'string') {
      return part.length > text ? `${part.slice(0, text)}…` : part;
    }

    if (!part || typeof part !== 'object') return part;

    if (Array.isArray(part)) {
      const keep = nested ? inner : list;
      const kept = part
        .slice(0, keep)
        .map(p => cut(p, [text, list, inner], true));

      return part.length > keep
        ? [...kept, `[${part.length - keep} more not shown]`]
        : kept;
    }

    return Object.fromEntries(
      Object.entries(part)
        // Addresses and hashes are long and never said out loud.
        .filter(
          ([, p]) =>
            p !== null &&
            p !== '' &&
            !(text < 400 && typeof p === 'string' && isLink(p)),
        )
        .map(([key, p]) => [key, cut(p, [text, list, inner], nested)]),
    );
  };

  for (const level of LEVELS) {
    const fitted = cut(value, level);
    if ((JSON.stringify(fitted) ?? '').length <= max) return fitted;
  }

  let text = JSON.stringify(value) ?? '';
  // Quotes in it are written as two characters, so it is measured the way it is sent.
  let keep = Math.min(text.length, max - 3);

  while (keep > 0 && JSON.stringify(text.slice(0, keep)).length > max - 1) {
    keep = Math.floor(keep * 0.9);
  }

  text = text.slice(0, keep);

  return `${text}…`;
}

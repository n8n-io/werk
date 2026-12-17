/** A name compared loosely: case, and spaces, dots, slashes, dashes and underscores between words, don't count. */
export const norm = (s: string) =>
  s
    .toLowerCase()
    .replace(/[\s._/-]+/g, ' ')
    .trim();

/**
 * The one item `query` names: an exact match on any of its names, else the only partial one. When several items share
 * the exact name (a gateway can list one model under several routes), the first test in `prefer` that only one of them
 * passes settles it.
 */
export function pick<T>(
  items: readonly T[],
  query: string,
  names: (t: T) => (string | undefined)[],
  what: string,
  prefer: readonly ((t: T) => boolean)[] = [],
): T {
  const q = norm(query);
  // Only separators: as a substring it would match every item.
  if (!q) throw new Error(`No ${what} matches "${query}".`);
  const matches = (exact: boolean) =>
    items.filter(t =>
      names(t).some(
        n => n !== undefined && (exact ? norm(n) === q : norm(n).includes(q)),
      ),
    );

  const exact = matches(true);
  const found = exact.length > 0 ? exact : matches(false);
  if (found.length === 1) return found[0]!;
  if (found.length === 0) throw new Error(`No ${what} matches "${query}".`);

  if (exact.length > 0)
    for (const test of prefer) {
      const preferred = found.filter(test);
      if (preferred.length === 1) return preferred[0]!;
    }

  // Items that share a first name are told apart by their next one, so the answer can name one of them.
  const label = (t: T) => {
    const [first, ...rest] = names(t);
    const shared = found.filter(o => names(o)[0] === first).length > 1;
    const other = rest.find(n => n && n !== first);

    return shared && other ? `${first} (${other})` : first;
  };

  const options = found.slice(0, 8).map(label);
  throw new Error(
    `"${query}" could be ${options.join(', ')}${found.length > 8 ? ', …' : ''}. Say which.`,
  );
}

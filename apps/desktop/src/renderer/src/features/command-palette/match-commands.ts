/** Rows drawn at most; the rest are counted. */
export const MAX_SHOWN = 120;

/** What matching needs of a palette row (`PaletteCommand`, which says what each is for). */
export interface MatchableCommand {
  id: string;
  label: string;
  keywords?: string;
  searchOnly?: boolean;
  wholeWords?: boolean;
  unavailable?: string;
}

const startsWord = (text: string, at: number) =>
  at === 0 || /\s|\//.test(text[at - 1]!);

/**
 * The score of a label that has `q` as a word of its own, -1 for one that doesn't. It's just above what the start of
 * a longer word gets in the same place (see `score`): as the label's first word, or as a later one. So "pr" finds
 * "PR inbox" before "Previous tab", while a label that starts with what's typed still beats one that only has it
 * further in: "to" stays on "Toggle terminal", not "Move panel to left".
 */
function wholeWordScore(q: string, label: string): number {
  const t = label.toLowerCase();

  for (let at = t.indexOf(q); at >= 0; at = t.indexOf(q, at + 1))
    if (
      startsWord(t, at) &&
      !/^[\p{L}\p{N}\p{M}]/u.test(t.slice(at + q.length))
    )
      return at === 0 ? 1100 : 900 - at;

  return -1;
}

/**
 * Subsequence match, scored so prefix and word-start hits rank first. Returns -1 for no match. `whole` drops the
 * subsequence fallback: only a match of what's typed as one piece counts.
 */
function score(q: string, text: string, whole = false): number {
  if (!q) return 0;
  const t = text.toLowerCase();
  const at = t.indexOf(q);
  if (at === 0) return 1000;
  if (at > 0) return (startsWord(t, at) ? 800 : 500) - at;
  if (whole) return -1;
  let i = 0;
  let s = 0;

  for (let j = 0; j < t.length && i < q.length; j++)
    if (t[j] === q[i]) {
      s += startsWord(t, j) ? 10 : 1;
      i++;
    }

  return i === q.length ? s : -1;
}

/**
 * The rows to show for what's typed, the best match first, and how many more there are. `found` are the host's own
 * matches, shown after the palette's.
 *
 * A whole word in a label counts for more (`wholeWordScore`). Not for rows only a search shows: their labels are
 * mostly the user's own thread titles, and one called "Set up CI" must not take "set" from Settings.
 *
 * A row that can't run now is only for someone looking for it: it's left out until its label holds what's typed, and
 * comes after every row that can run, so Enter never lands on it while another matches.
 */
export function matchCommands<T extends MatchableCommand>(
  source: readonly T[],
  term: string,
  found: readonly T[] = [],
): {shown: T[]; truncatedCount: number} {
  if (!term) {
    const visible = source.filter(c => !c.searchOnly && !c.unavailable);

    return {
      shown: visible.slice(0, MAX_SHOWN),
      truncatedCount: Math.max(0, visible.length - MAX_SHOWN),
    };
  }

  const needle = term.toLowerCase();

  const ranked = (rows: readonly T[]) =>
    rows
      .map(c => {
        const s = c.unavailable
          ? score(needle, c.label, true)
          : score(needle, `${c.label} ${c.keywords ?? ''}`, c.wholeWords);

        return {
          c,
          s: c.searchOnly ? s : Math.max(s, wholeWordScore(needle, c.label)),
        };
      })
      .filter(({s}) => s >= 0)
      .sort((a, b) => b.s - a.s)
      .map(({c}) => c);

  const matches = ranked(source.filter(c => !c.unavailable));
  const shown = matches.slice(0, MAX_SHOWN);
  const seen = new Set(shown.map(c => c.id));

  return {
    shown: [
      ...shown,
      ...found.filter(c => !seen.has(c.id)),
      ...ranked(source.filter(c => c.unavailable)),
    ],
    truncatedCount: matches.length - shown.length,
  };
}

/** Where the row the user went to is now, as rows found later can come in above it; the first row until they go to one. */
export function selectedIndex(
  shown: readonly Pick<MatchableCommand, 'id'>[],
  picked: string | null,
): number {
  return Math.max(
    0,
    shown.findIndex(c => c.id === picked),
  );
}

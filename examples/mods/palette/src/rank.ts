/** What the palette remembers, and how well something fits what's typed. Nothing here touches the page. */

export interface Prefs {
  /** Ids of commands and threads (`thread:<id>`), in the order they were pinned. */
  pinned: string[];
  hidden: string[];
  /** Alias by command id. */
  aliases: Record<string, string>;
  /** `score` as it was at `at`; it halves every `HALF_LIFE`. */
  usage: Record<string, {score: number; at: number}>;
}

export const HALF_LIFE = 5 * 24 * 60 * 60 * 1000;
export const MAX_ALIAS = 24;
const MAX_REMEMBERED = 300;

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

const strings = (v: unknown): string[] =>
  Array.isArray(v) ? v.filter(s => typeof s === 'string') : [];

/** Reads what was stored, dropping what isn't the right shape: a bad value must not keep the palette from opening. */
export function readPrefs(get: (key: string) => unknown): Prefs {
  const aliases = get('aliases');
  const usage = get('usage');

  return {
    pinned: strings(get('pinned')),
    hidden: strings(get('hidden')),
    aliases: Object.fromEntries(
      Object.entries(isRecord(aliases) ? aliases : {}).filter(
        (e): e is [string, string] => typeof e[1] === 'string' && e[1] !== '',
      ),
    ),
    usage: Object.fromEntries(
      Object.entries(isRecord(usage) ? usage : {}).filter(
        (e): e is [string, {score: number; at: number}] =>
          isRecord(e[1]) &&
          Number.isFinite(e[1].score) &&
          Number.isFinite(e[1].at),
      ),
    ),
  };
}

/** How much a command was used, often and lately: each run counts 1 and fades. */
export function frecency(prefs: Prefs, id: string, now: number): number {
  const used = prefs.usage[id];

  return used
    ? used.score * 0.5 ** (Math.max(0, now - used.at) / HALF_LIFE)
    : 0;
}

export function recordUse(prefs: Prefs, id: string, now: number): Prefs {
  const usage = {
    ...prefs.usage,
    [id]: {score: frecency(prefs, id, now) + 1, at: now},
  };

  const kept = Object.entries(usage)
    .sort((a, b) => b[1].at - a[1].at)
    .slice(0, MAX_REMEMBERED);

  return {...prefs, usage: Object.fromEntries(kept)};
}

const toggle = (list: string[], id: string) =>
  list.includes(id) ? list.filter(x => x !== id) : [...list, id];

/** Pins or unpins. A pinned command isn't hidden. */
export const togglePin = (prefs: Prefs, id: string): Prefs => ({
  ...prefs,
  pinned: toggle(prefs.pinned, id),
  hidden: prefs.hidden.filter(x => x !== id),
});

/** Hides or shows again. A hidden command isn't pinned. */
export const toggleHidden = (prefs: Prefs, id: string): Prefs => ({
  ...prefs,
  hidden: toggle(prefs.hidden, id),
  pinned: prefs.pinned.filter(x => x !== id),
});

export const normalize = (text: string): string =>
  text.trim().toLowerCase().replace(/\s+/g, ' ');

/** A key as this computer's keyboard names it. */
export const keyLabel = (key: string, mac: boolean): string =>
  mac ? key : key.replace('⌥', 'Alt+').replace('⌘', 'Ctrl+');

/** Gives a command an alias, taking it from whichever had it; empty removes it. */
export function setAlias(prefs: Prefs, id: string, alias: string): Prefs {
  const next = normalize(alias).slice(0, MAX_ALIAS);
  const aliases = Object.fromEntries(
    Object.entries(prefs.aliases).filter(([k, v]) => k !== id && v !== next),
  );

  return {...prefs, aliases: next ? {...aliases, [id]: next} : aliases};
}

/** Where a word of `text` starts with `q`: 0 for none, more for a better place. */
function wordMatch(q: string, text: string): number {
  let best = 0;

  for (let at = text.indexOf(q); at >= 0; at = text.indexOf(q, at + 1)) {
    if (at > 0 && !/[\s/:(\-_.“"]/.test(text[at - 1] ?? '')) continue;
    const whole = !/^[\p{L}\p{N}]/u.test(text.slice(at + q.length));
    // A whole word as the first one, the start of the first, a later whole word, the start of a later one.
    const place = (at === 0 ? 3 : 1) + (whole ? 1 : 0);
    if (place > best) best = place;
  }

  return best;
}

function inOrder(q: string, text: string): boolean {
  let i = 0;
  for (const char of text) if (char === q[i]) i++;

  return i === q.length;
}

export interface Beside {
  keywords?: string;
  alias?: string | undefined;
  /** Letters in order are enough, wherever they are. */
  loose?: boolean;
}

/** How well a title fits what's typed: the kind of match, then its place among those. Null for no match. */
export function match(
  q: string,
  title: string,
  {keywords = '', alias, loose = false}: Beside = {},
): [kind: number, place: number] | null {
  if (alias === q) return [6, 0];
  if (alias?.startsWith(q)) return [5, 0];
  const lower = title.toLowerCase();
  const word = wordMatch(q, lower);
  if (word) return [4, word];
  if (lower.includes(q)) return [3, 0];
  const all = `${lower} ${keywords.toLowerCase()}`;
  if (q.split(' ').every(term => all.includes(term))) return [2, 0];
  if (loose && q.length > 1 && inOrder(q.replaceAll(' ', ''), lower))
    return [1, 0];

  return null;
}

/** Which parts of a title to mark for what's typed, as `[from, to]`, in order and apart from each other. */
export function marks(typed: string, title: string): [number, number][] {
  const q = normalize(typed);
  const lower = title.toLowerCase();
  // A few letters change length in lower case, and then nothing would be where it seems.
  if (!q || lower.length !== title.length) return [];

  const starts = (part: string) => {
    let first = -1;

    for (
      let at = lower.indexOf(part);
      at >= 0;
      at = lower.indexOf(part, at + 1)
    ) {
      if (first < 0) first = at;
      if (at === 0 || /[\s/:(\-_.“"]/.test(lower[at - 1] ?? '')) return at;
    }

    return first;
  };

  const whole = starts(q);
  if (whole >= 0) return [[whole, whole + q.length]];

  const terms = q
    .split(' ')
    .map((term): [number, number] => [starts(term), starts(term) + term.length])
    .filter(([from]) => from >= 0)
    .sort((x, y) => x[0] - y[0]);

  if (terms.length)
    return terms.filter(
      ([from], i) => i === 0 || from >= (terms[i - 1]?.[1] ?? 0),
    );

  const letters = q.replaceAll(' ', '');
  if (!inOrder(letters, lower)) return [];
  const out: [number, number][] = [];
  let from = 0;

  for (const letter of letters) {
    const at = lower.indexOf(letter, from);
    const last = out.at(-1);
    if (last?.[1] === at) last[1] = at + 1;
    else out.push([at, at + 1]);
    from = at + 1;
  }

  return out;
}

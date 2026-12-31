/** What the palette remembers and how it orders commands. Nothing here touches the page. */
import type {WerkCommand} from '../../../../packages/protocol/src/host-api/window-mods';

export interface Prefs {
  /** Command ids, in the order they were pinned. */
  pinned: string[];
  hidden: string[];
  /** Alias by command id. */
  aliases: Record<string, string>;
  /** `score` as it was at `at`; it halves every `HALF_LIFE`. */
  usage: Record<string, {score: number; at: number}>;
}

export interface Row {
  command: WerkCommand;
  alias?: string;
  pinned: boolean;
  hidden: boolean;
}

export interface Section {
  name: string;
  rows: Row[];
}

export const HALF_LIFE = 5 * 24 * 60 * 60 * 1000;
export const RECENT = 5;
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

/** How well a command fits what's typed: the kind of match, then its place among those. Null for no match. */
export function match(
  q: string,
  command: WerkCommand,
  alias: string | undefined,
): [kind: number, place: number] | null {
  if (alias === q) return [6, 0];
  if (alias?.startsWith(q)) return [5, 0];
  const title = command.title.toLowerCase();
  const word = wordMatch(q, title);
  if (word) return [4, word];
  if (title.includes(q)) return [3, 0];
  const all = `${title} ${command.keywords?.toLowerCase() ?? ''}`;
  if (q.split(' ').every(term => all.includes(term))) return [2, 0];
  if (q.length > 1 && inOrder(q.replaceAll(' ', ''), title)) return [1, 0];

  return null;
}

/**
 * The palette's list. With nothing typed: pinned (in pinning order), recent (by use), all the rest (in the app's order,
 * those that can't run last). Typed: one list, the best match first, and use deciding among equal kinds of match.
 * Hidden commands are only in a section of their own, and only with `showHidden`.
 */
export function sections(
  commands: readonly WerkCommand[],
  prefs: Prefs,
  query: string,
  {showHidden = false, now = Date.now()} = {},
): Section[] {
  const q = normalize(query);
  const hidden = new Set(prefs.hidden);
  const pinned = new Set(prefs.pinned);

  const row = (command: WerkCommand): Row => ({
    command,
    ...(prefs.aliases[command.id] ? {alias: prefs.aliases[command.id]} : {}),
    pinned: pinned.has(command.id),
    hidden: hidden.has(command.id),
  });

  const ranked = (rows: Row[]): Row[] =>
    rows
      .map((r, index) => ({
        r,
        index,
        fit: match(q, r.command, r.alias),
        used: frecency(prefs, r.command.id, now),
      }))
      .flatMap(x => (x.fit ? [{...x, fit: x.fit}] : []))
      .sort(
        (a, b) =>
          Number(Boolean(a.r.command.unavailable)) -
            Number(Boolean(b.r.command.unavailable)) ||
          b.fit[0] - a.fit[0] ||
          b.used - a.used ||
          Number(b.r.pinned) - Number(a.r.pinned) ||
          b.fit[1] - a.fit[1] ||
          a.index - b.index,
      )
      .map(x => x.r);

  const all = commands.map(row);
  const shown = all.filter(r => !r.hidden);
  const out: Section[] = [];

  if (q) out.push({name: 'Matches', rows: ranked(shown)});
  else {
    const byId = new Map(shown.map(r => [r.command.id, r]));
    const top = prefs.pinned.flatMap(id => byId.get(id) ?? []);
    const recent = shown
      .filter(r => !r.pinned && !r.command.unavailable)
      .map(r => ({r, used: frecency(prefs, r.command.id, now)}))
      .filter(x => x.used > 0.05)
      .sort((a, b) => b.used - a.used)
      .slice(0, RECENT)
      .map(x => x.r);

    const taken = new Set([...top, ...recent]);
    const rest = shown.filter(r => !taken.has(r));

    out.push(
      {name: 'Pinned', rows: top},
      {name: 'Recent', rows: recent},
      {
        name: 'All',
        rows: [
          ...rest.filter(r => !r.command.unavailable),
          ...rest.filter(r => r.command.unavailable),
        ],
      },
    );
  }

  if (showHidden) {
    const rows = all.filter(r => r.hidden);
    out.push({name: 'Hidden', rows: q ? ranked(rows) : rows});
  }

  return out.filter(s => s.rows.length);
}

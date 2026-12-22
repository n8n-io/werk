import type {
  IssueLinkSource,
  ThreadIssueLink,
} from '@n8n-werk/protocol/host-api/types';

/** Link sources, highest first: one only replaces a link from a source after it. */
const SOURCES: readonly IssueLinkSource[] = [
  'user',
  'start',
  'branch',
  'pr',
  'message',
];

const rank = (source: IssueLinkSource) => SOURCES.indexOf(source);

/** Sources that can change under a link (a renamed branch, an edited PR), so they refresh a link they set. */
const LIVE: ReadonlySet<IssueLinkSource> = new Set(['branch', 'pr']);

/** Whether a link from `source` may replace `current`: a higher source, or a live source refreshing its own link. */
const outranks = (source: IssueLinkSource, current: ThreadIssueLink) =>
  rank(source) < rank(current.source) ||
  (source === current.source && LIVE.has(source));

/**
 * A team key, a dash and a number, not inside a longer word: `flo/cet-1296-foo` and `.../issue/CET-1296/...` hold
 * one, `abcet-12` doesn't hold `CET-12`. Team keys are letters and digits, starting with a letter.
 */
const ISSUE_ID = /(?<![A-Za-z0-9])([A-Za-z][A-Za-z0-9]*)-(\d+)(?![A-Za-z0-9])/g;

/** An issue ID on its own, as the user types it. */
const BARE_ID = /^([A-Za-z][A-Za-z0-9]*-\d+)$/;

/** A Linear issue link: `https://linear.app/<workspace>/issue/CET-1296/optional-slug`. */
const ISSUE_URL =
  /^(?:https?:\/\/)?linear\.app\/[^/\s]+\/issue\/([A-Za-z][A-Za-z0-9]*-\d+)(?:[/?#]\S*)?$/i;

/**
 * The issue IDs in `text` whose team key is one of `teamKeys` (uppercase), uppercased, in order of appearance and
 * each once. Only the user's teams count, so strings like `UTF-8` or `ISO-8601` don't. Linear issue links are
 * found too, as their path holds the ID.
 */
export function issueIdsIn(
  text: string,
  teamKeys: ReadonlySet<string>,
): string[] {
  const found = new Set<string>();

  for (const [, key = '', num] of text.matchAll(ISSUE_ID)) {
    const team = key.toUpperCase();
    if (teamKeys.has(team)) found.add(`${team}-${num}`);
  }

  return [...found];
}

/** The issue ID the user gave, as an ID (`cet-1296`) or a Linear issue link, uppercased; null for anything else. */
export function parseIssueRef(input: string): string | null {
  const trimmed = input.trim();
  const id = BARE_ID.exec(trimmed)?.[1] ?? ISSUE_URL.exec(trimmed)?.[1];

  return id ? id.toUpperCase() : null;
}

/**
 * The link a thread should have, given the one it has and the first issue ID each automatic source found now. The
 * highest source with an ID wins, but only over a link from a lower source: a link stays while a higher source set
 * it, a branch or PR link follows its branch or PR, and one the user set (or unlinked) is never replaced. Returns `current` itself when nothing
 * changes, so callers can tell by reference.
 */
export function nextLink(
  current: ThreadIssueLink | undefined,
  candidates: Partial<Record<IssueLinkSource, string>>,
): ThreadIssueLink | undefined {
  if (current?.source === 'user') return current;

  for (const source of SOURCES) {
    const id = candidates[source];
    if (!id) continue;
    if (current && !outranks(source, current)) return current;
    if (current?.source === source && current.id === id) return current;

    return {id, source};
  }

  return current;
}

/** Whether a link from `source` could replace `current`, so the caller knows whether to look for one at all. */
export function couldReplace(
  current: ThreadIssueLink | undefined,
  source: IssueLinkSource,
): boolean {
  return !current || outranks(source, current);
}

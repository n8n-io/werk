import {clip} from '../../../shared/text.ts';

const MAX_SHOWN_MATCH_LINES = 10;
const MAX_HINT_LINE_CHARS = 120;
const MIN_SIMILARITY = 0.4;

/** 1-based line numbers where each non-overlapping occurrence of `needle` starts in `text`. */
export function matchLineNumbers(text: string, needle: string): number[] {
  if (!needle) return [];
  const lines: number[] = [];
  let pos = 0;
  let line = 1;
  let lastCounted = 0;

  while (pos <= text.length) {
    const idx = text.indexOf(needle, pos);
    if (idx === -1) break;

    for (let i = lastCounted; i < idx; i++) {
      if (text.charCodeAt(i) === 10) line++;
    }

    lastCounted = idx;
    lines.push(line);
    pos = idx + needle.length;
  }

  return lines;
}

/** Formats 1-based match line numbers cleanly, e.g. `at lines 42, 87` or `at line 1`. */
export function formatMatchLines(lines: readonly number[]): string {
  const unique = [...new Set(lines)];
  if (unique.length === 0) return '';
  if (unique.length === 1) return `at line ${unique[0]}`;
  const shown = unique.slice(0, MAX_SHOWN_MATCH_LINES);
  const more = unique.length - shown.length;

  return `at lines ${shown.join(', ')}${more > 0 ? `, … (+${more} more)` : ''}`;
}

/**
 * Finds the line in `text` closest to `needle`'s first non-empty line, to help the model diagnose why an exact edit
 * failed (indentation drift, typo, stale code). Returns `undefined` when no line is reasonably close.
 */
export function nearestLineHint(
  text: string,
  needle: string,
): string | undefined {
  const needleLines = needle.split('\n');
  const anchorIdx = needleLines.findIndex(l => l.trim().length > 0);
  const anchorRaw =
    anchorIdx === -1 ? needleLines[0]! : needleLines[anchorIdx]!;

  const anchor = anchorRaw.trim();
  if (!anchor) return undefined;

  const anchorLower = anchor.toLowerCase();
  const fileLines = text.split('\n');
  let bestScore = 0;
  let bestLine = -1;

  for (let i = 0; i < fileLines.length; i++) {
    const candidate = fileLines[i]!.trim();
    if (!candidate) continue;

    let score = lineSimilarity(anchor, anchorLower, candidate);

    // For multi-line needles, break ties (and boost true blocks) by checking how many subsequent lines also match.
    if (score >= 0.7 && needleLines.length > 1) {
      let matchedFollowing = 0;
      let checkedFollowing = 0;

      for (
        let k = anchorIdx + 1;
        k < needleLines.length && k - anchorIdx <= 5;
        k++
      ) {
        const expected = needleLines[k]!.trim();
        if (!expected) continue;
        checkedFollowing++;
        const actual = fileLines[i + (k - anchorIdx)]?.trim();
        if (actual === expected) matchedFollowing++;
      }

      if (checkedFollowing > 0) {
        score += 0.25 * (matchedFollowing / checkedFollowing);
      }
    }

    if (score > bestScore) {
      bestScore = score;
      bestLine = i + 1;
    }
  }

  if (bestLine === -1 || bestScore < MIN_SIMILARITY) return undefined;

  if (needleLines.length <= 1) {
    const snippet = clip(
      fileLines[bestLine - 1]!.trimEnd(),
      MAX_HINT_LINE_CHARS,
    );

    return `Nearest match at line ${bestLine}: ${snippet}`;
  }

  const startIdx = Math.max(0, bestLine - 1 - anchorIdx);
  const windowSize = Math.min(Math.max(needleLines.length, 3), 6);
  const endIdx = Math.min(fileLines.length, startIdx + windowSize);
  const lines = fileLines
    .slice(startIdx, endIdx)
    .map(
      (line, offset) =>
        `  ${startIdx + offset + 1}|${clip(line.trimEnd(), MAX_HINT_LINE_CHARS)}`,
    );

  // endIdx is exclusive in slice(), so it equals the last 1-based line number shown.
  return `Nearest match at lines ${startIdx + 1}-${endIdx}:\n${lines.join('\n')}`;
}

function lineSimilarity(
  anchor: string,
  anchorLower: string,
  candidate: string,
): number {
  if (candidate === anchor) return 1;
  const candLower = candidate.toLowerCase();
  if (candLower === anchorLower) return 0.95;

  const shorter = Math.min(anchorLower.length, candLower.length);
  const longer = Math.max(anchorLower.length, candLower.length);

  if (
    shorter >= 4 &&
    (candLower.includes(anchorLower) || anchorLower.includes(candLower))
  ) {
    return 0.7 + 0.25 * (shorter / longer);
  }

  // Cap string length for bigram Dice so minified lines stay fast.
  return bigramDice(anchorLower.slice(0, 200), candLower.slice(0, 200));
}

function bigramDice(a: string, b: string): number {
  if (a === b) return 1;
  if (a.length < 2 || b.length < 2) return 0;

  const counts = new Map<string, number>();

  for (let i = 0; i < a.length - 1; i++) {
    const bg = a.slice(i, i + 2);
    counts.set(bg, (counts.get(bg) ?? 0) + 1);
  }

  let hits = 0;

  for (let i = 0; i < b.length - 1; i++) {
    const bg = b.slice(i, i + 2);
    const n = counts.get(bg) ?? 0;

    if (n > 0) {
      hits++;
      counts.set(bg, n - 1);
    }
  }

  return (2 * hits) / (a.length - 1 + b.length - 1);
}

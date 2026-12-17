/**
 * The quoted ranges, painted in the transcript with the CSS Custom Highlight API (`::highlight(quote)` in base.css)
 * without touching its DOM. Ranges live only here: the saved quote keeps an anchor, and a range that went stale (the
 * row re-rendered, the thread was left and opened again, the app reloaded) is found again from it when its row shows.
 */
import type {SavedQuote} from '@n8n-loop/protocol/host-api/review';

import {reducedMotion} from '../../lib/accessibility';
import {scrollBehavior} from '../../lib/motion';
import {findAnchor, itemElements, stillThere} from './sources';

const ranges = new Map<string, Range>();
let quotes: SavedQuote[] = [];
let draft: Range | null = null;

const supported = () => typeof CSS !== 'undefined' && 'highlights' in CSS;

/** The range a quote was just made from, so it's highlighted at once without looking for it. */
export function keepRange(id: string, range: Range): void {
  ranges.set(id, range);
  // The sync that follows finds it already there and unchanged, so it would never paint it.
  paint(true);
}

/** The range a comment is being written on, highlighted like a saved one until it's added or dropped. */
export function setDraftRange(range: Range | null): void {
  draft = range;
  paint(true);
}

/** Takes the thread's quotes as they are now, and highlights the ones on screen. */
export function syncHighlights(next: SavedQuote[]): void {
  quotes = next;
  refresh();
}

/**
 * Checks each quote's range is still on the page, finding it again from its anchor where it isn't; repaints only when
 * something changed, since this runs as the transcript changes, e.g. each frame a reply streams.
 */
export function refresh(): void {
  let changed = false;
  const ids = new Set(quotes.map(q => q.id));

  for (const id of ranges.keys())
    if (!ids.has(id)) {
      ranges.delete(id);
      changed = true;
    }

  for (const q of quotes) {
    const had = ranges.get(q.id);
    if (had && stillThere(had, q.anchor)) continue;
    const found = q.anchor ? findAnchor(q.anchor) : null;
    if (found) ranges.set(q.id, found);
    else ranges.delete(q.id);
    if (found || had) changed = true;
  }

  paint(changed);
}

function paint(changed: boolean) {
  if (!supported() || !changed) return;
  const painted = [...ranges.values()];
  if (draft) painted.push(draft);
  if (painted.length) CSS.highlights.set('quote', new Highlight(...painted));
  else CSS.highlights.delete('quote');
}

/** Whether any quote could be on screen: only then is the transcript watched for its rows changing. */
export const anyAnchored = () => quotes.some(q => q.anchor);

/** The quote highlighted at a point on screen, for a click on it. */
export function quoteAt(x: number, y: number): string | null {
  for (const [id, range] of ranges)
    for (const r of range.getClientRects())
      if (x >= r.left && x <= r.right && y >= r.top && y <= r.bottom) return id;

  return null;
}

let flashTimer = 0;

/**
 * Scrolls to a quote in the transcript and flashes its highlight. One with no text to find (a command's output, drawn
 * by the terminal) scrolls to its row.
 */
export function reveal(q: SavedQuote): void {
  refresh();
  const range = ranges.get(q.id);
  const el = range
    ? range.startContainer instanceof Element
      ? range.startContainer
      : range.startContainer.parentElement
    : q.anchor
      ? itemElements(q.anchor.itemId)[0]
      : undefined;

  if (!el) return;
  // A tool row's output lives in a <details>: open it again if it was closed since.
  const details = el.closest('details');
  if (details && !details.open) details.open = true;
  el.scrollIntoView({block: 'center', behavior: scrollBehavior()});
  if (reducedMotion() || !range || !supported()) return;
  CSS.highlights.set('quote-flash', new Highlight(range));
  clearTimeout(flashTimer);
  flashTimer = window.setTimeout(
    () => CSS.highlights.delete('quote-flash'),
    900,
  );
}

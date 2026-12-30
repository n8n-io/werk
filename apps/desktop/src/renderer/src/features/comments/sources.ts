/**
 * What a selection in the transcript is of, read from the tags its rows carry: `data-quote` on replies and messages,
 * `data-quote-tool` on tool rows, `data-view` on cards, and `data-quote-item` on each, so the selection can be found
 * again after a reload.
 */
import type {SavedQuote} from '@n8n-werk/protocol/host-api/review';

import {describeQuote, type QuoteWhere} from '@/lib/comments-message';
import {
  clampRangeToContainer,
  effectiveSelectionRange,
} from '@/lib/selection-range';

import type {QuoteSource} from './offer';
import {expandRangeFilePaths} from './reply-copy';

type Anchor = NonNullable<SavedQuote['anchor']>;

const elementOf = (n: Node) => (n instanceof Element ? n : n.parentElement);

/** A selection that starts mid-line loses that line's indent; take the same off the lines under it so they line up. */
function dedent(code: string) {
  const [first, ...rest] = code.split('\n');
  if (/^\s/.test(first!) || rest.length === 0) return code;
  const indents = rest.filter(l => l.trim()).map(l => /^ */.exec(l)![0].length);

  if (indents.length === 0) return code;
  const indent = Math.min(...indents);

  return [first, ...rest.map(l => l.slice(indent))].join('\n');
}

const tidy = (text: string) => text.replace(/\n{3,}/g, '\n\n').trim();

/** A long command or path cut down for a label. */
const short = (text: string, max = 60) =>
  text.length > max ? `${text.slice(0, max - 1)}…` : text;

const source = (
  where: QuoteWhere,
  rest: Omit<QuoteSource, 'kind' | 'label' | 'heading'>,
): QuoteSource => ({
  kind: where.kind,
  ...describeQuote(where),
  ...rest,
});

/** What a selection is of and how to find it again; null when it isn't in something that can be quoted. */
export function sourceOf(rawRange: Range): QuoteSource | null {
  const matched = effectiveSelectionRange(
    rawRange,
    '[data-quote-tool], [data-view], [data-quote]',
  );

  const range = matched ? matched.range : rawRange;
  const el = elementOf(range.commonAncestorContainer);
  if (!el || el.closest('[data-quote-ui], input, textarea')) return null;
  const raw = range.toString();
  const text = tidy(expandRangeFilePaths(range, raw));
  if (!text) return null;
  const anchor = anchorOf(range, raw);

  const tool = el.closest<HTMLElement>('[data-quote-tool]');

  if (tool) {
    const subject = short(
      tool.dataset.quoteSubject || tool.dataset.quoteTool || 'tool',
    );

    const startSummary = elementOf(rawRange.startContainer)?.closest('summary');
    const onRow = Boolean(
      el.closest('summary') ||
      (startSummary && clampRangeToContainer(rawRange, startSummary)),
    );

    const what =
      tool.dataset.quoteTool === 'run_command'
        ? onRow
          ? 'command'
          : 'output'
        : 'result';

    return source({kind: 'tool', subject, what}, {quote: text, anchor});
  }

  const view = el.closest<HTMLElement>('[data-view]');
  if (view)
    return source(
      {kind: 'view', title: view.dataset.quoteTitle || 'View'},
      {quote: text, anchor},
    );

  const tagged = el.closest<HTMLElement>('[data-quote]');
  if (!tagged) return null;
  const block = el.closest<HTMLElement>('[data-lang], pre');
  const code =
    block && tagged.contains(block)
      ? {
          text: dedent(raw.replace(/^\n+|\n+$/g, '')),
          ...(block.dataset.lang ? {lang: block.dataset.lang} : {}),
        }
      : undefined;

  const quote = code ? '' : text;

  switch (tagged.dataset.quote) {
    case 'reply': {
      const bot =
        tagged.closest<HTMLElement>('[data-quote-bot]')?.dataset.quoteBot;

      return source({kind: 'reply', bot}, {quote, code, anchor});
    }

    case 'message':
      return source({kind: 'message'}, {quote, code, anchor});
    case 'bot':
      return source(
        {kind: 'bot', from: tagged.dataset.quoteFrom || 'another bot'},
        {quote, code, anchor},
      );
    default:
      return null;
  }
}

/** The text nodes under an element, in order, each with where it starts in their joined text. */
function textNodes(root: Element): {node: Text; start: number}[] {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const out: {node: Text; start: number}[] = [];
  let at = 0;

  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    out.push({node: n as Text, start: at});
    at += (n as Text).data.length;
  }

  return out;
}

const ANCHOR_MAX = 50_000;

/** Where a selection is: the transcript item it's in, how far into the item's text it starts, and its text. */
function anchorOf(range: Range, text: string): Anchor | undefined {
  const item = elementOf(range.commonAncestorContainer)?.closest<HTMLElement>(
    '[data-quote-item]',
  );

  if (!item || text.length > ANCHOR_MAX) return undefined;
  const before = document.createRange();
  before.setStart(item, 0);
  before.setEnd(range.startContainer, range.startOffset);

  return {
    itemId: stableId(item),
    start: before.toString().length,
    text,
  };
}

/**
 * Replies and messages get ids from a counter that starts again each time a thread loads, so they're saved by where
 * they are instead: the turn, and which quotable item in it, e.g. "turn:3:1". Tool calls and cards keep their own ids.
 */
const LOCAL_ID = /^local-\d+$/;
const BY_PLACE = /^turn:(\d+):(\d+)$/;

function stableId(item: HTMLElement): string {
  const id = item.dataset.quoteItem!;
  const turn = item.closest<HTMLElement>('[data-turn]');
  if (!LOCAL_ID.test(id) || !turn) return id;
  const n = [...turn.querySelectorAll('[data-quote-item]')].indexOf(item);

  return `turn:${turn.dataset.turn}:${n}`;
}

/** An item in the transcript by its saved id; there may be more than one where the same thread shows twice. */
export function itemElements(itemId: string): HTMLElement[] {
  const place = BY_PLACE.exec(itemId);

  if (place)
    return [
      ...document.querySelectorAll<HTMLElement>(`[data-turn="${place[1]}"]`),
    ].flatMap(turn => {
      const item =
        turn.querySelectorAll<HTMLElement>('[data-quote-item]')[
          Number(place[2])
        ];

      return item ? [item] : [];
    });

  return [
    ...document.querySelectorAll<HTMLElement>(
      `[data-quote-item="${CSS.escape(itemId)}"]`,
    ),
  ];
}

/**
 * The range an anchor points at, if its item is on screen and still has the text: where it was, or else the first
 * place the text is. Null when the item isn't rendered (folded, scrolled out of what's loaded) or changed.
 */
export function findAnchor(anchor: Anchor): Range | null {
  if (!anchor.text) return null;

  for (const item of itemElements(anchor.itemId)) {
    const nodes = textNodes(item);
    const all = nodes.map(n => n.node.data).join('');
    let start = anchor.start;
    if (all.slice(start, start + anchor.text.length) !== anchor.text)
      start = all.indexOf(anchor.text);
    if (start === -1) continue;
    const end = start + anchor.text.length;
    const from = nodes.findLast(n => n.start <= start)!;
    const to = nodes.findLast(n => n.start < end)!;
    const range = document.createRange();
    range.setStart(from.node, start - from.start);
    range.setEnd(to.node, end - to.start);

    return range;
  }

  return null;
}

/** Whether a range still points at its quote: its nodes are on the page and hold the same text. */
export function stillThere(range: Range, anchor: Anchor | undefined): boolean {
  return (
    range.startContainer.isConnected &&
    range.endContainer.isConnected &&
    !range.collapsed &&
    (!anchor || range.toString() === anchor.text)
  );
}

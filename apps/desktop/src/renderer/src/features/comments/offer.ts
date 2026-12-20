/**
 * Selections the DOM doesn't see: a command's output is drawn by xterm and a file tab is Monaco, each with its own
 * selection. They offer theirs here when the mouse comes up, and the capture layer shows its pill for it as for text.
 */
import type {SavedQuote} from '@n8n-werk/protocol/host-api/review';

/** What a quote is before it has a comment, an id and a time. */
export type QuoteSource = Omit<SavedQuote, 'id' | 'at' | 'comment'>;

export interface OfferedSelection {
  /** Where the selection is on screen now; asked again as the page scrolls. */
  rect: () => DOMRect;
  /** Element whose clipping ancestors bound the selection, when known. */
  anchorEl?: Element;
  /** Exactly what's selected, for Copy. */
  text: string;
  source: QuoteSource;
  /** Drops the selection, once it's been quoted. */
  clear: () => void;
}

const listeners = new Set<(offer: OfferedSelection) => void>();

export function offerSelection(offer: OfferedSelection): void {
  for (const l of listeners) l(offer);
}

export function onOfferedSelection(
  listener: (offer: OfferedSelection) => void,
): () => void {
  listeners.add(listener);

  return () => void listeners.delete(listener);
}

/** Marks an element whose selection is offered rather than read from the DOM, so a mouseup in it is left to it. */
export const OFFERS_SELECTION = 'data-quote-offer';

export interface SelectionQuoteActions {
  quote: () => void;
  comment: () => void;
}

let contextActionsProvider: (() => SelectionQuoteActions | null) | null = null;

export function registerSelectionQuoteActions(
  provider: (() => SelectionQuoteActions | null) | null,
): () => void {
  contextActionsProvider = provider;

  return () => {
    if (contextActionsProvider === provider) contextActionsProvider = null;
  };
}

/**
 * Returns Quote and Comment actions for the current thread-view selection so the right-click context menu can
 * offer the same actions as the selection pill.
 */
export function selectionQuoteActions(): SelectionQuoteActions | null {
  return contextActionsProvider?.() ?? null;
}

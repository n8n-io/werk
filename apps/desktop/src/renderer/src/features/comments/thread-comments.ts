/**
 * A thread's comments: quotes taken from the thread and the Changes page's comments on diff lines, one list in one
 * tray, sent as one message. Both live in the thread's review (useReview), which app.tsx owns and hands down through
 * ThreadCommentsContext; nothing here keeps a copy, so saves can't clobber each other.
 */
import type {SavedQuote} from '@n8n-werk/protocol/host-api/review';
import {createContext, useContext, useSyncExternalStore} from 'react';

import {lineLabel, type ReviewComment} from '@/features/changes/review';
import type {ReviewApi} from '@/features/changes/use-review';
import {
  type CommentsEntry,
  formatCommentsMessage,
} from '@/lib/comments-message';

/** The open thread's review, or null where there's no thread yet (a new thread's page). */
export const ThreadCommentsContext = createContext<ReviewApi | null>(null);

export const useThreadComments = () => useContext(ThreadCommentsContext);

export type TrayItem =
  | {type: 'quote'; id: string; at: number; quote: SavedQuote}
  | {type: 'diff'; id: string; at: number; comment: ReviewComment};

/** Quotes and diff comments together, oldest first; diff comments saved before they had a time come first. */
export function trayItems(review: {
  quotes: SavedQuote[];
  comments: ReviewComment[];
}): TrayItem[] {
  return [
    ...review.comments.map((c): TrayItem => ({
      type: 'diff',
      id: c.id,
      at: c.at ?? 0,
      comment: c,
    })),
    ...review.quotes.map((q): TrayItem => ({
      type: 'quote',
      id: q.id,
      at: q.at,
      quote: q,
    })),
  ].sort((a, b) => a.at - b.at);
}

export const pendingCount = (review: ReviewApi | null) =>
  review ? review.quotes.length + review.comments.length : 0;

/** A diff comment's label in the tray: where it is, as the Changes page says it. */
export const diffLabel = (c: ReviewComment) =>
  `Diff · \`${c.path}\` · ${lineLabel(c).toLowerCase()}`;

function entryOf(item: TrayItem): CommentsEntry {
  if (item.type === 'diff') {
    const c = item.comment;

    return {
      kind: 'diff',
      path: c.path,
      lines: lineLabel(c).toLowerCase(),
      startLine: c.startLine,
      code: c.code,
      text: c.text,
    };
  }

  const q = item.quote;

  return {
    kind: 'quote',
    heading: q.heading,
    quote: q.quote,
    ...(q.code ? {code: {text: q.code.text, lang: q.code.lang}} : {}),
    comment: q.comment,
  };
}

/** Everything pending in the thread as the one message for the agent, with `note` as what goes with it all. */
export function commentsMessage(
  review: {quotes: SavedQuote[]; comments: ReviewComment[]},
  note: string,
): string {
  return formatCommentsMessage({
    note,
    items: trayItems(review).map(entryOf),
  });
}

// ---------------------------------------------------------------------------------------------------------------------
// The tray's fold and the item it's pointing out, shared with the capture layer: a click on a highlight in the
// transcript unfolds the tray and flashes its item.

interface TrayUi {
  open: boolean;
  /** The item flashing, after a click on its highlight. */
  flash: string | null;
  /** The item hovered in either the transcript or the tray, for two-way linking. */
  hover: string | null;
}

let ui: TrayUi = {open: true, flash: null, hover: null};
const listeners = new Set<() => void>();
let flashTimer = 0;

function set(next: Partial<TrayUi>) {
  ui = {...ui, ...next};
  for (const l of listeners) l();
}

export const trayUi = {
  setOpen: (open: boolean) => set({open}),
  setHover: (hover: string | null) => {
    if (ui.hover !== hover) set({hover});
  },
  /** Unfolds the tray and flashes an item in it. */
  point(id: string) {
    set({open: true, flash: id});
    clearTimeout(flashTimer);
    flashTimer = window.setTimeout(() => set({flash: null}), 900);
  },
};

const subscribe = (l: () => void) => {
  listeners.add(l);

  return () => void listeners.delete(l);
};

export const useTrayUi = () => useSyncExternalStore(subscribe, () => ui);

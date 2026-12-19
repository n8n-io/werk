/**
 * Select text anywhere a thread shows (a reply, your message, a bot's message, a tool's output, a card, a file in a
 * side tab), then Quote it into the composer's tray or Comment on it in a box at the selection. It also keeps the
 * transcript's highlights in step with the thread's quotes.
 */
import {
  CheckIcon,
  CopyIcon,
  MessageSquarePlusIcon,
  TextQuoteIcon,
} from 'lucide-react';
import {useCallback, useEffect, useRef, useState, useLayoutEffect} from 'react';
import {createPortal} from 'react-dom';

import {Button} from '@/components/ui/button';
import {keyHint} from '@/lib/shortcut-labels';
import {isShortcut} from '@/lib/shortcuts';
import {cn} from '@/lib/utils';

import {COMMENT_BOX} from './comment-box';
import {CommentEditor} from './comment-editor';
import {
  anyAnchored,
  keepRange,
  quoteAt,
  refresh,
  setDraftRange,
  syncHighlights,
} from './highlights';
import {
  OFFERS_SELECTION,
  type OfferedSelection,
  onOfferedSelection,
  type QuoteSource,
} from './offer';
import {
  type Box,
  clipBox,
  clippingAncestors,
  COMMENT_BOX_SIZE,
  PILL_SIZE,
  placeCommentBox,
  placePill,
  visibleBounds,
} from './position';
import {sourceOf} from './sources';
import {trayUi, useThreadComments} from './thread-comments';

/** A selection the pill or box is for: text in the page (with its range) or one a terminal or editor offered. */
interface Picked {
  rect: () => DOMRect;
  anchorEl?: Element;
  text: string;
  source: QuoteSource;
  range?: Range;
  clear: () => void;
}

type State =
  | (Picked & {
      mode: 'pill' | 'comment';
      threadId: string | null;
      fallbackRect?: Box;
    })
  | null;

const OURS = '[data-quote-ui]';

const isOurs = (t: EventTarget | null) =>
  t instanceof Element && t.closest(OURS) !== null;

function visibleSelection(picked: Picked): {rect: Box; bounds: Box} | null {
  if (
    picked.range &&
    (!picked.range.startContainer.isConnected ||
      !picked.range.endContainer.isConnected)
  )
    return null;

  if (picked.anchorEl && !picked.anchorEl.isConnected) return null;

  let anchor = picked.anchorEl;

  if (!anchor && picked.range) {
    const c = picked.range.commonAncestorContainer;
    anchor = c instanceof Element ? c : (c.parentElement ?? undefined);
  }

  const raw = picked.rect();
  if (raw.width <= 0 || raw.height <= 0) return null;
  const bounds = visibleBounds(clippingAncestors(anchor), {
    width: window.innerWidth,
    height: window.innerHeight,
  });

  if (!bounds) return null;
  const rect = clipBox(raw, bounds);

  return rect ? {rect, bounds} : null;
}

function fromDom(): Picked | null {
  const sel = getSelection();
  if (!sel || sel.isCollapsed || !sel.rangeCount) return null;
  const range = sel.getRangeAt(0).cloneRange();
  const source = sourceOf(range);
  if (!source) return null;

  const picked: Picked = {
    rect: () => range.getBoundingClientRect(),
    text: range.toString(),
    source,
    range,
    clear: () => getSelection()?.removeAllRanges(),
  };

  return visibleSelection(picked) ? picked : null;
}

export function QuoteCapture() {
  const review = useThreadComments();
  const [state, setState] = useState<State>(null);
  const [, setTick] = useState(0);
  const [copied, setCopied] = useState(false);
  const quotes = review?.quotes;
  const threadId = review?.threadId ?? null;
  // Switching threads leaves any previous selection detached from the DOM.
  const active = state && state.threadId === threadId ? state : null;

  const stateRef = useRef(active);
  const reviewRef = useRef(review);
  useLayoutEffect(() => {
    stateRef.current = active;
    reviewRef.current = review;
  });

  useEffect(() => {
    setDraftRange(null);
  }, [threadId]);

  // The highlights follow the thread's quotes, and the transcript: a row re-rendering or scrolling into what's loaded
  // has its quotes found again.
  useEffect(() => {
    syncHighlights(quotes ?? []);
    if (!anyAnchored()) return;
    let frame = 0;
    const observer = new MutationObserver(() => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(refresh);
    });

    observer.observe(document.body, {
      childList: true,
      subtree: true,
      characterData: true,
    });

    return () => {
      observer.disconnect();
      cancelAnimationFrame(frame);
    };
  }, [quotes]);

  const close = useCallback(() => {
    setDraftRange(null);
    setState(null);
  }, []);

  const add = useCallback((picked: Picked, comment: string) => {
    const r = reviewRef.current;
    if (!r) return;
    const made = r.addQuote({...picked.source, comment});
    if (picked.range) keepRange(made.id, picked.range);
  }, []);

  const quote = useCallback(() => {
    const s = stateRef.current;
    if (!s) return;
    add(s, '');
    s.clear();
    setState(null);
  }, [add]);

  // Copies exactly what was selected; the selection stays, the pill says so, then steps aside.
  const copyTimer = useRef(0);
  const flashCopied = useCallback(() => {
    setCopied(true);
    clearTimeout(copyTimer.current);
    copyTimer.current = window.setTimeout(() => {
      setCopied(false);
      setState(s => (s?.mode === 'pill' ? null : s));
    }, 900);
  }, []);

  useEffect(() => () => clearTimeout(copyTimer.current), []);

  const copy = useCallback(() => {
    const s = stateRef.current;
    if (!s) return;
    void navigator.clipboard.writeText(s.text).catch(() => {});
    flashCopied();
  }, [flashCopied]);

  const comment = useCallback(() => {
    const s = stateRef.current;
    if (!s) return;
    if (s.range) setDraftRange(s.range);
    const fallbackRect = visibleSelection(s)?.rect ?? s.fallbackRect;
    const next: State = {...s, mode: 'comment', fallbackRect};
    stateRef.current = next;
    setState(next);
    s.clear();
  }, []);

  useEffect(() => {
    const show = (picked: Picked | null) => {
      if (stateRef.current?.mode === 'comment') return;
      setCopied(false);
      const r = reviewRef.current;
      setState(
        picked && r ? {...picked, mode: 'pill', threadId: r.threadId} : null,
      );
    };

    const offOffers = onOfferedSelection((offer: OfferedSelection) =>
      show(offer),
    );

    // Any context click (right-click, or Ctrl+click on macOS) dismisses the pill and yields to the context menu
    // (either a custom menu or the native default one). Cleared on each press.
    let sawContext = false;

    const onContext = () => {
      sawContext = true;
      if (stateRef.current?.mode === 'pill') setState(null);
    };

    const onUp = (e: MouseEvent) => {
      if (isOurs(e.target)) return;
      // Only a primary-button gesture opens the selection pill; right-click and Ctrl+click belong to context menus.
      if (e.button !== 0 || sawContext) return;
      // A terminal or editor offers its own selection.
      if (
        e.target instanceof Element &&
        e.target.closest(`[${OFFERS_SELECTION}]`)
      )
        return;
      // After the click has settled the selection.
      setTimeout(() => {
        if (sawContext) return;
        show(fromDom());
      });
    };

    const onDown = (e: MouseEvent) => {
      sawContext = false;
      if (isOurs(e.target)) return;
      if (stateRef.current?.mode === 'pill') setState(null);
    };

    const onSelectionChange = () => {
      const s = stateRef.current;
      if (s?.mode !== 'pill' || !s.range) return;
      const sel = getSelection();
      if (!sel || sel.isCollapsed)
        setState(cur => (cur?.mode === 'pill' ? null : cur));
    };

    // A click on a highlight points out its quote in the tray.
    const onClick = (e: MouseEvent) => {
      if (isOurs(e.target) || !reviewRef.current) return;
      if (getSelection()?.isCollapsed === false) return;
      const id = quoteAt(e.clientX, e.clientY);
      if (id) trayUi.point(id);
    };

    const onKey = (e: KeyboardEvent) => {
      if (stateRef.current?.mode !== 'pill') return;
      const t = e.target instanceof HTMLElement ? e.target : null;
      // A view-only terminal keeps focus in its hidden textarea; an editor's own typing is left alone.
      const typing =
        t &&
        (t.isContentEditable || /^(INPUT|TEXTAREA)$/.test(t.tagName)) &&
        !t.closest('[data-quote-terminal]');

      if (typing || e.metaKey || e.ctrlKey || e.altKey) return;

      if (isShortcut('quote-selection', e)) {
        e.preventDefault();
        quote();
      } else if (isShortcut('comment-selection', e)) {
        e.preventDefault();
        comment();
      } else if (e.key === 'Escape') setState(null);
    };

    // ⌘C while the pill is up copies natively; the pill confirms it.
    const onCopy = () => {
      if (stateRef.current?.mode === 'pill') flashCopied();
    };

    // Keep the pill and box on their selection while the page scrolls.
    let frame = 0;

    const onScroll = () => {
      if (!stateRef.current) return;
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => setTick(n => n + 1));
    };

    document.addEventListener('contextmenu', onContext);
    document.addEventListener('mouseup', onUp);
    document.addEventListener('mousedown', onDown);
    document.addEventListener('selectionchange', onSelectionChange);
    document.addEventListener('click', onClick);
    document.addEventListener('keydown', onKey);
    document.addEventListener('scroll', onScroll, true);
    window.addEventListener('resize', onScroll);
    document.addEventListener('copy', onCopy);

    return () => {
      offOffers();
      cancelAnimationFrame(frame);
      document.removeEventListener('contextmenu', onContext);
      document.removeEventListener('mouseup', onUp);
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('selectionchange', onSelectionChange);
      document.removeEventListener('click', onClick);
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('scroll', onScroll, true);
      window.removeEventListener('resize', onScroll);
      document.removeEventListener('copy', onCopy);
    };
  }, [quote, comment, flashCopied]);

  // Nowhere to put a quote without a thread (a new thread's page).
  if (!active || !review) return null;
  const live = visibleSelection(active);
  if (active.mode === 'pill' && !live) return null;

  const rect = live?.rect ?? active.fallbackRect;
  if (!rect) return null;

  return createPortal(
    active.mode === 'pill' ? (
      <Pill
        rect={rect}
        bounds={live?.bounds}
        copied={copied}
        onQuote={quote}
        onComment={comment}
        onCopy={copy}
      />
    ) : (
      <CommentBox
        rect={rect}
        bounds={live?.bounds}
        source={active.source}
        onCancel={close}
        onSave={text => {
          add(active, text);
          close();
        }}
      />
    ),
    document.body,
  );
}

const KEY = 'ml-1 font-sans text-[11px] font-normal text-muted-soft';

function Pill({
  rect,
  bounds,
  copied,
  onQuote,
  onComment,
  onCopy,
}: {
  rect: Box;
  bounds?: Box | null;
  copied: boolean;
  onQuote: () => void;
  onComment: () => void;
  onCopy: () => void;
}) {
  const pos = placePill(
    rect,
    {
      width: window.innerWidth,
      height: window.innerHeight,
    },
    PILL_SIZE,
    bounds,
  );

  return (
    <div
      data-quote-ui
      // Keeps the selection: a primary press on the pill would otherwise clear it before the click.
      onMouseDown={e => {
        if (e.button === 0) e.preventDefault();
      }}
      style={{
        top: pos.top,
        left: pos.left,
        width: PILL_SIZE.width,
      }}
      className="fixed z-50 flex animate-in items-center gap-0.5 rounded-full border border-hairline bg-surface p-0.5 shadow-(--shadow-md) duration-100 fade-in-0 zoom-in-95"
    >
      <Button
        variant="ghost"
        size="sm"
        className="flex-1 rounded-full text-ink"
        onClick={onQuote}
      >
        <TextQuoteIcon className="text-muted-ink" />
        Quote
        <kbd className={KEY}>Q</kbd>
      </Button>
      <span className="h-4 w-px bg-hairline" aria-hidden />
      <Button
        variant="ghost"
        size="sm"
        className="flex-1 rounded-full text-ink"
        onClick={onComment}
      >
        <MessageSquarePlusIcon className="text-muted-ink" />
        Comment
        <kbd className={KEY}>C</kbd>
      </Button>
      <span className="h-4 w-px bg-hairline" aria-hidden />
      <Button
        variant="ghost"
        size="sm"
        className="flex-1 rounded-full text-ink"
        onClick={onCopy}
      >
        {copied ? (
          <CheckIcon className="text-muted-ink" />
        ) : (
          <CopyIcon className="text-muted-ink" />
        )}
        {copied ? 'Copied' : 'Copy'}
        {!copied && <kbd className={KEY}>{keyHint('C')}</kbd>}
      </Button>
    </div>
  );
}

function CommentBox({
  rect,
  bounds,
  source,
  onSave,
  onCancel,
}: {
  rect: Box;
  bounds?: Box | null;
  source: QuoteSource;
  onSave: (text: string) => void;
  onCancel: () => void;
}) {
  const pos = placeCommentBox(
    rect,
    {
      width: window.innerWidth,
      height: window.innerHeight,
    },
    COMMENT_BOX_SIZE,
    bounds,
  );

  return (
    <div
      data-quote-ui
      style={{
        left: pos.left,
        width: COMMENT_BOX_SIZE.width,
        ...(pos.top !== undefined ? {top: pos.top} : {bottom: pos.bottom}),
      }}
      className={cn(
        'fixed z-50 animate-in duration-100 fade-in-0',
        COMMENT_BOX,
      )}
    >
      <CommentEditor
        quote={source.quote}
        code={source.code}
        onSave={onSave}
        onCancel={onCancel}
      />
    </div>
  );
}

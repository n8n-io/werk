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
import {QuoteExcerpt} from './quote-excerpt';
import {sourceOf} from './sources';
import {trayUi, useThreadComments} from './thread-comments';

/** A selection the pill or box is for: text in the page (with its range) or one a terminal or editor offered. */
interface Picked {
  rect: () => DOMRect;
  text: string;
  source: QuoteSource;
  range?: Range;
  clear: () => void;
}

type State = (Picked & {mode: 'pill' | 'comment'}) | null;

const OURS = '[data-quote-ui]';

const isOurs = (t: EventTarget | null) =>
  t instanceof Element && t.closest(OURS) !== null;

function fromDom(): Picked | null {
  const sel = getSelection();
  if (!sel || sel.isCollapsed || !sel.rangeCount) return null;
  const range = sel.getRangeAt(0).cloneRange();
  const source = sourceOf(range);

  return source
    ? {
        rect: () => range.getBoundingClientRect(),
        text: range.toString(),
        source,
        range,
        clear: () => getSelection()?.removeAllRanges(),
      }
    : null;
}

export function QuoteCapture() {
  const review = useThreadComments();
  const [state, setState] = useState<State>(null);
  const [, setTick] = useState(0);
  const [copied, setCopied] = useState(false);
  const stateRef = useRef(state);
  const reviewRef = useRef(review);
  useLayoutEffect(() => {
    stateRef.current = state;
    reviewRef.current = review;
  });

  const quotes = review?.quotes;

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
    s.clear();
    setState({...s, mode: 'comment'});
  }, []);

  useEffect(() => {
    const show = (picked: Picked | null) => {
      if (stateRef.current?.mode === 'comment') return;
      setCopied(false);
      setState(picked && reviewRef.current ? {...picked, mode: 'pill'} : null);
    };

    const offOffers = onOfferedSelection((offer: OfferedSelection) =>
      show(offer),
    );

    // The context click of the current press (right-click, or Ctrl+click on macOS), to tell whether it opened a menu
    // (one prevents the default, the browser's own menu). Cleared on each press.
    let lastContext: MouseEvent | null = null;

    const onContext = (e: MouseEvent) => {
      lastContext = e;
    };

    const onUp = (e: MouseEvent) => {
      if (isOurs(e.target)) return;
      // A terminal or editor offers its own selection.
      if (
        e.target instanceof Element &&
        e.target.closest(`[${OFFERS_SELECTION}]`)
      )
        return;
      // After the click has settled the selection.
      setTimeout(() => {
        // On macOS a context click selects the word or link under it. When it opened a menu (a link's, a file's), that
        // selection isn't text to quote, and the pill's Copy would copy a link's text instead of its address. Not
        // keyed on the button: a Ctrl+click is a context click whose mouseup reports the left button.
        if (lastContext?.defaultPrevented) return;
        show(fromDom());
      });
    };

    const onDown = (e: MouseEvent) => {
      lastContext = null;
      if (isOurs(e.target)) return;
      if (stateRef.current?.mode === 'pill') setState(null);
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

      if (e.key === 'q') {
        e.preventDefault();
        quote();
      } else if (e.key === 'c') {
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
    document.addEventListener('click', onClick);
    document.addEventListener('keydown', onKey);
    document.addEventListener('scroll', onScroll, true);
    document.addEventListener('copy', onCopy);

    return () => {
      offOffers();
      cancelAnimationFrame(frame);
      document.removeEventListener('contextmenu', onContext);
      document.removeEventListener('mouseup', onUp);
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('click', onClick);
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('scroll', onScroll, true);
      document.removeEventListener('copy', onCopy);
    };
  }, [quote, comment, flashCopied]);

  // Nowhere to put a quote without a thread (a new thread's page).
  if (!state || !review) return null;
  const rect = state.rect();

  return createPortal(
    state.mode === 'pill' ? (
      <Pill
        rect={rect}
        copied={copied}
        onQuote={quote}
        onComment={comment}
        onCopy={copy}
      />
    ) : (
      <CommentBox
        rect={rect}
        source={state.source}
        onCancel={close}
        onSave={text => {
          add(state, text);
          close();
        }}
      />
    ),
    document.body,
  );
}

const clampX = (x: number, w: number) =>
  Math.max(12, Math.min(x, window.innerWidth - w - 12));

const KEY = 'ml-1 font-sans text-[11px] font-normal text-muted-soft';

function Pill({
  rect,
  copied,
  onQuote,
  onComment,
  onCopy,
}: {
  rect: DOMRect;
  copied: boolean;
  onQuote: () => void;
  onComment: () => void;
  onCopy: () => void;
}) {
  const W = 328;

  return (
    <div
      data-quote-ui
      // Keeps the selection: a press on the pill would otherwise clear it before the click.
      onMouseDown={e => e.preventDefault()}
      style={{
        top: Math.max(8, rect.top - 42),
        left: clampX(rect.left + rect.width / 2 - W / 2, W),
        width: W,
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
        {!copied && <kbd className={KEY}>⌘C</kbd>}
      </Button>
    </div>
  );
}

function CommentBox({
  rect,
  source,
  onSave,
  onCancel,
}: {
  rect: DOMRect;
  source: QuoteSource;
  onSave: (text: string) => void;
  onCancel: () => void;
}) {
  const [text, setText] = useState('');
  const W = 360;
  const below = rect.bottom + 230 < window.innerHeight;

  const submit = () => {
    if (text.trim()) onSave(text.trim());
  };

  return (
    <div
      data-quote-ui
      style={{
        left: clampX(rect.left, W),
        width: W,
        ...(below
          ? {top: rect.bottom + 8}
          : {bottom: window.innerHeight - rect.top + 8}),
      }}
      className="fixed z-50 flex animate-in flex-col gap-2 rounded-[16px] border border-hairline bg-surface pt-3 pr-3 pb-2 pl-4 shadow-(--shadow-md) duration-100 fade-in-0 focus-within:border-hairline-strong/30"
    >
      <QuoteExcerpt quote={source.quote} code={source.code} />
      <textarea
        autoFocus
        value={text}
        rows={2}
        placeholder="Add a comment…"
        className="block min-h-[44px] w-full resize-none bg-transparent text-ink outline-none placeholder:text-muted-soft [field-sizing:content]"
        onChange={e => setText(e.target.value)}
        onKeyDown={e => {
          if (e.key === 'Enter' && !e.shiftKey) {
            e.preventDefault();
            submit();
          }

          if (e.key === 'Escape') onCancel();
        }}
      />
      <div className="flex items-center gap-1.5">
        <span className="type-caption text-muted-soft">
          ↵ to add · Esc to cancel
        </span>
        <Button
          variant="ghost"
          size="sm"
          className="ml-auto rounded-full text-muted-ink"
          onClick={onCancel}
        >
          Cancel
        </Button>
        <Button
          size="sm"
          className="rounded-full px-3.5"
          disabled={!text.trim()}
          onClick={submit}
        >
          Add
        </Button>
      </div>
    </div>
  );
}

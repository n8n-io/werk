import type {ISearchOptions, SearchAddon} from '@xterm/addon-search';
import {
  CaseSensitiveIcon,
  ChevronDownIcon,
  ChevronUpIcon,
  RegexIcon,
  XIcon,
} from 'lucide-react';
import {useEffect, useRef, useState} from 'react';

import {cn} from '@/lib/utils';

const SEARCH_DECORATIONS: NonNullable<ISearchOptions['decorations']> = {
  matchBackground: '#665c00',
  matchBorder: '#b59f00',
  matchOverviewRuler: '#b59f00',
  activeMatchBackground: '#b58900',
  activeMatchBorder: '#f5d90a',
  activeMatchColorOverviewRuler: '#f5d90a',
};

/**
 * Compact floating search bar for an interactive terminal (Cmd+F / Ctrl+Shift+F).
 */
export function TerminalSearchBar({
  addon,
  open,
  focusTick,
  onClose,
}: {
  addon: SearchAddon | null;
  open: boolean;
  focusTick: number;
  onClose: () => void;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState('');
  const [caseSensitive, setCaseSensitive] = useState(false);
  const [regex, setRegex] = useState(false);
  const [results, setResults] = useState<{index: number; count: number}>({
    index: -1,
    count: 0,
  });

  useEffect(() => {
    if (!addon) return;
    const sub = addon.onDidChangeResults(e => {
      setResults({index: e.resultIndex, count: e.resultCount});
    });

    return () => sub.dispose();
  }, [addon]);

  useEffect(() => {
    if (!open) return;
    const el = inputRef.current;

    if (el) {
      el.focus();
      el.select();
    }
  }, [open, focusTick]);

  const options = (incremental = false): ISearchOptions => ({
    caseSensitive,
    regex,
    incremental,
    decorations: SEARCH_DECORATIONS,
  });

  useEffect(() => {
    if (!addon) return;

    if (!open || !query) {
      addon.clearDecorations();
      setResults({index: -1, count: 0});

      return;
    }

    try {
      addon.findNext(query, options(true));
    } catch {
      // Invalid regex while typing; clear stale highlights silently.
      addon.clearDecorations();
      setResults({index: -1, count: 0});
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [addon, open, query, caseSensitive, regex]);

  if (!open) return null;

  const findNext = () => {
    if (!addon || !query) return;

    try {
      addon.findNext(query, options(false));
    } catch {
      // Ignore invalid regex.
    }
  };

  const findPrev = () => {
    if (!addon || !query) return;

    try {
      addon.findPrevious(query, options(false));
    } catch {
      // Ignore invalid regex.
    }
  };

  const countLabel = !query
    ? ''
    : results.count === 0
      ? 'No results'
      : results.index >= 0
        ? `${results.index + 1} of ${results.count}`
        : `${results.count}+`;

  return (
    <div
      className="absolute top-2 right-4 z-20 flex items-center gap-1 rounded-[7px] border border-hairline bg-surface px-2 py-1 shadow-md"
      role="search"
      aria-label="Find in terminal"
    >
      <input
        dir="auto"
        ref={inputRef}
        type="text"
        value={query}
        onChange={e => setQuery(e.target.value)}
        onKeyDown={e => {
          if (e.key === 'Escape') {
            e.preventDefault();
            onClose();
          } else if (e.key === 'Enter') {
            e.preventDefault();
            if (e.shiftKey) findPrev();
            else findNext();
          }
        }}
        placeholder="Find…"
        aria-label="Find in terminal"
        className="w-44 bg-transparent text-xs text-ink outline-none placeholder:text-muted-soft"
      />
      {countLabel && (
        <span className="min-w-12 text-right font-mono text-[11px] text-muted-soft tabular-nums">
          {countLabel}
        </span>
      )}
      <button
        type="button"
        aria-label="Match case"
        aria-pressed={caseSensitive}
        title="Match case"
        onClick={() => setCaseSensitive(v => !v)}
        className={cn(
          'flex size-6 items-center justify-center rounded-[4px] text-muted-ink transition-colors hover:bg-floor-hover hover:text-ink',
          caseSensitive && 'bg-selected text-ink',
        )}
      >
        <CaseSensitiveIcon size={14} />
      </button>
      <button
        type="button"
        aria-label="Use regular expression"
        aria-pressed={regex}
        title="Use regular expression"
        onClick={() => setRegex(v => !v)}
        className={cn(
          'flex size-6 items-center justify-center rounded-[4px] text-muted-ink transition-colors hover:bg-floor-hover hover:text-ink',
          regex && 'bg-selected text-ink',
        )}
      >
        <RegexIcon size={14} />
      </button>
      <button
        type="button"
        aria-label="Previous match"
        title="Previous match (Shift+Enter)"
        onClick={findPrev}
        disabled={!query}
        className="flex size-6 items-center justify-center rounded-[4px] text-muted-ink transition-colors hover:bg-floor-hover hover:text-ink disabled:opacity-40"
      >
        <ChevronUpIcon size={14} />
      </button>
      <button
        type="button"
        aria-label="Next match"
        title="Next match (Enter)"
        onClick={findNext}
        disabled={!query}
        className="flex size-6 items-center justify-center rounded-[4px] text-muted-ink transition-colors hover:bg-floor-hover hover:text-ink disabled:opacity-40"
      >
        <ChevronDownIcon size={14} />
      </button>
      <button
        type="button"
        aria-label="Close find"
        title="Close (Esc)"
        onClick={onClose}
        className="flex size-6 items-center justify-center rounded-[4px] text-muted-ink transition-colors hover:bg-floor-hover hover:text-ink"
      >
        <XIcon size={13} />
      </button>
    </div>
  );
}

import {cn} from 'cn';
import {ChevronDownIcon, ChevronRightIcon} from 'lucide-react';
import {
  Fragment,
  type ReactNode,
  type Ref,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from 'react';

import {
  CommandFooter,
  CommandItem,
  CommandLabel,
  CommandMeta,
  CommandNote,
  CommandSearch,
} from '@/components/ui/command';
import {Dialog, DialogContent} from '@/components/ui/dialog';

/** One row of the palette. Give `items` instead of `run` to open a nested list (e.g. the model picker). */
export interface PaletteCommand {
  id: string;
  group: string;
  label: string;
  labelClassName?: string;
  icon?: ReactNode;
  /** Shown on the right: a shortcut, a project name, the current value. */
  meta?: ReactNode;
  /**
   * Shown instead of `meta` while something is typed. Matches are ranked across groups without their headings, so a
   * row whose group says where it is (a thread under its project) can say it here instead.
   */
  searchMeta?: ReactNode;
  keywords?: string;
  run?: () => void;
  /** In a nested list: after `run`, go back to the list above instead of closing the palette. */
  back?: boolean;
  items?: () => PaletteCommand[] | Promise<PaletteCommand[]>;
  /** A picker with its own search and keys. */
  panel?: (props: {back: () => void}) => ReactNode;
  /** Search placeholder once `items` is open. */
  placeholder?: string;
  /**
   * Once `items` is open, more rows for what's typed, found elsewhere (the explorer searches file contents). Shown
   * under the filtered items, under their own group's header.
   */
  search?: (query: string) => Promise<PaletteCommand[]>;
  /** Once `items` is open and empty, what to type, e.g. "Type to search inside files." */
  emptyHint?: string;
  /** Hidden until something is typed: rows also reachable through a group, like each thread under "Threads". */
  searchOnly?: boolean;
  /**
   * Matches only when what's typed appears whole in the label or keywords, not letter by letter: for rows with long
   * keyword lists (each settings tab), which a scattered-letters match would find for almost anything.
   */
  wholeWords?: boolean;
  /** A second, quieter line under the label, e.g. where a code match is. */
  detail?: ReactNode;
  /** More to show under the row when it's expanded (Tab, or its chevron), e.g. the code around a match. */
  expand?: () => Promise<ReactNode>;
}

/** The palette's look, shared with other ⌘K-style dialogs (the new worktree one). */
export const paletteOverlayClass =
  'bg-black/15 backdrop-blur-[2px] dark:bg-black/45';

// Glass: a see-through surface that blurs and brightens what's behind, with a light top edge and inner sheen.
// Light mode: a frosted white sheet with a dark hairline instead.
export const paletteContentClass =
  'top-[18%] translate-y-0 bg-white/75 bg-linear-to-b from-white/40 to-transparent shadow-[inset_0_1px_0_rgb(255_255_255/0.6),0_24px_64px_-12px_rgb(0_0_0/0.25)] ring-black/10 backdrop-blur-2xl backdrop-saturate-150 sm:max-w-160 dark:bg-black/50 dark:from-white/[0.04] dark:shadow-[inset_0_1px_0_rgb(255_255_255/0.12),0_24px_64px_-12px_rgb(0_0_0/0.45)] dark:ring-white/12';

export const paletteItemClass =
  'data-active:bg-ink/12 data-active:text-ink data-active:shadow-[inset_0_1px_0_rgb(255_255_255/0.06)] data-active:[&_svg]:text-ink';

export const paletteFooterClass = 'bg-black/[0.03] dark:bg-white/[0.03]';

/**
 * Subsequence match, scored so prefix and word-start hits rank first. Returns -1 for no match. `whole` drops the
 * subsequence fallback: only a match of what's typed as one piece counts.
 */
function score(q: string, text: string, whole = false): number {
  if (!q) return 0;
  const t = text.toLowerCase();
  const at = t.indexOf(q);
  if (at === 0) return 1000;
  if (at > 0) return (/\s|\//.test(t[at - 1]!) ? 800 : 500) - at;
  if (whole) return -1;
  let i = 0;
  let s = 0;

  for (let j = 0; j < t.length && i < q.length; j++)
    if (t[j] === q[i]) {
      s += j === 0 || /\s|\//.test(t[j - 1]!) ? 10 : 1;
      i++;
    }

  return i === q.length ? s : -1;
}

export interface PaletteHandle {
  open(): void;
  close(): void;
  toggle(startAt?: string): void;
}

function PalettePanel({
  render,
  back,
}: {
  render: (props: {back: () => void}) => ReactNode;
  back: () => void;
}) {
  return <>{render({back})}</>;
}

export function CommandPalette({
  ref,
  commands,
}: {
  ref: Ref<PaletteHandle>;
  commands: () => PaletteCommand[];
}) {
  const [open, setOpen] = useState(false);
  const [startAt, setStartAt] = useState<string>();

  useImperativeHandle(
    ref,
    () => ({
      open() {
        setStartAt(undefined);
        setOpen(true);
      },
      close() {
        setOpen(false);
      },
      toggle(page) {
        setStartAt(page);
        setOpen(value => !value);
      },
    }),
    [],
  );

  const [query, setQuery] = useState('');
  const [stack, setStack] = useState<PaletteCommand[]>([]);
  const [active, setActive] = useState(0);
  // Rows opened with Tab or their chevron, and what each shows once loaded.
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());
  const [details, setDetails] = useState<ReadonlyMap<string, ReactNode>>(
    new Map(),
  );

  const list = useRef<HTMLDivElement>(null);
  // Whether the palette is still open, read when its search takes focus back: while it closes, a row's run may have
  // given focus to something of its own (the file tree's name field).
  const isOpen = useRef(open);
  useEffect(() => {
    isOpen.current = open;
  }, [open]);

  // Where each level of the stack was left: its search, the row that was opened and how far the list was scrolled,
  // so going back lands exactly there.
  const trail = useRef<{query: string; id: string; scroll: number}[]>([]);
  // The row to select once the list gone back to has it (a nested list may still be loading), and its scroll.
  const reselect = useRef<string | undefined>(undefined);
  const rescroll = useRef<number | undefined>(undefined);

  // Each opening starts fresh, at the top level (or `startAt`'s list) with an empty search.
  const [wasOpen, setWasOpen] = useState(open);
  const [wasStart, setWasStart] = useState(startAt);

  if (open !== wasOpen || (open && startAt !== wasStart)) {
    setWasOpen(open);
    setWasStart(startAt);

    if (open) {
      const start = startAt
        ? commands().find(c => c.id === startAt && (c.items || c.panel))
        : undefined;

      setQuery('');
      setStack(start ? [start] : []);
      setActive(0);
      setExpanded(new Set());
      setDetails(new Map());
    }
  }

  const parent = stack.at(-1);
  // A nested list may load (the explorer reads a folder), so it lands in state; undefined while it loads.
  const [loaded, setLoaded] = useState<
    {for: PaletteCommand; items: PaletteCommand[] | {error: string}} | undefined
  >();

  useEffect(() => {
    if (!parent?.items) return;
    let live = true;
    Promise.resolve()
      .then(() => parent.items!())
      .then(
        items => live && setLoaded({for: parent, items}),
        (err: unknown) =>
          live && setLoaded({for: parent, items: {error: String(err)}}),
      );

    return () => {
      live = false;
    };
  }, [parent]);

  const nested = parent && loaded?.for === parent ? loaded.items : undefined;
  let empty = 'Empty';
  if (parent && !nested) empty = 'Loading…';
  else if (nested && !Array.isArray(nested)) empty = nested.error;
  else if (query.trim()) empty = 'No matches';
  else if (parent?.search)
    empty = parent.emptyHint ?? 'Empty. Type to search inside files.';
  const source = useMemo(
    () =>
      parent ? (Array.isArray(nested) ? nested : []) : open ? commands() : [],
    [parent, nested, commands, open],
  );

  // The open list's own search, run a moment after typing stops.
  const [found, setFound] = useState<{
    for: string;
    items: PaletteCommand[] | {error: string};
  }>();

  const term = query.trim();
  const searchKey = parent?.search && term.length >= 2 ? term : '';
  useEffect(() => {
    if (!searchKey || !parent?.search) return;
    let live = true;
    const timer = setTimeout(() => {
      parent.search!(searchKey).then(
        items => live && setFound({for: searchKey, items}),
        (err: unknown) =>
          live &&
          setFound({
            for: searchKey,
            items: {
              error: err instanceof Error ? err.message : String(err),
            },
          }),
      );
    }, 200);

    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [parent, searchKey]);

  const results =
    searchKey && found?.for === searchKey ? found.items : undefined;

  const searching = Boolean(searchKey) && !results;

  const shown = useMemo(() => {
    if (!term) return source.filter(c => !c.searchOnly);

    const needle = term.toLowerCase();
    const ranked = source
      .map(c => ({
        c,
        s: score(needle, `${c.label} ${c.keywords ?? ''}`, c.wholeWords),
      }))
      .filter(x => x.s >= 0)
      .sort((a, b) => b.s - a.s)
      .map(x => x.c);

    return Array.isArray(results) ? [...ranked, ...results] : ranked;
  }, [source, term, results]);

  const searchGroups = new Set(
    Array.isArray(results) ? results.map(r => r.group) : [],
  );

  // A fresh opening forgets a row still waiting to be reselected.
  useEffect(() => {
    if (!open) return;
    // Going up from a list opened on (`startAt`) lands on the top level, not where an earlier opening was left.
    if (startAt) trail.current = [];
    reselect.current = undefined;
    rescroll.current = undefined;
  }, [open, startAt]);

  useEffect(() => {
    if (!reselect.current) setActive(0);
  }, [query, parent]);

  useEffect(() => {
    if (!reselect.current) return;
    const i = shown.findIndex(c => c.id === reselect.current);
    if (i < 0) return;
    reselect.current = undefined;
    // Rows are on screen by now: put the list back where it was, so the selected row is where it was left.
    if (list.current && rescroll.current !== undefined)
      list.current.scrollTop = rescroll.current;
    rescroll.current = undefined;
    setActive(i);
  }, [shown]);

  useEffect(() => {
    list.current
      ?.querySelector(`[data-index="${active}"]`)
      ?.scrollIntoView({block: 'nearest'});
  }, [active]);

  const choose = (c: PaletteCommand | undefined) => {
    if (!c) return;

    if (c.items || c.panel) {
      // Cut to the stack's depth: a fresh opening starts with an empty stack but keeps the old trail.
      trail.current = [
        ...trail.current.slice(0, stack.length),
        {query, id: c.id, scroll: list.current?.scrollTop ?? 0},
      ];

      reselect.current = undefined;
      rescroll.current = undefined;
      if (list.current) list.current.scrollTop = 0;
      setStack(s => [...s, c]);
      setQuery('');

      return;
    }

    if (c.back && stack.length) {
      c.run?.();
      back();

      return;
    }

    isOpen.current = false;
    setOpen(false);
    c.run?.();
  };

  // Up one level, back to the search and row it was left on.
  const back = () => {
    const left = trail.current.at(-1);
    trail.current = trail.current.slice(0, -1);
    reselect.current = left?.id;
    rescroll.current = left?.scroll;
    setStack(s => s.slice(0, -1));
    setQuery(left?.query ?? '');
  };

  const toggle = (c: PaletteCommand | undefined) => {
    if (!c?.expand) return;
    // One open at a time: opening a row closes the others.
    setExpanded(expanded.has(c.id) ? new Set() : new Set([c.id]));
    if (details.has(c.id)) return;
    c.expand().then(
      node => setDetails(d => new Map(d).set(c.id, node)),
      (err: unknown) =>
        setDetails(d =>
          new Map(d).set(
            c.id,
            <CommandNote>
              {err instanceof Error ? err.message : String(err)}
            </CommandNote>,
          ),
        ),
    );
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    const n = shown.length;

    if (e.key === 'Tab' && e.shiftKey && stack.length) {
      e.preventDefault();
      back();
    } else if (
      e.key === 'Tab' &&
      !e.shiftKey &&
      (shown[active]?.items || shown[active]?.panel)
    ) {
      e.preventDefault();
      choose(shown[active]);
    } else if (e.key === 'Tab' && !e.shiftKey && shown[active]?.expand) {
      e.preventDefault();
      toggle(shown[active]);
    } else if (e.key === 'ArrowDown' || (e.ctrlKey && e.key === 'n')) {
      e.preventDefault();
      setActive(a => (n ? (a + 1) % n : 0));
    } else if (e.key === 'ArrowUp' || (e.ctrlKey && e.key === 'p')) {
      e.preventDefault();
      setActive(a => (n ? (a - 1 + n) % n : 0));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      choose(shown[active]);
    } else if (e.key === 'Backspace' && !query && stack.length) {
      e.preventDefault();
      back();
    } else if (e.key === 'Escape' && stack.length) {
      e.preventDefault();
      e.stopPropagation();
      back();
    }
  };

  if (parent?.panel) {
    const live =
      open && stack.length === 1
        ? (commands().find(c => c.id === parent.id) ?? parent)
        : parent;

    return (
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent
          flush
          showCloseButton={false}
          overlayClassName={paletteOverlayClass}
          className={cn(
            paletteContentClass,
            'flex h-104 max-h-[75vh] flex-col',
          )}
          onKeyDown={e => {
            if (e.key === 'Escape' || (e.key === 'Tab' && e.shiftKey)) {
              e.preventDefault();
              e.stopPropagation();
              back();
            }
          }}
        >
          <button
            type="button"
            className="flex items-center gap-2 px-3 pt-3 type-caption text-muted-ink hover:text-ink"
            onClick={back}
          >
            <ChevronRightIcon className="size-3 rotate-180" /> {live.label}
          </button>
          {open && live.panel && (
            <PalettePanel render={live.panel} back={back} />
          )}
        </DialogContent>
      </Dialog>
    );
  }

  // Group headers only when not searching, where the filtered rows are one ranked list; search results keep theirs.

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent
        flush
        showCloseButton={false}
        overlayClassName={paletteOverlayClass}
        className={paletteContentClass}
        onKeyDown={onKeyDown}
      >
        {parent && (
          <div className="flex items-center gap-1 px-3 pt-2.5 text-xs text-muted-ink">
            {stack.map(s => (
              <span key={s.id} className="flex items-center gap-1">
                {s.label}
                <ChevronRightIcon className="size-3" />
              </span>
            ))}
          </div>
        )}
        <CommandSearch
          autoFocus
          // A row that keeps the palette open (`back`) may open something that grabs focus, like a new thread's
          // composer; take it back so the keys keep working here.
          onBlur={e => {
            const input = e.currentTarget;
            const dialog = input.closest('[role="dialog"]');
            if (!dialog?.contains(e.relatedTarget as Node | null))
              requestAnimationFrame(
                () => isOpen.current && input.isConnected && input.focus(),
              );
          }}
          value={query}
          onChange={e => {
            reselect.current = undefined;
            rescroll.current = undefined;
            if (list.current) list.current.scrollTop = 0;
            setQuery(e.target.value);
          }}
          placeholder={parent?.placeholder ?? 'Search commands and workspaces…'}
        />
        {/* No scrollbar track: the app's is 10px and invisible until scrolling, which left the rows lopsided. */}
        <div
          ref={list}
          className="max-h-90 overflow-y-auto p-1 [&::-webkit-scrollbar]:w-0"
        >
          {shown.length === 0 && !searching && (
            <CommandNote>{empty}</CommandNote>
          )}
          {shown.map((c, i) => {
            const prevGroup = i > 0 ? shown[i - 1]?.group : undefined;
            const header =
              (!term || searchGroups.has(c.group)) && c.group !== prevGroup
                ? c.group
                : undefined;

            const meta = term ? (c.searchMeta ?? c.meta) : c.meta;

            const item = (
              <CommandItem
                data-index={i}
                active={i === active}
                className={cn(
                  paletteItemClass,
                  c.detail && 'h-auto py-1.5',
                  c.expand && 'pr-9',
                )}
                onMouseMove={() => setActive(i)}
                // Focus stays in the search box, so typing still filters after a click opens or leaves a list.
                onMouseDown={e => e.preventDefault()}
                onClick={() => choose(c)}
              >
                {c.icon}
                {c.detail ? (
                  <span className="flex min-w-0 flex-1 flex-col text-left">
                    <span className={cn('truncate', c.labelClassName)}>
                      {c.label}
                    </span>
                    <span className="truncate text-xs text-muted-ink">
                      {c.detail}
                    </span>
                  </span>
                ) : (
                  <span
                    className={cn('min-w-0 flex-1 truncate', c.labelClassName)}
                  >
                    {c.label}
                  </span>
                )}
                {meta && <CommandMeta>{meta}</CommandMeta>}
                {(c.items || c.panel) && (
                  <ChevronRightIcon className="size-3.5 text-muted-ink" />
                )}
              </CommandItem>
            );

            return (
              <Fragment key={c.id}>
                {header && <CommandLabel>{header}</CommandLabel>}
                {c.expand ? (
                  <div className="relative">
                    {item}
                    <button
                      type="button"
                      tabIndex={-1}
                      aria-label={expanded.has(c.id) ? 'Collapse' : 'Expand'}
                      className="absolute top-1.5 right-1.5 cursor-pointer rounded-(--radius-xs) p-1.5 text-muted-ink hover:bg-ink/10 hover:text-ink"
                      onMouseMove={() => setActive(i)}
                      onClick={() => toggle(c)}
                    >
                      <ChevronDownIcon
                        className={cn(
                          'size-3.5 transition-transform',
                          !expanded.has(c.id) && '-rotate-90',
                        )}
                      />
                    </button>
                  </div>
                ) : (
                  item
                )}
                {expanded.has(c.id) && (
                  // Edge to edge: out past the list's padding to the palette's sides.
                  <div className="-mx-1 mt-1 mb-1">
                    {details.get(c.id) ?? <CommandNote>Loading…</CommandNote>}
                  </div>
                )}
              </Fragment>
            );
          })}
          {searching && <CommandNote>Searching files…</CommandNote>}
          {results && !Array.isArray(results) && (
            <CommandNote>{results.error}</CommandNote>
          )}
        </div>
        <CommandFooter
          className={paletteFooterClass}
          keys={[
            ['↑↓', 'Navigate'],
            // A row with a list opens on either key, so one hint names both.
            shown[active]?.items || shown[active]?.panel
              ? ['↵ / tab', 'Open']
              : ['↵', shown[active]?.expand ? 'Open' : 'Run'],
            ...(shown[active]?.expand && !shown[active]?.items
              ? [['tab', 'Expand'] as [string, string]]
              : []),
            ...(stack.length ? [['⇧ tab', 'Back'] as [string, string]] : []),
            ['esc', stack.length ? 'Back' : 'Close'],
          ]}
        />
      </DialogContent>
    </Dialog>
  );
}

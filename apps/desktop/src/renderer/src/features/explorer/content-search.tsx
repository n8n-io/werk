import type {CodeMatch} from '@n8n-werk/protocol/host-api/artifacts';
import {cn} from 'cn';
import {
  CaseSensitiveIcon,
  EllipsisIcon,
  RegexIcon,
  SearchIcon,
  WholeWordIcon,
  XIcon,
} from 'lucide-react';
import {type ComponentProps, useEffect, useMemo, useRef, useState} from 'react';

import {Tooltip, TooltipContent, TooltipTrigger} from '@/components/ui/tooltip';
import {useArtifacts} from '@/features/artifacts/context';
import {type Edge, WithSplitMenu} from '@/features/panes';
import {SidebarAction, SidebarScroll} from '@/features/sidebar';
import {host} from '@/lib/host';
import {ipcErrorMessage} from '@/lib/ipc-error';

const DEBOUNCE_MS = 200;

const FIELD =
  'h-7 min-w-0 rounded-(--radius-xs) border border-hairline-strong bg-surface px-2 type-small text-ink outline-3 outline-focus-ring outline-solid';

/** A small on/off button inside the search field, lit while it's on. */
function Toggle({
  on,
  tooltip,
  className,
  ...props
}: {on: boolean; tooltip: string} & ComponentProps<typeof SidebarAction>) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <SidebarAction
            aria-pressed={on}
            className={cn(on && 'bg-hairline-soft text-ink', className)}
            {...props}
          />
        }
      />
      <TooltipContent>{tooltip}</TooltipContent>
    </Tooltip>
  );
}

/** Debounced search across every folder of the open project, grouped by file. Reuses searchCode (ripgrep). */
export function ContentSearch({
  focusSignal,
  onOpen,
  onClose,
}: {
  /** Changes each time the search should take focus (opened via Cmd+Shift+F). */
  focusSignal: number;
  onOpen: (path: string, newTab?: boolean, split?: Edge, line?: number) => void;
  onClose: () => void;
}) {
  const {canSplit} = useArtifacts();
  const [query, setQuery] = useState('');
  const [searchResult, setSearchResult] = useState<{
    key: string;
    matches: CodeMatch[];
    error: string | null;
  }>({key: '', matches: [], error: null});

  const [caseSensitive, setCaseSensitive] = useState(false);
  const [wholeWord, setWholeWord] = useState(false);
  const [regex, setRegex] = useState(false);
  const [filters, setFilters] = useState(false);
  const [include, setInclude] = useState('');
  const [exclude, setExclude] = useState('');
  const inputRef = useRef<HTMLInputElement>(null);
  const requestId = useRef(0);

  useEffect(() => {
    inputRef.current?.focus();
    inputRef.current?.select();
  }, [focusSignal]);

  const trimmedQuery = query.trim();
  const searchKey = trimmedQuery
    ? JSON.stringify([
        trimmedQuery,
        caseSensitive,
        wholeWord,
        regex,
        include,
        exclude,
      ])
    : '';

  const matches = useMemo(
    () =>
      trimmedQuery && searchResult.key === searchKey
        ? searchResult.matches
        : [],
    [trimmedQuery, searchResult, searchKey],
  );

  const error =
    trimmedQuery && searchResult.key === searchKey ? searchResult.error : null;

  const loading = Boolean(trimmedQuery) && searchResult.key !== searchKey;

  useEffect(() => {
    if (!trimmedQuery) {
      // A search still running for the old query is no longer wanted.
      ++requestId.current;

      return undefined;
    }

    const id = ++requestId.current;

    const timer = setTimeout(() => {
      host
        .searchCode('', trimmedQuery, {
          caseSensitive,
          wholeWord,
          regex,
          include,
          exclude,
        })
        .then(
          results => {
            if (id !== requestId.current) return;
            setSearchResult({key: searchKey, matches: results, error: null});
          },
          err => {
            if (id !== requestId.current) return;
            setSearchResult({
              key: searchKey,
              matches: [],
              error: ipcErrorMessage(err),
            });
          },
        );
    }, DEBOUNCE_MS);

    return () => clearTimeout(timer);
  }, [
    trimmedQuery,
    searchKey,
    caseSensitive,
    wholeWord,
    regex,
    include,
    exclude,
  ]);

  const groups = useMemo(() => {
    const map = new Map<string, CodeMatch[]>();
    for (const m of matches) map.set(m.path, [...(map.get(m.path) ?? []), m]);

    return [...map.entries()];
  }, [matches]);

  return (
    <>
      <div className="flex shrink-0 flex-col gap-1 px-3 pt-2 pb-2">
        <div className="flex items-center gap-1">
          <SearchIcon size={13} className="shrink-0 text-muted-ink" />
          <div className={cn(FIELD, 'flex flex-1 items-center gap-0.5 pr-1')}>
            <input
              dir="auto"
              ref={inputRef}
              value={query}
              onChange={e => setQuery(e.target.value)}
              onKeyDown={e => {
                if (e.key === 'Escape') onClose();
              }}
              placeholder="Search in files"
              spellCheck={false}
              className="min-w-0 flex-1 bg-transparent outline-none"
            />
            <Toggle
              on={caseSensitive}
              aria-label="Match case"
              tooltip="Match case"
              onClick={() => setCaseSensitive(v => !v)}
            >
              <CaseSensitiveIcon size={14} />
            </Toggle>
            <Toggle
              on={wholeWord}
              aria-label="Whole word"
              tooltip="Match whole word"
              onClick={() => setWholeWord(v => !v)}
            >
              <WholeWordIcon size={14} />
            </Toggle>
            <Toggle
              on={regex}
              aria-label="Use regular expression"
              tooltip="Use regular expression"
              onClick={() => setRegex(v => !v)}
            >
              <RegexIcon size={14} />
            </Toggle>
          </div>
          <Toggle
            on={filters}
            aria-label="Files to include and exclude"
            tooltip="Files to include and exclude"
            onClick={() => setFilters(v => !v)}
          >
            <EllipsisIcon size={13} />
          </Toggle>
          <Tooltip>
            <TooltipTrigger
              render={
                <SidebarAction aria-label="Close search" onClick={onClose} />
              }
            >
              <XIcon size={13} />
            </TooltipTrigger>
            <TooltipContent>Close search</TooltipContent>
          </Tooltip>
        </div>
        {filters && (
          <>
            <input
              value={include}
              onChange={e => setInclude(e.target.value)}
              placeholder="Files to include, e.g. *.ts, src/**"
              aria-label="Files to include"
              spellCheck={false}
              className={FIELD}
            />
            <input
              value={exclude}
              onChange={e => setExclude(e.target.value)}
              placeholder="Files to exclude, e.g. *.min.js, dist/**"
              aria-label="Files to exclude"
              spellCheck={false}
              className={FIELD}
            />
          </>
        )}
      </div>
      <SidebarScroll>
        {loading && (
          <p className="px-3 type-caption text-muted-soft">Searching…</p>
        )}
        {!loading && query.trim() && groups.length === 0 && (
          <p className="px-3 type-caption text-muted-soft">
            {error ?? 'No results'}
          </p>
        )}
        {groups.map(([path, ms]) => (
          <div key={path} className="mb-2">
            <p
              title={path}
              className="truncate px-3 py-0.5 type-caption font-medium text-muted-ink"
            >
              {path}
            </p>
            {ms.map((m, i) => (
              <WithSplitMenu
                key={i}
                onOpen={() => onOpen(m.path, false, undefined, m.line)}
                onSplit={
                  canSplit
                    ? edge => onOpen(m.path, true, edge, m.line)
                    : undefined
                }
              >
                <button
                  type="button"
                  onClick={e =>
                    onOpen(m.path, e.metaKey || e.ctrlKey, undefined, m.line)
                  }
                  className="flex w-full cursor-pointer items-baseline gap-2 truncate rounded-(--radius-sm) px-3 py-0.5 text-left type-small text-body-strong hover:bg-floor-hover"
                >
                  <span className="shrink-0 tabular-nums text-muted-soft">
                    {m.line}
                  </span>
                  <span className="min-w-0 truncate">{m.text}</span>
                </button>
              </WithSplitMenu>
            ))}
          </div>
        ))}
      </SidebarScroll>
    </>
  );
}

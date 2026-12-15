import type {
  AppSettings,
  ModelSummary,
} from '@n8n-loop/protocol/host-api/types';
import {CheckIcon, StarIcon} from 'lucide-react';
import {
  type KeyboardEvent,
  type ReactElement,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';

import {PendingDots, Skeleton} from '@/components/model-loading';
import {
  CommandItem,
  CommandLabel,
  CommandNote,
  CommandSearch,
} from '@/components/ui/command';
import {
  configureChoice,
  modelLibrary,
  modelRoute,
  pickerRows,
  type ModelChoice,
} from '@/features/settings/model-library';
import {
  loadLibrary,
  rememberModel,
  toggleFavorite,
  useModelPreferences,
  type ModelResults,
} from '@/features/settings/model-library-state';
import {ProviderAvatar} from '@/features/settings/provider-avatar';
import {host} from '@/lib/host';
import {ipcErrorMessage} from '@/lib/ipc-error';
import {useIsMobile} from '@/lib/use-is-mobile';
import {cn} from '@/lib/utils';

export function FavoriteButton({
  id,
  name,
  favorite,
  className,
}: {
  id: string;
  name: string;
  favorite: boolean;
  className?: string;
}): ReactElement {
  const label = favorite
    ? 'Remove ' + name + ' from favorites'
    : 'Add ' + name + ' to favorites';

  return (
    <button
      type="button"
      className={cn(
        'flex size-7 shrink-0 items-center justify-center rounded-md text-muted-soft hover:bg-floor-hover hover:text-ink focus-visible:opacity-100',
        className,
        favorite && 'text-amber-600 dark:text-amber-300',
      )}
      title={label}
      aria-label={label}
      aria-pressed={favorite}
      onMouseDown={e => e.preventDefault()}
      onClick={() => toggleFavorite(id)}
    >
      <StarIcon size={14} fill={favorite ? 'currentColor' : 'none'} />
    </button>
  );
}

const PAGE = 40;

/** Mount on open. Searching the full catalog never adds a model. */
export function ModelBrowser({
  settings,
  modelId,
  defaultLabel,
  onSelect,
  onBack,
  onManage,
}: {
  settings: AppSettings;
  modelId: string | null;
  defaultLabel?: string;
  onSelect: (model: ModelSummary | null) => Promise<void> | void;
  onBack: () => void;
  onManage?: () => void;
}): ReactElement {
  const mobile = useIsMobile();
  const prefs = useModelPreferences();
  const list = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState('');
  const [highlight, setHighlight] = useState<string>();
  const [limit, setLimit] = useState(PAGE);
  const [pending, setPending] = useState<string>();
  const [error, setError] = useState('');
  const [revision, setRevision] = useState(0);
  const [library, setLibrary] = useState<ModelResults>(() => ({
    ...modelLibrary(settings, [], new Map()),
    loading: true,
    failed: [],
  }));

  useEffect(() => {
    let live = true;
    void loadLibrary(settings, result => {
      if (live) setLibrary(result);
    }).catch(err => {
      if (live) setError(ipcErrorMessage(err));
    });

    return () => {
      live = false;
    };
  }, [settings, revision]);

  const searching = !!query.trim();
  const rows = useMemo(
    () => pickerRows(library, prefs, modelId, query),
    [library, prefs, modelId, query],
  );

  const showDefault = !!defaultLabel && !searching;
  const offset = Number(showDefault);
  const size = rows.length + offset;
  // A gateway response can insert rows while the user navigates.
  const index = highlight
    ? rows.findIndex(row => row.model.id === highlight)
    : -1;

  const active = index < 0 ? 0 : index + offset;

  useEffect(() => {
    list.current
      ?.querySelector('[data-item="' + active + '"]')
      ?.scrollIntoView({block: 'nearest'});
  }, [active]);

  function reset(value: string) {
    setQuery(value);
    setLimit(PAGE);
    setHighlight(undefined);
    setError('');
    if (list.current) list.current.scrollTop = 0;
    input.current?.focus();
  }

  async function choose(choice: ModelChoice | null) {
    if (pending) return;
    setPending(choice?.id ?? 'default');
    setError('');

    try {
      const model = choice && (await configureChoice(host, settings, choice));
      await onSelect(model);
      if (model) rememberModel(model.id);
    } catch (err) {
      setError(ipcErrorMessage(err));
    } finally {
      setPending(undefined);
    }
  }

  function keyDown(e: KeyboardEvent<HTMLInputElement>) {
    if (
      e.nativeEvent.isComposing ||
      e.altKey ||
      e.metaKey ||
      e.ctrlKey ||
      e.shiftKey
    )
      return;
    const move = Number(e.key === 'ArrowDown') - Number(e.key === 'ArrowUp');

    if (move && size) {
      e.preventDefault();
      const next = (active + move + size) % size;
      setHighlight(rows[next - offset]?.model.id);
      if (next >= limit) setLimit(next + PAGE);
    } else if (e.key === 'Enter') {
      e.preventDefault();
      if (e.repeat) return;

      if (active === 0 && showDefault) void choose(null);
      else {
        const row = rows[active - offset];
        if (row) void choose(row.model);
      }
    } else if (
      e.key === 'Escape' ||
      (!query && (e.key === 'Backspace' || e.key === 'Delete'))
    ) {
      e.preventDefault();
      e.stopPropagation();
      if (e.repeat) return;
      if (query) reset('');
      else onBack();
    }
  }

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      <CommandSearch
        ref={input}
        autoFocus={!mobile}
        aria-label="Search models"
        placeholder="Search models or providers…"
        value={query}
        onChange={e => reset(e.target.value)}
        onKeyDown={keyDown}
      />
      <div
        ref={list}
        className="min-h-0 flex-1 overflow-y-auto p-1"
        onScroll={e => {
          const el = e.currentTarget;
          if (
            limit < rows.length &&
            el.scrollHeight - el.scrollTop - el.clientHeight < 160
          )
            setLimit(limit + PAGE);
        }}
      >
        {showDefault && (
          <CommandItem
            data-item={0}
            active={active === 0}
            onMouseMove={() => setHighlight(undefined)}
            onClick={() => void choose(null)}
          >
            {defaultLabel}
            {!modelId && <CheckIcon className="ml-auto text-primary!" />}
          </CommandItem>
        )}
        {rows.slice(0, limit).map(({model: m, group}, i) => {
          const favorite = prefs.favorites.includes(m.id);
          const at = i + offset;
          const route = modelRoute(m);
          const selected = m.id === modelId;
          const name = m.name + ' · ' + route;

          return (
            <div key={m.id}>
              {!searching && rows[i - 1]?.group !== group && (
                <CommandLabel>{group}</CommandLabel>
              )}
              <div
                className={cn(
                  'group/choice flex items-center rounded-md pr-1 hover:bg-floor-hover focus-within:bg-floor-hover',
                  at === active && 'bg-floor-hover',
                )}
                onMouseMove={() => setHighlight(m.id)}
              >
                <CommandItem
                  data-item={at}
                  title={m.providerName + ' · ' + m.modelId}
                  aria-label={name}
                  aria-pressed={selected}
                  disabled={!!pending}
                  className="h-11 min-w-0 flex-1 gap-2.5 px-2 focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-focus-ring"
                  onClick={() => void choose(m)}
                >
                  <ProviderAvatar
                    providerId={m.providerId}
                    name={m.providerName}
                    size={26}
                  />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-medium">{m.name}</span>
                    <span className="block truncate type-caption text-muted-soft">
                      {route}
                    </span>
                  </span>
                  {pending === m.id ? (
                    <PendingDots label="Selecting model" />
                  ) : (
                    selected && <CheckIcon className="text-primary!" />
                  )}
                </CommandItem>
                <FavoriteButton
                  id={m.id}
                  name={name}
                  favorite={favorite}
                  className={cn(
                    !mobile &&
                      !favorite &&
                      'opacity-0 group-hover/choice:opacity-100 group-focus-within/choice:opacity-100',
                  )}
                />
              </div>
            </div>
          );
        })}
        {limit < rows.length && (
          <CommandItem onClick={() => setLimit(limit + PAGE)}>
            Show more models
          </CommandItem>
        )}
        {library.loading && !rows.length && !error && (
          <div className="space-y-5 px-3 py-4">
            <output className="sr-only">Loading models</output>
            <Skeleton className="h-3 w-2/3" />
            <Skeleton className="h-3 w-1/2" />
          </div>
        )}
        {!library.loading && !rows.length && !library.failed.length && (
          <CommandNote>
            {searching
              ? 'No matching models.'
              : 'Connect a provider to choose a model.'}
          </CommandNote>
        )}
        {library.failed.length > 0 && (
          <div className="flex items-center gap-2 p-2 type-caption text-muted-ink">
            <span className="flex-1">
              Could not load {library.failed.join(', ')}.
            </span>
            <button
              type="button"
              className="font-medium text-ink hover:underline"
              onClick={() => {
                setRevision(n => n + 1);
                setLibrary({...library, loading: true, failed: []});
              }}
            >
              Retry
            </button>
          </div>
        )}
      </div>
      {error && (
        <p role="alert" className="px-3 py-2 type-caption text-error-ink">
          {error}
        </p>
      )}
      {onManage && (
        <div className="flex shrink-0 border-t border-hairline-soft p-1">
          <button
            type="button"
            className="w-full rounded-md px-2 py-2 text-left type-small text-muted-ink hover:bg-floor-hover hover:text-ink"
            onClick={onManage}
          >
            Model settings
          </button>
        </div>
      )}
    </div>
  );
}

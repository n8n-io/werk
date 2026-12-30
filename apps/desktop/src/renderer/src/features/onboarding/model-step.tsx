import type {CatalogModelSummary} from '@n8n-werk/protocol/host-api/types';
import {CheckIcon, Loader2Icon, SearchIcon, XIcon} from 'lucide-react';
import {useEffect, useId, useMemo, useRef, useState} from 'react';

import {ModelCapabilityBadges} from '@/components/model-capability-badges';
import {formatTokens} from '@/lib/model-format';
import {cn} from '@/lib/utils';

import {BIFROST, LOCAL, type ProviderId} from './connect-step';
import {sortProviderModels} from './default-model';

/** OpenRouter & other providers pick from their catalog, newest first; a local server's model is typed in. */
export function ModelStep({
  provider,
  catalog,
  modelId,
  setModelId,
  busy,
  error,
  onNext,
}: {
  provider: ProviderId;
  catalog: readonly CatalogModelSummary[];
  modelId: string;
  setModelId: (id: string) => void;
  busy: boolean;
  error: string | null;
  onNext: () => void;
}) {
  const [query, setQuery] = useState('');
  const listId = useId();
  const listRef = useRef<HTMLDivElement>(null);

  // Sort once per catalog change rather than on every search keystroke.
  const sorted = useMemo(
    () => sortProviderModels(provider, catalog),
    [provider, catalog],
  );

  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return sorted.slice(0, 10);

    return sorted
      .filter(
        m => m.name.toLowerCase().includes(q) || m.id.toLowerCase().includes(q),
      )
      .slice(0, 10);
  }, [sorted, query]);

  const currentIdx = shown.findIndex(m => m.id === modelId);

  const moveSelection = (delta: number) => {
    if (shown.length === 0) return;
    const nextIdx =
      currentIdx === -1
        ? 0
        : Math.max(0, Math.min(shown.length - 1, currentIdx + delta));

    const target = shown[nextIdx];
    if (target) setModelId(target.id);
  };

  useEffect(() => {
    const item = listRef.current?.querySelector<HTMLElement>(
      '[aria-selected="true"]',
    );

    item?.scrollIntoView({block: 'nearest'});
  }, [modelId]);

  return (
    <div
      key="model"
      className="flex w-full max-w-[460px] flex-col animate-in fade-in slide-in-from-bottom-2 duration-200"
    >
      <div className="text-center">
        <h1 className="text-[22px] font-semibold tracking-[-0.025em] text-ink">
          Pick your default model
        </h1>
        <p className="mt-1.5 text-[14px] text-muted-soft">
          New threads start with it. Switch per thread anytime.
        </p>
      </div>

      {(provider === LOCAL ||
        provider === 'ollama' ||
        provider === 'lmstudio') &&
      catalog.length === 0 ? (
        <div className="mt-7">
          <label
            htmlFor="onboarding-local-model"
            className="block text-[12px] font-medium text-muted-ink"
          >
            Model name, as your server calls it
          </label>
          <input
            id="onboarding-local-model"
            autoFocus
            type="text"
            placeholder={
              provider === 'ollama'
                ? 'qwen3:8b'
                : provider === 'lmstudio'
                  ? 'qwen/qwen3-8b'
                  : 'qwen3-coder:30b'
            }
            value={modelId}
            onChange={e => setModelId(e.target.value)}
            onKeyDown={e => {
              if (e.key === 'Enter' && modelId.trim() && !busy) {
                e.preventDefault();
                onNext();
              }
            }}
            className="mt-2 h-10 w-full rounded-lg border border-hairline bg-surface px-3.5 font-mono text-[13px] text-ink placeholder:text-muted-soft focus:border-ink focus:outline-none"
          />
        </div>
      ) : (
        <div className="mt-6 overflow-hidden rounded-xl border border-hairline bg-surface shadow-[0_8px_28px_rgba(0,0,0,0.12),0_1px_2px_rgba(0,0,0,0.06)]">
          <div className="flex items-center gap-2.5 border-b border-hairline-soft px-3.5 py-2.5">
            <SearchIcon className="size-3.5 shrink-0 text-muted-soft" />
            <input
              dir="auto"
              autoFocus
              type="text"
              aria-label="Search models"
              role="combobox"
              aria-autocomplete="list"
              aria-expanded={shown.length > 0}
              aria-controls={shown.length > 0 ? listId : undefined}
              aria-activedescendant={
                shown[currentIdx] ? `${listId}-${currentIdx}` : undefined
              }
              placeholder="Search models…"
              value={query}
              spellCheck={false}
              onChange={e => setQuery(e.target.value)}
              onKeyDown={e => {
                if (e.key === 'ArrowDown') {
                  e.preventDefault();
                  moveSelection(1);
                } else if (e.key === 'ArrowUp') {
                  e.preventDefault();
                  moveSelection(-1);
                } else if (e.key === 'Enter' && !busy) {
                  e.preventDefault();
                  if (currentIdx >= 0) onNext();
                  else if (shown[0]) setModelId(shown[0].id);
                }
              }}
              className="min-w-0 flex-1 bg-transparent text-[13px] text-ink placeholder:text-muted-soft focus:outline-none"
            />
            {query && (
              <button
                type="button"
                aria-label="Clear search"
                onClick={() => setQuery('')}
                className="flex size-5 items-center justify-center rounded text-muted-soft transition-colors hover:bg-floor-hover hover:text-ink"
              >
                <XIcon className="size-3" />
              </button>
            )}
          </div>
          <div
            ref={listRef}
            id={listId}
            role={shown.length > 0 ? 'listbox' : 'status'}
            aria-label="Models"
            className="max-h-[280px] overflow-y-auto p-1.5"
          >
            {shown.map((m, idx) => {
              const active = m.id === modelId;
              const bifrostPrefix =
                provider === BIFROST && m.id.includes('/')
                  ? m.id.slice(0, m.id.indexOf('/'))
                  : null;

              return (
                <button
                  key={m.id}
                  type="button"
                  role="option"
                  tabIndex={-1}
                  id={`${listId}-${idx}`}
                  aria-selected={active}
                  onClick={() => setModelId(m.id)}
                  className={cn(
                    'flex w-full items-center justify-between gap-3 rounded-lg px-2.5 py-2 text-left transition-colors',
                    active ? 'bg-floor-hover text-ink' : 'hover:bg-floor-hover',
                  )}
                >
                  <div className="flex min-w-0 items-center gap-2.5">
                    <span className="flex size-4 shrink-0 items-center justify-center">
                      {active && (
                        <CheckIcon className="size-3.5 text-attention-ink" />
                      )}
                    </span>
                    <span
                      className={cn(
                        'truncate text-[13px]',
                        active
                          ? 'font-medium text-ink'
                          : 'font-normal text-muted-ink',
                      )}
                    >
                      {m.name}
                    </span>
                    {bifrostPrefix && (
                      <span className="shrink-0 rounded bg-surface-card px-1.5 py-0.5 font-mono text-[10px] text-muted-soft">
                        {bifrostPrefix}
                      </span>
                    )}
                    <ModelCapabilityBadges
                      capabilities={m.capabilities}
                      compact
                    />
                  </div>
                  <span className="shrink-0 text-[12px] text-muted-soft tabular-nums">
                    {formatTokens(m.contextWindow)}
                  </span>
                </button>
              );
            })}
            {shown.length === 0 && (
              <p className="py-8 text-center text-[13px] text-muted-soft">
                No models match “{query.trim()}”.
              </p>
            )}
          </div>
          <div className="flex items-center justify-between gap-2 border-t border-hairline-soft bg-surface-card/60 px-3.5 py-2 text-[11px] text-muted-soft">
            <span className="min-w-0 truncate">
              <span className="hidden sm:inline">↑↓ Navigate · ↵ Select</span>
              <span className="sm:hidden">Tap to select</span>
            </span>
            <span className="shrink-0 tabular-nums">
              {shown.length} of {sorted.length}{' '}
              {sorted.length === 1 ? 'model' : 'models'}
            </span>
          </div>
        </div>
      )}

      {error && (
        <p role="alert" className="mt-3 text-center text-[12px] text-error-ink">
          {error}
        </p>
      )}

      <div className="mt-8 flex justify-center">
        <button
          type="button"
          disabled={busy || !modelId.trim()}
          onClick={onNext}
          className="inline-flex h-10 w-[240px] items-center justify-center gap-2 rounded-lg bg-ink text-[14px] font-medium text-canvas transition-opacity hover:opacity-90 disabled:opacity-40"
        >
          {busy && <Loader2Icon className="size-4 animate-spin" />}
          Continue
        </button>
      </div>
    </div>
  );
}

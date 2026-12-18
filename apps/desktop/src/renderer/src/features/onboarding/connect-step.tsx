import {
  CheckIcon,
  CircleAlertIcon,
  EyeIcon,
  EyeOffIcon,
  Loader2Icon,
  LockIcon,
  SearchIcon,
  XIcon,
} from 'lucide-react';
import {useEffect, useId, useMemo, useRef, useState} from 'react';

import {Alert, AlertDescription} from '@/components/ui/alert';
import {ProviderAvatar} from '@/features/settings/provider-avatar';
import {local} from '@/lib/host';
import {moveTabFocus} from '@/lib/tab-keys';
import {cn} from '@/lib/utils';

export type ProviderId = string;
export const LOCAL: ProviderId = 'local';
export const BIFROST: ProviderId = 'bifrost';

export interface ProviderRow {
  id: ProviderId;
  name: string;
  detail: string;
}

function keyPlaceholder(provider: ProviderId): string {
  if (provider === 'anthropic') return 'sk-ant-…';
  if (provider === 'openrouter') return 'sk-or-…';
  if (provider === 'google') return 'AIza…';
  if (provider === BIFROST) return 'sk-bf-…';
  if (provider === LOCAL) return 'optional';

  return 'sk-…';
}

function bifrostVirtualKeysURL(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;

  try {
    const parsed = new URL(trimmed);
    if (
      (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') ||
      !parsed.host
    )
      return null;

    return `${parsed.origin}/workspace/governance/virtual-keys`;
  } catch {
    return null;
  }
}

export function ConnectStep({
  provider,
  providerName,
  keyUrl,
  shownTabs,
  allProviders,
  authMode,
  onAuthModeChange,
  apiKey,
  baseURL,
  showOthers,
  onShowOthersChange,
  onPickProvider,
  onKeyChange,
  onBaseURLChange,
  connected,
  connectedModel,
  busy,
  locked,
  error,
  onConnect,
  onCancelSignIn,
  onContinue,
  onSkipConnect,
}: {
  provider: ProviderId;
  providerName: string;
  keyUrl?: string;
  shownTabs: readonly ProviderRow[];
  allProviders: readonly ProviderRow[];
  authMode: 'subscription' | 'api-key';
  onAuthModeChange: (mode: 'subscription' | 'api-key') => void;
  apiKey: string;
  baseURL: string;
  showOthers: boolean;
  onShowOthersChange: (open: boolean) => void;
  onPickProvider: (id: ProviderId) => void;
  onKeyChange: (value: string) => void;
  onBaseURLChange: (value: string) => void;
  connected: boolean;
  connectedModel: string | null;
  busy: boolean;
  locked: boolean;
  error: string | null;
  onConnect: () => void;
  onCancelSignIn: () => void;
  onContinue: () => void;
  onSkipConnect: () => void;
}) {
  const [revealKey, setRevealKey] = useState(false);
  const [query, setQuery] = useState('');
  const [highlight, setHighlight] = useState(0);
  const listId = useId();
  const listRef = useRef<HTMLDivElement>(null);

  const filteredProviders = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return allProviders;

    return allProviders.filter(p =>
      `${p.name} ${p.id}`.toLowerCase().includes(q),
    );
  }, [allProviders, query]);

  const clampedHighlight = Math.min(
    highlight,
    Math.max(filteredProviders.length - 1, 0),
  );

  useEffect(() => {
    if (!showOthers) return;
    const item = listRef.current?.querySelector<HTMLElement>(
      `[data-index="${clampedHighlight}"]`,
    );

    item?.scrollIntoView({block: 'nearest'});
  }, [showOthers, clampedHighlight]);

  const closeOthers = () => {
    onShowOthersChange(false);
    setQuery('');
    setHighlight(0);
  };

  const selectFromList = (id: ProviderId) => {
    onPickProvider(id);
    closeOthers();
  };

  const placeholder = keyPlaceholder(provider);
  const isBifrost = provider === BIFROST;
  const isSubscriptionProvider =
    Boolean(local()) && (provider === 'anthropic' || provider === 'openai');

  const useSubscription = isSubscriptionProvider && authMode === 'subscription';
  const needsBaseURL = !useSubscription && (provider === LOCAL || isBifrost);
  const effectiveKeyUrl = isBifrost ? bifrostVirtualKeysURL(baseURL) : keyUrl;

  let keyLabel = `${providerName} API key`;
  if (provider === LOCAL) keyLabel = 'API key (optional)';
  else if (isBifrost) keyLabel = 'Virtual key';

  const canSubmit = useSubscription
    ? !busy
    : !busy &&
      (Boolean(apiKey.trim()) || provider === LOCAL) &&
      (!needsBaseURL || Boolean(baseURL.trim()));

  return (
    <div
      key={showOthers ? 'connect-all' : 'connect'}
      className="flex w-full max-w-[460px] flex-col animate-in fade-in slide-in-from-bottom-2 duration-200"
    >
      <div className="text-center">
        <h1 className="text-[22px] font-semibold tracking-[-0.025em] text-ink">
          {showOthers ? 'All providers' : 'Connect an AI model'}
        </h1>
        <p className="mt-1.5 text-[14px] text-muted-soft">
          {showOthers
            ? 'Pick a provider to connect. You can add others later.'
            : local()
              ? 'Sign in with your subscription or paste an API key.'
              : 'Paste an API key from your preferred provider.'}
        </p>
      </div>

      {showOthers ? (
        <div className="mt-6 overflow-hidden rounded-xl border border-hairline bg-surface shadow-[0_8px_28px_rgba(0,0,0,0.12),0_1px_2px_rgba(0,0,0,0.06)]">
          <div className="flex items-center gap-2.5 border-b border-hairline-soft px-3.5 py-2.5">
            <SearchIcon className="size-3.5 shrink-0 text-muted-soft" />
            <input
              autoFocus
              type="text"
              value={query}
              spellCheck={false}
              aria-label="Search providers"
              role="combobox"
              aria-autocomplete="list"
              aria-expanded={filteredProviders.length > 0}
              aria-controls={filteredProviders.length > 0 ? listId : undefined}
              aria-activedescendant={
                filteredProviders[clampedHighlight]
                  ? `${listId}-${clampedHighlight}`
                  : undefined
              }
              placeholder="Search providers…"
              onChange={e => {
                setQuery(e.target.value);
                setHighlight(0);
              }}
              onKeyDown={e => {
                if (e.key === 'ArrowDown') {
                  e.preventDefault();
                  setHighlight(
                    Math.min(
                      clampedHighlight + 1,
                      Math.max(filteredProviders.length - 1, 0),
                    ),
                  );
                } else if (e.key === 'ArrowUp') {
                  e.preventDefault();
                  setHighlight(Math.max(clampedHighlight - 1, 0));
                } else if (
                  e.key === 'Enter' &&
                  !locked &&
                  filteredProviders[clampedHighlight]
                ) {
                  e.preventDefault();
                  selectFromList(filteredProviders[clampedHighlight].id);
                }
              }}
              className="min-w-0 flex-1 bg-transparent text-[13px] text-ink placeholder:text-muted-soft focus:outline-none"
            />
            {query && (
              <button
                type="button"
                aria-label="Clear search"
                onClick={() => {
                  setQuery('');
                  setHighlight(0);
                }}
                className="flex size-5 items-center justify-center rounded text-muted-soft transition-colors hover:bg-floor-hover hover:text-ink"
              >
                <XIcon className="size-3" />
              </button>
            )}
          </div>
          <div
            ref={listRef}
            id={listId}
            role={filteredProviders.length > 0 ? 'listbox' : 'status'}
            aria-label="Providers"
            className="max-h-[304px] overflow-y-auto p-1.5"
          >
            {filteredProviders.map((p, idx) => {
              const selected = p.id === provider;
              const active = idx === clampedHighlight;

              return (
                <button
                  key={p.id}
                  data-index={idx}
                  type="button"
                  role="option"
                  tabIndex={-1}
                  id={`${listId}-${idx}`}
                  aria-selected={selected}
                  disabled={locked}
                  onMouseEnter={() => setHighlight(idx)}
                  onClick={() => selectFromList(p.id)}
                  className={cn(
                    'flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left transition-colors disabled:opacity-50',
                    active ? 'bg-floor-hover text-ink' : 'hover:bg-floor-hover',
                  )}
                >
                  <ProviderAvatar providerId={p.id} name={p.name} size={20} />
                  <span className="min-w-0 flex-1 truncate text-[13px] font-medium text-ink">
                    {p.name}
                  </span>
                  <span className="shrink-0 text-[12px] text-muted-soft">
                    {p.detail}
                  </span>
                  {selected && (
                    <CheckIcon className="size-3.5 shrink-0 text-attention-ink" />
                  )}
                </button>
              );
            })}
            {filteredProviders.length === 0 && (
              <p className="py-8 text-center text-[13px] text-muted-soft">
                No providers match “{query.trim()}”.
              </p>
            )}
          </div>
          <div className="flex items-center justify-between gap-2 border-t border-hairline-soft bg-surface-card/60 px-3.5 py-2 text-[11px] text-muted-soft">
            <span className="min-w-0 truncate">
              <span className="hidden sm:inline">↑↓ Navigate · ↵ Select</span>
              <span className="sm:hidden">Tap to select</span>
            </span>
            <span className="shrink-0 tabular-nums">
              {filteredProviders.length}{' '}
              {filteredProviders.length === 1 ? 'provider' : 'providers'}
            </span>
          </div>
        </div>
      ) : (
        <>
          {/* Segmented provider tabs */}
          <div
            role="tablist"
            tabIndex={-1}
            onKeyDown={moveTabFocus}
            aria-label="AI providers"
            className="mt-7 flex items-center gap-1 rounded-lg bg-surface-card p-1"
          >
            {shownTabs.map(p => {
              const active = p.id === provider;

              return (
                <button
                  key={p.id}
                  type="button"
                  role="tab"
                  tabIndex={active ? 0 : -1}
                  aria-selected={active}
                  disabled={locked}
                  onClick={() => onPickProvider(p.id)}
                  className={cn(
                    'flex min-w-0 flex-auto items-center justify-center gap-1 overflow-hidden rounded-md px-1.5 py-1.5 text-[12px] font-medium transition-colors disabled:opacity-50 sm:gap-1.5 sm:px-2',
                    active
                      ? 'bg-surface text-ink shadow-xs'
                      : 'text-muted-soft hover:text-ink',
                  )}
                >
                  <ProviderAvatar providerId={p.id} name={p.name} size={16} />
                  <span className="truncate">{p.name}</span>
                </button>
              );
            })}
          </div>

          {/* Subscription vs API key toggle for Anthropic / OpenAI on desktop */}
          {isSubscriptionProvider && (
            <div className="mt-4">
              <div className="flex items-center justify-between gap-3 text-[12px]">
                <span className="font-medium text-muted-ink">
                  Authentication
                </span>
                {useSubscription && (
                  <button
                    type="button"
                    disabled={locked}
                    onClick={() => onShowOthersChange(true)}
                    className="text-muted-soft transition-colors hover:text-ink disabled:opacity-50"
                  >
                    All providers →
                  </button>
                )}
              </div>
              <div
                role="tablist"
                tabIndex={-1}
                onKeyDown={moveTabFocus}
                aria-label="Authentication method"
                className="mt-1.5 flex items-center gap-1 rounded-lg bg-surface-card p-1"
              >
                {(
                  [
                    {
                      id: 'subscription',
                      label:
                        provider === 'anthropic'
                          ? 'Claude subscription (Pro / Max)'
                          : 'ChatGPT subscription (Plus / Pro)',
                    },
                    {id: 'api-key', label: 'API key'},
                  ] as const
                ).map(opt => {
                  const active = authMode === opt.id;

                  return (
                    <button
                      key={opt.id}
                      type="button"
                      role="tab"
                      tabIndex={active ? 0 : -1}
                      aria-selected={active}
                      disabled={locked}
                      onClick={() => onAuthModeChange(opt.id)}
                      className={cn(
                        'flex min-w-0 flex-1 items-center justify-center rounded-md px-2 py-1.5 text-[12px] font-medium transition-colors disabled:opacity-50',
                        active
                          ? 'bg-surface text-ink shadow-xs'
                          : 'text-muted-soft hover:text-ink',
                      )}
                    >
                      <span className="truncate">{opt.label}</span>
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {/* Base URL for Bifrost / Custom endpoints */}
          {needsBaseURL && (
            <div className="mt-4">
              <label
                htmlFor="onboarding-base-url"
                className="block text-[12px] font-medium text-muted-ink"
              >
                {isBifrost ? 'Gateway URL' : 'Base URL (OpenAI-compatible)'}
              </label>
              <input
                id="onboarding-base-url"
                autoFocus={isBifrost}
                type={isBifrost ? 'url' : 'text'}
                value={baseURL}
                disabled={locked}
                spellCheck={false}
                autoComplete="off"
                placeholder={
                  isBifrost
                    ? 'https://bifrost.example.com'
                    : 'http://localhost:11434/v1'
                }
                onChange={e => onBaseURLChange(e.target.value)}
                onKeyDown={e => {
                  if (e.key === 'Enter' && !connected && canSubmit) {
                    e.preventDefault();
                    onConnect();
                  }
                }}
                className="mt-1.5 h-10 w-full rounded-lg border border-hairline bg-surface px-3.5 font-mono text-[13px] text-ink placeholder:text-muted-soft focus:border-ink focus:outline-none disabled:opacity-50"
              />
            </div>
          )}

          {useSubscription ? (
            <div className="mt-4 rounded-lg border border-hairline-soft bg-surface-card/60 px-3.5 py-3">
              <p className="text-[13px] leading-relaxed text-muted-ink">
                {provider === 'anthropic'
                  ? 'Connects through your local Claude Code CLI using your Claude Pro or Max plan. If you are not signed in yet, Claude Code will open your browser to sign in.'
                  : 'Opens OpenAI in your browser to sign in with your ChatGPT Plus or Pro account. No API key needed.'}
              </p>
              {(connectedModel || busy) && (
                <div className="mt-2.5 flex items-center justify-between text-[12px]">
                  {connectedModel ? (
                    <span className="inline-flex items-center gap-1.5 font-medium text-success-ink">
                      <CheckIcon className="size-3.5" />
                      Using {connectedModel}
                    </span>
                  ) : (
                    <span className="inline-flex items-center gap-1.5 text-muted-ink">
                      <Loader2Icon className="size-3 animate-spin" />
                      Waiting for browser sign-in…
                    </span>
                  )}
                </div>
              )}
            </div>
          ) : (
            /* Single quiet API key field */
            <div className="mt-5">
              <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 text-[12px]">
                <label
                  htmlFor="onboarding-api-key"
                  className="font-medium text-muted-ink"
                >
                  {keyLabel}
                </label>
                <div className="flex shrink-0 items-center gap-3">
                  {effectiveKeyUrl && (
                    <a
                      href={effectiveKeyUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="text-muted-soft transition-colors hover:text-ink"
                    >
                      {isBifrost ? 'Get virtual key ↗' : 'Get key ↗'}
                    </a>
                  )}
                  <button
                    type="button"
                    disabled={locked}
                    onClick={() => onShowOthersChange(true)}
                    className="text-muted-soft transition-colors hover:text-ink disabled:opacity-50"
                  >
                    All providers →
                  </button>
                </div>
              </div>
              <div className="relative mt-2">
                <input
                  id="onboarding-api-key"
                  autoFocus={!isBifrost}
                  type={revealKey ? 'text' : 'password'}
                  value={apiKey}
                  disabled={locked}
                  spellCheck={false}
                  autoComplete="off"
                  placeholder={placeholder}
                  onChange={e => onKeyChange(e.target.value)}
                  onKeyDown={e => {
                    if (e.key === 'Enter' && !connected && canSubmit) {
                      e.preventDefault();
                      onConnect();
                    }
                  }}
                  className="h-10 w-full rounded-lg border border-hairline bg-surface px-3.5 pr-10 font-mono text-[13px] text-ink placeholder:text-muted-soft focus:border-ink focus:outline-none disabled:opacity-50"
                />
                {connectedModel ? (
                  <CheckIcon className="absolute top-1/2 right-3 size-4 -translate-y-1/2 text-success-ink" />
                ) : apiKey.length > 0 ? (
                  <button
                    type="button"
                    aria-label={revealKey ? 'Hide API key' : 'Show API key'}
                    onClick={() => setRevealKey(v => !v)}
                    className="absolute top-1/2 right-2.5 flex size-6 -translate-y-1/2 items-center justify-center rounded text-muted-soft transition-colors hover:text-ink"
                  >
                    {revealKey ? (
                      <EyeOffIcon className="size-3.5" />
                    ) : (
                      <EyeIcon className="size-3.5" />
                    )}
                  </button>
                ) : null}
              </div>
              <div className="mt-2.5 flex flex-wrap items-center justify-between gap-x-3 gap-y-1 text-[12px] text-muted-soft">
                <span className="inline-flex items-center gap-1.5">
                  <LockIcon className="size-3" />
                  Encrypted on this device, never shared
                </span>
                {connectedModel ? (
                  <span className="font-medium text-success-ink">
                    Using {connectedModel}
                  </span>
                ) : busy ? (
                  <span className="inline-flex items-center gap-1.5 text-muted-ink">
                    <Loader2Icon className="size-3 animate-spin" />
                    Checking key…
                  </span>
                ) : null}
              </div>
            </div>
          )}

          {error && (
            <Alert variant="destructive" className="mt-4">
              <CircleAlertIcon />
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          )}

          <div className="mt-8 flex flex-col items-center gap-3">
            {connected ? (
              <button
                type="button"
                disabled={busy}
                onClick={onContinue}
                className="inline-flex h-10 w-[240px] items-center justify-center rounded-lg bg-ink text-[14px] font-medium text-canvas transition-opacity hover:opacity-90 disabled:opacity-50"
              >
                Continue
              </button>
            ) : (
              <button
                type="button"
                disabled={!canSubmit}
                onClick={onConnect}
                className="inline-flex h-10 w-[240px] items-center justify-center gap-2 rounded-lg bg-ink text-[14px] font-medium text-canvas transition-opacity hover:opacity-90 disabled:opacity-40"
              >
                {busy && <Loader2Icon className="size-4 animate-spin" />}
                {useSubscription
                  ? busy
                    ? 'Waiting for sign-in…'
                    : error
                      ? 'Try again'
                      : provider === 'anthropic'
                        ? 'Sign in with Claude'
                        : 'Sign in with ChatGPT'
                  : error
                    ? 'Try again'
                    : 'Connect'}
              </button>
            )}
            {useSubscription && busy ? (
              <button
                type="button"
                onClick={onCancelSignIn}
                className="text-[13px] text-muted-soft transition-colors hover:text-ink"
              >
                Cancel sign-in
              </button>
            ) : (
              <button
                type="button"
                disabled={busy}
                onClick={onSkipConnect}
                className="text-[13px] text-muted-soft transition-colors hover:text-ink disabled:opacity-50"
              >
                Skip this step
              </button>
            )}
          </div>
        </>
      )}
    </div>
  );
}

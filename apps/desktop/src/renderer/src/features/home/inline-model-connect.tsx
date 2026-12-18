import type {SubscriptionProvider} from '@n8n-loop/protocol';
import type {
  AppSettings,
  CatalogModelSummary,
} from '@n8n-loop/protocol/host-api/types';
import {
  ArrowRightIcon,
  CheckIcon,
  CircleAlertIcon,
  EyeIcon,
  EyeOffIcon,
  Loader2Icon,
  LockIcon,
  SettingsIcon,
} from 'lucide-react';
import {type ReactNode, useEffect, useRef, useState} from 'react';

import {Mascot} from '@/components/mascot';
import {Alert, AlertDescription} from '@/components/ui/alert';
import {
  defaultModel,
  providerForKey,
} from '@/features/onboarding/default-model';
import {ProviderAvatar} from '@/features/settings/provider-avatar';
import {host, local} from '@/lib/host';
import {ipcErrorMessage} from '@/lib/ipc-error';
import {moveTabFocus} from '@/lib/tab-keys';
import {cn} from '@/lib/utils';

import {PixelDither} from './home';

const PROVIDERS = [
  {
    id: 'anthropic',
    name: 'Anthropic',
    placeholder: 'sk-ant-…',
    keyUrl: 'https://console.anthropic.com/settings/keys',
  },
  {
    id: 'openai',
    name: 'OpenAI',
    placeholder: 'sk-…',
    keyUrl: 'https://platform.openai.com/api-keys',
  },
  {
    id: 'google',
    name: 'Google',
    placeholder: 'AIza…',
    keyUrl: 'https://aistudio.google.com/apikey',
  },
  {
    id: 'openrouter',
    name: 'OpenRouter',
    placeholder: 'sk-or-…',
    keyUrl: 'https://openrouter.ai/keys',
  },
  {
    id: 'bifrost',
    name: 'Bifrost',
    placeholder: 'sk-bf-…',
    keyUrl: undefined,
  },
] as const;

type ProviderOption = (typeof PROVIDERS)[number];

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

/** Inline provider setup shown when no models are enabled yet, so you can connect a key without leaving the workspace. */
export function InlineModelConnect({
  settings,
  onSettings,
  onOpenSettings,
}: {
  settings: AppSettings;
  onSettings: (settings: AppSettings) => void;
  onOpenSettings: () => void;
}): ReactNode {
  const [providerId, setProviderId] =
    useState<ProviderOption['id']>('anthropic');

  const [authMode, setAuthMode] = useState<'subscription' | 'api-key'>(
    'subscription',
  );

  const [apiKey, setApiKey] = useState('');
  const [baseURL, setBaseURL] = useState('');
  const [revealKey, setRevealKey] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [connectedModel, setConnectedModel] = useState<string | null>(null);
  const mountedRef = useRef(true);
  const attemptRef = useRef(0);
  const activeSignInRef = useRef<SubscriptionProvider | null>(null);
  const signInCanceledRef = useRef(false);

  useEffect(() => {
    mountedRef.current = true;

    return () => {
      mountedRef.current = false;
      const active = activeSignInRef.current;

      if (active) {
        signInCanceledRef.current = true;
        activeSignInRef.current = null;
        void local()?.cancelSubscriptionSignIn(active);
      }
    };
  }, []);

  const provider = PROVIDERS.find(p => p.id === providerId) ?? PROVIDERS[0];
  const isBifrost = provider.id === 'bifrost';
  const isSubscriptionProvider =
    Boolean(local()) &&
    (provider.id === 'anthropic' || provider.id === 'openai');

  const useSubscription = isSubscriptionProvider && authMode === 'subscription';
  const effectiveKeyUrl = isBifrost
    ? bifrostVirtualKeysURL(baseURL)
    : provider.keyUrl;

  const canSubmit = useSubscription
    ? !busy
    : !busy &&
      Boolean(apiKey.trim()) &&
      (!isBifrost || Boolean(baseURL.trim()));

  const handleKeyChange = (value: string) => {
    setApiKey(value);
    setError(null);
    const detected = providerForKey(value);

    if (detected) {
      setProviderId(detected);
      setAuthMode('api-key');
    }
  };

  const waitForCheck = async (id: string, attempt: number) => {
    const deadline = Date.now() + 40_000;

    for (;;) {
      if (!mountedRef.current || attemptRef.current !== attempt) {
        return undefined;
      }

      const s = await host.getSettings();

      if (!mountedRef.current || attemptRef.current !== attempt) {
        return undefined;
      }

      const credential = s.credentials.find(c => c.id === id);

      if (credential?.status !== 'checking' || Date.now() > deadline) {
        onSettings(s);

        return credential;
      }

      await new Promise(r => setTimeout(r, 300));
    }
  };

  const enableDefaultModel = async (
    credentialId: string,
    attempt: number,
    discoverFirst = false,
  ): Promise<void> => {
    let models: CatalogModelSummary[] = [];

    if (provider.id === 'bifrost' || discoverFirst) {
      models = await host
        .discoverCredentialModels(credentialId)
        .catch(() => []);
    }

    if (models.length === 0 && provider.id !== 'bifrost') {
      models =
        (await host.getCatalog()).find(p => p.id === provider.id)?.models ?? [];
    }

    if (!mountedRef.current || attemptRef.current !== attempt) return;

    const pick = defaultModel(provider.id, models);

    if (!pick) {
      throw new Error(
        provider.id === 'bifrost'
          ? "No models were returned by this Bifrost gateway. Check the virtual key's permissions."
          : `No ${provider.name} models are available yet. Add one in Settings → Models.`,
      );
    }

    let updated = await host.addModels([
      {
        kind: 'catalog',
        providerId: provider.id,
        modelId: pick.id,
        credentialId,
      },
    ]);

    const enabled = updated.models.find(
      m => m.credentialId === credentialId && m.modelId === pick.id,
    );

    if (enabled) {
      updated = await host.updateSettings({defaultModelId: enabled.id});
    }

    if (!mountedRef.current || attemptRef.current !== attempt) return;

    setConnectedModel(enabled?.name ?? pick.id);
    onSettings(updated);
  };

  const handleCancelSignIn = () => {
    const active = activeSignInRef.current;
    if (!active) return;
    signInCanceledRef.current = true;
    activeSignInRef.current = null;
    void local()?.cancelSubscriptionSignIn(active);
  };

  const handleConnect = async () => {
    if (busy) return;

    if (
      useSubscription &&
      (provider.id === 'anthropic' || provider.id === 'openai')
    ) {
      const desktopApi = local();
      if (!desktopApi) return;

      const targetProvider: SubscriptionProvider = provider.id;
      const attempt = ++attemptRef.current;
      signInCanceledRef.current = false;
      activeSignInRef.current = targetProvider;
      setBusy(true);
      setError(null);

      try {
        const before = new Set(settings.credentials.map(c => c.id));
        const next = await desktopApi.signInSubscription(targetProvider);

        if (!mountedRef.current || attemptRef.current !== attempt) return;
        onSettings(next);

        const expectedAuthKind =
          targetProvider === 'anthropic'
            ? 'claude-subscription'
            : 'chatgpt-subscription';

        const credential =
          next.credentials.find(c => !before.has(c.id)) ??
          next.credentials.find(c => c.authKind === expectedAuthKind);

        if (!credential) {
          throw new Error(
            "The subscription connected, but n8n Loop couldn't find it again. Check Settings → Models.",
          );
        }

        await enableDefaultModel(
          credential.id,
          attempt,
          targetProvider === 'anthropic',
        );
      } catch (e) {
        if (mountedRef.current && !signInCanceledRef.current) {
          setError(ipcErrorMessage(e));
        }
      } finally {
        if (activeSignInRef.current === targetProvider) {
          activeSignInRef.current = null;
        }

        if (mountedRef.current) setBusy(false);
      }

      return;
    }

    const trimmed = apiKey.trim();
    const trimmedBaseURL = baseURL.trim();
    if (!trimmed || (isBifrost && !trimmedBaseURL)) return;

    const attempt = ++attemptRef.current;
    setBusy(true);
    setError(null);

    try {
      const before = new Set(settings.credentials.map(c => c.id));
      const next = await host.addCredential({
        name: provider.name,
        providerId: provider.id,
        apiKey: trimmed,
        ...(isBifrost ? {baseURL: trimmedBaseURL} : {}),
      });

      if (!mountedRef.current || attemptRef.current !== attempt) return;
      onSettings(next);

      const added = next.credentials.find(c => !before.has(c.id));
      const credential = added && (await waitForCheck(added.id, attempt));
      if (!mountedRef.current || attemptRef.current !== attempt) return;

      if (!credential) {
        throw new Error(
          "The key was saved, but n8n Loop couldn't find it again. Check Settings → Models.",
        );
      }

      // A key that doesn't work isn't kept, so trying again starts clean.
      if (credential.status === 'error' || credential.status === 'checking') {
        onSettings(
          await host.settings({
            type: 'settings.removeCredential',
            credentialId: credential.id,
            keepModels: true,
          }),
        );

        throw new Error(
          credential.status === 'checking'
            ? 'The connection test timed out. Try again.'
            : (credential.statusMessage ?? 'The connection test failed.'),
        );
      }

      await enableDefaultModel(credential.id, attempt);
    } catch (e) {
      if (mountedRef.current) setError(ipcErrorMessage(e));
    } finally {
      if (mountedRef.current) setBusy(false);
    }
  };

  return (
    <div className="relative isolate flex min-h-full w-full animate-[rise-in_260ms_var(--ease-out)] flex-col items-center justify-center px-6 py-10">
      <PixelDither />

      <div className="w-full max-w-[468px]">
        <div className="flex flex-col items-center text-center">
          <Mascot size={76} expression="default" />
          <h1 className="mt-4 text-[21px] leading-tight font-medium tracking-[-0.02em] text-ink">
            Connect an AI model
          </h1>
          <p className="mt-1.5 type-small text-muted-ink">
            {local()
              ? 'Sign in with your subscription or paste an API key to start chatting.'
              : 'Paste an API key to start chatting in this workspace.'}
          </p>
        </div>

        <div
          role="tablist"
          tabIndex={-1}
          onKeyDown={moveTabFocus}
          aria-label="AI providers"
          className="mt-6 flex items-center gap-1 rounded-lg bg-surface-card p-1"
        >
          {PROVIDERS.map(p => {
            const active = p.id === provider.id;

            return (
              <button
                key={p.id}
                type="button"
                role="tab"
                tabIndex={active ? 0 : -1}
                aria-selected={active}
                disabled={busy}
                onClick={() => {
                  setProviderId(p.id);
                  setError(null);
                }}
                className={cn(
                  'flex min-w-0 flex-auto items-center justify-center gap-1.5 overflow-hidden rounded-md px-2 py-1.5 text-[12px] font-medium transition-colors disabled:opacity-50',
                  active
                    ? 'bg-surface text-ink shadow-xs'
                    : 'text-muted-soft hover:text-ink',
                )}
              >
                <ProviderAvatar providerId={p.id} name={p.name} size={15} />
                <span className="truncate">{p.name}</span>
              </button>
            );
          })}
        </div>

        {isSubscriptionProvider && (
          <div className="mt-4">
            <span className="block text-[12px] font-medium text-muted-ink">
              Authentication
            </span>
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
                      provider.id === 'anthropic'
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
                    disabled={busy}
                    onClick={() => {
                      setAuthMode(opt.id);
                      setError(null);
                    }}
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

        {isBifrost && (
          <div className="mt-4">
            <label
              htmlFor="inline-model-base-url"
              className="block text-[12px] font-medium text-muted-ink"
            >
              Gateway URL
            </label>
            <input
              id="inline-model-base-url"
              autoFocus
              type="url"
              value={baseURL}
              disabled={busy}
              spellCheck={false}
              autoComplete="off"
              placeholder="https://bifrost.example.com"
              onChange={e => {
                setBaseURL(e.target.value);
                setError(null);
              }}
              onKeyDown={e => {
                if (e.key === 'Enter' && canSubmit) {
                  e.preventDefault();
                  void handleConnect();
                }
              }}
              className="mt-1.5 h-10 w-full rounded-lg border border-hairline bg-surface px-3.5 font-mono text-[13px] text-ink placeholder:text-muted-soft focus:border-ink focus:outline-none disabled:opacity-50"
            />
          </div>
        )}

        {useSubscription ? (
          <div className="mt-4 rounded-lg border border-hairline-soft bg-surface-card/60 px-3.5 py-3">
            <p className="text-[13px] leading-relaxed text-muted-ink">
              {provider.id === 'anthropic'
                ? 'Connects through your local Claude Code CLI using your Claude Pro or Max plan. If you are not signed in yet, Claude Code will open your browser to sign in.'
                : 'Opens OpenAI in your browser to sign in with your ChatGPT Plus or Pro account. No API key needed.'}
            </p>
            {(connectedModel || busy) && (
              <div className="mt-2 flex items-center justify-between text-[12px]">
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
          <div className="mt-4">
            <div className="flex items-center justify-between text-[12px]">
              <label
                htmlFor="inline-model-api-key"
                className="font-medium text-muted-ink"
              >
                {isBifrost ? 'Virtual key' : `${provider.name} API key`}
              </label>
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
            </div>

            <div className="relative mt-1.5">
              <input
                id="inline-model-api-key"
                autoFocus={!isBifrost}
                type={revealKey ? 'text' : 'password'}
                value={apiKey}
                disabled={busy}
                spellCheck={false}
                autoComplete="off"
                placeholder={provider.placeholder}
                onChange={e => handleKeyChange(e.target.value)}
                onKeyDown={e => {
                  if (e.key === 'Enter' && canSubmit) {
                    e.preventDefault();
                    void handleConnect();
                  }
                }}
                className="h-10 w-full rounded-lg border border-hairline bg-surface px-3.5 pr-10 font-mono text-[13px] text-ink placeholder:text-muted-soft focus:border-ink focus:outline-none disabled:opacity-50"
              />
              {connectedModel && (
                <CheckIcon className="absolute top-1/2 right-3 size-4 -translate-y-1/2 text-success-ink" />
              )}
              {!connectedModel && apiKey.length > 0 && (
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
              )}
            </div>

            <div className="mt-2 flex items-center justify-between text-[12px] text-muted-soft">
              <span className="inline-flex items-center gap-1.5">
                <LockIcon className="size-3" />
                Encrypted on this device, never shared
              </span>
              {connectedModel && (
                <span className="font-medium text-success-ink">
                  Using {connectedModel}
                </span>
              )}
              {!connectedModel && busy && (
                <span className="inline-flex items-center gap-1.5 text-muted-ink">
                  <Loader2Icon className="size-3 animate-spin" />
                  Checking key…
                </span>
              )}
            </div>
          </div>
        )}

        {error && (
          <Alert variant="destructive" className="mt-4">
            <CircleAlertIcon />
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        )}

        <div className="mt-6 flex flex-col items-center gap-3">
          <button
            type="button"
            disabled={!canSubmit}
            onClick={() => void handleConnect()}
            className="inline-flex h-9 w-full items-center justify-center gap-2 rounded-lg bg-ink text-[13px] font-medium text-canvas transition-opacity hover:opacity-90 disabled:opacity-40"
          >
            {busy && <Loader2Icon className="size-3.5 animate-spin" />}
            {useSubscription
              ? busy
                ? 'Waiting for sign-in…'
                : error
                  ? 'Try again'
                  : provider.id === 'anthropic'
                    ? 'Sign in with Claude'
                    : 'Sign in with ChatGPT'
              : error
                ? 'Try again'
                : `Connect ${provider.name}`}
            {!busy && <ArrowRightIcon className="size-3.5" />}
          </button>

          {useSubscription && busy ? (
            <button
              type="button"
              onClick={handleCancelSignIn}
              className="text-[12px] text-muted-soft transition-colors hover:text-ink"
            >
              Cancel sign-in
            </button>
          ) : (
            <button
              type="button"
              disabled={busy}
              onClick={onOpenSettings}
              className="inline-flex items-center gap-1.5 text-[12px] text-muted-soft transition-colors hover:text-ink disabled:opacity-50"
            >
              <SettingsIcon className="size-3" />
              More providers &amp; local models in Settings
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

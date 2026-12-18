import type {McpCatalogEntry, SubscriptionProvider} from '@n8n-loop/protocol';
import type {ImportScan} from '@n8n-loop/protocol/host-api/imports';
import type {
  AppSettings,
  CatalogModelSummary,
  ProviderSummary,
} from '@n8n-loop/protocol/host-api/types';
import {useCallback, useEffect, useMemo, useRef, useState} from 'react';

import {useMcpCatalog} from '@/features/mcp/use-mcp-catalog';
import {useMcpView} from '@/features/mcp/use-mcp-view';
import {host, local} from '@/lib/host';
import {ipcErrorMessage} from '@/lib/ipc-error';
import {telemetry} from '@/lib/telemetry';
import {
  type ColorMode,
  getColorMode,
  getThemePreference,
  setThemePreference,
  subscribeTheme,
  type ThemePreference,
} from '@/lib/theme';

import {
  BIFROST,
  LOCAL,
  type ProviderId,
  type ProviderRow,
} from './connect-step';
import {defaultModel, MAJOR_PROVIDERS, providerForKey} from './default-model';
import {hasNewItems} from './import-choices';
import {computeSteps, nextStep, prevStep, type StepId} from './steps';

/** The providers shown in the segmented picker; the rest sit behind "All providers". */
const PINNED: readonly {
  id: ProviderId;
  name: string;
  hint: string;
  keyUrl?: string;
}[] = [
  {
    id: 'anthropic',
    name: 'Anthropic',
    hint: 'Claude Opus, Sonnet, Haiku',
    keyUrl: 'https://console.anthropic.com/settings/keys',
  },
  {
    id: 'openai',
    name: 'OpenAI',
    hint: 'GPT-6 family',
    keyUrl: 'https://platform.openai.com/api-keys',
  },
  {
    id: 'google',
    name: 'Google',
    hint: 'Gemini 4 & Flash',
    keyUrl: 'https://aistudio.google.com/apikey',
  },
  {
    id: 'openrouter',
    name: 'OpenRouter',
    hint: 'Hundreds of models, one key',
    keyUrl: 'https://openrouter.ai/keys',
  },
  {
    id: BIFROST,
    name: 'Bifrost',
    hint: 'AI gateway with virtual keys',
  },
];

const CUSTOM_ROW: ProviderRow = {
  id: LOCAL,
  name: 'Custom',
  detail: 'Ollama, LM Studio, vLLM…',
};

/** The window a custom local model gets until the user sets it in Settings. */
const LOCAL_CONTEXT = 32_768;

const isMajor = (id: ProviderId) =>
  (MAJOR_PROVIDERS as readonly string[]).includes(id);

const providerRow = (p: ProviderSummary): ProviderRow => ({
  id: p.id,
  name: p.name,
  detail: `${p.modelCount} ${p.modelCount === 1 ? 'model' : 'models'}`,
});

export function useOnboarding({
  settings,
  onSettings,
  onDone,
  initialStep = 'welcome',
}: {
  settings: AppSettings;
  onSettings: (s: AppSettings) => void;
  onDone: () => void;
  initialStep?: StepId;
}) {
  const [provider, setProvider] = useState<ProviderId>('anthropic');
  const [authMode, setAuthMode] = useState<'subscription' | 'api-key'>(
    'subscription',
  );

  const [apiKey, setApiKey] = useState('');
  const [localBaseURL, setLocalBaseURL] = useState('http://localhost:11434/v1');
  const [bifrostBaseURL, setBifrostBaseURL] = useState('');
  const baseURL = provider === BIFROST ? bifrostBaseURL : localBaseURL;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [credentialId, setCredentialId] = useState<string | null>(null);
  const [catalog, setCatalog] = useState<CatalogModelSummary[]>([]);
  const [modelId, setModelId] = useState('');
  const [connectedModel, setConnectedModel] = useState<string | null>(null);
  const [catalogProviders, setCatalogProviders] = useState<ProviderSummary[]>(
    [],
  );

  const [showOthers, setShowOthers] = useState(false);
  /** The provider picked from the full list, kept alongside the pinned ones. */
  const [extra, setExtra] = useState<ProviderId | null>(null);
  /** What other coding agents here have to bring over; looked up at once, so it's known by the time a model is set. */
  const [scan, setScan] = useState<ImportScan | null>(null);
  const [current, setCurrent] = useState<StepId>(initialStep);

  const [mode, setMode] = useState<ColorMode>(getColorMode);
  const [themePref, setThemePref] =
    useState<ThemePreference>(getThemePreference);

  const mcp = useMcpView();
  const mcpCatalog = useMcpCatalog({});
  const mcpEntries = useMemo(
    () => mcpCatalog?.entries ?? [],
    [mcpCatalog?.entries],
  );

  // Track mount lifetime and active connection attempt so polling/timers cancel cleanly on unmount or reset.
  const mountedRef = useRef(true);
  const attemptRef = useRef(0);
  const completedTrackedRef = useRef(false);
  const activeSignInRef = useRef<SubscriptionProvider | null>(null);
  const signInCanceledRef = useRef(false);

  useEffect(() => {
    mountedRef.current = true;

    return () => {
      mountedRef.current = false;
      attemptRef.current += 1;
      const active = activeSignInRef.current;

      if (active) {
        signInCanceledRef.current = true;
        activeSignInRef.current = null;
        void local()?.cancelSubscriptionSignIn(active);
      }
    };
  }, []);

  // Stay in sync with OS color scheme changes when preference is 'system'.
  useEffect(
    () =>
      subscribeTheme(() => {
        setMode(getColorMode());
        setThemePref(getThemePreference());
      }),
    [],
  );

  // Preload providers and local import scan in parallel on mount.
  useEffect(() => {
    let active = true;

    void host
      .getProviders()
      .then(list => {
        if (active) setCatalogProviders(list);
      })
      .catch(() => {});

    void local()
      ?.scanImports()
      .then(result => {
        if (active) setScan(result);
      })
      .catch(() => {});

    return () => {
      active = false;
    };
  }, []);

  const pickTheme = useCallback((pref: ThemePreference) => {
    setThemePreference(pref);
    setThemePref(pref);
    setMode(getColorMode());
  }, []);

  const canImport = scan !== null && hasNewItems(scan);
  const showTools = useMemo(
    () => mcpEntries.some(e => e.source === 'curated' && !e.config.command),
    [mcpEntries],
  );

  const needsModel = !isMajor(provider);

  // Only include the model picker step once a non-major provider is actually connected (so "Set up later" skips it).
  const steps = useMemo(
    () =>
      computeSteps({
        needsModel:
          (needsModel && credentialId !== null) || current === 'model',
        showTools,
        canImport,
      }),
    [needsModel, credentialId, current, showTools, canImport],
  );

  const stepIndex = steps.indexOf(current);

  const pinned = useMemo(
    () =>
      PINNED.filter(
        p => p.id !== 'openrouter' || catalogProviders.some(c => c.id === p.id),
      ),
    [catalogProviders],
  );

  const providerInfo = useMemo(() => {
    const pinnedInfo = PINNED.find(p => p.id === provider);

    return {
      name:
        provider === LOCAL
          ? 'Custom'
          : (pinnedInfo?.name ??
            catalogProviders.find(p => p.id === provider)?.name ??
            provider),
      keyUrl: pinnedInfo?.keyUrl,
    };
  }, [provider, catalogProviders]);

  const pinnedRows = useMemo<ProviderRow[]>(
    () => pinned.map(p => ({id: p.id, name: p.name, detail: p.hint})),
    [pinned],
  );

  const shownTabs = useMemo<ProviderRow[]>(() => {
    const extraSummary =
      extra && extra !== LOCAL
        ? catalogProviders.find(p => p.id === extra)
        : undefined;

    const extraRow =
      extra === LOCAL
        ? CUSTOM_ROW
        : extraSummary
          ? providerRow(extraSummary)
          : null;

    if (!extraRow) return pinnedRows;

    // Keep the segmented control to the same slot count so provider names don't truncate.
    return [
      ...pinnedRows.slice(0, Math.max(pinnedRows.length - 1, 0)),
      extraRow,
    ];
  }, [pinnedRows, extra, catalogProviders]);

  const allProviders = useMemo<ProviderRow[]>(() => {
    const others = catalogProviders.filter(
      p => !PINNED.some(x => x.id === p.id),
    );

    return [...pinnedRows, ...others.map(providerRow), CUSTOM_ROW];
  }, [pinnedRows, catalogProviders]);

  /** Changing the provider, URL or key after connecting drops the saved credential so Connect starts over. */
  const resetConnection = useCallback(() => {
    attemptRef.current += 1;
    setError(null);
    setConnectedModel(null);
    if (!credentialId) return;
    const stale = credentialId;
    setCredentialId(null);
    setCatalog([]);
    setModelId('');
    void host
      .settings({
        type: 'settings.removeCredential',
        credentialId: stale,
        keepModels: true,
      })
      .then(s => {
        if (mountedRef.current) onSettings(s);
      })
      .catch(() => {});
  }, [credentialId, onSettings]);

  const pickProvider = useCallback(
    (id: ProviderId, clearKey = true) => {
      if (id === provider) return;
      resetConnection();
      setProvider(id);
      if (clearKey) setApiKey('');
      if (!PINNED.some(p => p.id === id)) setExtra(id);
      else if (id === 'openrouter' || id === BIFROST) setExtra(null);
    },
    [provider, resetConnection],
  );

  const handleKeyChange = useCallback(
    (v: string) => {
      resetConnection();
      setApiKey(v);
      const detected = providerForKey(v);

      if (
        detected &&
        detected !== provider &&
        (detected !== 'openrouter' ||
          catalogProviders.some(c => c.id === 'openrouter'))
      ) {
        pickProvider(detected, false);
        setAuthMode('api-key');
      }
    },
    [resetConnection, provider, catalogProviders, pickProvider],
  );

  const handleAuthModeChange = useCallback(
    (next: 'subscription' | 'api-key') => {
      if (next === authMode) return;
      resetConnection();
      setAuthMode(next);
    },
    [authMode, resetConnection],
  );

  const cancelSignIn = useCallback(() => {
    const active = activeSignInRef.current;
    if (!active) return;
    signInCanceledRef.current = true;
    activeSignInRef.current = null;
    void local()?.cancelSubscriptionSignIn(active);
  }, []);

  const handleBaseURLChange = useCallback(
    (v: string) => {
      resetConnection();
      if (provider === BIFROST) setBifrostBaseURL(v);
      else setLocalBaseURL(v);
    },
    [resetConnection, provider],
  );

  /**
   * Opens the Personal workspace (making it when missing) and hands over to Home. A remote host has no folder of its own
   * for one (its projects are git repositories), so there Home starts with no project.
   */
  const finish = useCallback(
    async (importedFrom?: string) => {
      if (!completedTrackedRef.current) {
        completedTrackedRef.current = true;
        telemetry.track('onboarding_completed', {
          imported_from: importedFrom || 'none',
          providers_configured_count: settings.credentials.length,
          mcp_servers_count: mcp.view?.servers.length ?? 0,
        });
      }

      if (local()) await host.createPersonalProject();
      if (mountedRef.current) onDone();
    },
    [onDone, settings.credentials.length, mcp.view?.servers.length],
  );

  const skip = useCallback(async () => {
    attemptRef.current += 1;
    setBusy(true);
    await finish().catch(() => {
      if (mountedRef.current) onDone();
    });
  }, [finish, onDone]);

  const advanceFrom = useCallback(
    async (from: StepId, importedFrom?: string) => {
      telemetry.track('onboarding_step_completed', {step: from});
      const next = nextStep(steps, from);
      if (next) setCurrent(next);
      else await finish(importedFrom);
    },
    [steps, finish],
  );

  const run = useCallback(async (work: () => Promise<void>) => {
    setBusy(true);
    setError(null);

    try {
      await work();
    } catch (err) {
      if (mountedRef.current) setError(ipcErrorMessage(err));
    } finally {
      if (mountedRef.current) setBusy(false);
    }
  }, []);

  /** Adds a model on the new credential and makes it the default. */
  const enableModel = useCallback(
    async (
      input: Parameters<typeof host.addModels>[0][number],
      credential: string,
    ) => {
      let s = await host.addModels([input]);
      const added = s.models.find(
        m => m.credentialId === credential && m.modelId === input.modelId,
      );

      if (added) s = await host.updateSettings({defaultModelId: added.id});
      if (mountedRef.current) onSettings(s);

      return added?.name ?? input.modelId;
    },
    [onSettings],
  );

  /**
   * Waits for the host's credential verification call to settle, respecting unmount and reset cancellation.
   */
  const waitForCheck = useCallback(
    async (id: string, attempt: number) => {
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
    },
    [onSettings],
  );

  const isSubscriptionProvider =
    Boolean(local()) && (provider === 'anthropic' || provider === 'openai');

  const useSubscription = isSubscriptionProvider && authMode === 'subscription';

  const connect = useCallback(
    () =>
      run(async () => {
        const attempt = ++attemptRef.current;
        const before = new Set(settings.credentials.map(c => c.id));

        if (
          useSubscription &&
          (provider === 'anthropic' || provider === 'openai')
        ) {
          const desktopApi = local();

          if (!desktopApi) {
            throw new Error(
              'Subscription sign-in is only available in the desktop app.',
            );
          }

          signInCanceledRef.current = false;
          activeSignInRef.current = provider;
          let s: AppSettings;

          try {
            s = await desktopApi.signInSubscription(provider);
          } catch (err) {
            if (signInCanceledRef.current) return;
            throw err;
          } finally {
            if (activeSignInRef.current === provider) {
              activeSignInRef.current = null;
            }
          }

          if (!mountedRef.current || attemptRef.current !== attempt) return;
          onSettings(s);

          const expectedAuthKind =
            provider === 'anthropic'
              ? 'claude-subscription'
              : 'chatgpt-subscription';

          const credential =
            s.credentials.find(c => !before.has(c.id)) ??
            s.credentials.find(c => c.authKind === expectedAuthKind);

          if (!credential) {
            throw new Error(
              "The subscription connected, but n8n Loop couldn't find it again. Check Settings → Models.",
            );
          }

          setCredentialId(credential.id);

          let models: CatalogModelSummary[] = [];

          if (provider === 'anthropic') {
            models = await host
              .discoverCredentialModels(credential.id)
              .catch(() => []);
          }

          if (models.length === 0) {
            models =
              (await host.getCatalog()).find(p => p.id === provider)?.models ??
              [];
          }

          if (!mountedRef.current || attemptRef.current !== attempt) return;

          const pick = defaultModel(provider, models);

          if (!pick) {
            throw new Error(
              `No ${providerInfo.name} models are available yet. Add one in Settings → Models.`,
            );
          }

          const name = await enableModel(
            {
              kind: 'catalog',
              providerId: provider,
              modelId: pick.id,
              credentialId: credential.id,
            },
            credential.id,
          );

          if (!mountedRef.current || attemptRef.current !== attempt) return;

          setConnectedModel(name);

          await new Promise(r => setTimeout(r, 650));
          if (!mountedRef.current || attemptRef.current !== attempt) return;

          await advanceFrom('connect');

          return;
        }

        let credentialInput: Parameters<typeof host.addCredential>[0];

        if (provider === LOCAL) {
          credentialInput = {
            name: 'Custom',
            providerId: 'custom',
            adapter: 'openai-compatible',
            baseURL: baseURL.trim(),
            // Local servers rarely check the key, but a credential needs one.
            apiKey: apiKey.trim() || 'local',
          };
        } else if (provider === BIFROST) {
          credentialInput = {
            name: 'Bifrost',
            providerId: BIFROST,
            baseURL: baseURL.trim(),
            apiKey: apiKey.trim(),
          };
        } else {
          credentialInput = {
            name: providerInfo.name,
            providerId: provider,
            apiKey: apiKey.trim(),
          };
        }

        const s = await host.addCredential(credentialInput);

        if (!mountedRef.current || attemptRef.current !== attempt) return;
        onSettings(s);

        const added = s.credentials.find(c => !before.has(c.id));
        const credential = added && (await waitForCheck(added.id, attempt));
        if (!mountedRef.current || attemptRef.current !== attempt) return;

        if (!credential) {
          throw new Error(
            "The key was saved, but n8n Loop couldn't find it again. Check Settings → Models.",
          );
        }

        // A key that doesn't work isn't kept: trying again starts clean, and skipping leaves nothing broken behind.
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

        setCredentialId(credential.id);

        if (provider === LOCAL) {
          setCurrent('model');

          return;
        }

        const models =
          provider === BIFROST
            ? await host.discoverCredentialModels(credential.id)
            : ((await host.getCatalog()).find(p => p.id === provider)?.models ??
              []);

        if (!mountedRef.current || attemptRef.current !== attempt) return;

        if (provider === BIFROST && models.length === 0) {
          throw new Error(
            "No models were returned by this Bifrost gateway. Check the virtual key's permissions.",
          );
        }

        const pick = defaultModel(provider, models);

        if (needsModel) {
          setCatalog(models);
          setModelId(pick?.id ?? '');
          setCurrent('model');

          return;
        }

        if (!pick) {
          throw new Error(
            `No ${providerInfo.name} models are available yet. Add one in Settings → Models.`,
          );
        }

        const name = await enableModel(
          {
            kind: 'catalog',
            providerId: provider,
            modelId: pick.id,
            credentialId: credential.id,
          },
          credential.id,
        );

        if (!mountedRef.current || attemptRef.current !== attempt) return;

        setConnectedModel(name);

        // Let "Using <model>" show for a beat, then move on by itself.
        await new Promise(r => setTimeout(r, 650));
        if (!mountedRef.current || attemptRef.current !== attempt) return;

        await advanceFrom('connect');
      }),
    [
      run,
      settings.credentials,
      useSubscription,
      provider,
      baseURL,
      apiKey,
      providerInfo.name,
      onSettings,
      waitForCheck,
      needsModel,
      enableModel,
      advanceFrom,
    ],
  );

  const chooseModel = useCallback(
    () =>
      run(async () => {
        if (!credentialId || !modelId.trim()) return;
        await enableModel(
          provider === LOCAL
            ? {
                kind: 'custom',
                name: modelId.trim(),
                modelId: modelId.trim(),
                credentialId,
                contextWindow: LOCAL_CONTEXT,
                reasoning: [],
              }
            : {kind: 'catalog', providerId: provider, modelId, credentialId},
          credentialId,
        );

        await advanceFrom('model');
      }),
    [run, credentialId, modelId, enableModel, provider, advanceFrom],
  );

  const saveMcpServer = useCallback(
    async (entry: McpCatalogEntry) => {
      await mcp.send({
        type: 'mcp.save',
        name: entry.server,
        config: entry.config,
      });
    },
    [mcp],
  );

  const signInMcpServer = useCallback(
    async (name: string) => {
      await mcp.send({type: 'mcp.signIn', name});
    },
    [mcp],
  );

  const cancelMcpSignIn = useCallback(
    async (name: string) => {
      await mcp.send({type: 'mcp.cancelSignIn', name});
    },
    [mcp],
  );

  const restartMcpServer = useCallback(
    async (name: string) => {
      await mcp.send({type: 'mcp.restart', name});
    },
    [mcp],
  );

  const signOutMcpServer = useCallback(
    async (name: string) => {
      await mcp.send({type: 'mcp.signOut', name});
    },
    [mcp],
  );

  const removeMcpServer = useCallback(
    async (name: string) => {
      await mcp.send({type: 'mcp.remove', name});
    },
    [mcp],
  );

  const importSignInFile = useCallback(
    async (file: string) => {
      await mcp.send({type: 'mcp.importClients', file});
    },
    [mcp],
  );

  const goBack = useCallback(() => {
    if (busy) return;

    if (current === 'connect' && showOthers) {
      setShowOthers(false);

      return;
    }

    const prev = prevStep(steps, current);
    if (prev) setCurrent(prev);
  }, [busy, current, showOthers, steps]);

  const connected =
    connectedModel !== null || (credentialId !== null && needsModel);

  const locked = busy || connectedModel !== null;

  return {
    // Steps
    steps,
    stepIndex,
    current,
    setCurrent,
    goBack,
    advanceFrom,
    finish,
    skip,
    run,

    // Theme
    mode,
    themePref,
    pickTheme,

    // Connect & Model
    provider,
    providerInfo,
    authMode,
    handleAuthModeChange,
    cancelSignIn,
    apiKey,
    baseURL,
    shownTabs,
    allProviders,
    showOthers,
    setShowOthers,
    pickProvider,
    handleKeyChange,
    handleBaseURLChange,
    catalog,
    modelId,
    setModelId,
    connected,
    connectedModel,
    needsModel,
    busy,
    locked,
    error,
    connect,
    chooseModel,

    // Tools (MCP)
    mcpEntries,
    mcpView: mcp.view,
    saveMcpServer,
    signInMcpServer,
    cancelMcpSignIn,
    restartMcpServer,
    signOutMcpServer,
    removeMcpServer,
    importSignInFile,

    // Import
    scan,
  };
}

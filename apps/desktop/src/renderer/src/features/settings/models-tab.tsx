import type {
  AddModelInput,
  CredentialInput,
  CredentialUpdate,
  ModelUpdate,
} from '@n8n-loop/protocol/host-api/inputs';
import type {
  AppSettings,
  CatalogProviderSummary,
  CredentialSummary,
  ProviderSummary,
} from '@n8n-loop/protocol/host-api/types';
import {
  ChevronRightIcon,
  CircleAlertIcon,
  RefreshCwIcon,
  SearchIcon,
} from 'lucide-react';
import {useEffect, useState} from 'react';

import {PlusIcon} from '@/components/icons';
import {
  SettingsCard,
  SettingsHeader,
  SettingsRow,
  SettingsSection,
} from '@/components/settings-group';
import {StatusDot} from '@/components/status-dot';
import {Alert, AlertDescription} from '@/components/ui/alert';
import {Badge} from '@/components/ui/badge';
import {Button} from '@/components/ui/button';
import {Input} from '@/components/ui/input';
import {Tooltip, TooltipContent, TooltipTrigger} from '@/components/ui/tooltip';
import {host} from '@/lib/host';
import {ipcErrorMessage} from '@/lib/ipc-error';
import {cn} from '@/lib/utils';

import {AddCredentialDialog} from './add-credential-dialog';
import type {Save} from './agent-tab';
import {CredentialStatusDot} from './credential-status';
import {ModelControls} from './model-controls';
import {providerConnections} from './model-library';
import {ProviderAvatar} from './provider-avatar';
import {ProviderPage} from './provider-page';
import {quietOthers, RECOMMENDED_PROVIDER} from './recommended-provider';
import {TaskModels} from './task-models';

export interface CredentialActions {
  add: (input: CredentialInput) => Promise<void>;
  update: (id: string, update: CredentialUpdate) => Promise<void>;
  remove: (id: string) => Promise<void>;
  /** Re-runs the connection check; the result comes back as the credential's status. */
  test: (id: string) => Promise<void>;
}

export interface ModelActions {
  add: (inputs: AddModelInput[]) => Promise<void>;
  update: (id: string, update: ModelUpdate) => Promise<void>;
  remove: (id: string) => Promise<void>;
}

export type Run = (action: () => Promise<unknown>) => Promise<void>;

const CUSTOM = 'custom';

/** How many providers to connect are listed before "Show all"; models.dev has a couple of hundred. */
const PREVIEW_COUNT = 6;

/** Models settings: connected providers, the providers you can connect, and the models background jobs use. */
export function ModelsTab({
  settings,
  blurb,
  open,
  onOpen: setOpen,
  onModels,
  onCredentials,
  onSave,
}: {
  settings: AppSettings;
  blurb: string;
  /** The provider page being shown, by credential id; kept by the app so a refresh stays on it. */
  open: string | null;
  onOpen: (id: string | null) => void;
  onModels: ModelActions;
  onCredentials: CredentialActions;
  onSave: Save;
}) {
  const [providers, setProviders] = useState<ProviderSummary[]>([]);
  const [catalog, setCatalog] = useState<CatalogProviderSummary[]>();
  const [refreshing, setRefreshing] = useState(false);
  const [connecting, setConnecting] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [showAll, setShowAll] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    host
      .getProviders()
      .then(list => {
        if (!cancelled) setProviders(list);
      })
      .catch(() => {});

    void host.getCatalog().then(
      list => {
        if (!cancelled) setCatalog(list);
      },
      () => {
        if (!cancelled) setCatalog([]);
      },
    );

    return () => {
      cancelled = true;
    };
  }, []);

  const refreshCatalog = async () => {
    if (refreshing) return;
    setRefreshing(true);

    try {
      setCatalog(await host.refreshCatalog());
      setProviders(await host.getProviders());
      setError(null);
    } catch (err) {
      setError(ipcErrorMessage(err));
    } finally {
      setRefreshing(false);
    }
  };

  const run: Run = async action => {
    try {
      await action();
      setError(null);
    } catch (err) {
      setError(ipcErrorMessage(err));
    }
  };

  const alert = error && (
    <Alert variant="destructive" className="my-4">
      <CircleAlertIcon />
      <AlertDescription>{error}</AlertDescription>
    </Alert>
  );

  const dialog = connecting && (
    <AddCredentialDialog
      providerId={connecting}
      onClose={() => setConnecting(null)}
      onAdd={async input => {
        await onCredentials.add(input);
        setQuery('');
      }}
    />
  );

  const connections = providerConnections(settings, catalog ?? []);
  const connectedIds = new Set(
    connections.map(row => row.connection.providerId),
  );

  const current = connections.find(row => row.key === open);

  if (current) {
    return (
      <>
        <ProviderPage
          key={current.key}
          connection={current.connection}
          settings={settings}
          onBack={() => setOpen(null)}
          onModels={onModels}
          onCredentials={onCredentials}
          onAddKey={() => setConnecting(current.connection.providerId)}
          run={run}
        />
        {dialog}
        {alert}
      </>
    );
  }

  const q = query.trim().toLowerCase();
  const available = providers
    .filter(
      p =>
        !connectedIds.has(p.id) &&
        (!q || `${p.name} ${p.id}`.toLowerCase().includes(q)),
    )
    // The recommended provider leads, so it's never hidden behind "Show all".
    .sort(
      (a, b) =>
        Number(b.id === RECOMMENDED_PROVIDER) -
        Number(a.id === RECOMMENDED_PROVIDER),
    );

  const shown = q || showAll ? available : available.slice(0, PREVIEW_COUNT);

  // Only for someone who hasn't connected a provider yet; after that the list is just a list.
  const suggesting = connections.length === 0;

  const unconnected = settings.models.filter(
    m =>
      !m.credentialId &&
      m.keySource === 'missing' &&
      (m.source === 'custom' || !connectedIds.has(m.providerId)),
  );

  return (
    <>
      <SettingsHeader title="Models" description={blurb}>
        <Tooltip>
          <TooltipTrigger
            render={
              <Button
                size="icon-sm"
                variant="outline"
                aria-label="Refresh model catalog"
                disabled={refreshing}
                onClick={() => void refreshCatalog()}
              />
            }
          >
            <RefreshCwIcon
              size={13}
              className={refreshing ? 'animate-spin' : undefined}
            />
          </TooltipTrigger>
          <TooltipContent>Refresh model catalog</TooltipContent>
        </Tooltip>
      </SettingsHeader>

      {connections.length > 0 && (
        <SettingsSection
          title="Connected"
          hint="Open a provider to manage its connection and favorites."
        >
          <SettingsCard>
            {connections.map(({key, connection: c}) => (
              <SettingsRow
                key={key}
                role="button"
                tabIndex={0}
                onClick={() => setOpen(key)}
                onKeyDown={e => {
                  if (e.key !== 'Enter' && e.key !== ' ') return;
                  e.preventDefault();
                  setOpen(key);
                }}
                className="group/row cursor-pointer rounded-(--radius-xs) focus-visible:outline-2 focus-visible:outline-ring"
                icon={
                  <ProviderAvatar providerId={c.providerId} name={c.name} />
                }
                title={c.name}
                description={
                  c.id === null ? 'Environment variable' : connectedDetail(c)
                }
              >
                {c.id === null ? (
                  <StatusDot tone="good" />
                ) : (
                  <CredentialStatusDot credential={c} />
                )}
                <ChevronRightIcon
                  size={14}
                  className="text-muted-ink transition-colors group-hover/row:text-ink"
                />
              </SettingsRow>
            ))}
          </SettingsCard>
        </SettingsSection>
      )}

      {catalog && unconnected.length > 0 && (
        <SettingsSection
          title="Disconnected models"
          hint="Connect the provider to use these models again."
        >
          <SettingsCard>
            {unconnected.map(m => (
              <SettingsRow
                key={m.id}
                title={m.name}
                description={m.providerName}
              >
                <ModelControls
                  model={m}
                  credentials={settings.credentials}
                  showCredential
                  actions={onModels}
                  run={run}
                />
              </SettingsRow>
            ))}
          </SettingsCard>
        </SettingsSection>
      )}

      {connections.length > 0 && (
        <TaskModels settings={settings} onSave={onSave} />
      )}

      {alert}

      <SettingsSection
        title="Connect a provider"
        hint={`${providers.length} providers from models.dev, or any OpenAI-compatible endpoint.`}
        actions={
          <>
            <div className="relative flex-1">
              <SearchIcon
                size={13}
                className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-muted-ink"
              />
              <Input
                value={query}
                onChange={e => setQuery(e.target.value)}
                placeholder="Search"
                aria-label="Search providers"
                className="h-8 pl-8"
                spellCheck={false}
              />
            </div>
            <Button
              size="sm"
              variant="outline"
              onClick={() => setConnecting(CUSTOM)}
            >
              <PlusIcon size={13} />
              Custom provider
            </Button>
          </>
        }
      >
        {available.length === 0 ? (
          <p className="type-small text-muted-ink">
            No providers match “{query.trim()}”.
          </p>
        ) : (
          <SettingsCard>
            {shown.map(p => {
              const recommended = suggesting && p.id === RECOMMENDED_PROVIDER;

              return (
                <SettingsRow
                  key={p.id}
                  className={cn(
                    'min-h-14 py-3',
                    suggesting &&
                      quietOthers(available, p.id) &&
                      'opacity-60 grayscale transition-[opacity,filter] duration-(--duration-fast) focus-within:opacity-100 focus-within:grayscale-0 hover:opacity-100 hover:grayscale-0',
                  )}
                  icon={<ProviderAvatar providerId={p.id} name={p.name} />}
                  title={
                    <span className="flex items-center gap-2">
                      <span>{p.name}</span>
                      {recommended && (
                        <Badge
                          variant="outline"
                          className="h-[19px] rounded-full border-hairline bg-ink/8 px-2 text-[11px] font-medium text-ink"
                        >
                          Recommended
                        </Badge>
                      )}
                    </span>
                  }
                  description={
                    p.id === 'bifrost'
                      ? 'AI gateway · discovers allowed models'
                      : `${p.modelCount} ${p.modelCount === 1 ? 'model' : 'models'}`
                  }
                >
                  <Button
                    size="xs"
                    variant={recommended ? 'default' : 'outline'}
                    onClick={() => setConnecting(p.id)}
                  >
                    Connect
                  </Button>
                </SettingsRow>
              );
            })}
            {shown.length < available.length && (
              <button
                type="button"
                onClick={() => setShowAll(true)}
                className="flex h-11 items-center gap-1 border-t border-hairline-soft type-small text-muted-ink transition-colors hover:text-ink"
              >
                Show all {available.length} providers
                <ChevronRightIcon size={13} />
              </button>
            )}
          </SettingsCard>
        )}
      </SettingsSection>

      {dialog}
    </>
  );
}

function connectedDetail(c: CredentialSummary) {
  if ((c.providerId === CUSTOM || c.providerId === 'bifrost') && c.baseURL) {
    try {
      return new URL(c.baseURL).host;
    } catch {
      return c.baseURL;
    }
  }

  return c.name !== c.providerName ? c.providerName : undefined;
}

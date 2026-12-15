import type {
  AppSettings,
  CatalogModelSummary,
  ModelSummary,
} from '@n8n-loop/protocol/host-api/types';
import {EllipsisIcon, InfoIcon, RefreshCwIcon, SearchIcon} from 'lucide-react';
import {
  type FormEvent,
  type ReactNode,
  useEffect,
  useMemo,
  useState,
} from 'react';

import {PencilIcon, PlusIcon, XIcon} from '@/components/icons';
import {FavoriteButton} from '@/components/model-browser';
import {Skeleton} from '@/components/model-loading';
import {
  SettingsCard,
  SettingsHeader,
  SettingsRow,
  SettingsSection,
} from '@/components/settings-group';
import {Badge} from '@/components/ui/badge';
import {Button} from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import {Input} from '@/components/ui/input';
import {Tooltip, TooltipContent, TooltipTrigger} from '@/components/ui/tooltip';
import {host, local} from '@/lib/host';
import {ipcErrorMessage} from '@/lib/ipc-error';
import {formatTokens} from '@/lib/model-format';

import {AddModelDialog} from './add-model-dialog';
import {hasCredentialAuth} from './credential-auth';
import {credentialStatus} from './credential-state';
import {CredentialStatusDot} from './credential-status';
import {EditModelDialog} from './edit-model-dialog';
import {loadGatewayModels} from './gateway-models';
import {ModelControls} from './model-controls';
import {catalogId, type ProviderConnection} from './model-library';
import {useModelPreferences} from './model-library-state';
import type {CredentialActions, ModelActions, Run} from './models-tab';
import {ProviderAvatar} from './provider-avatar';

/** Manage the connection, favorites and saved model preferences. */
export function ProviderPage({
  connection: c,
  onAddKey,
  settings,
  onBack,
  onModels,
  onCredentials,
  run,
}: {
  connection: ProviderConnection;
  onAddKey: () => void;
  settings: AppSettings;
  onBack: () => void;
  onModels: ModelActions;
  onCredentials: CredentialActions;
  run: Run;
}) {
  const {favorites} = useModelPreferences();
  const [revision, setRevision] = useState(0);
  const [query, setQuery] = useState('');
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<ModelSummary | null>(null);
  const isBifrost = c.providerId === 'bifrost';

  const checkingKey = isBifrost && c.id !== null && c.status === 'checking';
  const request = useMemo(
    () => ({
      providerId: c.providerId,
      credentialId: c.id,
      baseURL: c.baseURL,
      hasKey: c.hasKey,
      checkingKey,
      revision,
    }),
    [c.providerId, c.id, c.baseURL, c.hasKey, checkingKey, revision],
  );

  const [result, setResult] = useState<{
    request: typeof request;
    models: CatalogModelSummary[];
    error?: string;
    pending?: boolean;
  }>();

  const current = result?.request === request ? result : undefined;
  const catalog = current?.models ?? [];
  const discoveryError = current?.error;
  const canLoad =
    !isBifrost || !!(request.hasKey && request.baseURL && request.credentialId);

  const discovering = canLoad && (!current || !!current.pending);

  useEffect(() => {
    if (!canLoad) return;
    let live = true;

    async function load() {
      if (isBifrost && request.credentialId) {
        return loadGatewayModels(request.credentialId, models => {
          if (live) setResult({request, models, pending: true});
        });
      }

      const all = await (request.revision
        ? host.refreshCatalog()
        : host.getCatalog());

      return all.find(p => p.id === request.providerId)?.models ?? [];
    }

    void load().then(
      models => {
        if (live) setResult({request, models});
      },
      err => {
        if (live) setResult({request, models: [], error: ipcErrorMessage(err)});
      },
    );

    return () => {
      live = false;
    };
  }, [canLoad, isBifrost, request]);

  const refresh = () => setRevision(n => n + 1);

  // Several keys for one provider share its catalog models; each model picks its key.
  const siblings = settings.credentials.filter(
    o => o.providerId === c.providerId,
  );

  // Show the credential picker when more than one saved credential can serve this model
  // (e.g. a native key alongside a custom endpoint with the same adapter, or a Bifrost gateway).
  const hasCredentialChoice = (m: ModelSummary) =>
    settings.credentials.filter(
      o =>
        o.adapter === m.adapter ||
        o.id === m.credentialId ||
        (o.providerId === 'bifrost' &&
          (m.adapter === 'anthropic' ||
            m.adapter === 'openai' ||
            m.adapter === 'openai-compatible')),
    ).length > 1;

  const configured = new Map(
    settings.models
      .filter(m => m.source === 'catalog' && m.providerId === c.providerId)
      .map(m => [m.modelId, m]),
  );

  const catalogIds = new Set(catalog.map(cm => cm.id));

  const custom = settings.models.filter(
    m => c.id !== null && m.source === 'custom' && m.credentialId === c.id,
  );

  // Catalog models routed through this credential that aren't already in this provider's catalog list
  // (e.g. predefined Anthropic/OpenAI models attached to a custom endpoint).
  const attachedCatalog = settings.models.filter(
    m =>
      m.source === 'catalog' &&
      m.credentialId === c.id &&
      (c.id !== null || m.providerId === c.providerId) &&
      !(isBifrost && m.providerId === c.providerId) &&
      !(m.providerId === c.providerId && catalogIds.has(m.modelId)),
  );

  const q = query.trim().toLowerCase();
  const match = (name: string, id: string) =>
    !q || name.toLowerCase().includes(q) || id.toLowerCase().includes(q);

  const customRows = custom.filter(m => match(m.name, m.modelId));
  const attachedCatalogRows = attachedCatalog.filter(m =>
    match(m.name, m.modelId),
  );

  const rows = catalog
    .filter(m => match(m.name, m.id))
    .sort(
      (a, b) => Number(configured.has(b.id)) - Number(configured.has(a.id)),
    );

  const total = catalog.length + custom.length + attachedCatalog.length;
  const star = (id: string, name: string) => (
    <FavoriteButton id={id} name={name} favorite={favorites.includes(id)} />
  );

  const controls = (m: ModelSummary) => (
    <ModelControls
      model={m}
      credentials={settings.credentials}
      showCredential={
        hasCredentialChoice(m) ||
        (Boolean(m.credentialId) && m.credentialId !== c.id)
      }
      actions={onModels}
      run={run}
    />
  );

  return (
    <>
      <SettingsHeader
        title={
          <span className="flex items-center gap-2.5">
            <ProviderAvatar providerId={c.providerId} name={c.name} size={24} />
            {c.name}
          </span>
        }
        onBack={onBack}
      />

      {c.id === null ? (
        <SettingsSection title="Connection">
          <SettingsCard>
            <SettingsRow
              title="API key"
              description="Loop uses your environment variable."
            >
              <Button size="sm" variant="outline" onClick={onAddKey}>
                Use another key
              </Button>
            </SettingsRow>
          </SettingsCard>
        </SettingsSection>
      ) : (
        <SettingsSection
          title="Connection"
          hint={`The key and endpoint n8n Loop uses to reach ${c.name}.`}
        >
          <SettingsCard>
            {c.adapter === 'google-vertex' && !c.hasKey ? (
              <>
                <EditableRow
                  title="Google Cloud project"
                  description={
                    c.project ??
                    'Required for Application Default Credentials (gcloud).'
                  }
                  action="Edit"
                  initial={c.project ?? ''}
                  onSave={project =>
                    run(() => onCredentials.update(c.id, {project}))
                  }
                />
                <EditableRow
                  title="Location"
                  description={c.location ?? 'e.g. global or us-central1'}
                  action="Edit"
                  initial={c.location ?? ''}
                  onSave={location =>
                    run(() => onCredentials.update(c.id, {location}))
                  }
                />
                <EditableRow
                  title="Express Mode API key"
                  description="Optional. Using Application Default Credentials; add a key to switch to Express Mode."
                  action="Add key"
                  secret
                  onSave={apiKey =>
                    run(() => onCredentials.update(c.id, {apiKey}))
                  }
                />
              </>
            ) : (
              <EditableRow
                title={
                  c.adapter === 'google-vertex'
                    ? 'Express Mode API key'
                    : isBifrost
                      ? 'Virtual key'
                      : 'API key'
                }
                description={
                  isBifrost && bifrostVirtualKeysURL(c.baseURL) ? (
                    <>
                      {c.hasKey
                        ? local()
                          ? 'Encrypted with your OS keychain. It never leaves this computer.'
                          : 'Saved encrypted in your account.'
                        : 'No key saved yet.'}{' '}
                      <a
                        href={bifrostVirtualKeysURL(c.baseURL)!}
                        target="_blank"
                        rel="noreferrer"
                        className="underline decoration-hairline underline-offset-2 transition-colors hover:text-ink"
                      >
                        Manage virtual keys ↗
                      </a>
                    </>
                  ) : c.hasKey ? (
                    local() ? (
                      'Encrypted with your OS keychain. It never leaves this computer.'
                    ) : (
                      'Saved encrypted in your account.'
                    )
                  ) : (
                    'No key saved yet.'
                  )
                }
                action={c.hasKey ? 'Replace' : 'Add key'}
                secret
                onSave={apiKey =>
                  run(() => onCredentials.update(c.id, {apiKey}))
                }
              />
            )}
            {hasCredentialAuth(c) && (
              <SettingsRow
                title={
                  <span className="flex items-center gap-2">
                    <CredentialStatusDot credential={c} />
                    Status
                    <Tooltip>
                      <TooltipTrigger
                        render={<span aria-label="About testing" />}
                        className="flex text-muted-ink"
                      >
                        <InfoIcon size={13} />
                      </TooltipTrigger>
                      <TooltipContent className="max-w-64">
                        Sends a one-word request to the provider. It uses a few
                        tokens, usually well under a cent.
                      </TooltipContent>
                    </Tooltip>
                  </span>
                }
                description={
                  c.status === 'untested' &&
                  c.modelCount === 0 &&
                  c.providerId === 'custom'
                    ? 'Add a custom model to check this key.'
                    : credentialStatus(c).label
                }
              >
                <Button
                  size="sm"
                  variant="outline"
                  disabled={c.status === 'checking'}
                  onClick={() => run(() => onCredentials.test(c.id))}
                >
                  Test
                </Button>
              </SettingsRow>
            )}
            {(c.adapter === 'openai-compatible' || c.baseURL) && (
              <EditableRow
                title={isBifrost ? 'Gateway URL' : 'Base URL'}
                description={c.baseURL ?? 'The provider’s default endpoint.'}
                action="Edit"
                initial={c.baseURL ?? ''}
                onSave={baseURL =>
                  run(() => onCredentials.update(c.id, {baseURL}))
                }
              />
            )}
            {/* A name only matters to tell several keys for one provider apart, or to label a custom endpoint. */}
            {(siblings.length > 1 || c.providerId === 'custom') && (
              <EditableRow
                title="Name"
                description={`${c.name} · shown in each model’s key picker`}
                action="Rename"
                initial={c.name}
                onSave={name => run(() => onCredentials.update(c.id, {name}))}
              />
            )}
            <SettingsRow
              title="Disconnect"
              description="Loop keeps your model preferences if you reconnect."
            >
              <Button
                size="sm"
                variant="outline"
                className="text-danger"
                onClick={() => {
                  if (
                    c.modelCount === 0 ||
                    confirm(
                      `Disconnect "${c.name}"? ${c.modelCount} model(s) will have no credential until you pick another.`,
                    )
                  ) {
                    onBack();
                    void run(() => onCredentials.remove(c.id));
                  }
                }}
              >
                Disconnect
              </Button>
            </SettingsRow>
          </SettingsCard>
        </SettingsSection>
      )}

      <SettingsSection
        title="Models"
        hint="Star a model to keep it at the top of the picker."
        actions={
          <>
            {(catalog.length > 0 || isBifrost) && (
              <>
                {catalog.length > 0 && (
                  <div className="relative flex-1">
                    <SearchIcon
                      size={13}
                      className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-muted-ink"
                    />
                    <Input
                      value={query}
                      onChange={e => setQuery(e.target.value)}
                      placeholder="Search"
                      aria-label="Search models"
                      className="h-8 pl-8"
                      spellCheck={false}
                    />
                  </div>
                )}
                <Tooltip>
                  <TooltipTrigger
                    render={
                      <Button
                        size="icon-sm"
                        variant="outline"
                        aria-label="Refresh model catalog"
                        disabled={discovering}
                        onClick={refresh}
                      />
                    }
                  >
                    <RefreshCwIcon
                      size={13}
                      className={discovering ? 'animate-spin' : undefined}
                    />
                  </TooltipTrigger>
                  <TooltipContent>
                    {isBifrost
                      ? 'Refresh allowed models'
                      : 'Refresh model list'}
                  </TooltipContent>
                </Tooltip>
              </>
            )}
            {c.id && (
              <Tooltip>
                <TooltipTrigger
                  render={
                    <Button
                      size="icon-sm"
                      variant="outline"
                      aria-label="Custom model"
                      onClick={() => setAdding(true)}
                    />
                  }
                >
                  <PlusIcon size={13} />
                </TooltipTrigger>
                <TooltipContent>Custom model</TooltipContent>
              </Tooltip>
            )}
          </>
        }
      >
        <SettingsCard>
          {customRows.map(m => (
            <SettingsRow
              key={m.id}
              title={
                <span className="flex items-center gap-2">
                  {m.name}
                  <Tooltip>
                    <TooltipTrigger
                      render={<Badge variant="secondary" tabIndex={0} />}
                    >
                      Custom
                    </TooltipTrigger>
                    <TooltipContent className="max-w-64">
                      You added this model by its ID. Edit or remove it from its
                      menu.
                    </TooltipContent>
                  </Tooltip>
                </span>
              }
              icon={<ProviderAvatar providerId="" name={m.name} />}
              description={[
                m.modelId,
                `${formatTokens(m.contextWindow)} context`,
                m.price &&
                  `$${m.price.input} / $${m.price.output} per 1M tokens`,
              ]
                .filter(Boolean)
                .join(' · ')}
            >
              {controls(m)}
              {star(m.id, m.name)}
              <DropdownMenu>
                <DropdownMenuTrigger
                  render={
                    <Button
                      size="icon-sm"
                      variant="ghost"
                      title="More"
                      aria-label={`More for ${m.name}`}
                    />
                  }
                >
                  <EllipsisIcon size={15} />
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="min-w-44">
                  <DropdownMenuItem onClick={() => setEditing(m)}>
                    <PencilIcon size={13} />
                    Edit
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    variant="destructive"
                    onClick={() => {
                      if (confirm(`Remove "${m.name}"?`))
                        void run(() => onModels.remove(m.id));
                    }}
                  >
                    <XIcon size={13} />
                    Remove
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            </SettingsRow>
          ))}
          {attachedCatalogRows.map(m => (
            <SettingsRow
              key={m.id}
              title={m.name}
              icon={<ProviderAvatar providerId={m.providerId} name={m.name} />}
              description={[
                m.modelId,
                `${formatTokens(m.contextWindow)} context`,
                m.reasoning && 'reasoning',
              ]
                .filter(Boolean)
                .join(' · ')}
            >
              {controls(m)}
              {star(m.id, m.name)}
            </SettingsRow>
          ))}
          {rows.map(cm => {
            const m = configured.get(cm.id);

            return (
              <SettingsRow
                key={cm.id}
                title={cm.name}
                icon={
                  <ProviderAvatar providerId={cm.lab ?? ''} name={cm.name} />
                }
                description={[
                  cm.id,
                  `${formatTokens(cm.contextWindow)} context`,
                  cm.reasoning && 'reasoning',
                  isBifrost && bifrostRouteLabel(cm.id),
                ]
                  .filter(Boolean)
                  .join(' · ')}
              >
                {m && controls(m)}
                {star(m?.id ?? catalogId(c.providerId, cm.id), cm.name)}
              </SettingsRow>
            );
          })}
          {discovering && !catalog.length && (
            <SettingsRow
              title={
                <>
                  <output className="sr-only">Loading models</output>
                  <Skeleton className="h-3 w-32 max-w-full" />
                </>
              }
            >
              <Skeleton className="size-6 rounded-md" />
            </SettingsRow>
          )}
          {!discovering && discoveryError && (
            <SettingsRow
              title={
                isBifrost
                  ? 'Could not load models from Bifrost'
                  : 'Could not load models'
              }
              description={discoveryError}
            >
              <Button size="sm" variant="outline" onClick={refresh}>
                Retry
              </Button>
            </SettingsRow>
          )}
          {!discovering && !discoveryError && total === 0 && (
            <SettingsRow
              title="No models yet"
              description={
                isBifrost
                  ? 'No chat models were returned by your Bifrost gateway. You can still add one by ID.'
                  : 'Add a custom model with the ID your endpoint expects.'
              }
            />
          )}
          {!discovering &&
            !discoveryError &&
            total > 0 &&
            rows.length === 0 &&
            customRows.length === 0 &&
            attachedCatalogRows.length === 0 && (
              <SettingsRow
                title={`No models match “${query.trim()}”`}
                description={
                  c.id
                    ? 'If it’s too new for the catalog, add it by its ID.'
                    : undefined
                }
              >
                {c.id && (
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => setAdding(true)}
                  >
                    <PlusIcon size={13} />
                    Add as custom model
                  </Button>
                )}
              </SettingsRow>
            )}
        </SettingsCard>
      </SettingsSection>

      {editing && (
        <EditModelDialog
          model={editing}
          credentials={settings.credentials}
          onClose={() => setEditing(null)}
          onSave={update => onModels.update(editing.id, update)}
        />
      )}

      {adding && c.id && (
        <AddModelDialog
          settings={settings}
          onClose={() => setAdding(false)}
          onAdd={onModels.add}
          defaultCredentialId={c.id}
        />
      )}
    </>
  );
}

/** A setting with an inline field that opens when you click its button. */
function EditableRow({
  title,
  description,
  action,
  initial = '',
  secret,
  onSave,
}: {
  title: string;
  description: ReactNode;
  action: string;
  initial?: string;
  secret?: boolean;
  onSave: (value: string) => Promise<void>;
}) {
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState(initial);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!value.trim()) return;
    void onSave(value.trim()).then(() => {
      setEditing(false);
      if (secret) setValue('');
    });
  };

  if (!editing) {
    return (
      <SettingsRow title={title} description={description}>
        <Button
          size="sm"
          variant="outline"
          onClick={() => {
            setValue(initial);
            setEditing(true);
          }}
        >
          {action}
        </Button>
      </SettingsRow>
    );
  }

  return (
    <SettingsRow title={title} description={description}>
      <form
        className="flex items-center gap-2 max-md:w-full max-md:flex-wrap"
        onSubmit={submit}
      >
        <Input
          autoFocus
          type={secret ? 'password' : 'text'}
          value={value}
          onChange={e => setValue(e.target.value)}
          onKeyDown={e => {
            if (e.key === 'Escape') {
              e.stopPropagation();
              setEditing(false);
            }
          }}
          aria-label={title}
          autoComplete="off"
          spellCheck={false}
          className="h-8 w-60 max-md:min-w-0 max-md:flex-1"
        />
        <Button
          type="button"
          size="sm"
          variant="ghost"
          onClick={() => setEditing(false)}
        >
          Cancel
        </Button>
        <Button type="submit" size="sm" disabled={!value.trim()}>
          Save
        </Button>
      </form>
    </SettingsRow>
  );
}

function bifrostRouteLabel(modelId: string): string {
  const lower = modelId.trim().toLowerCase();
  const slash = lower.indexOf('/');
  const prefix = slash >= 0 ? lower.slice(0, slash) : '';
  const bare = slash >= 0 ? lower.slice(slash + 1) : lower;

  if (
    prefix === 'anthropic' ||
    bare.startsWith('claude-') ||
    bare.startsWith('claude.')
  )
    return 'Anthropic API';
  if (prefix === 'openai' || /^(gpt-|o[134]($|-)|chatgpt-)/.test(bare))
    return 'OpenAI API';

  return 'OpenAI-compatible';
}

function bifrostVirtualKeysURL(raw?: string): string | null {
  const trimmed = raw?.trim();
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

import type {AdapterId, SubscriptionProvider} from '@n8n-loop/protocol';
import type {CredentialInput} from '@n8n-loop/protocol/host-api/inputs';
import type {ProviderSummary} from '@n8n-loop/protocol/host-api/types';
import {
  ChevronRightIcon,
  CircleAlertIcon,
  Loader2Icon,
  ShieldCheckIcon,
} from 'lucide-react';
import {useEffect, useMemo, useRef, useState} from 'react';

import {Field, FieldLabel} from '@/components/field';
import {SearchSelect, type SearchSelectGroup} from '@/components/search-select';
import {Alert, AlertDescription} from '@/components/ui/alert';
import {Button} from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {Input} from '@/components/ui/input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import {Tooltip, TooltipContent, TooltipTrigger} from '@/components/ui/tooltip';
import {host, local} from '@/lib/host';
import {ipcErrorMessage} from '@/lib/ipc-error';
import {cn} from '@/lib/utils';

import {ProviderAvatar} from './provider-avatar';

const CUSTOM = 'custom';
const BIFROST = 'bifrost';
const PINNED = [
  'anthropic',
  'openai',
  'google',
  'google-vertex',
  'openrouter',
  'bifrost',
];

const ADAPTERS: {value: AdapterId; label: string}[] = [
  {value: 'openai-compatible', label: 'OpenAI-compatible'},
  {value: 'openai', label: 'OpenAI'},
  {value: 'anthropic', label: 'Anthropic'},
  {value: 'google', label: 'Google (Gemini API)'},
  {value: 'google-vertex', label: 'Google Vertex AI'},
];

/**
 * Saves a key and endpoint that models can then point to. With `providerId` it connects that provider (or, for
 * "custom", any endpoint) and doesn't offer the provider picker.
 */
export function AddCredentialDialog({
  providerId: fixedProvider,
  onClose,
  onAdd,
  onSignIn,
  onCancelSignIn,
}: {
  providerId?: string;
  onClose: () => void;
  onAdd: (input: CredentialInput) => Promise<void>;
  onSignIn: (provider: SubscriptionProvider) => Promise<void>;
  onCancelSignIn: (provider: SubscriptionProvider) => Promise<void>;
}) {
  const [providers, setProviders] = useState<ProviderSummary[]>([]);
  const [providerId, setProviderId] = useState(fixedProvider ?? 'anthropic');
  const [adapter, setAdapter] = useState<AdapterId>('openai-compatible');
  const [name, setName] = useState('');
  const [apiKey, setApiKey] = useState('');
  const [baseURL, setBaseURL] = useState('');
  const [vertexAuth, setVertexAuth] = useState<'adc' | 'api-key'>('adc');
  const [subscriptionAuth, setSubscriptionAuth] = useState<
    'subscription' | 'api-key'
  >('subscription');

  const [signingInProvider, setSigningInProvider] =
    useState<SubscriptionProvider | null>(null);

  const signingIn = signingInProvider !== null;
  const [project, setProject] = useState('');
  const [location, setLocation] = useState('global');
  const [error, setError] = useState<string | null>(null);
  const [more, setMore] = useState(false);

  useEffect(() => {
    void host.getProviders().then(setProviders);
  }, []);

  const provider = providers.find(p => p.id === providerId);
  const custom = providerId === CUSTOM;
  const isBifrost = providerId === BIFROST;
  const isSubscriptionProvider =
    local() && (providerId === 'anthropic' || providerId === 'openai');

  const useSubscription =
    isSubscriptionProvider && subscriptionAuth === 'subscription';

  const bifrostKeysURL = useMemo(
    () => (isBifrost ? bifrostVirtualKeysURL(baseURL) : null),
    [isBifrost, baseURL],
  );

  const effectiveAdapter = custom ? adapter : (provider?.adapter ?? 'openai');
  const isVertex = effectiveAdapter === 'google-vertex';
  const useAdc = isVertex && vertexAuth === 'adc';
  const needsURL = effectiveAdapter === 'openai-compatible';
  // A known provider only needs its key; name and endpoint are tucked away.
  const showMore = !useSubscription && (custom || more);

  // Presets first, then a generic endpoint, then everything else alphabetically.
  const groups = useMemo<SearchSelectGroup[]>(() => {
    const option = (p: ProviderSummary) => ({value: p.id, label: p.name});

    return [
      {
        options: [
          ...PINNED.flatMap(id => providers.filter(p => p.id === id)).map(
            option,
          ),
          {value: CUSTOM, label: 'Custom endpoint', alwaysShown: true},
        ],
      },
      {
        label: 'More providers',
        options: providers.filter(p => !PINNED.includes(p.id)).map(option),
      },
    ];
  }, [providers]);

  const choose = (id: string | null) => {
    if (!id || signingIn) return;
    setProviderId(id);
    setBaseURL('');
    setError(null);
  };

  const valid = useSubscription
    ? !signingIn
    : (useAdc
        ? Boolean(project.trim() && location.trim())
        : Boolean(apiKey.trim())) &&
      ((!custom && !isBifrost) ||
        (!needsURL && !isBifrost) ||
        Boolean(baseURL.trim())) &&
      Boolean(custom || provider);

  const closedRef = useRef(false);
  const signingInProviderRef = useRef<SubscriptionProvider | null>(null);
  const onCancelSignInRef = useRef(onCancelSignIn);

  useEffect(() => {
    onCancelSignInRef.current = onCancelSignIn;
  }, [onCancelSignIn]);

  useEffect(() => {
    closedRef.current = false;

    return () => {
      closedRef.current = true;
      const active = signingInProviderRef.current;

      if (active) {
        signingInProviderRef.current = null;
        void onCancelSignInRef.current(active);
      }
    };
  }, []);

  const handleClose = () => {
    closedRef.current = true;
    const active = signingInProviderRef.current;

    if (active) {
      signingInProviderRef.current = null;
      void onCancelSignIn(active);
    }

    onClose();
  };

  const submit = async () => {
    if (!valid) return;

    if (
      useSubscription &&
      (providerId === 'anthropic' || providerId === 'openai')
    ) {
      const targetProvider: SubscriptionProvider = providerId;
      setError(null);
      signingInProviderRef.current = targetProvider;
      setSigningInProvider(targetProvider);

      try {
        await onSignIn(targetProvider);
        if (!closedRef.current) onClose();
      } catch (err) {
        if (!closedRef.current) setError(ipcErrorMessage(err));
      } finally {
        if (signingInProviderRef.current === targetProvider) {
          signingInProviderRef.current = null;
        }

        if (!closedRef.current) setSigningInProvider(null);
      }

      return;
    }

    try {
      await onAdd({
        name,
        providerId,
        adapter: custom ? adapter : undefined,
        baseURL: baseURL || undefined,
        ...(useAdc
          ? {project: project.trim(), location: location.trim()}
          : {apiKey}),
      });

      onClose();
    } catch (err) {
      setError(ipcErrorMessage(err));
    }
  };

  return (
    <Dialog
      open
      disablePointerDismissal={signingIn}
      onOpenChange={(open, eventDetails) => {
        if (open) return;

        if (
          signingIn &&
          (eventDetails.reason === 'outside-press' ||
            eventDetails.reason === 'escape-key')
        ) {
          eventDetails.cancel();

          return;
        }

        handleClose();
      }}
    >
      <DialogContent className="sm:max-w-md">
        <form
          className="contents"
          onSubmit={e => {
            e.preventDefault();
            void submit();
          }}
        >
          <DialogHeader className="flex-row items-center gap-3 pr-8">
            {!custom && provider && (
              <ProviderAvatar
                providerId={provider.id}
                name={provider.name}
                size={28}
              />
            )}
            <div className="flex min-w-0 flex-col gap-0.5">
              <DialogTitle className="type-body-strong">
                {custom
                  ? 'Add a custom provider'
                  : fixedProvider
                    ? `Connect ${provider?.name ?? 'provider'}`
                    : 'Add a connection'}
              </DialogTitle>
              <DialogDescription className="type-small text-muted-ink">
                {custom
                  ? 'Any endpoint that speaks one of the supported APIs.'
                  : isBifrost
                    ? 'Discovers allowed models from your gateway and routes Claude & OpenAI natively.'
                    : provider && (
                        <>
                          {provider.modelCount}{' '}
                          {provider.modelCount === 1 ? 'model' : 'models'}
                          {provider.docUrl && (
                            <>
                              {' · '}
                              <a
                                href={provider.docUrl}
                                target="_blank"
                                rel="noreferrer"
                                className="transition-colors hover:text-ink"
                              >
                                Docs ↗
                              </a>
                            </>
                          )}
                        </>
                      )}
              </DialogDescription>
            </div>
          </DialogHeader>
          {!fixedProvider && (
            <Field>
              <FieldLabel htmlFor="credential-provider">Provider</FieldLabel>
              <SearchSelect
                id="credential-provider"
                className="w-full"
                value={providerId}
                onValueChange={choose}
                groups={groups}
                disabled={signingIn}
                searchPlaceholder="Search providers"
              />
            </Field>
          )}
          {custom && (
            <Field>
              <FieldLabel htmlFor="credential-adapter">API type</FieldLabel>
              <Select
                value={adapter}
                onValueChange={value => value && setAdapter(value as AdapterId)}
                items={ADAPTERS}
              >
                <SelectTrigger id="credential-adapter" className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {ADAPTERS.map(a => (
                    <SelectItem key={a.value} value={a.value}>
                      {a.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Field>
          )}
          {isSubscriptionProvider && (
            <Field>
              <FieldLabel htmlFor="credential-subscription-auth">
                Authentication
              </FieldLabel>
              <Select
                value={subscriptionAuth}
                disabled={signingIn}
                onValueChange={value => {
                  if (!value || signingIn) return;
                  setSubscriptionAuth(value as 'subscription' | 'api-key');
                  setError(null);
                }}
                items={[
                  {
                    value: 'subscription',
                    label:
                      providerId === 'anthropic'
                        ? 'Claude subscription (Pro / Max)'
                        : 'ChatGPT subscription (Plus / Pro)',
                  },
                  {value: 'api-key', label: 'API key'},
                ]}
              >
                <SelectTrigger
                  id="credential-subscription-auth"
                  className="w-full"
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="subscription">
                    {providerId === 'anthropic'
                      ? 'Claude subscription (Pro / Max)'
                      : 'ChatGPT subscription (Plus / Pro)'}
                  </SelectItem>
                  <SelectItem value="api-key">API key</SelectItem>
                </SelectContent>
              </Select>
            </Field>
          )}
          {isVertex && (
            <Field>
              <FieldLabel htmlFor="credential-vertex-auth">
                Authentication
              </FieldLabel>
              <Select
                value={vertexAuth}
                onValueChange={value =>
                  value && setVertexAuth(value as 'adc' | 'api-key')
                }
                items={[
                  {
                    value: 'adc',
                    label: 'Application Default Credentials (gcloud)',
                  },
                  {value: 'api-key', label: 'Express Mode API key'},
                ]}
              >
                <SelectTrigger id="credential-vertex-auth" className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="adc">
                    Application Default Credentials (gcloud)
                  </SelectItem>
                  <SelectItem value="api-key">Express Mode API key</SelectItem>
                </SelectContent>
              </Select>
            </Field>
          )}
          {useSubscription ? (
            <p className="type-small leading-relaxed text-muted-ink">
              {providerId === 'anthropic'
                ? 'Connects through your local Claude Code CLI using your Claude Pro or Max plan. If you already have an Anthropic API key, existing models stay on that key until you switch them in Settings.'
                : 'Opens OpenAI in your browser to sign in with your ChatGPT Plus or Pro account. If you already have an OpenAI API key, existing models stay on that key until you switch them in Settings.'}
            </p>
          ) : useAdc ? (
            <>
              <Field>
                <FieldLabel htmlFor="credential-project">
                  Google Cloud project ID
                </FieldLabel>
                <Input
                  id="credential-project"
                  className="h-8 font-mono type-small"
                  placeholder="my-gcp-project"
                  value={project}
                  onChange={e => setProject(e.target.value)}
                  autoComplete="off"
                  spellCheck={false}
                  autoFocus
                />
              </Field>
              <Field>
                <FieldLabel htmlFor="credential-location">Location</FieldLabel>
                <Input
                  id="credential-location"
                  className="h-8 font-mono type-small"
                  placeholder="global or us-central1"
                  value={location}
                  onChange={e => setLocation(e.target.value)}
                  autoComplete="off"
                  spellCheck={false}
                />
                <p className="type-caption text-muted-ink">
                  Uses your local{' '}
                  <code className="font-mono">
                    gcloud auth application-default login
                  </code>{' '}
                  session or{' '}
                  <code className="font-mono">
                    GOOGLE_APPLICATION_CREDENTIALS
                  </code>
                  .
                </p>
              </Field>
            </>
          ) : (
            <>
              {isBifrost && (
                <Field>
                  <FieldLabel
                    htmlFor="credential-url"
                    className="type-small font-medium text-ink"
                  >
                    Gateway URL
                  </FieldLabel>
                  <Input
                    id="credential-url"
                    value={baseURL}
                    onChange={e => setBaseURL(e.target.value)}
                    placeholder="https://bifrost.example.com"
                    className="h-8 font-mono type-small"
                    autoComplete="off"
                    spellCheck={false}
                    autoFocus
                  />
                </Field>
              )}
              <Field>
                <div className="flex items-center gap-1.5">
                  <FieldLabel
                    htmlFor="credential-key"
                    className="type-small font-medium text-ink"
                  >
                    {isVertex
                      ? 'Express Mode API key'
                      : isBifrost
                        ? 'Virtual key'
                        : 'API key'}
                  </FieldLabel>
                  <Tooltip>
                    <TooltipTrigger
                      render={
                        <span
                          className="text-muted-ink transition-colors hover:text-ink"
                          aria-label="How your key is stored"
                        />
                      }
                    >
                      <ShieldCheckIcon className="size-3.5" />
                    </TooltipTrigger>
                    <TooltipContent
                      side="right"
                      className="max-w-64 leading-relaxed"
                    >
                      <span>
                        {local()
                          ? 'Encrypted with your OS keychain; never leaves this computer.'
                          : 'Saved encrypted in your account.'}
                      </span>
                    </TooltipContent>
                  </Tooltip>
                  {bifrostKeysURL && (
                    <a
                      href={bifrostKeysURL}
                      target="_blank"
                      rel="noreferrer"
                      className="ml-auto type-caption text-muted-ink transition-colors hover:text-ink"
                    >
                      Get virtual key ↗
                    </a>
                  )}
                </div>
                <Input
                  id="credential-key"
                  type="password"
                  className="h-8 font-mono type-small"
                  placeholder={isBifrost ? 'sk-bf-...' : 'Paste your key'}
                  value={apiKey}
                  onChange={e => setApiKey(e.target.value)}
                  autoComplete="off"
                  spellCheck={false}
                  autoFocus={!isBifrost}
                />
              </Field>
            </>
          )}
          {!custom && !useSubscription && (
            <button
              type="button"
              className="-mt-1 flex items-center gap-1 self-start type-caption text-muted-ink transition-colors hover:text-ink"
              onClick={() => setMore(m => !m)}
              aria-expanded={more}
            >
              <ChevronRightIcon
                className={cn(
                  'size-3.5 transition-transform',
                  more && 'rotate-90',
                )}
              />
              {isBifrost ? 'Custom name' : 'Name and endpoint'}
            </button>
          )}
          {showMore && (
            <Field>
              <FieldLabel
                htmlFor="credential-name"
                className="type-small font-medium text-ink"
              >
                Name
              </FieldLabel>
              <Input
                id="credential-name"
                value={name}
                onChange={e => setName(e.target.value)}
                placeholder={custom ? 'My endpoint' : (provider?.name ?? '')}
                className="h-8 type-small"
              />
            </Field>
          )}
          {showMore &&
            !isBifrost &&
            (custom || needsURL || provider?.baseURL) && (
              <Field>
                <FieldLabel
                  htmlFor="credential-url"
                  className="type-small font-medium text-ink"
                >
                  Base URL
                </FieldLabel>
                <Input
                  id="credential-url"
                  value={baseURL}
                  onChange={e => setBaseURL(e.target.value)}
                  placeholder={
                    provider?.baseURL ?? 'https://api.example.com/v1'
                  }
                  className="h-8 font-mono type-small"
                  spellCheck={false}
                />
              </Field>
            )}
          {error && (
            <Alert variant="destructive">
              <CircleAlertIcon />
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          )}
          <DialogFooter>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={handleClose}
            >
              Cancel
            </Button>
            <Button type="submit" size="sm" disabled={!valid}>
              {signingIn && <Loader2Icon className="size-3.5 animate-spin" />}
              {useSubscription
                ? signingIn
                  ? 'Waiting for sign-in…'
                  : providerId === 'anthropic'
                    ? 'Sign in with Claude'
                    : 'Sign in with ChatGPT'
                : fixedProvider
                  ? 'Connect'
                  : 'Add connection'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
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

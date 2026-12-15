import type {PortableApi} from '@n8n-loop/protocol/host-api/ipc';
import type {
  AppSettings,
  CatalogModelSummary,
  CatalogProviderSummary,
  CredentialSummary,
  ModelSummary,
} from '@n8n-loop/protocol/host-api/types';

import {usableKey} from './credential-auth';

export type ModelChoice = Pick<
  ModelSummary,
  'id' | 'name' | 'modelId' | 'providerName' | 'providerId' | 'credentialId'
>;

export interface ModelLibrary {
  choices: ModelChoice[];
  recommended: string[];
}

export function catalogId(providerId: string, modelId: string): string {
  return providerId + '/' + modelId;
}

export type ProviderConnection =
  | CredentialSummary
  | {
      id: null;
      providerId: string;
      name: string;
      baseURL?: never;
      hasKey?: never;
    };

/** Keep one provider row for environment keys, even while the catalog loads. */
export function providerConnections(
  settings: Pick<AppSettings, 'models' | 'credentials'>,
  providers: readonly CatalogProviderSummary[],
): {key: string; connection: ProviderConnection}[] {
  const environment = new Map<string, string>();

  for (const model of settings.models) {
    if (model.keySource === 'env')
      environment.set(model.providerId, model.providerName);
  }

  for (const p of providers) {
    if (p.hasEnvironmentKey) environment.set(p.id, p.name);
  }

  for (const c of settings.credentials) environment.delete(c.providerId);

  return [
    ...settings.credentials.map(c => ({key: c.id, connection: c})),
    ...Array.from(environment, ([providerId, name]) => ({
      key: 'env/' + providerId,
      connection: {id: null, providerId, name},
    })),
  ];
}

// Some catalogs give the release stage or the task only in the display name.
const PRE_RELEASE =
  /\b(?:alpha|beta|preview|experimental|exp|rc\d*|nightly|latest)\b/i;

const SPECIAL_PURPOSE =
  /\b(?:audio|realtime|image|tts|search|healthcare|embedding|transcribe|moderation)\b/i;

// Gateways can list a separate route for a limited service.
const LIMITED_ROUTE = /:(?:batch|free)$/i;

const SNAPSHOT = /-\d{4}-?\d{2}-?\d{2}$/;

function canRecommend(model: CatalogModelSummary) {
  const label = (model.id.split('/').at(-1) + ' ' + model.name).replaceAll(
    '_',
    '-',
  );

  if (model.preview || PRE_RELEASE.test(label) || SPECIAL_PURPOSE.test(label))
    return false;

  // A gateway can omit the date for a local model.
  const date = model.releaseDate;
  if (!date) return true;
  const time = Date.parse(date);

  return (
    time <= Date.now() && new Date(time).toISOString().slice(0, 10) === date
  );
}

const newestFirst = (a: CatalogModelSummary, b: CatalogModelSummary) =>
  b.releaseDate.localeCompare(a.releaseDate);

// Loop can send screenshots from tools and PDF attachments to a model.
function compareFit(a: CatalogModelSummary, b: CatalogModelSummary) {
  return (
    Number(!a.releaseDate) - Number(!b.releaseDate) ||
    Number(SNAPSHOT.test(a.id)) - Number(SNAPSHOT.test(b.id)) ||
    Number(LIMITED_ROUTE.test(a.id)) - Number(LIMITED_ROUTE.test(b.id)) ||
    Number(Boolean(b.reasoning)) - Number(Boolean(a.reasoning)) ||
    Number(b.input?.includes('image') ?? false) -
      Number(a.input?.includes('image') ?? false) ||
    Number(b.input?.includes('pdf') ?? false) -
      Number(a.input?.includes('pdf') ?? false)
  );
}

function recommend(models: readonly CatalogModelSummary[]) {
  return models
    .filter(canRecommend)
    .sort(
      (a, b) =>
        compareFit(a, b) ||
        newestFirst(a, b) ||
        b.contextWindow - a.contextWindow ||
        a.id.localeCompare(b.id),
    )[0];
}

/** Catalog rows have no saved configuration until the user chooses one. */
export function modelLibrary(
  settings: Pick<AppSettings, 'models' | 'credentials'>,
  catalog: readonly CatalogProviderSummary[],
  gateways: ReadonlyMap<string, CatalogModelSummary[]>,
): ModelLibrary {
  const credentials = settings.credentials.filter(usableKey);
  const usableIds = new Set(credentials.map(c => c.id));
  const hasUsableAuth = (model: ModelSummary) =>
    model.keySource !== 'missing' &&
    (!model.credentialId || usableIds.has(model.credentialId));

  const saved = new Map(settings.models.map(m => [m.id, m]));
  const choices = new Map<string, ModelChoice>();
  const recommended: string[] = [];

  // Keep custom routes and past choices even when the public catalog is offline.
  for (const model of settings.models) {
    if (!hasUsableAuth(model)) continue;
    if (model.source === 'catalog' && model.providerId === 'bifrost') continue;
    choices.set(model.id, model);
  }

  function include(
    providerId: string,
    providerName: string,
    models: CatalogModelSummary[],
    credentialId: string | null,
  ) {
    const suggestion = recommend(models);
    if (suggestion) recommended.push(catalogId(providerId, suggestion.id));

    for (const model of models) {
      const id = catalogId(providerId, model.id);
      const configured = saved.get(id);
      if (choices.has(id)) continue;

      if (configured && hasUsableAuth(configured)) {
        // Keep the saved key while it still offers the route.
        if (configured.credentialId === credentialId) {
          choices.set(id, configured);
          continue;
        }

        if (providerId !== 'bifrost' || !configured.credentialId) continue;
        const routes = gateways.get(configured.credentialId);
        if (!routes || routes.some(route => route.id === model.id)) continue;
      }

      choices.set(id, {
        id,
        name: model.name,
        modelId: model.id,
        providerName,
        providerId,
        credentialId,
      });
    }
  }

  for (const provider of catalog) {
    if (provider.id === 'bifrost' || provider.id === 'custom') continue;
    const credential = credentials.find(c => c.providerId === provider.id);
    if (!credential && !provider.hasEnvironmentKey) continue;
    include(
      provider.id,
      provider.name,
      provider.models,
      credential?.id ?? null,
    );
  }

  for (const c of credentials) {
    if (c.providerId !== 'bifrost') continue;
    const models = gateways.get(c.id);
    if (models) include(c.providerId, c.providerName, models, c.id);
  }

  const sorted = [...choices.values()].sort(
    (a, b) =>
      a.providerName.localeCompare(b.providerName) ||
      a.name.localeCompare(b.name) ||
      a.id.localeCompare(b.id),
  );

  return {choices: sorted, recommended};
}

export function modelRoute(m: ModelChoice): string {
  if (m.providerId !== 'bifrost' || !m.modelId.includes('/'))
    return m.providerName;

  return (
    m.providerName + ' · ' + m.modelId.slice(0, m.modelId.lastIndexOf('/'))
  );
}

export interface ModelPreferences {
  favorites: string[];
  recent: string[];
}

export interface PickerRow {
  model: ModelChoice;
  group: string;
}

export function pickerRows(
  library: ModelLibrary,
  preferences: ModelPreferences,
  current: string | null,
  query: string,
): PickerRow[] {
  const remaining = new Map(library.choices.map(m => [m.id, m]));
  const rows: PickerRow[] = [];
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);

  function take(group: string, ids: string[]) {
    for (const id of ids) {
      const model = remaining.get(id);
      if (!model) continue;
      rows.push({model, group});
      remaining.delete(id);
    }
  }

  take('Favorites', preferences.favorites);
  take(
    'Recent',
    current ? [current, ...preferences.recent] : preferences.recent,
  );

  take('Recommended', library.recommended);

  for (const model of remaining.values())
    rows.push({model, group: 'All models'});

  if (!words.length) return rows;

  return rows.filter(({model}) => {
    const text = [
      model.name,
      model.modelId,
      model.providerName,
      model.providerId,
    ]
      .join(' ')
      .toLowerCase();

    return words.every(word => text.includes(word));
  });
}

type ModelApi = Pick<PortableApi, 'addModels' | 'updateModel'>;

/** Keep the model settings when its key changes. Return only changes. */
export async function saveCatalogChoice(
  api: ModelApi,
  existing: ModelSummary | undefined,
  providerId: string,
  modelId: string,
  credentialId: string | null,
): Promise<AppSettings | undefined> {
  if (existing) {
    if (existing.credentialId === credentialId) return;

    return api.updateModel(existing.id, {credentialId});
  }

  const added = await api.addModels([
    {
      kind: 'catalog',
      providerId,
      modelId,
      credentialId: credentialId ?? undefined,
    },
  ]);

  // The host can attach a saved key when the user chose an environment key.
  const linked = added.models.find(
    m => m.id === catalogId(providerId, modelId),
  );

  if (linked && linked.credentialId !== credentialId)
    return api.updateModel(linked.id, {credentialId});

  return added;
}

export async function configureChoice(
  api: ModelApi,
  settings: Pick<AppSettings, 'models'>,
  choice: ModelChoice,
): Promise<ModelSummary> {
  const {id, providerId, modelId, credentialId} = choice;
  const existing = settings.models.find(m => m.id === id);
  const changed = await saveCatalogChoice(
    api,
    existing,
    providerId,
    modelId,
    credentialId,
  );

  const configured = changed ? changed.models.find(m => m.id === id) : existing;
  if (!configured || configured.keySource === 'missing')
    throw new Error(
      'Check the connection to ' + choice.providerName + ' in Settings.',
    );

  return configured;
}

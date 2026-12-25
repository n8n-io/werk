import {bifrostModelLookup, isBifrostChatModel} from './bifrost.ts';
import {
  baseURLProblem,
  type Catalog,
  type CatalogModel,
  defaultEffort,
} from './catalog.ts';
import type {ModelConfig} from './model-config.ts';

const DEFAULT_OPENAI_COMPATIBLE_CONTEXT = 128_000;
const DEFAULT_CONTEXT_LIMIT = 200_000;

function friendlyModelName(modelId: string): string {
  const leaf = modelId.includes('/')
    ? modelId.slice(modelId.lastIndexOf('/') + 1)
    : modelId;

  return leaf || modelId;
}

function lookupProviderModel(
  catalog: Catalog,
  providerId: string,
  modelId: string,
): {model?: CatalogModel; lab?: string} {
  const providerModels = catalog[providerId]?.models;

  if (providerModels) {
    const exact = providerModels.find(m => m.id === modelId);
    if (exact) return {model: exact, lab: exact.lab};

    const lower = modelId.toLowerCase();
    const ci = providerModels.find(m => m.id.toLowerCase() === lower);
    if (ci) return {model: ci, lab: ci.lab};

    // Match when one side includes a provider/ prefix and the other omits it.
    const leaf = modelId.includes('/')
      ? modelId.slice(modelId.lastIndexOf('/') + 1).toLowerCase()
      : lower;

    const byLeaf = providerModels.find(m => {
      const mLeaf = m.id.includes('/')
        ? m.id.slice(m.id.lastIndexOf('/') + 1).toLowerCase()
        : m.id.toLowerCase();

      return mLeaf === leaf;
    });

    if (byLeaf) return {model: byLeaf, lab: byLeaf.lab};
  }

  return bifrostModelLookup(catalog, modelId);
}

/**
 * Queries an OpenAI-compatible provider's `GET /models` endpoint and enriches each live model
 * with metadata (context window, pricing, reasoning) from the models.dev catalog.
 *
 * - Throws on HTTP 401/403 so invalid API keys fail fast and clearly.
 * - Returns `null` when the endpoint doesn't expose `/models` (404/405/501, network error,
 *   invalid JSON, or no chat models), letting callers fall back to the static catalog.
 */
export async function discoverOpenAICompatibleModels(
  baseURL: string,
  apiKey: string | undefined,
  providerId: string,
  catalog: Catalog,
  opts: {fetch?: typeof fetch; timeoutMs?: number; providerName?: string} = {},
): Promise<CatalogModel[] | null> {
  const root = baseURL.trim().replace(/\/+$/, '');
  const problem = baseURLProblem(root);
  if (problem) throw new Error(problem);

  const doFetch = opts.fetch ?? fetch;
  const timeoutMs = opts.timeoutMs ?? 8_000;
  const url = `${root}/models`;
  const headers: Record<string, string> = {Accept: 'application/json'};

  if (apiKey?.trim()) {
    headers.Authorization = `Bearer ${apiKey.trim()}`;
  }

  let res: Response;

  try {
    res = await doFetch(url, {
      method: 'GET',
      headers,
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch {
    return null;
  }

  if (res.status === 401 || res.status === 403) {
    const label = opts.providerName ?? catalog[providerId]?.name ?? providerId;
    throw new Error(`${label} rejected the API key (HTTP ${res.status}).`);
  }

  if (!res.ok) return null;

  let payload: unknown;

  try {
    payload = await res.json();
  } catch {
    return null;
  }

  const rawList = Array.isArray(payload)
    ? payload
    : payload &&
        typeof payload === 'object' &&
        Array.isArray((payload as {data?: unknown}).data)
      ? (payload as {data: unknown[]}).data
      : [];

  const seen = new Set<string>();
  const models: CatalogModel[] = [];

  for (const item of rawList) {
    if (!item || typeof item !== 'object') continue;
    const id =
      typeof (item as {id?: unknown}).id === 'string'
        ? (item as {id: string}).id.trim()
        : '';

    if (!id || seen.has(id) || !isBifrostChatModel(id)) continue;
    seen.add(id);

    const {model: match, lab} = lookupProviderModel(catalog, providerId, id);
    const contextFromApi =
      typeof (item as {context_length?: unknown}).context_length === 'number' &&
      (item as {context_length: number}).context_length > 0
        ? (item as {context_length: number}).context_length
        : undefined;

    models.push({
      id,
      name: match?.name ?? friendlyModelName(id),
      providerId,
      contextWindow:
        match?.contextWindow ??
        contextFromApi ??
        DEFAULT_OPENAI_COMPATIBLE_CONTEXT,
      maxOutput: match?.maxOutput ?? 0,
      reasoning: match?.reasoning ?? null,
      cost: match?.cost,
      ...(match?.fastMode ? {fastMode: match.fastMode} : {}),
      releaseDate: match?.releaseDate ?? '',
      input: match?.input ?? ['image'],
      ...(lab ? {lab} : {}),
    });
  }

  if (models.length === 0) return null;

  models.sort(
    (a, b) =>
      b.releaseDate.localeCompare(a.releaseDate) ||
      a.name.localeCompare(b.name),
  );

  return models;
}

/**
 * Builds a self-contained ModelConfig for a live-discovered OpenAI-compatible model,
 * even when its slug is missing or renamed in models.dev.
 */
export function configFromOpenAICompatibleModel(
  providerId: string,
  providerName: string,
  modelId: string,
  catalog: Catalog,
  discovered?: CatalogModel,
  baseURL?: string,
): ModelConfig {
  const {model: catalogMatch} = lookupProviderModel(
    catalog,
    providerId,
    modelId,
  );

  const meta = discovered ?? catalogMatch;
  const provider = catalog[providerId];
  const contextWindow =
    meta?.contextWindow ?? DEFAULT_OPENAI_COMPATIBLE_CONTEXT;

  const reasoning = meta?.reasoning ?? null;

  return {
    id: `${providerId}/${modelId}`,
    source: 'catalog',
    providerId,
    providerName: provider?.name ?? providerName,
    modelId,
    name: meta?.name ?? friendlyModelName(modelId),
    adapter: 'openai-compatible',
    baseURL: baseURL ?? provider?.baseURL,
    envKey: provider?.env[0],
    contextWindow,
    ...(contextWindow > DEFAULT_CONTEXT_LIMIT
      ? {contextLimit: DEFAULT_CONTEXT_LIMIT}
      : {}),
    maxOutput: meta?.maxOutput ?? 0,
    reasoning,
    effort: defaultEffort(reasoning),
    ...(meta?.fastMode ? {fastMode: meta.fastMode} : {}),
  };
}

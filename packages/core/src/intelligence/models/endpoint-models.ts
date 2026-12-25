import {
  bifrostModelLookup,
  fetchFailure,
  isBifrostChatModel,
} from './bifrost.ts';
import {
  type AdapterId,
  baseURLProblem,
  type Catalog,
  type CatalogModel,
  defaultEffort,
} from './catalog.ts';
import type {ModelConfig} from './model-config.ts';

/** Custom endpoints that speak the OpenAI API, and so can list their models at `GET {baseURL}/models`. */
export function canListEndpointModels(endpoint: {
  providerId: string;
  adapter?: AdapterId;
  baseURL?: string;
}): boolean {
  return (
    endpoint.providerId === 'custom' &&
    (endpoint.adapter === 'openai-compatible' ||
      endpoint.adapter === 'openai') &&
    Boolean(endpoint.baseURL)
  );
}

/** Why an endpoint's models couldn't be listed. `keyRejected` when it refused the key, which adding a model can't fix. */
export class EndpointListError extends Error {
  readonly keyRejected: boolean;

  constructor(message: string, keyRejected = false) {
    super(message);
    this.name = 'EndpointListError';
    this.keyRejected = keyRejected;
  }
}

/** Image and video models, such as `gpt-image-1`, `sora-2`, `veo-3` or `flux.1-dev`. */
const MEDIA_MODEL =
  /(?:^|[/._:-])(?:images?|video|sora|veo|flux|stable-diffusion|sdxl|seedream|seedance|kling|t2i|t2v|i2v)(?=$|[/._:-]|\d)/i;

/** Whether a model an endpoint lists can answer a chat: not an embedding, audio, image or video model. */
export function isEndpointChatModel(modelId: string): boolean {
  return (
    isBifrostChatModel(modelId) &&
    !/embed/i.test(modelId) &&
    !MEDIA_MODEL.test(modelId)
  );
}

/** Bounds on what an endpoint's list may add to settings. */
const MAX_ENDPOINT_MODELS = 2_000;
const MAX_ENDPOINT_MODEL_ID = 200;

/** What an endpoint model gets when the catalog doesn't know it. */
const DEFAULT_ENDPOINT_CONTEXT = 128_000;
const DEFAULT_CONTEXT_LIMIT = 200_000;

function leafName(modelId: string): string {
  return modelId.slice(modelId.lastIndexOf('/') + 1) || modelId;
}

/**
 * Asks a custom OpenAI-compatible endpoint, such as a LiteLLM proxy, for the chat models it serves at
 * `GET {baseURL}/models`, enriched with catalog metadata where the catalog knows a model. Throws an
 * `EndpointListError` whose message never includes the key or the response body.
 */
export async function discoverEndpointModels(
  baseURL: string,
  apiKey: string | undefined,
  catalog: Catalog,
  opts: {fetch?: typeof fetch; timeoutMs?: number} = {},
): Promise<CatalogModel[]> {
  const root = baseURL.trim().replace(/\/+$/, '');
  const problem = baseURLProblem(root);
  if (problem) throw new EndpointListError(problem);

  const doFetch = opts.fetch ?? fetch;
  let res: Response;

  try {
    res = await doFetch(`${root}/models`, {
      method: 'GET',
      headers: {
        ...(apiKey ? {Authorization: `Bearer ${apiKey}`} : {}),
        Accept: 'application/json',
      },
      signal: AbortSignal.timeout(opts.timeoutMs ?? 10_000),
    });
  } catch (err) {
    throw new EndpointListError(
      `Could not reach the endpoint: ${fetchFailure(err)}`,
    );
  }

  if (res.status === 401 || res.status === 403)
    throw new EndpointListError(
      "The endpoint didn't accept this API key.",
      true,
    );
  if (res.status === 404 || res.status === 405 || res.status === 501)
    throw new EndpointListError(
      "This endpoint doesn't list its models. Add a model by its ID.",
    );
  if (!res.ok)
    throw new EndpointListError(
      `The endpoint returned HTTP ${res.status} when listing models.`,
    );

  let payload: unknown;

  try {
    payload = await res.json();
  } catch {
    payload = undefined;
  }

  const rawList =
    payload &&
    typeof payload === 'object' &&
    Array.isArray((payload as {data?: unknown}).data)
      ? (payload as {data: unknown[]}).data
      : undefined;

  if (!rawList)
    throw new EndpointListError(
      "The endpoint's model list isn't in the OpenAI format. Add a model by its ID.",
    );

  const seen = new Set<string>();
  const models: CatalogModel[] = [];

  for (const item of rawList) {
    const id =
      item && typeof (item as {id?: unknown}).id === 'string'
        ? (item as {id: string}).id.trim()
        : '';

    if (
      !id ||
      id.length > MAX_ENDPOINT_MODEL_ID ||
      /\p{Cc}/u.test(id) ||
      seen.has(id) ||
      !isEndpointChatModel(id)
    )
      continue;
    if (models.length >= MAX_ENDPOINT_MODELS) break;
    seen.add(id);

    const {model: match, lab} = bifrostModelLookup(catalog, id);
    models.push({
      id,
      name: match?.name ?? leafName(id),
      providerId: 'custom',
      contextWindow: match?.contextWindow ?? DEFAULT_ENDPOINT_CONTEXT,
      maxOutput: match?.maxOutput ?? 0,
      reasoning: match?.reasoning ?? null,
      releaseDate: match?.releaseDate ?? '',
      input: match?.input ?? ['image'],
      ...(lab ? {lab} : {}),
    });
  }

  models.sort(
    (a, b) =>
      b.releaseDate.localeCompare(a.releaseDate) ||
      a.name.localeCompare(b.name),
  );

  return models;
}

/**
 * The config for a model a custom endpoint listed, under the id `custom/{credentialId}/{modelId}`. It speaks the
 * endpoint's adapter and takes its name, context window and reasoning from the catalog when the catalog knows it.
 */
export function configFromEndpointModel(
  credentialId: string,
  adapter: AdapterId,
  modelId: string,
  catalog: Catalog,
): ModelConfig {
  const {model: match} = bifrostModelLookup(catalog, modelId);
  const contextWindow = match?.contextWindow ?? DEFAULT_ENDPOINT_CONTEXT;
  const reasoning = match?.reasoning ?? null;

  return {
    id: `custom/${credentialId}/${modelId}`,
    source: 'catalog',
    providerId: 'custom',
    providerName: 'Custom endpoint',
    modelId,
    name: match?.name ?? leafName(modelId),
    adapter,
    contextWindow,
    ...(contextWindow > DEFAULT_CONTEXT_LIMIT
      ? {contextLimit: DEFAULT_CONTEXT_LIMIT}
      : {}),
    maxOutput: match?.maxOutput ?? 0,
    reasoning,
    effort: defaultEffort(reasoning),
    credentialId,
  };
}

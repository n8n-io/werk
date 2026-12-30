import {discoverOpenAICompatibleModels, type HostClient} from '@n8n-werk/host';
import type {SettingsView} from '@n8n-werk/protocol';

import type {CliOptions} from '../args.ts';

/**
 * The model a run starts on: `--model` (else `WERK_MODEL` or legacy `LOOP_MODEL`), by name or id as the host knows it. A
 * `<provider>/<model>` it doesn't know yet is added as the app's Settings page adds one, so a fresh `--data-dir` runs
 * with nothing but flags and the environment (Terminal-Bench): from the catalog, keyed by the provider's environment
 * variable (`ANTHROPIC_API_KEY`, `OPENAI_API_KEY`…), as the app reads it. With `--base-url`, through a connection to
 * that endpoint, keyed by the same variable or by nothing, for a proxy that holds the key; a model the catalog doesn't
 * have is then added as a custom one.
 */
interface ModelOverrides {
  contextWindow?: number;
  maxOutput?: number;
  reasoning?: string[] | 'toggle';
}

export async function modelForRun(
  client: HostClient,
  {
    model,
    baseUrl,
    enableModels,
    contextWindow,
    maxOutput,
    reasoning,
    env,
  }: Pick<
    CliOptions,
    | 'model'
    | 'baseUrl'
    | 'enableModels'
    | 'contextWindow'
    | 'maxOutput'
    | 'reasoning'
  > & {
    env: NodeJS.ProcessEnv;
  },
): Promise<string | undefined> {
  const wanted = model ?? env.WERK_MODEL ?? env.LOOP_MODEL;
  const overrides: ModelOverrides = {
    ...(contextWindow !== undefined && {contextWindow}),
    ...(maxOutput !== undefined && {maxOutput}),
    ...(reasoning !== undefined && {reasoning}),
  };

  if (!wanted) {
    if (baseUrl)
      throw new Error('--base-url needs --model <provider>/<model>.');

    return undefined;
  }

  let settings = await client.invoke('getSettings');
  const lower = wanted.toLowerCase();
  const knownModel = settings.models.find(
    m => m.id === wanted || m.name.toLowerCase() === lower,
  );

  const cut = wanted.indexOf('/');

  if (knownModel && !baseUrl && !enableModels) {
    await applyModelOverrides(client, knownModel, overrides);

    return knownModel.id;
  }

  if (cut < 1) return wanted;

  const providerId = wanted.slice(0, cut);
  const provider = (await client.invoke('getProviders')).find(
    p => p.id === providerId,
  );

  const key = (provider?.envKey && env[provider.envKey]) || undefined;

  let credentialId: string | undefined;

  if (baseUrl) {
    const name = `werk --base-url ${baseUrl}`;
    const legacyName = `loop --base-url ${baseUrl}`;
    credentialId =
      settings.credentials.find(c => c.name === name)?.id ??
      settings.credentials.find(c => c.name === legacyName)?.id;

    if (!credentialId) {
      settings = await client.invoke('addCredential', {
        name,
        ...(provider
          ? {providerId}
          : {providerId: 'custom', adapter: 'openai-compatible'}),
        baseURL: baseUrl,
        ...(key || (provider && !provider.local)
          ? {apiKey: key ?? 'none'}
          : {}),
      });

      credentialId = settings.credentials.find(c => c.name === name)?.id;
    }

    if (!credentialId && enableModels)
      throw new Error(`Couldn't create the connection for ${wanted}.`);

    // Read-only /models probe so we get contextWindow, maxOutput, and reasoning without auto-enabling unrelated models.
    const probe =
      !provider || provider.adapter === 'openai-compatible'
        ? providerId === 'bifrost'
          ? null
          : await discoverOpenAICompatibleModels(
              baseUrl,
              key,
              providerId,
              {},
              {
                providerName: name,
              },
            ).catch(() => null)
        : null;

    // Only forward fields the endpoint actually reported (preserving valid 128K windows while skipping fallbacks).
    const discoveredList = (probe ?? []).map(m => ({
      id: m.id,
      ...(m.reportedContextWindow !== undefined
        ? {contextWindow: m.reportedContextWindow}
        : {}),
      ...(m.maxOutput > 0 ? {maxOutput: m.maxOutput} : {}),
      ...(m.reasoning
        ? {
            reasoning:
              m.reasoning.via === 'toggle'
                ? ('toggle' as const)
                : m.reasoning.levels,
          }
        : {}),
    }));

    // Only the parent establishes a proxy connection. Extra models reuse it, never another key.
    const registerWithDiscovery = async (
      id: string,
      modelOverrides: ModelOverrides = {},
    ) => {
      const mId = id.slice(id.indexOf('/') + 1);
      const match = discoveredList.find(m => m.id === mId);
      const added = await registerModel(
        client,
        settings,
        id,
        credentialId,
        modelOverrides,
        match,
      );

      if (enableModels && added.keySource === 'missing')
        throw new Error(`Missing credentials for ${id}.`);

      return added.id;
    };

    const parent = await registerWithDiscovery(wanted, overrides);
    const extras = new Set(enableModels);
    extras.delete(wanted);

    for (const extra of extras) {
      try {
        await registerWithDiscovery(extra);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        throw new Error(`--enable-model ${extra}: ${message}`);
      }
    }

    return parent;
  } else if (!provider && !enableModels) {
    return wanted;
  }

  // Only the parent establishes a proxy connection. Extra models reuse it, never another key.
  const register = async (id: string, modelOverrides: ModelOverrides = {}) => {
    const added = await registerModel(
      client,
      settings,
      id,
      credentialId,
      modelOverrides,
    );

    if (enableModels && added.keySource === 'missing')
      throw new Error(`Missing credentials for ${id}.`);

    return added.id;
  };

  const parent = await register(wanted, overrides);
  const extras = new Set(enableModels);
  extras.delete(wanted);

  for (const extra of extras) {
    try {
      await register(extra);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      throw new Error(`--enable-model ${extra}: ${message}`);
    }
  }

  return parent;
}

async function applyModelOverrides(
  client: HostClient,
  model: SettingsView['models'][number],
  overrides: ModelOverrides,
) {
  const update: Record<string, unknown> = {};

  if (
    overrides.maxOutput !== undefined &&
    model.maxOutput !== overrides.maxOutput
  ) {
    update.maxOutput = overrides.maxOutput;
  }

  if (model.source === 'custom') {
    if (
      overrides.contextWindow !== undefined &&
      model.contextWindow !== overrides.contextWindow
    ) {
      update.contextWindow = overrides.contextWindow;
    }

    if (overrides.reasoning !== undefined) {
      update.reasoning = overrides.reasoning;
    }
  }

  if (Object.keys(update).length > 0) {
    await client.invoke('updateModel', model.id, update);
  }
}

async function registerModel(
  client: HostClient,
  settings: SettingsView,
  wanted: string,
  credentialId?: string,
  overrides: ModelOverrides = {},
  discovered?: {
    contextWindow?: number;
    maxOutput?: number;
    reasoning?: string[] | 'toggle';
  },
) {
  const cut = wanted.indexOf('/');
  const providerId = wanted.slice(0, cut);
  const modelId = wanted.slice(cut + 1);
  const isSubscriptionModel = (id: string) =>
    id.startsWith('claude-subscription/') ||
    id.startsWith('chatgpt-subscription/');

  const found = () => {
    if (credentialId) {
      // Never reuse or overwrite an existing subscription model when --base-url targets a custom endpoint.
      return settings.models.find(
        m =>
          m.credentialId === credentialId &&
          (m.id === wanted || m.modelId === modelId),
      );
    }

    return (
      settings.models.find(m => m.id === wanted) ??
      settings.models.find(
        m =>
          !isSubscriptionModel(m.id) &&
          m.modelId === modelId &&
          (m.providerId === providerId || m.source === 'custom'),
      ) ??
      settings.models.find(
        m => m.modelId === modelId && m.providerId === providerId,
      )
    );
  };

  const wantsCustom =
    Boolean(credentialId) &&
    (overrides.contextWindow !== undefined ||
      overrides.reasoning !== undefined);

  if (!found()) {
    if (wantsCustom) {
      settings = await client.invoke('addModels', [
        {
          kind: 'custom',
          name: wanted,
          modelId,
          credentialId,
          contextWindow:
            overrides.contextWindow ?? discovered?.contextWindow ?? 200_000,
          ...(overrides.maxOutput !== undefined
            ? {maxOutput: overrides.maxOutput}
            : discovered?.maxOutput
              ? {maxOutput: discovered.maxOutput}
              : {}),
          reasoning: overrides.reasoning ?? discovered?.reasoning ?? [],
        },
      ]);
    } else {
      const discoveredPayload =
        discovered ||
        overrides.contextWindow !== undefined ||
        overrides.maxOutput !== undefined ||
        overrides.reasoning !== undefined
          ? {
              ...(overrides.contextWindow !== undefined
                ? {contextWindow: overrides.contextWindow}
                : discovered?.contextWindow
                  ? {contextWindow: discovered.contextWindow}
                  : {}),
              ...(overrides.maxOutput !== undefined
                ? {maxOutput: overrides.maxOutput}
                : discovered?.maxOutput
                  ? {maxOutput: discovered.maxOutput}
                  : {}),
              ...(overrides.reasoning !== undefined
                ? {reasoning: overrides.reasoning}
                : discovered?.reasoning
                  ? {reasoning: discovered.reasoning}
                  : {}),
            }
          : undefined;

      try {
        settings = await client.invoke('addModels', [
          {
            kind: 'catalog',
            providerId,
            modelId,
            ...(credentialId && {credentialId}),
            ...(discoveredPayload && Object.keys(discoveredPayload).length > 0
              ? {discovered: discoveredPayload}
              : {}),
          },
        ]);
      } catch (err) {
        if (!credentialId) throw err;
        settings = await client.invoke('addModels', [
          {
            kind: 'custom',
            name: wanted,
            modelId,
            credentialId,
            contextWindow: overrides.contextWindow ?? 200_000,
            ...(overrides.maxOutput !== undefined
              ? {maxOutput: overrides.maxOutput}
              : {}),
            reasoning: overrides.reasoning ?? discovered?.reasoning ?? [],
          },
        ]);
      }
    }
  }

  const added = found();
  if (!added) throw new Error(`Couldn't add the model ${wanted}.`);

  // A model the data folder had, now on this endpoint (never mutate a subscription model).
  if (
    credentialId &&
    added.credentialId !== credentialId &&
    !isSubscriptionModel(added.id)
  )
    await client.invoke('updateModel', added.id, {credentialId});

  await applyModelOverrides(client, added, {
    ...overrides,
    ...(overrides.maxOutput === undefined &&
    !added.maxOutput &&
    discovered?.maxOutput
      ? {maxOutput: discovered.maxOutput}
      : {}),
  });

  return added;
}

import {memoryLimits} from '../intelligence/memory/observer.ts';
import type {MemoryModel} from '../intelligence/memory/types.ts';
import type {Catalog} from '../intelligence/models/catalog.ts';
import type {ModelUse} from '../intelligence/models/harness/harness.ts';
import {
  DEFAULT_SMALL_MODELS,
  effectiveContextWindow,
  type ModelConfig,
  type ModelKeys,
  type ResolvedModel,
} from '../intelligence/models/model-config.ts';
import {resolveModel} from '../intelligence/models/resolve-model.ts';
import {
  minimalReasoning,
  titleModelConfig,
} from '../intelligence/models/thread-title.ts';
import type {UsageTags} from '../intelligence/models/usage/meter.ts';

/** A model and what it connects with. */
export interface ModelConnection {
  config: ModelConfig;
  keys?: ModelKeys;
  env?: NodeJS.ProcessEnv;
}

/** The models the user picked and enabled, as far as choosing the memory's model needs them. */
export interface MemoryModelChoices {
  observerModel: ModelConfig | undefined;
  smallModel: ModelConfig | undefined;
  models: readonly ModelConfig[];
  connection(id: string): ModelConnection | undefined;
  /** Optional provider-specific small-model picker (e.g. checking subscription plan availability). */
  smallModelFor?(thread: ModelConnection): ModelConfig;
}

/** Makes a model callable; `resolveModel` by default, or a host's own (e.g. one that goes through a proxy). */
export type ModelResolver = (
  config: ModelConfig,
  keys: ModelKeys | undefined,
  env: NodeJS.ProcessEnv | undefined,
  use: ModelUse,
  tags: UsageTags,
) => Pick<ResolvedModel, 'model' | 'providerOptions'>;

const SMALL_MODEL_IDS = new Set(Object.values(DEFAULT_SMALL_MODELS));

function isDefaultSmallModel(config: ModelConfig): boolean {
  if (DEFAULT_SMALL_MODELS[config.providerId] === config.modelId) return true;
  const leaf = config.modelId.split('/').pop() ?? config.modelId;

  return SMALL_MODEL_IDS.has(leaf);
}

/**
 * The model observational memory's Observer and Reflector run on: the observer model the user picked, else the small
 * model they picked, else the thread provider's own small one (as for thread titles), else an enabled small model
 * (preferring the same provider/gateway before another connected provider). When none of those can be called, the
 * thread's model at its lowest reasoning effort: memory calls are quick jobs.
 */
export function resolveMemoryModel(
  settings: MemoryModelChoices,
  catalog: Catalog,
  thread: ModelConnection,
  tags: UsageTags,
  resolve: ModelResolver = resolveModel,
): MemoryModel | undefined {
  const ready = (
    config: ModelConfig,
    keys?: ModelKeys,
    env?: NodeJS.ProcessEnv,
  ): MemoryModel => {
    // Each Observer and Reflector request is read once, so none of it is cached.
    const {model, providerOptions} = resolve(
      config,
      keys,
      env,
      {oneShot: true},
      tags,
    );

    // Its own window, not the thread's cap: that limits what the agent is sent, not what the Observer can read.
    return {
      id: config.id,
      model,
      ...(providerOptions && {providerOptions}),
      contextWindow: effectiveContextWindow(config),
      // What it can write a reply and may think, so a rewrite is sized and timed to fit.
      ...memoryLimits(config),
    };
  };

  const candidates: ModelConnection[] = [];
  const chosen = settings.observerModel ?? settings.smallModel;

  if (chosen) {
    const conn = settings.connection(chosen.id);
    if (conn) candidates.push({...conn, config: minimalReasoning(conn.config)});
  } else {
    const providerSmall = settings.smallModelFor
      ? settings.smallModelFor(thread)
      : titleModelConfig(catalog, thread.config);

    if (providerSmall.modelId !== thread.config.modelId) {
      candidates.push({...thread, config: providerSmall});
    } else if (!isDefaultSmallModel(thread.config)) {
      // Gateways like Bifrost or OpenRouter aren't in DEFAULT_SMALL_MODELS: prefer an enabled small model on the same
      // provider, then any other enabled small model, before falling back to the thread's flagship model.
      const smalls = settings.models
        .filter(isDefaultSmallModel)
        .sort(
          (a, b) =>
            Number(b.providerId === thread.config.providerId) -
            Number(a.providerId === thread.config.providerId),
        );

      for (const m of smalls) {
        const conn = settings.connection(m.id);
        if (conn)
          candidates.push({...conn, config: minimalReasoning(conn.config)});
      }
    }
  }

  for (const candidate of candidates) {
    try {
      return ready(candidate.config, candidate.keys, candidate.env);
    } catch (err) {
      console.warn(
        `Observational memory falls back from ${candidate.config.id}: ${(err as Error).message}`,
      );
    }
  }

  try {
    return ready(minimalReasoning(thread.config), thread.keys, thread.env);
  } catch {
    // The thread can't run on it either; its own resolution reports why.
    return undefined;
  }
}

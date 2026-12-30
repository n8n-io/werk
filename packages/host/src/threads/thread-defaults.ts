import {
  acceptsUnlistedEffort,
  type ModelConfig,
  norm,
  pick,
} from '@n8n-werk/core';

import type {SettingsStore} from '../stores/settings-store';
import type {ThreadMeta} from '../stores/workspace/types';

/** What a thread keeps of its own, so a later change in Settings only reaches threads started after it. */
export type ThreadOwnSettings = Pick<
  ThreadMeta,
  'policy' | 'network' | 'effort' | 'fast' | 'contextLimit'
>;

/**
 * The model's effort and context window as they are now, for a thread that starts on it or switches to it. The window
 * is kept even when it's the model's full one, so a cap set on the model later doesn't lower it.
 */
export function modelOwnSettings(
  model: ModelConfig | undefined,
): Pick<ThreadOwnSettings, 'effort' | 'fast' | 'contextLimit'> {
  if (!model) return {};

  return {
    // Set even when absent, so a thread switching to a model without levels drops the old model's.
    effort: model.effort ?? undefined,
    fast: model.fastMode ? Boolean(model.fast) : undefined,
    contextLimit: Math.min(
      model.contextLimit ?? model.contextWindow,
      model.contextWindow,
    ),
  };
}

/**
 * The settings a new thread on `modelId` keeps: those of `from` (the thread it's forked from or started by) where it
 * has its own, else the app's and the model's as they are now.
 */
export function threadOwnSettings(
  settings: SettingsStore,
  modelId: string | undefined,
  from?: ThreadOwnSettings & Pick<ThreadMeta, 'modelId'>,
): ThreadOwnSettings {
  const model = settings.modelFor(modelId);
  // Effort and context window belong to a model: only carried over when the new thread runs on the same one.
  // Require the stored modelId to match directly so a removed model falling back to `model` never carries stale effort.
  const sameModel =
    from &&
    model &&
    (from.modelId
      ? from.modelId === model.id
      : settings.modelFor(from.modelId) === model);

  const fav = !sameModel ? settings.favoriteModel?.(model?.id) : undefined;

  return {
    policy: from?.policy ?? settings.policy,
    network: from?.network ?? settings.network,
    ...modelOwnSettings(model),
    ...(fav?.effort && {effort: fav.effort}),
    ...(fav?.fast != null && model?.fastMode && {fast: fav.fast}),
    ...(fav?.contextLimit &&
      model && {
        contextLimit: Math.min(fav.contextLimit, model.contextWindow),
      }),
    ...(sameModel && from.effort && {effort: from.effort}),
    ...(sameModel &&
      from.fast !== undefined &&
      model?.fastMode && {fast: from.fast}),
    ...(sameModel && from.contextLimit && {contextLimit: from.contextLimit}),
  };
}

/** What the agent asked for a new thread or subagent to run on; each part absent to keep the parent's. */
export interface ModelRequest {
  /** An enabled model, by name or id. */
  model?: string;
  effort?: string;
  contextLimit?: number;
}

/** The model a new thread or subagent runs on, at what effort and with what context window. */
export interface ModelChoice {
  model: ModelConfig;
  /** One of the model's levels, or undefined when it has none. */
  effort: string | undefined;
  /** At most the model's window. */
  contextLimit: number;
}

/**
 * The model, effort and context window for work started from `parent`: what the agent asked for where it did, else the
 * parent's. A different model keeps the parent's effort when it offers that level, else its own setting, and the
 * parent's context cap up to its own window. Throws, saying why, when a request doesn't fit what's enabled.
 */
export function chooseModel(
  settings: Pick<SettingsStore, 'models' | 'modelFor' | 'favoriteModels'> & {
    usableModels?: readonly ModelConfig[];
  },
  parent:
    | (Pick<ThreadMeta, 'modelId' | 'effort' | 'contextLimit'> & {
        /** Model ID that supplied `parent.effort`, when it differs from `parent.modelId` (e.g. subagent fallback). */
        effortModelId?: string;
      })
    | undefined,
  request: ModelRequest,
  /** The model when none is asked for; the parent's by default. */
  fallbackId: string | null | undefined = parent?.modelId,
): ModelChoice {
  const current = settings.modelFor(fallbackId);
  const pool =
    settings.usableModels && settings.usableModels.length > 0
      ? settings.usableModels
      : settings.models;

  const requested = request.model?.trim();
  // One name can cover several routes to the same model: exact ID first, then the one in use, pinned, or API-key route.
  const model = requested
    ? pick(
        pool,
        requested,
        m => [m.name, m.id, m.modelId, `${m.providerId}/${m.modelId}`],
        'enabled model',
        [
          m => norm(m.id) === norm(requested),
          m => m.id === current?.id,
          m => settings.favoriteModels.some(f => f.modelId === m.id),
          m =>
            !m.id.startsWith('claude-subscription/') &&
            !m.id.startsWith('chatgpt-subscription/'),
        ],
      )
    : current;

  if (!model) throw new Error('There is no model to run it on.');
  const parentModel = parent && settings.modelFor(parent.modelId);
  const sameModel = parentModel?.id === model.id;
  const effortSourceModelId = parent?.effortModelId ?? parent?.modelId;
  const sameEffortModel = Boolean(
    effortSourceModelId && effortSourceModelId === model.id,
  );

  const levels = model.reasoning?.levels ?? [];

  let effort: string | undefined;

  if (request.effort?.trim()) {
    if (!levels.length) {
      if (acceptsUnlistedEffort(model)) {
        effort = request.effort.trim().toLowerCase();
      } else {
        throw new Error(`${model.name} has no reasoning effort to set.`);
      }
    } else {
      effort = levels.find(l => norm(l) === norm(request.effort!));
      if (!effort)
        throw new Error(`${model.name} offers ${levels.join(', ')} effort.`);
    }
  } else {
    const inherited =
      parent?.effort ?? (sameModel ? parentModel?.effort : undefined);

    effort =
      inherited &&
      (levels.includes(inherited) ||
        (sameEffortModel && acceptsUnlistedEffort(model)))
        ? inherited
        : (model.effort ?? undefined);
  }

  const own = modelOwnSettings(model).contextLimit!;
  let contextLimit: number;

  if (request.contextLimit !== undefined) {
    // Also refuses NaN and Infinity, which slip past the range checks below.
    if (!Number.isInteger(request.contextLimit))
      throw new Error(
        `A context limit is a whole number of tokens, not ${request.contextLimit}.`,
      );
    if (request.contextLimit < 1000)
      throw new Error('A context limit is at least 1,000 tokens.');
    if (request.contextLimit > model.contextWindow)
      throw new Error(
        `Context limit (${request.contextLimit.toLocaleString('en-US')}) can't exceed ${model.name}'s window (${model.contextWindow.toLocaleString('en-US')} tokens).`,
      );
    contextLimit = request.contextLimit;
  } else {
    contextLimit = parent?.contextLimit
      ? Math.min(parent.contextLimit, model.contextWindow)
      : own;
  }

  return {model, effort, contextLimit};
}

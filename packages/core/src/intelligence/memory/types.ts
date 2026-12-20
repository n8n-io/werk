import type {Observation, StepUsage} from '@n8n-werk/protocol';
import type {LanguageModel} from 'ai';

import type {MEMORY_EVENT} from '../../shared/constants.ts';
import type {ProviderOptions} from '../models/model-config.ts';
import {withUsage} from '../models/usage/meter.ts';
import type {DurableCandidate} from './long-term.ts';

/** The marks the memory leaves on the history; shared with the apps that show them. */
export type {Observation, Resume} from '@n8n-werk/protocol';

/**
 * What the Observer and the Reflector write: the log, and their hints for continuing. The working set is the
 * Observer's alone; the Reflector leaves it as it is.
 */
export type Memory = Pick<
  Observation,
  | 'observations'
  | 'tokens'
  | 'currentTask'
  | 'suggestedResponse'
  | 'workingSet'
  | 'reflecting'
>;

/** The model the Observer and the Reflector run on. */
export interface MemoryModel {
  /** The model's id, e.g. "anthropic/claude-haiku-4-5", so what it costs can be priced; absent when unknown. */
  id?: string;
  model: LanguageModel;
  providerOptions?: ProviderOptions;
  /** Its context window in tokens, so what it's sent fits; when absent, it's taken to fit whatever the thread's does. */
  contextWindow?: number;
  /** Most tokens it writes in one reply, thinking included; unlimited when absent. See `memoryLimits`. */
  maxOutput?: number;
  /**
   * Most tokens it may think in one call at the effort it's called at, 0 when it doesn't think; when absent, taken to
   * think as much as Haiku 5.5 at low effort. Room is left for it in a reply's limit, and time before its first words.
   */
  thinkingTokens?: number;
  /** Told of every call made on it, finished or failed, so what memory costs and how it fails can be looked at. */
  onCall?(call: MemoryCall): void;
}

/** What memory used a model for. */
export type MemoryCallKind =
  | 'observer'
  | 'reflector'
  | 'review'
  | 'classify'
  | 'dream';

/** One model call memory made: what for, on which model, what it cost and how long it took. */
export interface MemoryCall {
  kind: MemoryCallKind;
  model?: string;
  at: number;
  ms: number;
  ok: boolean;
  inputTokens: number;
  outputTokens: number;
  /** Why it failed, briefly. */
  error?: string;
}

/**
 * Runs one of memory's model calls and tells the model's `onCall` how it went. A failure is reported and thrown on, so
 * callers handle it as before.
 */
export async function trackedCall<
  R extends {totalUsage: {inputTokens?: number; outputTokens?: number}},
>(model: MemoryModel, kind: MemoryCallKind, run: () => Promise<R>): Promise<R> {
  const at = Date.now();

  const report = (r: Omit<MemoryCall, 'kind' | 'at' | 'ms' | 'model'>) => {
    try {
      model.onCall?.({
        kind,
        at,
        ms: Date.now() - at,
        ...(model.id && {model: model.id}),
        ...r,
      });
    } catch {
      // Recording a call never breaks the call.
    }
  };

  try {
    // Recorded in the usage ledger as memory's, in the thread it runs for, if any.
    const result = await withUsage({feature: `memory.${kind}`}, run);
    report({
      ok: true,
      inputTokens: result.totalUsage.inputTokens ?? 0,
      outputTokens: result.totalUsage.outputTokens ?? 0,
    });

    return result;
  } catch (error) {
    // A reply that came back but couldn't be read still cost tokens, and why it stopped tells a cut-off reply from
    // a malformed one.
    const failed = error as {
      usage?: {inputTokens?: number; outputTokens?: number};
      finishReason?: string;
    };

    const message = error instanceof Error ? error.message : String(error);

    report({
      ok: false,
      inputTokens: failed.usage?.inputTokens ?? 0,
      outputTokens: failed.usage?.outputTokens ?? 0,
      error: (failed.finishReason
        ? `${message} (finish: ${failed.finishReason})`
        : message
      ).slice(0, 300),
    });

    throw error;
  }
}

/** The Observer's call and the Reflector's, when it ran, summed. */
export type MemoryUsage = StepUsage;

/** What the session reports about its memory, e.g. for logging what observations cost and save. */
export type MemoryEvent =
  | {
      type: typeof MEMORY_EVENT.observed;
      covers: number;
      durationMs: number;
      tokens: number;
      reflected: boolean;
      /** Why the Reflector failed, when it did; the observation was written anyway, its log as long as before. */
      reflectError?: string;
      usage: MemoryUsage;
      /** Facts the Observer found worth keeping beyond the thread, for the host to propose to long-term memory. */
      durable: DurableCandidate[];
      /** The full observation log written by the Observer/Reflector, for persisting compact session summaries. */
      observations?: string;
    }
  | {
      type: typeof MEMORY_EVENT.resumed;
      from: number;
      observation: number;
      idleMs: number;
      changed: string[];
    }
  | {
      type: typeof MEMORY_EVENT.failed;
      error: string;
      durationMs: number;
      /** How many messages it was writing up. */
      messages: number;
      /** Failures in a row, this one included. */
      failures: number;
    };

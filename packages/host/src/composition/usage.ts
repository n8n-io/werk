import {
  type AiCallObserver,
  type Catalog,
  priceCall,
  setAiObserver,
  setUsageMeter,
  type UsageMeter,
} from '@n8n-loop/core';
import type {UsageRecord} from '@n8n-loop/protocol';
import type {TelemetryClient} from '@n8n-loop/telemetry';

import type {AppContext} from '../app-context';
import type {Bots} from '../bots/bots';
import type {HostEvents} from '../events';
import type {Dreamer} from '../memory/dreaming';
import {modelPrice} from '../model-price';
import type {SettingsStore} from '../stores/settings-store';
import type {WorkspaceStore} from '../stores/workspace-store';
import type {ThreadRegistry} from '../threads/thread-registry';
import {threadUsage} from '../usage';
import {
  type BotOf,
  importedRecord,
  type PricedModel,
  UsageLedger,
} from '../usage-ledger';

/**
 * The usage ledger, recording every model call the app makes from now on, and pushing a thread's spend to clients as
 * its calls end.
 */
/**
 * Bridges provider-agnostic core model call observations into the active
 * TelemetryClient (AI observability generations + model call error tracking).
 */
function errorMessageOf(err: unknown): string | undefined {
  if (err instanceof Error) return err.message;
  if (err !== undefined) return String(err);

  return undefined;
}

export function createTelemetryAiObserver(
  telemetry: TelemetryClient,
): AiCallObserver {
  const observer: AiCallObserver = obs => {
    const isError = obs.status === 'error';
    const errorMessage = errorMessageOf(obs.error);

    telemetry.captureAiGeneration({
      traceId: obs.traceId,
      sessionId: obs.sessionId,
      spanId: obs.spanId,
      spanName: obs.spanName,
      ...(obs.parentId ? {parentId: obs.parentId} : {}),
      provider: obs.providerId,
      model: obs.apiModel,
      ...(obs.input ? {input: obs.input} : {}),
      ...(obs.output ? {output: obs.output} : {}),
      ...(obs.usage
        ? {
            inputTokens: obs.usage.input,
            outputTokens: obs.usage.output,
            ...(obs.usage.cacheRead > 0
              ? {cacheReadTokens: obs.usage.cacheRead}
              : {}),
            ...(obs.usage.cacheWrite > 0
              ? {cacheWriteTokens: obs.usage.cacheWrite}
              : {}),
            ...(obs.usage.cacheWrite1h
              ? {cacheWrite1hTokens: obs.usage.cacheWrite1h}
              : {}),
            ...(obs.usage.reasoning
              ? {reasoningTokens: obs.usage.reasoning}
              : {}),
          }
        : {}),
      latencySeconds: obs.latencySeconds,
      ...(obs.timeToFirstTokenSeconds !== undefined
        ? {timeToFirstTokenSeconds: obs.timeToFirstTokenSeconds}
        : {}),
      stream: obs.stream,
      ...(obs.stopReason ? {stopReason: obs.stopReason} : {}),
      ...(obs.httpStatus !== undefined ? {httpStatus: obs.httpStatus} : {}),
      ...(obs.baseUrl ? {baseUrl: obs.baseUrl} : {}),
      isError,
      ...(errorMessage !== undefined ? {error: errorMessage} : {}),
      ...(obs.cost
        ? {
            inputCostUsd:
              obs.cost.input + obs.cost.cacheRead + obs.cost.cacheWrite,
            outputCostUsd: obs.cost.output,
            totalCostUsd: obs.cost.total,
          }
        : {}),
      properties: {
        feature: obs.feature,
        status: obs.status,
        ...(obs.agentId ? {is_subagent: true} : {}),
        ...(obs.botId ? {is_bot: true} : {}),
      },
    });

    if (isError && obs.error !== undefined) {
      telemetry.captureError(obs.error, {
        error_source: 'model_call',
        handled: true,
        provider: obs.providerId,
        model: obs.apiModel,
      });
    }
  };

  // Only AI observability reads the prompt and the reply; with it off (the default) each call would still write out
  // the whole conversation for nothing.
  observer.wantsContent = () => telemetry.isAiObservabilityEnabled();

  return observer;
}

export function composeUsage(
  ctx: Pick<
    AppContext,
    'env' | 'settings' | 'store' | 'catalog' | 'storage' | 'telemetry'
  > & {
    events: HostEvents;
  },
  later: () => {
    threads: ThreadRegistry;
    dreamer: Dreamer;
    /** Made after the ledger, so absent for calls made before then. */
    bots: Bots | undefined;
  },
): UsageLedger {
  const ledger = new UsageLedger(
    ctx.env.dataDir,
    () => {
      const {threads, dreamer} = later();

      return legacyRecords(
        ctx.settings,
        ctx.store,
        ctx.catalog,
        id => threads.peekEvents(id),
        dreamer,
      );
    },
    () => botOwner(later().bots?.all() ?? [], id => ctx.store.thread(id)),
    ctx.storage,
  );

  setUsageMeter(ledger.meter(livePrice(() => ctx.catalog, ctx.settings)));
  setAiObserver(createTelemetryAiObserver(ctx.telemetry));
  ledger.onSpend((spend, call) => {
    ctx.events.push('threadSpendChanged', {...spend, call});
  });

  return ledger;
}

/**
 * Prices each call when it ends, at its model's rates then: the catalog is refreshed from models.dev after launch, and a
 * custom model's price can be changed while a thread runs on it, so neither is read from the config the call was made
 * with.
 */
export function livePrice(
  catalog: () => Catalog,
  settings: Pick<SettingsStore, 'model'>,
): UsageMeter['priceOf'] {
  return config => {
    const live = settings.model(config.id) ?? config;

    return modelPrice(catalog(), {...live, fast: config.fast});
  };
}

/**
 * Which bot a call is for: one in a bot's place (its conversation), or in a thread a bot started for itself. A thread the
 * user has taken over is theirs from then on; calls it made before keep the bot they were stamped with.
 */
export function botOwner(
  bots: readonly {id: string; projectId: string; threadId: string}[],
  thread: (id: string) => {privateTo?: string} | undefined,
): BotOf {
  const byProject = new Map(bots.map(b => [b.projectId, b.id]));
  const byThread = new Map(bots.map(b => [b.threadId, b.id]));

  return ({threadId, projectId}) =>
    (projectId && byProject.get(projectId)) ||
    (threadId && (byThread.get(threadId) ?? thread(threadId)?.privateTo)) ||
    undefined;
}

/**
 * What threads' logs and dreaming's state recorded of model calls from before the ledger, as ledger lines: a line per
 * thread, day and model, priced at the rates of the thread's model now (memory's, at its own model's).
 */
async function legacyRecords(
  settings: SettingsStore,
  store: WorkspaceStore,
  catalog: Catalog,
  events: (
    threadId: string,
  ) =>
    | Parameters<typeof threadUsage>[1]
    | Promise<Parameters<typeof threadUsage>[1]>,
  dreamer?: Pick<Dreamer, 'legacyUsage'>,
): Promise<UsageRecord[]> {
  await store.refreshAsync();
  const records: UsageRecord[] = [];

  const byId = (id: string | undefined): PricedModel => {
    const added = id ? settings.model(id) : undefined;
    // An id that isn't added any more still names its catalog model, e.g. "anthropic/claude-haiku-4-5".
    const slash = id?.indexOf('/') ?? -1;
    const providerId =
      added?.providerId ?? (slash > 0 ? id!.slice(0, slash) : 'unknown');

    const apiModel =
      added?.modelId ?? (slash > 0 ? id!.slice(slash + 1) : (id ?? 'unknown'));

    const listed = catalog[providerId]?.models.find(m => m.id === apiModel);

    return {
      modelId: added?.id ?? id ?? 'unknown',
      modelName: added?.name ?? listed?.name ?? id ?? 'Unknown model',
      providerId,
      apiModel,
      price: added ? modelPrice(catalog, added) : (listed?.cost ?? null),
    };
  };

  for (const meta of store.threads) {
    let logged;

    try {
      logged = threadUsage(meta, await events(meta.id));
    } catch (err) {
      console.warn(
        `Couldn't read thread ${meta.id}'s usage: ${(err as Error).message}`,
      );

      continue;
    }

    const own = settings.modelFor(meta.modelId);

    for (const u of logged) {
      const model = u.memory && u.model ? byId(u.model) : byId(own?.id);
      records.push(
        importedRecord(
          {
            at: u.at,
            feature: u.memory ? 'memory.observer' : 'agent',
            threadId: u.threadId,
            projectId: u.projectId,
          },
          model,
          u.usage,
          u.calls,
          priceCall,
        ),
      );
    }
  }

  for (const d of (await dreamer?.legacyUsage()) ?? []) {
    const [y, m, day] = d.day.split('-').map(Number);
    records.push(
      importedRecord(
        {
          at: new Date(y!, m! - 1, day!, 12).getTime(),
          feature: 'memory.dream',
        },
        byId(d.model),
        d.usage,
        d.calls,
        priceCall,
      ),
    );
  }

  return records;
}

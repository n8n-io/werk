import type {CoreEvent} from '@n8n-loop/protocol';
import type {
  ModelPricing,
  QueuedMessage,
  SessionInfo,
  Workspace,
} from '@n8n-loop/protocol/host-api/types';

import type {AppContext} from '../app-context';
import {modelPrice} from '../model-price';
import {CloudSetupError, ProjectError} from '../runtime';

/** Where new threads can run on this host now. */
export function placements(
  ctx: Pick<AppContext, 'cloud' | 'env'>,
): ('local' | 'cloud')[] {
  const cloud = ctx.cloud.available ? (['cloud'] as const) : [];

  return ctx.env.cloudOnly ? [...cloud] : ['local', ...cloud];
}

/** The projects and threads as clients show them, newest thread first. */
export function workspaceView(
  ctx: Pick<
    AppContext,
    'store' | 'threads' | 'env' | 'cloud' | 'gitQueue' | 'cloudHidden' | 'queue'
  >,
): Workspace {
  const {store} = ctx;
  const where = placements(ctx);

  return {
    // With the cloud flag off, Cloud's worktrees and threads aren't sent at all, so no list can offer them.
    projects: store.projects.map(p => {
      const pub = store.toPublicProject(p);

      return {
        ...pub,
        worktrees: pub.worktrees.filter(w => !ctx.cloudHidden(w)),
      };
    }),
    threads: store.threads
      .filter(t => !ctx.cloudHidden(t))
      // Agent reviews stay out of every list; one is sent only while it's open, from its thread's Files view.
      .filter(t => !t.reviewOf || t.id === store.activeThreadId)
      .map(t => {
        const lastTurnStatus = ctx.threads.lastTurnStatus(t.id);
        const queued = ctx.queue.list(t.id);
        const waitingFrom = threadsWaiting(queued);
        const queuedBots = botsQueued(queued);
        const {topicsCheckedTurns: _checked, topics, ...pub} = t;

        return {
          ...pub,
          status: ctx.threads.status(t.id),
          archivedAt: t.archivedAt ?? null,
          unread: t.unread ?? false,
          interrupted: t.interrupted ?? false,
          failed: t.failed ?? false,
          ...(topics && topics.length >= 2 ? {topics} : {}),
          ...(lastTurnStatus && {lastTurnStatus}),
          ...(waitingFrom.length && {waitingFrom}),
          ...(queuedBots.length && {queuedBots}),
        };
      })
      .sort((a, b) => b.updatedAt - a.updatedAt),
    activeProjectId: store.activeProjectId,
    activeThreadId: store.activeThreadId,
    overview: store.overview,
    board: store.board,
    activeWorktreeId: store.draftWorktreeId,
    activeDraftParentId: store.draftParentId,
    // A cloud-only host has nowhere else to run threads, whatever was saved; elsewhere a saved Cloud that's since been
    // turned off (or disconnected) falls back to this computer.
    activePlacement: ctx.env.cloudOnly
      ? 'cloud'
      : where.includes(store.draftPlacement)
        ? store.draftPlacement
        : 'local',
    placements: where,
    local: !ctx.env.cloudOnly,
    gitJobs: ctx.gitQueue.list(),
  };
}

/** The threads that sent the queued messages, in order, each once. */
export function threadsWaiting(queued: readonly QueuedMessage[]): string[] {
  return [
    ...new Set(
      queued.flatMap(m =>
        m.intent?.kind === 'thread' ? [m.intent.threadId] : [],
      ),
    ),
  ];
}

/** The bots that currently have messages sitting in the thread's bot queue, in order, each once. */
export function botsQueued(
  queued: readonly QueuedMessage[],
): {botId: string; botName: string}[] {
  const seen = new Set<string>();
  const out: {botId: string; botName: string}[] = [];

  for (const m of queued) {
    if (!m.botQueue || m.intent?.kind !== 'task') continue;
    if (seen.has(m.intent.fromId)) continue;
    seen.add(m.intent.fromId);
    out.push({botId: m.intent.fromId, botName: m.intent.fromName});
  }

  return out;
}

const warmingUsage = new WeakSet<AppContext['usage']>();

/** The open session; `withEvents: false` leaves out the thread's events (see `SessionInfo.eventsOmitted`). */
export async function sessionView(
  ctx: Pick<
    AppContext,
    'settings' | 'store' | 'threads' | 'queue' | 'runtime' | 'catalog' | 'usage'
  > & {
    broadcastSession?: AppContext['broadcastSession'];
    promptSuggestions?: Pick<AppContext['promptSuggestions'], 'get'>;
  },
  withEvents = true,
): Promise<SessionInfo> {
  const {settings, store} = ctx;
  const projectId = store.activeProjectId;
  const threadId = store.activeThreadId;
  const own = threadId ? store.thread(threadId) : undefined;
  let events: CoreEvent[] = [];
  let loadError: string | null = null;

  if (threadId && withEvents) {
    try {
      events = await ctx.threads.events(threadId);
    } catch (err) {
      console.error(`Couldn't load thread ${threadId}:`, err);
      loadError =
        err instanceof Error ? err.message : "Couldn't load this thread.";
    }
  }

  // Don't block opening a thread on loading months of usage logs from the database; warm once in the background and refresh the cost badge.
  if (threadId && !ctx.usage.isLoaded && !warmingUsage.has(ctx.usage)) {
    warmingUsage.add(ctx.usage);
    void ctx.usage.load().then(
      () => {
        const active = ctx.store.activeThreadId;
        if (active && ctx.usage.peekSpend(active))
          void ctx.broadcastSession?.(false);
      },
      () => {
        warmingUsage.delete(ctx.usage);
      },
    );
  }

  const spend = threadId ? ctx.usage.peekSpend(threadId) : null;

  const info: SessionInfo = {
    projectId,
    threadId,
    modelLabel: null,
    modelId: threadId
      ? (settings.modelFor(store.thread(threadId)?.modelId)?.id ?? null)
      : (settings.modelFor(null)?.id ?? null),
    contextWindow: null,
    threadContextLimit: null,
    // A thread keeps its own from when it started; the composer shows and changes those rather than the app's.
    threadPolicy: own?.policy ?? null,
    threadNetwork: own?.network ?? null,
    threadEffort: null,
    threadSubagentModelId: settings.model(own?.subagentModelId)?.id ?? null,
    threadSubagentEffort: own?.subagentEffort ?? null,
    pricing: threadPricing(ctx, threadId),
    spend,
    sandbox: null,
    error: loadError,
    errorSource: null,
    events,
    ...(withEvents ? {} : {eventsOmitted: true}),
    queued: threadId ? ctx.queue.list(threadId) : [],
    promptSuggestion: threadId
      ? (ctx.promptSuggestions?.get(threadId) ?? null)
      : null,
    ...(() => {
      const botQueue = threadId ? ctx.queue.botQueueState(threadId) : undefined;

      return botQueue?.paused
        ? {botQueuePaused: true, botQueuePauseReason: botQueue.reason}
        : {};
    })(),
  };

  if (!projectId || loadError) return info;

  try {
    const {label, contextWindow, threadContextLimit, effort, sandbox} =
      ctx.runtime(projectId, threadId);

    return {
      ...info,
      modelLabel: label,
      contextWindow,
      threadContextLimit,
      // What it runs at: its own effort, unless its model doesn't offer that level.
      threadEffort: own?.effort ? effort : null,
      sandbox: sandbox.description,
    };
  } catch (err) {
    return {
      ...info,
      error: (err as Error).message,
      errorSource:
        err instanceof ProjectError
          ? 'project'
          : err instanceof CloudSetupError
            ? 'cloud'
            : 'settings',
    };
  }
}

/** The prices of the model a thread runs on, or of the default model when there's no thread yet. */
export function threadPricing(
  ctx: Pick<AppContext, 'settings' | 'store' | 'catalog'>,
  threadId: string | null,
): ModelPricing | null {
  const model = ctx.settings.modelFor(
    threadId ? ctx.store.thread(threadId)?.modelId : null,
  );

  const cost = model && modelPrice(ctx.catalog, model);

  return model && cost ? {modelName: model.name, ...cost} : null;
}

/**
 * The prices of a model by its id, e.g. "anthropic/claude-haiku-4-5": one the user added, or else straight from the
 * catalog, as the provider's small models that observational memory can run on needn't be added.
 */
export function modelPricing(
  ctx: Pick<AppContext, 'settings' | 'catalog'>,
  id: string,
): ModelPricing | null {
  const added = ctx.settings.model(id);

  if (added) {
    const cost = modelPrice(ctx.catalog, added);

    return cost ? {modelName: added.name, ...cost} : null;
  }

  const slash = id.indexOf('/');
  const listed = ctx.catalog[id.slice(0, slash)]?.models.find(
    m => m.id === id.slice(slash + 1),
  );

  return listed?.cost ? {modelName: listed.name, ...listed.cost} : null;
}

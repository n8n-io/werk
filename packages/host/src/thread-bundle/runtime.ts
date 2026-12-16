import {type Catalog, effectiveContextWindow} from '@n8n-loop/core';
import type {McpView} from '@n8n-loop/protocol';
import type {BundleRuntime} from '@n8n-loop/protocol/host-api/thread-bundle';

import type {SettingsStore} from '../stores/settings-store';
import type {ThreadMeta} from '../stores/workspace-store';

/**
 * How `thread` is set up to run right now: what `context/runtime.json` holds. Built from the same settings a turn reads,
 * never a key, a credential id or a full endpoint.
 */
export function bundleRuntime(
  settings: SettingsStore,
  catalog: Catalog,
  thread: ThreadMeta,
  mcp: Pick<McpView, 'servers'>,
): BundleRuntime {
  const models = settings.toPublic(catalog).models;
  const own = thread.modelId
    ? models.find(m => m.id === thread.modelId)
    : undefined;

  const fallback = settings.modelFor(thread.modelId);
  const summary = own ?? models.find(m => m.id === fallback?.id);
  if (!summary) throw new Error('No models are enabled. Add one in Settings.');
  const threadCap = thread.contextLimit ?? null;

  return {
    model: {
      id: thread.modelId ?? summary.id,
      name: summary.name,
      providerName: summary.providerName,
      adapter: summary.adapter,
      source: summary.source,
      providerModelId: summary.modelId,
      ...(summary.baseURL && {baseUrlHost: hostOf(summary.baseURL)}),
      ...(thread.modelId && !own && {missing: true}),
    },
    contextWindow: {
      model: summary.contextWindow,
      modelCap: summary.contextLimit,
      threadCap,
      effective: effectiveContextWindow(
        {
          contextWindow: summary.contextWindow,
          contextLimit: summary.contextLimit ?? undefined,
        },
        threadCap,
      ),
    },
    reasoning: summary.reasoning,
    // The thread's own, as a turn would run it: only a level its model offers.
    effort:
      thread.effort && summary.reasoning?.levels.includes(thread.effort)
        ? thread.effort
        : summary.effort,
    keySource: summary.keySource,
    policy: thread.policy ?? settings.policy,
    rules: settings.rules,
    network: thread.network ?? settings.network,
    placement: thread.placement,
    worktree: Boolean(thread.worktreeId),
    subagentModel: settings.subagentModel?.id ?? null,
    subagentAccess: settings.subagentAccess,
    observerModel: settings.observerModel?.id ?? null,
    smallModel: settings.smallModel?.id ?? null,
    memoryWatch: settings.memoryWatch,
    memoryAskFirst: settings.memoryAskFirst,
    messageWhileRunning: settings.messageWhileRunning,
    pushSnapshots: settings.pushSnapshots,
    mcp: mcp.servers.map(s => ({
      name: s.name,
      enabled: s.state !== 'disabled',
      connected: s.state === 'connected',
      tools: s.tools.length,
    })),
  };
}

/** Just the host, so a token in the path or query, or credentials before the host, never leave. */
function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return 'custom endpoint';
  }
}

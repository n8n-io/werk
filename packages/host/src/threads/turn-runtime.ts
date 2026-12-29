import type {
  ApprovalPolicy,
  NetworkAccess,
  TurnRuntime,
} from '@n8n-werk/protocol';

import type {Runtime} from '../runtime';
import type {SettingsStore} from '../stores/settings-store';

/** How a turn on `runtime` runs with the current settings: what `turn.started` records (see `TurnRuntime`). */
export function turnRuntime(
  settings: SettingsStore,
  runtime: Pick<Runtime, 'modelId' | 'contextWindow' | 'placement'> &
    Partial<Pick<Runtime, 'effort'>>,
  /** The thread's own settings, when it has them (a bot's conversation). */
  own: {policy?: ApprovalPolicy; network?: NetworkAccess} = {},
): TurnRuntime {
  const model = settings.model(runtime.modelId);

  return {
    model: {
      id: runtime.modelId,
      name: model?.name ?? runtime.modelId,
      providerName: model?.providerName ?? '',
    },
    effort:
      runtime.effort !== undefined ? runtime.effort : (model?.effort ?? null),
    ...(runtime.contextWindow ? {contextWindow: runtime.contextWindow} : {}),
    policy: own.policy ?? settings.policy,
    network: own.network ?? settings.network,
    placement: runtime.placement,
    subagentModel: settings.subagentModel?.id ?? null,
    observerModel: settings.observerModel?.id ?? null,
    smallModel: settings.smallModel?.id ?? null,
    memoryWatch: settings.memoryWatch,
    messageWhileRunning: settings.messageWhileRunning,
    scriptRuntimeSelected: settings.selectedScriptRuntime,
  };
}

export {changedTurnRuntime, lastTurnRuntime} from '@n8n-werk/core';

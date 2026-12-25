import type {FlowCardState} from '@n8n-werk/protocol/host-api/flows';

import {host} from '@/lib/host';

/**
 * Sends the user's choice for a tracked card. The command is named after what they saw and what they chose, so pressing
 * the button again after a lost answer gets that answer instead of deciding twice.
 */
export async function moveTracked(
  flow: FlowCardState,
  move: {toStageId: string; back: boolean; reason?: string},
): Promise<void> {
  const {itemId, revision, request} = flow;
  const outcome = move.back ? 'send-back' : 'continue';
  const choice = request?.choices.find(
    c => c.outcome === outcome && c.to === move.toStageId,
  );

  const command = {
    itemId,
    expectedRevision: revision,
    ...(move.reason && {reason: move.reason}),
    commandId: `${itemId}:${revision}:${outcome}:${move.toStageId}`,
  };

  if (request && choice)
    await host.decideFlow({
      ...command,
      requestId: request.id,
      choiceId: choice.id,
    });
  else await host.moveFlowItem({...command, toStageId: move.toStageId});
}

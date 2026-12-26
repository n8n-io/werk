import type {FlowCardState} from '@n8n-werk/protocol/host-api/flows';

import {host} from '@/lib/host';

/** Agrees to a tracked card's open question, also when that finishes the work. */
export async function approveTracked(flow: FlowCardState): Promise<void> {
  const {itemId, revision, request} = flow;
  const choice = request?.choices.find(c => c.outcome === 'continue');
  if (!request || !choice) throw new Error('There is nothing to approve.');

  await host.decideFlow({
    itemId,
    requestId: request.id,
    expectedRevision: revision,
    choiceId: choice.id,
    // Named after what they saw and chose, so trying again after a lost answer gets that answer.
    commandId: `${itemId}:${revision}:${choice.id}`,
  });
}

/** Moves a tracked card, from the state the user had in front of them: the host refuses it if that's out of date. */
export async function moveTracked(
  {itemId, revision, request}: FlowCardState,
  {toStageId, reason}: {toStageId: string; reason?: string},
): Promise<void> {
  const back = request?.choices.find(
    c => c.outcome === 'send-back' && c.to === toStageId,
  );

  const command = {
    itemId,
    expectedRevision: revision,
    ...(reason && {reason}),
    commandId: `${itemId}:${revision}:move:${toStageId}`,
  };

  if (request && back)
    await host.decideFlow({
      ...command,
      requestId: request.id,
      choiceId: back.id,
    });
  else await host.moveFlowItem({...command, toStageId});
}

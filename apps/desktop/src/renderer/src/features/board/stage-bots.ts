import type {Bot} from '@n8n-werk/protocol/host-api/bots';
import {
  type TriggerEvent,
  triggerMatches,
} from '@n8n-werk/protocol/host-api/triggers';

type BoardEvent = Extract<TriggerEvent, {source: 'loop'}>['type'];

const BOARD_EVENTS: readonly BoardEvent[] = [
  'board.stage.entered',
  'board.stage.finished',
  'board.stage.left',
  'board.sent_back',
];

const listening = (
  bots: readonly Bot[],
  events: readonly BoardEvent[],
  workspace: string,
  stage: string,
) =>
  bots.filter(bot =>
    (bot.triggers ?? []).some(
      t =>
        t.enabled &&
        events.some(type =>
          triggerMatches(t.when, {
            source: 'loop',
            type,
            at: 0,
            fields: {stage, workspace},
            summary: '',
            details: [],
          }),
        ),
    ),
  );

/** Bots that do something when a task comes to, finishes or leaves a stage of this workspace's board. */
export const botsForStage = (
  bots: readonly Bot[],
  workspaceId: string,
  stageId: string,
): Bot[] => listening(bots, BOARD_EVENTS, workspaceId, stageId);

/** The bots a stage's work waits for: the ones the host asks to review it. */
export const reviewersOf = (
  bots: readonly Bot[],
  workspaceId: string,
  stageId: string,
): Bot[] => listening(bots, ['board.stage.finished'], workspaceId, stageId);

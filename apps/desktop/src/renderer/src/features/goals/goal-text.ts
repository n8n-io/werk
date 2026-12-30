import type {GoalPause, GoalUpdate} from '@n8n-werk/protocol';
import type {SessionInfo} from '@n8n-werk/protocol/host-api/types';

import {formatTokens} from '../../lib/model-format';

export type GoalView = NonNullable<SessionInfo['goal']>;

const PAUSED: Record<GoalPause, string> = {
  user: 'Paused by you',
  error: 'Paused because a turn failed',
  'context-full': 'Paused because the conversation is full',
  'step-limit': 'Paused because a turn reached its step limit',
  'no-progress': 'Paused because the agent stopped making progress',
  'check-failed': "Paused because the goal couldn't be checked",
  restart: 'Paused because n8n Werk restarted',
};

/** The pauses whose reason says more than the pause itself. */
const WITH_REASON = new Set<GoalPause>([
  'error',
  'no-progress',
  'check-failed',
]);

export function pausedText(by: GoalPause = 'user', reason?: string): string {
  return reason && WITH_REASON.has(by)
    ? `${PAUSED[by]}: ${reason}`
    : PAUSED[by];
}

function goalTime(ms: number): string {
  const seconds = Math.max(0, Math.round(ms / 1000));
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);

  return minutes < 60
    ? `${minutes}m`
    : `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}

export function goalStats(g: {
  turns: number;
  tokens: number;
  elapsedMs: number;
}): string {
  return `${g.turns} ${g.turns === 1 ? 'turn' : 'turns'} · ${goalTime(g.elapsedMs)} · ${g.tokens < 1_000 ? '<1K' : formatTokens(g.tokens)} tokens`;
}

export function goalStatus(goal: GoalView, waitingOnUser: boolean): string {
  if (goal.state === 'paused')
    return pausedText(goal.pausedBy, goal.lastReason);
  if (waitingOnUser) return 'Waiting for your answer';
  if (goal.checking) return 'Checking whether the goal is met…';
  if (goal.state === 'waiting')
    return 'Waiting for a background command to end';

  return goal.lastReason
    ? `Not met yet: ${goal.lastReason}`
    : 'Working on it. Checked after each turn.';
}

/** What the goal's line in the transcript says, and what it opens to. */
export function goalLine(u: GoalUpdate): {title: string; detail?: string} {
  switch (u.change) {
    case 'set':
      return {title: 'Goal set', detail: u.condition};
    case 'not-met':
      return {title: `Goal not met yet · ${u.reason ?? ''}`, detail: u.reason};
    case 'waiting':
      return {
        title: 'Goal waits for a background command',
        detail: u.reason,
      };
    case 'met':
      return {title: `Goal met · ${goalStats(u)}`, detail: u.reason};
    case 'impossible':
      return {title: `Goal can't be met · ${goalStats(u)}`, detail: u.reason};
    case 'paused':
      return {title: `Goal: ${pausedText(u.pausedBy)}`, detail: u.reason};
    case 'resumed':
      return {title: 'Goal resumed'};
    case 'cleared':
      return {title: 'Goal cleared'};
  }
}

/** What each check of this goal found, oldest first, from the transcript. */
export function goalChecks(
  items: readonly {kind: string; update?: GoalUpdate}[],
  goalId: string,
): GoalUpdate[] {
  return items.flatMap(i =>
    i.kind === 'goal' &&
    i.update?.goalId === goalId &&
    (i.update.change === 'not-met' || i.update.change === 'waiting')
      ? [i.update]
      : [],
  );
}

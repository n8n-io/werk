import type {ThreadSummary} from '@n8n-werk/protocol/host-api/types';

export interface CardStatus {
  label: string;
  tone: 'good' | 'warn' | 'bad' | 'quiet';
  /** Something is going on right now. */
  live?: boolean;
}

/** Whether a task can't go on without the user: at a gate, or with its agent or a reviewer stopped on a question. */
export const needsUser = ({board, status}: ThreadSummary): boolean =>
  board?.status === 'waiting' ||
  status === 'waiting' ||
  board?.flow?.now?.state === 'needs-you';

/** Whether nothing happens on a task until someone does something about it. */
export const isStuck = ({board}: ThreadSummary): boolean =>
  board?.flow?.now?.state === 'stopped';

/** Whether a task counts as needing the user in the board's own count. */
export const wantsAttention = (card: ThreadSummary): boolean =>
  needsUser(card) ||
  isStuck(card) ||
  // Only a card nothing tracks: a tracked one is being worked on again.
  (card.board?.status === 'sent-back' && !card.board.flow);

const NOW: Record<
  'working' | 'reviewing' | 'waiting' | 'yours' | 'paused' | 'stopped',
  CardStatus
> = {
  working: {label: 'Working', tone: 'good', live: true},
  reviewing: {label: 'In review', tone: 'good', live: true},
  waiting: {label: 'Waiting', tone: 'quiet'},
  yours: {label: 'You’re on it', tone: 'quiet'},
  paused: {label: 'Paused', tone: 'quiet'},
  stopped: {label: 'Stopped', tone: 'bad'},
};

/** What a task is doing, in a word or two. Never says it's busy when nothing is going on. */
export function cardStatus(card: ThreadSummary): CardStatus {
  const {board} = card;
  if (board?.status === 'done') return {label: 'Done', tone: 'good'};
  if (needsUser(card)) return {label: 'Waiting for you', tone: 'warn'};
  const now = board?.flow?.now?.state;
  if (now && now !== 'needs-you') return NOW[now];
  if (board?.status === 'sent-back') return {label: 'Sent back', tone: 'bad'};
  if (card.status === 'running') return NOW.working;

  // The board doesn't track this one, so all there is to go by is how its last turn ended.
  if (
    card.failed ||
    card.interrupted ||
    (card.lastTurnStatus && card.lastTurnStatus !== 'completed')
  )
    return NOW.stopped;

  return {label: 'In stage', tone: 'quiet'};
}

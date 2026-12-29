import assert from 'node:assert/strict';
import {describe, it} from 'node:test';

import type {FlowStanding} from '@n8n-werk/protocol/host-api/flows';
import type {ThreadSummary} from '@n8n-werk/protocol/host-api/types';

import {
  cardStatus,
  needsUser,
  wantsAttention,
} from '../src/renderer/src/features/board/card-status.ts';

const card = (
  now?: FlowStanding,
  rest: Partial<ThreadSummary> = {},
  status: 'working' | 'waiting' | 'sent-back' | 'done' = 'working',
) =>
  ({
    status: 'idle',
    board: {
      stageId: 'build',
      status,
      updatedAt: 1,
      ...(now && {flow: {itemId: 'i', revision: 1, attempt: 1, now}}),
    },
    ...rest,
  }) as ThreadSummary;

describe('what a card says it is doing', () => {
  it('never looks busy when nothing is going on', () => {
    const said = (
      ['working', 'reviewing', 'waiting', 'paused', 'stopped'] as const
    ).map(state => cardStatus(card({state})));

    assert.deepEqual(
      said.map(s => [s.label, Boolean(s.live)]),
      [
        ['Working', true],
        ['In review', true],
        ['Waiting', false],
        ['Paused', false],
        ['Stopped', false],
      ],
    );
  });

  it('needs the user when a reviewer has a question, not only its own agent', () => {
    assert.ok(needsUser(card({state: 'needs-you', threadId: 'bot'})));
    assert.equal(
      cardStatus(card({state: 'needs-you'})).label,
      'Waiting for you',
    );
  });

  it('needs the user at a gate or a question, not while the agent works', () => {
    assert.ok(needsUser(card(undefined, {}, 'waiting')));
    assert.ok(needsUser(card(undefined, {status: 'waiting'})));
    assert.equal(needsUser(card(undefined, {status: 'running'})), false);
    assert.equal(needsUser(card(undefined, {}, 'sent-back')), false);
  });

  it('counts a stopped card as needing attention, but not one that is worked on after it was sent back', () => {
    assert.ok(wantsAttention(card({state: 'stopped'})));
    const again = card({state: 'working'}, {}, 'sent-back');
    assert.equal(wantsAttention(again), false);
    assert.equal(cardStatus(again).label, 'Working');
  });

  it('goes by the last turn for a card nothing tracks', () => {
    const label = (rest: Partial<ThreadSummary>) =>
      cardStatus(card(undefined, rest)).label;

    assert.equal(label({status: 'running'}), 'Working');
    assert.equal(label({lastTurnStatus: 'failed'}), 'Stopped');
    assert.equal(label({interrupted: true}), 'Stopped');
    assert.equal(label({lastTurnStatus: 'completed'}), 'In stage');
    assert.equal(
      cardStatus(card(undefined, {}, 'sent-back')).label,
      'Sent back',
    );
  });
});

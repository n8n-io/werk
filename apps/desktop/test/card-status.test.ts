import assert from 'node:assert/strict';
import {describe, it} from 'node:test';

import type {FlowStanding} from '@n8n-werk/protocol/host-api/flows';
import type {ThreadSummary} from '@n8n-werk/protocol/host-api/types';

import {
  cardStatus,
  needsUser,
  routeOf,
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
      [
        'working',
        'checking',
        'reviewing',
        'waiting',
        'paused',
        'stopped',
      ] as const
    ).map(state => cardStatus(card({state})));

    assert.deepEqual(
      said.map(s => [s.label, Boolean(s.live)]),
      [
        ['Working', true],
        ['Running checks', true],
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

describe('where a task goes next', () => {
  const stage = (id: string, gate: 'auto' | 'you' = 'auto') => ({
    id,
    name: id.toUpperCase(),
    gate,
  });

  const flow = {itemId: 'i', revision: 1, attempt: 1};

  it('keeps a stage that was taken off the board since on its route', () => {
    const route = {
      next: {id: 'b', name: 'B'},
      gated: true,
    };

    const {next, gated} = routeOf({...flow, route}, 'a', [
      stage('a'),
      stage('c'),
    ]);

    assert.deepEqual(next, {id: 'b', name: 'B'});
    assert.ok(gated);
  });

  it("uses the board's names of today", () => {
    const route = {next: {id: 'b', name: 'Old'}, gated: false};
    const {next} = routeOf({...flow, route}, 'a', [stage('a'), stage('b')]);
    assert.equal(next!.name, 'B');
  });

  it('goes by the board for a task nothing tracks', () => {
    const at = routeOf(undefined, 'b', [
      stage('a'),
      stage('b', 'you'),
      stage('c'),
    ]);

    assert.deepEqual(at, {
      name: 'B',
      next: {id: 'c', name: 'C'},
      back: {id: 'a', name: 'A'},
      gated: true,
    });
  });
});

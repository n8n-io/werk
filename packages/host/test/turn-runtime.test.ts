import assert from 'node:assert/strict';
import {test} from 'node:test';

import type {CoreEvent, TurnRuntime} from '@n8n-werk/protocol';

import {
  changedTurnRuntime,
  lastTurnRuntime,
} from '../src/threads/turn-runtime.ts';

const stamp: TurnRuntime = {
  model: {id: 'anthropic/claude', name: 'Claude', providerName: 'Anthropic'},
  effort: 'high',
  contextWindow: 200_000,
  policy: 'auto',
  network: 'full',
  placement: 'local',
  subagentModel: null,
  observerModel: null,
  smallModel: null,
  memoryWatch: 'on',
  messageWhileRunning: 'steer',
};

let seq = 0;
const started = (runtime?: TurnRuntime) =>
  ({
    type: 'turn.started',
    sessionId: 't',
    seq: seq++,
    text: 'hi',
    ...(runtime && {runtime}),
  }) as CoreEvent;

test('the first turn of a thread is stamped', () => {
  assert.deepEqual(changedTurnRuntime(stamp, []), stamp);
  // Threads saved before stamps existed get one at their next turn.
  assert.deepEqual(changedTurnRuntime(stamp, [started()]), stamp);
});

test('a turn is stamped only when something changed since the last stamp', () => {
  const events = [started(stamp), started()];
  assert.equal(changedTurnRuntime({...stamp}, events), undefined);

  const reordered = Object.fromEntries(
    Object.entries(stamp).reverse(),
  ) as TurnRuntime;

  assert.equal(changedTurnRuntime(reordered, events), undefined);

  const yolo = {...stamp, policy: 'yolo'} as const;
  assert.deepEqual(changedTurnRuntime(yolo, events), yolo);
});

test('the last stamp is the latest recorded one', () => {
  const low = {...stamp, effort: 'low'};
  assert.deepEqual(
    lastTurnRuntime([started(stamp), started(low), started()]),
    low,
  );

  assert.equal(lastTurnRuntime([started()]), undefined);
});

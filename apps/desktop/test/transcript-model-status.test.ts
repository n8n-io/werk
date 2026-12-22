import assert from 'node:assert/strict';
import {test} from 'node:test';

import type {CoreEvent} from '@n8n-werk/protocol';

import {
  emptyTranscript,
  reduce,
} from '../src/renderer/src/features/transcript/transcript-reducer.ts';

let seq = 0;
const ev = (e: object) => ({sessionId: 't1', seq: seq++, ...e}) as CoreEvent;
const usage = {inputTokens: 1, outputTokens: 1};

test('model.status tracks waiting and retrying, and clears once output or turn end arrives', () => {
  let t = reduce(emptyTranscript, {
    type: 'event',
    event: ev({type: 'turn.started', text: 'hi', at: 1000}),
  });

  assert.equal(t.modelStatus, undefined);

  t = reduce(t, {
    type: 'event',
    event: ev({
      type: 'model.status',
      phase: 'waiting',
      attempt: 1,
      maxAttempts: 3,
      at: 1005,
    }),
  });

  assert.deepEqual(t.modelStatus, {
    phase: 'waiting',
    attempt: 1,
    maxAttempts: 3,
    at: 1005,
  });

  t = reduce(t, {
    type: 'event',
    event: ev({
      type: 'model.status',
      phase: 'retrying',
      attempt: 2,
      maxAttempts: 3,
      reason: '503 overloaded',
      delayMs: 2000,
      at: 2000,
    }),
  });

  assert.equal(t.modelStatus?.phase, 'retrying');
  assert.equal(t.modelStatus?.attempt, 2);
  assert.equal(t.modelStatus?.reason, '503 overloaded');
  assert.equal(t.modelStatus?.delayMs, 2000);

  // First token clears the wait/retry indicator.
  t = reduce(t, {
    type: 'event',
    event: ev({type: 'assistant.delta', text: 'Hello'}),
  });

  assert.equal(t.modelStatus, undefined);

  // Turn end also clears it if no output arrived.
  t = reduce(t, {
    type: 'event',
    event: ev({
      type: 'model.status',
      phase: 'waiting',
      attempt: 1,
      maxAttempts: 3,
      at: 3000,
    }),
  });

  assert.notEqual(t.modelStatus, undefined);

  t = reduce(t, {
    type: 'event',
    event: ev({
      type: 'turn.finished',
      status: 'failed',
      error: 'timeout',
      usage,
      durationMs: 90000,
    }),
  });

  assert.equal(t.modelStatus, undefined);
});

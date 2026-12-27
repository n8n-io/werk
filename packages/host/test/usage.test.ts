import assert from 'node:assert/strict';
import {test} from 'node:test';

import type {CoreEvent} from '@n8n-werk/protocol';

import {dayKey, threadUsage} from '../src/usage.ts';

const base = {sessionId: 't1'};
let seq = 0;
const started = (at?: number) =>
  ({
    ...base,
    seq: seq++,
    type: 'turn.started',
    text: 'hi',
    ...(at === undefined ? {} : {at}),
  }) as CoreEvent;

const call = (input: number, output: number, cacheRead = 0) =>
  ({
    ...base,
    seq: seq++,
    type: 'context.updated',
    contextTokens: input + output,
    step: {
      inputTokens: input,
      outputTokens: output,
      cacheReadTokens: cacheRead,
      cacheWriteTokens: 0,
    },
  }) as CoreEvent;

const day1 = new Date(2025, 5, 1, 23, 50).getTime();
const day2 = new Date(2025, 5, 2, 9, 0).getTime();
const meta = {
  id: 't1',
  workspaceId: 'p1',
  createdAt: day1 - 1000,
  updatedAt: day2,
};

test('calls are summed per day of the turn they belong to', () => {
  const entries = threadUsage(meta, [
    started(day1),
    call(100, 10),
    call(200, 20, 50),
    started(day2),
    call(300, 30),
  ]);

  assert.deepEqual(
    entries.map(e => [
      e.day,
      e.calls,
      e.usage.inputTokens,
      e.usage.outputTokens,
      e.usage.cacheReadTokens,
    ]),
    [
      [dayKey(day1), 2, 300, 30, 50],
      [dayKey(day2), 1, 300, 30, 0],
    ],
  );

  assert.ok(
    entries.every(
      e => e.threadId === 't1' && e.workspaceId === 'p1' && !e.approximate,
    ),
  );
});

test('turns saved before start times were recorded are dated from the thread and marked approximate', () => {
  const entries = threadUsage(meta, [
    started(),
    call(100, 10),
    started(),
    call(100, 10),
  ]);

  assert.deepEqual(
    entries.map(e => [e.day, e.calls, e.approximate]),
    [
      [dayKey(meta.createdAt), 1, true],
      [dayKey(meta.updatedAt), 1, true],
    ],
  );
});

test("observational memory's calls are kept apart, by the model they ran on", () => {
  const observed = (input: number, model?: string) =>
    ({
      ...base,
      seq: seq++,
      type: 'memory.updated',
      phase: 'observed',
      step: {
        inputTokens: input,
        outputTokens: 5,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
      },
      ...(model && {model}),
    }) as CoreEvent;

  const observing = {
    ...base,
    seq: seq++,
    type: 'memory.updated',
    phase: 'observing',
  } as CoreEvent;

  const entries = threadUsage(meta, [
    started(day1),
    call(100, 10),
    observing,
    observed(1000, 'anthropic/claude-haiku-4-5'),
    observed(500, 'anthropic/claude-haiku-4-5'),
    observed(200),
  ]);

  assert.deepEqual(
    entries.map(e => [
      e.memory ?? false,
      e.model,
      e.calls,
      e.usage.inputTokens,
    ]),
    [
      [false, undefined, 1, 100],
      [true, 'anthropic/claude-haiku-4-5', 2, 1500],
      [true, undefined, 1, 200],
    ],
  );
});

test('turns without recorded usage add nothing', () => {
  const noStep = {
    ...base,
    seq: seq++,
    type: 'context.updated',
    contextTokens: 5,
  } as CoreEvent;

  assert.deepEqual(threadUsage(meta, [started(day1), noStep]), []);
});

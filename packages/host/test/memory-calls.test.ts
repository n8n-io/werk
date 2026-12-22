import assert from 'node:assert/strict';
import {mkdtempSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';

import {type MemoryCall, type MemoryModel, trackedCall} from '@n8n-werk/core';

import {MemoryCallLog} from '../src/memory-watch/call-log.ts';

test('every memory model call is recorded, finished or failed, and survives a restart', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'memory-calls-'));
  const log = await MemoryCallLog.open(dir);
  const seen: MemoryCall[] = [];
  const model = log.tracking({
    id: 'anthropic/claude-haiku-4-5',
    model: 'x',
    onCall: (c: MemoryCall) => seen.push(c),
  } as unknown as MemoryModel);

  await trackedCall(model, 'classify', async () => ({
    totalUsage: {inputTokens: 1200, outputTokens: 80},
  }));

  await assert.rejects(
    trackedCall(model, 'observer', async () => {
      throw new Error('overloaded');
    }),
  );

  await log.flush();
  const calls = await (await MemoryCallLog.open(dir)).calls();
  assert.deepEqual(
    calls.map(c => [
      c.kind,
      c.model,
      c.ok,
      c.inputTokens,
      c.outputTokens,
      c.error,
    ]),
    [
      ['classify', 'anthropic/claude-haiku-4-5', true, 1200, 80, undefined],
      ['observer', 'anthropic/claude-haiku-4-5', false, 0, 0, 'overloaded'],
    ],
  );

  // A recorder the model already had still hears of every call.
  assert.equal(seen.length, 2);
});

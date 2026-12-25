import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';

import type {ThreadRuns} from '../src/data/runs/thread-runs.ts';
import type {JournalEntry} from '../src/threads/thread-recovery.ts';

/** Runs a thread by hand, as a host with this id would. */
export async function runBy(
  {hostId, runs}: {hostId: string; runs: ThreadRuns},
  threadId: string,
  place = hostId,
) {
  const owner = `${hostId}/test/${randomUUID()}`;
  await runs.put(threadId, {messageId: randomUUID(), body: null}, place);
  const taken = await runs.take(threadId, owner, place);
  assert.ok(taken, 'the thread can be taken');
  let {seq} = taken;
  let took = taken.inbox.map(i => i.messageId);

  const append = async (step: object) => {
    const result = await runs.append(threadId, owner, seq++, {...step, took});
    took = [];

    return result;
  };

  assert.equal(await append({}), 'saved');

  return {
    owner,
    journal: async (entry: JournalEntry) =>
      assert.equal(await append({journal: entry}), 'saved'),
    finish: async () => assert.equal(await append({finish: true}), 'saved'),
  };
}

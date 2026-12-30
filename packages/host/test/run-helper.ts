import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';

import type {LogEntry} from '../src/data/runs/log-entry.ts';
import type {ThreadRuns} from '../src/data/runs/thread-runs.ts';

/** Runs a thread by hand, as a host with this id would. */
export async function runBy(
  {hostId, runs}: {hostId: string; runs: ThreadRuns},
  threadId: string,
  place = hostId,
) {
  const owner = `${hostId}/test/${randomUUID()}`;
  const messageId = randomUUID();
  await runs.put(threadId, {messageId, body: null}, place);
  const taken = await runs.take(threadId, owner, place);
  assert.ok(taken, 'the thread can be taken');
  let {seq} = taken;

  const append = async (entry: LogEntry, release?: 'finish' | 'wait') => {
    const step = {entries: [entry], ...(release && {release})};
    assert.equal(await runs.append(threadId, owner, seq++, step), 'saved');
  };

  await append({kind: 'message', messageId});

  return {
    owner,
    journal: (entry: Omit<LogEntry, 'kind'>) =>
      append({kind: 'reply', ...entry}),
    finish: () => append({kind: 'end'}, 'finish'),
    wait: () => append({kind: 'question'}, 'wait'),
  };
}

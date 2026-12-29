import assert from 'node:assert/strict';
import {test} from 'node:test';

import type {CoreEvent} from '@n8n-werk/protocol';

import {earlierEventsPage} from '../src/views/workspace.ts';

function makeTurns(count: number, deltasPerTurn: number): CoreEvent[] {
  const out: CoreEvent[] = [];
  let seq = 0;

  for (let t = 0; t < count; t++) {
    out.push({
      sessionId: 'th-1',
      seq: seq++,
      type: 'turn.started',
      text: `turn ${t}`,
      at: 1000 + t,
    } as CoreEvent);

    for (let d = 0; d < deltasPerTurn; d++) {
      out.push({
        sessionId: 'th-1',
        seq: seq++,
        type: 'assistant.delta',
        text: `d${d}`,
      } as CoreEvent);
    }

    out.push({
      sessionId: 'th-1',
      seq: seq++,
      type: 'turn.finished',
      status: 'completed',
      usage: {inputTokens: 1, outputTokens: 1},
      steps: [],
    } as CoreEvent);
  }

  return out;
}

test('earlierEventsPage aligns pages to turn.started and counts omittedFinishedTurns accurately', () => {
  // 5 turns × 10 events each = 50 events (seqs 0..49)
  const all = makeTurns(5, 8);

  // Tail starts at turn 3 (seq 30); asking for 15 events before seq 30 should snap to turn 1 (seq 10)
  // leaving 1 omitted finished turn (turn 0).
  const page1 = earlierEventsPage(all, 30, 15);
  assert.equal(page1.hasMore, true);
  assert.equal(page1.earliestSeq, 10);
  assert.equal(page1.omittedFinishedTurns, 1);
  assert.equal(page1.events[0]!.type, 'turn.started');
  assert.equal(page1.events.at(-1)!.seq, 29);

  // Next page before seq 10 loads turn 0 (seqs 0..9) with 0 omitted finished turns.
  const page2 = earlierEventsPage(all, 10, 15);
  assert.equal(page2.hasMore, false);
  assert.equal(page2.earliestSeq, 0);
  assert.equal(page2.omittedFinishedTurns, 0);
  assert.equal(page2.events.length, 3); // 8 consecutive assistant.delta events compact into 1
  assert.equal(page2.events[0]!.seq, 0);
  assert.equal(page2.events.at(-1)!.seq, 9);

  // Asking before seq 0 returns an empty page with 0 omitted turns.
  const empty = earlierEventsPage(all, 0, 15);
  assert.deepEqual(empty, {
    events: [],
    hasMore: false,
    earliestSeq: null,
    totalCount: 50,
    omittedFinishedTurns: 0,
  });
});

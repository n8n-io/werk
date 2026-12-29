import assert from 'node:assert/strict';
import {test} from 'node:test';

import type {CoreEvent} from '@n8n-werk/protocol';

import {
  emptyTranscript,
  reduce,
} from '../src/renderer/src/features/transcript/transcript-reducer.ts';
import {
  didPrepend,
  type PrependSnapshot,
} from '../src/renderer/src/features/transcript/use-transcript-scroll.ts';

let seq = 0;
const ev = (e: object) => ({sessionId: 't1', seq: seq++, ...e}) as CoreEvent;

test('didPrepend returns false when pending is null or for another thread', () => {
  const snap: PrependSnapshot = {
    threadId: 't1',
    prevCount: 2,
    prevItemCount: 4,
    prevFirstItemId: 'item-1',
    prevHeight: 1000,
  };

  assert.equal(didPrepend(null, 't1', 6, 'item-0'), false);
  assert.equal(didPrepend(snap, 't2', 6, 'item-0'), false);
});

test('didPrepend detects earlier events prepended into the same leading turn', () => {
  // Tail only has the end of a huge turn (tool call + assistant reply, no turn.started).
  const tail = reduce(emptyTranscript, {
    type: 'load',
    events: [
      ev({type: 'tool.started', callId: 'c2', tool: 'read_file', input: {}}),
      ev({type: 'tool.finished', callId: 'c2', output: 'ok'}),
      ev({type: 'assistant.message', text: 'done'}),
    ],
  });

  const snap: PrependSnapshot = {
    threadId: 't1',
    prevCount: 1,
    prevItemCount: tail.items.length,
    prevFirstItemId: tail.items[0]?.id,
    prevHeight: 1200,
  };

  // Prepend earlier events from that same turn (turn.started + earlier tool call).
  const combined = reduce(tail, {
    type: 'prepend',
    events: [
      ev({type: 'turn.started', text: 'huge turn'}),
      ev({type: 'tool.started', callId: 'c1', tool: 'read_file', input: {}}),
      ev({type: 'tool.finished', callId: 'c1', output: 'ok'}),
    ],
  });

  assert.equal(
    didPrepend(snap, 't1', combined.items.length, combined.items[0]?.id),
    true,
  );
});

test('didPrepend ignores items appended at the end while an earlier-page fetch is in flight', () => {
  const tail = reduce(emptyTranscript, {
    type: 'load',
    events: [
      ev({type: 'turn.started', text: 'first'}),
      ev({type: 'assistant.message', text: 'reply 1'}),
    ],
  });

  const snap: PrependSnapshot = {
    threadId: 't1',
    prevCount: 1,
    prevItemCount: tail.items.length,
    prevFirstItemId: tail.items[0]?.id,
    prevHeight: 800,
  };

  // A new turn arrives at the end while loadEarlierEvents is still pending.
  const appended = reduce(tail, {
    type: 'events',
    events: [
      ev({type: 'turn.started', text: 'second'}),
      ev({type: 'assistant.message', text: 'reply 2'}),
    ],
  });

  assert.equal(
    didPrepend(snap, 't1', appended.items.length, appended.items[0]?.id),
    false,
  );
});

test('didPrepend handles empty pages and initially empty transcripts', () => {
  const emptySnap: PrependSnapshot = {
    threadId: 't1',
    prevCount: 0,
    prevItemCount: 0,
    prevFirstItemId: undefined,
    prevHeight: 0,
  };

  assert.equal(didPrepend(emptySnap, 't1', 0, undefined), false);
  assert.equal(didPrepend(emptySnap, 't1', 2, 'item-1'), true);
});

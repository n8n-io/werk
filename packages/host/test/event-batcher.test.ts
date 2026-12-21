import assert from 'node:assert/strict';
import {test} from 'node:test';

import type {CoreEvent} from '@n8n-werk/protocol';

import {HostEvents, subscribeBatched} from '../src/index.ts';

const delta = (sessionId: string, seq: number) =>
  ({sessionId, seq, type: 'assistant.delta', text: 'x'}) as CoreEvent;

const started = (sessionId: string, seq: number) =>
  ({sessionId, seq, type: 'turn.started', text: 'go'}) as CoreEvent;

function client() {
  const got: unknown[] = [];

  return {
    got,
    events: (batch: CoreEvent[]) => got.push(batch.map(e => e.seq)),
    push: (name: string) => got.push(name),
  };
}

test('streamed events of the open thread go out together, within a frame', async () => {
  const events = new HostEvents();
  const c = client();
  subscribeBatched(events, c, () => 'a');

  events.push('event', delta('a', 1));
  events.push('event', delta('a', 2));
  assert.deepEqual(c.got, []);
  await new Promise(r => setTimeout(r, 40));
  assert.deepEqual(c.got, [[1, 2]]);
});

test("other threads' streamed events are dropped; their other events wait for the frame", async () => {
  const events = new HostEvents();
  const c = client();
  subscribeBatched(events, c, () => 'a');

  events.push('event', delta('b', 1));
  events.push('event', started('b', 2));
  assert.deepEqual(c.got, []);
  await new Promise(r => setTimeout(r, 40));
  assert.deepEqual(c.got, [[2]]);
});

test('a non-streamed event of the open thread, or another push, flushes what waits first', () => {
  const events = new HostEvents();
  const c = client();
  subscribeBatched(events, c, () => 'a');

  events.push('event', delta('a', 1));
  events.push('event', started('a', 2));
  events.push('event', delta('a', 3));
  events.push('workspaceChanged', null as never);
  // A shell's output doesn't cut the frame short.
  events.push('event', delta('a', 4));
  events.push('terminalData', {id: 't', data: 'x', end: false} as never);

  assert.deepEqual(c.got, [[1, 2], [3], 'workspaceChanged', 'terminalData']);
});

test('unsubscribing drops what was waiting', async () => {
  const events = new HostEvents();
  const c = client();
  const stop = subscribeBatched(events, c, () => 'a');

  events.push('event', delta('a', 1));
  stop();
  events.push('event', delta('a', 2));
  await new Promise(r => setTimeout(r, 40));
  assert.deepEqual(c.got, []);
});

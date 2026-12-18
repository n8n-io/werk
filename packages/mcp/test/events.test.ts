import assert from 'node:assert/strict';
import {test} from 'node:test';

import {
  SUBSCRIPTION_ID_META_KEY,
  type StreamableHTTPClientTransport,
} from '@modelcontextprotocol/client';
import {
  EVENTS_ACTIVE_NOTIFICATION,
  EVENTS_STREAM_METHOD,
} from '@modelcontextprotocol/client/ext/events';

import {eventExtension} from '../src/events.ts';

test('eventExtension chains prevOnMessage, catches throwing listeners, and ignores truncated', async () => {
  const forwarded: unknown[] = [];
  const sent: unknown[] = [];

  const transport = {
    send: async (message: unknown) => {
      sent.push(message);
    },
    onmessage: (message: unknown) => {
      forwarded.push(message);
    },
  } as unknown as StreamableHTTPClientTransport;

  const seen: Array<{name: string; args: unknown}> = [];
  const listeners = new Set<(name: string, args: unknown) => void>([
    () => {
      throw new Error('listener boom');
    },
    (name, args) => {
      seen.push({name, args});
    },
  ]);

  eventExtension(transport, listeners);

  const ac = new AbortController();
  await transport.send(
    {
      jsonrpc: '2.0',
      id: 42,
      method: EVENTS_STREAM_METHOD,
      params: {name: 'conveyor.run', arguments: {runId: 123}},
    },
    {requestSignal: ac.signal},
  );

  assert.equal(sent.length, 1);

  const activeMsg = {
    jsonrpc: '2.0' as const,
    method: EVENTS_ACTIVE_NOTIFICATION,
    params: {_meta: {[SUBSCRIPTION_ID_META_KEY]: 42}},
  };

  transport.onmessage?.(activeMsg);

  assert.deepEqual(seen, [{name: 'conveyor.run', args: {runId: 123}}]);
  assert.equal(forwarded.length, 1);

  // Truncated active notification does not trigger listeners, still forwards to prevOnMessage.
  transport.onmessage?.({
    jsonrpc: '2.0' as const,
    method: EVENTS_ACTIVE_NOTIFICATION,
    params: {truncated: true, _meta: {[SUBSCRIPTION_ID_META_KEY]: 42}},
  });

  assert.equal(seen.length, 1);
  assert.equal(forwarded.length, 2);

  // After abort, stream entry is cleaned up and no longer fires listeners.
  ac.abort();
  transport.onmessage?.(activeMsg);
  assert.equal(seen.length, 1);
  assert.equal(forwarded.length, 3);
});

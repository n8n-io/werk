import assert from 'node:assert/strict';
import {describe, it} from 'node:test';

import {
  callRemoteHost,
  HttpHostTransport,
} from '../src/host-api/http-transport.ts';
import {
  API_VERSION_HEADER,
  encodeWire,
  HOST_API_VERSION,
  OUTDATED_CLIENT_MESSAGE,
} from '../src/host-api/wire.ts';

describe('callRemoteHost', () => {
  it('unwraps {ok: true, value} and decodes wire bytes', async () => {
    let seenUrl = '';
    let seenHeaders: Record<string, string> = {};
    let seenBody: unknown;

    const result = await callRemoteHost<{bytes: Uint8Array; count: number}>(
      {
        base: 'https://cloud.test',
        token: 'tok-1',
        fetch: async (url, init) => {
          seenUrl = String(url);
          seenHeaders = (init?.headers ?? {}) as Record<string, string>;
          seenBody = JSON.parse(String(init?.body));

          return new Response(
            JSON.stringify({
              ok: true,
              value: encodeWire({
                bytes: new Uint8Array([1, 2, 3]),
                count: 42,
              }),
            }),
            {status: 200, headers: {'content-type': 'application/json'}},
          );
        },
      },
      'getAppState',
      ['arg1', undefined, undefined],
    );

    assert.equal(seenUrl, 'https://cloud.test/api/call');
    assert.equal(seenHeaders.authorization, 'Bearer tok-1');
    assert.equal(seenHeaders[API_VERSION_HEADER], String(HOST_API_VERSION));
    assert.deepEqual(seenBody, {name: 'getAppState', args: ['arg1']});
    assert.equal(result.count, 42);
    assert.deepEqual(Array.from(result.bytes), [1, 2, 3]);
  });

  it('throws on HTTP 200 {ok: false, error}', async () => {
    await assert.rejects(
      () =>
        callRemoteHost(
          {
            base: 'https://cloud.test',
            token: 'tok-1',
            fetch: async () =>
              new Response(
                JSON.stringify({ok: false, error: 'Bad settings payload'}),
                {status: 200, headers: {'content-type': 'application/json'}},
              ),
          },
          'updateSettings',
          [{gitToken: 'x'}],
        ),
      /Bad settings payload/,
    );
  });

  it('handles 401 and 426 callbacks', async () => {
    let unauthorized = 0;
    let outdatedMsg = '';

    await assert.rejects(
      () =>
        callRemoteHost(
          {
            base: 'https://cloud.test',
            token: 'tok-1',
            fetch: async () => new Response('', {status: 401}),
          },
          'getAppState',
          [],
          {onUnauthorized: () => unauthorized++},
        ),
      /session expired/i,
    );

    assert.equal(unauthorized, 1);

    await assert.rejects(
      () =>
        callRemoteHost(
          {
            base: 'https://cloud.test',
            token: 'tok-1',
            fetch: async () => new Response('', {status: 426}),
          },
          'getAppState',
          [],
          {onOutdated: msg => (outdatedMsg = msg)},
        ),
      new RegExp(
        OUTDATED_CLIENT_MESSAGE.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'),
      ),
    );

    assert.equal(outdatedMsg, OUTDATED_CLIENT_MESSAGE);
  });
});

describe('HttpHostTransport SSE', () => {
  it('streams pushes, unwraps event batches, and fires onReconnect after drop', async () => {
    const pushes: Array<{name: string; payload: unknown}> = [];
    let reconnects = 0;
    let attempt = 0;

    const encoder = new TextEncoder();

    const transport = new HttpHostTransport({
      base: 'https://cloud.test',
      token: 'tok-1',
      initialRetryMs: 10,
      maxRetryMs: 20,
      stallMs: 5_000,
      onReconnect: () => {
        reconnects++;
      },
      fetch: async () => {
        attempt++;
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            if (attempt === 1) {
              controller.enqueue(
                encoder.encode(
                  `data: ${JSON.stringify({name: 'event', payload: [{type: 'a'}, {type: 'b'}]})}\n\n`,
                ),
              );

              controller.close();
            } else {
              controller.enqueue(
                encoder.encode(
                  `data: ${JSON.stringify({name: 'botsChanged', payload: null})}\n\n`,
                ),
              );

              // Stop after receiving the second push.
              setTimeout(() => transport.stop(), 10);
            }
          },
        });

        return new Response(stream, {status: 200});
      },
    });

    transport.startEvents((name, payload) => pushes.push({name, payload}));

    await new Promise(resolve => setTimeout(resolve, 120));
    transport.stop();

    assert.equal(reconnects, 1);
    assert.deepEqual(pushes, [
      {name: 'event', payload: {type: 'a'}},
      {name: 'event', payload: {type: 'b'}},
      {name: 'botsChanged', payload: null},
    ]);
  });
});

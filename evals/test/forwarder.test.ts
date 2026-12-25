import assert from 'node:assert/strict';
import {test} from 'node:test';

import {requestedModel, startForwarder} from '../src/forwarder.ts';

interface Seen {
  url: string;
  headers: Headers;
}

async function withForwarder(
  fn: (
    url: string,
    seen: Seen[],
    stopModel: (m: string, r: string) => void,
  ) => Promise<void>,
) {
  const seen: Seen[] = [];
  const forwarder = await startForwarder({
    upstream: 'https://bifrost.test/',
    key: 'real-key',
    models: ['anthropic/claude-sonnet-5-5'],
    upstreamFetch: async (input, init) => {
      seen.push({url: String(input), headers: new Headers(init?.headers)});

      return new Response('data: ok\n\n', {
        status: 200,
        headers: {'content-type': 'text/event-stream'},
      });
    },
  });

  forwarder.register('attempt-1', 'run-token');

  try {
    await fn(`http://127.0.0.1:${forwarder.port}`, seen, forwarder.stopModel);
  } finally {
    await forwarder.close();
  }
}

const call = (
  url: string,
  headers: Record<string, string>,
  model = 'anthropic/claude-sonnet-5-5',
) =>
  fetch(url + '/anthropic/v1/messages', {
    method: 'POST',
    headers: {'content-type': 'application/json', ...headers},
    body: JSON.stringify({model, stream: true}),
  });

test('swaps the run token for the real key and forwards the path', async () => {
  await withForwarder(async (url, seen) => {
    const res = await call(url, {
      'x-api-key': 'run-token',
      'x-bf-vk': 'run-token',
    });

    assert.equal(res.status, 200);
    assert.equal(await res.text(), 'data: ok\n\n');
    assert.equal(seen[0]?.url, 'https://bifrost.test/anthropic/v1/messages');
    assert.equal(seen[0]?.headers.get('x-api-key'), 'real-key');
    assert.equal(seen[0]?.headers.get('x-bf-vk'), 'real-key');
  });
});

test('refuses requests without the token, and models not under test', async () => {
  await withForwarder(async (url, seen) => {
    assert.equal((await call(url, {authorization: 'Bearer nope'})).status, 401);
    assert.equal(
      (
        await call(
          url,
          {authorization: 'Bearer run-token'},
          'anthropic/claude-opus-5-5',
        )
      ).status,
      403,
    );

    assert.equal(seen.length, 0);
  });
});

test("stops a model once it's told to", async () => {
  await withForwarder(async (url, seen, stopModel) => {
    stopModel('anthropic/claude-sonnet-5-5', 'Budget spent.');
    const res = await call(url, {'x-bf-vk': 'run-token'});
    assert.equal(res.status, 429);
    assert.match(await res.text(), /Budget spent/);
    assert.equal(seen.length, 0);
  });
});

test('reads the model from the body, or from a Gemini path', () => {
  assert.equal(
    requestedModel(
      '/openai/v1/responses',
      Buffer.from('{"model":"openai/gpt-6.2-sol"}'),
    ),
    'openai/gpt-6.2-sol',
  );

  assert.equal(
    requestedModel(
      '/genai/v1beta/models/vertex%2Fgemini-4:streamGenerateContent',
      Buffer.alloc(0),
    ),
    'vertex/gemini-4',
  );

  assert.equal(requestedModel('/x', Buffer.from('not json')), null);
});

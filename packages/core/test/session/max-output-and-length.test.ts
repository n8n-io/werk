import assert from 'node:assert/strict';
import {test} from 'node:test';

import {
  classifyEmptyReply,
  decideEmptyRetry,
  emptyReplyMessage,
} from '../../src/control/loop/empty-reply.ts';
import {
  resolveMaxOutputTokens,
  Session,
} from '../../src/control/loop/session.ts';
import {configFromCustom} from '../../src/intelligence/models/model-config.ts';
import {discoverOpenAICompatibleModels} from '../../src/intelligence/models/openai-compatible-discovery.ts';
import {tempSandbox} from '../helpers.ts';

test('resolveMaxOutputTokens clamps safely against remaining context', () => {
  assert.equal(resolveMaxOutputTokens(0, 128_000, 1000), undefined);
  assert.equal(resolveMaxOutputTokens(undefined, 128_000, 1000), undefined);

  // Plenty of headroom: returns target untouched
  assert.equal(resolveMaxOutputTokens(65_536, 200_000, 10_000), 65_536);

  // maxOutput equals contextWindow: clamps to contextWindow - input - margin
  const clamped = resolveMaxOutputTokens(131_072, 131_072, 20_000);
  assert.equal(clamped, 110_072);

  // Almost full context: floors at 1024 (or target if smaller)
  assert.equal(resolveMaxOutputTokens(65_536, 131_072, 130_500), 1024);
  assert.equal(resolveMaxOutputTokens(512, 131_072, 130_500), 512);
});

test('configFromCustom stores maxOutput when provided and defaults to 0', () => {
  const withCap = configFromCustom('custom/1', {
    name: 'Test',
    modelId: 'test-model',
    adapter: 'openai-compatible',
    contextWindow: 131_072,
    maxOutput: 65_536,
    reasoning: ['low', 'medium', 'high'],
  });

  assert.equal(withCap.maxOutput, 65_536);

  const withoutCap = configFromCustom('custom/2', {
    name: 'Test 2',
    modelId: 'test-model-2',
    adapter: 'openai-compatible',
    contextWindow: 131_072,
    reasoning: [],
  });

  assert.equal(withoutCap.maxOutput, 0);
});

test('empty-reply policy fails fast on finishReason length/max_tokens without retrying', () => {
  assert.equal(classifyEmptyReply('length'), 'length');
  assert.equal(classifyEmptyReply('max_tokens'), 'length');

  const d1 = decideEmptyRetry('length', 0, {hadReasoning: true});
  assert.equal(d1.retry, false);

  const msgReasoning = emptyReplyMessage('length', 1, {hadReasoning: true});
  assert.match(msgReasoning, /reasoning/i);
  assert.match(msgReasoning, /max output tokens/i);

  const msgPlain = emptyReplyMessage('max_tokens', 1, {hadReasoning: false});
  assert.match(msgPlain, /output token limit/i);
});

test('discoverOpenAICompatibleModels parses output-token fields from /models', async () => {
  const origFetch = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL) => {
    const url = String(input);

    if (url.endsWith('/models')) {
      return new Response(
        JSON.stringify({
          data: [
            {id: 'model-a', context_length: 131_072, max_output_tokens: 32_768},
            {
              id: 'model-b',
              max_model_len: 200_000,
              top_provider: {max_completion_tokens: 65_536},
            },
            {id: 'model-c', context_length: 64_000, limits: {output: 16_384}},
          ],
        }),
        {status: 200, headers: {'content-type': 'application/json'}},
      );
    }

    return new Response('not found', {status: 404});
  }) as typeof fetch;

  try {
    const found = await discoverOpenAICompatibleModels(
      'https://example.invalid/v1',
      'test-key',
      'custom',
      {},
    );

    assert.ok(found);
    const byId = new Map(found.map(m => [m.id, m]));
    assert.equal(byId.get('model-a')?.maxOutput, 32_768);
    assert.equal(byId.get('model-b')?.maxOutput, 65_536);
    assert.equal(byId.get('model-c')?.maxOutput, 16_384);
  } finally {
    globalThis.fetch = origFetch;
  }
});

test('Session forwards maxOutputTokens and does not retry empty finishReason: length', async () => {
  let calls = 0;
  let seenMaxOutputTokens: number | undefined;

  const model = {
    specificationVersion: 'v3',
    provider: 'test',
    modelId: 'test-reasoning',
    supportedUrls: {},
    doGenerate: async () => {
      throw new Error('unused');
    },
    doStream: async (opts: {maxOutputTokens?: number}) => {
      calls++;
      seenMaxOutputTokens = opts.maxOutputTokens;

      return {
        stream: new ReadableStream({
          start(controller) {
            controller.enqueue({type: 'reasoning-start', id: 'r1'});
            controller.enqueue({
              type: 'reasoning-delta',
              id: 'r1',
              delta: 'long chain of thought...',
            });

            controller.enqueue({type: 'reasoning-end', id: 'r1'});
            controller.enqueue({
              type: 'finish',
              finishReason: {unified: 'length', raw: 'length'},
              usage: {
                inputTokens: {
                  total: 100,
                  noCache: 100,
                  cacheRead: 0,
                  cacheWrite: 0,
                },
                outputTokens: {total: 65536, text: 0, reasoning: 65536},
              },
            });

            controller.close();
          },
        }),
      };
    },
  };

  const {sandbox} = tempSandbox();
  const session = new Session({
    id: 'test-length',
    model: model as never,
    sandbox,
    contextWindow: 200_000,
    maxOutput: 65_536,
    memory: false,
    onEvent: () => {},
  });

  const turn = await session.run('solve this');
  assert.equal(calls, 1, 'should fail fast without retrying on length');
  assert.equal(seenMaxOutputTokens, 65_536);
  assert.equal(turn.status, 'failed');
  assert.match(turn.error ?? '', /output token limit/i);
});

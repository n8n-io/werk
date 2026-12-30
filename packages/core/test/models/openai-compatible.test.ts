import assert from 'node:assert/strict';
import test from 'node:test';

import {
  configFromOpenAICompatibleModel,
  discoverOpenAICompatibleModels,
  snapshotCatalog,
  withOpenAICompatibleDialect,
} from '../../src/index.ts';
import {withMaxCompletionTokensFallback} from '../../src/intelligence/models/adapters/openai-compatible.ts';

test('withOpenAICompatibleDialect appends JSON instruction to system message when json_object lacks "json"', async () => {
  let sentBody: unknown;
  const wrapped = withOpenAICompatibleDialect(async (_input, init) => {
    sentBody = JSON.parse(String(init?.body));

    return new Response('{}', {status: 200});
  });

  await wrapped('https://example.com/v1/chat/completions', {
    method: 'POST',
    body: JSON.stringify({
      model: 'custom-model',
      response_format: {type: 'json_object'},
      messages: [
        {role: 'system', content: 'Return a short title.'},
        {role: 'user', content: 'Hello world'},
      ],
    }),
  });

  const body = sentBody as {messages: Array<{role: string; content: string}>};
  assert.equal(body.messages.length, 2);
  assert.match(body.messages[0]!.content, /Respond in valid JSON\./);
});

test('withOpenAICompatibleDialect prepends system message when no system message exists', async () => {
  let sentBody: unknown;
  const wrapped = withOpenAICompatibleDialect(async (_input, init) => {
    sentBody = JSON.parse(String(init?.body));

    return new Response('{}', {status: 200});
  });

  await wrapped('https://example.com/v1/chat/completions', {
    method: 'POST',
    body: JSON.stringify({
      model: 'custom-model',
      response_format: {type: 'json_object'},
      messages: [{role: 'user', content: 'Classify this text.'}],
    }),
  });

  const body = sentBody as {messages: Array<{role: string; content: string}>};
  assert.equal(body.messages.length, 2);
  assert.equal(body.messages[0]!.role, 'system');
  assert.match(body.messages[0]!.content, /JSON/);
});

test('withOpenAICompatibleDialect leaves request untouched when messages already mention json or no json_object', async () => {
  const bodies: string[] = [];
  const wrapped = withOpenAICompatibleDialect(async (_input, init) => {
    bodies.push(String(init?.body));

    return new Response('{}', {status: 200});
  });

  const alreadyHasJson = JSON.stringify({
    model: 'm',
    response_format: {type: 'json_object'},
    messages: [{role: 'user', content: 'Reply as json please'}],
  });

  const plainChat = JSON.stringify({
    model: 'm',
    messages: [{role: 'user', content: 'Hi'}],
  });

  await wrapped('https://example.com/v1/chat/completions', {
    method: 'POST',
    body: alreadyHasJson,
  });

  await wrapped('https://example.com/v1/chat/completions', {
    method: 'POST',
    body: plainChat,
  });

  assert.equal(bodies[0], alreadyHasJson);
  assert.equal(bodies[1], plainChat);
});

test('discoverOpenAICompatibleModels queries /models, filters non-chat models, and enriches from catalog', async () => {
  const catalog = snapshotCatalog();
  let requestedUrl = '';
  let authHeader = '';

  const models = await discoverOpenAICompatibleModels(
    'https://api.example.com/v1/',
    'sk-test',
    'cline-pass',
    catalog,
    {
      fetch: async (input, init) => {
        requestedUrl = String(input);
        authHeader =
          (init?.headers as Record<string, string>)?.Authorization ?? '';

        return new Response(
          JSON.stringify({
            data: [
              {id: 'cline-pass/kimi-k3-live', context_length: 131072},
              {id: 'text-embedding-3-large'},
              {id: 'whisper-1'},
              {id: 'cline-pass/kimi-k3-live'},
            ],
          }),
          {status: 200, headers: {'content-type': 'application/json'}},
        );
      },
    },
  );

  assert.equal(requestedUrl, 'https://api.example.com/v1/models');
  assert.equal(authHeader, 'Bearer sk-test');
  assert.ok(models);
  assert.equal(models.length, 1);
  assert.equal(models[0]!.id, 'cline-pass/kimi-k3-live');
  assert.equal(models[0]!.providerId, 'cline-pass');
  assert.equal(models[0]!.contextWindow, 131072);
});

test('discoverOpenAICompatibleModels throws on 401 and returns null on 403/404', async () => {
  const catalog = snapshotCatalog();

  await assert.rejects(
    discoverOpenAICompatibleModels(
      'https://api.example.com/v1',
      'bad-key',
      'cline-pass',
      catalog,
      {
        providerName: 'ClinePass',
        fetch: async () => new Response('Unauthorized', {status: 401}),
      },
    ),
    /ClinePass rejected the API key \(HTTP 401\)/,
  );

  const unsupported = await discoverOpenAICompatibleModels(
    'https://api.example.com/v1',
    'sk-test',
    'cline-pass',
    catalog,
    {
      fetch: async () => new Response('Not Found', {status: 404}),
    },
  );

  assert.equal(unsupported, null);

  const forbidden = await discoverOpenAICompatibleModels(
    'https://api.example.com/v1',
    'sk-chat-only',
    'cline-pass',
    catalog,
    {
      fetch: async () => new Response('Forbidden', {status: 403}),
    },
  );

  assert.equal(forbidden, null);
});

test('configFromOpenAICompatibleModel builds a ModelConfig for slugs missing from models.dev', () => {
  const catalog = snapshotCatalog();
  const cfg = configFromOpenAICompatibleModel(
    'cline-pass',
    'ClinePass',
    'cline-pass/kimi-k3-live',
    catalog,
    undefined,
    'https://api.cline.bot/api/v1',
  );

  assert.equal(cfg.id, 'cline-pass/cline-pass/kimi-k3-live');
  assert.equal(cfg.adapter, 'openai-compatible');
  assert.equal(cfg.baseURL, 'https://api.cline.bot/api/v1');
  assert.equal(cfg.modelId, 'cline-pass/kimi-k3-live');
  assert.equal(cfg.name, 'kimi-k3-live');
});

test('withMaxCompletionTokensFallback retries once with max_completion_tokens on 400', async () => {
  const seen: Array<Record<string, unknown>> = [];
  const wrapped = withMaxCompletionTokensFallback(async (_input, init) => {
    const parsed = JSON.parse(String(init?.body ?? '{}')) as Record<
      string,
      unknown
    >;

    seen.push(parsed);

    if ('max_tokens' in parsed) {
      return new Response(
        JSON.stringify({
          error: {
            message:
              "Unsupported parameter: 'max_tokens' is not supported with this model. Use 'max_completion_tokens' instead.",
          },
        }),
        {status: 400, headers: {'content-type': 'application/json'}},
      );
    }

    return new Response(JSON.stringify({ok: true}), {
      status: 200,
      headers: {'content-type': 'application/json'},
    });
  });

  const res = await wrapped('https://api.example.com/v1/chat/completions', {
    method: 'POST',
    body: JSON.stringify({model: 'gpt-5', max_tokens: 32, messages: []}),
  });

  assert.equal(res.status, 200);
  assert.equal(seen.length, 2);
  assert.equal(seen[0]!.max_tokens, 32);
  assert.equal(seen[1]!.max_tokens, undefined);
  assert.equal(seen[1]!.max_completion_tokens, 32);
});

test('discoverOpenAICompatibleModels prices models from a LiteLLM proxy /model/info', async () => {
  const catalog = snapshotCatalog();
  const asked: string[] = [];

  const models = await discoverOpenAICompatibleModels(
    'https://litellm.example.com/v1',
    'sk-litellm',
    'custom',
    catalog,
    {
      fetch: async input => {
        const url = String(input);
        asked.push(url);

        const body = url.endsWith('/model/info')
          ? {
              data: [
                {
                  model_name: 'qwen3.8-flash-next',
                  model_info: {
                    input_cost_per_token: 0.0000025,
                    output_cost_per_token: 0.00001,
                    cache_read_input_token_cost: 2.5e-7,
                    max_input_tokens: 262144,
                    max_output_tokens: 32768,
                    supports_reasoning: true,
                  },
                },
                // Half a price is none.
                {
                  model_name: 'unpriced',
                  model_info: {input_cost_per_token: 1e-6},
                },
              ],
            }
          : {data: [{id: 'qwen3.8-flash-next'}, {id: 'unpriced'}]};

        return new Response(JSON.stringify(body), {
          status: 200,
          headers: {'content-type': 'application/json'},
        });
      },
    },
  );

  assert.ok(asked.includes('https://litellm.example.com/v1/model/info'));
  assert.ok(models);
  const qwen = models.find(m => m.id === 'qwen3.8-flash-next')!;
  assert.deepEqual(qwen.cost, {input: 2.5, output: 10, cacheRead: 0.25});
  assert.equal(qwen.contextWindow, 262144);
  assert.equal(qwen.maxOutput, 32768);
  assert.equal(qwen.capabilities?.reasoning, true);
  assert.equal(models.find(m => m.id === 'unpriced')!.cost, undefined);

  // The price travels into the model's config, where nothing in the catalog would price it.
  const config = configFromOpenAICompatibleModel(
    'custom',
    'LiteLLM',
    qwen.id,
    catalog,
    qwen,
    'https://litellm.example.com/v1',
  );

  assert.deepEqual(config.price, {input: 2.5, output: 10, cacheRead: 0.25});
  assert.equal(config.contextWindow, 262144);
  assert.equal(config.contextLimit, undefined);
});

test('discoverOpenAICompatibleModels still lists models when /model/info is missing', async () => {
  const models = await discoverOpenAICompatibleModels(
    'https://api.example.com/v1',
    undefined,
    'custom',
    snapshotCatalog(),
    {
      fetch: async input =>
        String(input).endsWith('/model/info')
          ? new Response('not found', {status: 404})
          : new Response(JSON.stringify({data: [{id: 'some-model'}]}), {
              status: 200,
              headers: {'content-type': 'application/json'},
            }),
    },
  );

  assert.deepEqual(
    models?.map(m => [m.id, m.cost]),
    [['some-model', undefined]],
  );
});

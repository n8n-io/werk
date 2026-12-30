import assert from 'node:assert/strict';
import test, {afterEach} from 'node:test';

import {STEERED} from '@n8n-werk/protocol';
import type {ModelMessage} from 'ai';

import {
  configFromOpenAICompatibleModel,
  discoverOpenAICompatibleModels,
  modelHarnessFor,
  resolveModel,
  Session,
  snapshotCatalog,
  withOpenAICompatibleDialect,
} from '../../src/index.ts';
import {withMaxCompletionTokensFallback} from '../../src/intelligence/models/adapters/openai-compatible.ts';
import {adapterFor} from '../../src/intelligence/models/adapters/registry.ts';
import {
  markRetryHint,
  stripPriorTurnReasoning,
} from '../../src/intelligence/models/harness/prior-reasoning.ts';
import {tempSandbox} from '../helpers.ts';

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

function sseResponse(events: unknown[]): Response {
  const body =
    events.map(e => `data: ${JSON.stringify(e)}\n\n`).join('') +
    'data: [DONE]\n\n';

  return new Response(body, {
    status: 200,
    headers: {'content-type': 'text/event-stream'},
  });
}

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

test('stripPriorTurnReasoning clears plain reasoning from prior turns while keeping active-turn and signed reasoning', () => {
  const signedPart = {
    type: 'reasoning' as const,
    text: 'signed summary',
    providerOptions: {
      openrouter: {
        reasoning_details: [{type: 'reasoning.encrypted', data: 'abc'}],
      },
    },
  };

  const messages: ModelMessage[] = [
    {role: 'user', content: 'Turn 1'},
    {
      role: 'assistant',
      content: [
        {type: 'reasoning', text: 'old thought 1'},
        {type: 'text', text: 'Answer 1'},
      ],
    },
    {
      role: 'assistant',
      content: [{type: 'reasoning', text: 'thought only'}],
    },
    {
      role: 'assistant',
      content: [signedPart, {type: 'text', text: 'Signed answer'}],
    },
    {role: 'user', content: 'Turn 2'},
    {
      role: 'assistant',
      content: [
        {type: 'reasoning', text: 'active tool thought'},
        {
          type: 'tool-call',
          toolCallId: 'c1',
          toolName: 'run_script',
          input: {title: 'check', code: 'return 1'},
        },
      ],
    },
    {
      role: 'tool',
      content: [
        {
          type: 'tool-result',
          toolCallId: 'c1',
          toolName: 'run_script',
          output: {type: 'text', value: '1'},
        },
      ],
    },
  ];

  const snapshot = structuredClone(messages);
  const cleaned = stripPriorTurnReasoning(messages);

  // Input is never mutated.
  assert.deepEqual(messages, snapshot);

  // Prior-turn plain reasoning is stripped; reasoning-only assistant message gets placeholder text.
  assert.deepEqual(cleaned[1]!.content, [{type: 'text', text: 'Answer 1'}]);
  assert.deepEqual(cleaned[2]!.content, [{type: 'text', text: '(no reply)'}]);
  // Signed OpenRouter reasoning_details are preserved untouched.
  assert.deepEqual(cleaned[3]!.content, [
    signedPart,
    {type: 'text', text: 'Signed answer'},
  ]);

  // Active-turn tool-call reasoning after the last user message is preserved.
  assert.deepEqual(cleaned[5]!.content, messages[5]!.content);

  // Single-turn conversation with no prior assistant reasoning returns the same reference.
  const singleTurn: ModelMessage[] = [
    {role: 'user', content: 'Only turn'},
    messages[5]!,
  ];

  assert.equal(stripPriorTurnReasoning(singleTurn), singleTurn);
});

test('openai-compatible harness preserves active-turn reasoning before tool-returned images', () => {
  const harness = modelHarnessFor({
    adapter: 'openai-compatible',
    providerId: 'ollama',
    modelId: 'qwen3:32b',
  });

  const messages: ModelMessage[] = [
    {role: 'user', content: 'Inspect the chart'},
    {
      role: 'assistant',
      content: [
        {type: 'reasoning', text: 'I should read the PNG first.'},
        {
          type: 'tool-call',
          toolCallId: 'c1',
          toolName: 'run_script',
          input: {
            title: 'Read image',
            code: 'return await fs.readImage("a.png")',
          },
        },
      ],
    },
    {
      role: 'tool',
      content: [
        {
          type: 'tool-result',
          toolCallId: 'c1',
          toolName: 'run_script',
          output: {
            type: 'content',
            value: [
              {type: 'text', text: 'Loaded image'},
              {
                type: 'file',
                data: {type: 'data', data: 'iVBORw0KGgo='},
                mediaType: 'image/png',
              },
            ],
          },
        },
      ],
    },
  ];

  const transformed = harness.messages(messages, {
    sessionId: 's',
    cacheKey: 'k',
    step: 1,
  });

  // moveToolMedia appends a synthetic user message for the image, but active-turn reasoning must remain.
  assert.equal(transformed.length, 4);
  assert.equal(transformed[3]!.role, 'user');
  assert.deepEqual(transformed[1]!.content, messages[1]!.content);
});

test('openai-compatible wire protocol preserves same-turn reasoning_content and clears prior user turns', async () => {
  const {sandbox} = tempSandbox();
  const requests: Array<{
    messages: Array<{role: string; reasoning_content?: string}>;
  }> = [];

  globalThis.fetch = (async (_url: string, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body)) as {
      messages: Array<{role: string; reasoning_content?: string}>;
    };

    requests.push(body);

    if (requests.length === 1) {
      return sseResponse([
        {
          id: 'c-1',
          model: 'qwen3-32b',
          choices: [
            {
              index: 0,
              delta: {
                role: 'assistant',
                reasoning_content: 'Turn 1 step 1 thought.',
              },
              finish_reason: null,
            },
          ],
        },
        {
          id: 'c-1',
          model: 'qwen3-32b',
          choices: [
            {
              index: 0,
              delta: {
                tool_calls: [
                  {
                    index: 0,
                    id: 'call_1',
                    type: 'function',
                    function: {
                      name: 'run_script',
                      arguments: JSON.stringify({
                        title: 'Ping',
                        code: 'return "ok";',
                      }),
                    },
                  },
                ],
              },
              finish_reason: 'tool_calls',
            },
          ],
        },
      ]);
    }

    if (requests.length === 2) {
      return sseResponse([
        {
          id: 'c-2',
          model: 'qwen3-32b',
          choices: [
            {
              index: 0,
              delta: {
                role: 'assistant',
                reasoning_content: 'Turn 1 final thought.',
                content: 'Turn 1 done.',
              },
              finish_reason: 'stop',
            },
          ],
        },
      ]);
    }

    return sseResponse([
      {
        id: 'c-3',
        model: 'qwen3-32b',
        choices: [
          {
            index: 0,
            delta: {role: 'assistant', content: 'Turn 2 done.'},
            finish_reason: 'stop',
          },
        ],
      },
    ]);
  }) as typeof fetch;

  const model = adapterFor('openai-compatible', 'custom').create('qwen3-32b', {
    apiKey: 'test',
    baseURL: 'http://localhost:11434/v1',
    providerName: 'Custom',
  });

  const modelHarness = modelHarnessFor({
    adapter: 'openai-compatible',
    providerId: 'custom',
    modelId: 'qwen3-32b',
  });

  const session = new Session({
    model,
    modelHarness,
    sandbox,
    memory: false,
    onEvent: () => {},
  });

  const turn1 = await session.run('First question');
  assert.equal(turn1.status, 'completed');
  const turn2 = await session.run('Second question');
  assert.equal(turn2.status, 'completed');

  assert.equal(requests.length, 3);

  // Request 2 (same-turn tool continuation): Turn 1 step 1 reasoning_content MUST be present.
  const req2Assistants = requests[1]!.messages.filter(
    m => m.role === 'assistant',
  );

  assert.equal(req2Assistants.length, 1);
  assert.equal(req2Assistants[0]!.reasoning_content, 'Turn 1 step 1 thought.');

  // Request 3 (new user turn): prior-turn reasoning_content MUST be cleared from Turn 1 assistants.
  const req3Assistants = requests[2]!.messages.filter(
    m => m.role === 'assistant',
  );

  assert.equal(req3Assistants.length, 2);
  assert.equal(req3Assistants[0]!.reasoning_content, undefined);
  assert.equal(req3Assistants[1]!.reasoning_content, undefined);
});

test('resolveModel forwards explicit effort for unlisted OpenAI-compatible and local models without sending it when unset', () => {
  const localConfig = configFromOpenAICompatibleModel(
    'ollama',
    'Ollama',
    'qwen3:32b',
    snapshotCatalog(),
    undefined,
    'http://localhost:11434/v1',
  );

  assert.equal(localConfig.reasoning, null);

  // Without explicit effort: nothing extra sent to local/non-reasoning endpoints.
  const withoutEffort = resolveModel(localConfig, {keyless: true});
  assert.equal(withoutEffort.providerOptions?.openaiCompatible, undefined);

  // With explicit effort (e.g. CLI --effort high): reasoningEffort is forwarded.
  const withEffort = resolveModel(
    {...localConfig, effort: 'high'},
    {keyless: true},
  );

  assert.deepEqual(withEffort.providerOptions?.openaiCompatible, {
    reasoningEffort: 'high',
  });

  // OpenRouter and DeepSeek use their own SDKs, so models without declared reasoning do not accept unlisted effort.
  const unlistedOpenRouter = configFromOpenAICompatibleModel(
    'openrouter',
    'OpenRouter',
    'vendor/non-reasoning',
    snapshotCatalog(),
    undefined,
    'https://openrouter.ai/api/v1',
  );

  const resolvedOr = resolveModel(
    {...unlistedOpenRouter, effort: 'high'},
    {model: 'test-key'},
  );

  assert.equal(resolvedOr.providerOptions, undefined);
});

test('stripPriorTurnReasoning preserves active-turn reasoning across steered user messages and retry hints', () => {
  const messages: ModelMessage[] = [
    {role: 'user', content: 'Turn 1'},
    {
      role: 'assistant',
      content: [
        {type: 'reasoning', text: 'turn 1 old thought'},
        {type: 'text', text: 'Turn 1 reply'},
      ],
    },
    {role: 'user', content: 'Turn 2'},
    {
      role: 'assistant',
      content: [
        {type: 'reasoning', text: 'turn 2 step 1 thought'},
        {
          type: 'tool-call',
          toolCallId: 'c1',
          toolName: 'run_script',
          input: {title: 'step 1', code: 'return 1'},
        },
      ],
    },
    {
      role: 'tool',
      content: [
        {
          type: 'tool-result',
          toolCallId: 'c1',
          toolName: 'run_script',
          output: {type: 'text', value: '1'},
        },
      ],
    },
    {role: 'user', content: 'Mid-turn steer', providerOptions: STEERED},
    {
      role: 'assistant',
      content: [
        {type: 'reasoning', text: 'turn 2 post-steer thought'},
        {
          type: 'tool-call',
          toolCallId: 'c2',
          toolName: 'run_script',
          input: {title: 'step 2', code: 'return 2'},
        },
      ],
    },
    {
      role: 'tool',
      content: [
        {
          type: 'tool-result',
          toolCallId: 'c2',
          toolName: 'run_script',
          output: {type: 'text', value: '2'},
        },
      ],
    },
    markRetryHint({
      role: 'user',
      content: '<system_reminder>Retry with a tool call.</system_reminder>',
    }),
  ];

  const cleaned = stripPriorTurnReasoning(messages);
  // Turn 1 reasoning is stripped.
  assert.deepEqual(cleaned[1]!.content, [{type: 'text', text: 'Turn 1 reply'}]);
  // Both Turn 2 assistant reasoning blocks (before steer and before retry hint) are preserved.
  assert.deepEqual(cleaned[3]!.content, messages[3]!.content);
  assert.deepEqual(cleaned[6]!.content, messages[6]!.content);
});

import assert from 'node:assert/strict';
import {chmodSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {createServer} from 'node:http';
import type {AddressInfo} from 'node:net';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';

import {APICallError} from 'ai';

import {
  ModelCallError,
  turnErrorMessage,
} from '../../src/control/loop/errors.ts';
import {resolveMemoryModel} from '../../src/harness/memory-model.ts';
import type {Catalog} from '../../src/intelligence/models/catalog.ts';
import {
  type ModelConfig,
  SUBSCRIPTION_CAPABILITIES,
  subscriptionKindOf,
} from '../../src/intelligence/models/model-config.ts';
import {resolveModel} from '../../src/intelligence/models/resolve-model.ts';
import {createChatGptFetch} from '../../src/intelligence/models/subscriptions/chatgpt-oauth.ts';
import {createClaudeCodeFetch} from '../../src/intelligence/models/subscriptions/claude-cli.ts';

const TEST_CATALOG = {
  openai: {
    name: 'OpenAI',
    adapter: 'openai',
    envKey: 'OPENAI_API_KEY',
    models: [
      {
        id: 'gpt-5.4',
        name: 'GPT-5.4',
        contextWindow: 400_000,
        maxOutput: 128_000,
        fastMode: {body: {service_tier: 'priority'}},
      },
      {
        id: 'gpt-5.4-mini',
        name: 'GPT-5.4 Mini',
        contextWindow: 400_000,
        maxOutput: 128_000,
      },
    ],
  },
  anthropic: {
    name: 'Anthropic',
    adapter: 'anthropic',
    envKey: 'ANTHROPIC_API_KEY',
    models: [
      {
        id: 'claude-opus-4-6',
        name: 'Claude Opus 4.6',
        contextWindow: 200_000,
        maxOutput: 32_000,
        fastMode: {body: {speed: 'fast'}},
      },
    ],
  },
} as unknown as Catalog;

test('resolveModel tags subscription kind and suppresses unsupported fast mode on chatgpt-oauth', () => {
  const gptConfig: ModelConfig = {
    id: 'chatgpt-subscription/gpt-5.4',
    name: 'GPT-5.4',
    providerId: 'openai',
    providerName: 'OpenAI',
    adapter: 'openai',
    modelId: 'gpt-5.4',
    source: 'catalog',
    contextWindow: 400_000,
    maxOutput: 128_000,
    reasoning: null,
    effort: null,
    fast: true,
    fastMode: {body: {service_tier: 'priority'}},
  };

  const gptResolved = resolveModel(gptConfig, {
    subscription: {
      kind: 'chatgpt-oauth',
      getAccessToken: async () => 'tok',
    },
  });

  assert.equal(subscriptionKindOf(gptResolved.model), 'chatgpt-oauth');
  assert.equal(
    SUBSCRIPTION_CAPABILITIES['chatgpt-oauth'].supportsFastMode,
    false,
  );

  assert.equal(
    (gptResolved.providerOptions?.openai as Record<string, unknown> | undefined)
      ?.serviceTier,
    undefined,
  );

  const claudeConfig: ModelConfig = {
    id: 'claude-subscription/claude-opus-4-6',
    name: 'Claude Opus 4.6',
    providerId: 'anthropic',
    providerName: 'Anthropic',
    adapter: 'anthropic',
    modelId: 'claude-opus-4-6',
    source: 'catalog',
    contextWindow: 200_000,
    maxOutput: 32_000,
    reasoning: null,
    effort: null,
    fast: true,
    fastMode: {body: {speed: 'fast'}},
  };

  const claudeResolved = resolveModel(claudeConfig, {
    subscription: {kind: 'claude-cli'},
  });

  assert.equal(subscriptionKindOf(claudeResolved.model), 'claude-cli');
  assert.equal(SUBSCRIPTION_CAPABILITIES['claude-cli'].supportsFastMode, true);
  assert.equal(
    (
      claudeResolved.providerOptions?.anthropic as
        | Record<string, unknown>
        | undefined
    )?.speed,
    'fast',
  );
});

test('turnErrorMessage reports subscription reconnect copy on 401/403 when subscription is set', () => {
  const apiErr = new APICallError({
    message: 'Unauthorized',
    url: 'https://api.openai.com/v1/responses',
    requestBodyValues: {},
    statusCode: 401,
    responseHeaders: {},
    responseBody: '{"error":{"message":"invalid token"}}',
    isRetryable: false,
  });

  const subMsg = turnErrorMessage(
    new ModelCallError(apiErr, {
      ms: 200,
      received: false,
      quietMs: 200,
      subscription: true,
    }),
  );

  assert.match(subMsg, /subscription session wasn't accepted \(401\)/i);
  assert.match(subMsg, /Settings → Models/);

  const keyMsg = turnErrorMessage(
    new ModelCallError(apiErr, {
      ms: 200,
      received: false,
      quietMs: 200,
    }),
  );

  assert.match(keyMsg, /rejected the API key \(401\)/i);
});

test('createChatGptFetch preserves retry-after and rate-limit headers on non-streaming SSE conversion', async () => {
  const sseError =
    'event: response.failed\ndata: {"type":"response.failed","response":{"error":{"code":"rate_limit_exceeded","message":"Slow down"}}}\n\n';

  const chatgptFetch = createChatGptFetch({
    getAccessToken: async () => 'tok',
    baseFetch: async () =>
      new Response(sseError, {
        status: 200,
        headers: {
          'content-type': 'text/event-stream',
          'retry-after': '12',
          'retry-after-ms': '12000',
          'x-request-id': 'req_123',
          'x-ratelimit-remaining-requests': '0',
        },
      }),
  });

  const res = await chatgptFetch('https://api.openai.com/v1/responses', {
    method: 'POST',
    body: JSON.stringify({model: 'gpt-5.4', stream: false, input: []}),
  });

  assert.equal(res.status, 429);
  assert.equal(res.headers.get('retry-after'), '12');
  assert.equal(res.headers.get('retry-after-ms'), '12000');
  assert.equal(res.headers.get('x-request-id'), 'req_123');
  assert.equal(res.headers.get('x-ratelimit-remaining-requests'), '0');
});

test('createClaudeCodeFetch merges allowlisted anthropic-beta tokens and preserves upstream stream headers', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'loop-claude-beta-'));
  let capturedBeta: string | undefined;

  const upstream = createServer((req, res) => {
    capturedBeta = String(req.headers['anthropic-beta'] ?? '');
    req.resume();
    req.on('end', () => {
      res.writeHead(200, {
        'content-type': 'text/event-stream',
        'retry-after': '5',
        'anthropic-ratelimit-requests-remaining': '42',
      });

      res.end(
        [
          'event: message_start',
          'data: {"type":"message_start","message":{"id":"msg_1","type":"message","role":"assistant","content":[],"model":"claude-opus-4-6","stop_reason":null,"stop_sequence":null,"usage":{"input_tokens":1,"output_tokens":1}}}',
          '',
          'event: message_delta',
          'data: {"type":"message_delta","delta":{"stop_reason":"end_turn","stop_sequence":null},"usage":{"output_tokens":1}}',
          '',
          'event: message_stop',
          'data: {"type":"message_stop"}',
          '',
        ].join('\n'),
      );
    });
  });

  await new Promise<void>(resolve => upstream.listen(0, '127.0.0.1', resolve));

  try {
    const port = (upstream.address() as AddressInfo).port;
    const fakeCli = join(dir, 'claude');

    writeFileSync(
      fakeCli,
      `#!/usr/bin/env node
const args = process.argv.slice(2);
if (args.includes('--version')) {
  console.log('9.9.9 (Claude Code)');
  process.exit(0);
}
if (args[0] === 'auth' && args[1] === 'status') {
  console.log(JSON.stringify({loggedIn: true, authMethod: 'claude.ai', subscriptionType: 'max', email: 'u@example.com', accountId: 'acc-1'}));
  process.exit(0);
}
const base = process.env.ANTHROPIC_BASE_URL;
process.stdin.setEncoding('utf8');
process.stdin.on('data', async chunk => {
  if (!chunk.includes('"type":"user"')) return;
  const r = await fetch(base + '/v1/messages', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'anthropic-beta': 'claude-code-20250219,oauth-2025-04-20',
    },
    body: JSON.stringify({model: 'claude-opus-4-6', messages: [{role: 'user', content: 'hi'}]}),
  });
  await r.text();
  process.stdout.write(JSON.stringify({type: 'result', subtype: 'success'}) + '\\n');
  process.exit(0);
});
`,
    );

    chmodSync(fakeCli, 0o755);

    const claudeFetch = createClaudeCodeFetch({
      command: fakeCli,
      upstream: `http://127.0.0.1:${port}`,
    });

    const response = await claudeFetch(
      'https://api.anthropic.com/v1/messages',
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'anthropic-beta': 'fast-mode-2026-02-01,disallowed-beta-1',
        },
        body: JSON.stringify({
          model: 'claude-opus-4-6',
          stream: true,
          messages: [{role: 'user', content: 'hi'}],
        }),
      },
    );

    assert.equal(response.status, 200);
    assert.equal(response.headers.get('retry-after'), '5');
    assert.equal(
      response.headers.get('anthropic-ratelimit-requests-remaining'),
      '42',
    );

    await response.text();
    assert.ok(capturedBeta?.includes('claude-code-20250219'));
    assert.ok(capturedBeta?.includes('oauth-2025-04-20'));
    assert.ok(capturedBeta?.includes('fast-mode-2026-02-01'));
    assert.ok(!capturedBeta?.includes('disallowed-beta-1'));
  } finally {
    upstream.close();
    rmSync(dir, {recursive: true, force: true});
  }
});

test('resolveMemoryModel honors smallModelFor override when provided', () => {
  const flagship: ModelConfig = {
    id: 'chatgpt-subscription/gpt-5.4',
    name: 'GPT-5.4',
    providerId: 'openai',
    providerName: 'OpenAI',
    adapter: 'openai',
    modelId: 'gpt-5.4',
    source: 'catalog',
    contextWindow: 400_000,
    maxOutput: 128_000,
    reasoning: null,
    effort: null,
  };

  let pickedId: string | undefined;

  const mem = resolveMemoryModel(
    {
      observerModel: undefined,
      smallModel: undefined,
      models: [flagship],
      connection: () => undefined,
      smallModelFor: () => flagship,
    },
    TEST_CATALOG,
    {
      config: flagship,
      keys: {
        subscription: {
          kind: 'chatgpt-oauth',
          getAccessToken: async () => 'tok',
        },
      },
    },
    {},
    cfg => {
      pickedId = cfg.modelId;

      return {model: {} as never};
    },
  );

  assert.ok(mem);
  assert.equal(pickedId, 'gpt-5.4');
});

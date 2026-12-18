import assert from 'node:assert/strict';
import test from 'node:test';

import {
  chatgptRefresh,
  claudeChildEnv,
  createChatGptFetch,
  parseChatGptOAuth,
  parseClaudeCliAuth,
  resolveModel,
} from '../../src/index.ts';
import type {ModelConfig} from '../../src/intelligence/models/model-config.ts';

test('parseClaudeCliAuth validates stored Claude CLI subscription objects', () => {
  const valid = parseClaudeCliAuth({
    type: 'claude_cli',
    accountId: 'acc_123',
    email: 'user@example.com',
    plan: 'max',
    configDir: '/tmp/claude',
    checkedAt: 1_700_000_000_000,
  });

  assert.equal(valid.accountId, 'acc_123');
  assert.equal(valid.email, 'user@example.com');
  assert.equal(valid.plan, 'max');
  assert.equal(valid.configDir, '/tmp/claude');

  assert.throws(() => parseClaudeCliAuth('not an object'), /Reconnect/);
  assert.throws(() => parseClaudeCliAuth({type: 'other'}), /Reconnect/);
});

test('claudeChildEnv strips ANTHROPIC_API_KEY and sets CLAUDE_CONFIG_DIR', () => {
  const prev = process.env.ANTHROPIC_API_KEY;
  process.env.ANTHROPIC_API_KEY = 'sk-ant-should-be-stripped';

  try {
    const env = claudeChildEnv('/custom/claude-dir');
    assert.equal(env.ANTHROPIC_API_KEY, undefined);
    assert.equal(env.CLAUDE_CONFIG_DIR, '/custom/claude-dir');
  } finally {
    if (prev === undefined) delete process.env.ANTHROPIC_API_KEY;
    else process.env.ANTHROPIC_API_KEY = prev;
  }
});

test('parseChatGptOAuth validates stored ChatGPT OAuth objects', () => {
  const valid = parseChatGptOAuth({
    type: 'chatgpt_oauth',
    access: 'eyJ.access.token',
    refresh: 'rt_refresh',
    expires: 1_900_000_000_000,
    accountId: 'acct_456',
    clientId: 'client_789',
    idToken: 'eyJ.id.token',
    email: 'chatgpt@example.com',
  });

  assert.equal(valid.accountId, 'acct_456');
  assert.equal(valid.email, 'chatgpt@example.com');

  assert.throws(() => parseChatGptOAuth(''), /Reconnect/);
  assert.throws(() => parseChatGptOAuth({type: 'chatgpt_oauth'}), /Reconnect/);
});

test('createChatGptFetch injects Bearer token, transforms Responses body, and retries once on 401', async () => {
  const requests: Array<{auth: string | null; body: Record<string, unknown>}> =
    [];

  let refreshCalls = 0;

  const baseFetch: typeof fetch = async (_input, init) => {
    const headers = new Headers(init?.headers);
    const body = JSON.parse(String(init?.body ?? '{}')) as Record<
      string,
      unknown
    >;

    requests.push({auth: headers.get('authorization'), body});

    if (requests.length === 1) {
      return new Response('unauthorized', {status: 401});
    }

    return new Response(
      'event: response.completed\ndata: {"type":"response.completed","response":{"id":"resp_1","status":"completed"}}\n\n',
      {
        status: 200,
        headers: {'content-type': 'text/event-stream'},
      },
    );
  };

  const wrapped = createChatGptFetch({
    getAccessToken: async forceRefresh => {
      if (forceRefresh) {
        refreshCalls++;

        return 'fresh-token';
      }

      return 'stale-token';
    },
    extraBody: {custom_field: 'yes'},
    baseFetch,
  });

  const res = await wrapped('https://api.openai.com/v1/responses', {
    method: 'POST',
    headers: {'content-type': 'application/json'},
    body: JSON.stringify({
      model: 'gpt-5',
      input: [],
      reasoning: {effort: 'medium'},
      max_output_tokens: 4096,
      temperature: 0.7,
      prompt_cache_retention: '24h',
      prompt_cache_options: {foo: 1},
      store: true,
    }),
  });

  assert.equal(res.status, 200);
  const parsed = (await res.json()) as {id?: string; status?: string};
  assert.equal(parsed.id, 'resp_1');
  assert.equal(refreshCalls, 1);
  assert.equal(requests.length, 2);
  assert.equal(requests[0]?.auth, 'Bearer stale-token');
  assert.equal(requests[1]?.auth, 'Bearer fresh-token');

  const sentBody = requests[1]?.body ?? {};
  assert.equal('max_output_tokens' in sentBody, false);
  assert.equal('temperature' in sentBody, false);
  assert.equal('prompt_cache_retention' in sentBody, false);
  assert.equal('prompt_cache_options' in sentBody, false);
  assert.equal(sentBody.store, false);
  assert.equal(sentBody.stream, true);
  assert.equal(sentBody.custom_field, 'yes');
  assert.deepEqual(sentBody.include, ['reasoning.encrypted_content']);
});

test('chatgptRefresh updates tokens and reports terminal 401 as reconnect required', async () => {
  const existing = {
    type: 'chatgpt_oauth' as const,
    access: 'old-access',
    refresh: 'old-refresh',
    expires: 1000,
    accountId: 'acct_1',
    clientId: 'client_1',
    idToken: 'old-id',
    email: 'a@b.com',
  };

  const originalFetch = globalThis.fetch;

  try {
    globalThis.fetch = async () =>
      new Response(
        JSON.stringify({
          access_token: 'new-access',
          refresh_token: 'new-refresh',
          expires_in: 3600,
          scope: 'openid chatgpt.tokens.use.direct',
        }),
        {status: 200, headers: {'content-type': 'application/json'}},
      );

    const refreshed = await chatgptRefresh(existing);
    assert.equal(refreshed.access, 'new-access');
    assert.equal(refreshed.refresh, 'new-refresh');
    assert.ok(refreshed.expires > Date.now());
    assert.equal(refreshed.accountId, 'acct_1');

    globalThis.fetch = async () => new Response('invalid_grant', {status: 401});

    await assert.rejects(() => chatgptRefresh(existing), /reconnect/i);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('resolveModel accepts subscription credentials without an API key', () => {
  const anthropicConfig: ModelConfig = {
    id: 'anthropic/claude-sonnet-4-6',
    name: 'Claude Sonnet 4.6',
    source: 'catalog',
    providerId: 'anthropic',
    providerName: 'Anthropic',
    adapter: 'anthropic',
    modelId: 'claude-sonnet-4-6',
    contextWindow: 200_000,
    maxOutput: 16_384,
    reasoning: {levels: ['low', 'medium', 'high'], via: 'effort'},
    effort: 'medium',
  };

  const claudeResolved = resolveModel(
    anthropicConfig,
    {subscription: {kind: 'claude-cli', configDir: '/tmp/claude'}},
    {},
  );

  assert.ok(claudeResolved.model);

  const openaiConfig: ModelConfig = {
    id: 'openai/gpt-5',
    name: 'GPT-5',
    source: 'catalog',
    providerId: 'openai',
    providerName: 'OpenAI',
    adapter: 'openai',
    modelId: 'gpt-5',
    contextWindow: 400_000,
    maxOutput: 16_384,
    reasoning: {levels: ['low', 'medium', 'high'], via: 'effort'},
    effort: 'medium',
  };

  const chatgptResolved = resolveModel(
    openaiConfig,
    {
      subscription: {
        kind: 'chatgpt-oauth',
        getAccessToken: async () => 'token',
      },
    },
    {},
  );

  assert.ok(chatgptResolved.model);
});

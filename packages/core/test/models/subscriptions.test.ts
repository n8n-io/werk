import assert from 'node:assert/strict';
import {generateKeyPairSync, sign as signData} from 'node:crypto';
import test from 'node:test';

import {
  chatgptRefresh,
  chatgptSignIn,
  claudeChildEnv,
  createChatGptFetch,
  parseChatGptOAuth,
  parseClaudeCliAuth,
  resolveModel,
} from '../../src/index.ts';
import type {ModelConfig} from '../../src/intelligence/models/model-config.ts';
import {
  resetChatGptJwksCache,
  verifyChatGptIdToken,
} from '../../src/intelligence/models/subscriptions/chatgpt-oauth.ts';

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

test('createChatGptFetch rejects non-OpenAI origins, disables redirects, and propagates 401 refresh errors', async () => {
  const seenRedirects: Array<string | undefined> = [];

  const wrapped = createChatGptFetch({
    getAccessToken: async forceRefresh => {
      if (forceRefresh) {
        throw new Error(
          'Reconnect your ChatGPT subscription in Settings → Models.',
        );
      }

      return 'expired-token';
    },
    baseFetch: async (_input, init) => {
      seenRedirects.push(init?.redirect);

      return new Response('unauthorized', {status: 401});
    },
  });

  await assert.rejects(
    () => wrapped('https://evil.example/v1/responses', {method: 'POST'}),
    /https:\/\/api\.openai\.com/,
  );

  await assert.rejects(
    () => wrapped('https://api.openai.com/v1/responses', {method: 'POST'}),
    /Reconnect your ChatGPT subscription/,
  );

  assert.deepEqual(seenRedirects, ['error']);
});

test('createChatGptFetch maps SSE error events for non-streaming calls to retryable or client statuses', async () => {
  const callWithEvent = async (payload: string) => {
    const wrapped = createChatGptFetch({
      getAccessToken: async () => 'valid-token',
      baseFetch: async () =>
        new Response(`event: error\ndata: ${payload}\n\n`, {
          status: 200,
          headers: {'content-type': 'text/event-stream'},
        }),
    });

    return wrapped('https://api.openai.com/v1/responses', {
      method: 'POST',
      body: JSON.stringify({model: 'gpt-5', input: [], stream: false}),
    });
  };

  const rateLimited = await callWithEvent(
    '{"type":"error","error":{"code":"rate_limit_exceeded","message":"Too many requests"}}',
  );

  assert.equal(rateLimited.status, 429);
  const rateBody = (await rateLimited.json()) as {
    error?: {code?: string; message?: string};
  };

  assert.equal(rateBody.error?.code, 'rate_limit_exceeded');
  assert.equal(rateBody.error?.message, 'Too many requests');

  const transient = await callWithEvent(
    '{"type":"error","code":"server_error","message":"Upstream overloaded"}',
  );

  assert.equal(transient.status, 502);
  const transientBody = (await transient.json()) as {
    error?: {code?: string; message?: string};
  };

  assert.equal(transientBody.error?.code, 'server_error');
  assert.equal(transientBody.error?.message, 'Upstream overloaded');

  const clientErr = await callWithEvent(
    '{"type":"error","code":"context_length_exceeded","message":"Too long"}',
  );

  assert.equal(clientErr.status, 400);
});

test('chatgptRefresh retains existing refresh token when omitted and accepts omitted scope', async () => {
  const existing = {
    type: 'chatgpt_oauth' as const,
    access: 'old-access',
    refresh: 'sticky-refresh',
    expires: 1000,
    accountId: 'acct_1',
    clientId: 'client_1',
    idToken: 'old-id',
  };

  const originalFetch = globalThis.fetch;

  try {
    globalThis.fetch = async () =>
      new Response(
        JSON.stringify({
          access_token: 'rotated-access',
          expires_in: 3600,
        }),
        {status: 200, headers: {'content-type': 'application/json'}},
      );

    const refreshed = await chatgptRefresh(existing);
    assert.equal(refreshed.access, 'rotated-access');
    assert.equal(refreshed.refresh, 'sticky-refresh');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

function createSignedJwt(
  privateKey: ReturnType<typeof generateKeyPairSync>['privateKey'],
  header: Record<string, unknown>,
  payload: Record<string, unknown>,
): string {
  const h = Buffer.from(JSON.stringify(header)).toString('base64url');
  const p = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const sig = signData(
    'RSA-SHA256',
    Buffer.from(`${h}.${p}`),
    privateKey,
  ).toString('base64url');

  return `${h}.${p}.${sig}`;
}

test('verifyChatGptIdToken validates RS256 signature, nbf, exp, nonce, and JWK key usage', async () => {
  const {publicKey, privateKey} = generateKeyPairSync('rsa', {
    modulusLength: 2048,
  });

  const pubJwk = publicKey.export({format: 'jwk'});
  const originalFetch = globalThis.fetch;
  resetChatGptJwksCache();

  try {
    globalThis.fetch = async () =>
      new Response(
        JSON.stringify({
          keys: [
            {...pubJwk, kid: 'enc-key', use: 'enc', alg: 'RS256'},
            {...pubJwk, kid: 'sig-key', use: 'sig', alg: 'RS256'},
          ],
        }),
        {status: 200, headers: {'content-type': 'application/json'}},
      );

    const now = Math.floor(Date.now() / 1000);
    const valid = createSignedJwt(
      privateKey,
      {alg: 'RS256', kid: 'sig-key'},
      {
        iss: 'https://auth.openai.com',
        aud: 'client_1',
        sub: 'user_123',
        nonce: 'nonce_1',
        email: 'user@example.com',
        exp: now + 300,
        nbf: now - 10,
      },
    );

    const verified = await verifyChatGptIdToken(valid, 'client_1', 'nonce_1');
    assert.equal(verified.sub, 'user_123');
    assert.equal(verified.email, 'user@example.com');

    const futureNbf = createSignedJwt(
      privateKey,
      {alg: 'RS256', kid: 'sig-key'},
      {
        iss: 'https://auth.openai.com',
        aud: 'client_1',
        sub: 'user_123',
        nonce: 'nonce_1',
        exp: now + 600,
        nbf: now + 300,
      },
    );

    await assert.rejects(
      () => verifyChatGptIdToken(futureNbf, 'client_1', 'nonce_1'),
      /not yet valid/i,
    );

    const wrongUse = createSignedJwt(
      privateKey,
      {alg: 'RS256', kid: 'enc-key'},
      {
        iss: 'https://auth.openai.com',
        aud: 'client_1',
        sub: 'user_123',
        nonce: 'nonce_1',
        exp: now + 300,
      },
    );

    await assert.rejects(
      () => verifyChatGptIdToken(wrongUse, 'client_1', 'nonce_1'),
      /Unknown ID token signing key/,
    );
  } finally {
    resetChatGptJwksCache();
    globalThis.fetch = originalFetch;
  }
});

test('chatgptSignIn settles on malformed post-state callback, maps OAuth errors, and times out cleanly', async () => {
  const controller1 = new AbortController();
  const badCallback = chatgptSignIn({
    signal: controller1.signal,
    timeoutMs: 5_000,
    openUrl: async raw => {
      const authUrl = new URL(raw);
      const redirectUri = new URL(authUrl.searchParams.get('redirect_uri')!);
      redirectUri.searchParams.set('state', authUrl.searchParams.get('state')!);
      // Missing code and client_id after matching state should reject instead of hanging.
      const res = await fetch(redirectUri);
      assert.equal(res.status, 400);
    },
  });

  await assert.rejects(() => badCallback, /callback is invalid/i);

  const controller2 = new AbortController();
  const serverErr = chatgptSignIn({
    signal: controller2.signal,
    timeoutMs: 5_000,
    openUrl: async raw => {
      const authUrl = new URL(raw);
      const redirectUri = new URL(authUrl.searchParams.get('redirect_uri')!);
      redirectUri.searchParams.set('state', authUrl.searchParams.get('state')!);
      redirectUri.searchParams.set('error', 'server_error');
      const res = await fetch(redirectUri);
      assert.equal(res.status, 400);
    },
  });

  await assert.rejects(() => serverErr, /server_error/);

  const controller3 = new AbortController();
  const timedOut = chatgptSignIn({
    signal: controller3.signal,
    timeoutMs: 40,
    openUrl: async () => {},
  });

  await assert.rejects(() => timedOut, /timed out/i);
});

import assert from 'node:assert/strict';
import {createServer, type Server} from 'node:http';
import type {AddressInfo} from 'node:net';
import {after, test} from 'node:test';

import {DESKTOP_OAUTH_REDIRECT_URI} from '@n8n-loop/protocol/constants';

import {
  createMcpOAuthProxy,
  MCP_OAUTH_PROVIDERS,
  parseMcpOAuthClients,
} from '../src/mcp-oauth-proxy';

const servers: Server[] = [];
after(async () => {
  await Promise.all(
    servers.map(s => new Promise<void>(resolve => s.close(() => resolve()))),
  );
});

async function startProxy(
  opts: Parameters<typeof createMcpOAuthProxy>[0],
): Promise<string> {
  const proxy = createMcpOAuthProxy(opts);
  const server = createServer((req, res) => {
    const match = /^\/oauth\/mcp\/([a-z0-9_-]+)\/token$/.exec(
      new URL(req.url ?? '/', 'http://host').pathname,
    );

    if (!match) {
      res.writeHead(404).end();

      return;
    }

    void proxy.handle(req, res, match[1]!);
  });

  servers.push(server);
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const {port} = server.address() as AddressInfo;

  return `http://127.0.0.1:${port}`;
}

test('parseMcpOAuthClients validates JSON and ignores unknown providers', () => {
  const parsed = parseMcpOAuthClients(
    JSON.stringify({
      google: {client_id: 'g-id', client_secret: 'g-sec'},
      github: {client_id: 'gh-id', client_secret: 'gh-sec'},
      ignored: {client_id: 'x'},
    }),
  );

  assert.deepEqual(parsed, {
    google: {client_id: 'g-id', client_secret: 'g-sec'},
    github: {client_id: 'gh-id', client_secret: 'gh-sec'},
  });

  assert.throws(() => parseMcpOAuthClients('not json'), /valid JSON/);
  assert.throws(
    () => parseMcpOAuthClients(JSON.stringify({github: {client_id: 'gh-id'}})),
    /non-empty client_id and client_secret/,
  );
});

test('authorization_code exchange attaches server secrets, strips caller credentials and unknown params', async () => {
  const seen: Array<{
    url: string;
    body: URLSearchParams;
    accept: string | null;
  }> = [];

  const baseUrl = await startProxy({
    clients: {
      github: {client_id: 'real-gh-id', client_secret: 'real-gh-secret'},
    },
    allowedRedirectUris: [DESKTOP_OAUTH_REDIRECT_URI],
    fetchFn: async (input, init) => {
      const headers = new Headers(init?.headers);
      seen.push({
        url: String(input),
        body: new URLSearchParams(String(init?.body ?? '')),
        accept: headers.get('accept'),
      });

      return new Response(
        JSON.stringify({access_token: 'ghu_123', token_type: 'bearer'}),
        {status: 200, headers: {'content-type': 'application/json'}},
      );
    },
  });

  const res = await fetch(`${baseUrl}/oauth/mcp/github/token`, {
    method: 'POST',
    headers: {'content-type': 'application/x-www-form-urlencoded'},
    body: new URLSearchParams({
      grant_type: 'authorization_code',
      code: 'code-abc',
      code_verifier: 'verifier-xyz',
      redirect_uri: DESKTOP_OAUTH_REDIRECT_URI,
      client_id: 'attacker-id',
      client_secret: 'attacker-secret',
      evil_param: 'drop-me',
    }),
  });

  assert.equal(res.status, 200);
  assert.equal(res.headers.get('cache-control'), 'no-store');
  assert.deepEqual(await res.json(), {
    access_token: 'ghu_123',
    token_type: 'bearer',
  });

  assert.equal(seen.length, 1);
  assert.equal(seen[0]!.url, MCP_OAUTH_PROVIDERS.github.tokenUrl);
  assert.equal(seen[0]!.accept, 'application/json');
  assert.equal(seen[0]!.body.get('client_id'), 'real-gh-id');
  assert.equal(seen[0]!.body.get('client_secret'), 'real-gh-secret');
  assert.equal(seen[0]!.body.get('code'), 'code-abc');
  assert.equal(seen[0]!.body.get('code_verifier'), 'verifier-xyz');
  assert.equal(seen[0]!.body.get('redirect_uri'), DESKTOP_OAUTH_REDIRECT_URI);
  assert.equal(seen[0]!.body.get('evil_param'), null);
});

test('refresh_token grant forwards refresh_token with server credentials', async () => {
  let forwardedBody: URLSearchParams | undefined;
  const baseUrl = await startProxy({
    clients: {
      google: {client_id: 'real-g-id', client_secret: 'real-g-secret'},
    },
    allowedRedirectUris: [DESKTOP_OAUTH_REDIRECT_URI],
    fetchFn: async (_input, init) => {
      forwardedBody = new URLSearchParams(String(init?.body ?? ''));

      return new Response(
        JSON.stringify({access_token: 'ya29.fresh', expires_in: 3600}),
        {status: 200},
      );
    },
  });

  const res = await fetch(`${baseUrl}/oauth/mcp/google/token`, {
    method: 'POST',
    headers: {'content-type': 'application/x-www-form-urlencoded'},
    body: new URLSearchParams({
      grant_type: 'refresh_token',
      refresh_token: '1//refresh',
    }),
  });

  assert.equal(res.status, 200);
  assert.equal(forwardedBody?.get('grant_type'), 'refresh_token');
  assert.equal(forwardedBody?.get('refresh_token'), '1//refresh');
  assert.equal(forwardedBody?.get('client_id'), 'real-g-id');
  assert.equal(forwardedBody?.get('client_secret'), 'real-g-secret');
});

test('enforces method, provider, content-type, PKCE, redirect_uri, grant_type, body size and rate limit', async () => {
  let nowMs = 1_000_000;
  const baseUrl = await startProxy({
    clients: {
      github: {client_id: 'gh-id', client_secret: 'gh-sec'},
    },
    allowedRedirectUris: [DESKTOP_OAUTH_REDIRECT_URI],
    rateLimit: {windowMs: 60_000, max: 12},
    now: () => nowMs,
    fetchFn: async () =>
      new Response(JSON.stringify({ok: true}), {status: 200}),
  });

  // Wrong method
  assert.equal(
    (await fetch(`${baseUrl}/oauth/mcp/github/token`, {method: 'GET'})).status,
    405,
  );

  // Unknown provider
  assert.equal(
    (
      await fetch(`${baseUrl}/oauth/mcp/evil/token`, {
        method: 'POST',
        headers: {'content-type': 'application/x-www-form-urlencoded'},
        body: 'grant_type=refresh_token&refresh_token=x',
      })
    ).status,
    404,
  );

  // Unconfigured provider
  assert.equal(
    (
      await fetch(`${baseUrl}/oauth/mcp/slack/token`, {
        method: 'POST',
        headers: {'content-type': 'application/x-www-form-urlencoded'},
        body: 'grant_type=refresh_token&refresh_token=x',
      })
    ).status,
    503,
  );

  // Wrong Content-Type
  assert.equal(
    (
      await fetch(`${baseUrl}/oauth/mcp/github/token`, {
        method: 'POST',
        headers: {'content-type': 'application/json'},
        body: '{}',
      })
    ).status,
    415,
  );

  // Missing PKCE code_verifier
  assert.equal(
    (
      await fetch(`${baseUrl}/oauth/mcp/github/token`, {
        method: 'POST',
        headers: {'content-type': 'application/x-www-form-urlencoded'},
        body: new URLSearchParams({
          grant_type: 'authorization_code',
          code: 'abc',
          redirect_uri: DESKTOP_OAUTH_REDIRECT_URI,
        }),
      })
    ).status,
    400,
  );

  // Disallowed redirect_uri
  assert.equal(
    (
      await fetch(`${baseUrl}/oauth/mcp/github/token`, {
        method: 'POST',
        headers: {'content-type': 'application/x-www-form-urlencoded'},
        body: new URLSearchParams({
          grant_type: 'authorization_code',
          code: 'abc',
          code_verifier: 'xyz',
          redirect_uri: 'https://attacker.example/cb',
        }),
      })
    ).status,
    400,
  );

  // Unsupported grant_type
  assert.equal(
    (
      await fetch(`${baseUrl}/oauth/mcp/github/token`, {
        method: 'POST',
        headers: {'content-type': 'application/x-www-form-urlencoded'},
        body: new URLSearchParams({grant_type: 'client_credentials'}),
      })
    ).status,
    400,
  );

  // Oversized body (> 4096 bytes)
  assert.equal(
    (
      await fetch(`${baseUrl}/oauth/mcp/github/token`, {
        method: 'POST',
        headers: {'content-type': 'application/x-www-form-urlencoded'},
        body: `grant_type=refresh_token&refresh_token=${'a'.repeat(5000)}`,
      })
    ).status,
    413,
  );

  // Rate limit kicks in after max requests from the same IP
  const rlBase = await startProxy({
    clients: {github: {client_id: 'gh-id', client_secret: 'gh-sec'}},
    allowedRedirectUris: [DESKTOP_OAUTH_REDIRECT_URI],
    rateLimit: {windowMs: 60_000, max: 2},
    now: () => nowMs,
    fetchFn: async () =>
      new Response(JSON.stringify({ok: true}), {status: 200}),
  });

  const post = () =>
    fetch(`${rlBase}/oauth/mcp/github/token`, {
      method: 'POST',
      headers: {'content-type': 'application/x-www-form-urlencoded'},
      body: 'grant_type=refresh_token&refresh_token=r1',
    });

  assert.equal((await post()).status, 200);
  assert.equal((await post()).status, 200);
  const limited = await post();
  assert.equal(limited.status, 429);
  assert.ok(Number(limited.headers.get('retry-after')) >= 1);

  nowMs += 61_000;
  assert.equal((await post()).status, 200);
});

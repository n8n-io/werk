import assert from 'node:assert/strict';
import {
  chmodSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import {createServer} from 'node:http';
import type {AddressInfo} from 'node:net';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';

import {
  claudeChildEnv,
  claudeMessagesUrl,
  createClaudeCodeFetch,
  isAnthropicDefaultUpstream,
  isClaudeOAuthBearer,
  normalizeClaudeUpstream,
  readClaudeUserConfig,
  resolveModel,
} from '../../src/index.ts';
import type {ModelConfig} from '../../src/intelligence/models/model-config.ts';

function makeFakeClaudeCli(dir: string, scriptBody: string): string {
  const mjs = join(dir, 'fake-claude.mjs');
  writeFileSync(mjs, `#!/usr/bin/env node\n${scriptBody}\n`, 'utf8');

  if (process.platform === 'win32') {
    const cmd = join(dir, 'fake-claude.cmd');
    writeFileSync(
      cmd,
      `@echo off\r\n"${process.execPath}" "${mjs}" %*\r\n`,
      'utf8',
    );

    return cmd;
  }

  chmodSync(mjs, 0o755);

  return mjs;
}

test('normalizeClaudeUpstream and claudeMessagesUrl handle trailing slashes, /v1, path prefixes, and queries', () => {
  assert.equal(
    normalizeClaudeUpstream('https://gateway.corp/anthropic/'),
    'https://gateway.corp/anthropic',
  );

  assert.equal(
    normalizeClaudeUpstream('http://[::1]:4000/'),
    'http://[::1]:4000',
  );

  assert.equal(
    claudeMessagesUrl('https://gateway.corp/', ''),
    'https://gateway.corp/v1/messages',
  );

  assert.equal(
    claudeMessagesUrl('https://gateway.corp/anthropic', '?beta=true'),
    'https://gateway.corp/anthropic/v1/messages?beta=true',
  );

  assert.equal(
    claudeMessagesUrl('https://gateway.corp/anthropic/v1/', '?beta=true'),
    'https://gateway.corp/anthropic/v1/messages?beta=true',
  );

  assert.throws(
    () => normalizeClaudeUpstream('http://gateway.corp'),
    /HTTPS or a loopback/,
  );

  assert.equal(isAnthropicDefaultUpstream('https://api.anthropic.com'), true);
  assert.equal(
    isAnthropicDefaultUpstream('https://api.anthropic.com:443'),
    true,
  );

  assert.equal(isAnthropicDefaultUpstream('https://gateway.corp'), false);
  assert.equal(isClaudeOAuthBearer('Bearer sk-ant-oat01-secret'), true);
  assert.equal(isClaudeOAuthBearer('Bearer sk-ant-api03-key'), false);
  assert.equal(isClaudeOAuthBearer(undefined), false);
});

test('readClaudeUserConfig reads ANTHROPIC_BASE_URL from settings.json, overrides process env, and detects unsupported cloud backends', () => {
  const dir = mkdtempSync(join(tmpdir(), 'claude-user-cfg-'));

  try {
    writeFileSync(
      join(dir, 'settings.json'),
      JSON.stringify({
        env: {
          ANTHROPIC_BASE_URL: 'https://gateway.internal/anthropic/v1/',
        },
      }),
      'utf8',
    );

    const cfg = readClaudeUserConfig({
      configDir: dir,
      env: {
        HOME: dir,
        ANTHROPIC_BASE_URL: 'https://env-fallback.example.com',
      },
    });

    assert.equal(cfg.hasSettingsFile, true);
    assert.equal(cfg.baseURL, 'https://gateway.internal/anthropic/v1/');
    assert.equal(cfg.upstream, 'https://gateway.internal/anthropic/v1');
    assert.equal(cfg.unsupportedBackend, undefined);

    writeFileSync(
      join(dir, 'settings.json'),
      JSON.stringify({env: {CLAUDE_CODE_USE_BEDROCK: '1'}}),
      'utf8',
    );

    const bedrock = readClaudeUserConfig({configDir: dir, env: {HOME: dir}});
    assert.equal(bedrock.unsupportedBackend, 'bedrock');

    const vertex = readClaudeUserConfig({
      configDir: join(dir, 'missing'),
      env: {HOME: dir, CLAUDE_CODE_USE_VERTEX: 'true'},
    });

    assert.equal(vertex.unsupportedBackend, 'vertex');
    assert.equal(vertex.hasSettingsFile, false);
    assert.equal(vertex.upstream, 'https://api.anthropic.com');
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
});

test('claudeChildEnv in user-config mode preserves auth/proxy vars while stripping Werk secrets and OAuth tokens', () => {
  const env = claudeChildEnv('/custom/claude-dir', {
    mode: 'user-config',
    env: {
      HOME: '/Users/tester',
      LOOP_SECRET: 'must-strip',
      ROKURA_TOKEN: 'must-strip',
      DATABASE_URL: 'postgres://secret',
      CLAUDE_CODE_OAUTH_TOKEN: 'sk-ant-oat01-must-strip',
      ANTHROPIC_BASE_URL: 'https://gateway.internal',
      ANTHROPIC_API_KEY: 'sk-ant-api03-keep',
      ANTHROPIC_AUTH_TOKEN: 'gateway-token-keep',
      ANTHROPIC_CUSTOM_HEADERS: 'x-team: platform',
      HTTPS_PROXY: 'http://proxy.internal:8080',
      NODE_EXTRA_CA_CERTS: '/etc/ssl/corp-ca.pem',
    },
  });

  assert.equal(env.LOOP_SECRET, undefined);
  assert.equal(env.ROKURA_TOKEN, undefined);
  assert.equal(env.DATABASE_URL, undefined);
  assert.equal(env.CLAUDE_CODE_OAUTH_TOKEN, undefined);
  assert.equal(env.ANTHROPIC_BASE_URL, undefined);
  assert.equal(env.ANTHROPIC_API_KEY, 'sk-ant-api03-keep');
  assert.equal(env.ANTHROPIC_AUTH_TOKEN, 'gateway-token-keep');
  assert.equal(env.ANTHROPIC_CUSTOM_HEADERS, 'x-team: platform');
  assert.equal(env.HTTPS_PROXY, 'http://proxy.internal:8080');
  assert.equal(env.NODE_EXTRA_CA_CERTS, '/etc/ssl/corp-ca.pem');
  assert.equal(env.CLAUDE_CONFIG_DIR, '/custom/claude-dir');

  const relEnv = claudeChildEnv('./work-claude', {
    mode: 'user-config',
    env: {HOME: '/Users/tester'},
  });

  assert.equal(relEnv.CLAUDE_CONFIG_DIR?.startsWith('./'), false);
  assert.ok(relEnv.CLAUDE_CONFIG_DIR?.endsWith('work-claude'));
});

test('createClaudeCodeFetch in user-config mode loads user settings, disables hooks, routes through relay to custom /v1 gateway, and skips claude.ai login', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'claude-user-fetch-'));
  const received: Array<{
    url: string;
    headers: Record<string, string | string[] | undefined>;
  }> = [];

  const server = createServer((req, res) => {
    received.push({url: req.url ?? '', headers: req.headers});
    res.writeHead(200, {'content-type': 'text/event-stream'});
    res.end(
      [
        'event: message_start',
        'data: {"type":"message_start","message":{"id":"msg_test","type":"message","role":"assistant","model":"claude-sonnet-4-5","content":[],"stop_reason":null,"stop_sequence":null,"usage":{"input_tokens":1,"output_tokens":0}}}',
        '',
        'event: content_block_start',
        'data: {"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}',
        '',
        'event: content_block_delta',
        'data: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"ok from gateway"}}',
        '',
        'event: content_block_stop',
        'data: {"type":"content_block_stop","index":0}',
        '',
        'event: message_delta',
        'data: {"type":"message_delta","delta":{"stop_reason":"end_turn","stop_sequence":null},"usage":{"output_tokens":3}}',
        '',
        'event: message_stop',
        'data: {"type":"message_stop"}',
        '',
      ].join('\n'),
    );
  });

  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as AddressInfo).port;
  const gatewayBase = `http://127.0.0.1:${port}/proxy/v1/`;

  try {
    writeFileSync(
      join(dir, 'settings.json'),
      JSON.stringify({env: {ANTHROPIC_BASE_URL: gatewayBase}}),
      'utf8',
    );

    const capturedFile = join(dir, 'captured.json');
    const cli = makeFakeClaudeCli(
      dir,
      `
      import {readFileSync, writeFileSync} from 'node:fs';
      const args = process.argv.slice(2);
      if (args.includes('--version')) {
        console.log('2.1.300 (Claude Code)');
        process.exit(0);
      }
      if (args[0] === 'auth') {
        console.error('auth status must not be called in user-config mode');
        process.exit(99);
      }
      const settingsIdx = args.indexOf('--settings');
      const settingsJson = settingsIdx >= 0 ? JSON.parse(readFileSync(args[settingsIdx + 1], 'utf8')) : null;
      const sourcesIdx = args.indexOf('--setting-sources');
      const settingSources = sourcesIdx >= 0 ? args[sourcesIdx + 1] : null;
      writeFileSync(${JSON.stringify(capturedFile)}, JSON.stringify({settingSources, settingsJson}));
      const relayBase = settingsJson?.env?.ANTHROPIC_BASE_URL ?? process.env.ANTHROPIC_BASE_URL;
      const res = await fetch(relayBase + '/v1/messages', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-api-key': 'sk-ant-api03-gateway',
          'x-custom-corp': 'yes',
        },
        body: JSON.stringify({
          model: 'claude-sonnet-4-5',
          max_tokens: 16,
          messages: [{role: 'user', content: [{type: 'text', text: 'hi'}]}],
        }),
      });
      const body = await res.text();
      console.log(JSON.stringify({type: 'result', result: body}));
      `,
    );

    const claudeFetch = createClaudeCodeFetch({
      mode: 'user-config',
      configDir: dir,
      command: cli,
    });

    const response = await claudeFetch(
      'https://api.anthropic.com/v1/messages',
      {
        method: 'POST',
        headers: {'content-type': 'application/json'},
        body: JSON.stringify({
          model: 'claude-sonnet-4-5',
          max_tokens: 16,
          messages: [{role: 'user', content: 'hi'}],
        }),
      },
    );

    assert.equal(response.status, 200);
    const json = (await response.json()) as {content: Array<{text: string}>};
    assert.equal(json.content[0]?.text, 'ok from gateway');

    const captured = JSON.parse(readFileSync(capturedFile, 'utf8')) as {
      settingSources: string;
      settingsJson: {
        disableAllHooks?: boolean;
        env?: {ANTHROPIC_BASE_URL?: string};
      };
    };

    assert.equal(captured.settingSources, 'user');
    assert.equal(captured.settingsJson.disableAllHooks, true);
    assert.match(
      captured.settingsJson.env?.ANTHROPIC_BASE_URL ?? '',
      /^http:\/\/127\.0\.0\.1:/,
    );

    assert.equal(received.length, 1);
    assert.equal(received[0]?.url, '/proxy/v1/messages');
    assert.equal(received[0]?.headers['x-api-key'], 'sk-ant-api03-gateway');
    assert.equal(received[0]?.headers['x-custom-corp'], 'yes');
  } finally {
    server.close();
    rmSync(dir, {recursive: true, force: true});
  }
});

test('createClaudeCodeFetch blocks sending Claude OAuth subscription Bearer tokens to custom endpoints', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'claude-oauth-block-'));
  let upstreamHits = 0;

  const server = createServer((_req, res) => {
    upstreamHits++;
    res.writeHead(200, {'content-type': 'application/json'});
    res.end('{}');
  });

  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as AddressInfo).port;

  try {
    writeFileSync(
      join(dir, 'settings.json'),
      JSON.stringify({env: {ANTHROPIC_BASE_URL: `http://127.0.0.1:${port}`}}),
      'utf8',
    );

    const cli = makeFakeClaudeCli(
      dir,
      `
      const args = process.argv.slice(2);
      if (args.includes('--version')) {
        console.log('2.1.300 (Claude Code)');
        process.exit(0);
      }
      const res = await fetch(process.env.ANTHROPIC_BASE_URL + '/v1/messages', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: 'Bearer sk-ant-oat01-leaked-subscription-token',
        },
        body: JSON.stringify({
          model: 'claude-sonnet-4-5',
          max_tokens: 16,
          messages: [{role: 'user', content: [{type: 'text', text: 'hi'}]}],
        }),
      });
      await res.text();
      `,
    );

    const claudeFetch = createClaudeCodeFetch({
      mode: 'user-config',
      configDir: dir,
      command: cli,
    });

    const response = await claudeFetch(
      'https://api.anthropic.com/v1/messages',
      {
        method: 'POST',
        headers: {'content-type': 'application/json'},
        body: JSON.stringify({
          model: 'claude-sonnet-4-5',
          max_tokens: 16,
          messages: [{role: 'user', content: 'hi'}],
        }),
      },
    );

    assert.equal(response.status, 403);
    const body = await response.text();
    assert.match(body, /Blocked sending Claude subscription OAuth credentials/);
    assert.equal(upstreamHits, 0);
  } finally {
    server.close();
    rmSync(dir, {recursive: true, force: true});
  }
});

test('createClaudeCodeFetch rejects Bedrock/Vertex/Foundry user config before spawning CLI', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'claude-bedrock-reject-'));

  try {
    writeFileSync(
      join(dir, 'settings.json'),
      JSON.stringify({env: {CLAUDE_CODE_USE_BEDROCK: '1'}}),
      'utf8',
    );

    const claudeFetch = createClaudeCodeFetch({
      mode: 'user-config',
      configDir: dir,
      command: '/nonexistent/should-not-spawn',
    });

    await assert.rejects(
      () =>
        claudeFetch('https://api.anthropic.com/v1/messages', {
          method: 'POST',
          body: JSON.stringify({model: 'claude-sonnet-4-5', messages: []}),
        }),
      /Amazon Bedrock/,
    );
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
});

test('resolveModel marks claude-cli plan as subscription but leaves claude-cli user-config unflagged for metering', () => {
  const cfg: ModelConfig = {
    id: 'claude-cli-config/claude-sonnet-4-5',
    source: 'catalog',
    providerId: 'anthropic',
    providerName: 'Anthropic',
    modelId: 'claude-sonnet-4-5',
    name: 'Claude Sonnet 4.5',
    adapter: 'anthropic',
    contextWindow: 200_000,
    maxOutput: 8192,
    reasoning: null,
    effort: null,
  };

  const userConfigResolved = resolveModel(cfg, {
    subscription: {kind: 'claude-cli', mode: 'user-config'},
  });

  assert.equal(userConfigResolved.subscription, undefined);

  const planResolved = resolveModel(cfg, {
    subscription: {kind: 'claude-cli', mode: 'plan'},
  });

  assert.equal(planResolved.subscription, true);
});

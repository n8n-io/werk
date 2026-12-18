import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {chmodSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';

import {generateText, wrapLanguageModel} from 'ai';
import {MockLanguageModelV4} from 'ai/test';

import {
  claudeChildEnv,
  claudeCliRefresh,
  claudePickerModels,
  createClaudeCodeFetch,
  discoverClaudeSubscriptionModels,
  parseClaudeCliAuth,
  resolveModel,
  setUsageMeter,
  type UsageMeter,
} from '../../src/index.ts';
import type {ModelConfig} from '../../src/intelligence/models/model-config.ts';
import {meteringMiddleware} from '../../src/intelligence/models/usage/meter.ts';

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

test('resolveModel accepts Claude subscription credentials without an API key', () => {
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
});

function createFakeClaudeScript(dir: string): string {
  const scriptPath = join(dir, 'claude');

  writeFileSync(
    scriptPath,
    `#!/usr/bin/env node
const readline = require('node:readline');
const args = process.argv.slice(2);
if (args.includes('--version')) {
  console.log('2.1.120 (Claude Code)');
  process.exit(0);
}
if (args[0] === 'auth' && args[1] === 'status') {
  console.log(JSON.stringify({loggedIn: true, authMethod: 'claude.ai', email: 'user@example.com', subscriptionType: 'max'}));
  process.exit(0);
}
const baseUrl = process.env.ANTHROPIC_BASE_URL;
const fs = require('node:fs');
const settingsIdx = args.indexOf('--settings');
const settings = settingsIdx >= 0 ? JSON.parse(fs.readFileSync(args[settingsIdx + 1], 'utf8')) : {};
const extra = JSON.parse((settings.env && settings.env.CLAUDE_CODE_EXTRA_BODY) || process.env.CLAUDE_CODE_EXTRA_BODY || '{}');
const rl = readline.createInterface({input: process.stdin});
const frames = [];
rl.on('line', line => {
  if (!line.trim()) return;
  const frame = JSON.parse(line);
  frames.push(frame);
  if (frame.type === 'user' && frame.shouldQuery === false) {
    process.stdout.write(JSON.stringify({type: 'result', num_turns: 0}) + '\\n');
  }
});
rl.on('close', async () => {
  try {
    const body = {
      model: 'claude-sonnet-4-6',
      max_tokens: 1024,
      stream: true,
      ...extra,
      messages: frames
        .filter(f => f.type === 'user' || f.type === 'assistant')
        .map(f => ({role: f.message.role, content: f.message.content})),
    };
    const res = await fetch(baseUrl + '/v1/messages', {
      method: 'POST',
      headers: {'content-type': 'application/json', 'anthropic-version': '2023-06-01'},
      body: JSON.stringify(body),
    });
    const text = await res.text();
    if (res.status === 200) {
      process.stdout.write(JSON.stringify({type: 'stream_event', event: {type: 'message_stop'}}) + '\\n');
    }
    process.exit(res.status === 200 ? 0 : 1);
  } catch (err) {
    process.stderr.write(String(err));
    process.exit(1);
  }
});
`,
    'utf8',
  );

  chmodSync(scriptPath, 0o755);

  return scriptPath;
}

test('createClaudeCodeFetch returns JSON when stream is omitted, SSE when stream is true, forwards options, and surfaces truncated/dropped streams', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'loop-claude-sub-test-'));
  const fakeCli = createFakeClaudeScript(dir);
  let mode: 'ok' | 'truncated' | 'drop' = 'ok';
  let lastUpstreamBody: Record<string, unknown> | undefined;

  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    lastUpstreamBody = JSON.parse(
      Buffer.concat(chunks).toString('utf8'),
    ) as Record<string, unknown>;

    res.writeHead(200, {'content-type': 'text/event-stream'});
    res.write(
      `event: message_start\ndata: ${JSON.stringify({
        type: 'message_start',
        message: {
          id: 'msg_test',
          type: 'message',
          role: 'assistant',
          model: 'claude-sonnet-4-6',
          content: [],
          stop_reason: null,
          usage: {input_tokens: 10, output_tokens: 1},
        },
      })}\n\n`,
    );

    res.write(
      `event: content_block_start\ndata: ${JSON.stringify({
        type: 'content_block_start',
        index: 0,
        content_block: {type: 'text', text: ''},
      })}\n\n`,
    );

    res.write(
      `event: content_block_delta\ndata: ${JSON.stringify({
        type: 'content_block_delta',
        index: 0,
        delta: {type: 'text_delta', text: 'hello'},
      })}\n\n`,
    );

    if (mode === 'drop') {
      res.flushHeaders();
      setTimeout(() => res.socket?.destroy(), 25);

      return;
    }

    if (mode === 'truncated') {
      res.end();

      return;
    }

    res.write(
      `event: message_delta\ndata: ${JSON.stringify({
        type: 'message_delta',
        delta: {stop_reason: 'end_turn'},
        usage: {output_tokens: 5},
      })}\n\n`,
    );

    res.write(
      `event: message_stop\ndata: ${JSON.stringify({type: 'message_stop'})}\n\n`,
    );

    res.end();
  });

  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const upstream = `http://127.0.0.1:${address.port}`;

  try {
    const claudeFetch = createClaudeCodeFetch({
      command: fakeCli,
      upstream,
      startTimeoutMs: 10_000,
    });

    // 1. Omitted stream (generateText / testModelConnection) returns assembled JSON, not SSE, and forwards extra params.
    mode = 'ok';
    const jsonRes = await claudeFetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      body: JSON.stringify({
        model: 'claude-sonnet-4-6',
        max_tokens: 64,
        temperature: 0.2,
        stop_sequences: ['STOP'],
        tool_choice: {type: 'auto'},
        messages: [{role: 'user', content: 'hi'}],
      }),
    });

    assert.equal(jsonRes.status, 200);
    assert.match(
      jsonRes.headers.get('content-type') ?? '',
      /application\/json/,
    );

    const assembled = (await jsonRes.json()) as {
      id: string;
      content: Array<{type: string; text?: string}>;
      stop_reason: string;
    };

    assert.equal(assembled.id, 'msg_test');
    assert.equal(assembled.content[0]?.text, 'hello');
    assert.equal(assembled.stop_reason, 'end_turn');
    assert.equal(lastUpstreamBody?.temperature, 0.2);
    assert.deepEqual(lastUpstreamBody?.stop_sequences, ['STOP']);
    assert.deepEqual(lastUpstreamBody?.tool_choice, {type: 'auto'});

    // 2. stream: true returns text/event-stream SSE.
    const sseRes = await claudeFetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      body: JSON.stringify({
        model: 'claude-sonnet-4-6',
        max_tokens: 64,
        stream: true,
        messages: [{role: 'user', content: 'hi'}],
      }),
    });

    assert.equal(sseRes.status, 200);
    assert.match(
      sseRes.headers.get('content-type') ?? '',
      /text\/event-stream/,
    );

    const sseBody = await sseRes.text();
    assert.match(sseBody, /message_stop/);

    // 3. Non-streaming truncated SSE (no message_stop) throws instead of returning HTTP 200.
    mode = 'truncated';
    await assert.rejects(
      () =>
        claudeFetch('https://api.anthropic.com/v1/messages', {
          method: 'POST',
          body: JSON.stringify({
            model: 'claude-sonnet-4-6',
            max_tokens: 64,
            messages: [{role: 'user', content: 'hi'}],
          }),
        }),
      /ended unexpectedly/i,
    );

    // 4. Streaming upstream socket reset surfaces an error to the stream consumer rather than clean EOF.
    mode = 'drop';
    const droppedRes = await claudeFetch(
      'https://api.anthropic.com/v1/messages',
      {
        method: 'POST',
        body: JSON.stringify({
          model: 'claude-sonnet-4-6',
          max_tokens: 64,
          stream: true,
          messages: [{role: 'user', content: 'hi'}],
        }),
      },
    );

    await assert.rejects(() => droppedRes.text());
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
    rmSync(dir, {recursive: true, force: true});
  }
});

test('meteringMiddleware records explicit zero cost for subscription calls so downstream does not re-price them', async t => {
  t.after(() => setUsageMeter(undefined));
  const recorded: Array<Parameters<UsageMeter['record']>[0]> = [];
  setUsageMeter({
    record: entry => void recorded.push(entry),
    priceOf: () => null,
  });

  const config: ModelConfig = {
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
    price: {input: 3, output: 15},
  };

  const model = wrapLanguageModel({
    model: new MockLanguageModelV4({
      doGenerate: {
        content: [{type: 'text', text: 'ok'}],
        finishReason: {unified: 'stop', raw: 'end_turn'},
        usage: {
          inputTokens: {total: 100, noCache: 100, cacheRead: 0, cacheWrite: 0},
          outputTokens: {total: 50, text: 50, reasoning: 0},
        },
        warnings: [],
      },
    }),
    middleware: meteringMiddleware(config, {subscription: true}),
  });

  await generateText({model, prompt: 'hi'});

  assert.equal(recorded.length, 1);
  assert.deepEqual(recorded[0]?.cost, {
    input: 0,
    cacheRead: 0,
    cacheWrite: 0,
    output: 0,
    total: 0,
    estimated: false,
  });
});

test('claudePickerModels and discoverClaudeSubscriptionModels filter catalog models, and claudeCliRefresh updates metadata or rejects account switches', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'loop-claude-picker-'));
  const scriptPath = join(dir, 'fake-claude.mjs');
  writeFileSync(
    scriptPath,
    `#!/usr/bin/env node
const args = process.argv.slice(2);
if (args[0] === 'auth' && args[1] === 'status') {
  console.log(JSON.stringify({
    loggedIn: true,
    authMethod: 'claude.ai',
    email: process.env.FAKE_EMAIL || 'alice@example.com',
    subscriptionType: process.env.FAKE_PLAN || 'max',
  }));
  process.exit(0);
}
let buf = '';
process.stdin.on('data', chunk => {
  buf += chunk.toString();
  if (!buf.includes('\\n')) return;
  console.log(JSON.stringify({
    type: 'control_response',
    response: {
      response: {
        models: [
          {
            value: 'sonnet',
            resolvedModel: 'claude-sonnet-4-6',
            displayName: (process.env.DISABLE_TELEMETRY || '') + ':' + (process.env.CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC || ''),
          },
          {value: 'haiku', resolvedModel: 'claude-haiku-4-5', displayName: 'Haiku 4.5'},
        ],
      },
    },
  }));
  process.exit(0);
});
`,
    'utf8',
  );

  chmodSync(scriptPath, 0o755);

  const prevDisableTelemetry = process.env.DISABLE_TELEMETRY;
  const prevDisableTraffic =
    process.env.CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC;

  try {
    delete process.env.DISABLE_TELEMETRY;
    delete process.env.CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC;
    const picker = await claudePickerModels(undefined, {command: scriptPath});
    assert.equal(picker?.length, 2);
    assert.equal(picker?.[0]?.resolvedModel, 'claude-sonnet-4-6');
    assert.equal(picker?.[0]?.displayName, ':');

    process.env.DISABLE_TELEMETRY = '1';
    process.env.CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC = '1';
    const optOutPicker = await claudePickerModels(undefined, {
      command: scriptPath,
    });

    assert.equal(optOutPicker?.[0]?.displayName, '1:1');

    const catalog = {
      anthropic: {
        id: 'anthropic',
        name: 'Anthropic',
        adapter: 'anthropic' as const,
        env: ['ANTHROPIC_API_KEY'],
        models: [
          {
            id: 'claude-opus-4-6',
            providerId: 'anthropic',
            name: 'Claude Opus 4.6',
            contextWindow: 200_000,
            maxOutput: 16_384,
            reasoning: {
              levels: ['low', 'medium', 'high'],
              via: 'effort' as const,
            },
            releaseDate: '2026-01-01',
            input: ['text'] as Array<'text'>,
          },
          {
            id: 'claude-sonnet-4-6',
            providerId: 'anthropic',
            name: 'Claude Sonnet 4.6',
            contextWindow: 200_000,
            maxOutput: 16_384,
            reasoning: {
              levels: ['low', 'medium', 'high'],
              via: 'effort' as const,
            },
            releaseDate: '2026-01-01',
            input: ['text'] as Array<'text'>,
          },
        ],
      },
    };

    const discovered = await discoverClaudeSubscriptionModels(
      undefined,
      catalog,
      {command: scriptPath},
    );

    assert.deepEqual(
      discovered?.map(m => m.id),
      ['claude-sonnet-4-6'],
    );

    const aliceAccountId = createHash('sha256')
      .update('alice@example.com')
      .digest('hex')
      .slice(0, 32);

    const refreshed = await claudeCliRefresh(
      {
        type: 'claude_cli',
        accountId: aliceAccountId,
        email: 'alice@example.com',
        plan: 'pro',
      },
      undefined,
      scriptPath,
    );

    assert.equal(refreshed.plan, 'max');
    assert.equal(refreshed.accountId, aliceAccountId);

    await assert.rejects(
      () =>
        claudeCliRefresh(
          {
            type: 'claude_cli',
            accountId: 'bob@example.com',
            email: 'bob@example.com',
            plan: 'pro',
          },
          undefined,
          scriptPath,
        ),
      /different account/i,
    );
  } finally {
    if (prevDisableTelemetry === undefined) {
      delete process.env.DISABLE_TELEMETRY;
    } else {
      process.env.DISABLE_TELEMETRY = prevDisableTelemetry;
    }

    if (prevDisableTraffic === undefined) {
      delete process.env.CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC;
    } else {
      process.env.CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC = prevDisableTraffic;
    }

    rmSync(dir, {recursive: true, force: true});
  }
});

import assert from 'node:assert/strict';
import test from 'node:test';

import {
  claudeChildEnv,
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

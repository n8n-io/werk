import assert from 'node:assert/strict';
import {describe, it} from 'node:test';

import {BIFROST_PROVIDER_ID} from '../../src/intelligence/models/bifrost.ts';
import {OPENCODE_GO_PROVIDER_ID} from '../../src/intelligence/models/catalog.ts';
import {
  providerHeadersFor,
  sessionIdForTags,
} from '../../src/intelligence/models/headers.ts';
import type {ModelConfig} from '../../src/intelligence/models/model-config.ts';
import {resolveModel} from '../../src/intelligence/models/resolve-model.ts';

const openCodeGoConfig: ModelConfig = {
  id: `${OPENCODE_GO_PROVIDER_ID}/test-model`,
  source: 'catalog',
  providerId: OPENCODE_GO_PROVIDER_ID,
  providerName: 'OpenCode Go',
  modelId: 'test-model',
  name: 'Test Model',
  adapter: 'openai-compatible',
  baseURL: 'https://opencode.ai/inference/go/openai/v1',
  contextWindow: 128_000,
  maxOutput: 4096,
  reasoning: null,
  effort: null,
};

describe('provider header builders', () => {
  it('returns no headers for unknown providers', () => {
    assert.deepEqual(
      providerHeadersFor('other', {tags: {threadId: 't-1'}}),
      {},
    );
  });

  it('adds x-bf-vk for Bifrost when an API key is present', () => {
    assert.deepEqual(
      providerHeadersFor(BIFROST_PROVIDER_ID, {apiKey: 'sk-bf-123'}),
      {'x-bf-vk': 'sk-bf-123'},
    );

    assert.deepEqual(providerHeadersFor(BIFROST_PROVIDER_ID), {});
  });

  it('adds x-opencode-session and user-agent for OpenCode Go', () => {
    const headers = providerHeadersFor(OPENCODE_GO_PROVIDER_ID, {
      tags: {threadId: 'thread-42'},
    });

    assert.equal(headers['x-opencode-session'], 'thread-42');
    assert.equal(headers['user-agent'], 'n8n-loop/1.0');
  });

  it('derives stable session IDs from tags and falls back to a UUID', () => {
    assert.equal(sessionIdForTags({threadId: 't-1', botId: 'b-1'}), 't-1');
    assert.equal(sessionIdForTags({botId: 'b-1', agentId: 'a-1'}), 'bot-b-1');
    assert.equal(sessionIdForTags({agentId: 'a-1'}), 'agent-a-1');

    const first = sessionIdForTags({});
    const second = sessionIdForTags({});
    assert.ok(first.length > 0);
    assert.notEqual(first, second);
  });

  it('sends x-opencode-session and user-agent on outgoing requests via resolveModel', async () => {
    const captured: Headers[] = [];
    const originalFetch = globalThis.fetch;

    globalThis.fetch = async (_input, init) => {
      captured.push(new Headers(init?.headers));

      return new Response(
        JSON.stringify({
          id: 'chatcmpl-test',
          object: 'chat.completion',
          created: 0,
          model: 'test-model',
          choices: [
            {
              index: 0,
              message: {role: 'assistant', content: 'OK'},
              finish_reason: 'stop',
            },
          ],
          usage: {prompt_tokens: 1, completion_tokens: 1, total_tokens: 2},
        }),
        {status: 200, headers: {'content-type': 'application/json'}},
      );
    };

    try {
      const sameThreadA = resolveModel(
        openCodeGoConfig,
        {model: 'test-key'},
        {},
        {},
        {threadId: 'thread-abc'},
      );

      const sameThreadB = resolveModel(
        openCodeGoConfig,
        {model: 'test-key'},
        {},
        {},
        {threadId: 'thread-abc'},
      );

      const standalone = resolveModel(openCodeGoConfig, {model: 'test-key'});

      for (const resolved of [sameThreadA, sameThreadB, standalone]) {
        assert.ok(typeof resolved.model !== 'string');
        await resolved.model.doGenerate({
          prompt: [{role: 'user', content: [{type: 'text', text: 'hi'}]}],
        });
      }

      assert.equal(captured.length, 3);
      assert.equal(captured[0]!.get('x-opencode-session'), 'thread-abc');
      assert.equal(captured[1]!.get('x-opencode-session'), 'thread-abc');
      assert.match(captured[0]!.get('user-agent') ?? '', /^n8n-loop\/1\.0\b/);
      assert.ok(captured[2]!.get('x-opencode-session'));
      assert.notEqual(captured[2]!.get('x-opencode-session'), 'thread-abc');
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});

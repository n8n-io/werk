import assert from 'node:assert/strict';
import test from 'node:test';

import type {ModelConfig} from '@n8n-werk/core';

import {threadEffort} from '../src/runtime.ts';
import {chooseModel} from '../src/threads/thread-defaults.ts';

function makeModel(overrides: Partial<ModelConfig>): ModelConfig {
  return {
    id: 'custom/local-1',
    source: 'custom',
    providerId: 'custom',
    providerName: 'Custom',
    modelId: 'local-1',
    name: 'Local 1',
    adapter: 'openai-compatible',
    contextWindow: 128_000,
    maxOutput: 0,
    reasoning: null,
    effort: null,
    ...overrides,
  };
}

function makeSettings(models: ModelConfig[]) {
  return {
    models,
    favoriteModels: [],
    modelFor: (id: string | null | undefined) =>
      models.find(m => m.id === id) ?? models[0],
  };
}

test('chooseModel accepts explicit effort and same-model child inheritance on unlisted generic OpenAI-compatible models', () => {
  const local = makeModel({id: 'ollama/qwen3:32b', providerId: 'ollama'});
  const settings = makeSettings([local]);

  const explicit = chooseModel(settings, undefined, {
    model: local.id,
    effort: 'high',
  });

  assert.equal(explicit.effort, 'high');

  // Child thread on the same model requesting only a context limit inherits parent's explicit effort.
  const inherited = chooseModel(
    settings,
    {modelId: local.id, effort: 'high', contextLimit: 128_000},
    {contextLimit: 64_000},
  );

  assert.equal(inherited.effort, 'high');
  assert.equal(inherited.contextLimit, 64_000);
});

test('chooseModel rejects unlisted effort for OpenRouter, DeepSeek, and non-OpenAI-compatible models without reasoning', () => {
  const openrouter = makeModel({
    id: 'openrouter/vendor/plain',
    providerId: 'openrouter',
    name: 'OR Plain',
  });

  const deepseek = makeModel({
    id: 'deepseek/deepseek-chat',
    providerId: 'deepseek',
    name: 'DeepSeek Plain',
  });

  const openai = makeModel({
    id: 'openai/gpt-4o',
    providerId: 'openai',
    adapter: 'openai',
    name: 'GPT-4o',
  });

  for (const model of [openrouter, deepseek, openai]) {
    assert.throws(
      () =>
        chooseModel(makeSettings([model]), undefined, {
          model: model.id,
          effort: 'high',
        }),
      /has no reasoning effort to set/,
    );
  }
});

test('threadEffort does not apply stale effort to a fallback unlisted OpenAI-compatible model after model removal', () => {
  const replacement = makeModel({id: 'custom/replacement'});

  // Same model: explicit thread effort is kept.
  assert.equal(threadEffort(replacement, 'high', true), 'high');

  // Fallback replacement after original model was removed: stale effort (e.g. toggle "on") is ignored.
  assert.equal(threadEffort(replacement, 'on', false), null);
});

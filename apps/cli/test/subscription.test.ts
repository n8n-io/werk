import assert from 'node:assert/strict';
import {test} from 'node:test';

import type {ModelSummary, SettingsView} from '@n8n-loop/protocol';

import {parseCliArgs} from '../src/args.ts';
import {findModel} from '../src/commands/info.ts';

function fakeModel(
  overrides: Partial<ModelSummary> &
    Pick<ModelSummary, 'id' | 'name' | 'providerId' | 'modelId'>,
): ModelSummary {
  return {
    providerName: overrides.providerId === 'anthropic' ? 'Anthropic' : 'OpenAI',
    adapter: overrides.providerId === 'anthropic' ? 'anthropic' : 'openai',
    contextWindow: 200_000,
    contextLimit: null,
    reasoning: null,
    effort: null,
    source: 'catalog',
    ...overrides,
  } as ModelSummary;
}

function fakeSettings(models: ModelSummary[]): SettingsView {
  return {models} as unknown as SettingsView;
}

test('parseCliArgs parses loop login <claude|chatgpt>', () => {
  const gpt = parseCliArgs(['login', 'chatgpt'], {}, '/tmp/work');
  assert.equal(gpt.command, 'login');
  assert.deepEqual(gpt.args, ['chatgpt']);

  const claude = parseCliArgs(['login', 'claude'], {}, '/tmp/work');
  assert.equal(claude.command, 'login');
  assert.deepEqual(claude.args, ['claude']);
});

test('findModel matches provider/model on subscription-only setups and prefers API key when both exist', () => {
  const subGpt = fakeModel({
    id: 'chatgpt-subscription/gpt-5.4',
    name: 'GPT-5.4',
    providerId: 'openai',
    modelId: 'gpt-5.4',
    credentialId: 'sub-1',
  });

  const apiGpt = fakeModel({
    id: 'openai/gpt-5.4',
    name: 'GPT-5.4',
    providerId: 'openai',
    modelId: 'gpt-5.4',
    credentialId: 'api-1',
  });

  // Subscription-only: openai/gpt-5.4 resolves to chatgpt-subscription/gpt-5.4.
  assert.equal(
    findModel(fakeSettings([subGpt]), 'openai/gpt-5.4').id,
    subGpt.id,
  );

  assert.equal(findModel(fakeSettings([subGpt]), 'gpt-5.4').id, subGpt.id);

  // Both present: exact id wins; bare name or provider/model prefers API key.
  assert.equal(
    findModel(fakeSettings([subGpt, apiGpt]), 'chatgpt-subscription/gpt-5.4')
      .id,
    subGpt.id,
  );

  assert.equal(
    findModel(fakeSettings([subGpt, apiGpt]), 'openai/gpt-5.4').id,
    apiGpt.id,
  );

  assert.equal(
    findModel(fakeSettings([subGpt, apiGpt]), 'gpt-5.4').id,
    apiGpt.id,
  );
});

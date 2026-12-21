import assert from 'node:assert/strict';
import {test} from 'node:test';

import type {CredentialSummary} from '@n8n-werk/protocol/host-api/types';

import {
  hasVoiceProviderCredential,
  resolveVoiceModel,
} from '../src/renderer/src/features/voice/voice-models.ts';

function cred(
  overrides: Partial<CredentialSummary> & {providerId: string},
): CredentialSummary {
  return {
    id: overrides.providerId,
    label: overrides.providerId,
    adapter: overrides.providerId,
    hasKey: true,
    ...overrides,
  } as CredentialSummary;
}

test('resolveVoiceModel picks env-var provider from availableProviders when credentials are empty', () => {
  const google = resolveVoiceModel(undefined, [], ['google']);
  assert.equal(google.providerId, 'google');
  assert.equal(google.providerName, 'Google');

  const xai = resolveVoiceModel(undefined, [], ['xai']);
  assert.equal(xai.providerId, 'xai');
  assert.equal(xai.providerName, 'xAI');
});

test('hasVoiceProviderCredential ignores chatgpt-subscription for OpenAI and honors availableProviders', () => {
  const subOnly = [
    cred({
      providerId: 'openai',
      authKind: 'chatgpt-subscription',
      hasKey: true,
    }),
  ];

  assert.equal(hasVoiceProviderCredential('openai', subOnly), false);
  assert.equal(hasVoiceProviderCredential('openai', subOnly, ['openai']), true);
  assert.equal(hasVoiceProviderCredential('google', [], ['google']), true);
  assert.equal(hasVoiceProviderCredential('xai', [], ['xai']), true);
});

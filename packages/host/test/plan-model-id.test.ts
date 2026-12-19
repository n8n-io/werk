import assert from 'node:assert/strict';
import {test} from 'node:test';

import {isPlanModelId} from '../src/stores/settings-store.ts';

test('isPlanModelId tells plan models from API-key and custom ones', () => {
  assert.equal(isPlanModelId('claude-subscription/claude-haiku-5-5'), true);
  assert.equal(isPlanModelId('chatgpt-subscription/gpt-6-luna'), true);
  assert.equal(isPlanModelId('anthropic/claude-haiku-5-5'), false);
  assert.equal(isPlanModelId('openai/gpt-6-luna'), false);
  assert.equal(isPlanModelId('custom/claude-subscription'), false);
  assert.equal(isPlanModelId(undefined), false);
  assert.equal(isPlanModelId(null), false);
  assert.equal(isPlanModelId(''), false);
});

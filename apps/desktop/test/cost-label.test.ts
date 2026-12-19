import assert from 'node:assert/strict';
import {test} from 'node:test';

import {costLabel} from '../src/renderer/src/lib/cost.ts';

const step = (cost: number | undefined, subscription?: boolean) => ({
  inputTokens: 1,
  outputTokens: 1,
  cacheReadTokens: 0,
  cacheWriteTokens: 0,
  ...(cost !== undefined ? {cost} : {}),
  ...(subscription ? {subscription} : {}),
});

test('costLabel leaves API-only costs alone', () => {
  assert.equal(
    costLabel([step(0.2)], 'Cost of this message'),
    'Cost of this message',
  );
  assert.equal(costLabel([], 'Cost of this message'), 'Cost of this message');
});

test('costLabel says when every priced call ran on a plan', () => {
  assert.equal(
    costLabel([step(0.2, true), step(undefined)], 'Cost of this message'),
    'Cost of this message at API rates, included in your plan',
  );
});

test('costLabel names the plan share when plan and API calls mix', () => {
  assert.equal(
    costLabel([step(0.25, true), step(1)], 'Cost of these subagents'),
    'Cost of these subagents, $0.25 of it at API rates included in your plan',
  );
});

import assert from 'node:assert/strict';
import {test} from 'node:test';

import {
  costLabel,
  hasSubscriptionCost,
  subscriptionCostNote,
} from '../src/renderer/src/lib/cost.ts';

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

test('costLabel says in plain language when every priced call ran on a plan', () => {
  assert.equal(
    costLabel([step(0.2, true), step(undefined)], 'Cost of this message'),
    "Cost of this message. Estimated from pay-as-you-go prices — included in your subscription, so it doesn't cost you extra.",
  );
});

test('costLabel names the subscription share when plan and paid calls mix', () => {
  assert.equal(
    costLabel([step(0.25, true), step(1)], 'Cost of these subagents'),
    "Cost of these subagents. $0.25 of this is estimated from pay-as-you-go prices and included in your subscription, so it doesn't cost you extra.",
  );
});

test('subscriptionCostNote and hasSubscriptionCost reflect subscription usage', () => {
  assert.equal(subscriptionCostNote(1, 0), null);
  assert.equal(
    subscriptionCostNote(1, 1),
    "Estimated from pay-as-you-go prices. Included in your subscription, so it doesn't cost you extra.",
  );

  assert.equal(
    subscriptionCostNote(1.25, 0.25),
    "$0.25 of this is estimated from pay-as-you-go prices and included in your subscription, so it doesn't cost you extra.",
  );

  assert.equal(hasSubscriptionCost([step(0.2)]), false);
  assert.equal(hasSubscriptionCost([step(undefined, true)]), false);
  assert.equal(hasSubscriptionCost([step(0.2, true)]), true);
});

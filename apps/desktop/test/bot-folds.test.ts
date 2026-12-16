import assert from 'node:assert/strict';
import test from 'node:test';
import {setTimeout as delay} from 'node:timers/promises';

import {
  getBotFolds,
  setBotFolded,
  toggleBotFold,
} from '../src/renderer/src/features/bots/bot-folds';
import {loadViewState} from '../src/renderer/src/lib/view-state';

test('bot folds restore valid IDs, persist changes and sync other windows', async () => {
  let saved: unknown;
  let push: (event: {key: string; value: unknown}) => void = () =>
    assert.fail('not subscribed');

  (globalThis as {window?: unknown}).window = {
    n8nLoop: {
      getViewState: async () => ({
        copiedFromWindow: true,
        botFolds: ['vp', 42, null, '', 'lead', 'vp'],
      }),
      setViewState: async (key: string, value: unknown) => {
        assert.equal(key, 'botFolds');
        saved = value;
      },
      onViewStateChanged: (fn: typeof push) => {
        push = fn;
      },
    },
  };

  await loadViewState();
  const restored = getBotFolds();
  assert.deepEqual([...restored], ['vp', 'lead']);
  setBotFolded('lead', true);
  assert.equal(getBotFolds(), restored);
  toggleBotFold('vp');
  await delay(5);
  assert.deepEqual(saved, ['lead']);
  setBotFolded('lead', false);
  await delay(5);
  assert.equal(saved, null);
  push({key: 'botFolds', value: ['other']});
  assert.deepEqual([...getBotFolds()], ['other']);
  push({key: 'botFolds', value: {bad: true}});
  assert.equal(getBotFolds().size, 0);
});

import assert from 'node:assert/strict';
import test from 'node:test';
import {setTimeout as delay} from 'node:timers/promises';

import {
  getHiddenWorktrees,
  hideWorktrees,
  unhideWorktrees,
} from '../src/renderer/src/features/sidebar/hidden-worktrees';
import {loadViewState} from '../src/renderer/src/lib/view-state';

test('hidden worktrees restore valid IDs, persist changes and sync other windows', async () => {
  let saved: unknown;
  let push: (event: {key: string; value: unknown}) => void = () =>
    assert.fail('not subscribed');

  (globalThis as {window?: unknown}).window = {
    n8nWerk: {
      getViewState: async () => ({
        copiedFromWindow: true,
        hiddenWorktrees: {
          p1: ['wt-1', 42, null, '', 'wt-2', 'wt-1'],
          p2: 'not-an-array',
        },
      }),
      setViewState: async (key: string, value: unknown) => {
        assert.equal(key, 'hiddenWorktrees');
        saved = value;
      },
      onViewStateChanged: (fn: typeof push) => {
        push = fn;
      },
    },
  };

  await loadViewState();
  const restored = getHiddenWorktrees('p1');
  assert.deepEqual([...restored], ['wt-1', 'wt-2']);
  assert.equal(getHiddenWorktrees('p2').size, 0);

  // Hiding an already-hidden ID is a no-op and preserves reference stability.
  assert.deepEqual(hideWorktrees('p1', ['wt-1']), []);
  assert.equal(getHiddenWorktrees('p1'), restored);

  // Hiding new IDs persists them deduplicated.
  assert.deepEqual(hideWorktrees('p1', ['wt-3', 'wt-3']), ['wt-3']);
  await delay(5);
  assert.deepEqual(saved, {p1: ['wt-1', 'wt-2', 'wt-3']});

  // Unhiding removes only matching IDs and clears the key when empty.
  assert.deepEqual(unhideWorktrees('p1', ['wt-1', 'missing']), ['wt-1']);
  await delay(5);
  assert.deepEqual(saved, {p1: ['wt-2', 'wt-3']});

  assert.deepEqual(unhideWorktrees('p1', ['wt-2', 'wt-3']), ['wt-2', 'wt-3']);
  await delay(5);
  assert.equal(saved, null);
  assert.equal(getHiddenWorktrees('p1').size, 0);

  // Syncs updates from other windows and handles invalid payloads safely.
  push({key: 'hiddenWorktrees', value: {p1: ['wt-9']}});
  assert.deepEqual([...getHiddenWorktrees('p1')], ['wt-9']);
  push({key: 'hiddenWorktrees', value: 'bad'});
  assert.equal(getHiddenWorktrees('p1').size, 0);
});

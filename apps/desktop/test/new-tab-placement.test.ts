import assert from 'node:assert/strict';
import test from 'node:test';

import {
  DEFAULT_NEW_TAB_PLACEMENTS,
  getNewTabPlacement,
  getNewTabPlacements,
  isNewTabPlacement,
  parseNewTabPlacements,
  setNewTabPlacement,
} from '../src/renderer/src/lib/new-tab-placement.ts';
import {viewState} from '../src/renderer/src/lib/view-state.ts';

test('isNewTabPlacement accepts tab and the four split edges only', () => {
  for (const valid of ['tab', 'right', 'bottom', 'left', 'top']) {
    assert.equal(isNewTabPlacement(valid), true);
  }

  for (const invalid of ['', 'center', 'split', null, undefined, 42, {}]) {
    assert.equal(isNewTabPlacement(invalid), false);
  }
});

test('parseNewTabPlacements falls back to defaults for missing or invalid entries', () => {
  assert.deepEqual(
    parseNewTabPlacements(undefined),
    DEFAULT_NEW_TAB_PLACEMENTS,
  );

  assert.deepEqual(parseNewTabPlacements(null), DEFAULT_NEW_TAB_PLACEMENTS);
  assert.deepEqual(parseNewTabPlacements([]), DEFAULT_NEW_TAB_PLACEMENTS);
  assert.deepEqual(
    parseNewTabPlacements({
      terminal: 'bottom',
      browser: 'invalid',
      explorer: 'left',
      extra: 'right',
    }),
    {
      terminal: 'bottom',
      browser: 'tab',
      explorer: 'left',
      artifact: 'tab',
    },
  );
});

test('setNewTabPlacement updates and persists in viewState', async () => {
  // Stub minimal host bridge so viewState.set's scheduled send doesn't throw.
  const prev = (globalThis as Record<string, unknown>).window;
  const saved: Array<{key: string; value: unknown}> = [];
  (globalThis as Record<string, unknown>).window = {
    n8nWerk: {
      setViewState: async (key: string, value: unknown) => {
        saved.push({key, value});
      },
    },
  };

  try {
    setNewTabPlacement('terminal', 'bottom');
    setNewTabPlacement('browser', 'right');
    assert.equal(getNewTabPlacement('terminal'), 'bottom');
    assert.equal(getNewTabPlacement('browser'), 'right');
    assert.equal(getNewTabPlacement('explorer'), 'tab');
    assert.equal(getNewTabPlacement('artifact'), 'tab');
    assert.deepEqual(viewState.get('newTabPlacement'), {
      terminal: 'bottom',
      browser: 'right',
      explorer: 'tab',
      artifact: 'tab',
    });

    // Let viewState's 0ms flush run while the stubbed host is active.
    await new Promise(resolve => setTimeout(resolve, 10));
    assert.equal(saved.length > 0, true);
    assert.equal(saved.at(-1)?.key, 'newTabPlacement');

    // Setting back to tab returns to defaults.
    setNewTabPlacement('terminal', 'tab');
    setNewTabPlacement('browser', 'tab');
    assert.deepEqual(getNewTabPlacements(), DEFAULT_NEW_TAB_PLACEMENTS);
    await new Promise(resolve => setTimeout(resolve, 10));
  } finally {
    (globalThis as Record<string, unknown>).window = prev;
  }
});

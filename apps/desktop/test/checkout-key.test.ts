import assert from 'node:assert/strict';
import {test} from 'node:test';

import {
  checkoutKeyOf,
  sourceControlBaseKey,
} from '../src/renderer/src/features/changes/checkout-key.ts';

const place = (
  worktreeId: string | null,
  placement: 'local' | 'cloud' = 'local',
) => ({projectId: 'p1', worktreeId, placement}) as never;

test('the base key differs per worktree of the same project', () => {
  const a = sourceControlBaseKey(checkoutKeyOf(place('w1'), null));
  const b = sourceControlBaseKey(checkoutKeyOf(place('w2'), null));
  assert.notEqual(a, b);
});

test('the main checkout and a worktree get different base keys', () => {
  const main = sourceControlBaseKey(checkoutKeyOf(place(null), null));
  const tree = sourceControlBaseKey(checkoutKeyOf(place('w1'), null));
  assert.notEqual(main, tree);
});

test('local and cloud placements get different base keys', () => {
  const local = sourceControlBaseKey(checkoutKeyOf(place(null, 'local'), null));
  const cloud = sourceControlBaseKey(checkoutKeyOf(place(null, 'cloud'), null));
  assert.notEqual(local, cloud);
});

test('the same checkout always gets the same base key', () => {
  assert.equal(
    sourceControlBaseKey(checkoutKeyOf(place('w1'), null)),
    sourceControlBaseKey(checkoutKeyOf(place('w1'), null)),
  );
});

test('without a place it falls back to the checkout, a string, or nothing', () => {
  assert.equal(checkoutKeyOf(undefined, 'abc'), 'abc');
  assert.equal(
    checkoutKeyOf(undefined, {projectId: 'p1', worktreeId: 'w1'} as never),
    'p1:w1',
  );

  assert.equal(checkoutKeyOf(undefined, null), null);
  assert.equal(sourceControlBaseKey(null), 'sourceControlBase:');
});

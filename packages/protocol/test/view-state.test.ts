import assert from 'node:assert/strict';
import test from 'node:test';

import {withViewStateEntries} from '../src/host-api/view-state.ts';

test('changed entries go last and the others stay as they are, null ones too', () => {
  const held = {a: 1, b: null, c: 3};
  const next = withViewStateEntries(held, {a: 2, c: null, d: 4});

  assert.deepEqual(Object.entries(next ?? {}), [
    ['b', null],
    ['a', 2],
    ['d', 4],
  ]);

  assert.deepEqual(held, {a: 1, b: null, c: 3});
});

test('a map with nothing left is undefined, and what is no map starts empty', () => {
  assert.equal(withViewStateEntries({a: 1}, {a: null}), undefined);
  assert.equal(withViewStateEntries(undefined, {}), undefined);
  assert.deepEqual(withViewStateEntries(['x'], {a: 1}), {a: 1});
});

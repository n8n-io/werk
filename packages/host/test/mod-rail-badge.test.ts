import assert from 'node:assert/strict';
import {test} from 'node:test';

import {cleanRailBadge} from '../src/mods/mod-ui-input.ts';

test('a rail badge keeps a count or short text and clears on nothing', () => {
  assert.equal(cleanRailBadge(3), 3);
  assert.equal(cleanRailBadge('new'), 'new');
  for (const none of [null, undefined, 0, ''])
    assert.equal(cleanRailBadge(none), undefined);
});

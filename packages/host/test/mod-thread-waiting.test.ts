import assert from 'node:assert/strict';
import {test} from 'node:test';

import type {CoreEvent} from '@n8n-werk/protocol';

import {isWaiting} from '../src/composition/mods.ts';

const events = (...list: string[]) =>
  list.map(each => {
    const [type, requestId] = each.split(' ');

    return {type, requestId} as unknown as CoreEvent;
  });

const ask = (id: string) => `approval.request ${id}`;
const answer = (id: string) => `approval.resolved ${id}`;

test('a mod told of an approval sees the thread waiting at once, and until the last one is answered', () => {
  const first = events('turn.started', ask('a'));
  // Its status follows only after the mod was told.
  assert.equal(isWaiting('running', first), true);
  assert.equal(
    isWaiting('waiting', [...first, ...events(ask('b'), answer('a'))]),
    true,
  );
  assert.equal(isWaiting('waiting', [...first, ...events(answer('a'))]), false);
});

test('otherwise its status says so', () => {
  const cut = events('turn.started', ask('a'), 'turn.finished');
  assert.equal(isWaiting('idle', cut), false);
  assert.equal(isWaiting('waiting', []), true);
  assert.equal(isWaiting('running', events('turn.started')), false);
  // One cut off in an earlier turn is no question any more.
  assert.equal(
    isWaiting('running', [
      ...cut,
      ...events('turn.started', ask('b'), answer('b')),
    ]),
    false,
  );
});

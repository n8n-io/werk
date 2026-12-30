import assert from 'node:assert/strict';
import {test} from 'node:test';

import {WorkEnd} from '../src/threads/work-end.ts';

function setup() {
  const told: string[] = [];

  return {told, work: new WorkEnd(id => told.push(id))};
}

test('without a hold, every turn is the end of the work', () => {
  const {told, work} = setup();
  work.turnFinished('a');
  work.turnFinished('a');

  assert.deepEqual(told, ['a', 'a']);
});

test('a held thread is told about once, when it is released', () => {
  const {told, work} = setup();
  work.hold('a');
  work.turnFinished('a');
  work.hold('a');
  work.turnFinished('a');
  work.turnFinished('b');
  assert.deepEqual(told, ['b']);

  work.release('a');
  work.release('a');
  assert.deepEqual(told, ['b', 'a']);

  work.turnFinished('a');
  assert.deepEqual(told, ['b', 'a', 'a']);
});

test('releasing before any turn finished tells nothing', () => {
  const {told, work} = setup();
  work.hold('a');
  work.release('a');

  assert.deepEqual(told, []);
});

test('work the user stopped is not told about, and the next turn is as usual', () => {
  const {told, work} = setup();
  work.hold('a');
  work.turnFinished('a');
  work.drop('a');
  work.release('a');
  assert.deepEqual(told, []);

  work.turnFinished('a');
  assert.deepEqual(told, ['a']);
});

test('stopped work that goes on is told about at its end, even without another turn', () => {
  const {told, work} = setup();
  work.hold('a');
  work.turnFinished('a');
  work.drop('a');
  work.hold('a');
  work.release('a');
  assert.deepEqual(told, ['a']);

  work.hold('a');
  work.turnFinished('a');
  work.forget('a');
  work.hold('a');
  work.release('a');
  assert.deepEqual(told, ['a']);
});

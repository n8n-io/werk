import assert from 'node:assert/strict';
import {test} from 'node:test';

import {createBackSteps} from '../src/renderer/src/lib/back-steps.ts';

/** A browser history whose moves arrive later, as the real one's do. */
function fakeHistory(entries: unknown[] = [null]) {
  let index = entries.length - 1;
  const moves: number[] = [];

  const steps = createBackSteps({
    state: () => entries[index],
    push: state => {
      entries.splice(index + 1, Infinity, state);
      index += 1;
    },
    go: delta => moves.push(delta),
  });

  const move = (delta: number) => {
    index += delta;

    return steps.popped(entries[index]);
  };

  return {
    steps,
    move,
    /** Delivers the moves the app asked for. */
    flush: () => {
      while (moves.length) move(moves.shift()!);
    },
    index: () => index,
    length: () => entries.length,
  };
}

test('Back closes the layer in front and keeps the one under it', () => {
  const h = fakeHistory();
  h.steps.sync(1);
  h.steps.sync(2);
  assert.equal(h.move(-1), 1);
  h.steps.sync(1);
  assert.equal(h.index(), 1);
  assert.equal(h.move(-1), 0);
});

test('a layer closed in the app leaves no step behind', () => {
  const h = fakeHistory();

  for (let i = 0; i < 3; i++) {
    h.steps.sync(1);
    h.steps.sync(0);
    h.flush();
  }

  assert.equal(h.index(), 0);
  assert.equal(h.length(), 2);
});

test('a layer opened while history is still moving back gets its step', () => {
  const h = fakeHistory();
  h.steps.sync(1);
  h.steps.sync(0);
  h.steps.sync(2);
  assert.equal(h.index(), 1);
  h.flush();
  assert.equal(h.index(), 2);
  assert.equal(h.move(-1), 1);
});

test('a layer that refuses to close gets its step back', () => {
  const h = fakeHistory();
  h.steps.sync(1);
  assert.equal(h.move(-1), 0);
  h.steps.sync(1);
  assert.equal(h.index(), 1);
});

test('Forward onto a closed layer returns to what is open', () => {
  const h = fakeHistory();
  h.steps.sync(1);
  h.move(-1);
  h.steps.sync(0);
  assert.equal(h.move(1), null);
  h.flush();
  assert.equal(h.index(), 0);
});

test('steps left from before a reload are taken back', () => {
  const h = fakeHistory([null, {loopMobileDepth: 1}, {loopMobileDepth: 2}]);
  h.steps.sync(1);
  h.flush();
  assert.equal(h.index(), 1);
});

test('history that refuses new entries is left alone', () => {
  const steps = createBackSteps({
    state: () => null,
    push: () => {
      throw new Error('blocked');
    },
    go: () => assert.fail('nothing to go back to'),
  });

  steps.sync(2);
  steps.sync(0);
});

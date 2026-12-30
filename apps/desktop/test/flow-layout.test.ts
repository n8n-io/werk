import assert from 'node:assert/strict';
import {test} from 'node:test';

import {
  layoutSteps,
  pathOf,
  sideArc,
  STEP_GAP,
} from '../src/renderer/src/features/board/flow-layout.ts';

const move = (from: string, to: string | null, outcome = 'continue') => ({
  from,
  to,
  outcome: outcome as 'continue' | 'send-back' | 'more-evidence',
});

test('steps stack without overlapping, and grow with the tasks on them', () => {
  const {boxes, height} = layoutSteps([{cards: 0}, {cards: 2}, {cards: 9}]);

  assert.equal(boxes[1]!.top, boxes[0]!.height + STEP_GAP);
  assert.equal(boxes[2]!.top, boxes[1]!.top + boxes[1]!.height + STEP_GAP);
  assert.ok(boxes[1]!.height > boxes[0]!.height);
  assert.equal(height, boxes[2]!.top + boxes[2]!.height);
  // Past the ones shown, more tasks are a count on one line.
  assert.equal(boxes[2]!.height, layoutSteps([{cards: 4}]).boxes[0]!.height);
});

test('no steps take no room', () => {
  assert.deepEqual(layoutSteps([]), {boxes: [], height: 0});
});

test("a task's path counts each move and tells the ones that went back", () => {
  const ids = ['build', 'review', 'pr'];

  assert.deepEqual(
    pathOf(
      [
        move('build', 'review'),
        move('review', 'build', 'send-back'),
        move('build', 'review'),
        move('review', 'pr'),
        move('pr', null),
      ],
      ids,
    ),
    [
      {from: 'build', to: 'review', back: false, times: 2},
      {from: 'review', to: 'build', back: true, times: 1},
      {from: 'review', to: 'pr', back: false, times: 1},
    ],
  );
});

test('more evidence stays on its step, and a removed step is left out', () => {
  assert.deepEqual(
    pathOf(
      [move('build', 'build', 'more-evidence'), move('gone', 'build')],
      ['build', 'review'],
    ),
    [],
  );
});

test('arcs back from one step keep apart', () => {
  const [a, b] = [
    {top: 0, height: 64},
    {top: 116, height: 64},
  ];

  assert.notEqual(sideArc(b!, a!, 0), sideArc(b!, a!, 1));
});

test('a step that lists all its tasks makes room for each of them', () => {
  const height = (cards: number, all?: boolean) =>
    layoutSteps([{cards, all}]).boxes[0]!.height;

  const row = height(2) - height(1);
  assert.equal(height(9, true) - height(9), 6 * row);
  assert.equal(height(2, true), height(2));
});

test('an arc ends at the step it goes to, whether that is above or below', () => {
  const upper = {top: 0, height: 76};
  const lower = {top: 256, height: 76};
  assert.match(sideArc(lower, upper, 0), /^M0 294 .* V48 .* 38 H-6$/);
  assert.match(sideArc(upper, lower, 0), /^M0 38 .* V284 .* 294 H-6$/);
});

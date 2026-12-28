import assert from 'node:assert/strict';
import {test} from 'node:test';

import {
  backArc,
  layoutSteps,
  pathOf,
  STEP_GAP,
} from '../src/renderer/src/features/board/flow-layout.ts';

const move = (from: string, to: string | null, outcome = 'continue') => ({
  from,
  to,
  outcome: outcome as 'continue' | 'send-back' | 'more-evidence',
});

test('steps stack without overlapping, and grow with the tasks on them', () => {
  const {boxes, height} = layoutSteps([0, 2, 9]);

  assert.equal(boxes[1]!.top, boxes[0]!.height + STEP_GAP);
  assert.equal(boxes[2]!.top, boxes[1]!.top + boxes[1]!.height + STEP_GAP);
  assert.ok(boxes[1]!.height > boxes[0]!.height);
  assert.equal(height, boxes[2]!.top + boxes[2]!.height);
  // Past the ones shown, more tasks are a count on one line.
  assert.equal(boxes[2]!.height, layoutSteps([4]).boxes[0]!.height);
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

  assert.notEqual(backArc(b!, a!, 0), backArc(b!, a!, 1));
});

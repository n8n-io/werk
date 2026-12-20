import assert from 'node:assert/strict';
import {test} from 'node:test';

import type {ReviewGuideStep} from '@n8n-werk/protocol/host-api/review';

import {guideSteps} from '../src/renderer/src/features/changes/guide-steps.ts';

const steps: ReviewGuideStep[] = [
  {
    id: 'core',
    title: 'Core change',
    why: 'The main change.',
    supporting: false,
    files: [
      {path: 'src/main.ts', note: 'Start here.'},
      {path: 'src/old.ts', note: ''},
    ],
  },
  {
    id: 'tests',
    title: 'Tests',
    why: 'Check the change.',
    supporting: true,
    files: [{path: 'test/main.test.ts', note: ''}],
  },
];

test('the guide and sidebar keep current files in their stage and reading order', () => {
  assert.deepEqual(guideSteps(steps, ['test/main.test.ts', 'src/main.ts']), [
    {...steps[0], files: [{path: 'src/main.ts', note: 'Start here.'}]},
    steps[1],
  ]);

  assert.equal(steps[0]?.files.length, 2);
});

test('empty stages disappear and newly changed files get a matching supporting stage', () => {
  const result = guideSteps(steps, ['src/main.ts', 'src/new.ts']);
  assert.deepEqual(
    result.map(s => s.id),
    ['core', 'new-since'],
  );

  assert.equal(result[1]?.supporting, true);
  assert.deepEqual(result[1]?.files, [{path: 'src/new.ts', note: ''}]);
});

test('no changed files leaves no stages', () => {
  assert.deepEqual(guideSteps(steps, []), []);
});

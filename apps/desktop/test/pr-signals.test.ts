import assert from 'node:assert/strict';
import {test} from 'node:test';

import type {BranchPr} from '@n8n-werk/protocol/host-api/types';

import {
  prSignals,
  prTooltipLines,
} from '../src/renderer/src/features/sidebar/pr-signals.ts';

const pr = (over: Partial<BranchPr> = {}): BranchPr => ({
  number: 42,
  title: 'Add the PR mark',
  url: 'https://github.com/n8n-io/loop/pull/42',
  state: 'open',
  ...over,
});

test('an open PR shows a dot while CI fails or runs, none once it passes', () => {
  assert.equal(prSignals(pr({checks: 'failure'})).dot, 'failure');
  assert.equal(prSignals(pr({checks: 'pending'})).dot, 'pending');
  assert.equal(prSignals(pr({checks: 'success'})).dot, null);
  assert.equal(prSignals(pr()).dot, null);
  assert.equal(
    prSignals(pr({state: 'draft', checks: 'failure'})).dot,
    'failure',
  );
});

test('review shows as a check when approved and a bubble when changes are requested', () => {
  assert.deepEqual(prSignals(pr({review: 'approved'})), {
    dot: null,
    approved: true,
    changes: false,
  });

  assert.deepEqual(prSignals(pr({review: 'changes', checks: 'pending'})), {
    dot: 'pending',
    approved: false,
    changes: true,
  });

  assert.deepEqual(prSignals(pr({review: 'awaiting'})), {
    dot: null,
    approved: false,
    changes: false,
  });
});

test('a merged or closed PR shows only its state', () => {
  for (const state of ['merged', 'closed'] as const)
    assert.deepEqual(
      prSignals(pr({state, review: 'changes', checks: 'failure'})),
      {dot: null, approved: false, changes: false},
    );
});

test('the tooltip reads state and number, title, review, CI, then where a click goes, one per line', () => {
  assert.deepEqual(
    prTooltipLines(pr({review: 'approved', checks: 'success'})),
    [
      'Open #42',
      'Add the PR mark',
      'Approved',
      'CI passed',
      'Click to open on GitHub',
    ],
  );

  assert.deepEqual(
    prTooltipLines(
      pr({
        review: 'changes',
        checks: 'failure',
        checkCounts: {failed: 5, pending: 1, passed: 14, skipped: 0},
        failedChecks: ['unit', 'lint', 'e2e'],
      }),
    ),
    [
      'Open #42',
      'Add the PR mark',
      'Changes requested',
      'CI: 5 failed, 1 running, 14 passed',
      '✕ unit',
      '✕ lint',
      '✕ e2e',
      'and 2 more failed',
      'Click to open on GitHub',
    ],
  );
});

test('a draft skips Awaiting review, and a finished PR skips review and CI', () => {
  assert.deepEqual(prTooltipLines(pr({state: 'draft', review: 'awaiting'})), [
    'Draft #42',
    'Add the PR mark',
    'Click to open on GitHub',
  ]);

  assert.deepEqual(
    prTooltipLines(
      pr({
        state: 'merged',
        review: 'approved',
        checks: 'failure',
        failedChecks: ['unit'],
      }),
    ),
    ['Merged #42', 'Add the PR mark', 'Click to open on GitHub'],
  );
});

import assert from 'node:assert/strict';
import {test} from 'node:test';

import type {CheckRun, ChecksView} from '@n8n-werk/protocol/host-api/checks';

import {
  checksSummary,
  fixCheckPrompt,
  matchesThreadFilter,
  saveChecks,
  savedChecks,
} from '../src/renderer/src/features/checks/checks-pure.ts';

const check = (bucket: CheckRun['bucket']): CheckRun => ({
  name: 'x',
  bucket,
  state: 'x',
  workflow: null,
  link: null,
  startedAt: null,
  completedAt: null,
});

test('checksSummary joins non-zero parts, failing first', () => {
  assert.equal(
    checksSummary([check('fail'), check('pending'), check('pass')]),
    '1 failing · 1 pending · 1 passing',
  );

  assert.equal(checksSummary([check('pass'), check('pass')]), '2 passing');
});

test('checksSummary skips zero parts, and is empty for nothing countable', () => {
  assert.equal(checksSummary([]), '');
  assert.equal(checksSummary([check('skipping'), check('cancel')]), '');
});

test('fixCheckPrompt includes workflow, check name, and link when present', () => {
  assert.equal(
    fixCheckPrompt({
      ...check('fail'),
      workflow: 'CI',
      name: 'postgres',
      link: 'https://github.com/acme/app/actions/runs/1/job/2',
    }),
    'The CI check "CI / postgres" is failing (https://github.com/acme/app/actions/runs/1/job/2). Check the failure logs and fix it.',
  );

  assert.equal(
    fixCheckPrompt({...check('fail'), name: 'lint'}),
    'The CI check "lint" is failing. Check the failure logs and fix it.',
  );
});

test('matchesThreadFilter shows unresolved threads under "unresolved"', () => {
  assert.equal(matchesThreadFilter('unresolved', {resolved: false}), true);
  assert.equal(matchesThreadFilter('unresolved', {resolved: true}), false);
});

test('matchesThreadFilter shows resolved threads under "resolved"', () => {
  assert.equal(matchesThreadFilter('resolved', {resolved: true}), true);
  assert.equal(matchesThreadFilter('resolved', {resolved: false}), false);
});

test('matchesThreadFilter shows every thread under "all"', () => {
  assert.equal(matchesThreadFilter('all', {resolved: true}), true);
  assert.equal(matchesThreadFilter('all', {resolved: false}), true);
});

test('each checkout keeps its own last Checks view, and one that no longer fits is dropped', () => {
  const stored = new Map<string, string>();
  globalThis.localStorage = {
    getItem: (k: string) => stored.get(k) ?? null,
    setItem: (k: string, v: string) => void stored.set(k, v),
  } as Storage;

  const view: ChecksView = {
    kind: 'pr',
    pr: {
      number: 7,
      title: 'T',
      state: 'OPEN',
      url: 'https://github.com/acme/app/pull/7',
      isDraft: false,
      reviewDecision: null,
      mergeStateStatus: null,
      mergeable: null,
      baseRefName: 'main',
      headRefName: 'feat',
    },
    checks: [check('fail')],
    threads: [],
    comments: [],
    viewer: 'octocat',
  };

  saveChecks('p:w1:', view);
  saveChecks('p:w2:', {kind: 'no-pr'});
  assert.deepEqual(savedChecks('p:w1:'), view);
  assert.deepEqual(savedChecks('p:w2:'), {kind: 'no-pr'});
  assert.equal(savedChecks('p:w3:'), null);
  assert.equal(savedChecks(null), null);

  // Saved by a version whose view had other fields, or not JSON at all.
  stored.set('rokura.checks.p:w1:', JSON.stringify({kind: 'pr', checks: []}));
  assert.equal(savedChecks('p:w1:'), null);
  stored.set('rokura.checks.p:w2:', '{oops');
  assert.equal(savedChecks('p:w2:'), null);
});

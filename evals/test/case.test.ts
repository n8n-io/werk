import assert from 'node:assert/strict';
import {test} from 'node:test';

import {defineCase, fingerprint} from '../src/case.ts';
import {CASES} from '../src/cases/index.ts';

const sha = 'a'.repeat(40);
const valid = {
  id: 'some-case',
  title: 'A case',
  kind: 'bug-fix' as const,
  stance: 'regression' as const,
  tiers: ['nightly' as const],
  repo: {name: 'n8n-io/n8n', base: sha},
  source: 'https://github.com/n8n-io/n8n/issues/1',
  setup: [],
  prompt: 'Fix the bug.',
  leakTerms: ['12345'],
  timeLimitSec: 60,
  maxSteps: 10,
  grade: {},
};

test('every case loads, with a unique id', () => {
  assert.equal(new Set(CASES.map(c => c.id)).size, CASES.length);
});

test('a case must pin full commit hashes', () => {
  assert.throws(
    () => defineCase({...valid, repo: {name: 'n8n-io/n8n', base: 'abc1234'}}),
    /40-character/,
  );

  assert.throws(
    () => defineCase({...valid, reference: 'abc1234'}),
    /40-character/,
  );
});

test("a case's prompt can't contain its leak terms, in any case", () => {
  assert.throws(
    () => defineCase({...valid, prompt: 'Fix the bug from PR 12345.'}),
    /leak term "12345"/,
  );

  assert.throws(
    () =>
      defineCase({
        ...valid,
        leakTerms: ['Jobber'],
        prompt: 'jobber sends text/plain',
      }),
    /leak term/,
  );
});

test('the fingerprint changes when the case does', () => {
  assert.equal(fingerprint(valid), fingerprint({...valid}));
  assert.notEqual(
    fingerprint(valid),
    fingerprint({...valid, prompt: 'Fix the other bug.'}),
  );
});

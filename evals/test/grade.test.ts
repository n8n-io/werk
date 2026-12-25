import assert from 'node:assert/strict';
import {test} from 'node:test';

import {readVitest} from '../src/grade.ts';

const report = JSON.stringify({
  testResults: [
    {
      assertionResults: [
        {fullName: 'Client parses JSON', status: 'passed'},
        {fullName: 'Client reports a preview', status: 'failed'},
        {fullName: 'Client rejects HTML', status: 'failed'},
      ],
    },
  ],
});

test('every graded test must pass; ungraded ones are left out', () => {
  assert.deepEqual(readVitest(report), {
    passed: 1,
    failed: 2,
    failures: ['Client reports a preview', 'Client rejects HTML'],
  });

  assert.deepEqual(
    readVitest(report, ['Client reports a preview', 'Client rejects HTML']),
    {passed: 1, failed: 0, failures: []},
  );
});

test('a report with no tests passes nothing', () => {
  assert.deepEqual(readVitest('{}'), {passed: 0, failed: 0, failures: []});
});

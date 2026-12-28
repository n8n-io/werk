import assert from 'node:assert/strict';
import {test} from 'node:test';

import {ApprovalFlow} from '../../src/control/policy/approval-flow.ts';

test('ApprovalFlow.respond keeps the first answer for a parked question and ignores a later conflicting approval', () => {
  const flow = new ApprovalFlow({
    opts: {
      policy: 'ask',
      sandbox: undefined as never,
    },
    emit: () => {},
    signal: () => undefined,
  });

  flow.restore([
    {
      requestId: 'req-1',
      callId: 'call-1',
      action: {kind: 'exec', command: 'rm -rf /tmp/demo'},
    },
  ]);

  flow.respond('req-1', {approved: false, note: 'Denied on laptop'});
  flow.respond('req-1', {approved: true, note: 'Late approval from phone'});

  const [asked] = flow.questionsAsked;
  assert.ok(asked);
  assert.deepEqual(asked.answer, {approved: false, note: 'Denied on laptop'});
});

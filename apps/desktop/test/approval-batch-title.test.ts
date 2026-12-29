import assert from 'node:assert/strict';
import {test} from 'node:test';

import {approvalBatchTitle} from '../src/renderer/src/features/transcript/approval-batch-title.ts';

test('a batch of commands or mixed approvals says how many are waiting', () => {
  assert.equal(approvalBatchTitle(5, {commands: true}), '5 commands waiting');
  assert.equal(approvalBatchTitle(1, {commands: true}), '1 command waiting');
  assert.equal(approvalBatchTitle(2, {commands: false}), '2 approvals waiting');
  assert.equal(approvalBatchTitle(1, {commands: false}), '1 approval waiting');
});

test('a batch for one server names it, and the tool when that is shared too', () => {
  const server = 'github';
  assert.equal(
    approvalBatchTitle(3, {server, commands: false}),
    '3 actions from github',
  );

  assert.equal(
    approvalBatchTitle(1, {server, tool: 'create_issue', commands: false}),
    '1 create_issue call from github',
  );
});

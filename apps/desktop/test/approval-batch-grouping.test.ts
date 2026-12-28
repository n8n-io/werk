import assert from 'node:assert/strict';
import {test} from 'node:test';

import {groupActivity} from '../src/renderer/src/features/transcript/group-items.ts';
import type {Item} from '../src/renderer/src/features/transcript/transcript-reducer.ts';

const mcpApproval = (
  id: string,
  status: 'pending' | 'approved' | 'rejected' = 'pending',
  extra: Record<string, unknown> = {},
): Item => ({
  kind: 'approval',
  id,
  callId: `call-${id}`,
  status,
  action: {
    kind: 'mcp',
    server: 'github',
    tool: 'pull_request_review_write',
    input: {body: `comment ${id}`},
    ...extra,
  },
});

test('a single pending approval stays a standalone approval item', () => {
  const grouped = groupActivity([mcpApproval('1')]);
  assert.equal(grouped.length, 1);
  assert.equal(grouped[0]?.kind, 'approval');
});

test('consecutive pending approvals fold into one approvals batch', () => {
  const grouped = groupActivity([
    mcpApproval('1'),
    mcpApproval('2'),
    mcpApproval('3'),
  ]);

  assert.equal(grouped.length, 1);
  assert.equal(grouped[0]?.kind, 'approvals');

  if (grouped[0]?.kind === 'approvals') {
    assert.deepEqual(
      grouped[0].items.map(i => i.id),
      ['1', '2', '3'],
    );
  }
});

test('partially resolved batch stays together in place until every item is answered', () => {
  const grouped = groupActivity([
    mcpApproval('1', 'approved'),
    mcpApproval('2', 'rejected'),
    mcpApproval('3', 'pending'),
    mcpApproval('4', 'pending', {followReply: true}),
  ]);

  assert.deepEqual(
    grouped.map(g => g.kind),
    ['approvals', 'approval'],
  );

  if (grouped[0]?.kind === 'approvals') {
    assert.deepEqual(
      grouped[0].items.map(i => [i.id, i.status]),
      [
        ['1', 'approved'],
        ['2', 'rejected'],
        ['3', 'pending'],
      ],
    );
  }
});

test('once every item in a batch is resolved, the whole run folds into activity', () => {
  const grouped = groupActivity([
    mcpApproval('1', 'approved'),
    mcpApproval('2', 'rejected'),
    mcpApproval('3', 'approved'),
  ]);

  assert.deepEqual(
    grouped.map(g => g.kind),
    ['activity'],
  );
});

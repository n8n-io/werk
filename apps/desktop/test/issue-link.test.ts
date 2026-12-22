import assert from 'node:assert/strict';
import {describe, it} from 'node:test';

import {
  linkedIssueIds,
  statusKind,
  worktreeIssueId,
} from '../src/renderer/src/features/issues/issue-link';

const t = (createdAt: number, id?: string | null) => ({
  createdAt,
  ...(id !== undefined && {issue: {id, source: 'branch' as const}}),
});

describe('worktreeIssueId', () => {
  it('is null without linked threads', () => {
    assert.equal(worktreeIssueId([]), null);
    assert.equal(worktreeIssueId([t(1), t(2, null)]), null);
  });

  it("takes the oldest linked thread's issue, whatever the list order", () => {
    assert.equal(
      worktreeIssueId([t(30, 'ENG-3'), t(10), t(20, 'ENG-2'), t(5, null)]),
      'ENG-2',
    );
  });
});

describe('linkedIssueIds', () => {
  it('lists each linked ID once, sorted', () => {
    assert.equal(
      linkedIssueIds([t(1, 'B-2'), t(2, 'A-1'), t(3, 'B-2'), t(4), t(5, null)]),
      'A-1,B-2',
    );
  });
});

describe('statusKind', () => {
  it('maps Linear status types and names to their icons', () => {
    assert.equal(statusKind({name: 'Backlog', type: 'backlog'}), 'backlog');
    assert.equal(statusKind({name: 'Triage', type: 'triage'}), 'backlog');
    assert.equal(statusKind({name: 'Todo', type: 'unstarted'}), 'unstarted');
    assert.equal(
      statusKind({name: 'In Progress', type: 'started'}),
      'progress',
    );

    assert.equal(statusKind({name: 'In Review', type: 'started'}), 'review');
    assert.equal(statusKind({name: 'Blocked', type: 'started'}), 'blocked');
    assert.equal(statusKind({name: 'Blocked', type: 'unstarted'}), 'blocked');
    assert.equal(statusKind({name: 'Done', type: 'completed'}), 'done');
    assert.equal(statusKind({name: 'Canceled', type: 'canceled'}), 'canceled');
  });
});

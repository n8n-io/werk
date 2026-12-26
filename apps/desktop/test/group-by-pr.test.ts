import assert from 'node:assert/strict';
import {describe, it} from 'node:test';

import type {BranchPr} from '@n8n-werk/protocol/host-api/types';

import {groupByPr} from '../src/renderer/src/features/sidebar/group-by-pr';

const pr = (overrides: Partial<BranchPr>): BranchPr => ({
  number: 1,
  title: 'PR',
  url: 'https://github.com/n8n-io/loop/pull/1',
  state: 'open',
  ...overrides,
});

describe('groupByPr', () => {
  it('orders PR status buckets and folds merged/closed by default', () => {
    const groups = groupByPr({
      worktrees: [
        {id: 'w-merged'},
        {id: 'w-none'},
        {id: 'w-open'},
        {id: 'w-changes'},
        {id: 'w-failing'},
        {id: 'w-approved'},
        {id: 'w-draft'},
      ],
      mainThreads: [{id: 't-main'}],
      prs: {
        'w-merged': pr({state: 'merged'}),
        'w-open': pr({state: 'open', review: 'awaiting', checks: 'success'}),
        'w-changes': pr({state: 'open', review: 'changes', checks: 'failure'}),
        'w-failing': pr({state: 'open', checks: 'failure'}),
        'w-approved': pr({
          state: 'open',
          review: 'approved',
          checks: 'success',
        }),
        'w-draft': pr({state: 'draft'}),
      },
    });

    assert.deepEqual(
      groups.map(g => [g.key, g.worktreeIds, g.mainThreadIds, g.defaultFolded]),
      [
        ['changes', ['w-changes'], [], false],
        ['failing', ['w-failing'], [], false],
        ['approved', ['w-approved'], [], false],
        ['open', ['w-open'], [], false],
        ['draft', ['w-draft'], [], false],
        ['none', ['w-none'], ['t-main'], false],
        ['merged', ['w-merged'], [], true],
      ],
    );
  });

  it('lists an empty No PR unless told the main checkout is not there', () => {
    const input = {
      worktrees: [{id: 'w-open'}],
      mainThreads: [],
      prs: {'w-open': pr({state: 'open'})},
    };

    assert.deepEqual(
      groupByPr(input).map(g => g.key),
      ['open', 'none'],
    );

    assert.deepEqual(
      groupByPr({...input, emptyFallback: false}).map(g => g.key),
      ['open'],
    );

    assert.deepEqual(
      groupByPr({
        worktrees: [],
        mainThreads: [],
        prs: {},
        emptyFallback: false,
      }),
      [],
    );

    assert.deepEqual(
      groupByPr({
        worktrees: [{id: 'w-none'}],
        mainThreads: [],
        prs: {},
        emptyFallback: false,
      }).map(g => g.key),
      ['none'],
    );
  });

  it('ignores PRs that closed or merged before the worktree was created', () => {
    const groups = groupByPr({
      worktrees: [
        {id: 'w-reused-closed', createdAt: 2000},
        {id: 'w-reused-merged', createdAt: 2000},
        {id: 'w-current-closed', createdAt: 1000},
        {id: 'w-current-merged', createdAt: 1000},
      ],
      mainThreads: [],
      prs: {
        'w-reused-closed': pr({state: 'closed', closedAt: 1500}),
        'w-reused-merged': pr({state: 'merged', closedAt: 1500}),
        'w-current-closed': pr({state: 'closed', closedAt: 1500}),
        'w-current-merged': pr({state: 'merged', closedAt: 1000}),
      },
      emptyFallback: false,
    });

    assert.deepEqual(
      groups.map(g => [g.key, g.worktreeIds]),
      [
        ['none', ['w-reused-closed', 'w-reused-merged']],
        ['merged', ['w-current-merged']],
        ['closed', ['w-current-closed']],
      ],
    );
  });
});

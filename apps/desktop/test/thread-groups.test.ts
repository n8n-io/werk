import assert from 'node:assert/strict';
import {describe, it} from 'node:test';

import type {ThreadSummary} from '@n8n-werk/protocol/host-api/types';

import {
  groupContains,
  groupPlaceThreads,
} from '../src/renderer/src/features/sidebar/thread-groups';

const thread = (
  overrides: Partial<ThreadSummary> & {id: string},
): ThreadSummary => ({
  projectId: 'p1',
  worktreeId: null,
  placement: 'local',
  title: overrides.id,
  createdAt: 100,
  updatedAt: 100,
  status: 'idle',
  archivedAt: null,
  unread: false,
  interrupted: false,
  failed: false,
  ...overrides,
});

describe('groupPlaceThreads', () => {
  it('nests same-place children under their parent and orders by latest activity', () => {
    const root = thread({id: 'root', updatedAt: 100});
    const c1 = thread({id: 'c1', startedBy: 'root', updatedAt: 300});
    const c2 = thread({id: 'c2', startedBy: 'root', updatedAt: 200});
    const solo = thread({id: 'solo', updatedAt: 250});

    const groups = groupPlaceThreads([root, c2, solo, c1]);
    assert.deepEqual(
      groups.map(g => g.root.id),
      ['root', 'solo'],
    );

    const first = groups[0];
    assert.ok(first);
    assert.deepEqual(
      first.children.map(c => c.id),
      ['c1', 'c2'],
    );

    assert.equal(groupContains(first, 'c2'), true);
    assert.equal(groupContains(first, 'solo'), false);
  });

  it('keeps threads top-level when their parent is not in this place', () => {
    const childInWorktree = thread({
      id: 'wt-child',
      worktreeId: 'wt-1',
      startedBy: 'main-parent',
      updatedAt: 200,
    });

    const groups = groupPlaceThreads([childInWorktree]);
    const first = groups[0];
    assert.equal(groups.length, 1);
    assert.ok(first);
    assert.equal(first.root.id, 'wt-child');
    assert.deepEqual(first.children, []);
  });

  it('flattens multi-level chains within a place and guards against cycles', () => {
    const root = thread({id: 'r', updatedAt: 100});
    const mid = thread({id: 'm', startedBy: 'r', updatedAt: 150});
    const leaf = thread({id: 'l', startedBy: 'm', updatedAt: 200});
    const cycA = thread({id: 'a', startedBy: 'b', updatedAt: 50});
    const cycB = thread({id: 'b', startedBy: 'a', updatedAt: 60});

    const groups = groupPlaceThreads([root, mid, leaf, cycA, cycB]);
    const rootGroup = groups.find(g => g.root.id === 'r');
    assert.ok(rootGroup);
    assert.deepEqual(
      rootGroup.children.map(c => c.id),
      ['l', 'm'],
    );
  });
});

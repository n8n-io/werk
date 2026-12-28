import assert from 'node:assert/strict';
import {test} from 'node:test';

import {
  movePinnedId,
  orderProjectsWithPins,
  partitionRailWorkspaces,
} from '../src/renderer/src/lib/rail-workspaces.ts';

const projects = Array.from({length: 10}, (_, i) => ({id: `p${i + 1}`}));

test('orderProjectsWithPins places pinned projects first in pin order', () => {
  const {pinned, unpinned, ordered} = orderProjectsWithPins(projects, [
    'p7',
    'p2',
    'deleted',
    'p7',
  ]);

  assert.deepEqual(
    pinned.map(p => p.id),
    ['p7', 'p2'],
  );

  assert.deepEqual(
    unpinned.map(p => p.id),
    ['p1', 'p3', 'p4', 'p5', 'p6', 'p8', 'p9', 'p10'],
  );

  assert.deepEqual(
    ordered.map(p => p.id),
    ['p7', 'p2', 'p1', 'p3', 'p4', 'p5', 'p6', 'p8', 'p9', 'p10'],
  );
});

test('partitionRailWorkspaces avoids +1 overflow and shows 5 or 6 workspaces directly', () => {
  for (const count of [5, 6]) {
    const res = partitionRailWorkspaces(projects.slice(0, count), ['p4'], {
      expanded: false,
      activeProjectId: 'p1',
    });

    assert.equal(res.hasOverflow, false, `expected no overflow for ${count}`);
    assert.deepEqual(res.hiddenUnpinned, []);
    assert.equal(res.promotedActiveId, null);
  }

  // 7 workspaces crosses the threshold (5 visible + "+2" hidden).
  const seven = partitionRailWorkspaces(projects.slice(0, 7), [], {
    expanded: false,
    activeProjectId: 'p1',
  });

  assert.equal(seven.hasOverflow, true);
  assert.equal(seven.visibleUnpinned.length, 5);
  assert.equal(seven.hiddenUnpinned.length, 2);
});

test('partitionRailWorkspaces collapses overflow, promotes active hidden workspace, and keeps canonical ordered', () => {
  const collapsed = partitionRailWorkspaces(projects, ['p1', 'p3', 'p6'], {
    expanded: false,
    activeProjectId: 'p1',
  });

  assert.deepEqual(
    collapsed.pinned.map(p => p.id),
    ['p1', 'p3', 'p6'],
  );

  assert.deepEqual(
    collapsed.visibleUnpinned.map(p => p.id),
    ['p2', 'p4'],
  );

  assert.deepEqual(
    collapsed.hiddenUnpinned.map(p => p.id),
    ['p5', 'p7', 'p8', 'p9', 'p10'],
  );

  assert.equal(collapsed.promotedActiveId, null);
  assert.equal(collapsed.hasOverflow, true);

  // When an unpinned workspace beyond the cap is active, it stays visible and ordered stays canonical.
  const promoted = partitionRailWorkspaces(projects, ['p1', 'p3', 'p6'], {
    expanded: false,
    activeProjectId: 'p9',
  });

  assert.deepEqual(
    promoted.visibleUnpinned.map(p => p.id),
    ['p2', 'p9'],
  );

  assert.deepEqual(
    promoted.hiddenUnpinned.map(p => p.id),
    ['p4', 'p5', 'p7', 'p8', 'p10'],
  );

  assert.equal(promoted.promotedActiveId, 'p9');
  assert.equal(
    promoted.ordered.findIndex(p => p.id === 'p9'),
    8,
  );

  assert.equal(promoted.hasOverflow, true);
});

test('partitionRailWorkspaces keeps at least two unpinned workspaces when many are pinned', () => {
  const res = partitionRailWorkspaces(
    projects,
    ['p1', 'p2', 'p3', 'p4', 'p5'],
    {
      expanded: false,
      activeProjectId: 'p1',
    },
  );

  assert.equal(res.pinned.length, 5);
  assert.deepEqual(
    res.visibleUnpinned.map(p => p.id),
    ['p6', 'p7'],
  );

  assert.deepEqual(
    res.hiddenUnpinned.map(p => p.id),
    ['p8', 'p9', 'p10'],
  );

  assert.equal(res.hasOverflow, true);
});

test('partitionRailWorkspaces expands all unpinned workspaces while keeping hasOverflow true', () => {
  const res = partitionRailWorkspaces(projects, ['p1', 'p3'], {
    expanded: true,
    activeProjectId: 'p1',
  });

  assert.equal(res.pinned.length, 2);
  assert.equal(res.visibleUnpinned.length, 8);
  assert.deepEqual(res.hiddenUnpinned, []);
  assert.equal(res.promotedActiveId, null);
  assert.equal(res.hasOverflow, true);
});

test('movePinnedId reorders pinned workspaces, prunes deleted IDs, and cancels on concurrent changes', () => {
  const known = new Set(['p1', 'p2']);

  // Prunes deleted IDs when the raw saved pins still match the drag snapshot.
  assert.deepEqual(
    movePinnedId(
      ['deleted', 'p1', 'p2'],
      'p1',
      1,
      ['deleted', 'p1', 'p2'],
      known,
    ),
    ['p2', 'p1'],
  );

  // Cancels the reorder if another window created and pinned a new workspace (not yet in known) mid-drag.
  assert.deepEqual(
    movePinnedId(['p1', 'p2', 'brand-new'], 'p1', 1, ['p1', 'p2'], known),
    ['p1', 'p2', 'brand-new'],
  );

  assert.deepEqual(movePinnedId(['p1', 'p2', 'p3'], 'p3', 0), [
    'p3',
    'p1',
    'p2',
  ]);
});

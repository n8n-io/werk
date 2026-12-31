import assert from 'node:assert/strict';
import test from 'node:test';

import {
  type FileTab,
  openFileTabInList,
} from '../src/renderer/src/features/artifacts/file-tabs.ts';

test('sidebar clicks reuse an existing clean file or diff tab in place', () => {
  const first = openFileTabInList([], 'src/a.ts', {
    from: 'tree',
    diff: 'branch',
    base: 'origin/main',
  });

  assert.equal(first.tabs.length, 1);
  assert.equal(first.tabs[0]?.fromTree, true);

  const second = openFileTabInList(first.tabs, 'src/b.ts', {
    from: 'tree',
    diff: 'branch',
    base: 'origin/main',
  });

  assert.equal(second.tabs.length, 1);
  assert.equal(second.tabs[0]?.path, 'src/b.ts');
  assert.equal(second.tabs[0]?.fromTree, true);

  // Switching between Changes and Files reuses the same clean sidebar tab.
  const third = openFileTabInList(second.tabs, 'src/c.ts', {from: 'tree'});
  assert.equal(third.tabs.length, 1);
  assert.equal(third.tabs[0]?.path, 'src/c.ts');
  assert.equal(third.tabs[0]?.diff, undefined);
});

test('a dirty sidebar tab is kept and a new tab opens instead', () => {
  const first = openFileTabInList([], 'src/a.ts', {
    from: 'tree',
    diff: 'unstaged',
  });

  const dirty = (tab: FileTab) => tab.path === 'src/a.ts';

  const second = openFileTabInList(first.tabs, 'src/b.ts', {
    from: 'tree',
    diff: 'unstaged',
    keep: dirty,
  });

  assert.deepEqual(
    second.tabs.map(t => ({path: t.path, fromTree: t.fromTree})),
    [
      {path: 'src/a.ts', fromTree: false},
      {path: 'src/b.ts', fromTree: true},
    ],
  );

  // Subsequent clicks reuse the new clean tab and leave the previously dirty tab alone.
  const third = openFileTabInList(second.tabs, 'src/c.ts', {
    from: 'tree',
    diff: 'unstaged',
    keep: () => false,
  });

  assert.deepEqual(
    third.tabs.map(t => ({path: t.path, fromTree: t.fromTree})),
    [
      {path: 'src/a.ts', fromTree: false},
      {path: 'src/c.ts', fromTree: true},
    ],
  );
});

test('Cmd/Ctrl+click (no from: tree) opens a new kept tab without replacing the reusable one', () => {
  const first = openFileTabInList([], 'src/a.ts', {
    from: 'tree',
    diff: 'unstaged',
  });

  // Cmd/Ctrl+click opens b.ts in a new tab.
  const second = openFileTabInList(first.tabs, 'src/b.ts', {diff: 'unstaged'});
  assert.deepEqual(
    second.tabs.map(t => ({path: t.path, fromTree: t.fromTree})),
    [
      {path: 'src/a.ts', fromTree: true},
      {path: 'src/b.ts', fromTree: false},
    ],
  );

  // Next normal click still reuses a.ts and leaves b.ts alone.
  const third = openFileTabInList(second.tabs, 'src/c.ts', {
    from: 'tree',
    diff: 'unstaged',
  });

  assert.deepEqual(
    third.tabs.map(t => ({path: t.path, fromTree: t.fromTree})),
    [
      {path: 'src/c.ts', fromTree: true},
      {path: 'src/b.ts', fromTree: false},
    ],
  );
});

test('Cmd/Ctrl+clicking an already-open sidebar tab promotes it so it is not replaced later', () => {
  const first = openFileTabInList([], 'src/a.ts', {from: 'tree'});
  const promoted = openFileTabInList(first.tabs, 'src/a.ts');
  assert.equal(promoted.tabs.length, 1);
  assert.equal(promoted.tabs[0]?.fromTree, false);

  const next = openFileTabInList(promoted.tabs, 'src/b.ts', {from: 'tree'});
  assert.deepEqual(
    next.tabs.map(t => t.path),
    ['src/a.ts', 'src/b.ts'],
  );
});

test('Changes only replaces a preview in the selected pane', () => {
  const left = openFileTabInList([], 'a.ts', {from: 'tree', diff: 'unstaged'});
  const right = openFileTabInList(left.tabs, 'b.ts', {diff: 'unstaged'});
  const inPane = (tab: FileTab) => tab.id !== left.id;
  const clicked = openFileTabInList(right.tabs, 'c.ts', {
    from: 'tree',
    diff: 'staged',
    inPane,
  });

  assert.deepEqual(
    clicked.tabs.map(t => t.path),
    ['a.ts', 'b.ts', 'c.ts'],
  );

  const next = openFileTabInList(clicked.tabs, 'd.ts', {
    from: 'tree',
    diff: 'unstaged',
    inPane,
  });

  assert.deepEqual(
    next.tabs.map(t => t.path),
    ['a.ts', 'b.ts', 'd.ts'],
  );

  assert.equal(next.tabs[0]?.fromTree, true);
});

test('source: true sets and increments the source request counter on each Open as Text', () => {
  const opened = openFileTabInList([], 'README.md', {
    from: 'tree',
    source: true,
  });

  assert.equal(opened.tabs[0]?.source, 1);

  // Re-opening the same tab with Open as Text bumps the counter so FileView switches back to source mode.
  const reopened = openFileTabInList(opened.tabs, 'README.md', {
    from: 'tree',
    source: true,
  });

  assert.equal(reopened.tabs[0]?.source, 2);

  // Opening normally leaves the existing counter unchanged.
  const normal = openFileTabInList(reopened.tabs, 'README.md', {
    from: 'tree',
  });

  assert.equal(normal.tabs[0]?.source, 2);
});

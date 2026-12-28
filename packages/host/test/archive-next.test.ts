import assert from 'node:assert/strict';
import {mkdtempSync, mkdirSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';

import {createHost} from '../src/create-host.ts';
import type {ThreadMeta} from '../src/stores/workspace-store.ts';
import {
  expandWithSubthreads,
  threadAfterArchive,
} from '../src/threads/sidebar-order.ts';
import {testEnv} from './host-env.ts';

const thread = (
  id: string,
  updatedAt: number,
  extra: Partial<ThreadMeta> = {},
): ThreadMeta => ({
  id,
  workspaceId: 'p',
  title: id,
  createdAt: 0,
  updatedAt,
  worktreeId: null,
  placement: 'local',
  ...extra,
});

const skipped = [
  thread('other-project', 2.5, {workspaceId: 'q'}),
  thread('archived', 2.2, {archivedAt: 1}),
  thread('run', 2.1, {automationId: 'a'}),
  thread('review', 2.05, {reviewOf: 'x'}),
  thread('bot-own', 2.02, {privateTo: 'bot'}),
];

test('the thread below opens: the next less recently active one in the project', () => {
  const open = thread('open', 3);
  const threads = [
    thread('above', 4),
    open,
    ...skipped,
    thread('below', 2),
    thread('older', 1),
  ];

  assert.equal(threadAfterArchive(threads, open)?.id, 'below');
});

test('worktree and cloud threads are in the same list', () => {
  const open = thread('open', 3);
  const threads = [open, thread('cloud', 2, {placement: 'cloud'})];
  assert.equal(threadAfterArchive(threads, open)?.id, 'cloud');
});

test('the last thread falls back to the one above, the only one to none', () => {
  const top = thread('top', 2);
  const last = thread('last', 1);
  assert.equal(threadAfterArchive([top, last], last)?.id, 'top');
  assert.equal(threadAfterArchive([top], top), undefined);
});

test('an automation run has no neighbours', () => {
  const run = thread('run', 2, {automationId: 'a'});
  const threads = [thread('newer', 3), run, thread('older', 1)];
  assert.equal(threadAfterArchive(threads, run), undefined);
});

test('expandWithSubthreads collects transitive active descendants and guards against cycles', () => {
  const threads = [
    thread('root', 10),
    thread('child-a', 9, {startedBy: 'root'}),
    thread('child-wt', 8, {startedBy: 'root', worktreeId: 'wt-1'}),
    thread('grandchild', 7, {startedBy: 'child-a'}),
    thread('archived-mid', 6, {startedBy: 'root', archivedAt: 100}),
    thread('leaf-under-archived', 5, {startedBy: 'archived-mid'}),
    thread('other', 4),
    thread('cyc-a', 3, {startedBy: 'cyc-b'}),
    thread('cyc-b', 2, {startedBy: 'cyc-a'}),
  ];

  assert.deepEqual(expandWithSubthreads(threads, ['root']), [
    'root',
    'child-a',
    'grandchild',
    'leaf-under-archived',
  ]);

  assert.deepEqual(expandWithSubthreads(threads, ['cyc-a']), [
    'cyc-a',
    'cyc-b',
  ]);
});

test('archiveThreads cascades to subthreads and leaves already-archived or unrelated threads alone', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'loop-archive-sub-'));
  const projectDir = join(dir, 'project');
  mkdirSync(projectDir, {recursive: true});
  const host = await createHost({
    env: testEnv(join(dir, 'data')),
    loadCatalog: false,
  });

  try {
    const {store} = host.context;
    const project = store.createWorkspace({
      name: 'App',
      sources: [{kind: 'folder', path: projectDir}],
    });

    const root = store.createThread(project.id, 'Root');
    const child = store.createThread(
      project.id,
      'Child',
      undefined,
      undefined,
      'local',
      {startedBy: root.id},
    );

    const grandchild = store.createThread(
      project.id,
      'Grandchild',
      undefined,
      undefined,
      'local',
      {startedBy: child.id},
    );

    const alreadyArchived = store.createThread(
      project.id,
      'Old child',
      undefined,
      undefined,
      'local',
      {startedBy: root.id},
    );

    store.updateThread(alreadyArchived.id, {archivedAt: 12345});
    const sibling = store.createThread(project.id, 'Sibling');

    // Open the subthread, then archive its parent: active thread moves to sibling.
    host.context.activate(project.id, child.id);
    await host.handlers.archiveThreads([root.id], true);

    assert.ok(store.thread(root.id)?.archivedAt);
    assert.ok(store.thread(child.id)?.archivedAt);
    assert.ok(store.thread(grandchild.id)?.archivedAt);
    assert.equal(store.thread(alreadyArchived.id)?.archivedAt, 12345);
    assert.equal(store.thread(sibling.id)?.archivedAt, undefined);
    assert.equal(store.activeThreadId, sibling.id);

    // Unarchiving only unarchives the explicitly requested thread(s).
    await host.handlers.archiveThreads([root.id], false);
    assert.equal(store.thread(root.id)?.archivedAt, undefined);
    assert.ok(store.thread(child.id)?.archivedAt);
  } finally {
    await host.dispose();
    rmSync(dir, {recursive: true, force: true});
  }
});

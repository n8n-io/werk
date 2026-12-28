import assert from 'node:assert/strict';
import {test} from 'node:test';

import {
  BINDINGS,
  BindingBackend,
  type HostBinding,
} from '../src/data/host-bindings.ts';
import {MemoryBackend} from '../src/data/memory-backend.ts';
import {memoryStorage} from '../src/data/memory-storage.ts';
import {exportSyncMeta, importSyncMeta} from '../src/data/sync.ts';

// Two computers on one account: the cloud server keeps every computer's paths in its own host binding.
const DESKTOP = 'host_desktop';
const SERVER = 'host_server';

const worktree = {
  id: 'w1',
  createdAt: 2,
  repos: [
    {
      repoRoot: '/Users/me/rokura',
      path: '/data/worktrees/p1/w1/rokura',
      branch: 'feat/x',
    },
  ],
};

const project = (withWorktree: boolean, path = '/Users/me/rokura') => ({
  id: 'p1',
  name: 'Loop',
  createdAt: 1,
  sources: [{id: 's1', kind: 'folder', name: 'rokura', path}],
  ...(withWorktree && {worktrees: [worktree]}),
});

const bindingOf = async (rows: MemoryBackend, host: string) =>
  ((await rows.load(BINDINGS)) as HostBinding[]).find(b => b.hostId === host);

const storageFor = (rows: MemoryBackend, host: string) => ({
  ...memoryStorage(),
  workspace: new BindingBackend(rows, host),
});

/**
 * The cloud has a worktree this desktop made while it kept its data on the server; the desktop's local database
 * predates it.
 */
async function setup(localPath = '/Users/me/rokura') {
  const cloud = new MemoryBackend();
  await new BindingBackend(cloud, DESKTOP).write({
    projects: {put: [project(true)], delete: []},
  });

  const local = new MemoryBackend();
  await new BindingBackend(local, DESKTOP).write({
    projects: {put: [project(false, localPath)], delete: []},
  });

  return {cloud, local};
}

test('server-side export joined with its own binding sends blank paths for desktop worktrees', async () => {
  const {cloud} = await setup();
  const meta = await exportSyncMeta(storageFor(cloud, SERVER));
  const [sent] = meta.collections.projects as {
    worktrees?: {repos: unknown[]}[];
  }[];

  assert.deepEqual(sent?.worktrees?.[0]?.repos[0], {
    repoRoot: '',
    path: '',
    branch: 'feat/x',
  });
});

test('export for the requesting desktop keeps its worktree paths through a sync round trip', async () => {
  const {cloud, local} = await setup();

  const meta = await exportSyncMeta(storageFor(cloud, DESKTOP));
  await importSyncMeta(storageFor(local, DESKTOP), meta, 'merge');

  assert.deepEqual((await bindingOf(local, DESKTOP))?.worktrees.w1, [
    {repoRoot: '/Users/me/rokura', path: '/data/worktrees/p1/w1/rokura'},
  ]);

  const back = await exportSyncMeta(storageFor(local, DESKTOP));
  await importSyncMeta(storageFor(cloud, DESKTOP), back, 'merge');

  assert.deepEqual((await bindingOf(cloud, DESKTOP))?.worktrees.w1, [
    {repoRoot: '/Users/me/rokura', path: '/data/worktrees/p1/w1/rokura'},
  ]);
});

test('a desktop whose paths were already blanked gets them back on the next host-aware sync', async () => {
  // State left by the bad sync: the worktree and folder are known locally, but with empty paths.
  const {cloud, local} = await setup('');
  const blanked = await exportSyncMeta(storageFor(cloud, SERVER));
  await importSyncMeta(storageFor(local, DESKTOP), blanked, 'merge');
  assert.deepEqual((await bindingOf(local, DESKTOP))?.worktrees.w1, [
    {repoRoot: '', path: ''},
  ]);

  const healed = await exportSyncMeta(storageFor(cloud, DESKTOP));
  await importSyncMeta(storageFor(local, DESKTOP), healed, 'merge');

  const binding = await bindingOf(local, DESKTOP);
  assert.deepEqual(binding?.worktrees.w1, [
    {repoRoot: '/Users/me/rokura', path: '/data/worktrees/p1/w1/rokura'},
  ]);

  assert.equal(binding?.sources.s1, '/Users/me/rokura');
});

test('another computer syncing does not overwrite this desktop paths on the server', async () => {
  const {cloud} = await setup();
  const other = new MemoryBackend();
  await new BindingBackend(other, 'host_other').write({
    projects: {put: [project(true, '/home/other/rokura')], delete: []},
  });

  // The other computer has never seen this worktree on disk: its copy has blank worktree paths.
  const otherMeta = await exportSyncMeta(storageFor(cloud, 'host_other'));
  await importSyncMeta(storageFor(other, 'host_other'), otherMeta, 'merge');
  await importSyncMeta(
    storageFor(cloud, 'host_other'),
    await exportSyncMeta(storageFor(other, 'host_other')),
    'merge',
  );

  assert.deepEqual((await bindingOf(cloud, DESKTOP))?.worktrees.w1, [
    {repoRoot: '/Users/me/rokura', path: '/data/worktrees/p1/w1/rokura'},
  ]);

  assert.equal(
    (await bindingOf(cloud, DESKTOP))?.sources.s1,
    '/Users/me/rokura',
  );
});

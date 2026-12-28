import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {randomBytes} from 'node:crypto';
import {mkdtempSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {test} from 'node:test';

import {testEnv} from './host-env.ts';

const git = (dir: string, ...args: string[]) =>
  execFileSync('git', ['-C', dir, ...args], {encoding: 'utf8'}).trim();

test('a worktree thread is snapshotted, owned by this host, and its snapshot dropped with it', async () => {
  const {WorkspaceStore} = await import('../src/stores/workspace-store.ts');

  const {SettingsStore} = await import('../src/stores/settings-store.ts');
  const {ThreadSnapshots} = await import('../src/threads/thread-snapshots.ts');
  const {hostId} = await import('../src/index.ts');

  const dataDir = mkdtempSync(path.join(tmpdir(), 'loop-snap-data-'));
  const repo = mkdtempSync(path.join(tmpdir(), 'loop-snap-repo-'));
  git(repo, 'init', '-q', '-b', 'main');
  writeFileSync(path.join(repo, 'a.txt'), 'one\n');
  git(repo, 'add', '.');
  git(
    repo,
    '-c',
    'user.name=t',
    '-c',
    'user.email=t@t',
    'commit',
    '-qm',
    'init',
  );

  const store = await WorkspaceStore.open(null, dataDir);
  const project = store.createWorkspace({
    name: 'p',
    sources: [{kind: 'folder', path: repo}],
  });

  const worktreeId = 'w1';
  store.addWorktree(project.id, {
    id: worktreeId,
    createdAt: Date.now(),
    repos: [{repoRoot: repo, path: repo, branch: 'main', baseBranch: null}],
  });

  const thread = store.createThread(project.id, 'hi', undefined, worktreeId);
  assert.equal(thread.owner?.hostId, hostId(dataDir));

  writeFileSync(path.join(repo, 'a.txt'), 'two\n');
  const {localThreadRepos} = await import('../src/git/thread-repos.ts');
  const snapshots = new ThreadSnapshots(
    store,
    await SettingsStore.open(testEnv(dataDir)),
    id => localThreadRepos(store, id),
    () => {},
  );

  await snapshots.flush([thread.id]);
  const ref = `refs/rokura/${thread.id}`;
  assert.equal(git(repo, 'show', `${ref}:a.txt`), 'two');

  store.deleteThread(thread.id);
  await new Promise(r => setTimeout(r, 300));
  assert.throws(() => git(repo, 'rev-parse', '--verify', '-q', ref));
  assert.equal(store.turnHistory(thread.id).exists(), false);
});

test('a Local thread records each turn, and its history rebuilds it in a fresh checkout after a wipe', async () => {
  const {WorkspaceStore} = await import('../src/stores/workspace-store.ts');

  const {SettingsStore} = await import('../src/stores/settings-store.ts');
  const {ThreadSnapshots} = await import('../src/threads/thread-snapshots.ts');
  const {localThreadRepos} = await import('../src/git/thread-repos.ts');
  const {rebuildWorkspace} = await import('../src/index.ts');

  const dataDir = mkdtempSync(path.join(tmpdir(), 'loop-snap-data-'));
  const repo = mkdtempSync(path.join(tmpdir(), 'loop-snap-repo-'));
  git(repo, 'init', '-q', '-b', 'main');
  writeFileSync(path.join(repo, 'a.txt'), 'one\n');
  git(repo, 'add', '.');
  git(repo, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'i');
  const base = git(repo, 'rev-parse', 'HEAD');

  const store = await WorkspaceStore.open(null, dataDir);
  const project = store.createWorkspace({
    name: 'p',
    sources: [{kind: 'folder', path: repo}],
  });

  const thread = store.createThread(project.id, 'hi');
  const snapshots = new ThreadSnapshots(
    store,
    await SettingsStore.open(testEnv(dataDir)),
    id => localThreadRepos(store, id),
    () => {},
  );

  writeFileSync(path.join(repo, 'a.txt'), 'two\n');
  await snapshots.request(thread.id);
  // Nothing changed: no new turn.
  await snapshots.request(thread.id);
  writeFileSync(path.join(repo, 'b.txt'), 'new\n');
  await snapshots.request(thread.id);

  const history = store.turnHistory(thread.id);
  const index = history.read();
  assert.deepEqual(
    index.turns.map(t => t.turn),
    [1, 2],
  );

  const [only] = index.repos;
  assert.equal(only?.base, base);
  assert.equal(only?.branch, 'main');

  // git checkout -f && git clean -fd: the uncommitted work is gone from the checkout.
  git(repo, 'checkout', '-f');
  git(repo, 'clean', '-fdq');

  const target = path.join(mkdtempSync(path.join(tmpdir(), 'rk-')), 'w');
  const result = await rebuildWorkspace({
    repoDir: repo,
    target,
    base: only!.base,
    patches: history.patches().get(only!.key)!,
    expectTree: index.turns.at(-1)!.repos[only!.key]!.tree,
  });

  assert.equal(result.verified, true);
  assert.equal(git(target, 'show', ':a.txt').trim(), 'one');
  assert.match(
    git(target, 'status', '--porcelain'),
    /M a\.txt[\s\S]*\?\? b\.txt/,
  );
});

test('turn history over its cap squashes the oldest turns into one patch', async () => {
  const {WorkspaceStore} = await import('../src/stores/workspace-store.ts');

  const {SettingsStore} = await import('../src/stores/settings-store.ts');
  const {ThreadSnapshots} = await import('../src/threads/thread-snapshots.ts');
  const {localThreadRepos} = await import('../src/git/thread-repos.ts');
  const {listTurnSnapshots, rebuildWorkspace} = await import('../src/index.ts');

  const dataDir = mkdtempSync(path.join(tmpdir(), 'loop-snap-data-'));
  const repo = mkdtempSync(path.join(tmpdir(), 'loop-snap-repo-'));
  git(repo, 'init', '-q', '-b', 'main');
  writeFileSync(path.join(repo, 'a.txt'), 'one\n');
  git(repo, 'add', '.');
  git(repo, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'i');

  const store = await WorkspaceStore.open(null, dataDir);
  const project = store.createWorkspace({
    name: 'p',
    sources: [{kind: 'folder', path: repo}],
  });

  const thread = store.createThread(project.id, 'hi');
  const settings = await SettingsStore.open(testEnv(dataDir));
  const snapshots = new ThreadSnapshots(
    store,
    settings,
    id => localThreadRepos(store, id),
    () => {},
  );

  // A cap of a few KB: each turn adds ~4 KB of incompressible data so gzipped patches still exceed the cap.
  Object.defineProperty(settings, 'turnHistoryBytes', {value: 5000});

  for (let i = 1; i <= 4; i++) {
    writeFileSync(
      path.join(repo, `f${i}.txt`),
      randomBytes(3000).toString('base64'),
    );

    await snapshots.request(thread.id);
  }

  const history = store.turnHistory(thread.id);
  const index = history.read();
  assert.ok(index.turns.length < 4);
  assert.equal(index.turns[0]?.squashed, true);
  assert.deepEqual(
    (await listTurnSnapshots(repo, thread.id)).map(t => t.turn),
    index.turns.map(t => t.turn),
  );

  const [only] = index.repos;
  const target = path.join(mkdtempSync(path.join(tmpdir(), 'rk-')), 'w');
  const result = await rebuildWorkspace({
    repoDir: repo,
    target,
    base: only!.base,
    patches: history.patches().get(only!.key)!,
    expectTree: index.turns.at(-1)!.repos[only!.key]!.tree,
  });

  assert.equal(result.verified, true);
});

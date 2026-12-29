import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';

import {Git, localRepos} from '../src/git/git';
import {localGit} from '../src/git/git-host';
import {GitLocks} from '../src/git/git-locks';
import {
  isInternalWorktreePath,
  POOL_DIR_NAME,
  sweepStalePools,
  WorktreePool,
} from '../src/worktrees/worktree-pool';
import * as wt from '../src/worktrees/worktrees';

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, {cwd, encoding: 'utf8'}).trim();
}

function makeTempRepo(): {root: string; bare: string; base: string} {
  const base = mkdtempSync(join(tmpdir(), 'werk-perf-test-'));
  const bare = join(base, 'origin.git');
  const root = join(base, 'repo');
  mkdirSync(bare, {recursive: true});
  mkdirSync(root, {recursive: true});

  git(bare, 'init', '--bare', '-b', 'main');
  git(root, 'init', '-b', 'main');
  git(root, 'config', 'user.email', 'test@n8n-werk.local');
  git(root, 'config', 'user.name', 'Test');
  writeFileSync(join(root, 'README.md'), 'hello\n');
  writeFileSync(join(root, '.gitignore'), '.env\ncache.bin\nnode_modules/\n');
  git(root, 'add', '.');
  git(root, 'commit', '-m', 'init');
  git(root, 'remote', 'add', 'origin', bare);
  git(root, 'push', '-u', 'origin', 'main');

  return {root, bare, base};
}

const tick = (ms = 10) => new Promise<void>(r => setTimeout(r, ms));

test('GitLocks: meta lock does not block unrelated checkout repo lock, and surfaces holder label on fail-fast', async () => {
  const locks = new GitLocks();
  const base = mkdtempSync(join(tmpdir(), 'werk-lock-scope-'));

  try {
    const repoRoot = join(base, 'main');
    const wtA = join(base, 'wt-a');
    const wtB = join(base, 'wt-b');
    mkdirSync(repoRoot);
    mkdirSync(wtA);
    mkdirSync(wtB);

    let releaseCreate!: () => void;
    const createGate = new Promise<void>(r => (releaseCreate = r));
    const log: string[] = [];

    // Creating wtB holds only meta:<repoRoot>
    const creating = locks.acquire(
      [GitLocks.meta(repoRoot)],
      async () => {
        log.push('create-b start');
        await createGate;
        log.push('create-b end');
      },
      {wait: true, label: 'Creating worktree feat/b'},
    );

    await tick();
    assert.deepEqual(log, ['create-b start']);

    // Commit in unrelated wtA runs immediately without waiting for create-b
    await locks.repo(wtA, async () => {
      log.push('commit-a');
    });

    assert.deepEqual(log, ['create-b start', 'commit-a']);

    // Fail-fast op needing meta:<repoRoot> rejects with the holder label
    await assert.rejects(
      locks.acquire(
        [GitLocks.meta(repoRoot), GitLocks.repo(repoRoot)],
        async () => {},
        {wait: false, label: 'Swapping feat/a with Local'},
      ),
      /Another worktree operation is still running \(Creating worktree feat\/b\)\./,
    );

    // Queued op (wait: true) needing meta:<repoRoot> lines up cleanly behind create-b
    const queued = locks.acquire(
      [GitLocks.meta(repoRoot)],
      async () => {
        log.push('create-c');
      },
      {wait: true, label: 'Creating worktree feat/c'},
    );

    releaseCreate();
    await Promise.all([creating, queued]);
    assert.deepEqual(log, [
      'create-b start',
      'commit-a',
      'create-b end',
      'create-c',
    ]);

    assert.equal(locks.anyBusy(), false);
  } finally {
    rmSync(base, {recursive: true, force: true});
  }
});

test('GitLocks: atomic multi-key acquisition is deadlock-free under opposite-order multi-repo contention', async () => {
  const locks = new GitLocks();
  const keysA = ['meta:/r1', 'meta:/r2', 'repo:/wt1'];
  const keysB = ['repo:/wt1', 'meta:/r2', 'meta:/r1'];
  const order: string[] = [];

  await Promise.all([
    locks.acquire(
      keysA,
      async () => {
        order.push('A-start');
        await tick(15);
        order.push('A-end');
      },
      {wait: true, label: 'Op A'},
    ),
    locks.acquire(
      keysB,
      async () => {
        order.push('B-start');
        await tick(5);
        order.push('B-end');
      },
      {wait: true, label: 'Op B'},
    ),
  ]);

  assert.deepEqual(order, ['A-start', 'A-end', 'B-start', 'B-end']);
  assert.equal(locks.anyBusy(), false);
});

test('GitLocks: cloudMeta and cloudRepo scopes are independent from each other and from local', async () => {
  const locks = new GitLocks();
  let release!: () => void;
  const gate = new Promise<void>(r => (release = r));

  const holding = locks.acquire(
    [GitLocks.cloudMeta('ws1', '/work/repo')],
    () => gate,
    {wait: true, label: 'Cloud create'},
  );

  await tick();
  // Unrelated cloud checkout isn't blocked by cloudMeta
  let ran = false;
  await locks.acquire(
    [GitLocks.cloudRepo('ws1', '/work/.worktrees/a')],
    async () => {
      ran = true;
    },
  );

  assert.equal(ran, true);

  // Another cloudMeta fail-fast sees the holder label
  await assert.rejects(
    locks.acquire([GitLocks.cloudMeta('ws1', '/work/repo')], async () => {}, {
      wait: false,
    }),
    /Cloud create/,
  );

  release();
  await holding;
});

test('fetchDefaultBranches: TTL skips redundant fetches and ttlMs=0 forces refresh', async () => {
  const {root, base} = makeTempRepo();

  try {
    let fetchCalls = 0;
    const countingHost = {
      ...localGit,
      gitRaw: async (
        cwd: string,
        args: readonly string[],
        env?: Record<string, string>,
      ) => {
        if (args[0] === 'fetch') fetchCalls++;

        return localGit.gitRaw(cwd, args, env);
      },
    };

    const g = new Git(countingHost);

    await wt.fetchDefaultBranches([root], g, {ttlMs: 60_000});
    assert.equal(fetchCalls, 1);

    // Within TTL: skipped
    await wt.fetchDefaultBranches([root], g, {ttlMs: 60_000});
    assert.equal(fetchCalls, 1);

    // Explicit ttlMs: 0 bypasses cache
    await wt.fetchDefaultBranches([root], g, {ttlMs: 0});
    assert.equal(fetchCalls, 2);

    wt.clearFetchCache(g);
    await wt.fetchDefaultBranches([root], g, {ttlMs: 60_000});
    assert.equal(fetchCalls, 3);
  } finally {
    rmSync(base, {recursive: true, force: true});
  }
});

test('copyIgnored: CoW copyFile preserves contents, skips existing files, and runs outside addWorktrees when skipCopy=true', async () => {
  const {root, base} = makeTempRepo();

  try {
    writeFileSync(join(root, '.env'), 'API_KEY=secret\n');
    writeFileSync(join(root, 'cache.bin'), Buffer.alloc(1024 * 1024, 42));

    const wtDir = join(base, 'wt-skip');
    const repos = await wt.createWorktrees(
      [root],
      wtDir,
      'feat/cow-test',
      undefined,
      localRepos,
      ['.env', 'cache.bin'],
      {skipCopy: true},
    );

    // Ignored files were NOT copied inside addWorktrees
    assert.equal(existsSync(join(repos[0]!.path, '.env')), false);
    assert.equal(existsSync(join(repos[0]!.path, 'cache.bin')), false);

    // Pre-existing file at destination is preserved (COPYFILE_EXCL)
    writeFileSync(join(repos[0]!.path, '.env'), 'CUSTOM=keep\n');

    await wt.copyIgnoredForRepos(repos, ['.env', 'cache.bin'], localRepos);
    assert.equal(
      readFileSync(join(repos[0]!.path, '.env'), 'utf8'),
      'CUSTOM=keep\n',
    );

    assert.equal(
      readFileSync(join(repos[0]!.path, 'cache.bin')).length,
      1024 * 1024,
    );

    await wt.removeWorktrees(
      repos,
      {deleteBranch: true, force: true},
      localRepos,
    );

    await wt.drainPendingTrash();
  } finally {
    rmSync(base, {recursive: true, force: true});
  }
});

test('removeWorktrees: atomic rename-to-trash detaches worktree immediately and deletes asynchronously; falls back cleanly if rename fails', async () => {
  const {root, base} = makeTempRepo();

  try {
    const trashRoot = join(base, 'worktrees', '.trash');
    const wtDir = join(base, 'worktrees', 'ws1', 'w1');
    const repos = await wt.createWorktrees(
      [root],
      wtDir,
      'feat/fast-rm',
      undefined,
      localRepos,
    );

    // Populate nested files
    const nm = join(repos[0]!.path, 'node_modules', 'pkg');
    mkdirSync(nm, {recursive: true});
    writeFileSync(join(nm, 'index.js'), 'module.exports = 1;\n');

    const deferredTrash: string[] = [];
    await wt.removeWorktrees(
      repos,
      {
        deleteBranch: true,
        force: true,
        trashRoot,
        onTrash: paths => deferredTrash.push(...paths),
      },
      localRepos,
    );

    // Original path is immediately gone and unregistered from git, while trash still exists until scheduled
    assert.equal(existsSync(repos[0]!.path), false);
    assert.equal(deferredTrash.length, 1);
    assert.equal(existsSync(deferredTrash[0]!), true);
    const listed = await localRepos.listWorktrees(root);
    assert.equal(listed.length, 1);

    // Schedule async deletion and drain
    wt.scheduleTrashRemoval(localRepos, deferredTrash);
    await wt.drainPendingTrash();
    assert.equal(existsSync(deferredTrash[0]!), false);

    // Now test Windows-style rename failure fallback (EBUSY)
    const repos2 = await wt.createWorktrees(
      [root],
      join(base, 'worktrees', 'ws1', 'w2'),
      'feat/fallback-rm',
      undefined,
      localRepos,
    );

    const failingRenameGit = new Git({
      ...localGit,
      rename: async () => {
        const err = new Error(
          'EBUSY: resource busy or locked',
        ) as NodeJS.ErrnoException;

        err.code = 'EBUSY';
        throw err;
      },
    });

    await wt.removeWorktrees(
      repos2,
      {deleteBranch: true, force: true, trashRoot},
      failingRenameGit,
    );

    assert.equal(existsSync(repos2[0]!.path), false);
    assert.equal((await localRepos.listWorktrees(root)).length, 1);
  } finally {
    await wt.drainPendingTrash();
    rmSync(base, {recursive: true, force: true});
  }
});

test('WorktreePool: warms detached slot, claims via git worktree move + checkout, hides from outside detection, and cleans up on drop/sweep', async () => {
  const {root, base} = makeTempRepo();

  try {
    const dataDir = join(base, 'data');
    const locks = new GitLocks();
    const pool = new WorktreePool(dataDir, locks, localRepos);

    pool.scheduleWarm('ws1', [root], 0);
    await pool.waitForWarm('ws1');

    // Verify warm slot exists as detached HEAD and is classified as internal
    const listed = await localRepos.listWorktrees(root);
    assert.equal(listed.length, 2);
    const pooled = listed[1]!;
    assert.equal(pooled.branch, null);
    assert.equal(isInternalWorktreePath(pooled.path), true);

    // Claim slot and create worktree using it
    const warmPaths = pool.claim('ws1', [root]);
    assert.ok(warmPaths);
    assert.equal(warmPaths.size, 1);

    const targetDir = join(dataDir, 'worktrees', 'ws1', 'wt-claimed');
    const repos = await wt.createWorktrees(
      [root],
      targetDir,
      'feat/from-pool',
      undefined,
      localRepos,
      [],
      {preferRemoteDefault: true, skipCopy: true, warmPaths},
    );

    assert.equal(repos.length, 1);
    assert.equal(repos[0]!.branch, 'feat/from-pool');
    assert.equal(
      git(repos[0]!.path, 'branch', '--show-current'),
      'feat/from-pool',
    );

    assert.equal(existsSync(join(repos[0]!.path, 'README.md')), true);

    // Re-warm and drop workspace
    pool.scheduleWarm('ws1', [root], 0);
    await pool.waitForWarm('ws1');
    await pool.dropWorkspace('ws1');
    await wt.drainPendingTrash();

    // Only main + wt-claimed remain
    const afterDrop = await localRepos.listWorktrees(root);
    assert.equal(afterDrop.length, 2);

    // Test startup sweep of leftover .trash and .pool directories
    const staleTrash = join(
      dataDir,
      'worktrees',
      '.trash',
      '.werk-trash-stale',
    );

    const stalePool = join(
      dataDir,
      'worktrees',
      'ws-stale',
      POOL_DIR_NAME,
      'slot-1',
    );

    mkdirSync(staleTrash, {recursive: true});
    mkdirSync(stalePool, {recursive: true});
    writeFileSync(join(staleTrash, 'a.txt'), 'x');
    writeFileSync(join(stalePool, 'b.txt'), 'y');

    await wt.sweepStaleTrash(join(dataDir, 'worktrees'));
    await sweepStalePools(join(dataDir, 'worktrees'));

    assert.equal(existsSync(staleTrash), false);
    assert.equal(existsSync(stalePool), false);

    await wt.removeWorktrees(
      repos,
      {deleteBranch: true, force: true},
      localRepos,
    );

    await wt.drainPendingTrash();
    await pool.dispose();
  } finally {
    await wt.drainPendingTrash();
    rmSync(base, {recursive: true, force: true});
  }
});

test('threadWorktreeHost.apply: concurrent action=create queues behind an active meta lock instead of failing fast', async () => {
  const {root, base} = makeTempRepo();

  try {
    const dataDir = join(base, 'data');
    const locks = new GitLocks();
    const worktrees: Array<{id: string; createdAt: number; repos: any[]}> = [];
    const project = {
      id: 'ws1',
      name: 'App',
      sources: [{kind: 'folder', path: root}],
      groups: [],
      worktrees,
    };

    const threads = new Map([
      [
        't1',
        {
          id: 't1',
          workspaceId: 'ws1',
          worktreeId: null as string | null,
          placement: 'local' as const,
        },
      ],
      [
        't2',
        {
          id: 't2',
          workspaceId: 'ws1',
          worktreeId: null as string | null,
          placement: 'local' as const,
        },
      ],
    ]);

    const ctx = {
      env: {dataDir, cloudOnly: false},
      gitLocks: locks,
      worktreePool: new WorktreePool(dataDir, locks, localRepos),
      settings: {worktreeCopy: [], featureFlag: () => false},
      effectivePlacement: () => 'local',
      broadcastWorkspace: () => {},
      broadcastSession: () => {},
      bots: {ofThread: () => undefined, ofWorkspace: () => undefined},
      threads: {
        retarget: () => {},
        invalidate: () => {},
        status: () => 'idle',
        cachedEvents: () => [],
      },
      store: {
        thread: (id: string) => threads.get(id),
        workspace: () => project,
        addWorktree: (_ws: string, w: any) => worktrees.push(w),
        setThreadsWorktree: (ids: string[], wtId: string | null) => {
          for (const id of ids) {
            const t = threads.get(id);
            if (t) t.worktreeId = wtId;
          }
        },
      },
    } as any;

    const {threadWorktreeHost} = await import('../src/worktrees/thread-move');
    const h1 = threadWorktreeHost(ctx, 't1');
    const h2 = threadWorktreeHost(ctx, 't2');

    // Run two concurrent agent worktree creates side by side: both should succeed (queued, not fail-fast).
    const [r1, r2] = await Promise.all([
      h1.apply({
        domain: 'worktree',
        action: 'create',
        branch: 'feat/agent-1',
        base: 'origin/main',
        from: 'Local',
        to: 'feat/agent-1',
        changes: [],
        carry: false,
      }),
      h2.apply({
        domain: 'worktree',
        action: 'create',
        branch: 'feat/agent-2',
        base: 'origin/main',
        from: 'Local',
        to: 'feat/agent-2',
        changes: [],
        carry: false,
      }),
    ]);

    assert.match(r1, /feat\/agent-1/);
    assert.match(r2, /feat\/agent-2/);
    assert.equal(worktrees.length, 2);

    await ctx.worktreePool.dispose();
    await wt.removeWorktrees(
      worktrees.flatMap(w => w.repos),
      {deleteBranch: true, force: true},
      localRepos,
    );

    await wt.drainPendingTrash();
  } finally {
    await wt.drainPendingTrash();
    rmSync(base, {recursive: true, force: true});
  }
});

test('addWorktrees cleans up unconsumed warmPaths and empty .pool slot dirs when creation fails', async () => {
  const {root, base} = makeTempRepo();

  try {
    const dataDir = join(base, 'data');
    const locks = new GitLocks();
    const pool = new WorktreePool(dataDir, locks, localRepos);

    pool.scheduleWarm('ws1', [root], 0);
    await pool.waitForWarm('ws1');

    const warmPaths = pool.claim('ws1', [root]);
    assert.ok(warmPaths);
    const warmCheckout = warmPaths.get(root)!;
    const warmSlotDir = join(warmCheckout, '..');

    // Attempt to create a worktree on an already-existing branch ('main') -> plan() throws before consuming warmPaths.
    await assert.rejects(
      wt.createWorktrees(
        [root],
        join(dataDir, 'worktrees', 'ws1', 'wt-fail'),
        'main',
        undefined,
        localRepos,
        [],
        {warmPaths},
      ),
      /already has a branch called main/,
    );

    // The unconsumed warm worktree and its empty slot directory must both be cleaned up (zero orphans).
    assert.equal(existsSync(warmCheckout), false);
    assert.equal(existsSync(warmSlotDir), false);
    assert.equal((await localRepos.listWorktrees(root)).length, 1);

    await pool.dispose();
  } finally {
    await wt.drainPendingTrash();
    rmSync(base, {recursive: true, force: true});
  }
});

test('detachWorktree removes empty parent worktreeId directory under dataDir/worktrees', async () => {
  const {root, base} = makeTempRepo();

  try {
    const trashRoot = join(base, 'worktrees', '.trash');
    const wtParent = join(base, 'worktrees', 'ws1', 'wt-uuid-1');
    const repos = await wt.createWorktrees(
      [root],
      wtParent,
      'feat/clean-parent',
      undefined,
      localRepos,
    );

    assert.equal(existsSync(wtParent), true);
    await wt.removeWorktrees(
      repos,
      {deleteBranch: true, force: true, trashRoot},
      localRepos,
    );

    await wt.drainPendingTrash();

    assert.equal(existsSync(repos[0]!.path), false);
    assert.equal(existsSync(wtParent), false);
  } finally {
    await wt.drainPendingTrash();
    rmSync(base, {recursive: true, force: true});
  }
});

test('GitLocks: identical concurrent labels release their exact entry without colliding', async () => {
  const locks = new GitLocks();
  let release1!: () => void;
  let release2!: () => void;
  const g1 = new Promise<void>(r => (release1 = r));
  const g2 = new Promise<void>(r => (release2 = r));

  const p1 = locks.acquire(['meta:/r'], () => g1, {
    wait: true,
    label: 'Same label',
  });

  const p2 = locks.acquire(['meta:/r'], () => g2, {
    wait: true,
    label: 'Same label',
  });

  await tick();
  assert.equal(locks.holderOf(['meta:/r']), 'Same label');

  release1();
  await p1;
  await tick();
  assert.equal(locks.holderOf(['meta:/r']), 'Same label');

  release2();
  await p2;
  assert.equal(locks.holderOf(['meta:/r']), undefined);
  assert.equal(locks.anyBusy(), false);
});

test('removeWorktrees refuses to delete an unrelated git repo cloned at a stale worktree path', async () => {
  const {root, base} = makeTempRepo();

  try {
    const wtDir = join(base, 'worktrees', 'ws1', 'stale');
    const repos = await wt.createWorktrees(
      [root],
      wtDir,
      'feat/stale-path',
      undefined,
      localRepos,
    );

    const oldPath = repos[0]!.path;
    // User removes/moves the worktree outside Werk and clones an unrelated repo into the old path.
    rmSync(oldPath, {recursive: true, force: true});
    mkdirSync(oldPath, {recursive: true});
    git(oldPath, 'init', '-b', 'main');
    git(oldPath, 'config', 'user.email', 'other@test.local');
    git(oldPath, 'config', 'user.name', 'Other');
    writeFileSync(join(oldPath, 'precious.txt'), 'do not delete\n');
    git(oldPath, 'add', '.');
    git(oldPath, 'commit', '-m', 'unrelated');

    await wt.removeWorktrees(
      repos,
      {
        deleteBranch: false,
        force: true,
        trashRoot: join(base, 'worktrees', '.trash'),
      },
      localRepos,
    );

    await wt.drainPendingTrash();

    // Unrelated repo must still be intact!
    assert.equal(existsSync(join(oldPath, 'precious.txt')), true);
    assert.equal(
      readFileSync(join(oldPath, 'precious.txt'), 'utf8'),
      'do not delete\n',
    );
  } finally {
    await wt.drainPendingTrash();
    rmSync(base, {recursive: true, force: true});
  }
});

test('removeWorktrees refuses git-locked worktrees and does not run onBeforeDetach on refused removal', async () => {
  const {root, base} = makeTempRepo();

  try {
    const repos = await wt.createWorktrees(
      [root],
      join(base, 'worktrees', 'ws1', 'locked'),
      'feat/locked',
      undefined,
      localRepos,
    );

    // 1. Uncommitted changes without force: refused, onBeforeDetach not called.
    writeFileSync(join(repos[0]!.path, 'dirty.txt'), 'wip\n');
    let detached = false;
    await assert.rejects(
      wt.removeWorktrees(
        repos,
        {
          deleteBranch: true,
          force: false,
          onBeforeDetach: () => {
            detached = true;
          },
        },
        localRepos,
      ),
      /uncommitted changes/,
    );

    assert.equal(detached, false);
    assert.equal(existsSync(repos[0]!.path), true);

    // 2. Git-locked worktree even with force=true: refused, folder preserved, onBeforeDetach not called.
    git(root, 'worktree', 'lock', repos[0]!.path);
    await assert.rejects(
      wt.removeWorktrees(
        repos,
        {
          deleteBranch: true,
          force: true,
          onBeforeDetach: () => {
            detached = true;
          },
        },
        localRepos,
      ),
      /locked in git/,
    );

    assert.equal(detached, false);
    assert.equal(existsSync(repos[0]!.path), true);

    // Unlock and remove cleanly.
    git(root, 'worktree', 'unlock', repos[0]!.path);
    await wt.removeWorktrees(
      repos,
      {
        deleteBranch: true,
        force: true,
        onBeforeDetach: () => {
          detached = true;
        },
      },
      localRepos,
    );

    assert.equal(detached, true);
    await wt.drainPendingTrash();
  } finally {
    await wt.drainPendingTrash();
    rmSync(base, {recursive: true, force: true});
  }
});

test('Git stash and stashDrop serialize per repository across concurrent worktrees', async () => {
  const {root, base} = makeTempRepo();

  try {
    const [w1] = await wt.createWorktrees(
      [root],
      join(base, 'w1'),
      'feat/s1',
      undefined,
      localRepos,
    );

    const [w2] = await wt.createWorktrees(
      [root],
      join(base, 'w2'),
      'feat/s2',
      undefined,
      localRepos,
    );

    writeFileSync(join(w1!.path, 'a.txt'), 'from w1\n');
    writeFileSync(join(w2!.path, 'b.txt'), 'from w2\n');

    // Use two distinct Git wrappers over the same GitHost (matching Cloud's `new Git(machine.git)` per call).
    const g1 = new Git(localGit);
    const g2 = new Git(localGit);

    const [sha1, sha2] = await Promise.all([
      g1.stash(w1!.path, 'stash-1'),
      g2.stash(w2!.path, 'stash-2'),
    ]);

    assert.ok(sha1);
    assert.ok(sha2);
    assert.notEqual(sha1, sha2);

    // Drop both concurrently via separate Git wrappers: neither should drop the other's entry prematurely.
    await Promise.all([
      g1.stashDrop(w1!.path, sha1),
      g2.stashDrop(w2!.path, sha2),
    ]);

    const remaining = git(root, 'stash', 'list');
    assert.equal(remaining, '');

    await wt.removeWorktrees(
      [w1!, w2!],
      {deleteBranch: true, force: true},
      localRepos,
    );

    await wt.drainPendingTrash();
  } finally {
    await wt.drainPendingTrash();
    rmSync(base, {recursive: true, force: true});
  }
});

test('sweepStalePools prunes stale Git worktree registrations from crashed pool slots', async () => {
  const {root, base} = makeTempRepo();

  try {
    const dataDir = join(base, 'data');
    const locks = new GitLocks();
    const pool = new WorktreePool(dataDir, locks, localRepos);

    pool.scheduleWarm('ws1', [root], 0);
    await pool.waitForWarm('ws1');
    assert.equal((await localRepos.listWorktrees(root)).length, 2);

    // Simulate crash: sweepStalePools runs on next startup without dispose() having run.
    await sweepStalePools(join(dataDir, 'worktrees'), localRepos);
    assert.equal((await localRepos.listWorktrees(root)).length, 1);
  } finally {
    rmSync(base, {recursive: true, force: true});
  }
});

test('claimWarm is not invoked when branch validation fails', async () => {
  const {root, base} = makeTempRepo();

  try {
    let claimed = false;
    await assert.rejects(
      wt.existingBranchWorktrees(
        [root],
        join(base, 'wt-missing'),
        'nonexistent-branch',
        localRepos,
        [],
        {
          claimWarm: () => {
            claimed = true;

            return undefined;
          },
        },
      ),
      /no branch called nonexistent-branch/,
    );

    assert.equal(claimed, false);
  } finally {
    rmSync(base, {recursive: true, force: true});
  }
});

test('GitLocks: background lock never causes a foreground wait=false operation to fail fast', async () => {
  const locks = new GitLocks();
  let releaseBg!: () => void;
  const bgGate = new Promise<void>(r => (releaseBg = r));
  const order: string[] = [];

  const bg = locks.acquire(
    ['meta:/r'],
    async () => {
      order.push('bg-start');
      await bgGate;
      order.push('bg-end');
    },
    {wait: true, background: true, label: 'Pre-warming worktree'},
  );

  await tick();
  const fg = locks.acquire(
    ['meta:/r'],
    async () => {
      order.push('fg');
    },
    {wait: false, label: 'Merging feat/x'},
  );

  releaseBg();
  await Promise.all([bg, fg]);
  assert.deepEqual(order, ['bg-start', 'bg-end', 'fg']);
  assert.equal(locks.anyBusy(), false);
});

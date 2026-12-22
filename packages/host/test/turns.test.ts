import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdtempSync, readFileSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';

import {
  dropSnapshot,
  listTurnSnapshots,
  rebuildWorkspace,
  snapshotThread,
  turnDiff,
} from '../src/index.ts';

const git = (dir: string, ...args: string[]) =>
  execFileSync('git', ['-C', dir, ...args], {encoding: 'utf8'}).trim();

function repo(): string {
  const dir = mkdtempSync(join(tmpdir(), 'loop-turns-'));
  git(dir, 'init', '--quiet', '-b', 'main');
  git(dir, 'config', 'user.email', 't@t');
  git(dir, 'config', 'user.name', 't');
  writeFileSync(join(dir, 'a.txt'), 'one\n');
  git(dir, 'add', '.');
  git(dir, 'commit', '--quiet', '-m', 'init');

  return dir;
}

async function turn(dir: string, n: number) {
  const r = await snapshotThread({dir, threadId: 't', turn: n});
  assert.notEqual(r.status, 'skipped');

  return r as Extract<typeof r, {commit: string}>;
}

test('per-turn diffs rebuild the thread exactly, whatever made the changes', async () => {
  const dir = repo();
  const base = git(dir, 'rev-parse', 'HEAD');

  writeFileSync(join(dir, 'a.txt'), 'two\n');
  writeFileSync(join(dir, 'new.txt'), 'made by a formatter\n');
  const t1 = await turn(dir, 1);
  // The user commits in between: diffs are between trees, so the rebuild doesn't need that commit.
  git(dir, 'add', 'a.txt');
  git(dir, 'commit', '--quiet', '-m', 'mid-thread');
  writeFileSync(join(dir, 'new.txt'), 'edited\n');
  writeFileSync(join(dir, 'bin.dat'), Buffer.from([0, 1, 2, 255]));
  const t2 = await turn(dir, 2);

  assert.deepEqual(
    (await listTurnSnapshots(dir, 't')).map(t => t.turn),
    [1, 2],
  );

  const d1 = await turnDiff({root: dir, from: base, to: t1.commit});
  const d2 = await turnDiff({root: dir, from: t1.commit, to: t2.commit});
  assert.deepEqual(d1.files.sort(), ['a.txt', 'new.txt']);
  assert.deepEqual(d2.files.sort(), ['bin.dat', 'new.txt']);

  const target = join(mkdtempSync(join(tmpdir(), 'loop-rebuild-')), 'w');
  const result = await rebuildWorkspace({
    repoDir: dir,
    target,
    base,
    patches: [d1.patch, d2.patch],
    expectTree: t2.tree,
  });

  assert.deepEqual(result, {
    applied: 2,
    conflicts: [],
    failed: null,
    verified: true,
  });

  assert.equal(readFileSync(join(target, 'a.txt'), 'utf8'), 'two\n');
  assert.equal(readFileSync(join(target, 'new.txt'), 'utf8'), 'edited\n');
  assert.deepEqual([...readFileSync(join(target, 'bin.dat'))], [0, 1, 2, 255]);
  assert.equal(git(target, 'rev-parse', 'HEAD'), base);

  await dropSnapshot(dir, 't');
  assert.deepEqual(await listTurnSnapshots(dir, 't'), []);
});

test('big files are named, not carried, and a conflicting patch stops the rebuild with markers', async () => {
  const dir = repo();
  const base = git(dir, 'rev-parse', 'HEAD');
  writeFileSync(join(dir, 'big.bin'), Buffer.alloc(2048, 7));
  writeFileSync(join(dir, 'a.txt'), 'agent\n');
  const t1 = await turn(dir, 1);

  const d = await turnDiff({
    root: dir,
    from: base,
    to: t1.commit,
    maxFileBytes: 1024,
  });

  assert.deepEqual(
    d.notCarried.map(f => [f.path, f.bytes]),
    [['big.bin', 2048]],
  );

  assert.doesNotMatch(d.patch, /big\.bin/);

  // The other device's base already changed a.txt differently.
  git(dir, 'stash', '--include-untracked', '--quiet');
  writeFileSync(join(dir, 'a.txt'), 'theirs\n');
  git(dir, 'commit', '--quiet', '-am', 'theirs');
  const moved = git(dir, 'rev-parse', 'HEAD');

  const target = join(mkdtempSync(join(tmpdir(), 'loop-rebuild-')), 'w');
  const result = await rebuildWorkspace({
    repoDir: dir,
    target,
    base: moved,
    patches: [d.patch],
  });

  assert.equal(result.applied, 0);
  assert.deepEqual(result.conflicts, ['a.txt']);
  assert.match(readFileSync(join(target, 'a.txt'), 'utf8'), /<<<<<<</);
});

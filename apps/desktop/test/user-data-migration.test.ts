import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';

import {
  needsWorktreeRepair,
  repairMigratedWorktrees,
  resolveAndMigrateUserData,
} from '../src/main/user-data-migration';

function tempDir(prefix: string): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

test('new user gets n8n Werk with no leftBehind or migratedFrom', () => {
  const appData = tempDir('werk-mig-new-');

  try {
    const res = resolveAndMigrateUserData(appData);
    assert.equal(res.dir, join(appData, 'n8n Werk'));
    assert.equal(res.leftBehind, undefined);
    assert.equal(res.migratedFrom, undefined);
  } finally {
    rmSync(appData, {recursive: true, force: true});
  }
});

test('existing n8n Loop userData migrates to n8n Werk, leaves symlink, and is idempotent', () => {
  const appData = tempDir('werk-mig-loop-');

  try {
    const loopDir = join(appData, 'n8n Loop');
    const werkDir = join(appData, 'n8n Werk');
    mkdirSync(loopDir, {recursive: true});
    writeFileSync(join(loopDir, 'settings.json'), '{"policy":"yolo"}');

    const first = resolveAndMigrateUserData(appData);
    assert.equal(first.dir, werkDir);
    assert.equal(first.migratedFrom, loopDir);
    assert.equal(first.leftBehind, undefined);
    assert.equal(
      readFileSync(join(werkDir, 'settings.json'), 'utf8'),
      '{"policy":"yolo"}',
    );

    assert.equal(lstatSync(loopDir).isSymbolicLink(), true);
    assert.equal(realpathSync(loopDir), realpathSync(werkDir));

    // Second launch is a no-op and does not treat the symlink as leftBehind.
    const second = resolveAndMigrateUserData(appData);
    assert.equal(second.dir, werkDir);
    assert.equal(second.migratedFrom, undefined);
    assert.equal(second.leftBehind, undefined);
  } finally {
    rmSync(appData, {recursive: true, force: true});
  }
});

test('repairMigratedWorktrees rewrites gitdir back-pointers so worktrees work even without the symlink', async () => {
  const root = tempDir('werk-mig-wt-');

  try {
    const appData = join(root, 'appData');
    const repoDir = join(root, 'my-repo');
    const loopDir = join(appData, 'n8n Loop');
    const werkDir = join(appData, 'n8n Werk');
    mkdirSync(repoDir, {recursive: true});
    mkdirSync(loopDir, {recursive: true});

    execFileSync('git', ['init', '-b', 'main'], {cwd: repoDir});
    execFileSync('git', ['config', 'user.email', 'test@example.com'], {
      cwd: repoDir,
    });

    execFileSync('git', ['config', 'user.name', 'Test'], {cwd: repoDir});
    writeFileSync(join(repoDir, 'README.md'), 'hello\n');
    execFileSync('git', ['add', '.'], {cwd: repoDir});
    execFileSync('git', ['commit', '-m', 'init'], {cwd: repoDir});

    const oldWtPath = join(loopDir, 'worktrees', 'proj-1', 'wt-1', 'my-repo');
    mkdirSync(join(loopDir, 'worktrees', 'proj-1', 'wt-1'), {recursive: true});
    execFileSync('git', ['worktree', 'add', '-b', 'feat/migrated', oldWtPath], {
      cwd: repoDir,
    });

    const res = resolveAndMigrateUserData(appData);
    assert.equal(res.dir, werkDir);
    assert.equal(res.migratedFrom, loopDir);
    assert.equal(needsWorktreeRepair(werkDir), true);

    const repair = await repairMigratedWorktrees(werkDir);
    assert.equal(repair.repaired, 1);
    assert.equal(repair.failed, 0);
    assert.equal(needsWorktreeRepair(werkDir), false);

    // Delete the backward symlink to prove git worktree repair updated .git/worktrees/*/gitdir itself.
    unlinkSync(loopDir);
    assert.equal(existsSync(loopDir), false);

    const newWtPath = join(werkDir, 'worktrees', 'proj-1', 'wt-1', 'my-repo');
    const branch = execFileSync('git', ['branch', '--show-current'], {
      cwd: newWtPath,
      encoding: 'utf8',
    }).trim();

    assert.equal(branch, 'feat/migrated');
  } finally {
    rmSync(root, {recursive: true, force: true});
  }
});

test('when both real n8n Werk and real n8n Loop dirs exist, neither is clobbered and n8n Loop is leftBehind', () => {
  const appData = tempDir('werk-mig-both-');

  try {
    const loopDir = join(appData, 'n8n Loop');
    const werkDir = join(appData, 'n8n Werk');
    mkdirSync(loopDir, {recursive: true});
    mkdirSync(werkDir, {recursive: true});

    const res = resolveAndMigrateUserData(appData);
    assert.equal(res.dir, werkDir);
    assert.equal(res.migratedFrom, undefined);
    assert.equal(res.leftBehind, loopDir);
  } finally {
    rmSync(appData, {recursive: true, force: true});
  }
});

test('a saved CLI session alone qualifies for migration past a Werk cache', () => {
  const appData = tempDir('werk-mig-cli-');

  try {
    const legacy = join(appData, 'n8n Loop');
    mkdirSync(legacy);
    mkdirSync(join(appData, 'n8n Werk', 'Cache'), {recursive: true});
    writeFileSync(join(legacy, 'cli-session.json'), '{}');
    const result = resolveAndMigrateUserData(appData);
    assert.equal(result.migratedFrom, legacy);
    assert.equal(
      readFileSync(join(result.dir, 'cli-session.json'), 'utf8'),
      '{}',
    );
  } finally {
    rmSync(appData, {recursive: true, force: true});
  }
});

test('stub n8n Werk dir (e.g. Crashpad only) is displaced so populated n8n Loop migrates', () => {
  const appData = tempDir('werk-mig-stub-');

  try {
    const loopDir = join(appData, 'n8n Loop');
    const werkDir = join(appData, 'n8n Werk');
    mkdirSync(join(werkDir, 'Crashpad'), {recursive: true});
    mkdirSync(loopDir, {recursive: true});
    writeFileSync(join(loopDir, 'workspace.json'), '{"version":6}');

    const res = resolveAndMigrateUserData(appData);
    assert.equal(res.dir, werkDir);
    assert.equal(res.migratedFrom, loopDir);
    assert.equal(res.leftBehind, undefined);
    assert.equal(
      readFileSync(join(werkDir, 'workspace.json'), 'utf8'),
      '{"version":6}',
    );
  } finally {
    rmSync(appData, {recursive: true, force: true});
  }
});

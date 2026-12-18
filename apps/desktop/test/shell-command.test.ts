import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {
  chmodSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {before, mock, test} from 'node:test';
import {promisify} from 'node:util';

import type {ShellCommandEnv} from '../src/main/shell-command.ts';

mock.module('electron', {exports: {app: {}}});

type Env = ShellCommandEnv;

let mod: typeof import('../src/main/shell-command.ts');

before(async () => {
  mod = await import('../src/main/shell-command.ts');
});

/** The module under test, on `env`. */
const shellCommand = (env: Env) => mod.shellCommand(env);

/** A fake machine: the app's launcher and a `bin` folder in a temp folder, with an admin runner that runs as this user. */
function machine(overrides: Partial<Env> = {}) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'shell-command-')));
  const launcher = join(root, 'n8n Loop.app/Contents/Resources/bin/loop');
  mkdirSync(join(launcher, '..'), {recursive: true});
  writeFileSync(launcher, '#!/bin/sh\necho app\n', {mode: 0o755});
  const bin = join(root, 'usr/local/bin');
  const admin: string[][] = [];

  const env: Env = {
    platform: 'darwin',
    isPackaged: true,
    inApplications: true,
    launcher,
    target: join(bin, 'loop'),
    searchPath: () => bin,
    runAsAdmin: async (script, args) => {
      admin.push(args);
      await promisify(execFile)('/bin/sh', ['-c', script, 'loop', ...args]);
    },
    ...overrides,
  };

  return {root, bin, launcher, target: env.target, admin, env};
}

/** What's at `path`, as `ls -l` would tell it apart: nothing, a link and where to, or a file's text. */
function onDisk(path: string): string {
  try {
    const stat = lstatSync(path);

    return stat.isSymbolicLink()
      ? `link → ${readlinkSync(path)}`
      : `file: ${readFileSync(path, 'utf8')}`;
  } catch {
    return 'nothing';
  }
}

test('status is missing when nothing is at the target', () => {
  const m = machine();

  assert.deepEqual(shellCommand(m.env).status(), {
    state: 'missing',
    path: m.target,
  });
});

test("status is installed for this app's link", async () => {
  const m = machine();
  const status = await shellCommand(m.env).install(false);

  assert.deepEqual(status, {state: 'installed', path: m.target});
  assert.equal(onDisk(m.target), `link → ${m.launcher}`);
  assert.deepEqual(m.admin, [], 'a writable folder needs no password');
});

test("uninstall removes only this app's link", async () => {
  const m = machine();
  const command = shellCommand(m.env);
  await command.install(false);

  assert.deepEqual(await command.uninstall(), {
    state: 'missing',
    path: m.target,
  });

  assert.equal(onDisk(m.target), 'nothing');

  // Someone else's file stays, and so does a link to another app.
  writeFileSync(m.target, 'other');
  await assert.rejects(command.uninstall(), /isn't n8n Loop's/);
  assert.equal(onDisk(m.target), 'file: other');
});

test('a cancelled admin prompt rejects and leaves the target untouched', async () => {
  const m = machine({
    runAsAdmin: async () => {
      throw new mod.AdminCancelled();
    },
  });

  mkdirSync(m.bin, {recursive: true});
  chmodSync(m.bin, 0o555);

  try {
    await assert.rejects(shellCommand(m.env).install(false), {
      message: 'Installation cancelled.',
    });

    assert.equal(onDisk(m.target), 'nothing');
  } finally {
    chmodSync(m.bin, 0o755);
  }
});

test('another file at the target is reported as other and kept without replace', async () => {
  const m = machine();
  mkdirSync(m.bin, {recursive: true});
  writeFileSync(m.target, '#!/bin/sh\necho old\n', {mode: 0o755});
  const command = shellCommand(m.env);

  assert.deepEqual(command.status(), {state: 'other', path: m.target});
  await assert.rejects(command.install(false), /already exists/);
  assert.equal(onDisk(m.target), 'file: #!/bin/sh\necho old\n');

  assert.deepEqual(await command.install(true), {
    state: 'installed',
    path: m.target,
  });

  assert.equal(onDisk(m.target), `link → ${m.launcher}`);
});

test('a link to another app is other, with where it points', () => {
  const m = machine();
  mkdirSync(m.bin, {recursive: true});
  symlinkSync(
    '/Applications/Old Loop.app/Contents/Resources/bin/loop',
    m.target,
  );

  assert.deepEqual(shellCommand(m.env).status(), {
    state: 'other',
    path: m.target,
    target: '/Applications/Old Loop.app/Contents/Resources/bin/loop',
  });
});

test('a folder that needs a password installs and uninstalls through the admin runner', async () => {
  const m = machine();
  mkdirSync(m.bin, {recursive: true});
  // The fake runner runs as this user, so it may write only while the folder is open again.
  const runAsAdmin = m.env.runAsAdmin;
  const env: Env = {
    ...m.env,
    runAsAdmin: async (script, args) => {
      chmodSync(m.bin, 0o755);
      await runAsAdmin(script, args);
    },
  };

  chmodSync(m.bin, 0o555);
  assert.equal((await shellCommand(env).install(false)).state, 'installed');
  assert.equal(onDisk(m.target), `link → ${m.launcher}`);
  assert.deepEqual(m.admin, [[m.launcher, m.target, m.bin]]);

  chmodSync(m.bin, 0o555);
  assert.equal((await shellCommand(env).uninstall()).state, 'missing');
  assert.equal(onDisk(m.target), 'nothing');
  assert.deepEqual(m.admin[1], [m.launcher, m.target]);
});

test('a missing bin folder is created by the install', async () => {
  const m = machine();

  assert.equal((await shellCommand(m.env).install(false)).state, 'installed');
  assert.equal(onDisk(m.target), `link → ${m.launcher}`);
});

test('install and uninstall can run twice with the same result', async () => {
  const m = machine();
  const command = shellCommand(m.env);

  await command.install(false);
  assert.equal((await command.install(false)).state, 'installed');
  assert.equal(onDisk(m.target), `link → ${m.launcher}`);

  await command.uninstall();
  assert.equal((await command.uninstall()).state, 'missing');
});

test('a folder at the target is never replaced', async () => {
  const m = machine();
  mkdirSync(m.target, {recursive: true});

  await assert.rejects(shellCommand(m.env).install(true), /is a folder/);
  assert.ok(lstatSync(m.target).isDirectory());
});

test('installed names an earlier loop on PATH that a new terminal runs instead', async () => {
  const m = machine();
  const npm = join(m.root, 'npm/bin');
  mkdirSync(npm, {recursive: true});
  writeFileSync(join(npm, 'loop'), '#!/bin/sh\n', {mode: 0o755});
  const plain = join(m.root, 'plain');
  mkdirSync(plain);
  // Not executable, so a shell skips it.
  writeFileSync(join(plain, 'loop'), 'text');

  const command = shellCommand({
    ...m.env,
    searchPath: () => [plain, npm, m.bin].join(':'),
  });

  assert.deepEqual(await command.install(false), {
    state: 'installed',
    path: m.target,
    shadowedBy: join(npm, 'loop'),
  });

  // After the target on PATH, another loop doesn't shadow it.
  const after = shellCommand({
    ...m.env,
    searchPath: () => [m.bin, npm].join(':'),
  });

  assert.deepEqual(after.status(), {state: 'installed', path: m.target});
});

test('unavailable says why, and install refuses with nothing written', async () => {
  const cases = [
    [{platform: 'linux'}, 'not-mac'],
    [{isPackaged: false}, 'not-packaged'],
    [{inApplications: false}, 'not-in-applications'],
  ] as const;

  for (const [overrides, reason] of cases) {
    const m = machine(overrides);
    const command = shellCommand(m.env);

    assert.deepEqual(command.status(), {state: 'unavailable', reason});
    await assert.rejects(command.install(true), /can't install/);
    assert.equal(onDisk(m.target), 'nothing');
  }
});

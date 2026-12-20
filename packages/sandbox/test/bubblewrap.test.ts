import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import {createServer} from 'node:net';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test, type TestContext} from 'node:test';

import {LocalSandbox} from '../src/index.ts';

const linux = {skip: process.platform !== 'linux'};

function fixture(t: TestContext) {
  const parent = mkdtempSync(join(tmpdir(), 'loop-bwrap-'));
  t.after(() => rmSync(parent, {recursive: true, force: true}));
  const root = join(parent, 'project with spaces');
  const other = join(parent, 'other');
  mkdirSync(root);
  mkdirSync(other);
  writeFileSync(join(other, 'private'), 'host only');

  return {root, other, sandbox: new LocalSandbox({root})};
}

test(
  'Linux auto isolates commands, private temp files and host environment',
  linux,
  async t => {
    const {root, other, sandbox} = fixture(t);
    assert.equal(sandbox.canEscalate, true);
    assert.match(sandbox.description, /Bubblewrap/);
    symlinkSync(other, join(root, 'outside'));
    const key = 'LOOP_TEST_PRIVATE_TOKEN';
    process.env[key] = 'host only';
    t.after(() => {
      delete process.env[key];
    });

    const result = await sandbox.exec(
      'set -e; echo ok > local; echo temp > /tmp/test; test ! -e outside/private; test -z "$LOOP_TEST_PRIVATE_TOKEN"; test ! -e /run/user/$(id -u)/bus; grep NoNewPrivs /proc/self/status',
    );

    assert.equal(result.exitCode, 0, result.output);
    assert.match(result.output, /NoNewPrivs:\s+1/);
    assert.equal(readFileSync(join(root, 'local'), 'utf8'), 'ok\n');
    assert.notEqual(
      (await sandbox.exec('echo bad > outside/private')).exitCode,
      0,
    );

    assert.equal(readFileSync(join(other, 'private'), 'utf8'), 'host only');
    assert.equal((await sandbox.exec('test ! -e /tmp/test')).exitCode, 0);
    const denied = await sandbox.exec('echo bad > /usr/loop-test-denied');
    assert.equal(denied.sandboxDenied, true);
  },
);

test(
  'approved folders, explicit outside execution and retarget work independently',
  linux,
  async t => {
    const {root, other, sandbox} = fixture(t);
    assert.equal(
      (await sandbox.exec('cat "' + other + '/private"', {unsandboxed: true}))
        .output,
      'host only',
    );

    sandbox.allowFolder(other);
    const write = await sandbox.exec('echo ok > approved', {cwd: other});
    assert.equal(write.exitCode, 0, write.output);
    assert.equal(readFileSync(join(other, 'approved'), 'utf8'), 'ok\n');
    writeFileSync(join(root, 'old'), 'old');
    sandbox.retarget([{name: 'new', path: other}]);
    const moved = await sandbox.exec('test ! -e "' + root + '/old" && pwd');
    assert.equal(moved.output.trim(), other);
  },
);

test(
  'a changed mount fails closed instead of following a symlink or retrying on host',
  linux,
  async t => {
    const {root, other, sandbox} = fixture(t);
    renameSync(root, root + '-old');
    symlinkSync(other, root);
    await assert.rejects(
      sandbox.exec('touch marker'),
      /ENOTDIR|ELOOP|folder changed/,
    );

    assert.equal(existsSync(join(other, 'marker')), false);
  },
);

test(
  'untrusted .git pointers cannot grant access; real worktree status is readable',
  linux,
  async t => {
    const {root, other, sandbox} = fixture(t);
    writeFileSync(join(root, '.git'), 'gitdir: ' + other);
    assert.equal(
      (await sandbox.exec('test ! -e "' + other + '/private"')).exitCode,
      0,
    );

    const git = (...args: string[]) =>
      execFileSync(
        'git',
        ['-c', 'user.name=test', '-c', 'user.email=test@example.org', ...args],
        {cwd: other, stdio: 'ignore'},
      );

    git('init', '-q');
    git('commit', '--allow-empty', '-m', 'initial');
    const linked = join(other, '..', 'linked');
    git('worktree', 'add', '--detach', linked);
    sandbox.retarget([{name: 'repo', path: linked}]);
    const status = await sandbox.exec('git status --porcelain');
    assert.equal(status.exitCode, 0, status.output);
    const write = await sandbox.exec('touch "' + other + '/.git/not-allowed"');
    assert.notEqual(write.exitCode, 0);
    assert.equal(existsSync(join(other, '.git/not-allowed')), false);
  },
);

test(
  'only full networking reaches a host loopback listener',
  linux,
  async t => {
    const {root} = fixture(t);
    const server = createServer(socket => socket.end());
    t.after(() => {
      server.close();
    });

    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    assert.ok(address && typeof address !== 'string');

    for (const allowNetwork of ['off', 'git', 'full'] as const) {
      const box = new LocalSandbox({root, allowNetwork});
      const result = await box.exec(
        "/bin/bash -c 'echo test >/dev/tcp/127.0.0.1/" + address.port + "'",
        {timeoutMs: 3000},
      );

      assert.equal(result.timedOut, false);
      assert.equal(
        result.exitCode === 0,
        allowNetwork === 'full',
        result.output,
      );
    }
  },
);

test('timeout and cancellation stop sandbox children', linux, async t => {
  const {sandbox} = fixture(t);
  const timed = await sandbox.exec('sleep 30', {timeoutMs: 150});
  assert.equal(timed.timedOut, true);
  const controller = new AbortController();
  const stopped = await sandbox.exec('echo ready; sleep 30', {
    signal: controller.signal,
    timeoutMs: 3000,
    onChunk: () => controller.abort(),
  });

  assert.match(stopped.output, /ready/);
  assert.equal(stopped.timedOut, false);
  assert.notEqual(stopped.exitCode, 0);
});

test(
  'if namespaces are denied, the command is not retried on the host',
  linux,
  () => {
    // Exercise a real launch failure without changing kernel or AppArmor settings.
    const script = [
      "import {LocalSandbox} from './src/index.ts';",
      'const box = new LocalSandbox({root: process.cwd()});',
      "const result = await box.exec('echo unexpected-execution');",
      'console.log(JSON.stringify(result));',
    ].join('\n');

    const output = execFileSync(
      '/usr/bin/bwrap',
      [
        '--ro-bind',
        '/',
        '/',
        '--dev',
        '/dev',
        '--proc',
        '/proc',
        '--unshare-user',
        '--disable-userns',
        '--',
        process.execPath,
        '--import',
        'tsx',
        '--input-type=module',
        '-e',
        script,
      ],
      {encoding: 'utf8', cwd: new URL('../', import.meta.url)},
    );

    const result = JSON.parse(output);
    assert.notEqual(result.exitCode, 0);
    assert.match(result.output, /Linux sandbox could not start/);
    assert.doesNotMatch(result.output, /unexpected-execution/);
  },
);

test(
  'unavailable AppImage sandbox never falls back to the system or host',
  linux,
  async t => {
    const {root, sandbox} = fixture(t);
    const previous = process.env.LOOP_BWRAP;
    process.env.LOOP_BWRAP = 'unavailable';

    try {
      await assert.rejects(
        sandbox.exec('touch unexpected'),
        /Linux sandbox could not start/,
      );

      assert.equal(existsSync(join(root, 'unexpected')), false);
    } finally {
      if (previous === undefined) delete process.env.LOOP_BWRAP;
      else process.env.LOOP_BWRAP = previous;
    }
  },
);

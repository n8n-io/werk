import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {test} from 'node:test';

import {LocalSandbox} from '../src/index.ts';

function tempDir(prefix: string): string {
  return realpathSync(mkdtempSync(path.join(tmpdir(), prefix)));
}

test('a single mount resolves paths inside it and rejects escapes', () => {
  const root = tempDir('loop-sb-');
  const sandbox = new LocalSandbox({root, isolation: 'none'});

  assert.equal(sandbox.mounts.length, 1);
  assert.equal(sandbox.resolve('src/main.ts'), path.join(root, 'src/main.ts'));
  assert.equal(sandbox.resolve('.'), root);
  assert.throws(() => sandbox.resolve('../outside'), /outside the workspace/);
  assert.throws(() => sandbox.resolve('/etc/passwd'), /outside the workspace/);
});

test('several mounts are addressed by folder name', () => {
  const api = tempDir('loop-api-');
  const web = tempDir('loop-web-');
  const sandbox = new LocalSandbox({
    mounts: [
      {name: 'api', path: api},
      {name: 'web', path: web},
    ],
    isolation: 'none',
  });

  assert.equal(
    sandbox.resolve('api/src/index.ts'),
    path.join(api, 'src/index.ts'),
  );

  assert.equal(sandbox.resolve('web'), web);
  assert.deepEqual(
    sandbox.locate('.').map(location => location.abs),
    [api, web],
  );

  assert.throws(() => sandbox.resolve('.'), /only holds folders/);
  assert.throws(
    () => sandbox.resolve('other/file.ts'),
    /must start with a workspace folder/,
  );

  assert.throws(
    () => sandbox.resolve('../api/file.ts'),
    /outside the workspace/,
  );
});

test('a symlink cannot point a path outside its mount', () => {
  const root = tempDir('loop-link-');
  const outside = tempDir('loop-outside-');
  writeFileSync(path.join(outside, 'secret.txt'), 'nope');
  symlinkSync(outside, path.join(root, 'escape'));
  const sandbox = new LocalSandbox({root, isolation: 'none'});

  assert.throws(
    () => sandbox.resolve('escape/secret.txt'),
    /outside the workspace/,
  );
});

test('a folder outside the mounts is reachable once allowed', async () => {
  const root = tempDir('loop-in-');
  const outside = tempDir('loop-out-');
  writeFileSync(path.join(outside, 'notes.txt'), 'hi');
  const sandbox = new LocalSandbox({root, isolation: 'none'});
  const file = path.join(outside, 'notes.txt');

  assert.equal(sandbox.outsideFolder('src/main.ts'), undefined);
  assert.equal(sandbox.outsideFolder(file), outside);
  assert.throws(() => sandbox.resolve(file), /outside the workspace/);

  sandbox.allowFolder(outside);
  assert.equal(sandbox.outsideFolder(file), undefined);
  assert.equal(await sandbox.readFile(file), 'hi');
  assert.equal(sandbox.locate(outside)[0]!.mount.path, outside);
});

test('the folder to allow is the git repository a path is in', () => {
  const repo = tempDir('loop-repo-');
  mkdirSync(path.join(repo, '.git'));
  mkdirSync(path.join(repo, 'src'));
  const sandbox = new LocalSandbox({
    root: tempDir('loop-in-'),
    isolation: 'none',
  });

  assert.equal(sandbox.outsideFolder(path.join(repo, 'src/new.ts')), repo);
});

test('folder names must be unique and path-free', () => {
  const root = tempDir('loop-name-');
  assert.throws(
    () =>
      new LocalSandbox({
        mounts: [
          {name: 'api', path: root},
          {name: 'api', path: root},
        ],
        isolation: 'none',
      }),
    /Duplicate folder name/,
  );

  assert.throws(
    () =>
      new LocalSandbox({
        mounts: [{name: 'a/b', path: root}],
        isolation: 'none',
      }),
    /Invalid folder name/,
  );

  assert.throws(
    () => new LocalSandbox({isolation: 'none'}),
    /at least one folder/,
  );
});

test('retarget moves paths and commands to the new folder', async () => {
  const main = tempDir('loop-main-');
  const worktree = tempDir('loop-wt-');
  const sandbox = new LocalSandbox({
    mounts: [{name: 'repo', path: main}],
    isolation: 'none',
  });

  sandbox.retarget([{name: 'repo', path: worktree}]);

  assert.equal(sandbox.resolve('src/a.ts'), path.join(worktree, 'src/a.ts'));
  await sandbox.writeFile('note.txt', 'hi');
  assert.equal(await sandbox.readFile('note.txt'), 'hi');
  const {output} = await sandbox.exec('pwd');
  assert.equal(realpathSync(output.trim()), worktree);
  // A path into the checkout it left is refused, not offered for approval, and names the new one.
  const old = path.join(main, 'x');
  assert.equal(sandbox.outsideFolder(old), undefined);
  assert.throws(
    () => sandbox.resolve(old),
    new RegExp(`Use ${path.join(worktree, 'x')} instead`),
  );

  // Moving back makes the main checkout usable again.
  sandbox.retarget([{name: 'repo', path: main}]);
  assert.equal(sandbox.resolve(old), old);
  assert.throws(() => sandbox.resolve(path.join(worktree, 'x')), /moved out/);
});

test('a bad retarget changes nothing', () => {
  const main = tempDir('loop-main-');
  const sandbox = new LocalSandbox({
    mounts: [{name: 'repo', path: main}],
    isolation: 'none',
  });

  assert.throws(() => sandbox.retarget([]), /at least one folder/);
  assert.throws(() =>
    sandbox.retarget([{name: 'repo', path: path.join(main, 'missing')}]),
  );

  assert.equal(sandbox.mounts[0]?.path, main);
});

test('a folder that may be read is open to file tools, and only for reading', async () => {
  const task = tempDir('loop-task-');
  const file = path.join(task, 'notes.txt');
  writeFileSync(file, 'hi');
  const sandbox = new LocalSandbox({
    root: tempDir('loop-in-'),
    isolation: 'none',
  });

  let open = [task];
  sandbox.allowReading(() => open);
  assert.equal(sandbox.outsideFolder(file), undefined);
  assert.equal(await sandbox.readFile(file), 'hi');
  assert.equal(sandbox.locate(task)[0]!.mount.path, task);

  assert.equal(sandbox.outsideFolder(file, {write: true}), task);
  await assert.rejects(sandbox.writeFile(file, 'bye'), /can only be read/);
  assert.equal(readFileSync(file, 'utf8'), 'hi');

  // A link in it leads nowhere else.
  symlinkSync(tempDir('loop-secret-'), path.join(task, 'link'));
  assert.ok(sandbox.outsideFolder(path.join(task, 'link', 'x.txt')));

  // Closed again as soon as the host says so.
  open = [];
  assert.equal(sandbox.outsideFolder(file), task);
  assert.throws(() => sandbox.resolve(file), /outside the workspace/);
});

test('a folder that may be read and changed stays open to changes', async () => {
  const both = tempDir('loop-both-');
  const sandbox = new LocalSandbox({
    root: tempDir('loop-in-'),
    isolation: 'none',
  });

  sandbox.allowReading(() => [both]);
  sandbox.allowFolder(both);
  await sandbox.writeFile(path.join(both, 'a.txt'), 'a');
  assert.equal(readFileSync(path.join(both, 'a.txt'), 'utf8'), 'a');
});

for (const where of ['a worktree', 'the main checkout'])
  test(
    `from ${where} of the same repository, commands can look at a task's worktree and change nothing in it`,
    {skip: process.platform !== 'darwin' && process.platform !== 'linux'},
    async () => {
      const repo = tempDir('loop-main-');
      const git = (...args: string[]) =>
        execFileSync(
          'git',
          ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args],
          {cwd: repo, stdio: 'ignore'},
        );

      git('init', '-q');
      writeFileSync(path.join(repo, 'old.txt'), 'old');
      git('add', '.');
      git('commit', '-q', '-m', 'the start');
      const task = path.join(tempDir('loop-wt-'), 'task');
      git('worktree', 'add', '-q', task);
      writeFileSync(path.join(task, 'a.txt'), 'a');
      // The one looking works in a checkout of the same repository.
      const own =
        where === 'a worktree' ? path.join(tempDir('loop-wt-'), 'own') : repo;

      if (own !== repo) git('worktree', 'add', '-q', own);

      const sandbox = new LocalSandbox({
        root: own,
        isolation: process.platform === 'darwin' ? 'seatbelt' : 'bubblewrap',
      });

      sandbox.allowReading(() => [task]);
      const log = await sandbox.exec('git log --format=%s && cat a.txt', {
        cwd: task,
      });

      assert.equal(log.exitCode, 0, log.output);
      assert.equal(log.output, 'the start\na');

      for (const command of [
        'echo b > a.txt',
        'touch new.txt',
        'rm a.txt',
        // Leaves the files alone and changes what git thinks of them.
        'git rm -q --cached old.txt',
      ]) {
        const res = await sandbox.exec(command, {cwd: task});
        assert.notEqual(res.exitCode, 0, command);
      }

      assert.equal(readFileSync(path.join(task, 'a.txt'), 'utf8'), 'a');
      assert.equal(existsSync(path.join(task, 'new.txt')), false);
      const status = await sandbox.exec('git status --short', {cwd: task});
      assert.equal(status.output.trim(), '?? a.txt');

      // Bubblewrap keeps git's own folder read-only for a worktree.
      if (process.platform === 'linux' && own !== repo) return;
      const commit = await sandbox.exec(
        'echo mine > mine.txt && git add . && git -c user.name=t -c user.email=t@t commit -qm mine',
      );

      assert.equal(commit.exitCode, 0, commit.output);
    },
  );

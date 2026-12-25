import assert from 'node:assert/strict';
import {mkdtempSync, readFileSync, symlinkSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {test} from 'node:test';

import {LocalSandbox} from '@n8n-werk/sandbox';

import {editFile} from '../../src/control/capabilities/tools/edit-file.ts';
import {
  fileKey,
  overlapKey,
} from '../../src/control/capabilities/tools/file-queue.ts';
import {multiEdit} from '../../src/control/capabilities/tools/multi-edit.ts';
import {runScriptTool} from '../../src/control/capabilities/tools/run-script.ts';
import {writeFile} from '../../src/control/capabilities/tools/write-file.ts';

/**
 * A sandbox whose reads take a while and can be held, so parallel edits all read before any of them writes unless
 * something makes them wait.
 */
class SlowSandbox extends LocalSandbox {
  /** Reads of these paths wait until the gate opens. */
  held = new Map<string, Promise<void>>();
  readonly reads: string[] = [];

  override async readFile(workspacePath: string): Promise<string> {
    this.reads.push(workspacePath);
    const text = await super.readFile(workspacePath);
    await (this.held.get(workspacePath) ??
      new Promise(resolve => setTimeout(resolve, 5)));

    return text;
  }
}

function slowSandbox() {
  const dir = mkdtempSync(path.join(tmpdir(), 'loop-test-'));

  return {dir, sandbox: new SlowSandbox({root: dir, isolation: 'none'})};
}

const ctxFor = (
  sandbox: LocalSandbox,
  signal = new AbortController().signal,
) => ({
  sandbox,
  signal,
  onOutput: () => {},
});

const edit = (
  sandbox: LocalSandbox,
  p: string,
  oldString: string,
  newString: string,
  signal?: AbortSignal,
) =>
  editFile.run(
    {path: p, old_string: oldString, new_string: newString},
    ctxFor(sandbox, signal),
  );

test('three parallel edits to different lines of one file all land', async () => {
  const {dir, sandbox} = slowSandbox();
  writeFileSync(path.join(dir, 'a.txt'), 'one\ntwo\nthree\n');

  const results = await Promise.all([
    edit(sandbox, 'a.txt', 'one', 'ONE'),
    edit(sandbox, './a.txt', 'two', 'TWO'),
    edit(sandbox, path.join(dir, 'a.txt'), 'three', 'THREE'),
  ]);

  for (const r of results) assert.equal(r.ok, true, r.output);
  assert.equal(
    readFileSync(path.join(dir, 'a.txt'), 'utf8'),
    'ONE\nTWO\nTHREE\n',
  );
});

test('an edit, a multi-edit and a write on one file run in turn', async () => {
  const {dir, sandbox} = slowSandbox();
  writeFileSync(path.join(dir, 'a.txt'), 'one\ntwo\nthree\n');

  const results = await Promise.all([
    edit(sandbox, 'a.txt', 'one', 'ONE'),
    writeFile.run(
      {path: 'a.txt', content: 'one\ntwo\nthree\nfour\n'},
      ctxFor(sandbox),
    ),
    multiEdit.run(
      {
        path: 'a.txt',
        edits: [
          {old_string: 'two', new_string: 'TWO'},
          {old_string: 'four', new_string: 'FOUR'},
        ],
      },
      ctxFor(sandbox),
    ),
  ]);

  for (const r of results) assert.equal(r.ok, true, r.output);
  // The write replaces the whole file after the edit, as it was asked to; the multi-edit then applies to what it left.
  assert.equal(
    readFileSync(path.join(dir, 'a.txt'), 'utf8'),
    'one\nTWO\nthree\nFOUR\n',
  );
});

test('a failed edit does not block the edits waiting behind it', async () => {
  const {dir, sandbox} = slowSandbox();
  writeFileSync(path.join(dir, 'a.txt'), 'one\ntwo\n');

  const [missing, after] = await Promise.all([
    edit(sandbox, 'a.txt', 'missing', 'x'),
    edit(sandbox, 'a.txt', 'two', 'TWO'),
  ]);

  assert.equal(missing.ok, false);
  assert.match(missing.output, /old_string not found/);
  assert.equal(after.ok, true, after.output);
  assert.equal(readFileSync(path.join(dir, 'a.txt'), 'utf8'), 'one\nTWO\n');

  // The file is free again once the queue drains.
  const next = await edit(sandbox, 'a.txt', 'one', 'ONE');
  assert.equal(next.ok, true, next.output);
});

test('a throwing edit does not block the next one on the same file', async () => {
  const {dir, sandbox} = slowSandbox();
  writeFileSync(path.join(dir, 'a.txt'), 'one\n');
  let calls = 0;
  const flaky = Object.create(sandbox) as SlowSandbox;

  flaky.writeFile = async (p, content) => {
    calls++;
    if (calls === 1) throw new Error('disk full');

    return sandbox.writeFile(p, content);
  };

  const [first, second] = await Promise.allSettled([
    edit(flaky, 'a.txt', 'one', 'ONE'),
    edit(flaky, 'a.txt', 'one', 'uno'),
  ]);

  assert.equal(first.status, 'rejected');
  assert.equal(second.status, 'fulfilled');
  assert.equal(second.value.ok, true, second.value.output);
  assert.equal(readFileSync(path.join(dir, 'a.txt'), 'utf8'), 'uno\n');
});

test(
  'edits to different files do not wait for each other',
  {timeout: 5000},
  async () => {
    const {dir, sandbox} = slowSandbox();
    writeFileSync(path.join(dir, 'a.txt'), 'a\n');
    writeFileSync(path.join(dir, 'b.txt'), 'b\n');
    let open!: () => void;
    sandbox.held.set('a.txt', new Promise<void>(resolve => (open = resolve)));

    const a = edit(sandbox, 'a.txt', 'a', 'A');
    // b.txt finishes while a.txt's read is still held; if it waited behind a.txt this would never resolve.
    const b = await edit(sandbox, 'b.txt', 'b', 'B');
    assert.equal(b.ok, true, b.output);
    assert.equal(readFileSync(path.join(dir, 'a.txt'), 'utf8'), 'a\n');

    open();
    assert.equal((await a).ok, true);
    assert.equal(readFileSync(path.join(dir, 'a.txt'), 'utf8'), 'A\n');
  },
);

test(
  'an edit waiting for a file stops when its call is aborted',
  {timeout: 5000},
  async () => {
    const {dir, sandbox} = slowSandbox();
    writeFileSync(path.join(dir, 'a.txt'), 'one\ntwo\n');
    let open!: () => void;
    sandbox.held.set('a.txt', new Promise<void>(resolve => (open = resolve)));
    const abort = new AbortController();

    const first = edit(sandbox, 'a.txt', 'one', 'ONE');
    const waiting = edit(sandbox, 'a.txt', 'two', 'TWO', abort.signal);
    const third = edit(sandbox, 'a.txt', 'one', 'uno');

    abort.abort();
    await assert.rejects(waiting);
    assert.deepEqual(sandbox.reads, ['a.txt'], 'the aborted edit never read');

    sandbox.held.delete('a.txt');
    open();
    assert.equal((await first).ok, true);
    // The edit behind the aborted one still waited for the first, so it saw ONE and found no "one".
    const last = await third;
    assert.equal(last.ok, false);
    assert.equal(readFileSync(path.join(dir, 'a.txt'), 'utf8'), 'ONE\ntwo\n');
  },
);

test('run_script: parallel fs.edit calls on one file with Promise.all all land', async () => {
  const {dir, sandbox} = slowSandbox();
  writeFileSync(path.join(dir, 'a.txt'), 'one\ntwo\nthree\n');
  const tool = runScriptTool({namespaces: []});

  const res = await tool.run(
    {
      title: 'parallel edits',
      code: `
        const results = await Promise.all([
          fs.edit('a.txt', 'one', 'ONE'),
          fs.edit('./a.txt', 'two', 'TWO'),
          fs.edit('a.txt', 'three', 'THREE'),
        ]);
        return results.map(r => r.ok);
      `,
    },
    {...ctxFor(sandbox), authorizeTool: async () => ({})},
  );

  assert.equal(res.ok, true, res.output);
  assert.equal(
    readFileSync(path.join(dir, 'a.txt'), 'utf8'),
    'ONE\nTWO\nTHREE\n',
  );
});

test('a new file reached through a symlinked folder has the same key as its real path', () => {
  const real = mkdtempSync(path.join(tmpdir(), 'loop-test-'));
  const link = path.join(
    mkdtempSync(path.join(tmpdir(), 'loop-test-')),
    'link',
  );

  // A junction needs no special rights on Windows; elsewhere the type is ignored.
  symlinkSync(real, link, 'junction');
  writeFileSync(path.join(real, 'old.txt'), '');

  assert.equal(
    overlapKey(path.join(link, 'old.txt')),
    overlapKey(path.join(real, 'old.txt')),
  );

  assert.equal(
    overlapKey(path.join(link, 'new', 'new.txt')),
    overlapKey(path.join(real, 'new', 'new.txt')),
  );
});

test('an already-aborted edit rejects immediately without reading the file', async () => {
  const {dir, sandbox} = slowSandbox();
  writeFileSync(path.join(dir, 'a.txt'), 'one\n');
  const abort = new AbortController();
  abort.abort(new Error('cancelled'));

  await assert.rejects(
    edit(sandbox, 'a.txt', 'one', 'ONE', abort.signal),
    /cancelled/,
  );

  assert.deepEqual(sandbox.reads, []);
  assert.equal(readFileSync(path.join(dir, 'a.txt'), 'utf8'), 'one\n');
});

test('remote (cloud) sandboxes preserve case on Linux and never resolve host symlinks', () => {
  const real = mkdtempSync(path.join(tmpdir(), 'loop-test-'));
  const link = path.join(
    mkdtempSync(path.join(tmpdir(), 'loop-test-')),
    'link',
  );

  symlinkSync(real, link, 'junction');
  const remoteSandbox = {
    mounts: [{name: 'repo', path: '/tmp/repo'}],
    description: 'cloud sandbox',
    platform: {os: 'linux', release: '', shell: 'zsh'},
    remote: true,
    resolve: (p: string) => path.posix.resolve('/tmp/repo', p),
    locate: () => [],
    readFile: async () => '',
    run: async () => ({exitCode: 0, stdout: '', stderr: ''}),
    readDir: async () => [],
    stat: async () => undefined,
    readAbsolute: async () => '',
  };

  // Linux cloud sandbox is case-sensitive even when the host is macOS or Windows.
  assert.notEqual(
    fileKey(remoteSandbox, 'Foo.ts'),
    fileKey(remoteSandbox, 'foo.ts'),
  );

  // Same file spelled two ways still matches.
  assert.equal(
    fileKey(remoteSandbox, 'src/a.ts'),
    fileKey(remoteSandbox, './src/a.ts'),
  );

  // Does not resolve host symlinks (e.g. /tmp -> /private/tmp on macOS or a local symlink).
  assert.equal(
    overlapKey(path.join(link, 'file.txt'), {os: 'linux', remote: true}),
    path.join(link, 'file.txt'),
  );
});

test('mixed Windows/WSL paths fold case per path rather than from the first mount OS', () => {
  // Windows path folds case on win32.
  assert.equal(
    overlapKey('C:\\repo\\New.txt', {os: 'win32'}),
    overlapKey('C:\\repo\\new.txt', {os: 'win32'}),
  );

  // WSL UNC path keeps its Linux portion case-sensitive while folding the UNC host/distro prefix.
  assert.notEqual(
    overlapKey('\\\\wsl.localhost\\Ubuntu\\repo\\New.txt', {os: 'win32'}),
    overlapKey('\\\\wsl.localhost\\Ubuntu\\repo\\new.txt', {os: 'win32'}),
  );

  assert.equal(
    overlapKey('\\\\WSL.LOCALHOST\\UBUNTU\\repo\\New.txt', {os: 'win32'}),
    overlapKey('\\\\wsl.localhost\\Ubuntu\\repo\\New.txt', {os: 'win32'}),
  );
});

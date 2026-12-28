import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';

import {createHost} from '../src/index.ts';
import {testEnv} from './host-env.ts';

test("diffs count each file's changed lines, for a project folder inside a repository", async () => {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'loop-diffs-')));
  const repo = join(base, 'repo');
  // The project is a subfolder, so git's paths must be read relative to it.
  const app = join(repo, 'app');
  mkdirSync(app, {recursive: true});
  writeFileSync(join(app, 'mod.txt'), 'a\nb\nc\n');
  writeFileSync(join(app, 'gone.txt'), 'x\ny\n');
  writeFileSync(join(app, 'same.txt'), 'same\n');
  // More files than git is given by name, so their counts come from the whole folder's.
  const many = Array.from({length: 150}, (_, i) => `many/f${i}.txt`);
  mkdirSync(join(app, 'many'));
  for (const rel of many) writeFileSync(join(app, rel), 'old\n');
  const git = (...args: string[]) =>
    execFileSync(
      'git',
      ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args],
      {cwd: repo},
    );

  git('init', '-q');
  git('add', '.');
  git('commit', '-qm', 'init');
  writeFileSync(join(app, 'mod.txt'), 'a\nB\nc\nd\n');
  writeFileSync(join(app, 'new.txt'), '1\n2\n3\n');
  rmSync(join(app, 'gone.txt'));
  for (const rel of many) writeFileSync(join(app, rel), 'new\nmore\n');

  const host = await createHost({
    env: testEnv(join(base, 'data')),
    loadCatalog: false,
  });

  const store = host.context.store;
  const project = store.createWorkspace({
    name: 'app',
    sources: [{kind: 'folder', path: app}],
  });

  const thread = store.createThread(project.id, 't');
  const paths = [
    ...many.map(rel => `app/${rel}`),
    'app/mod.txt',
    'app/new.txt',
    'app/gone.txt',
    'app/same.txt',
  ];

  const diffs = await host.handlers.getFileDiffs(thread.id, paths);
  const counts = diffs.map(d =>
    'error' in d ? d.error : [d.original, d.modified, d.additions, d.deletions],
  );

  assert.deepEqual(
    counts.slice(0, many.length),
    many.map(() => ['old\n', 'new\nmore\n', 2, 1]),
  );

  assert.deepEqual(counts.slice(many.length), [
    ['a\nb\nc\n', 'a\nB\nc\nd\n', 2, 1],
    ['', '1\n2\n3\n', 3, 0],
    ['x\ny\n', '', 0, 2],
    ['same\n', 'same\n', 0, 0],
  ]);

  assert.deepEqual(
    await host.handlers.getFileDiff(thread.id, 'app/mod.txt'),
    diffs[many.length],
    'one file alone gets the same diff',
  );

  await host.dispose(0);
});

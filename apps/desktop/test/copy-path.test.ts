import assert from 'node:assert/strict';
import {test} from 'node:test';

import {
  type CopyPathDeps,
  copyTreePath,
  relOf,
} from '../src/renderer/src/features/artifacts/copy-path.ts';

/** Deps that record what was copied and said; `fullPath` maps tree paths under /repos. */
function fake(overrides: Partial<CopyPathDeps> = {}) {
  const copied: string[] = [];
  const notes: [string, string | undefined][] = [];
  const deps: CopyPathDeps = {
    writeText: async text => void copied.push(text),
    fullPath: async path => `/repos/${path}`,
    notify: (message, tone) => void notes.push([message, tone]),
    ...overrides,
  };

  return {deps, copied, notes};
}

test('relOf drops the project folder, and gives the folder name for the folder itself', () => {
  assert.equal(relOf('demo/src/app.ts'), 'src/app.ts');
  assert.equal(relOf('demo/README.md'), 'README.md');
  assert.equal(relOf('demo'), 'demo');
});

test('Copy Path copies the full path from the host, not the tree path', async () => {
  const {deps, copied, notes} = fake();
  await copyTreePath('demo/src/app.ts', 'full', deps);
  assert.deepEqual(copied, ['/repos/demo/src/app.ts']);
  assert.deepEqual(notes, [['Copied path', undefined]]);
});

test('Copy Path falls back to the tree path where the host is not this computer', async () => {
  const {deps, copied} = fake({fullPath: undefined});
  await copyTreePath('demo/src/app.ts', 'full', deps);
  assert.deepEqual(copied, ['demo/src/app.ts']);
});

test('Copy Relative Path copies the path inside the project folder', async () => {
  const {deps, copied, notes} = fake();
  await copyTreePath('demo/src/app.ts', 'relative', deps);
  assert.deepEqual(copied, ['src/app.ts']);
  assert.deepEqual(notes, [['Copied relative path', undefined]]);
});

test('Copy Relative Path on a top-level folder copies its name', async () => {
  const {deps, copied, notes} = fake();
  await copyTreePath('web', 'relative', deps);
  assert.deepEqual(copied, ['web']);
  assert.deepEqual(notes, [['Copied relative path', undefined]]);
});

test('Copy Path copies the tree path where the host has none on this computer (cloud threads)', async () => {
  const {deps, copied, notes} = fake({fullPath: async () => null});
  await copyTreePath('demo/src/app.ts', 'full', deps);
  assert.deepEqual(copied, ['demo/src/app.ts']);
  assert.deepEqual(notes, [['Copied path', undefined]]);
});

test('a refused clipboard write is reported instead of swallowed', async () => {
  const {deps, notes} = fake({
    writeText: async () => {
      throw new Error('Document is not focused.');
    },
  });

  await copyTreePath('demo/src/app.ts', 'relative', deps);
  assert.deepEqual(notes, [
    ["Couldn't copy path: Document is not focused.", 'error'],
  ]);
});

test('a failed host lookup is reported without the IPC wrapper', async () => {
  const {deps, copied, notes} = fake({
    fullPath: async () => {
      throw new Error(
        "Error invoking remote method 'file:path': Error: demo/x isn't in this project.",
      );
    },
  });

  await copyTreePath('demo/x', 'full', deps);
  assert.deepEqual(copied, []);
  assert.deepEqual(notes, [
    ["Couldn't copy path: demo/x isn't in this project.", 'error'],
  ]);
});

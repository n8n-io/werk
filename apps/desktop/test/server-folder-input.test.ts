import assert from 'node:assert/strict';
import {afterEach, test} from 'node:test';

import {serverFolderInput} from '../src/renderer/src/features/workspaces/sources';

const g = globalThis as {window?: {n8nWerk?: unknown}};
const origWindow = g.window;

afterEach(() => {
  if (origWindow === undefined) delete g.window;
  else g.window = origWindow;
});

function setServerFolders(root?: string) {
  g.window = {
    n8nWerk: {
      capabilities: {local: false, ...(root ? {serverFolders: root} : {})},
    },
  };
}

test('serverFolderInput resolves relative and absolute POSIX paths', () => {
  setServerFolders('/srv/workspaces/');
  assert.deepEqual(serverFolderInput('notes'), {
    kind: 'folder',
    path: '/srv/workspaces/notes',
  });

  assert.deepEqual(serverFolderInput('/srv/workspaces/notes/'), {
    kind: 'folder',
    path: '/srv/workspaces/notes',
  });

  assert.equal(serverFolderInput('   '), null);
  assert.equal(serverFolderInput('bad\npath'), null);
});

test('serverFolderInput resolves relative and absolute Windows paths', () => {
  setServerFolders('C:\\workspaces\\');
  assert.deepEqual(serverFolderInput('notes'), {
    kind: 'folder',
    path: 'C:\\workspaces\\notes',
  });

  assert.deepEqual(serverFolderInput('C:\\workspaces\\notes\\'), {
    kind: 'folder',
    path: 'C:\\workspaces\\notes',
  });

  assert.deepEqual(serverFolderInput('\\\\nas\\share\\notes'), {
    kind: 'folder',
    path: '\\\\nas\\share\\notes',
  });

  assert.deepEqual(serverFolderInput('D:\\'), {
    kind: 'folder',
    path: 'D:\\',
  });

  assert.equal(serverFolderInput('bad\rpath'), null);
});

test('serverFolderInput returns null when serverFolders capability is absent', () => {
  setServerFolders(undefined);
  assert.equal(serverFolderInput('notes'), null);
});

import assert from 'node:assert/strict';
import {mkdtempSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {test} from 'node:test';

import {testEnv} from './host-env.ts';

const dir = mkdtempSync(path.join(tmpdir(), 'loop-worktree-copy-'));

testEnv(dir);

test("a project's copy setting adds to or replaces the account-wide one, and null goes back to it", async () => {
  const {WorkspaceStore} = await import('../src/stores/workspace-store.ts');
  const store = await WorkspaceStore.open(null, dir);
  const base = {name: 'p', sources: [{kind: 'folder' as const, path: dir}]};
  const project = store.createWorkspace(base);
  const copy = () =>
    store.toPublicWorkspace(store.workspace(project.id)!).worktreeCopy;

  assert.equal(copy(), undefined);

  store.updateWorkspace(project.id, {
    ...base,
    worktreeCopy: {mode: 'add', patterns: [' config/local.yml ', '']},
  });

  assert.deepEqual(copy(), {mode: 'add', patterns: ['config/local.yml']});

  // Leaving the field out keeps it.
  store.updateWorkspace(project.id, base);
  assert.deepEqual(copy(), {mode: 'add', patterns: ['config/local.yml']});

  // Replacing with nothing is kept: the project copies nothing.
  store.updateWorkspace(project.id, {
    ...base,
    worktreeCopy: {mode: 'replace', patterns: []},
  });

  assert.deepEqual(copy(), {mode: 'replace', patterns: []});

  // Adding nothing is the same as following the account-wide setting.
  store.updateWorkspace(project.id, {
    ...base,
    worktreeCopy: {mode: 'add', patterns: []},
  });

  assert.equal(copy(), undefined);

  store.updateWorkspace(project.id, {
    ...base,
    worktreeCopy: {mode: 'replace', patterns: ['.npmrc']},
  });

  store.updateWorkspace(project.id, {...base, worktreeCopy: null});
  assert.equal(copy(), undefined);

  // A plain list, saved before there was an account-wide setting, shows as replacing it.
  Object.assign(store.workspace(project.id)!, {worktreeCopy: ['.npmrc']});
  assert.deepEqual(copy(), {mode: 'replace', patterns: ['.npmrc']});
});

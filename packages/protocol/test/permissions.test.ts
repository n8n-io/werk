import assert from 'node:assert/strict';
import {test} from 'node:test';

import {
  allowedFolders,
  type PermissionRule,
  rulesForWorkspace,
} from '../src/index.ts';

const folder = (directory: string, workspace?: string): PermissionRule => ({
  decision: 'allow',
  match: {kind: 'external', directory, ...(workspace ? {workspace} : {})},
});

test("a project gets its own folders and everyone's, not other projects'", () => {
  const rules: PermissionRule[] = [
    folder('/work/shared'),
    folder('/work/api', 'p1'),
    folder('/work/web', 'p2'),
    {decision: 'allow', match: {kind: 'exec', command: 'pnpm test *'}},
  ];

  assert.equal(rulesForWorkspace(rules, 'p1').length, 3);
  assert.deepEqual(allowedFolders(rules, 'p1'), ['/work/shared', '/work/api']);
  assert.deepEqual(allowedFolders(rules, 'p3'), ['/work/shared']);
});

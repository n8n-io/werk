import assert from 'node:assert/strict';
import {mkdirSync, mkdtempSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';

import {createHost} from '../src/index.ts';
import {testEnv} from './host-env.ts';

test('a sub-thread is drafted where its parent works, and only while its page is open', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'loop-subdraft-'));
  const work = join(dir, 'app');
  mkdirSync(work);
  const host = await createHost({
    env: testEnv(join(dir, 'data')),
    loadCatalog: false,
  });

  const {handlers, context: ctx} = host;
  await handlers.createProject({
    name: 'App',
    sources: [{kind: 'folder', path: work}],
  });

  const projectId = ctx.store.activeProjectId!;
  const parent = ctx.store.createThread(projectId, 'Parent').id;

  handlers.newThread(projectId, null, undefined, parent);
  assert.equal(ctx.workspace().activeThreadId, null);
  assert.equal(ctx.workspace().activeDraftParentId, parent);

  // Opening a thread lets go of the draft's parent; a plain new thread has none.
  handlers.openThread(parent);
  assert.equal(ctx.workspace().activeDraftParentId, null);
  handlers.newThread(projectId);
  assert.equal(ctx.workspace().activeDraftParentId, null);

  assert.throws(() => handlers.newThread(projectId, null, undefined, 'nope'));

  // Sub-threads go one level deep: a sub-thread can't take one of its own.
  const child = ctx.store.createThread(
    projectId,
    'Child',
    undefined,
    undefined,
    'local',
    {
      startedBy: parent,
    },
  ).id;

  assert.throws(
    () => handlers.newThread(projectId, null, undefined, child),
    /one level deep/,
  );
});

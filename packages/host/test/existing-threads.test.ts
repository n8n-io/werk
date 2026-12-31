import assert from 'node:assert/strict';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';

import {createHost} from '../src/create-host.ts';
import {testEnv} from './host-env.ts';

test('existingThreads answers over every thread the host knows, and says nothing of the rest', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'existing-threads-'));
  const host = await createHost({env: testEnv(dir), loadCatalog: false});
  t.after(async () => {
    await host.dispose();
    rmSync(dir, {recursive: true, force: true});
  });

  const {store} = host.context;
  const project = store.createWorkspace({name: 'p', sources: []});
  const open = store.createThread(project.id, 'open');
  const archived = store.createThread(project.id, 'archived');
  store.updateThread(archived.id, {archivedAt: 1});
  // Left out of the window's list while no cloud account is signed in.
  const cloud = store.createThread(
    project.id,
    'cloud',
    undefined,
    undefined,
    'cloud',
  );

  const deleted = store.createThread(project.id, 'deleted');
  await store.deleteThread(deleted.id);

  assert.equal(
    host.context.appState().threads.some(x => x.id === cloud.id),
    false,
  );

  const reported = t.mock.method(host.context.telemetry, 'captureError');
  const dispatcher = host.dispatcher(() => ({}) as never);
  const answer = await dispatcher.call('existingThreads', [
    [open.id, archived.id, cloud.id, deleted.id, 'never-was'],
  ]);

  assert.deepEqual(answer, [open.id, archived.id, cloud.id]);
  assert.equal(reported.mock.callCount(), 0);
});

test('only a thread whose one message was taken back is said to go, before it does', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'taken-back-'));
  const host = await createHost({env: testEnv(dir), loadCatalog: false});
  t.after(async () => {
    await host.dispose();
    rmSync(dir, {recursive: true, force: true});
  });

  const {store, threads, events} = host.context;
  const project = store.createWorkspace({name: 'p', sources: []});
  const {id} = store.createThread(project.id, 'thread');
  const told: unknown[] = [];

  t.mock.method(events, 'push', (name: string, payload: unknown) => {
    if (name === 'threadTakenBack') told.push([payload, !!store.thread(id)]);
  });

  threads['deps'].onTurnWithdrawn(id, false);
  await new Promise(setImmediate);
  assert.deepEqual(told, []);
  assert.ok(store.thread(id));

  threads['deps'].onTurnWithdrawn(id, true);
  await new Promise(setImmediate);
  assert.deepEqual(told, [[{threadId: id}, true]]);
  assert.equal(store.thread(id), undefined);
});

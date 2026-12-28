import assert from 'node:assert/strict';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';

import {connectHostSocket, createHost, serveHostSocket} from '../src/index.ts';
import {testEnv} from './host-env.ts';

test('a host served on host.sock answers calls and pushes, owner-only, replacing a stale socket', async () => {
  const dataDir = realpathSync(mkdtempSync(join(tmpdir(), 'loop-sock-')));
  const sock = join(dataDir, 'host.sock');
  // Left by a host that died.
  writeFileSync(sock, '');

  const host = await createHost({env: testEnv(dataDir), loadCatalog: false});
  const served = await serveHostSocket(dataDir, host);
  assert.equal(statSync(sock).mode & 0o777, 0o600);

  const client = await connectHostSocket(dataDir);
  const changed = new Promise<void>(resolve => {
    const off = client.on('appStateChanged', () => {
      off();
      resolve();
    });
  });

  const work = join(dataDir, 'project');
  mkdirSync(work);
  await client.invoke('createWorkspace', {
    name: 'demo',
    sources: [{kind: 'folder', path: work}],
  });

  await changed;
  const workspace = await client.invoke('getAppState');
  assert.ok(workspace.workspaces.some(p => p.name === 'demo'));
  await assert.rejects(
    client.invoke('noSuchCall' as never),
    /Unknown call: noSuchCall/,
  );

  client.close();
  await served.close();
  assert.equal(existsSync(sock), false);
  await assert.rejects(connectHostSocket(dataDir), {code: 'ENOENT'});
  await host.dispose(1000);
});

test('a client on host.sock streams the threads it works in, not only the open one', async () => {
  const dataDir = realpathSync(
    mkdtempSync(join(tmpdir(), 'loop-sock-follow-')),
  );

  const work = join(dataDir, 'project');
  mkdirSync(work);
  const host = await createHost({env: testEnv(dataDir), loadCatalog: false});
  const served = await serveHostSocket(dataDir, host);
  const {store} = host.context;
  const project = store.createWorkspace({
    name: 'demo',
    sources: [{kind: 'folder', path: work}],
  });

  const mine = store.createThread(project.id, 'mine').id;
  const other = store.createThread(project.id, 'other').id;
  const client = await connectHostSocket(dataDir);
  const got: string[] = [];
  client.on('event', event => {
    if (event.type === 'assistant.delta') got.push(event.text);
  });

  const delta = (sessionId: string, text: string, seq: number) =>
    host.events.push('event', {type: 'assistant.delta', sessionId, seq, text});

  delta(mine, 'before', 1);
  await client.invoke('threadEventsSince', mine, -1);
  delta(mine, 'mine', 2);
  delta(other, 'other', 1);
  // Not streamed: a sync point after the deltas' frame.
  host.events.push('event', {
    type: 'turn.finished',
    sessionId: mine,
    seq: 3,
    status: 'completed',
    usage: {inputTokens: 0, outputTokens: 0},
  });

  await new Promise(resolve => setTimeout(resolve, 100));
  assert.deepEqual(got, ['mine']);

  client.close();
  await served.close();
  await host.dispose(1000);
});

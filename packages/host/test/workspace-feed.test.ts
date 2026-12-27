import assert from 'node:assert/strict';
import {mkdirSync, mkdtempSync, realpathSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';

import type {AppState} from '@n8n-werk/protocol/host-api/types';
import type {WorkspaceUpdate} from '@n8n-werk/protocol/host-api/workspace-delta';
import {WorkspaceMirror} from '@n8n-werk/protocol/host-api/workspace-delta';

import {connectInMemory, createHost} from '../src/index.ts';
import {WorkspaceFeed} from '../src/workspace-feed.ts';
import {testEnv} from './host-env.ts';

const view = (titles: string[]): AppState =>
  ({
    workspaces: [],
    threads: titles.map((title, i) => ({id: `t${i}`, title})),
    activeWorkspaceId: null,
    activeThreadId: null,
    activeWorktreeId: null,
    activePlacement: 'local',
    placements: ['local'],
    local: true,
    gitJobs: [],
  }) as never;

test('the feed pushes the whole workspace once, then only changes, and nothing when nothing changed', () => {
  const titles = ['a', 'b'];
  const pushed: WorkspaceUpdate[] = [];
  const feed = new WorkspaceFeed(
    () => view(titles),
    u => pushed.push(u),
  );

  feed.changed();
  feed.changed();
  titles[1] = 'B';
  feed.changed();

  assert.deepEqual(
    pushed.map(u => u.kind),
    ['full', 'delta'],
  );

  const delta = pushed[1]!;
  assert.ok(delta.kind === 'delta');
  assert.deepEqual(delta.threads, {put: [{id: 't1', title: 'B'}], delete: []});
});

test('a window that fell behind gets the changes it missed, or the whole workspace from too far back', () => {
  const titles = ['a'];
  const feed = new WorkspaceFeed(
    () => view(titles),
    () => {},
  );

  const mirror = new WorkspaceMirror();
  mirror.receive(feed.since(null));
  assert.deepEqual(feed.since(mirror.cursor), [], 'up to date');

  titles.push('b');
  feed.changed();
  titles.push('c');
  feed.changed();
  const missed = feed.since(mirror.cursor);
  assert.deepEqual(
    missed.map(u => u.kind),
    ['delta', 'delta'],
  );

  assert.deepEqual(
    (mirror.receive(missed) as AppState).threads.map(
      (t: {title: string}) => t.title,
    ),
    ['a', 'b', 'c'],
  );

  assert.equal(feed.since({epoch: 'another run', seq: 1})[0]!.kind, 'full');
});

test("the feed doesn't miss a change made in place to an object the view shares", () => {
  const shared = view(['a', 'b']);
  const pushed: WorkspaceUpdate[] = [];
  const feed = new WorkspaceFeed(
    () => shared,
    u => pushed.push(u),
  );

  feed.changed();
  (shared.threads[0] as {title: string}).title = 'changed in place';
  feed.changed();
  assert.equal(pushed.length, 2);

  // Subsequent in-place mutations on both the previously changed and untouched threads are still detected.
  (shared.threads[0] as {title: string}).title = 'changed again';
  (shared.threads[1] as {title: string}).title = 'second changed';
  feed.changed();
  assert.equal(pushed.length, 3);
  const delta = pushed[2]!;
  assert.ok(delta.kind === 'delta');
  assert.deepEqual(delta.threads, {
    put: [
      {id: 't0', title: 'changed again'},
      {id: 't1', title: 'second changed'},
    ],
    delete: [],
  });
});

test('a window over the wire keeps its copy from the pushes as a real host changes', async () => {
  const dataDir = realpathSync(mkdtempSync(join(tmpdir(), 'loop-feed-')));
  const host = await createHost({env: testEnv(dataDir), loadCatalog: false});
  const work = join(dataDir, 'project');
  mkdirSync(work);
  const client = connectInMemory(
    host.dispatcher(() => ({}) as never),
    host.events,
    {remote: true, json: true},
  );

  const mirror = new WorkspaceMirror();
  mirror.receive(await client.invoke('getWorkspaceChanges', null));
  const kinds: string[] = [];
  const gaps: string[] = [];

  client.on('workspaceChanged', u => {
    kinds.push(u.kind);
    if (mirror.receive(u) === 'stale') gaps.push(u.kind);
  });

  await client.invoke('createWorkspace', {
    name: 'demo',
    sources: [{kind: 'folder', path: work}],
  });

  const projectId = mirror.workspace!.workspaces[0]!.id;
  await client.invoke('updateWorkspace', projectId, {
    name: 'Renamed',
    sources: [{kind: 'folder', path: work}],
  });

  assert.ok(kinds.length > 0);
  assert.ok(
    kinds.every(k => k === 'delta'),
    'after the first, only changes',
  );

  assert.deepEqual(gaps, []);
  assert.equal(mirror.workspace!.workspaces[0]!.name, 'Renamed');
  assert.deepEqual(mirror.workspace, await client.invoke('getWorkspace'));
  client.close();
});

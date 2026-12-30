import assert from 'node:assert/strict';
import {test} from 'node:test';

import {
  applyAppStateDelta,
  diffAppState,
  type AppStateChanges,
  type AppStateCursor,
  appStateClient,
  AppStateMirror,
} from '../src/host-api/app-state-delta.ts';
import type {AppState} from '../src/host-api/types.ts';

const thread = (id: string, title = id) => ({id, title}) as never;
const workspace = (id: string) => ({id, name: id}) as never;

const ws = (threads: string[], extra: Partial<AppState> = {}): AppState =>
  ({
    workspaces: [workspace('w')],
    threads: threads.map(id => thread(id)),
    activeWorkspaceId: 'w',
    activeThreadId: null,
    activeWorktreeId: null,
    activePlacement: 'local',
    placements: ['local'],
    local: true,
    gitJobs: [],
    ...extra,
  }) as AppState;

test('a diff carries only what changed, and applying it gives the next workspace', () => {
  const a = ws(['t1', 't2', 't3']);
  const b = ws(['t4', 't1', 't3'], {activeThreadId: 't4'});
  (b.threads[2] as {title: string}).title = 'renamed';

  const diff = diffAppState(a, b)!;
  assert.deepEqual(
    diff.threads?.put.map(t => t.id),
    ['t4', 't3'],
  );

  assert.deepEqual(diff.threads?.delete, ['t2']);
  assert.deepEqual(
    diff.threads?.order,
    ['t4', 't1', 't3'],
    'new first: order sent',
  );

  assert.equal(diff.workspaces, undefined);
  assert.deepEqual(diff.set, {activeThreadId: 't4'});

  const applied = applyAppStateDelta(a, diff);
  assert.deepEqual(applied, b);
  assert.equal(
    applied.threads[1],
    a.threads[0],
    'untouched rows keep their objects',
  );
});

test('no diff when nothing changed; no order when puts and deletes explain it', () => {
  assert.equal(diffAppState(ws(['a']), ws(['a'])), undefined);
  const diff = diffAppState(ws(['a', 'b']), ws(['a', 'c']))!;
  assert.equal(diff.threads?.order, undefined);
});

test('a mirror applies changes in order, ignores repeats and reports a gap', () => {
  const c = (seq: number): AppStateCursor => ({epoch: 'e', seq});
  const m = new AppStateMirror();
  assert.equal(m.receive({kind: 'delta', base: c(1), cursor: c(2)}), 'stale');

  m.receive({kind: 'full', cursor: c(1), state: ws(['a'])});
  const step = {
    kind: 'delta' as const,
    base: c(1),
    cursor: c(2),
    threads: {put: [thread('b')], delete: []},
  };

  assert.deepEqual(
    (m.receive(step) as AppState).threads.map(t => t.id),
    ['a', 'b'],
  );

  assert.deepEqual(
    (m.receive(step) as AppState).threads.map(t => t.id),
    ['a', 'b'],
    'the same push twice (one per listener) applies once',
  );

  assert.equal(m.receive({kind: 'delta', base: c(5), cursor: c(6)}), 'stale');
  assert.equal(
    m.receive({
      kind: 'delta',
      base: {epoch: 'restarted', seq: 2},
      cursor: {epoch: 'restarted', seq: 3},
    }),
    'stale',
  );
});

test('a client fetches the way from its copy once for every stale push', async () => {
  const asked: (AppStateCursor | null)[] = [];
  let answer: AppStateChanges = [
    {kind: 'full', cursor: {epoch: 'e', seq: 3}, state: ws(['x'])},
  ];

  const client = appStateClient(async cursor => {
    asked.push(cursor);
    await new Promise(r => setTimeout(r, 5));

    return answer;
  });

  const gap = {
    kind: 'delta' as const,
    base: {epoch: 'e', seq: 1},
    cursor: {epoch: 'e', seq: 2},
  };

  const [one, two] = await Promise.all([
    client.received(gap),
    client.received(gap),
  ]);

  assert.equal(asked.length, 1);
  assert.deepEqual(one, two);

  answer = [];
  const got: AppState = await client.get();
  assert.deepEqual(
    got.threads.map(t => t.id),
    ['x'],
  );

  assert.deepEqual(
    asked[1],
    {epoch: 'e', seq: 3},
    'asks from where its copy is',
  );
});

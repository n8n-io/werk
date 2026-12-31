import assert from 'node:assert/strict';
import {afterEach, before, test, type TestContext} from 'node:test';

import type {CoreEvent} from '@n8n-werk/protocol';
import type {AppState} from '@n8n-werk/protocol/host-api/types';

import {
  adoptDrafts,
  draftScopes,
  dropDrafts,
  getDraft,
  restoreDrafts,
  setDraft,
  startNewFile,
} from '../src/renderer/src/features/artifacts/file-drafts.ts';
import {
  onThreadTakenBack,
  watchGoneThreads,
} from '../src/renderer/src/features/artifacts/orphan-drafts.ts';
import type {LocalStore} from '../src/renderer/src/lib/local-store.ts';

/** What's on this computer, as a restart would find it. */
const saved = new Map<string, unknown>();

const store: LocalStore = {
  all: () => Promise.resolve([...saved]),
  put: (key, value) => {
    saved.set(key, structuredClone(value));

    return Promise.resolve();
  },
  delete: key => {
    saved.delete(key);

    return Promise.resolve();
  },
};

const secret = {base: '', text: 'TOKEN=secret'};

const settle = () => new Promise<void>(resolve => setImmediate(resolve));

interface Has {
  projects?: string[];
  /** The threads in the list the window is sent. */
  listed?: string[];
  /** Threads the host has but leaves out of that list. */
  unlisted?: string[];
  /** The open thread, or null on a new thread's page. */
  open?: string | null;
}

/** A host as the window sees it: a workspace and events it pushes, and which threads it has, asked by id. */
function fakeHost(has: Has, ready: Promise<void> = Promise.resolve()) {
  let now = has;
  const asked: string[][] = [];
  const listeners = new Set<(state: AppState) => void>();
  const events = new Set<(event: CoreEvent) => void>();

  const state = () =>
    ({
      workspaces: (now.projects ?? ['p1']).map(id => ({id})),
      threads: (now.listed ?? []).map(id => ({
        id,
        workspaceId: 'p1',
        worktreeId: id.startsWith('in-worktree') ? 'w1' : undefined,
        placement: 'local',
        workspaceGroupId: id.startsWith('grouped') ? 'g1' : undefined,
      })),
      activeThreadId: now.open ?? null,
      activeWorkspaceId: 'p1',
      activeWorktreeId: null,
      activePlacement: 'local',
    }) as unknown as AppState;

  return {
    asked,
    async getAppState() {
      await ready;

      return state();
    },
    onAppStateChanged(listener: (state: AppState) => void) {
      listeners.add(listener);

      return () => void listeners.delete(listener);
    },
    onEvent(listener: (event: CoreEvent) => void) {
      events.add(listener);

      return () => void events.delete(listener);
    },
    async existingThreads(ids: string[]) {
      asked.push(ids);
      const all = [...(now.listed ?? []), ...(now.unlisted ?? [])];

      return ids.filter(id => all.includes(id));
    },
    /** A turn of `sessionId` starts, or ends taken back before the agent did anything. */
    turn(type: 'turn.started' | 'turn.finished', sessionId: string) {
      const event = {type, sessionId, withdrawn: type === 'turn.finished'};
      for (const listener of events) listener(event as unknown as CoreEvent);
    },
    async change(to: Has) {
      now = to;
      for (const listener of listeners) listener(state());
      await settle();
    },
  };
}

const edit = (...scopes: string[]) => {
  for (const scope of scopes) setDraft(scope, '.env', {...secret});
};

/** Which of the scopes still have their edits; one that lost them has nothing left on this computer either. */
const kept = (...scopes: string[]) =>
  scopes.filter(scope => {
    const inMemory = !!getDraft(scope, '.env');
    if (!inMemory) assert.equal(saved.has(`${scope}\n.env`), false, scope);

    return inMemory;
  });

async function watch(host: ReturnType<typeof fakeHost>, drop = true) {
  const off = watchGoneThreads(host, {drop});
  await settle();

  return off;
}

before(async () => {
  await restoreDrafts(store);
});

afterEach(() => {
  for (const scope of draftScopes()) dropDrafts(scope);
});

test('a thread cleaned up from the archive loses its edits', async t => {
  edit('old', 'recent');
  const host = fakeHost({listed: ['old', 'recent']});
  t.after(await watch(host));
  assert.deepEqual(kept('old', 'recent'), ['old', 'recent']);

  await host.change({listed: ['recent']});
  assert.deepEqual(kept('old', 'recent'), ['recent']);
});

test("a deleted project takes the edits of its threads and new thread's pages", async t => {
  const scopes = [
    'in-p2',
    'new:p2:local',
    'new:p2:worktree-1/in-p2',
    'in-p1',
    'new:p1:local',
    'new:p1:worktree-2',
  ];

  edit(...scopes);
  const host = fakeHost({projects: ['p1', 'p2'], listed: ['in-p1', 'in-p2']});
  t.after(await watch(host));
  assert.deepEqual(kept(...scopes), scopes);

  await host.change({projects: ['p1'], listed: ['in-p1']});
  assert.deepEqual(kept(...scopes), [
    'in-p1',
    'new:p1:local',
    'new:p1:worktree-2',
  ]);
});

test('a deleted bot takes the edits of its conversation', async t => {
  edit('bot-talk');
  const host = fakeHost({projects: ['p1', 'bot'], listed: ['bot-talk']});
  t.after(await watch(host));

  await host.change({projects: ['p1']});
  assert.deepEqual(kept('bot-talk'), []);
});

test('threads the list leaves out are asked for, and keep their edits', async t => {
  // Signed out of the cloud account, or too old to be among the threads sent: the host has them still.
  edit('cloud', 'very-old', 'deleted');
  const host = fakeHost({unlisted: ['cloud', 'very-old']});
  t.after(await watch(host));

  assert.deepEqual(kept('cloud', 'very-old', 'deleted'), ['cloud', 'very-old']);
});

test('an archived thread and a new page are kept without asking', async t => {
  edit('archived', 'new:p1:cloud');
  const host = fakeHost({listed: ['archived', 'cloud', 'very-old', 'recent']});
  t.after(await watch(host));

  assert.equal(host.asked.flat().includes('archived'), false);
  assert.deepEqual(kept('archived', 'new:p1:cloud'), [
    'archived',
    'new:p1:cloud',
  ]);
});

test('nothing goes while the host is still starting', async t => {
  edit('slow', 'new:p9:local');

  let start = () => {};

  const host = fakeHost(
    {listed: []},
    new Promise<void>(resolve => (start = resolve)),
  );

  t.after(await watch(host));
  assert.deepEqual(kept('slow', 'new:p9:local'), ['slow', 'new:p9:local']);

  start();
  await settle();
  assert.deepEqual(kept('slow', 'new:p9:local'), []);
});

test('a host that fails to answer is not taken for a no', async t => {
  edit('unsure');
  const host = fakeHost({});
  host.existingThreads = () => Promise.reject(new Error('Host restarted.'));
  t.mock.method(console, 'error', () => {});
  t.after(await watch(host));
  assert.deepEqual(kept('unsure'), ['unsure']);

  host.getAppState = () => Promise.reject(new Error('No host.'));
  t.after(await watch(host));
  assert.deepEqual(kept('unsure'), ['unsure']);
});

test('a host with no project at all drops nothing', async t => {
  edit('before-reset', 'new:p7:local');
  const host = fakeHost({projects: []});
  t.after(await watch(host));

  assert.deepEqual(kept('before-reset', 'new:p7:local'), [
    'before-reset',
    'new:p7:local',
  ]);
});

test('after a restart, edits are kept or dropped by what the host has then', async t => {
  // Kept by an earlier run of the window, including one that can't be read back.
  saved.set('still-there\n.env', secret);
  saved.set('gone\n.env', secret);
  saved.set('gone\nbroken', {text: 1});
  await restoreDrafts(store);

  t.after(await watch(fakeHost({listed: ['still-there']})));

  assert.deepEqual(kept('still-there', 'gone'), ['still-there']);
  assert.equal(saved.has('gone\nbroken'), false);
});

test('the threads the list leaves out are asked for in one call', async t => {
  edit('one', 'two');
  const host = fakeHost({unlisted: ['one', 'two']});
  t.after(await watch(host));

  assert.deepEqual(host.asked, [['one', 'two']]);
});

test('a host without the call, or with another answer, keeps the edits', async t => {
  edit('old-host');
  t.mock.method(console, 'error', () => {});
  const older = fakeHost({});
  older.existingThreads = undefined as never;
  t.after(await watch(older));
  assert.deepEqual(kept('old-host'), ['old-host']);

  const odd = fakeHost({});
  odd.existingThreads = () => Promise.resolve(undefined as never);
  t.after(await watch(odd));
  assert.deepEqual(kept('old-host'), ['old-host']);
});

/** The new pages threads went back to, as the app hears of them to move their tabs. */
function pages(t: TestContext) {
  const moved: [string, string][] = [];
  t.after(onThreadTakenBack((from, to) => moved.push([from, to])));

  return moved;
}

test('a first message taken back moves the edits to the page it goes back to', async t => {
  edit('first');
  const moved = pages(t);
  const host = fakeHost({listed: ['first'], open: 'first'});
  t.after(await watch(host));

  host.turn('turn.finished', 'first');
  // The thread is still listed when the next status goes out, before the host removes it.
  await host.change({listed: ['first'], open: 'first'});
  assert.deepEqual(kept('first'), ['first']);

  await host.change({open: null});
  assert.deepEqual(kept('first', 'new:p1:local'), ['new:p1:local']);
  assert.equal(getDraft('new:p1:local', '.env')?.text, secret.text);
  assert.deepEqual(moved, [['first', 'new:p1:local']]);
});

test("a thread taken back while another is open goes to its place's page", async t => {
  edit('in-worktree', 'grouped');
  const moved = pages(t);
  const listed = ['in-worktree', 'grouped', 'other'];
  const host = fakeHost({listed, open: 'other'});
  t.after(await watch(host, false));

  host.turn('turn.finished', 'in-worktree');
  host.turn('turn.finished', 'grouped');
  await host.change({listed: ['other'], open: 'other'});

  assert.deepEqual(moved, [
    ['in-worktree', 'new:p1:w1'],
    ['grouped', 'new:p1:local//g1'],
  ]);

  assert.deepEqual(kept('new:p1:w1', 'new:p1:local//g1'), [
    'new:p1:w1',
    'new:p1:local//g1',
  ]);
});

test("the page's own edits to the same file are not written over", async t => {
  setDraft('new:p1:local', '.env', {base: '', text: 'typed on the page'});
  setDraft('again', '.env', {base: '', text: 'typed in the thread'});
  startNewFile('again', 'demo/notes.md');
  const host = fakeHost({listed: ['again'], open: 'again'});
  t.after(await watch(host));
  host.turn('turn.finished', 'again');
  await host.change({open: null});

  assert.equal(getDraft('new:p1:local', '.env')?.text, 'typed on the page');
  assert.deepEqual(getDraft('new:p1:local', '.env (taken back)'), {
    base: '',
    text: 'typed in the thread',
    created: true,
  });

  assert.equal(getDraft('new:p1:local', 'demo/notes.md')?.created, true);
});

test('a withdrawn turn moves nothing when the thread goes on', async t => {
  edit('goes-on');
  t.mock.timers.enable({apis: ['Date']});
  const host = fakeHost({listed: ['goes-on']});
  t.after(await watch(host));

  host.turn('turn.finished', 'goes-on');
  await host.change({listed: ['goes-on']});
  assert.deepEqual(kept('goes-on'), ['goes-on']);

  // Deleted for real long after.
  t.mock.timers.tick(60_000);
  await host.change({});
  assert.deepEqual(kept('goes-on', 'new:p1:local'), []);
});

test('a thread that started another turn since is deleted as any other', async t => {
  edit('resent');
  const host = fakeHost({listed: ['resent']});
  t.after(await watch(host));

  host.turn('turn.finished', 'resent');
  host.turn('turn.started', 'resent');
  await host.change({});
  assert.deepEqual(kept('resent', 'new:p1:local'), []);
});

test('in a browser, nothing is dropped', async t => {
  edit('gone', 'new:p9:local');
  const host = fakeHost({});
  t.after(await watch(host, false));

  assert.deepEqual(kept('gone', 'new:p9:local'), ['gone', 'new:p9:local']);
});

test('adopting names the files that had to take a new name', () => {
  setDraft('new:p1:local', 'a.txt', {base: '', text: 'there'});
  setDraft('new:p1:local', 'a (taken back).txt', {base: '', text: 'earlier'});
  setDraft('back', 'a.txt', {base: '', text: 'here'});
  setDraft('back', 'b.txt', {base: '', text: 'alone'});

  assert.deepEqual(adoptDrafts('back', 'new:p1:local'), [
    'a (taken back) (taken back).txt',
  ]);
});

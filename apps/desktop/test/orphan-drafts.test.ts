import assert from 'node:assert/strict';
import {afterEach, before, test} from 'node:test';

import type {AppState} from '@n8n-werk/protocol/host-api/types';

import {
  draftScopes,
  dropDrafts,
  getDraft,
  restoreDrafts,
  setDraft,
} from '../src/renderer/src/features/artifacts/file-drafts.ts';
import {dropOrphanDrafts} from '../src/renderer/src/features/artifacts/orphan-drafts.ts';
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
}

/** A host as the window sees it: a workspace it pushes, and one thread asked for by name. */
function fakeHost(has: Has, ready: Promise<void> = Promise.resolve()) {
  let now = has;
  const asked: string[] = [];
  const listeners = new Set<(state: AppState) => void>();

  const state = () =>
    ({
      workspaces: (now.projects ?? ['p1']).map(id => ({id})),
      threads: (now.listed ?? []).map(id => ({id})),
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
    async getAgentTranscript(threadId: string) {
      asked.push(threadId);
      if (![...(now.listed ?? []), ...(now.unlisted ?? [])].includes(threadId))
        throw new Error(
          "Error invoking remote method 'agents:transcript': Error: Thread not found.",
        );

      return null;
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

async function watch(host: ReturnType<typeof fakeHost>) {
  const off = dropOrphanDrafts(host);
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

  assert.equal(host.asked.includes('archived'), false);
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
  host.getAgentTranscript = () => Promise.reject(new Error('Host restarted.'));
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

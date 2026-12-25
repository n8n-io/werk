import assert from 'node:assert/strict';
import {mkdtempSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {describe, it} from 'node:test';

import type {CoreEvent} from '@n8n-werk/protocol';

import {memoryStorage} from '../src/data/memory-storage.ts';
import {createHost} from '../src/index.ts';
import {WorkspaceStore} from '../src/stores/workspace-store.ts';
import {testEnv} from './host-env.ts';

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

/** Resolves with the first ids the store flags after startup, or rejects after `ms`. */
function nextInterrupted(
  store: WorkspaceStore,
  ms = 3_000,
): Promise<readonly string[]> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error('no thread was flagged interrupted')),
      ms,
    );

    store.onInterrupted = ids => {
      clearTimeout(timer);
      resolve(ids);
    };
  });
}

/**
 * A thread whose turn was cut off with a write lease still held on it by `owner` for `ttlMs`, as when the app is killed
 * mid-turn and opened again before its lease lapses.
 */
async function cutOffTurn(owner: string | null, ttlMs: number) {
  const dir = mkdtempSync(path.join(tmpdir(), 'loop-deferred-'));
  const storage = memoryStorage();
  const log = storage.threadLog;
  const store = await WorkspaceStore.open(null, dir, {threadLog: log});
  const project = store.createProject({
    name: 'p',
    sources: [{kind: 'folder', path: dir}],
  });

  const thread = store.createThread(project.id, 'long turn');
  await log.acquireLease!(thread.id, owner ?? store.hostId, ttlMs);
  await store.appendJournal(thread.id, {
    checkpoint: {at: 0, messages: [{role: 'user', content: 'go'}], pending: []},
    events: [
      {
        type: 'turn.started',
        sessionId: thread.id,
        seq: 0,
        text: 'go',
      } as CoreEvent,
    ],
  });

  await store.flush();

  const reopen = () =>
    WorkspaceStore.open(null, dir, {threadLog: log, journalRecheckMs: 20});

  return {dir, storage, log, thread, reopen};
}

describe('journals left to a lease at startup', () => {
  it('are flagged interrupted once the dead writer’s lease lapses, without opening the thread', async () => {
    const {log, thread, reopen} = await cutOffTurn(null, 300);
    const store = await reopen();

    try {
      assert.equal(
        store.thread(thread.id)?.interrupted ?? false,
        false,
        'a writer still held the lease at startup',
      );

      const flagged = await nextInterrupted(store);
      assert.deepEqual(flagged, [thread.id]);
      assert.equal(store.thread(thread.id)?.interrupted, true);
      assert.equal(
        (await log.journal(thread.id)).length,
        1,
        'flagging leaves the journal for the thread to replay when opened',
      );

      const data = await store.loadThread(thread.id);
      const last = data.events.at(-1);
      assert.equal(
        last?.type === 'turn.finished' && last.status,
        'interrupted',
      );

      assert.equal((await log.journal(thread.id)).length, 0);
    } finally {
      store.stopJournalRecheck();
    }
  });

  it('are left alone while a live writer keeps renewing its lease', async () => {
    const {log, thread, reopen} = await cutOffTurn('other-host', 200);
    const renew = setInterval(
      () => void log.acquireLease!(thread.id, 'other-host', 200),
      50,
    );

    const store = await reopen();
    let flagged: readonly string[] | null = null;

    store.onInterrupted = ids => {
      flagged = ids;
    };

    try {
      await sleep(600);
      assert.equal(flagged, null);
      assert.equal(store.thread(thread.id)?.interrupted ?? false, false);

      // The other copy dies: its lease lapses and nobody renews it.
      clearInterval(renew);
      assert.deepEqual(await nextInterrupted(store), [thread.id]);
      assert.equal(store.thread(thread.id)?.interrupted, true);
    } finally {
      clearInterval(renew);
      store.stopJournalRecheck();
    }
  });

  it('are not flagged while a turn runs here, nor once their turn has finished', async () => {
    const {log, thread, reopen} = await cutOffTurn(null, 100);
    const store = await reopen();
    store.stopJournalRecheck();
    let busy = true;
    store.busyHere = id => busy && id === thread.id;
    await sleep(150);

    assert.deepEqual(await store.recheckDeferredJournals(), []);
    assert.equal(store.thread(thread.id)?.interrupted ?? false, false);
    assert.equal((await log.journal(thread.id)).length, 1);

    // The turn running here finished and folded its journal away.
    await log.clearJournal(thread.id);
    busy = false;
    assert.deepEqual(await store.recheckDeferredJournals(), []);
    assert.equal(store.thread(thread.id)?.interrupted ?? false, false);
  });

  it('tell the windows once the thread is flagged', async () => {
    const {dir, storage, thread} = await cutOffTurn(null, 100);
    const host = await createHost({
      env: testEnv(dir),
      storage: {...storage, close: async () => {}},
      loadCatalog: false,
    });

    try {
      const store = host.context.store;
      store.stopJournalRecheck();
      assert.equal(store.thread(thread.id)?.interrupted ?? false, false);

      const pushed: unknown[] = [];
      const off = host.context.events.subscribe((name, payload) => {
        if (name === 'workspaceChanged') pushed.push(payload);
      });

      await sleep(150);
      assert.deepEqual(await store.recheckDeferredJournals(), [thread.id]);
      off();

      assert.equal(store.thread(thread.id)?.interrupted, true);
      assert.match(JSON.stringify(pushed), /"interrupted":true/);
    } finally {
      await host.dispose();
    }
  });
});

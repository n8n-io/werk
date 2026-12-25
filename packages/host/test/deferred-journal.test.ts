import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {mkdirSync, mkdtempSync, readFileSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {describe, it} from 'node:test';

import type {CoreEvent} from '@n8n-werk/protocol';
import {LocalSandbox} from '@n8n-werk/sandbox';

import {memoryStorage} from '../src/data/memory-storage.ts';
import {connectInMemory, createHost, type Host} from '../src/index.ts';
import {WorkspaceStore} from '../src/stores/workspace-store.ts';
import {testEnv} from './host-env.ts';

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

async function until(done: () => boolean | Promise<boolean>): Promise<void> {
  for (let i = 0; i < 400 && !(await done()); i++) await sleep(10);
}

const usage = {
  inputTokens: {total: 10, noCache: 10, cacheRead: 0, cacheWrite: 0},
  outputTokens: {total: 5, text: 5, reasoning: 0},
};

/** A model whose reply holds until `release`, so a turn runs meanwhile. */
function heldModel() {
  let release!: () => void;
  const released = new Promise<void>(resolve => (release = resolve));

  const model = {
    specificationVersion: 'v4',
    provider: 'fake',
    modelId: 'fake',
    supportedUrls: {},
    async doGenerate() {
      throw new Error('unused');
    },
    async doStream() {
      return {
        stream: new ReadableStream({
          async start(c) {
            await released;
            c.enqueue({type: 'text-start', id: 't'});
            c.enqueue({type: 'text-delta', id: 't', delta: 'done'});
            c.enqueue({type: 'text-end', id: 't'});
            c.enqueue({
              type: 'finish',
              usage,
              finishReason: {unified: 'stop', raw: 'stop'},
            });

            c.close();
          },
        }),
      };
    },
  };

  return {model, release};
}

/** Sends a message to `threadId` with a held model; resolves once the turn started, with what ends it. */
async function startTurn(host: Host, projectId: string, threadId: string) {
  const work = mkdtempSync(path.join(tmpdir(), 'loop-deferred-work-'));
  const {model, release} = heldModel();
  host.context.runtime = () =>
    ({
      model,
      sandbox: new LocalSandbox({root: work, isolation: 'none'}),
      inputs: {image: true, pdf: false},
      label: 'fake',
    }) as never;

  const client = connectInMemory(
    host.dispatcher(() => ({}) as never),
    host.events,
  );

  let started = false;
  let finish = () => {};
  const finished = new Promise<void>(resolve => (finish = resolve));

  client.on('event', e => {
    if (e.sessionId !== threadId) return;
    if (e.type === 'turn.started') started = true;
    if (e.type === 'turn.finished') finish();
  });

  host.context.store.setActive(projectId, threadId);
  await client.invoke('sendMessage', {text: 'more', attachments: []});
  await until(() => started);
  assert.ok(started, 'the turn started');

  return {release, finished};
}

const turnTexts = (events: readonly CoreEvent[]) =>
  events.flatMap(e => (e.type === 'turn.started' ? [e.text] : []));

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

  return {dir, storage, log, project, thread, reopen};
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
    store.busyHere = id => busy && id === thread.id && 'running';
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
      storage: {threadLog: storage.threadLog},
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

  it('replay the cut-off turn in a copy read while the lease was held, and keep it through the next turn', async () => {
    const {dir, storage, log, project, thread} = await cutOffTurn(null, 300);
    const host = await createHost({
      env: testEnv(dir),
      storage: {threadLog: storage.threadLog},
      loadCatalog: false,
    });

    try {
      const {store, threads} = host.context;
      await store.stopJournalRecheck();

      // The window opens the thread that was running while the old lease still holds it: the journal isn't replayed.
      store.setActive(project.id, thread.id);
      const early = await threads.eventTail(thread.id, 50);
      assert.deepEqual(turnTexts(early.events), []);

      const views: string[] = [];
      const off = host.context.events.subscribe((name, payload) => {
        if (name === 'sessionChanged') views.push(JSON.stringify(payload));
      });

      await sleep(350);
      assert.deepEqual(await store.recheckDeferredJournals(), [thread.id]);
      // The open view is sent the thread again, now with the cut-off turn.
      await until(() => views.some(v => v.includes('"text":"go"')));
      off();
      assert.ok(views.some(v => v.includes('"text":"go"')));

      const events = (await threads.eventTail(thread.id, 50)).events;
      assert.deepEqual(turnTexts(events), ['go']);
      const last = events.at(-1);
      assert.equal(
        last?.type === 'turn.finished' && last.status,
        'interrupted',
      );

      const turn = await startTurn(host, project.id, thread.id);
      turn.release();
      await turn.finished;
      await until(async () => (await log.journal(thread.id)).length === 0);

      assert.deepEqual(turnTexts((await store.loadThread(thread.id)).events), [
        'go',
        'more',
      ]);
    } finally {
      await host.dispose(1000);
    }
  });

  it('are not flagged while a turn runs in the thread here, in files', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'loop-deferred-files-'));
    const first = await WorkspaceStore.open(null, dir);
    const work = path.join(dir, 'project');
    mkdirSync(work);
    const project = first.createProject({
      name: 'p',
      sources: [{kind: 'folder', path: work}],
    });

    const thread = first.createThread(project.id, 'long turn');
    await first.appendJournal(thread.id, {
      checkpoint: {
        at: 0,
        messages: [{role: 'user', content: 'go'}],
        pending: [],
      },
      events: [
        {
          type: 'turn.started',
          sessionId: thread.id,
          seq: 0,
          text: 'go',
        } as CoreEvent,
      ],
    });

    await first.flush();

    // Another live process wrote the journal, so startup leaves it to that process.
    const other = spawn(
      process.execPath,
      ['-e', 'setTimeout(() => {}, 60000)'],
      {
        stdio: 'ignore',
      },
    );

    const journalFile = path.join(dir, 'threads', `${thread.id}.journal.jsonl`);
    writeFileSync(
      journalFile,
      readFileSync(journalFile, 'utf8').replaceAll(
        `"pid":${process.pid}`,
        `"pid":${other.pid}`,
      ),
    );

    const host = await createHost({env: testEnv(dir), loadCatalog: false});

    try {
      const {store} = host.context;
      await store.stopJournalRecheck();

      const turn = await startTurn(host, project.id, thread.id);
      // The turn here now writes the journal under this process, so only it being busy here stops the flag.
      await until(async () =>
        readFileSync(journalFile, 'utf8').includes(`"pid":${process.pid}`),
      );

      assert.equal(
        await store.files.journalState(thread.id, false),
        'interrupted',
      );

      assert.deepEqual(await store.recheckDeferredJournals(), []);
      assert.equal(store.thread(thread.id)?.interrupted ?? false, false);

      turn.release();
      await turn.finished;
      assert.deepEqual(await store.recheckDeferredJournals(), []);
      assert.equal(store.thread(thread.id)?.interrupted ?? false, false);
    } finally {
      other.kill();
      await host.dispose(1000);
    }
  });

  it('are flagged once a turn that was only starting here meanwhile has failed', async () => {
    const {thread, reopen} = await cutOffTurn(null, 100);
    const store = await reopen();
    await store.stopJournalRecheck();
    await sleep(150);

    // A turn starts here while the journal is read; it fails, so the next look flags the thread.
    let busy: 'starting' | 'running' | false = false;
    store.busyHere = () => busy;
    const read = store.files.journalState.bind(store.files);
    let during: 'starting' | false = false;
    store.files.journalState = async (...args) => {
      const state = await read(...args);
      busy = during;

      return state;
    };

    during = 'starting';
    assert.deepEqual(await store.recheckDeferredJournals(), []);
    busy = during = false;
    assert.deepEqual(await store.recheckDeferredJournals(), [thread.id]);
  });

  it('are not looked at again once a turn runs here', async () => {
    const {thread, reopen} = await cutOffTurn(null, 100);
    const store = await reopen();
    await store.stopJournalRecheck();
    await sleep(150);

    let busy: 'starting' | 'running' | false = false;
    store.busyHere = () => busy;
    const read = store.files.journalState.bind(store.files);
    store.files.journalState = async (...args) => {
      const state = await read(...args);
      busy = 'running';

      return state;
    };

    assert.deepEqual(await store.recheckDeferredJournals(), []);
    // Its turn finishes; its own save looks after the journal from here on.
    busy = false;
    store.files.journalState = read;
    assert.deepEqual(await store.recheckDeferredJournals(), []);
    assert.equal(store.thread(thread.id)?.interrupted ?? false, false);
  });

  it('do not flag a thread a turn started in while another thread’s journal was read', async () => {
    const {dir, thread, log, reopen} = await cutOffTurn(null, 100);
    const before = await WorkspaceStore.open(null, dir, {threadLog: log});

    await before.stopJournalRecheck();
    const second = before.createThread(
      before.thread(thread.id)!.projectId,
      'slow',
    );
    await log.acquireLease!(second.id, before.hostId, 100);
    await before.appendJournal(second.id, {
      checkpoint: {
        at: 0,
        messages: [{role: 'user', content: 'go'}],
        pending: [],
      },
      events: [],
    });

    await before.flush();

    const store = await reopen();
    await store.stopJournalRecheck();
    await sleep(150);

    let starting = false;
    store.busyHere = id => starting && id === thread.id && 'starting';
    const read = store.files.journalState.bind(store.files);
    store.files.journalState = async (id, ...rest) => {
      const state = await read(id, ...rest);
      // The second thread's read is slow; a turn starts in the first meanwhile.
      if (id === second.id) {
        await sleep(20);
        starting = true;
      }

      return state;
    };

    assert.deepEqual(await store.recheckDeferredJournals(), [second.id]);
    assert.equal(store.thread(thread.id)?.interrupted ?? false, false);

    // The turn failed to start: the next look flags it.
    starting = false;
    assert.deepEqual(await store.recheckDeferredJournals(), [thread.id]);
  });

  it('keep the copy a turn is starting on when a read under way lands after the flag', async () => {
    const {dir, storage, log, thread} = await cutOffTurn(null, 100);
    const host = await createHost({
      env: testEnv(dir),
      storage: {threadLog: storage.threadLog},
      loadCatalog: false,
    });

    try {
      const {store, threads} = host.context;
      await store.stopJournalRecheck();
      await sleep(150);

      // The window's read of the thread has replayed the journal but not yet landed when the thread is flagged.
      let land = () => {};
      const landed = new Promise<void>(resolve => (land = resolve));
      let read = false;
      const loadEvents = store.loadThreadEvents.bind(store);
      store.loadThreadEvents = async id => {
        const data = await loadEvents(id);
        read = true;
        await landed;

        return data;
      };

      const tail = threads.eventTail(thread.id, 50);
      assert.deepEqual(await store.recheckDeferredJournals(), [thread.id]);
      await until(() => read);
      store.loadThreadEvents = loadEvents;

      const work = mkdtempSync(path.join(tmpdir(), 'loop-deferred-work-'));
      const {model, release} = heldModel();
      host.context.runtime = () =>
        ({
          model,
          sandbox: new LocalSandbox({root: work, isolation: 'none'}),
          inputs: {image: true, pdf: false},
          label: 'fake',
        }) as never;

      // A turn starts; the read lands while it is getting ready.
      const sent = host.context.startTurn(thread.id, {
        text: 'more',
        attachments: [],
      });

      assert.ok(host.context.isStartingTurn(thread.id));
      land();
      await tail;
      await sent;

      assert.ok(threads.running(thread.id), 'the turn runs on the live copy');
      release();
      await until(() => !threads.running(thread.id));
      await until(async () => (await log.journal(thread.id)).length === 0);

      assert.deepEqual(turnTexts((await store.loadThread(thread.id)).events), [
        'go',
        'more',
      ]);
    } finally {
      await host.dispose(1000);
    }
  });

  it('keep a cached copy a turn is starting on, and drop it once none is', async () => {
    const {dir, storage, thread} = await cutOffTurn(null, 100);
    const host = await createHost({
      env: testEnv(dir),
      storage: {threadLog: storage.threadLog},
      loadCatalog: false,
    });

    try {
      const {store, threads} = host.context;
      await store.stopJournalRecheck();
      await threads.eventTail(thread.id, 50);
      const cached = threads['live'].get(thread.id);
      assert.ok(cached, 'reading the thread cached it');

      threads.reloadIdle(thread.id, () => true);
      assert.equal(threads['live'].get(thread.id), cached);

      threads.reloadIdle(thread.id, () => false);
      assert.equal(threads['live'].get(thread.id), undefined);
    } finally {
      await host.dispose(1000);
    }
  });

  it('flag nothing from a look still under way when the host stops', async () => {
    const {thread, reopen} = await cutOffTurn(null, 100);
    const store = await reopen();
    await store.stopJournalRecheck();
    await sleep(150);

    const abort = new AbortController();
    const look = store.recheckDeferredJournals(abort.signal);
    abort.abort();
    assert.deepEqual(await look, []);
    assert.equal(store.thread(thread.id)?.interrupted ?? false, false);
  });

  it('stop being looked at once the host stops', async () => {
    const {dir, storage} = await cutOffTurn(null, 60_000);
    const host = await createHost({
      env: testEnv(dir),
      storage: {threadLog: storage.threadLog},
      loadCatalog: false,
    });

    const store = host.context.store;
    assert.ok(store['journalRecheck'], 'startup left a journal to recheck');
    await host.dispose(1000);
    assert.equal(store['journalRecheck'], undefined);
  });
});

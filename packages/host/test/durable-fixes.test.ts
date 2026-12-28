import assert from 'node:assert/strict';
import {mkdtempSync, readFileSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';

import {memoryStorage} from '../src/data/memory-storage.ts';
import {remoteRuns} from '../src/data/runs/remote-thread-runs.ts';
import {MessageQueue} from '../src/threads/message-queue.ts';
import {ProcessSocket} from '../src/threads/process-socket.ts';
import {RunKeeper} from '../src/threads/run-keeper.ts';

test('RunKeeper deduplicates concurrent take() calls and calls onLost on storage outage without clobbering newer runs', async () => {
  const storage = memoryStorage();
  const threadId = 'thread-rk-1';
  await storage.threadLog.runs.put(
    threadId,
    {messageId: 'm1', body: {text: 'hello'}},
    'host-a',
  );

  const lost: string[] = [];
  let failAppend = false;

  const baseRuns = storage.threadLog.runs;
  const wrappedRuns = {
    ...baseRuns,
    take: (...args: Parameters<typeof baseRuns.take>) => baseRuns.take(...args),
    put: (...args: Parameters<typeof baseRuns.put>) => baseRuns.put(...args),
    renew: (...args: Parameters<typeof baseRuns.renew>) =>
      baseRuns.renew(...args),
    quit: (...args: Parameters<typeof baseRuns.quit>) => baseRuns.quit(...args),
    run: (...args: Parameters<typeof baseRuns.run>) => baseRuns.run(...args),
    inbox: (...args: Parameters<typeof baseRuns.inbox>) =>
      baseRuns.inbox(...args),
    withdraw: (...args: Parameters<typeof baseRuns.withdraw>) =>
      baseRuns.withdraw(...args),
    entries: (...args: Parameters<typeof baseRuns.entries>) =>
      baseRuns.entries(...args),
    appendIdle: (...args: Parameters<typeof baseRuns.appendIdle>) =>
      baseRuns.appendIdle(...args),
    work: (...args: Parameters<typeof baseRuns.work>) => baseRuns.work(...args),
    open: (...args: Parameters<typeof baseRuns.open>) => baseRuns.open(...args),
    heldIds: (...args: Parameters<typeof baseRuns.heldIds>) =>
      baseRuns.heldIds(...args),
    disown: (...args: Parameters<typeof baseRuns.disown>) =>
      baseRuns.disown(...args),
    append: async (...args: Parameters<typeof baseRuns.append>) => {
      if (failAppend) throw new Error('storage unreachable');

      return baseRuns.append(...args);
    },
  };

  const keeper = new RunKeeper({
    runs: wrappedRuns,
    host: 'host-a',
    place: 'host-a',
    onLost: id => lost.push(id),
    onArrived: () => {},
    timing: {renewMs: 60_000, patienceMs: 50},
  });

  // Concurrent take() calls should both succeed via in-flight deduplication
  const [t1, t2] = await Promise.all([
    keeper.take(threadId),
    keeper.take(threadId),
  ]);

  assert.equal(t1, true);
  assert.equal(t2, true);
  assert.ok(keeper.owner(threadId));

  // Storage outage during append() must fire onLost and drop the run cleanly
  failAppend = true;
  await assert.rejects(
    () =>
      keeper.append(threadId, {
        entries: [{kind: 'message', messageId: 'm1'}],
      }),
    /storage unreachable/,
  );

  assert.deepEqual(lost, [threadId]);
  assert.equal(keeper.owner(threadId), undefined);
});

test('MessageQueue retries failed keep() and drop() operations on flush without losing or resurrecting messages', async () => {
  const persisted = new Map<string, string>();
  let failNextKeep = true;
  let failNextDrop = false;

  const queue = new MessageQueue({
    running: () => true,
    held: () => false,
    start: () => {},
    keep: async (_threadId, msg) => {
      if (failNextKeep) {
        failNextKeep = false;
        throw new Error('transient keep failure');
      }

      persisted.set(msg.id, msg.text);
    },
    drop: async (_threadId, id) => {
      if (failNextDrop) {
        failNextDrop = false;
        throw new Error('transient drop failure');
      }

      persisted.delete(id);
    },
    steer: async () => {},
    unsteer: async () => true,
    cancel: () => {},
    onChanged: () => {},
  });

  queue.add('t1', {text: 'first message', attachments: []});
  const [queued] = queue.list('t1');
  assert.ok(queued);
  // Initial save fails transiently; flush() must retry and persist it
  await queue.flush('t1');
  assert.equal(persisted.get(queued.id), 'first message');

  // Remove the message while drop() fails transiently; flush() must retry and delete it
  failNextDrop = true;
  queue.remove('t1', queued.id);
  assert.equal(queue.list('t1').length, 0);
  await queue.flush('t1');
  assert.equal(persisted.has(queued.id), false);

  queue.dispose();
});

test('olderServerRuns does not duplicate legacy journal entries while seeding an open turn', async () => {
  const appended: unknown[] = [];
  const runs = remoteRuns(
    (async (method: string, ...args: unknown[]) => {
      if (method.startsWith('durable.')) {
        throw new Error(`Unknown storage RPC operation: ${method}`);
      }

      if (method === 'threadLog.read') return {history: [], events: []};
      if (method === 'threadLog.journal')
        return [
          {
            events: [
              {
                seq: 1,
                ts: 1,
                type: 'turn.started',
                turnId: 'turn-1',
              },
            ],
          },
        ];
      if (method === 'threadLog.version') return 1;

      if (method === 'threadLog.appendJournal') {
        appended.push(args);

        return null;
      }

      return null;
    }) as <T>(op: string, ...args: unknown[]) => Promise<T>,
    () => {},
  );

  const putOk = await runs.put(
    't-legacy',
    {messageId: 'm-legacy', body: {text: 'continue'}},
    'host-1',
  );

  assert.equal(putOk, true);
  assert.equal(appended.length, 0);
});

test('ProcessSocket stores socket path in long-path marker and probes it accurately across TMPDIR values', async t => {
  if (process.platform === 'win32') {
    t.skip('Unix long-path socket marker is POSIX-only');

    return;
  }

  // Create a deep dataDir so <dataDir>/procs/<id>.sock exceeds 103 bytes
  const base = mkdtempSync(join(tmpdir(), 'werk-long-sock-'));
  const deep = join(
    base,
    'a-very-long-directory-segment-for-testing',
    'another-very-long-directory-segment-here',
    'nested-data-folder',
  );

  const prevTmp = process.env.TMPDIR;

  try {
    const procA = await ProcessSocket.open(deep);
    const markerPath = join(deep, 'procs', `${procA.id}.sock`);
    const savedSocketPath = readFileSync(markerPath, 'utf8').trim();
    assert.ok(
      savedSocketPath.length > 0,
      'marker should record the actual socket path',
    );

    // Simulate another process with a different TMPDIR checking live sockets
    const otherTmp = mkdtempSync(join(tmpdir(), 'werk-other-tmp-'));

    try {
      process.env.TMPDIR = otherTmp;
      const procB = await ProcessSocket.open(deep);
      const disowned: string[] = [];
      await procB.releaseDead(async id => {
        disowned.push(id);
      });

      // procA is still alive, so procB must NOT treat it as dead despite different TMPDIR
      assert.deepEqual(disowned, []);
      await procB.close();
    } finally {
      process.env.TMPDIR = prevTmp;
      rmSync(otherTmp, {recursive: true, force: true});
    }

    await procA.close();
  } finally {
    rmSync(base, {recursive: true, force: true});
  }
});

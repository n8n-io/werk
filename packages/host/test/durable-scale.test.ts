import assert from 'node:assert/strict';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';

import type {CoreEvent} from '@n8n-werk/protocol';

import {fileStorage} from '../src/data/file-storage.ts';
import {MessageQueue} from '../src/threads/message-queue.ts';
import {ProcessSocket} from '../src/threads/process-socket.ts';

const THREAD_COUNT = 500;
const TURNS_PER_THREAD = 5;
const ACTIVE_THREADS = 120;

function makeLargeEvents(threadIdx: number, turnIdx: number): CoreEvent[] {
  const baseSeq = turnIdx * 2 + 1;
  const payload = `thread-${threadIdx}-turn-${turnIdx}-${'x'.repeat(256)}`;

  return [
    {
      seq: baseSeq,
      at: 1_700_000_000_000 + threadIdx * 100 + turnIdx,
      sessionId: `session-${threadIdx}`,
      type: 'turn.started',
      text: `Prompt ${turnIdx} for thread ${threadIdx}`,
    },
    {
      seq: baseSeq + 1,
      sessionId: `session-${threadIdx}`,
      type: 'assistant.delta',
      text: payload,
    },
  ];
}

test('large-seed durable threads stress: 500 seeded threads, concurrent puts/takes/appends, crash disowns, and queue retries', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'werk-durable-scale-'));

  try {
    const storage = fileStorage(dir);
    const {runs} = storage.threadLog;

    // 1. Seed 500 threads with 5,000 events total across file storage
    const threadIds: string[] = [];

    for (let i = 0; i < THREAD_COUNT; i++) {
      const id = `seed-thread-${String(i).padStart(4, '0')}`;
      threadIds.push(id);
      const events: CoreEvent[] = [];

      for (let t = 0; t < TURNS_PER_THREAD; t++) {
        events.push(...makeLargeEvents(i, t));
      }

      await storage.threadLog.write(id, {history: [], events});
    }

    // 2. Drive 120 active threads concurrently through put -> take -> multi-step append -> disown crash -> recovery -> finish
    const activeIds = threadIds.slice(0, ACTIVE_THREADS);
    const deadProc = 'deadproc0001';
    const liveProc = 'liveproc0002';

    await Promise.all(
      activeIds.map(async (id, idx) => {
        const msgId = `msg-${idx}-1`;
        const putOk = await runs.put(
          id,
          {messageId: msgId, body: {text: `hello ${idx}`}},
          'host-1',
        );

        assert.equal(putOk, true);

        // Idempotent duplicate put must return false
        const dupOk = await runs.put(
          id,
          {messageId: msgId, body: {text: `hello ${idx}`}},
          'host-1',
        );

        assert.equal(dupOk, false);

        // First process takes ownership and writes step 1, then "crashes"
        const owner1 = `host-1/${deadProc}/run-${idx}`;
        const taken1 = await runs.take(id, owner1, 'host-1');
        assert.ok(taken1);

        const step1 = await runs.append(id, owner1, taken1.seq, {
          entries: [
            {
              kind: 'message',
              messageId: msgId,
              events: [
                {
                  seq: 100,
                  at: Date.now(),
                  sessionId: `session-${idx}`,
                  type: 'turn.started',
                  text: `hello ${idx}`,
                },
              ],
            },
          ],
        });

        assert.equal(step1, 'saved');

        // A competing owner must be refused while owner1 holds the live lease
        const competing = await runs.take(
          id,
          `host-1/${liveProc}/competing-${idx}`,
          'host-1',
        );

        assert.equal(competing, null);
      }),
    );

    // 3. Disown crashed process across all 120 threads at once
    await runs.disown(`host-1/${deadProc}`);

    const openAfterCrash = await runs.open();
    assert.equal(openAfterCrash.length, ACTIVE_THREADS);

    // 4. Recovery process takes over every cut-off thread, appends reply + finish, and folds cleanly
    await Promise.all(
      activeIds.map(async (id, idx) => {
        const owner2 = `host-1/${liveProc}/recover-${idx}`;
        const taken2 = await runs.take(id, owner2, 'host-1');
        assert.ok(taken2, `expected recovery take for ${id}`);

        const step2 = await runs.append(id, owner2, taken2.seq, {
          entries: [
            {
              kind: 'reply',
              events: [
                {
                  seq: 101,
                  sessionId: `session-${idx}`,
                  type: 'assistant.delta',
                  text: `recovered reply ${idx}`,
                },
              ],
            },
            {kind: 'end'},
          ],
          release: 'finish',
        });

        assert.equal(step2, 'saved');

        const finalRun = await runs.run(id);
        assert.equal(finalRun?.state, 'idle');
        assert.equal(finalRun?.owner, null);

        const data = await storage.threadLog.read(id);
        assert.equal(
          data.events.length,
          TURNS_PER_THREAD * 2 + 2,
          `expected 12 events after recovery fold on ${id}`,
        );
      }),
    );

    assert.equal((await runs.open()).length, 0);

    // 5. Large MessageQueue burst with 20% injected transient storage failures + flush recovery
    const storedQueue = new Map<string, string>();
    let opCount = 0;
    const queue = new MessageQueue({
      running: () => true,
      held: () => false,
      start: () => {},
      keep: async (tid, msg) => {
        if (++opCount % 5 === 0) throw new Error('injected storage blip');
        storedQueue.set(`${tid}:${msg.id}`, msg.text);
      },
      drop: async (tid, id) => {
        if (++opCount % 5 === 0) throw new Error('injected storage blip');
        storedQueue.delete(`${tid}:${id}`);
      },
      steer: async () => {},
      unsteer: async () => true,
      cancel: () => {},
      onChanged: () => {},
    });

    const totalQueued = 40 * 5;

    for (let t = 0; t < 40; t++) {
      const tid = `q-thread-${t}`;

      for (let m = 0; m < 5; m++) {
        queue.add(tid, {text: `queued-${t}-${m}`, attachments: []});
      }
    }

    // Retry flush until all transient blips settle (bounded)
    for (
      let attempt = 0;
      attempt < 10 && storedQueue.size < totalQueued;
      attempt++
    ) {
      await queue.flush();
    }

    assert.equal(storedQueue.size, totalQueued);
    queue.dispose();

    // 6. ProcessSocket cross-platform open + live probe + clean close
    const sock = await ProcessSocket.open(dir);
    const dead: string[] = [];
    await sock.releaseDead(async id => {
      dead.push(id);
    });

    assert.deepEqual(dead, []);
    await sock.close();
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
});

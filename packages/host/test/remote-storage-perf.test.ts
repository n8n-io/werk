import assert from 'node:assert/strict';
import {mkdtempSync, rmSync} from 'node:fs';
import {createServer} from 'node:http';
import type {AddressInfo} from 'node:net';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {describe, it} from 'node:test';

import {decodeWire, encodeWire} from '@n8n-werk/protocol/host-api/wire';

import {memoryStorage} from '../src/data/memory-storage.ts';
import {
  createRemoteStorage,
  dispatchStorageRpc,
  openStorage,
  RemoteSyncWatcher,
  serializeStorageRpcError,
  STORAGE_RPC_PATH,
} from '../src/index.ts';

describe('RemoteStorage caching, coalescing, retries, and SSE push', () => {
  it('coalesces concurrent reads, caches within TTL, and invalidates on write or invalidateCache', async () => {
    const backing = memoryStorage();
    await backing.documents.write('settings.json', '{"theme":"dark"}');

    let rpcCount = 0;

    const customFetch: typeof fetch = async (_url, init) => {
      rpcCount++;
      const body = JSON.parse(String(init?.body ?? '{}')) as {
        op: string;
        args: unknown[];
      };

      // Artificial latency so concurrent callers overlap.
      await new Promise(r => setTimeout(r, 25));

      try {
        const value = await dispatchStorageRpc(
          backing,
          body.op,
          decodeWire(body.args) as unknown[],
        );

        return new Response(
          JSON.stringify({ok: true, value: encodeWire(value)}),
          {
            status: 200,
            headers: {'content-type': 'application/json'},
          },
        );
      } catch (err) {
        return new Response(JSON.stringify(serializeStorageRpcError(err)), {
          status: 200,
          headers: {'content-type': 'application/json'},
        });
      }
    };

    const remote = createRemoteStorage({
      serverUrl: 'http://remote.test',
      token: 'tok',
      fetch: customFetch,
      cacheTtlMs: 5_000,
    });

    // 1. Five concurrent reads coalesce into 1 network RPC.
    const results = await Promise.all(
      Array.from({length: 5}, () => remote.documents.read('settings.json')),
    );

    assert.equal(rpcCount, 1, '5 concurrent reads should coalesce into 1 RPC');
    for (const r of results) assert.equal(r, '{"theme":"dark"}');

    // 2. Subsequent read within TTL hits cache (0 new RPCs).
    assert.equal(
      await remote.documents.read('settings.json'),
      '{"theme":"dark"}',
    );

    assert.equal(rpcCount, 1);

    // 3. Local write invalidates cache immediately.
    await remote.documents.write('settings.json', '{"theme":"light"}');
    assert.equal(rpcCount, 2);
    assert.equal(
      await remote.documents.read('settings.json'),
      '{"theme":"light"}',
    );

    assert.equal(rpcCount, 3);

    // 4. External write + invalidateCache('all') forces fresh read.
    await backing.documents.write('settings.json', '{"theme":"system"}');
    assert.equal(
      await remote.documents.read('settings.json'),
      '{"theme":"light"}',
    );

    remote.invalidateCache('all');
    assert.equal(
      await remote.documents.read('settings.json'),
      '{"theme":"system"}',
    );

    assert.equal(rpcCount, 4);

    // 5. Coalesced reads isolate mutations: if the first caller mutates its result immediately, the second caller still gets an unmutated copy.
    await backing.threadLog.write('t-iso', {
      history: [],
      events: [{seq: 0, at: 1, type: 'turn.started', text: 'hi'} as never],
    });

    remote.invalidateCache('all');

    const p1 = remote.threadLog.read('t-iso').then(data => {
      data.events.push({seq: 99, at: 2, type: 'turn.finished'} as never);

      return data.events.length;
    });

    const p2 = remote.threadLog.read('t-iso');
    const [len1, data2] = await Promise.all([p1, p2]);

    assert.equal(len1, 2);
    assert.equal(
      data2.events.length,
      1,
      'mutation by first coalesced caller must not leak to second caller',
    );

    await remote.close();
  });

  it('retries transient 503 errors on idempotent reads', async () => {
    let attempts = 0;

    const customFetch: typeof fetch = async () => {
      attempts++;

      if (attempts <= 2) {
        return new Response('Service Unavailable', {status: 503});
      }

      return new Response(
        JSON.stringify({ok: true, value: encodeWire(['t1', 't2'])}),
        {status: 200, headers: {'content-type': 'application/json'}},
      );
    };

    const remote = createRemoteStorage({
      serverUrl: 'http://remote.test',
      token: 'tok',
      fetch: customFetch,
      readRetries: 2,
    });

    const ids = await remote.threadLog.ids?.();
    assert.deepEqual(ids, ['t1', 't2']);
    assert.equal(attempts, 3);
    await remote.close();
  });

  it('RemoteSyncWatcher receives SSE pushes, debounces bursts, and reconnects after drops', async () => {
    let connections = 0;
    let pushCount = 0;

    const server = createServer((req, res) => {
      if (req.url !== '/api/events') {
        res.writeHead(404);
        res.end();

        return;
      }

      connections++;
      res.writeHead(200, {
        'content-type': 'text/event-stream',
        'cache-control': 'no-cache',
      });

      if (connections === 1) {
        // Burst 3 workspace events quickly, then drop connection to test reconnect.
        res.write('event: workspace\ndata: {}\n\n');
        res.write('event: workspace\ndata: {}\n\n');
        res.write('event: event\ndata: []\n\n');
        setTimeout(() => res.end(), 60);
      } else {
        // Second connection stays open and sends one more event.
        res.write('event: workspace\ndata: {}\n\n');
      }
    });

    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const {port} = server.address() as AddressInfo;

    const watcher = new RemoteSyncWatcher({
      serverUrl: `http://127.0.0.1:${port}`,
      token: 'tok',
      debounceMs: 40,
      reconnectDelayMs: 50,
      onChange: () => {
        pushCount++;
      },
    });

    try {
      watcher.start();
      await new Promise(r => setTimeout(r, 350));

      assert.ok(
        connections >= 2,
        `expected reconnect (>=2 connections), got ${connections}`,
      );

      assert.ok(
        pushCount >= 2 && pushCount <= 4,
        `expected debounced push notifications (2..4), got ${pushCount}`,
      );
    } finally {
      watcher.stop();
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
  });

  it('Local Postgres storage meets throughput and memory bounds under bursty thread reads/writes', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'loop-pg-perf-'));

    try {
      const opened = await openStorage(dir, true);
      const {storage} = opened;

      const t0 = performance.now();
      const heapBefore = process.memoryUsage().heapUsed;

      // Write 50 threads and read them back concurrently.
      const entries = Array.from({length: 50}, (_, i) => ({
        id: `thread-${i}`,
        data: {
          history: [
            {
              role: 'user' as const,
              content: `Prompt ${i} ${'x'.repeat(256)}`,
            },
          ],
          events: [],
        },
      }));

      assert.ok(storage.threadLog.writeBatch, 'writeBatch should exist');
      await storage.threadLog.writeBatch(entries);

      const reads = await Promise.all(
        entries.map(e => storage.threadLog.read(e.id)),
      );

      const elapsedMs = performance.now() - t0;
      const heapDeltaMb =
        (process.memoryUsage().heapUsed - heapBefore) / (1024 * 1024);

      assert.equal(reads.length, 50);
      assert.equal(reads[49]?.history.length, 1);
      assert.ok(
        elapsedMs < 10_000,
        `50 batch writes + 50 concurrent reads took ${elapsedMs.toFixed(1)}ms (budget < 10000ms)`,
      );

      assert.ok(
        heapDeltaMb < 150,
        `heap grew by ${heapDeltaMb.toFixed(1)}MB (budget < 150MB)`,
      );

      await storage.close();
    } finally {
      rmSync(dir, {recursive: true, force: true});
    }
  });
});

// Keep STORAGE_RPC_PATH referenced for export contract verification.
assert.equal(STORAGE_RPC_PATH, '/api/storage');

import assert from 'node:assert/strict';
import {mkdtempSync, rmSync} from 'node:fs';
import {
  createServer,
  type IncomingMessage,
  type ServerResponse,
} from 'node:http';
import type {AddressInfo} from 'node:net';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {describe, it} from 'node:test';

import type {CoreEvent} from '@n8n-werk/protocol';
import {decodeWire, encodeWire} from '@n8n-werk/protocol/host-api/wire';

import {openLocalPostgres} from '../src/data/pg/local-pg';
import {migrate} from '../src/data/pg/migrations';
import {
  createRemoteStorage,
  dispatchStorageRpc,
  pgStorage,
  RemoteSyncWatcher,
  STORAGE_RPC_PATH,
  SYNC_EVENTS_PATH,
  type RemoteSyncScope,
} from '../src/index';

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on('data', chunk => chunks.push(chunk as Buffer));
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function makeSeedRecords(projectCount: number, threadsPerProject: number) {
  const projects = Array.from({length: projectCount}, (_, p) => ({
    id: `proj-${p}`,
    name: `Project ${p}`,
    path: `/tmp/workspace/proj-${p}`,
    createdAt: 1_700_000_000_000 + p * 1000,
    ...(p % 3 === 0
      ? {
          cloud: {
            boxId: `box-proj-${p}`,
            repo: `org/repo-${p}`,
            branch: 'main',
          },
        }
      : {}),
  }));

  const threads = projects.flatMap((proj, p) =>
    Array.from({length: threadsPerProject}, (_, t) => ({
      id: `thread-${p}-${t}`,
      workspaceId: proj.id,
      title: `Thread ${p}.${t}`,
      placement: (t % 2 === 0 ? 'local' : 'cloud') as 'local' | 'cloud',
      createdAt: 1_700_000_000_000 + p * 10_000 + t * 100,
      updatedAt: 1_700_000_000_000 + p * 10_000 + t * 100,
      ...(t % 7 === 0 ? {archivedAt: 1_700_001_000_000} : {}),
      ...(t % 2 === 1 ? {cloudBoxId: `box-thread-${p}-${t}`} : {}),
    })),
  );

  return {projects, threads};
}

function makeEvents(threadId: string, count: number): CoreEvent[] {
  const events: CoreEvent[] = [];

  for (let i = 0; i < count; i++) {
    events.push({
      type: 'text.delta',
      seq: i + 1,
      turnId: `turn-${Math.floor(i / 5)}`,
      delta: `chunk-${threadId}-${i}`,
    } as unknown as CoreEvent);
  }

  return events;
}

describe('End-to-end overhaul verification: simple & complex seeds', () => {
  it('Simple seed: local Postgres persists across close/reopen, RemoteStorage + RemoteSyncWatcher sync cleanly', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'loop-e2e-simple-'));
    const dbDir = join(dir, 'pg');

    // 1. Open local Postgres, write simple seed, close, reopen and verify durability.
    const pg1 = await openLocalPostgres(dbDir);
    await migrate(pg1);

    try {
      const storage1 = pgStorage(pg1, {accountId: 'simple-acct'});
      const seed = makeSeedRecords(1, 1);
      await storage1.workspace.write({
        projects: {put: seed.projects, delete: []},
        threads: {put: seed.threads, delete: []},
      });

      await storage1.documents.write(
        'settings.json',
        JSON.stringify({model: 'claude-sonnet'}),
      );

      await storage1.threadLog.write('thread-0-0', {
        history: [],
        events: makeEvents('thread-0-0', 3),
      });
    } finally {
      await pg1.close();
    }

    const pg2 = await openLocalPostgres(dbDir);
    await migrate(pg2);

    try {
      const storage2 = pgStorage(pg2, {accountId: 'simple-acct'});
      const loadedProjects = await storage2.workspace.load('projects');
      const loadedThreads = await storage2.workspace.load('threads');
      assert.equal(loadedProjects.length, 1);
      assert.equal(loadedThreads.length, 1);
      assert.equal(
        await storage2.documents.read('settings.json'),
        JSON.stringify({model: 'claude-sonnet'}),
      );

      const loadedEvents = await storage2.threadLog.readEvents('thread-0-0');
      assert.equal(loadedEvents.length, 3);

      // 2. Wire an HTTP server mimicking account-gate (`/api/storage` + `/api/sync/events`).
      const sseClients = new Set<{res: ServerResponse; origin?: string}>();
      const server = createServer(async (req, res) => {
        if (req.method === 'GET' && req.url === SYNC_EVENTS_PATH) {
          const origin =
            typeof req.headers['x-loop-origin'] === 'string'
              ? req.headers['x-loop-origin']
              : undefined;

          res.writeHead(200, {
            'content-type': 'text/event-stream',
            'cache-control': 'no-store',
          });

          res.write(': connected\n\n');
          const client = {res, origin};
          sseClients.add(client);
          res.on('close', () => sseClients.delete(client));

          return;
        }

        if (req.method === 'POST' && req.url === STORAGE_RPC_PATH) {
          const origin =
            typeof req.headers['x-loop-origin'] === 'string'
              ? req.headers['x-loop-origin']
              : undefined;

          const body = JSON.parse(await readBody(req)) as {
            op: string;
            args: unknown[];
          };

          const value = await dispatchStorageRpc(
            storage2,
            body.op,
            decodeWire(body.args) as unknown[],
          );

          // Broadcast change to other connected SSE clients.
          if (body.op === 'workspace.write') {
            for (const c of sseClients) {
              if (c.origin && origin && c.origin === origin) continue;
              c.res.write(
                `data: ${JSON.stringify({scope: 'workspace', origin})}\n\n`,
              );
            }
          } else if (
            body.op === 'threadLog.write' ||
            body.op === 'threadLog.writePatch'
          ) {
            const tid = body.args[0] as string;

            for (const c of sseClients) {
              if (c.origin && origin && c.origin === origin) continue;
              c.res.write(
                `data: ${JSON.stringify({scope: 'thread', threadId: tid, origin})}\n\n`,
              );
            }
          }

          res.writeHead(200, {'content-type': 'application/json'});
          res.end(JSON.stringify({ok: true, value: encodeWire(value ?? null)}));

          return;
        }

        res.writeHead(404);
        res.end();
      });

      await new Promise<void>(resolve =>
        server.listen(0, '127.0.0.1', resolve),
      );

      const {port} = server.address() as AddressInfo;
      const serverUrl = `http://127.0.0.1:${port}`;

      // Two devices: Device A (desktop) and Device B (web/second desktop).
      const deviceA = createRemoteStorage({
        serverUrl,
        token: 'tok',
        origin: 'device-a',
      });

      const deviceB = createRemoteStorage({
        serverUrl,
        token: 'tok',
        origin: 'device-b',
      });

      const receivedScopes: RemoteSyncScope[] = [];
      const watcherA = new RemoteSyncWatcher({
        serverUrl,
        token: 'tok',
        origin: 'device-a',
        debounceMs: 10,
        onChange: scope => receivedScopes.push(scope),
      });

      watcherA.start();
      await new Promise(r => setTimeout(r, 60));

      try {
        // Device A writes workspace -> must NOT echo back to Device A!
        const updatedSeed = makeSeedRecords(1, 2);
        await deviceA.workspace.write({
          projects: {put: updatedSeed.projects, delete: []},
          threads: {put: updatedSeed.threads, delete: []},
        });

        await new Promise(r => setTimeout(r, 60));
        assert.equal(
          receivedScopes.length,
          0,
          'own writes must not trigger self-echo sync on Device A',
        );

        // Device B writes thread-0-0 -> Device A receives granular `{threadId: 'thread-0-0'}`!
        await deviceB.threadLog.write('thread-0-0', {
          history: [],
          events: makeEvents('thread-0-0', 5),
        });

        await new Promise(r => setTimeout(r, 80));

        assert.equal(receivedScopes.length, 1);
        assert.deepEqual(receivedScopes[0], {threadId: 'thread-0-0'});

        // Device A reads updated thread and sees all 5 events.
        const updatedEvents = await deviceA.threadLog.readEvents!('thread-0-0');
        assert.equal(updatedEvents.length, 5);
      } finally {
        watcherA.stop();
        for (const c of sseClients) c.res.end();
        await new Promise<void>(resolve => server.close(() => resolve()));
      }
    } finally {
      await pg2.close();
      rmSync(dir, {recursive: true, force: true});
    }
  });

  it('Complex seed: 10 projects, 120 threads, 3,600+ events: local Postgres throughput, defensive cache cloning, clock_timestamp leases, and multi-device sync', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'loop-e2e-complex-'));
    const dbDir = join(dir, 'pg');
    const pg = await openLocalPostgres(dbDir);
    await migrate(pg);

    try {
      const storage = pgStorage(pg, {accountId: 'complex-acct'});
      const seed = makeSeedRecords(10, 12); // 10 projects, 120 threads (local + cloud + archived)

      const startHeap = process.memoryUsage().heapUsed;
      const t0 = performance.now();

      await storage.workspace.write({
        projects: {put: seed.projects, delete: []},
        threads: {put: seed.threads, delete: []},
      });

      // Write 12 documents (settings, auth, skills, memory).
      await Promise.all(
        Array.from({length: 12}, (_, i) =>
          storage.documents.write(
            `doc-${i}.json`,
            JSON.stringify({index: i, payload: 'x'.repeat(2048)}),
          ),
        ),
      );

      // Batch write 120 threads x 30 events = 3,600 events in 4 batches of 30 threads.
      for (let b = 0; b < 120; b += 30) {
        const slice = seed.threads.slice(b, b + 30);
        await storage.threadLog.writeBatch(
          slice.map(t => ({
            id: t.id,
            data: {
              version: 1 as const,
              history: [],
              events: makeEvents(t.id, 30),
            },
          })),
        );
      }

      const writeMs = performance.now() - t0;
      const heapDeltaMb =
        (process.memoryUsage().heapUsed - startHeap) / (1024 * 1024);

      assert.ok(
        writeMs < 15_000,
        `Complex seed write of 120 threads / 3,600 events took ${writeMs.toFixed(0)}ms (expected < 15s)`,
      );

      assert.ok(
        heapDeltaMb < 200,
        `Complex seed heap delta ${heapDeltaMb.toFixed(1)}MB exceeded 200MB budget`,
      );

      // Verify all three Migration 4 performance indexes exist in pg_indexes.
      const indexes = await pg.query<{indexname: string}>(
        "select indexname from pg_indexes where indexname in ('thread_events_acct_thread_seq_idx', 'sync_tombstones_acct_deleted_idx', 'thread_leases_expires_idx')",
      );

      assert.equal(
        indexes.length,
        3,
        'All three Migration 4 performance indexes must exist',
      );

      // Verify threadLog.ids returns all 120 threads.
      const allIds = await storage.threadLog.ids();
      assert.equal(allIds.length, 120);

      // Verify DB-clock (clock_timestamp) lease concurrency across 20 threads simultaneously.
      const leaseResults = await Promise.all(
        seed.threads.slice(0, 20).map(async t => {
          const hostA = await storage.threadLog.acquireLease!(
            t.id,
            'host-a',
            30_000,
          );

          const hostB = await storage.threadLog.acquireLease!(
            t.id,
            'host-b',
            30_000,
          );

          const owner = await storage.threadLog.leaseOwner!(t.id);
          await storage.threadLog.releaseLease!(t.id, 'host-a');
          const hostBAfter = await storage.threadLog.acquireLease!(
            t.id,
            'host-b',
            30_000,
          );

          await storage.threadLog.releaseLease!(t.id, 'host-b');

          return {hostA, hostB, owner, hostBAfter};
        }),
      );

      for (const r of leaseResults) {
        assert.equal(r.hostA, true);
        assert.equal(r.hostB, false);
        assert.equal(r.owner, 'host-a');
        assert.equal(r.hostBAfter, true);
      }

      // Verify RemoteStorage defensive cloning + threadLog.ids invalidation on complex seed.
      let rpcCount = 0;
      const server = createServer(async (req, res) => {
        if (req.method === 'POST' && req.url === STORAGE_RPC_PATH) {
          rpcCount++;
          const body = JSON.parse(await readBody(req)) as {
            op: string;
            args: unknown[];
          };

          const value = await dispatchStorageRpc(
            storage,
            body.op,
            decodeWire(body.args) as unknown[],
          );

          res.writeHead(200, {'content-type': 'application/json'});
          res.end(JSON.stringify({ok: true, value: encodeWire(value ?? null)}));

          return;
        }

        res.writeHead(404);
        res.end();
      });

      await new Promise<void>(resolve =>
        server.listen(0, '127.0.0.1', resolve),
      );

      const {port} = server.address() as AddressInfo;

      try {
        const remote = createRemoteStorage({
          serverUrl: `http://127.0.0.1:${port}`,
          token: 'tok',
          cacheTtlMs: 5_000,
        });

        // 1. Concurrent reads coalesce into 1 RPC, and mutating the returned array must NOT poison the cache!
        const [threads1, threads2] = await Promise.all([
          remote.workspace.load('threads'),
          remote.workspace.load('threads'),
        ]);

        assert.equal(rpcCount, 1, 'concurrent workspace.load must coalesce');
        assert.equal(threads1.length, 120);
        assert.equal(threads2.length, 120);

        // Mutate threads1 in place - cached copy must stay intact!
        threads1.length = 0;
        const threads3 = await remote.workspace.load('threads');
        assert.equal(
          threads3.length,
          120,
          'mutating returned workspace records must not corrupt RemoteStorage cache',
        );

        // 2. threadLog.ids cache is invalidated after threadLog.write of a new thread.
        const idsBefore = await remote.threadLog.ids!();
        assert.equal(idsBefore.length, 120);

        await remote.threadLog.write('thread-new-121', {
          history: [],
          events: makeEvents('thread-new-121', 2),
        });

        const idsAfter = await remote.threadLog.ids!();
        assert.equal(
          idsAfter.length,
          121,
          'threadLog.ids cache must invalidate on threadLog.write',
        );
      } finally {
        await new Promise<void>(resolve => server.close(() => resolve()));
      }
    } finally {
      await pg.close();
      rmSync(dir, {recursive: true, force: true});
    }
  });
});

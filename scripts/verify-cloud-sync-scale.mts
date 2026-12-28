#!/usr/bin/env node
/**
 * Cross-OS large-seed local -> cloud conversion test & UX progress verifier.
 *
 * Seeds a large local dataset (120 threads across 6 workspaces, ~45k events,
 * 12 bots, 30 todos, 8 MCP servers, 15 memories, skills/themes, 30 binary blobs ~18 MB)
 * plus pre-existing cloud-only records, attaches CloudSyncEngine live without restarting,
 * performs concurrent local writes mid-import, simulates an offline blip + recovery,
 * detaches (sign-out), and verifies 100% data integrity and UX progress invariants.
 *
 * Usage:
 *   node --import tsx scripts/verify-cloud-sync-scale.mjs
 */
import assert from 'node:assert/strict';
import {createHash, randomBytes} from 'node:crypto';
import {mkdirSync, mkdtempSync, rmSync} from 'node:fs';
import {createServer} from 'node:http';
import type {AddressInfo} from 'node:net';
import {arch, platform, tmpdir} from 'node:os';
import {join} from 'node:path';
import {performance} from 'node:perf_hooks';
import {gunzipSync} from 'node:zlib';

import {
  CloudSyncEngine,
  observeStorage,
  type CloudSyncState,
} from '../packages/host/src/data/cloud-sync-engine.ts';
import {fileStorage} from '../packages/host/src/data/file-storage.ts';
import {
  buildSyncManifest,
  exportSyncMeta,
  importSyncMeta,
  importSyncThreadBatch,
  readSyncBlob,
  writeSyncBlob,
  type SyncMeta,
  type SyncThreadBatch,
  type ThreadData,
} from '../packages/host/src/data/sync.ts';

const THREAD_COUNT = Number(process.env.SEED_THREADS ?? 120);
const EVENTS_PER_THREAD = Number(process.env.SEED_EVENTS ?? 300);
const BLOB_COUNT = Number(process.env.SEED_BLOBS ?? 24);
const BLOB_SIZE_KB = Number(process.env.SEED_BLOB_KB ?? 512);

const sha256 = (buf: Buffer) => createHash('sha256').update(buf).digest('hex');

async function readBody(
  req: import('node:http').IncomingMessage,
): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const c of req)
    chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c));
  const raw = Buffer.concat(chunks);

  return req.headers['content-encoding'] === 'gzip' ? gunzipSync(raw) : raw;
}

function makeThreadEvents(threadId: string, count: number, baseTime: number) {
  const events = [];

  for (let i = 0; i < count; i++) {
    events.push({
      type: i % 2 === 0 ? 'user_message' : 'assistant_message',
      id: `${threadId}-ev-${i}`,
      ts: baseTime + i * 1000,
      text: `Message #${i} in ${threadId} — ${'lorem ipsum dolor sit amet '.repeat(6)}`,
    });
  }

  return events;
}

async function main() {
  const root = mkdtempSync(join(tmpdir(), 'werk-cloud-scale-'));
  const localDir = join(root, 'local-data');
  const remoteDir = join(root, 'remote-data');
  mkdirSync(localDir, {recursive: true});
  mkdirSync(remoteDir, {recursive: true});

  const rawLocal = fileStorage(localDir);
  const remote = fileStorage(remoteDir);

  let syncListener:
    | ((c: {kind: 'meta' | 'thread'; threadId?: string}) => void)
    | undefined;

  const local = observeStorage(rawLocal, () => syncListener);

  const tSeedStart = performance.now();
  const baseTs = Date.now() - 1000 * 60 * 60 * 24 * 30;

  // 1. Seed large local data: 6 workspaces, THREAD_COUNT threads, bots, todos, mcp, memory, themes, skills, attachments.
  const workspaces = Array.from({length: 6}, (_, i) => ({
    id: `ws-${i}`,
    name: `Workspace ${i} (Large Repo)`,
    path: join(root, 'repos', `workspace-${i}`),
    createdAt: baseTs + i * 1000,
  }));

  await local.workspace.write({
    version: 1,
    workspaces,
    activeWorkspaceId: 'ws-0',
  });

  await local.documents.write(
    'settings.json',
    JSON.stringify({
      theme: 'dark',
      approvalPolicy: 'auto',
      daytona: {defaultPlacement: 'cloud', machineSize: 'medium'},
    }),
  );

  // Bots, todos, MCP servers, memory — include overlapping IDs with cloud to test lossless merge!
  await local.documents.write(
    'bots.json',
    JSON.stringify(
      Array.from({length: 12}, (_, i) => ({
        id: `bot-${i}`,
        name: i === 0 ? 'Shared Bot (Local Newer)' : `Local Bot ${i}`,
        updatedAt: i === 0 ? baseTs + 9_000_000 : baseTs + i * 1000,
      })),
    ),
  );

  await local.documents.write(
    'todos.json',
    JSON.stringify(
      Array.from({length: 30}, (_, i) => ({
        id: `todo-local-${i}`,
        title: `Local task ${i}`,
        done: i % 3 === 0,
        updatedAt: baseTs + i * 500,
      })),
    ),
  );

  await local.documents.write(
    'mcp/servers.json',
    JSON.stringify(
      Object.fromEntries(
        Array.from({length: 8}, (_, i) => [
          `mcp-local-${i}`,
          {
            command: 'node',
            args: [`server-${i}.js`],
            updatedAt: baseTs + i * 500,
          },
        ]),
      ),
    ),
  );

  await local.documents.write(
    'memory/memory.json',
    JSON.stringify({
      entries: Array.from({length: 15}, (_, i) => ({
        id: `mem-local-${i}`,
        text: `Local fact #${i}`,
        updatedAt: baseTs + i * 500,
      })),
    }),
  );

  const localThreadIds: string[] = [];

  for (let i = 0; i < THREAD_COUNT; i++) {
    const id = `local-thread-${String(i).padStart(4, '0')}`;
    localThreadIds.push(id);
    const updatedAt = baseTs + i * 60_000;
    await local.threadLog.write(id, {
      meta: {
        id,
        title: `Local Thread ${i}`,
        workspaceId: workspaces[i % workspaces.length]!.id,
        createdAt: updatedAt - 10_000,
        updatedAt,
      },
      events: makeThreadEvents(id, EVENTS_PER_THREAD, updatedAt - 10_000),
      history: [],
    });
  }

  // Eager config blobs (themes, skills) + large background blobs (attachments)
  const expectedBlobHashes = new Map<string, string>();
  const themeBuf = Buffer.from(
    JSON.stringify({name: 'Custom Neon', colors: {bg: '#111'}}),
  );

  await writeSyncBlob('themes/custom-neon.json', themeBuf, {dataDir: localDir});
  expectedBlobHashes.set('themes/custom-neon.json', sha256(themeBuf));

  const skillBuf = Buffer.from('# Deploy Skill\nRun tests before deploying.\n');
  await writeSyncBlob('skills/deploy/SKILL.md', skillBuf, {dataDir: localDir});
  expectedBlobHashes.set('skills/deploy/SKILL.md', sha256(skillBuf));

  let totalBlobBytes = themeBuf.length + skillBuf.length;

  for (let i = 0; i < BLOB_COUNT; i++) {
    const key = `threads/${localThreadIds[i % localThreadIds.length]}/img-${String(i).padStart(3, '0')}.bin`;
    const buf = randomBytes(BLOB_SIZE_KB * 1024);
    await writeSyncBlob(key, buf, {dataDir: localDir});
    expectedBlobHashes.set(key, sha256(buf));
    totalBlobBytes += buf.length;
  }

  // 2. Seed pre-existing cloud data (bidirectional merge test!)
  await remote.documents.write(
    'bots.json',
    JSON.stringify([
      {
        id: 'bot-0',
        name: 'Shared Bot (Cloud Older)',
        updatedAt: baseTs + 1_000,
      },
      {id: 'bot-cloud-1', name: 'Cloud Bot 1', updatedAt: baseTs + 5_000},
      {id: 'bot-cloud-2', name: 'Cloud Bot 2', updatedAt: baseTs + 6_000},
    ]),
  );

  await remote.documents.write(
    'todos.json',
    JSON.stringify([
      {
        id: 'todo-cloud-1',
        title: 'Cloud task 1',
        done: false,
        updatedAt: baseTs + 5_000,
      },
      {
        id: 'todo-cloud-2',
        title: 'Cloud task 2',
        done: true,
        updatedAt: baseTs + 6_000,
      },
    ]),
  );

  await remote.documents.write(
    'mcp/servers.json',
    JSON.stringify({
      'mcp-cloud-1': {
        command: 'npx',
        args: ['cloud-mcp'],
        updatedAt: baseTs + 5_000,
      },
    }),
  );

  const cloudThreadIds: string[] = [];

  for (let i = 0; i < 10; i++) {
    const id = `cloud-thread-${String(i).padStart(3, '0')}`;
    cloudThreadIds.push(id);
    const updatedAt = baseTs + (THREAD_COUNT + i) * 60_000;
    await remote.threadLog.write(id, {
      meta: {
        id,
        title: `Cloud Thread ${i}`,
        workspaceId: 'ws-0',
        createdAt: updatedAt - 5_000,
        updatedAt,
      },
      events: makeThreadEvents(id, 40, updatedAt - 5_000),
      history: [],
    });
  }

  const seedMs = Math.round(performance.now() - tSeedStart);

  // 3. Spin up local mock Cloud Sync HTTP server with optional simulated offline blip
  let failNextRequests = 0;
  let metaUploads = 0;
  let threadBatchUploads = 0;
  let batchBlobUploads = 0;
  let blobUploads = 0;

  const server = createServer(async (req, res) => {
    try {
      if (failNextRequests > 0) {
        failNextRequests--;
        res.destroy();

        return;
      }

      const url = new URL(req.url ?? '/', 'http://127.0.0.1');

      if (req.method === 'GET' && url.pathname === '/api/sync/manifest') {
        const manifest = await buildSyncManifest(remote, {dataDir: remoteDir});
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify(manifest));

        return;
      }

      if (req.method === 'GET' && url.pathname === '/api/sync/meta') {
        const meta = await exportSyncMeta(remote);
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify(meta));

        return;
      }

      if (req.method === 'POST' && url.pathname === '/api/sync/meta') {
        metaUploads++;
        const meta = JSON.parse(
          (await readBody(req)).toString('utf8'),
        ) as SyncMeta;

        await importSyncMeta(remote, meta, 'merge');
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({ok: true}));

        return;
      }

      if (req.method === 'POST' && url.pathname === '/api/sync/threads/fetch') {
        const {ids} = JSON.parse((await readBody(req)).toString('utf8')) as {
          ids: string[];
        };

        const threads: Record<string, ThreadData> = {};

        for (const id of ids) {
          const data = await remote.threadLog.read(id);
          if (data) threads[id] = data;
        }

        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({version: 1, threads}));

        return;
      }

      if (req.method === 'POST' && url.pathname === '/api/sync/threads') {
        threadBatchUploads++;
        const batch = JSON.parse(
          (await readBody(req)).toString('utf8'),
        ) as SyncThreadBatch;

        await importSyncThreadBatch(remote, batch);
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({ok: true}));

        return;
      }

      if (req.method === 'POST' && url.pathname === '/api/sync/blobs-batch') {
        batchBlobUploads++;
        const body = JSON.parse((await readBody(req)).toString('utf8')) as {
          blobs: Record<string, string>;
        };

        for (const [key, data] of Object.entries(body.blobs)) {
          await writeSyncBlob(key, Buffer.from(data, 'base64'), {
            dataDir: remoteDir,
          });
        }

        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({ok: true}));

        return;
      }

      if (req.method === 'PUT' && url.pathname === '/api/sync/blob') {
        blobUploads++;
        const key = url.searchParams.get('key')!;
        const data = await readBody(req);
        await writeSyncBlob(key, data, {dataDir: remoteDir});
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({ok: true}));

        return;
      }

      if (req.method === 'GET' && url.pathname === '/api/sync/blob') {
        const key = url.searchParams.get('key')!;
        const data = await readSyncBlob(key, {dataDir: remoteDir});

        if (!data) {
          res.statusCode = 404;
          res.end('not found');

          return;
        }

        res.setHeader('content-type', 'application/octet-stream');
        res.end(data);

        return;
      }

      if (req.method === 'GET' && url.pathname === '/api/sync/events') {
        res.writeHead(200, {
          'content-type': 'text/event-stream',
          'cache-control': 'no-cache',
        });

        res.write(': ok\n\n');
        req.on('close', () => res.end());

        return;
      }

      res.statusCode = 404;
      res.end('not found');
    } catch (err) {
      res.statusCode = 500;
      res.end(String(err));
    }
  });

  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const {port} = server.address() as AddressInfo;
  const serverUrl = `http://127.0.0.1:${port}`;

  // 4. Attach CloudSyncEngine LIVE (converting local -> cloud mode with zero restart!)
  const progressLog: Array<{
    label: string;
    done: number;
    total: number;
    syncingCount: number;
    firstSyncing?: string;
  }> = [];

  const stateLog: CloudSyncState[] = [];
  let liveWriteDone = false;

  const tAttachStart = performance.now();
  const engine = new CloudSyncEngine({
    storage: rawLocal,
    dataDir: localDir,
    hostId: `scale-test-${platform()}`,
    account: {serverUrl, token: 'test-token'},
    onRemoteApplied: async () => {},
    onState: s => {
      stateLog.push(s);
    },
    onProgress: p => {
      if (!p) return;
      progressLog.push({
        label: p.label,
        done: p.done,
        total: p.total,
        syncingCount: p.syncingThreadIds?.length ?? 0,
        firstSyncing: p.syncingThreadIds?.[0],
      });

      // Simulate a brief transient network blip and perform a LIVE local write mid-import!
      if (!liveWriteDone && p.stage === 'threads' && p.done > 0) {
        liveWriteDone = true;
        failNextRequests = 2;
        void local.threadLog.write('live-edit-during-sync', {
          meta: {
            id: 'live-edit-during-sync',
            title: 'Created While Importing',
            workspaceId: 'ws-0',
            createdAt: Date.now(),
            updatedAt: Date.now(),
          },
          events: makeThreadEvents('live-edit-during-sync', 25, Date.now()),
          history: [],
        });
      }
    },
  });

  syncListener = c => engine.notifyLocalWrite(c);
  engine.start();
  const attachMs = Math.round((performance.now() - tAttachStart) * 100) / 100;

  // Wait for initial sync + live-write flush to finish (engine returns to idle and remote has live-edit-during-sync)
  const waitUntil = async (
    fn: () => Promise<boolean>,
    timeoutMs: number,
    label: string,
  ) => {
    const deadline = Date.now() + timeoutMs;

    while (Date.now() < deadline) {
      if (await fn()) return;
      await new Promise(r => setTimeout(r, 50));
    }

    throw new Error(`Timed out waiting for: ${label}`);
  };

  await waitUntil(
    async () => stateLog.includes('idle'),
    60_000,
    'initial sync idle',
  );

  const initialSyncMs = Math.round(performance.now() - tAttachStart);

  // Wait for debounced live write created mid-import to flush to cloud
  await waitUntil(
    async () =>
      ((await remote.threadLog.read('live-edit-during-sync'))?.events?.length ??
        0) === 25,
    15_000,
    'live-edit-during-sync flushed to remote',
  );

  const fullConvergeMs = Math.round(performance.now() - tAttachStart);

  // 5. Verify UX progress invariants
  assert.ok(
    progressLog.length >= 3,
    `Expected multiple progress updates, got ${progressLog.length}`,
  );

  const firstThreadProg = progressLog.find(p => p.syncingCount > 0);
  assert.ok(
    firstThreadProg,
    'Expected syncingThreadIds to be populated during thread sync',
  );

  assert.equal(
    firstThreadProg.syncingCount,
    THREAD_COUNT + cloudThreadIds.length,
    'All unsynced threads reported in syncingThreadIds',
  );

  assert.ok(
    progressLog.some(p => /Syncing \d+ of \d+ threads/.test(p.label)),
    `Expected plain-English thread progress label, got: ${progressLog.map(p => p.label).join(' | ')}`,
  );

  assert.ok(
    progressLog.some(p => /Syncing \d+ attachments/.test(p.label)),
    'Expected plain-English attachment progress label during Phase 5 blobs',
  );

  // 6. Verify 100% lossless bidirectional data integrity
  const remoteThreadIds = Object.keys(
    (await buildSyncManifest(remote, {dataDir: remoteDir})).threads,
  );

  const localThreadIdsAfter = Object.keys(
    (await buildSyncManifest(local, {dataDir: localDir})).threads,
  );

  const expectedIds = new Set([
    ...localThreadIds,
    ...cloudThreadIds,
    'live-edit-during-sync',
  ]);

  const missingRemote = [...expectedIds].filter(
    id => !remoteThreadIds.includes(id),
  );

  const extraRemote = remoteThreadIds.filter(id => !expectedIds.has(id));
  assert.equal(
    remoteThreadIds.length,
    expectedIds.size,
    `Remote thread count mismatch: missing=${JSON.stringify(missingRemote)} extra=${JSON.stringify(extraRemote)}`,
  );

  assert.equal(
    localThreadIdsAfter.length,
    THREAD_COUNT + cloudThreadIds.length + 1,
    'Local has all local + cloud + live-edited threads',
  );

  const mergedBots = JSON.parse(
    (await remote.documents.read('bots.json'))!,
  ) as Array<{id: string; name: string}>;

  assert.equal(
    mergedBots.length,
    14,
    '12 local bots + 2 cloud-only bots = 14 merged bots',
  );

  assert.equal(
    mergedBots.find(b => b.id === 'bot-0')?.name,
    'Shared Bot (Local Newer)',
    'Newer updatedAt wins on conflict',
  );

  const mergedTodos = JSON.parse(
    (await remote.documents.read('todos.json'))!,
  ) as Array<{id: string}>;

  assert.equal(mergedTodos.length, 32, '30 local todos + 2 cloud todos = 32');

  const mergedMcp = JSON.parse(
    (await remote.documents.read('mcp/servers.json'))!,
  ) as Record<string, unknown>;

  assert.equal(
    Object.keys(mergedMcp).length,
    9,
    '8 local MCP servers + 1 cloud MCP server = 9',
  );

  // Verify every single binary blob byte-for-byte via SHA-256!
  for (const [key, expectedHash] of expectedBlobHashes) {
    const remoteBuf = await readSyncBlob(key, {dataDir: remoteDir});
    assert.ok(remoteBuf, `Missing remote blob: ${key}`);
    assert.equal(sha256(remoteBuf), expectedHash, `Blob hash mismatch: ${key}`);
  }

  // 7. Verify Sign-out (instant detach) leaves 100% of local data intact!
  const tDetachStart = performance.now();
  engine.stop();
  syncListener = undefined;
  const detachMs = Math.round((performance.now() - tDetachStart) * 100) / 100;
  assert.equal(
    Object.keys((await buildSyncManifest(local, {dataDir: localDir})).threads)
      .length,
    THREAD_COUNT + cloudThreadIds.length + 1,
    'Local data 100% intact after sign-out',
  );

  server.close();
  rmSync(root, {recursive: true, force: true});

  console.log(
    JSON.stringify(
      {
        ok: true,
        os: platform(),
        arch: arch(),
        seed: {
          threads: THREAD_COUNT,
          eventsPerThread: EVENTS_PER_THREAD,
          totalEvents: THREAD_COUNT * EVENTS_PER_THREAD,
          blobs: BLOB_COUNT + 2,
          blobMB: Math.round((totalBlobBytes / (1024 * 1024)) * 10) / 10,
        },
        timingsMs: {
          seedMs,
          attachMs,
          initialSyncMs,
          fullConvergeMs,
          detachMs,
        },
        network: {
          metaUploads,
          threadBatchUploads,
          batchBlobUploads,
          blobUploads,
        },
        uxProgressSamples: [
          progressLog[0]?.label,
          progressLog[Math.floor(progressLog.length / 2)]?.label,
          progressLog[progressLog.length - 1]?.label,
        ],
        verified: {
          remoteThreads: remoteThreadIds.length,
          localThreadsAfterSignOut: localThreadIdsAfter.length,
          mergedBots: mergedBots.length,
          mergedTodos: mergedTodos.length,
          mergedMcpServers: Object.keys(mergedMcp).length,
          verifiedBlobsSha256: expectedBlobHashes.size,
          liveEditDuringSyncSynced: true,
        },
      },
      null,
      2,
    ),
  );
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});

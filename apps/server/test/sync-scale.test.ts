import assert from 'node:assert/strict';
import {createHash, randomBytes} from 'node:crypto';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import {createServer} from 'node:http';
import type {AddressInfo} from 'node:net';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {gzipSync} from 'node:zlib';

import {
  buildSyncManifest,
  diffSyncManifests,
  exportSyncMeta,
  GcsBlobStore,
  importSyncMeta,
  importSyncThreadBatch,
  listDataDirBlobManifest,
  MemoryBlobStore,
  openStorage,
  readSyncBlob,
  SharedPgPool,
  type SyncManifest,
  type SyncMeta,
  type SyncThreadBatch,
  syncThreadMarks,
  type SyncThreadMarks,
  writeSyncBlob,
} from '@n8n-werk/host';
import {
  API_VERSION_HEADER,
  HOST_API_VERSION,
} from '@n8n-werk/protocol/host-api/wire';

import {createCloudServer} from '../src/server.ts';

const PG_URL = process.env.LOOP_TEST_PG_URL;

async function signInLocal(base: string, email: string): Promise<string> {
  const verifier = randomBytes(32).toString('base64url');
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  const start = await fetch(
    `${base}/auth/start?${new URLSearchParams({redirect: '/', challenge, device: 'Scale'})}`,
  );

  const state = /name="state" value="([^"]+)"/.exec(await start.text())![1]!;
  const back = await fetch(`${base}/auth/local`, {
    method: 'POST',
    body: new URLSearchParams({state, email, name: 'Scale'}),
    redirect: 'manual',
  });

  assert.equal(back.status, 302);
  const code = new URL(back.headers.get('location')!, base).searchParams.get(
    'code',
  )!;

  const tokenRes = await fetch(`${base}/auth/token`, {
    method: 'POST',
    headers: {'content-type': 'application/json'},
    body: JSON.stringify({code, verifier}),
  });

  assert.equal(tokenRes.status, 200);
  const {token} = (await tokenRes.json()) as {token: string};

  return token;
}

test(
  'chunked /api/sync/* handles 1,000 threads, incremental resume, and multi-MB blobs end to end',
  {skip: !PG_URL},
  async () => {
    const dir = mkdtempSync(join(tmpdir(), 'loop-sync-scale-'));
    const localDir = join(dir, 'local');
    const restoredDir = join(dir, 'restored');
    const serverDir = join(dir, 'server');
    const dataSchema = `sync_scale_${Date.now().toString(36)}`;
    const blobs = new MemoryBlobStore();

    mkdirSync(localDir, {recursive: true});
    mkdirSync(restoredDir, {recursive: true});
    mkdirSync(serverDir, {recursive: true});

    const srv = await createCloudServer(
      {
        databaseUrl: PG_URL!,
        dataSchema,
        publicUrl: 'http://localhost:1',
        dataDir: serverDir,
        secretKey: randomBytes(32).toString('base64'),
      },
      {loadCatalog: false, blobs},
    );

    try {
      await new Promise<void>(resolve =>
        srv.http.listen(0, '127.0.0.1', resolve),
      );

      const port = (srv.http.address() as AddressInfo).port;
      const base = `http://127.0.0.1:${port}`;
      const token = await signInLocal(base, `scale-${Date.now()}@n8n.io`);
      const auth = {
        authorization: `Bearer ${token}`,
        [API_VERSION_HEADER]: String(HOST_API_VERSION),
      };

      // 1. Seed a heavy local Postgres database: 1,000 threads (including 3 large ~120 KB threads) + 3 blobs (including a 1.5 MB binary).
      const THREAD_COUNT = 1000;
      const localOpen = await openStorage(localDir, true);
      const local = localOpen.storage;
      const tSeed = performance.now();

      try {
        const projects = [
          {
            id: 'p1',
            name: 'rokura',
            sources: [
              {
                id: 's1',
                kind: 'folder',
                name: 'rokura',
                path: '/tmp/rokura',
                remote: 'https://github.com/n8n-io/rokura.git',
              },
            ],
          },
        ];

        const threadsMeta: Array<{
          id: string;
          title: string;
          projectId: string;
          updatedAt: number;
        }> = [];

        const bigPayload = 'x'.repeat(60_000);

        for (let i = 0; i < THREAD_COUNT; i++) {
          const id = `thread-${String(i).padStart(4, '0')}`;
          const isLarge = i < 3;
          threadsMeta.push({
            id,
            title: `Thread ${i}`,
            projectId: 'p1',
            updatedAt: 1_700_000_000_000 + i,
          });

          await local.threadLog.write(id, {
            history: [
              {
                role: 'user',
                content: isLarge
                  ? `Large prompt ${i}: ${bigPayload}`
                  : `Prompt ${i}`,
              },
              {
                role: 'assistant',
                content: isLarge
                  ? `Large reply ${i}: ${bigPayload}`
                  : `Reply ${i}`,
              },
            ],
            events: [{type: 'turn_done', seq: i} as never],
          });
        }

        await local.workspace.write({
          projects: {
            put: projects,
            delete: [],
            order: ['p1'],
          },
          threads: {
            put: threadsMeta,
            delete: [],
            order: threadsMeta.map(t => t.id),
          },
        });

        await local.documents.write(
          'settings.json',
          JSON.stringify({theme: 'n8n'}),
        );

        // Seed blobs on disk (theme + 2 thread attachments including a 1.5 MB binary).
        mkdirSync(join(localDir, 'themes'), {recursive: true});
        writeFileSync(
          join(localDir, 'themes', 'custom.json'),
          '{"name":"pro"}',
        );

        const bigBlob = Buffer.alloc(1_500_000, 0x42);
        mkdirSync(join(localDir, 'threads', 'thread-0000'), {recursive: true});
        writeFileSync(
          join(localDir, 'threads', 'thread-0000', 'big.bin'),
          bigBlob,
        );

        writeFileSync(
          join(localDir, 'threads', 'thread-0000', 'note.txt'),
          'hello-heavy-user',
        );

        const seedMs = Math.round(performance.now() - tSeed);

        // 2. Chunked upload via /api/sync/* (manifest -> batches -> blobs -> meta).
        const tUpload = performance.now();
        const remoteManifestRes = await fetch(`${base}/api/sync/manifest`, {
          headers: auth,
        });

        assert.equal(remoteManifestRes.status, 200);
        const remoteManifest = (await remoteManifestRes.json()) as SyncManifest;
        assert.equal(Object.keys(remoteManifest.threads).length, 0);

        const localManifest = await buildSyncManifest(local, {
          dataDir: localDir,
        });

        assert.equal(Object.keys(localManifest.threads).length, THREAD_COUNT);
        assert.equal(Object.keys(localManifest.blobs).length, 3);

        const diff = diffSyncManifests(localManifest, remoteManifest, 'merge');
        assert.equal(diff.threadIds.length, THREAD_COUNT);
        assert.equal(diff.blobKeys.length, 3);

        // Upload threads in ~1.5 MB batches, gzipped, checking batch count > 1.
        let batchCount = 0;
        let currentBatch: SyncThreadBatch['threads'] = {};
        let currentBytes = 0;

        const flushBatch = async () => {
          const ids = Object.keys(currentBatch);
          if (ids.length === 0) return;
          const gz = gzipSync(
            Buffer.from(
              JSON.stringify({
                version: 1,
                mode: 'merge',
                threads: currentBatch,
              }),
              'utf8',
            ),
          );

          const res = await fetch(`${base}/api/sync/threads`, {
            method: 'POST',
            headers: {
              ...auth,
              'content-type': 'application/json',
              'content-encoding': 'gzip',
            },
            body: gz,
          });

          assert.equal(res.status, 200);
          batchCount++;
          currentBatch = {};
          currentBytes = 0;
        };

        for (const id of diff.threadIds) {
          const data = await local.threadLog.read(id);
          const bytes = Buffer.byteLength(JSON.stringify(data), 'utf8');

          if (currentBytes > 0 && currentBytes + bytes > 400_000) {
            await flushBatch();
          }

          currentBatch[id] = data;
          currentBytes += bytes;
        }

        await flushBatch();
        assert.ok(
          batchCount >= 2,
          `expected multiple batches, got ${batchCount}`,
        );

        // Upload blobs as raw binary.
        for (const key of diff.blobKeys) {
          const bytes = await readSyncBlob(key, {dataDir: localDir});
          assert.ok(bytes);
          const res = await fetch(
            `${base}/api/sync/blob?key=${encodeURIComponent(key)}`,
            {
              method: 'PUT',
              headers: {
                ...auth,
                'content-type': 'application/octet-stream',
              },
              body: bytes,
            },
          );

          assert.equal(res.status, 200);
        }

        // Upload meta last so workspace pointers only commit after threads & blobs exist.
        const meta = await exportSyncMeta(local);
        const metaRes = await fetch(`${base}/api/sync/meta`, {
          method: 'POST',
          headers: {
            ...auth,
            'content-type': 'application/json',
            'content-encoding': 'gzip',
          },
          body: gzipSync(
            Buffer.from(JSON.stringify({...meta, mode: 'merge'}), 'utf8'),
          ),
        });

        assert.equal(metaRes.status, 200);
        const uploadMs = Math.round(performance.now() - tUpload);

        // 3. Verify incremental manifest diff is now 0 threads & 0 blobs (resume / no-op re-sync).
        const afterManifestRes = await fetch(`${base}/api/sync/manifest`, {
          headers: auth,
        });

        const afterManifest = (await afterManifestRes.json()) as SyncManifest;
        assert.equal(Object.keys(afterManifest.threads).length, THREAD_COUNT);
        assert.equal(Object.keys(afterManifest.blobs).length, 3);

        const noopDiff = diffSyncManifests(
          localManifest,
          afterManifest,
          'merge',
        );

        assert.equal(noopDiff.threadIds.length, 0);
        assert.equal(noopDiff.blobKeys.length, 0);

        // 4. Incremental download into a fresh local Postgres (simulating sign-out copy-down).
        const tDownload = performance.now();
        const restoredOpen = await openStorage(restoredDir, true);
        const restored = restoredOpen.storage;

        try {
          const restoredManifest = await buildSyncManifest(restored, {
            dataDir: restoredDir,
          });

          const downDiff = diffSyncManifests(
            afterManifest,
            restoredManifest,
            'replace',
          );

          assert.equal(downDiff.threadIds.length, THREAD_COUNT);
          assert.equal(downDiff.blobKeys.length, 3);

          // Fetch threads in batches of 200 IDs.
          for (let i = 0; i < downDiff.threadIds.length; i += 200) {
            const slice = downDiff.threadIds.slice(i, i + 200);
            const res = await fetch(`${base}/api/sync/threads/fetch`, {
              method: 'POST',
              headers: {...auth, 'content-type': 'application/json'},
              body: JSON.stringify({ids: slice}),
            });

            assert.equal(res.status, 200);
            const batch = (await res.json()) as {
              version: 1;
              threads: SyncThreadBatch['threads'];
            };

            await importSyncThreadBatch(restored, {
              version: 1,
              mode: 'replace',
              threads: batch.threads,
            });
          }

          // Both sides now say the same of each thread, without sending any.
          const markIds = downDiff.threadIds.slice(0, 200);
          const marksRes = await fetch(`${base}/api/sync/threads/fetch`, {
            method: 'POST',
            headers: {...auth, 'content-type': 'application/json'},
            body: JSON.stringify({markIds}),
          });

          assert.equal(marksRes.status, 200);
          const {marks} = (await marksRes.json()) as SyncThreadMarks;
          const mine = (await syncThreadMarks(restored, markIds)).marks;
          assert.equal(Object.keys(marks).length, markIds.length);

          for (const id of markIds)
            assert.deepEqual(
              {...marks[id], version: 0},
              {...mine[id], version: 0},
            );

          // Fetch blobs.
          for (const key of downDiff.blobKeys) {
            const res = await fetch(
              `${base}/api/sync/blob?key=${encodeURIComponent(key)}`,
              {headers: auth},
            );

            assert.equal(res.status, 200);
            const bytes = new Uint8Array(await res.arrayBuffer());
            await writeSyncBlob(key, bytes, {dataDir: restoredDir});
          }

          // Fetch meta.
          const downMetaRes = await fetch(`${base}/api/sync/meta`, {
            headers: auth,
          });

          assert.equal(downMetaRes.status, 200);
          const downMeta = (await downMetaRes.json()) as SyncMeta;
          await importSyncMeta(restored, downMeta, 'replace');

          const downloadMs = Math.round(performance.now() - tDownload);

          // Verify counts and binary integrity.
          const restoredManifestAfter = await buildSyncManifest(restored, {
            dataDir: restoredDir,
          });

          assert.equal(
            Object.keys(restoredManifestAfter.threads).length,
            THREAD_COUNT,
          );

          const restoredThreads = await restored.workspace.load('threads');
          assert.equal(restoredThreads.length, THREAD_COUNT);
          assert.equal(
            readFileSync(join(restoredDir, 'threads', 'thread-0000', 'big.bin'))
              .byteLength,
            1_500_000,
          );

          assert.equal(
            Object.keys(await listDataDirBlobManifest(restoredDir)).length,
            3,
          );

          console.log(
            `[sync-scale] ${THREAD_COUNT} threads + 1.5MB blob: seed=${seedMs}ms upload=${uploadMs}ms (${batchCount} batches) download=${downloadMs}ms`,
          );
        } finally {
          await restored.close?.();
        }
      } finally {
        await local.close?.();
      }
    } finally {
      await srv.close();
      rmSync(dir, {recursive: true, force: true});
    }
  },
);

test(
  'GET /api/sync/manifest scales to 3,000 threads, 312,200 events, and 1,200 GCS blobs with 0 blob downloads',
  {skip: !PG_URL},
  async () => {
    const dir = mkdtempSync(join(tmpdir(), 'loop-sync-heavy-'));
    const serverDir = join(dir, 'server');
    const dataSchema = `sync_heavy_${Date.now().toString(36)}`;
    mkdirSync(serverDir, {recursive: true});

    // Local mock GCS JSON API server supporting paginated list with fields=nextPageToken,items(name,size,md5Hash),
    // media uploads, and download counting (we assert 0 downloads during /api/sync/manifest).
    const gcsObjects = new Map<string, Buffer>();
    const PAGE_SIZE = 500;
    const gcsStats = {
      listCalls: 0,
      getCalls: 0,
      putCalls: 0,
      listFields: new Set<string>(),
    };

    const gcsHttp = createServer(async (req, res) => {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');

      if (
        req.method === 'POST' &&
        url.pathname === '/upload/storage/v1/b/test-bucket/o'
      ) {
        const name = url.searchParams.get('name');

        if (!name) {
          res.writeHead(400).end('missing name');

          return;
        }

        const chunks: Buffer[] = [];
        for await (const chunk of req) chunks.push(Buffer.from(chunk));
        gcsObjects.set(name, Buffer.concat(chunks));
        gcsStats.putCalls++;
        res
          .writeHead(200, {'content-type': 'application/json'})
          .end(JSON.stringify({name}));

        return;
      }

      if (
        req.method === 'GET' &&
        url.pathname === '/storage/v1/b/test-bucket/o'
      ) {
        gcsStats.listCalls++;
        const fields = url.searchParams.get('fields') ?? '';
        gcsStats.listFields.add(fields);
        const prefix = url.searchParams.get('prefix') ?? '';
        const offset = Number(url.searchParams.get('pageToken') ?? '0');

        const matching = [...gcsObjects.keys()]
          .filter(k => k.startsWith(prefix))
          .sort();

        const slice = matching.slice(offset, offset + PAGE_SIZE);
        const items = slice.map(name => {
          const buf = gcsObjects.get(name)!;

          return {
            name,
            size: String(buf.byteLength),
            md5Hash: createHash('md5').update(buf).digest('base64'),
          };
        });

        const nextOffset = offset + slice.length;
        const body: Record<string, unknown> = {items};

        if (nextOffset < matching.length) {
          body.nextPageToken = String(nextOffset);
        }

        res
          .writeHead(200, {'content-type': 'application/json'})
          .end(JSON.stringify(body));

        return;
      }

      const objMatch = /^\/storage\/v1\/b\/test-bucket\/o\/(.+)$/.exec(
        url.pathname,
      );

      if (objMatch) {
        const name = decodeURIComponent(objMatch[1]!);

        if (req.method === 'GET' && url.searchParams.get('alt') === 'media') {
          gcsStats.getCalls++;
          const buf = gcsObjects.get(name);

          if (!buf) {
            res.writeHead(404).end();

            return;
          }

          res
            .writeHead(200, {'content-type': 'application/octet-stream'})
            .end(buf);

          return;
        }

        if (req.method === 'DELETE') {
          gcsObjects.delete(name);
          res.writeHead(204).end();

          return;
        }
      }

      res.writeHead(404).end();
    });

    await new Promise<void>(resolve => gcsHttp.listen(0, '127.0.0.1', resolve));
    const gcsPort = (gcsHttp.address() as AddressInfo).port;
    const gcsBlobs = new GcsBlobStore({
      bucket: 'test-bucket',
      apiBaseUrl: `http://127.0.0.1:${gcsPort}`,
      getAccessToken: async () => 'test-token',
    });

    const srv = await createCloudServer(
      {
        databaseUrl: PG_URL!,
        dataSchema,
        publicUrl: 'http://localhost:1',
        dataDir: serverDir,
        secretKey: randomBytes(32).toString('base64'),
      },
      {loadCatalog: false, blobs: gcsBlobs},
    );

    const pool = new SharedPgPool(PG_URL!);

    try {
      await new Promise<void>(resolve =>
        srv.http.listen(0, '127.0.0.1', resolve),
      );

      const port = (srv.http.address() as AddressInfo).port;
      const base = `http://127.0.0.1:${port}`;
      const token = await signInLocal(base, `heavy-${Date.now()}@n8n.io`);
      const auth = {
        authorization: `Bearer ${token}`,
        [API_VERSION_HEADER]: String(HOST_API_VERSION),
      };

      const meRes = await fetch(`${base}/api/me`, {headers: auth});
      assert.equal(meRes.status, 200);
      const {account} = (await meRes.json()) as {account: {id: string}};
      const accountId = account.id;

      // Trigger schema creation & migrations via an initial empty manifest call.
      const initRes = await fetch(`${base}/api/sync/manifest`, {headers: auth});
      assert.equal(initRes.status, 200);

      // 1. Bulk-seed 3,000 threads + 312,200 events for target account + 500 noise threads (25,000 events)
      //    for another tenant directly into Postgres to exercise the real production table layout.
      const tSeed = performance.now();
      const THREAD_COUNT = 3000;

      const expectedEventCount = (i: number): number => {
        if (i < 100) return 0;
        if (i < 300) return 1;
        if (i < 2700) return 80;

        return 400;
      };

      const schemaSql = pool.forSchema(dataSchema);
      await schemaSql.exec(`
        -- Target account: 3,000 thread_logs
        insert into thread_logs (account_id, thread_id, version, journal_version, size)
        select
          '${accountId}',
          't-' || lpad(g::text, 5, '0'),
          1000 + g,
          0,
          1024
        from generate_series(0, ${THREAD_COUNT - 1}) as g;

        -- Target account: 200 threads with 1 event (idx 0)
        insert into thread_events (account_id, thread_id, idx, seq, hash, body)
        select
          '${accountId}',
          't-' || lpad(t::text, 5, '0'),
          0,
          0,
          'h0',
          '{"type":"turn_done"}'::json
        from generate_series(100, 299) as t;

        -- Target account: 2,400 threads with 80 events each (192,000 rows)
        insert into thread_events (account_id, thread_id, idx, seq, hash, body)
        select
          '${accountId}',
          't-' || lpad(t::text, 5, '0'),
          e,
          e,
          'h' || e,
          '{"type":"text_delta","text":"hello"}'::json
        from generate_series(300, 2699) as t
        cross join generate_series(0, 79) as e;

        -- Target account: 300 heavy threads with 400 events each (120,000 rows)
        insert into thread_events (account_id, thread_id, idx, seq, hash, body)
        select
          '${accountId}',
          't-' || lpad(t::text, 5, '0'),
          e,
          e,
          'h' || e,
          '{"type":"tool_result","ok":true}'::json
        from generate_series(2700, 2999) as t
        cross join generate_series(0, 399) as e;

        -- Noise tenant: 500 threads + 25,000 events (must never leak into target manifest)
        insert into thread_logs (account_id, thread_id, version, journal_version, size)
        select
          'noise-tenant',
          'noise-' || g::text,
          500 + g,
          0,
          512
        from generate_series(0, 499) as g;

        insert into thread_events (account_id, thread_id, idx, seq, hash, body)
        select
          'noise-tenant',
          'noise-' || t::text,
          e,
          e,
          'nh' || e,
          '{"type":"turn_done"}'::json
        from generate_series(0, 499) as t
        cross join generate_series(0, 49) as e;

        analyze thread_logs;
        analyze thread_events;
      `);

      // Seed 1,200 blobs under target account prefix (3 GCS pages of 500/500/200) + 300 noise blobs.
      const BLOB_COUNT = 1200;
      const localBlobs: SyncManifest['blobs'] = {};

      for (let i = 0; i < BLOB_COUNT; i++) {
        const key =
          i < 20
            ? `themes/theme-${String(i).padStart(3, '0')}.json`
            : `threads/t-${String(i % THREAD_COUNT).padStart(5, '0')}/att-${String(i).padStart(4, '0')}.bin`;

        const payload = Buffer.from(
          `blob-payload-${i}-${'a'.repeat((i % 7) * 128)}`,
          'utf8',
        );

        gcsObjects.set(`accounts/${accountId}/${key}`, payload);
        localBlobs[key] = {
          size: payload.byteLength,
          sha256: createHash('sha256').update(payload).digest('hex'),
          md5: createHash('md5').update(payload).digest('hex'),
        };
      }

      for (let i = 0; i < 300; i++) {
        gcsObjects.set(
          `accounts/noise-tenant/threads/noise-${i}/secret.bin`,
          Buffer.from(`noise-${i}`),
        );
      }

      const seedMs = Math.round(performance.now() - tSeed);

      // 2. Inspect Postgres query plan for the LATERAL manifestSummary query.
      const accountSql = pool.forAccount(accountId, dataSchema);
      const explainRows = await accountSql.query<{'QUERY PLAN': string}>(
        `explain (analyze, buffers)
         select
           l.thread_id,
           l.version,
           coalesce(e.max_idx + 1, 0) as event_count
         from thread_logs l
         left join lateral (
           select idx as max_idx
           from thread_events
           where account_id = l.account_id
             and thread_id = l.thread_id
           order by idx desc
           limit 1
         ) e on true
         where l.account_id = $1`,
        [accountId],
      );

      // 3. Call GET /api/sync/manifest cold & warm and assert exactness + 0 GCS downloads.
      gcsStats.listCalls = 0;
      gcsStats.getCalls = 0;
      gcsStats.listFields.clear();

      const tCold = performance.now();
      const coldRes = await fetch(`${base}/api/sync/manifest`, {headers: auth});
      assert.equal(coldRes.status, 200);
      const manifest = (await coldRes.json()) as SyncManifest;
      const coldMs = Math.round(performance.now() - tCold);

      const tWarm = performance.now();
      const warmRes = await fetch(`${base}/api/sync/manifest`, {headers: auth});
      assert.equal(warmRes.status, 200);
      await warmRes.json();
      const warmMs = Math.round(performance.now() - tWarm);

      // Verify zero object downloads and exact GCS pagination + fields projection.
      assert.equal(
        gcsStats.getCalls,
        0,
        `expected 0 GCS object downloads during manifest, got ${gcsStats.getCalls}`,
      );

      // 2 manifest calls × (4 single-page prefixes + 3 pages for 1,180 blobs under threads/) = 14 list calls.
      assert.equal(gcsStats.listCalls, 14);
      assert.deepEqual(
        [...gcsStats.listFields],
        ['nextPageToken,items(name,size,md5Hash)'],
      );

      // Verify every single one of the 3,000 threads matches exact version & event count.
      assert.equal(Object.keys(manifest.threads).length, THREAD_COUNT);

      for (let i = 0; i < THREAD_COUNT; i++) {
        const id = `t-${String(i).padStart(5, '0')}`;
        const entry = manifest.threads[id];
        assert.ok(entry, `missing thread ${id}`);
        assert.equal(entry.version, 1000 + i, `wrong version for ${id}`);
        assert.equal(
          entry.events,
          expectedEventCount(i),
          `wrong event count for ${id}`,
        );
      }

      // Verify every single one of the 1,200 blobs matches size & md5 (no noise tenant leakage).
      assert.equal(Object.keys(manifest.blobs).length, BLOB_COUNT);

      for (const [key, expected] of Object.entries(localBlobs)) {
        const remote = manifest.blobs[key];
        assert.ok(remote, `missing blob ${key}`);
        assert.equal(remote.size, expected.size);
        assert.equal(remote.md5, expected.md5);
      }

      // 4. Verify diffSyncManifests matches local (sha256+md5) against remote (md5-only) with 0 diff.
      const localManifest: SyncManifest = {
        version: 1,
        threads: structuredClone(manifest.threads),
        blobs: localBlobs,
        recordCounts: {},
      };

      const zeroDiff = diffSyncManifests(localManifest, manifest, 'merge');
      assert.equal(zeroDiff.threadIds.length, 0);
      assert.equal(zeroDiff.blobKeys.length, 0);

      // 5. Mutate 5 threads via POST /api/sync/threads and 3 blobs via PUT /api/sync/blob,
      //    then verify GET /api/sync/manifest detects exact 5 threads and 3 blobs with 0 GCS downloads.
      const mutatedThreadIds = [
        't-00000',
        't-00150',
        't-00500',
        't-01500',
        't-02999',
      ];

      const batchThreads: SyncThreadBatch['threads'] = {};

      for (const id of mutatedThreadIds) {
        const idx = Number(id.slice(2));
        const nextCount = expectedEventCount(idx) + 2;
        batchThreads[id] = {
          history: [{role: 'user', content: `updated ${id}`}],
          events: Array.from({length: nextCount}, (_, e) => ({
            type: 'turn_done',
            seq: e,
          })) as never[],
        };
      }

      const pushThreadsRes = await fetch(`${base}/api/sync/threads`, {
        method: 'POST',
        headers: {
          ...auth,
          'content-type': 'application/json',
          'content-encoding': 'gzip',
        },
        body: gzipSync(
          Buffer.from(
            JSON.stringify({version: 1, mode: 'merge', threads: batchThreads}),
            'utf8',
          ),
        ),
      });

      assert.equal(pushThreadsRes.status, 200);

      const mutatedBlobKeys = [
        'themes/theme-000.json',
        'threads/t-00500/att-0500.bin',
        'threads/t-01199/att-1199.bin',
      ];

      for (const key of mutatedBlobKeys) {
        const putRes = await fetch(
          `${base}/api/sync/blob?key=${encodeURIComponent(key)}`,
          {
            method: 'PUT',
            headers: {...auth, 'content-type': 'application/octet-stream'},
            body: Buffer.from(`mutated-${key}`, 'utf8'),
          },
        );

        assert.equal(putRes.status, 200);
      }

      const afterRes = await fetch(`${base}/api/sync/manifest`, {
        headers: auth,
      });

      assert.equal(afterRes.status, 200);
      const afterManifest = (await afterRes.json()) as SyncManifest;
      assert.equal(gcsStats.getCalls, 0);

      const delta = diffSyncManifests(afterManifest, localManifest, 'merge');
      assert.deepEqual([...delta.threadIds].sort(), mutatedThreadIds);
      assert.deepEqual([...delta.blobKeys].sort(), mutatedBlobKeys);

      console.log(
        `[sync-heavy] 3,000 threads + 312,200 events (+ 500 noise threads / 25,000 noise events) + 1,200 GCS blobs (3 pages): seed=${seedMs}ms cold=${coldMs}ms warm=${warmMs}ms gcsGets=${gcsStats.getCalls}`,
      );

      console.log(
        `[sync-heavy] EXPLAIN ANALYZE:\n${explainRows.map(r => '  ' + r['QUERY PLAN']).join('\n')}`,
      );
    } finally {
      await pool.close();
      await srv.close();
      await new Promise<void>(resolve => gcsHttp.close(() => resolve()));
      rmSync(dir, {recursive: true, force: true});
    }
  },
);

interface Project {
  id: string;
  sources: {id: string; path: string}[];
  worktrees?: {id: string; repos: {repoRoot: string; path: string}[]}[];
}

const project = (root: string, worktreePath: string) => ({
  id: 'p1',
  name: 'Loop',
  createdAt: 1,
  sources: [{id: 's1', kind: 'folder', name: 'rokura', path: root}],
  worktrees: [
    {
      id: 'w1',
      createdAt: 2,
      repos: [{repoRoot: root, path: worktreePath, branch: 'feat/x'}],
    },
  ],
});

const metaWith = (p: ReturnType<typeof project>, hostId: string) => ({
  version: 1,
  collections: {workspaces: [p]},
  documents: {},
  logs: {},
  mode: 'merge',
  hostId,
});

test(
  '/api/sync/meta sends each computer its own folder and worktree paths',
  {skip: !PG_URL},
  async () => {
    const dir = mkdtempSync(join(tmpdir(), 'loop-sync-paths-'));
    const srv = await createCloudServer(
      {
        databaseUrl: PG_URL ?? '',
        dataSchema: `sync_paths_${Date.now().toString(36)}`,
        publicUrl: 'http://localhost:1',
        dataDir: dir,
        secretKey: randomBytes(32).toString('base64'),
      },
      {loadCatalog: false, blobs: new MemoryBlobStore()},
    );

    try {
      await new Promise<void>(resolve =>
        srv.http.listen(0, '127.0.0.1', resolve),
      );

      const base = `http://127.0.0.1:${(srv.http.address() as AddressInfo).port}`;
      const auth = {
        authorization: `Bearer ${await signInLocal(base, `paths-${Date.now()}@n8n.io`)}`,
        [API_VERSION_HEADER]: String(HOST_API_VERSION),
      };

      const push = async (body: unknown) => {
        const res = await fetch(`${base}/api/sync/meta`, {
          method: 'POST',
          headers: {...auth, 'content-type': 'application/json'},
          body: JSON.stringify(body),
        });

        assert.equal(res.status, 200, await res.clone().text());
      };

      const pull = async (hostId?: string) => {
        const res = await fetch(`${base}/api/sync/meta`, {
          headers: {...auth, ...(hostId && {'x-werk-host-id': hostId})},
        });

        assert.equal(res.status, 200);
        const meta = (await res.json()) as SyncMeta;

        const found = (meta.collections.workspaces as Project[]).find(
          p => p.id === 'p1',
        );

        assert.ok(found);

        return found;
      };

      // Two computers sync the same project from different folders.
      await push(
        metaWith(
          project('/Users/me/rokura', '/Users/me/wt/rokura'),
          'host_mac',
        ),
      );

      await push(
        metaWith(
          project('/home/me/rokura', '/home/me/wt/rokura'),
          'host_linux',
        ),
      );

      const mac = await pull('host_mac');
      assert.equal(mac.sources[0]?.path, '/Users/me/rokura');
      assert.deepEqual(
        {...mac.worktrees?.[0]?.repos[0]},
        {
          repoRoot: '/Users/me/rokura',
          path: '/Users/me/wt/rokura',
          branch: 'feat/x',
        },
      );

      const linux = await pull('host_linux');
      assert.equal(linux.sources[0]?.path, '/home/me/rokura');
      assert.equal(linux.worktrees?.[0]?.repos[0]?.path, '/home/me/wt/rokura');

      // A computer the server has never seen, or an older app without the header, gets no one else's paths.
      const stranger = await pull('host_new');
      assert.equal(stranger.sources[0]?.path, '');
      assert.equal(stranger.worktrees?.[0]?.repos[0]?.path, '');

      const old = await pull();
      assert.notEqual(old.sources[0]?.path, '/Users/me/rokura');
      assert.notEqual(
        old.worktrees?.[0]?.repos[0]?.path,
        '/Users/me/wt/rokura',
      );

      // A Mac whose local paths were blanked by the bad sync pushes blanks; the server keeps its real paths.
      await push(metaWith(project('', ''), 'host_mac'));
      const healed = await pull('host_mac');
      assert.equal(healed.sources[0]?.path, '/Users/me/rokura');
      assert.equal(
        healed.worktrees?.[0]?.repos[0]?.path,
        '/Users/me/wt/rokura',
      );
    } finally {
      await srv.close?.();
      rmSync(dir, {recursive: true, force: true});
    }
  },
);

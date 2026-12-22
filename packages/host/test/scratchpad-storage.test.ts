import assert from 'node:assert/strict';
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';

import {
  MAX_SCRATCHPAD_ENTRY_CONTENT_CHARS,
  MAX_SCRATCHPAD_ENTRY_DATA_CHARS,
  MAX_SCRATCHPAD_READ_LIMIT,
  MAX_SCRATCHPAD_TTL_MS,
} from '@n8n-werk/protocol';

import {copyStorage} from '../src/data/copy-storage.ts';
import {fileStorage} from '../src/data/file-storage.ts';
import {memoryStorage} from '../src/data/memory-storage.ts';
import {openDatabase} from '../src/data/pg/open-storage.ts';
import {importLegacyScratchpadJson} from '../src/data/pg/pg-scratchpad-storage.ts';
import {ScratchpadConflictError} from '../src/data/scratchpad-storage.ts';
import type {Storage} from '../src/data/storage.ts';
import {connectInMemory, createHost} from '../src/index.ts';
import {ScratchpadStore} from '../src/stores/scratchpad-store.ts';
import {testEnv} from './host-env.ts';
import {sharePostgresForFile} from './shared-postgres.ts';

sharePostgresForFile();

interface BackendCase {
  name: string;
  open(): Promise<{storage: Storage; close(): Promise<void>}>;
}

const BACKENDS: BackendCase[] = [
  {
    name: 'memory',
    async open() {
      const storage = memoryStorage();

      return {storage, close: () => storage.close()};
    },
  },
  {
    name: 'files',
    async open() {
      const dir = realpathSync(mkdtempSync(join(tmpdir(), 'loop-sp-files-')));
      const storage = fileStorage(dir);

      return {
        storage,
        close: async () => {
          await storage.close();
          rmSync(dir, {recursive: true, force: true});
        },
      };
    },
  },
  {
    name: 'postgres',
    async open() {
      const dir = realpathSync(mkdtempSync(join(tmpdir(), 'loop-sp-pg-')));
      const storage = await openDatabase(dir);

      return {
        storage,
        close: async () => {
          await storage.close();
          rmSync(dir, {recursive: true, force: true});
        },
      };
    },
  },
];

for (const backend of BACKENDS) {
  test(`scratchpad storage (${backend.name}): pads, atomic upsert, optimistic concurrency, append, filtering, and delete`, async () => {
    const {storage, close} = await backend.open();

    try {
      const sp = storage.scratchpad!;
      const t0 = Date.now() - 60_000;
      assert.deepEqual(await sp.listPads(t0), []);

      await assert.rejects(
        sp.upsertEntry({padId: 'logs', key: 'a', content: 'a\0b'}),
        /NUL/,
      );

      // Upsert auto-creates well-known status-ledger pad with defaults.
      const e1 = await sp.upsertEntry(
        {
          padId: 'status-ledger',
          key: '2026-11-28:eng',
          content: 'Shipped shared scratchpad.',
          data: {
            team: 'eng',
            date: '2026-11-28',
            shipped: ['https://github.com/org/repo/pull/42'],
            at_risk: [],
            blocked_on: ['DB review'],
            decision_needed: 'Ship on Monday?',
          },
          actor: 'Dev',
        },
        t0 + 1000,
      );

      assert.equal(e1.version, 1);
      assert.equal(e1.createdBy, 'Dev');
      assert.equal(e1.updatedBy, 'Dev');
      assert.equal(e1.createdAt, t0 + 1000);
      assert.equal(e1.updatedAt, t0 + 1000);
      assert.equal(e1.expiresAt, t0 + 1000 + MAX_SCRATCHPAD_TTL_MS);

      const pad = await sp.getPad('status-ledger', t0 + 1000);
      assert.ok(pad);
      assert.equal(pad.kind, 'status-ledger');
      assert.equal(pad.title, 'Status Ledger');
      assert.equal(pad.ttlMs, MAX_SCRATCHPAD_TTL_MS);
      assert.equal(pad.entryCount, 1);

      // Optimistic concurrency: stale expectedVersion fails without mutating.
      await assert.rejects(
        () =>
          sp.upsertEntry(
            {
              padId: 'status-ledger',
              key: '2026-11-28:eng',
              content: 'Stale write',
              expectedVersion: 0,
              actor: 'EM',
            },
            t0 + 1500,
          ),
        err =>
          err instanceof ScratchpadConflictError &&
          err.expectedVersion === 0 &&
          err.actualVersion === 1,
      );

      // Matching expectedVersion succeeds and increments version while preserving createdBy/createdAt.
      const e2 = await sp.upsertEntry(
        {
          padId: 'status-ledger',
          key: '2026-11-28:eng',
          content: 'Shipped shared scratchpad + UI.',
          expectedVersion: 1,
          actor: 'EM',
        },
        t0 + 2000,
      );

      assert.equal(e2.version, 2);
      assert.equal(e2.createdBy, 'Dev');
      assert.equal(e2.updatedBy, 'EM');
      assert.equal(e2.createdAt, t0 + 1000);
      assert.equal(e2.updatedAt, t0 + 2000);
      // Preserves existing structured data when `data` is omitted.
      assert.deepEqual(e2.data?.team, 'eng');

      // Concurrent appends at identical timestamp never collide.
      const a1 = await sp.appendEntry(
        {
          padId: 'trace-audit',
          keyPrefix: '2026-11-28',
          content: 'Inquisitor pass: 0 critical issues.',
          data: {auditor: 'Inquisitor', issues: 0},
          actor: 'Inquisitor',
        },
        t0 + 3000,
      );

      const a2 = await sp.appendEntry(
        {
          padId: 'trace-audit',
          keyPrefix: '2026-11-28',
          content: 'Recursive pass: verified tool latencies.',
          data: {auditor: 'Recursive', p95Ms: 120},
          actor: 'Recursive',
        },
        t0 + 3000,
      );

      assert.notEqual(a1.key, a2.key);
      assert.equal(a1.version, 1);
      assert.equal(a2.version, 1);

      // List pads sorted by updatedAt desc.
      const pads = await sp.listPads(t0 + 3000);
      assert.equal(pads.length, 2);
      assert.equal(pads[0]!.id, 'trace-audit');
      assert.equal(pads[0]!.entryCount, 2);
      assert.equal(pads[1]!.id, 'status-ledger');
      assert.equal(pads[1]!.entryCount, 1);

      // Filtering: prefix, since, search (content + JSON data), limit.
      const allAudits = await sp.readEntries(
        {
          padId: 'trace-audit',
          prefix: '2026-11-28:',
        },
        t0 + 3000,
      );

      assert.equal(allAudits.length, 2);

      const searched = await sp.readEntries(
        {
          padId: 'trace-audit',
          search: 'p95Ms',
        },
        t0 + 3000,
      );

      assert.equal(searched.length, 1);
      assert.equal(searched[0]!.updatedBy, 'Recursive');

      const limited = await sp.readEntries(
        {
          padId: 'trace-audit',
          limit: 1,
        },
        t0 + 3000,
      );

      assert.equal(limited.length, 1);

      const sinceFuture = await sp.readEntries(
        {
          padId: 'trace-audit',
          since: t0 + 9999,
        },
        t0 + 3000,
      );

      assert.equal(sinceFuture.length, 0);

      // Delete entry by id and by key.
      assert.equal(await sp.deleteEntry('trace-audit', a1.id), true);
      assert.equal(await sp.deleteEntry('trace-audit', a1.id), false);
      assert.equal(
        (await sp.readEntries({padId: 'trace-audit'}, t0 + 3000)).length,
        1,
      );

      // Cascade delete pad.
      assert.equal(await sp.deletePad('trace-audit'), true);
      assert.equal(await sp.deletePad('trace-audit'), false);
      assert.equal(await sp.getPad('trace-audit', t0 + 3000), null);
      assert.deepEqual(
        await sp.readEntries({padId: 'trace-audit'}, t0 + 3000),
        [],
      );
    } finally {
      await close();
    }
  });

  test(`scratchpad storage (${backend.name}): custom pad TTL, entry TTL override, expiry filtering, and pruning`, async () => {
    const {storage, close} = await backend.open();

    try {
      const sp = storage.scratchpad!;
      const t0 = 1_700_000_000_000;
      const oneHour = 60 * 60 * 1000;
      const twoHours = 2 * oneHour;

      // Reject invalid TTLs (> 7d or <= 0)
      await assert.rejects(() => sp.upsertPad({id: 'bad-ttl', ttlMs: 0}, t0));
      await assert.rejects(() =>
        sp.upsertPad({id: 'bad-ttl', ttlMs: MAX_SCRATCHPAD_TTL_MS + 1}, t0),
      );

      // Reject oversized entry payloads (> 16,000 chars)
      await assert.rejects(() =>
        sp.upsertEntry(
          {
            padId: 'status-ledger',
            key: 'too-big',
            content: 'x'.repeat(MAX_SCRATCHPAD_ENTRY_CONTENT_CHARS + 1),
          },
          t0,
        ),
      );

      await assert.rejects(() =>
        sp.upsertEntry(
          {
            padId: 'status-ledger',
            key: 'too-big-data',
            data: {blob: 'y'.repeat(MAX_SCRATCHPAD_ENTRY_DATA_CHARS)},
          },
          t0,
        ),
      );

      // Create pad with 1h TTL
      const pad = await sp.upsertPad({id: 'ephemeral', ttlMs: oneHour}, t0);
      assert.equal(pad.ttlMs, oneHour);

      // Entry inherits pad's 1h TTL
      const inherited = await sp.upsertEntry(
        {padId: 'ephemeral', key: 'k-inherited', content: 'short'},
        t0,
      );

      assert.equal(inherited.expiresAt, t0 + oneHour);

      // Entry with explicit 2h override
      const overridden = await sp.upsertEntry(
        {
          padId: 'ephemeral',
          key: 'k-override',
          content: 'longer',
          ttlMs: twoHours,
        },
        t0,
      );

      assert.equal(overridden.expiresAt, t0 + twoHours);

      // Before 1h: both visible
      assert.equal(
        (await sp.readEntries({padId: 'ephemeral'}, t0 + oneHour - 1)).length,
        2,
      );

      assert.equal(
        (await sp.getPad('ephemeral', t0 + oneHour - 1))?.entryCount,
        2,
      );

      // At 1h: inherited entry is expired and never returned, override still lives
      const atOneHour = await sp.readEntries(
        {padId: 'ephemeral'},
        t0 + oneHour,
      );

      assert.equal(atOneHour.length, 1);
      assert.equal(atOneHour[0]!.key, 'k-override');
      assert.equal((await sp.getPad('ephemeral', t0 + oneHour))?.entryCount, 1);

      // Writing expired key with expectedVersion=0 succeeds fresh at v1
      const recreated = await sp.upsertEntry(
        {
          padId: 'ephemeral',
          key: 'k-inherited',
          content: 'fresh',
          expectedVersion: 0,
        },
        t0 + oneHour + 1000,
      );

      assert.equal(recreated.version, 1);
      assert.equal(recreated.expiresAt, t0 + oneHour + 1000 + oneHour);

      // Explicit pruneExpired removes all entries past their expiresAt
      const pruned = await sp.pruneExpired(t0 + 3 * oneHour);
      assert.equal(pruned, 2);
      assert.equal(
        (await sp.readEntries({padId: 'ephemeral'}, t0 + 3 * oneHour)).length,
        0,
      );

      assert.equal(
        (await sp.getPad('ephemeral', t0 + 3 * oneHour))?.entryCount,
        0,
      );
    } finally {
      await close();
    }
  });
}

test('Postgres serializes concurrent writes and applies filters before the read limit', async () => {
  const {storage, close} = await BACKENDS.find(
    b => b.name === 'postgres',
  )!.open();

  const sp = storage.scratchpad!;
  const padId = 'concurrent';

  try {
    for (const expectedVersion of [0, 1]) {
      const results = await Promise.allSettled(
        ['first', 'second'].map(content =>
          sp.upsertEntry({padId, key: 'shared', expectedVersion, content}),
        ),
      );

      assert.equal(results.filter(r => r.status === 'fulfilled').length, 1);
      const failure = results.find(r => r.status === 'rejected');
      assert.ok(failure?.reason instanceof ScratchpadConflictError);
      assert.equal(failure.reason.actualVersion, expectedVersion + 1);
    }

    const [entry] = await sp.readEntries({padId});
    assert.equal(entry!.version, 2);
    const entries = Array.from(
      {length: MAX_SCRATCHPAD_READ_LIMIT + 1},
      (_, i) => ({
        ...entry!,
        id: `id-${i}`,
        key: `key-${i}`,
        content: i === 0 ? '100%_exact' : 'newer',
        updatedAt: entry!.updatedAt + i,
      }),
    );

    await sp.restore({pads: await sp.listPads(), entries});
    assert.equal(
      (await sp.readEntries({padId})).length,
      MAX_SCRATCHPAD_READ_LIMIT,
    );

    const matches = await sp.readEntries({padId, search: '%_EXACT', limit: 1});
    assert.deepEqual(
      matches.map(e => e.key),
      ['key-0'],
    );
  } finally {
    await close();
  }
});

test('copyStorage roundtrips scratchpad pads and entries between files and Postgres', async () => {
  const dirA = realpathSync(mkdtempSync(join(tmpdir(), 'loop-sp-copy-a-')));
  const dirB = realpathSync(mkdtempSync(join(tmpdir(), 'loop-sp-copy-b-')));
  const pgDir = realpathSync(mkdtempSync(join(tmpdir(), 'loop-sp-copy-pg-')));
  const filesA = fileStorage(dirA);
  const pg = await openDatabase(pgDir);
  const filesB = fileStorage(dirB);

  try {
    const now = Date.now() - 10_000;
    const oneDay = 24 * 60 * 60 * 1000;
    await filesA.scratchpad!.upsertPad(
      {id: 'status-ledger', ttlMs: oneDay},
      now,
    );

    await filesA.scratchpad!.upsertEntry(
      {
        padId: 'status-ledger',
        key: '2026-11-28:platform',
        content: 'All green',
        data: {team: 'platform', shipped: ['PR #9']},
        actor: 'Director',
      },
      now,
    );

    await copyStorage(filesA, pg);
    const pgPad = await pg.scratchpad.getPad('status-ledger');
    assert.equal(pgPad?.ttlMs, oneDay);
    const inPg = await pg.scratchpad.readEntries({padId: 'status-ledger'});
    assert.equal(inPg.length, 1);
    assert.equal(inPg[0]!.key, '2026-11-28:platform');
    assert.equal(inPg[0]!.updatedBy, 'Director');
    assert.equal(inPg[0]!.expiresAt, now + oneDay);

    await copyStorage(pg, filesB);
    const filesBPad = await filesB.scratchpad!.getPad('status-ledger');
    assert.equal(filesBPad?.ttlMs, oneDay);
    const inFilesB = await filesB.scratchpad!.readEntries({
      padId: 'status-ledger',
    });

    assert.equal(inFilesB.length, 1);
    assert.deepEqual(inFilesB[0]!.data, {
      team: 'platform',
      shipped: ['PR #9'],
    });

    assert.equal(inFilesB[0]!.expiresAt, now + oneDay);
    await pg.scratchpad.deletePad('status-ledger');
    await copyStorage(pg, filesB);
    assert.deepEqual(await filesB.scratchpad!.listPads(), []);
  } finally {
    await pg.close();
    await filesA.close();
    await filesB.close();
    rmSync(dirA, {recursive: true, force: true});
    rmSync(dirB, {recursive: true, force: true});
    rmSync(pgDir, {recursive: true, force: true});
  }
});

test('openDatabase imports legacy scratchpad.json once into Postgres without duplicates', async () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'loop-sp-legacy-')));

  try {
    const now = Date.now() - 5_000;
    const legacyFile = join(dir, 'scratchpad.json');
    const legacyPayload = {
      v: 1,
      pads: [
        {
          id: 'status-ledger',
          title: 'Status Ledger',
          description: 'Daily updates',
          kind: 'status-ledger',
          createdAt: now - 10_000,
          updatedAt: now,
          // Omit ttlMs to test default 7d backfill
        },
      ],
      entries: [
        {
          id: 'sp_legacy_1',
          padId: 'status-ledger',
          key: '2026-12-15:eng',
          content: 'Legacy\0entry content',
          data: {team: 'eng', shipped: ['port']},
          version: 2,
          createdBy: 'Dev',
          updatedBy: 'EM',
          createdAt: now - 10_000,
          updatedAt: now,
          // Omit expiresAt to test default backfill
        },
        {
          // Orphan entry whose padId is missing from `pads`
          id: 'sp_legacy_orphan',
          padId: 'trace-audit',
          key: '2026-12-15:audit',
          content: 'Audit clean',
          data: null,
          version: 1,
          createdBy: 'Inquisitor',
          updatedBy: 'Inquisitor',
          createdAt: now,
          updatedAt: now,
          expiresAt: now + MAX_SCRATCHPAD_TTL_MS,
        },
      ],
    };

    writeFileSync(legacyFile, `${JSON.stringify(legacyPayload, null, 2)}\n`);

    // 1. First open imports legacy scratchpad.json into Postgres.
    const db1 = await openDatabase(dir);

    try {
      const pads = await db1.scratchpad.listPads();
      assert.equal(pads.length, 2);

      const ledger = await db1.scratchpad.getPad('status-ledger');
      assert.ok(ledger);
      assert.equal(ledger.ttlMs, MAX_SCRATCHPAD_TTL_MS);
      assert.equal(ledger.entryCount, 1);

      const entries = await db1.scratchpad.readEntries({
        padId: 'status-ledger',
      });

      assert.equal(entries.length, 1);
      assert.equal(entries[0]!.id, 'sp_legacy_1');
      assert.equal(entries[0]!.content, 'Legacy�entry content');
      assert.equal(entries[0]!.version, 2);
      assert.equal(entries[0]!.expiresAt, now + MAX_SCRATCHPAD_TTL_MS);
      assert.deepEqual(entries[0]!.data, {team: 'eng', shipped: ['port']});

      const auditEntries = await db1.scratchpad.readEntries({
        padId: 'trace-audit',
      });

      assert.equal(auditEntries.length, 1);
      assert.equal(auditEntries[0]!.id, 'sp_legacy_orphan');

      // Legacy file is preserved untouched on disk.
      assert.equal(existsSync(legacyFile), true);
      assert.ok(readFileSync(legacyFile, 'utf8').includes('sp_legacy_1'));

      // Re-running import explicitly is a no-op.
      const secondRun = await importLegacyScratchpadJson(
        fileStorage(dir).documents,
        db1.sql,
        db1.accountId,
      );

      assert.equal(secondRun, null);

      // Delete all pads and reopen: import marker prevents resurrecting deleted pads.
      await db1.scratchpad.deletePad('status-ledger');
      await db1.scratchpad.deletePad('trace-audit');
    } finally {
      await db1.close();
    }

    // 2. Reopening does not re-import after the one-time marker is recorded.
    const db2 = await openDatabase(dir);

    try {
      assert.deepEqual(await db2.scratchpad.listPads(), []);
    } finally {
      await db2.close();
    }
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
});

test('ScratchpadStore prunes expired entries on start and notifies listeners', async () => {
  const storage = memoryStorage();
  const changed: Array<string | undefined> = [];
  const store = new ScratchpadStore(storage.scratchpad!, padId =>
    changed.push(padId),
  );

  // Seed an already-expired entry in the past.
  const past = Date.now() - 2 * 60 * 60 * 1000;
  await storage.scratchpad!.upsertEntry(
    {
      padId: 'ephemeral',
      key: 'stale',
      content: 'gone',
      ttlMs: 60 * 60 * 1000,
    },
    past,
  );

  store.start(60 * 60 * 1000);

  try {
    // Wait a microtask/tick for the async start() prune to settle.
    await new Promise(resolve => setTimeout(resolve, 20));
    assert.equal((await store.readEntries({padId: 'ephemeral'})).length, 0);
    assert.equal(changed.length, 1);
  } finally {
    store.stop();
  }
});

test('host RPC scratchpad handlers persist data and push scratchpadChanged events', async () => {
  const dataDir = realpathSync(mkdtempSync(join(tmpdir(), 'loop-sp-host-')));
  const storage = await openDatabase(dataDir);
  const host = await createHost({
    env: testEnv(dataDir),
    loadCatalog: false,
    storage,
  });

  try {
    const pushed: {padId?: string}[] = [];
    host.events.subscribe((name, payload) => {
      if (name === 'scratchpadChanged') {
        pushed.push(payload as {padId?: string});
      }
    });

    const client = connectInMemory(
      host.dispatcher(() => ({}) as never),
      host.events,
    );

    const pad = await client.invoke('upsertScratchpadPad', {
      id: 'release-notes',
      title: 'Release Notes',
      description: 'Shared release checklist',
    });

    assert.equal(pad.id, 'release-notes');

    const entry = await client.invoke('upsertScratchpadEntry', {
      padId: 'release-notes',
      key: 'v1.0',
      content: 'Ready to ship.',
      data: {approved: true},
    });

    assert.equal(entry.version, 1);
    assert.equal(entry.updatedBy, 'user');

    const entries = await client.invoke('readScratchpadEntries', {
      padId: 'release-notes',
    });

    assert.equal(entries.length, 1);
    assert.equal(entries[0]!.content, 'Ready to ship.');

    const deleted = await client.invoke(
      'deleteScratchpadEntry',
      'release-notes',
      'v1.0',
    );

    assert.equal(deleted, true);

    assert.equal(pushed.length, 3);
    assert.deepEqual(
      pushed.map(p => p.padId),
      ['release-notes', 'release-notes', 'release-notes'],
    );
  } finally {
    await host.dispose();
    rmSync(dataDir, {recursive: true, force: true});
  }
});

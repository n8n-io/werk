import assert from 'node:assert/strict';
import {mkdtempSync, rmSync, utimesSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {afterEach, describe, test} from 'node:test';

import {DataStore} from '../src/data/data-store.ts';
import {fileStorage} from '../src/data/file-storage.ts';
import {memoryStorage} from '../src/data/memory-storage.ts';
import {openLocalPostgres} from '../src/data/pg/local-pg.ts';
import {migrate} from '../src/data/pg/migrations.ts';
import {pgStorage} from '../src/data/pg/pg-storage.ts';
import {ServerSql} from '../src/data/pg/server-sql.ts';
import type {Storage} from '../src/data/storage.ts';
import {sharePostgresForFile} from './shared-postgres.ts';

sharePostgresForFile();

const cleanups: (() => Promise<void>)[] = [];

afterEach(async () => {
  while (cleanups.length > 0) {
    await cleanups.pop()!();
  }
});

test('file document replacements with the same size and mtime have distinct versions', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'loop-document-'));
  t.after(() => rmSync(dir, {recursive: true, force: true}));
  const docs = fileStorage(dir).documents;
  const path = join(dir, 'doc');
  const time = new Date('2026-01-01T00:00:00Z');
  await docs.write('doc', 'a');
  utimesSync(path, time, time);
  const first = await docs.version('doc');
  await docs.write('doc', 'b');
  utimesSync(path, time, time);
  const second = await docs.version('doc');
  assert.notEqual(second, first);
  assert.equal(await fileStorage(dir).documents.version('doc'), second);
});

/**
 * What every backend must do, run against each: files (what the app has always kept), memory (the reference) and
 * Postgres. `reopen` gives the same data as a fresh start would see it.
 */
interface Backend {
  name: string;
  open(): Promise<{storage: Storage; reopen(): Storage}>;
}

const backends: Backend[] = [
  {
    name: 'files',
    async open() {
      const dir = mkdtempSync(join(tmpdir(), 'loop-contract-'));

      return {storage: fileStorage(dir), reopen: () => fileStorage(dir)};
    },
  },
  {
    name: 'memory',
    async open() {
      const storage = memoryStorage();

      return {storage, reopen: () => storage};
    },
  },
  {
    name: 'postgres',
    async open() {
      const sql = await openLocalPostgres();
      cleanups.push(() => sql.close());
      await migrate(sql);

      // A fresh start has none of the last one's caches; the rows are all it gets.
      return {storage: pgStorage(sql), reopen: () => pgStorage(sql)};
    },
  },
  // A real Postgres server, as the cloud host runs on: set LOOP_TEST_PG_URL (CI starts one in a container).
  ...(process.env.LOOP_TEST_PG_URL
    ? [
        {
          name: 'postgres server',
          async open() {
            const schema = `t_${process.pid}_${Math.random().toString(36).slice(2, 8)}`;
            const sql = new ServerSql(process.env.LOOP_TEST_PG_URL!, schema);
            cleanups.push(() => sql.close());
            await migrate(sql);

            return {storage: pgStorage(sql), reopen: () => pgStorage(sql)};
          },
        },
      ]
    : []),
];

const project = (id: string, name = id) => ({
  id,
  name,
  sources: [],
  createdAt: 1,
  rev: 1,
  savedAt: 1,
  accountId: 'local',
});

const thread = (id: string, workspaceId: string) => ({
  id,
  workspaceId,
  title: id,
  createdAt: 1,
  updatedAt: 1,
  rev: 1,
  savedAt: 1,
  accountId: 'local',
});

const ids = (rows: unknown[]) => rows.map(r => (r as {id: string}).id);

for (const backend of backends)
  describe(`storage contract: ${backend.name}`, () => {
    test('records: put, replace, delete and order survive a fresh start', async () => {
      const {storage, reopen} = await backend.open();
      assert.deepEqual(await storage.workspace.load('projects'), []);

      await storage.workspace.write({
        projects: {put: [project('a'), project('b'), project('c')], delete: []},
        threads: {put: [thread('t1', 'a')], delete: []},
      });

      await storage.workspace.write({
        projects: {
          put: [project('b', 'renamed')],
          delete: ['a'],
          order: ['c', 'b'],
        },
      });

      const again = reopen().workspace;
      assert.deepEqual(ids(await again.load('projects')), ['c', 'b']);
      const b = (await again.load('projects'))[1] as ReturnType<typeof project>;
      assert.equal(b.name, 'renamed');
      assert.equal(b.rev, 1, 'meta is kept as given');
      assert.equal(b.accountId, 'local');
      assert.deepEqual(ids(await again.load('threads')), ['t1']);
    });

    test('records: new rows go last without an order, and what was loaded is a copy', async () => {
      const {storage} = await backend.open();
      await storage.workspace.write({
        projects: {put: [project('a'), project('b')], delete: []},
      });

      await storage.workspace.write({
        projects: {put: [project('c')], delete: []},
      });

      assert.deepEqual(ids(await storage.workspace.load('projects')), [
        'a',
        'b',
        'c',
      ]);

      const loaded = (await storage.workspace.load('projects')) as {
        name: string;
      }[];

      loaded[0]!.name = 'changed by a caller';
      assert.equal(
        ((await storage.workspace.load('projects'))[0] as {name: string}).name,
        'a',
      );
    });

    test('records: a data store on the backend gives revisions and saves only what changed', async () => {
      const {storage, reopen} = await backend.open();
      const store = await DataStore.open(storage.workspace, [
        {kind: 'projects', scope: 'account'},
      ]);

      const rows = store.records<{id: string; name: string; rev?: number}>(
        'projects',
      );

      rows.push({id: 'x', name: 'Digest'});
      assert.equal(store.commit().length, 1);
      assert.equal(store.commit().length, 0, 'nothing changed');
      rows[0]!.name = 'Daily digest';
      assert.deepEqual(
        store.commit().map(c => c.rev),
        [2],
      );

      await store.flush();

      const loaded = (await reopen().workspace.load('projects')) as {
        name: string;
        rev: number;
      }[];

      assert.equal(loaded[0]!.name, 'Daily digest');
      assert.equal(loaded[0]!.rev, 2);
    });

    test('documents: read, write, version, and setting aside', async () => {
      const {storage, reopen} = await backend.open();
      const docs = storage.documents;
      assert.equal(await docs.read('memory/memory.json'), undefined);
      assert.equal(await docs.version('memory/memory.json'), 0);

      await docs.write('memory/memory.json', '{"a":1}');
      const v1 = await docs.version('memory/memory.json');
      assert.notEqual(v1, 0);
      await docs.write('memory/memory.json', '{"a":2}');
      assert.notEqual(await docs.version('memory/memory.json'), v1);
      assert.equal(
        await reopen().documents.read('memory/memory.json'),
        '{"a":2}',
      );

      await docs.setAside('memory/memory.json', 'test');
      assert.equal(await docs.read('memory/memory.json'), undefined);
    });

    test('logs: append in order, replace, and list streams by prefix', async () => {
      const {storage, reopen} = await backend.open();
      const logs = storage.logs;
      assert.deepEqual(await logs.read('usage/2026-11.jsonl'), []);

      await logs.append('usage/2026-11.jsonl', [{n: 1}, {n: 2}]);
      await logs.append('usage/2026-11.jsonl', [{n: 3}]);
      await logs.append('usage/2026-10.jsonl', [{n: 0}]);
      await logs.append('memory/history.jsonl', [{n: 9}]);
      assert.deepEqual(await reopen().logs.read('usage/2026-11.jsonl'), [
        {n: 1},
        {n: 2},
        {n: 3},
      ]);

      assert.deepEqual(await logs.streams('usage/'), [
        'usage/2026-10.jsonl',
        'usage/2026-11.jsonl',
      ]);

      await logs.replace('usage/2026-11.jsonl', [{n: 3}]);
      assert.deepEqual(await reopen().logs.read('usage/2026-11.jsonl'), [
        {n: 3},
      ]);
    });

    test('thread log: conversation, journal, versions and removal', async () => {
      const {storage, reopen} = await backend.open();
      const log = storage.threadLog;
      assert.deepEqual(await log.read('t'), {history: [], events: []});
      assert.equal(await log.version('t'), 0);

      await log.write('t', {history: [], events: [{type: 'x'} as never]});
      const v = await log.version('t');
      const ev = await log.eventsVersion('t');
      await log.appendJournal('t', {seq: 1} as never);
      assert.notEqual(
        await log.eventsVersion('t'),
        ev,
        'a journal entry changes the events version',
      );

      assert.equal((await reopen().threadLog.journal('t')).length, 1);
      assert.ok((await log.size('t')) > 0);

      await log.clearJournal('t');
      assert.deepEqual(await log.journal('t'), []);
      assert.equal(await log.version('t'), v);
      assert.equal((await reopen().threadLog.read('t')).events.length, 1);

      await log.remove('t');
      assert.equal((await reopen().threadLog.read('t')).events.length, 0);
    });

    test('thread log: a longer conversation, changed at the end or in the middle, reads back as written', async () => {
      const {storage, reopen} = await backend.open();
      const log = storage.threadLog;
      const events = (n: number, tag = '') =>
        Array.from({length: n}, (_, i) => ({
          type: 'turn.started',
          seq: i + 1,
          tag: `${tag}${i}`,
        })) as never[];

      await log.write('t', {history: [], events: events(50)});
      await log.write('t', {history: [], events: events(60)});
      assert.equal((await reopen().threadLog.read('t')).events.length, 60);

      const changed = events(40, 'x');
      await log.write('t', {history: [], events: changed});
      assert.deepEqual((await reopen().threadLog.read('t')).events, changed);
    });

    test('thread log: each read is its own copy; changing it changes nothing kept', async () => {
      const {storage} = await backend.open();
      const log = storage.threadLog;
      const saved = {
        history: [{role: 'user', content: 'hi'}] as never[],
        events: [{type: 'turn.started', seq: 1}] as never[],
      };

      await log.write('t', saved);

      const first = await log.read('t');
      first.events.push({type: 'x'} as never);
      (first.events[0] as {seq: number}).seq = 99;
      first.history.length = 0;

      assert.deepEqual(await log.read('t'), saved);
    });
  });

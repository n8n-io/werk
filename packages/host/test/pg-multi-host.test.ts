import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {describe, it} from 'node:test';

import {DataStore, type CollectionSpec} from '../src/data/data-store';
import {BindingBackend} from '../src/data/host-bindings';
import {openLocalPostgres} from '../src/data/pg/local-pg';
import {migrate} from '../src/data/pg/migrations';
import {pgStorage} from '../src/data/pg/pg-storage';
import {ServerSql, SharedPgPool} from '../src/data/pg/server-sql';
import type {Sql} from '../src/data/pg/sql';
import {RevConflict} from '../src/data/record';
import {sharePostgresForFile} from './shared-postgres';

sharePostgresForFile();

const SPECS: readonly CollectionSpec[] = [
  {kind: 'projects', scope: 'account', ordered: true},
  {kind: 'threads', scope: 'account'},
  {kind: 'selection', scope: 'host'},
];

interface Item {
  id: string;
  title: string;
  rev?: number;
}

/**
 * Multi-host Postgres tests: two independent DataStore / PgThreadLog instances sharing one database, exercising
 * `ensureFresh`, optimistic concurrency (`commitStrict` / `RevConflict`), expiring thread leases, monotonic
 * change-feed epochs, and non-blocking concurrent async queries.
 */
function suite(
  label: string,
  openSql: () => Promise<{sql: Sql; close: () => Promise<void>}>,
): void {
  describe(`pg multi-host (${label})`, () => {
    it('ensureFresh picks up another host’s writes cheaply and stays quiet when nothing changed', async () => {
      const {sql, close} = await openSql();

      try {
        await migrate(sql);
        const s1 = pgStorage(sql);
        const s2 = pgStorage(sql);
        const hostA = await DataStore.open(s1.workspace, SPECS);
        const hostB = await DataStore.open(s2.workspace, SPECS);

        // No-op when nothing changed.
        assert.deepEqual(await hostB.ensureFresh(), []);

        // Host A creates a thread.
        hostA.records<Item>('threads').push({id: 't1', title: 'from A'});
        hostA.commit();
        await hostA.flush();

        // Host B sees it via ensureFresh.
        const changes = await hostB.ensureFresh();
        assert.equal(changes.length, 1);
        assert.equal(changes[0]!.id, 't1');
        assert.equal(hostB.records<Item>('threads')[0]?.title, 'from A');

        // Second ensureFresh is a no-op again.
        assert.deepEqual(await hostB.ensureFresh(), []);
      } finally {
        await close();
      }
    });

    it('commitStrict rejects with RevConflict when another host wrote a newer revision first', async () => {
      const {sql, close} = await openSql();

      try {
        await migrate(sql);
        const s1 = pgStorage(sql);
        const s2 = pgStorage(sql);
        const hostA = await DataStore.open(s1.workspace, SPECS);
        hostA.records<Item>('threads').push({id: 't1', title: 'v1'});
        await hostA.commitStrict();

        const hostB = await DataStore.open(s2.workspace, SPECS);
        assert.equal(hostB.records<Item>('threads')[0]?.rev, 1);

        // Host A updates t1 -> rev 2.
        hostA.records<Item>('threads')[0]!.title = 'v2 from A';
        await hostA.commitStrict();

        // Host B still has rev 1 and tries a strict write -> RevConflict, and reloads v2 from A.
        hostB.records<Item>('threads')[0]!.title = 'stale from B';
        await assert.rejects(() => hostB.commitStrict(), RevConflict);
        assert.equal(hostB.records<Item>('threads')[0]?.title, 'v2 from A');
        assert.equal(hostB.records<Item>('threads')[0]?.rev, 2);

        // Retrying after reload succeeds -> rev 3.
        hostB.records<Item>('threads')[0]!.title = 'v3 from B';
        await hostB.commitStrict();
        assert.equal(hostB.records<Item>('threads')[0]?.rev, 3);
      } finally {
        await close();
      }
    });

    it('isolates per-device selection across hosts via BindingBackend', async () => {
      const {sql, close} = await openSql();

      try {
        await migrate(sql);
        const s = pgStorage(sql);
        const hostA = await DataStore.open(
          new BindingBackend(s.workspace, 'host-a'),
          SPECS,
        );

        const hostB = await DataStore.open(
          new BindingBackend(s.workspace, 'host-b'),
          SPECS,
        );

        hostA.records<{id: string; activeThreadId: string}>('selection').push({
          id: 'selection',
          activeThreadId: 't-a',
        });

        hostA.commit();
        await hostA.flush();

        hostB.records<{id: string; activeThreadId: string}>('selection').push({
          id: 'selection',
          activeThreadId: 't-b',
        });

        hostB.commit();
        await hostB.flush();

        const hostAReloaded = await DataStore.open(
          new BindingBackend(s.workspace, 'host-a'),
          SPECS,
        );

        const hostBReloaded = await DataStore.open(
          new BindingBackend(s.workspace, 'host-b'),
          SPECS,
        );

        assert.equal(
          hostAReloaded.records<{id: string; activeThreadId: string}>(
            'selection',
          )[0]?.activeThreadId,
          't-a',
        );

        assert.equal(
          hostBReloaded.records<{id: string; activeThreadId: string}>(
            'selection',
          )[0]?.activeThreadId,
          't-b',
        );
      } finally {
        await close();
      }
    });

    it('issues distinct monotonic change-feed epochs from the database sequence', async () => {
      const {sql, close} = await openSql();

      try {
        await migrate(sql);
        const s = pgStorage(sql);
        const a = await DataStore.open(s.workspace, SPECS);
        const b = await DataStore.open(s.workspace, SPECS);
        assert.notEqual(a.epoch, b.epoch);
        assert.ok(Number(b.epoch) > Number(a.epoch));
      } finally {
        await close();
      }
    });

    it('enforces expiring thread leases and allows takeover after expiry or release', async () => {
      const {sql, close} = await openSql();

      try {
        await migrate(sql);
        const logA = pgStorage(sql).threadLog;
        const logB = pgStorage(sql).threadLog;
        const t0 = 1_700_000_000_000;

        // Host A acquires lease for 30s.
        assert.equal(await logA.acquireLease('t1', 'host-a', 30_000, t0), true);
        assert.equal(await logB.leaseOwner('t1', t0 + 1_000), 'host-a');

        // Host B cannot steal an unexpired lease.
        assert.equal(
          await logB.acquireLease('t1', 'host-b', 30_000, t0 + 10_000),
          false,
        );

        // Host A can renew its own lease.
        assert.equal(
          await logA.acquireLease('t1', 'host-a', 30_000, t0 + 15_000),
          true,
        );

        // Once expired, Host B takes over cleanly.
        assert.equal(
          await logB.acquireLease('t1', 'host-b', 30_000, t0 + 50_000),
          true,
        );

        assert.equal(await logA.leaseOwner('t1', t0 + 50_001), 'host-b');

        // Host A releasing doesn't touch Host B's lease.
        await logA.releaseLease('t1', 'host-a');
        assert.equal(await logB.leaseOwner('t1', t0 + 50_002), 'host-b');

        // Host B releasing clears it immediately.
        await logB.releaseLease('t1', 'host-b');
        assert.equal(await logB.leaseOwner('t1', t0 + 50_003), null);
      } finally {
        await close();
      }
    });

    it('sharedWriter sees another instance’s document and thread writes without stale cache hits', async () => {
      const {sql, close} = await openSql();

      try {
        await migrate(sql);
        const a = pgStorage(sql, {sharedWriter: true});
        const b = pgStorage(sql, {sharedWriter: true});

        await a.documents.write('settings.json', '{"v":1}');
        assert.equal(await a.documents.read('settings.json'), '{"v":1}');
        assert.equal(await b.documents.read('settings.json'), '{"v":1}');

        // Instance B updates the document; Instance A must see it immediately.
        await b.documents.write('settings.json', '{"v":2}');
        assert.equal(await a.documents.read('settings.json'), '{"v":2}');

        // Instance A caches a thread, then Instance B writes a newer turn.
        await a.threadLog.write('t-shared', {
          history: [{role: 'user', content: 'turn 1'}],
          events: [],
        });

        assert.equal((await a.threadLog.read('t-shared'))?.history.length, 1);

        await b.threadLog.write('t-shared', {
          history: [
            {role: 'user', content: 'turn 1'},
            {role: 'assistant', content: 'turn 2'},
          ],
          events: [],
        });

        assert.equal((await a.threadLog.read('t-shared'))?.history.length, 2);
      } finally {
        await close();
      }
    });

    it('reclaims owner leases with releaseOwnerLeases and reports deferredRecovery + leaseInfo in Postgres', async () => {
      const {sql, close} = await openSql();

      try {
        await migrate(sql);
        const a = pgStorage(sql);

        await a.threadLog.appendJournal('t-recover', {
          pid: 12345,
          events: [
            {type: 'turn.started', seq: 1, sessionId: 's1', text: 'crash test'},
          ],
        });

        await a.threadLog.acquireLease!('t-recover', 'host-a', 30_000);
        const info = await a.threadLog.leaseInfo!('t-recover');
        assert.equal(info?.owner, 'host-a');
        assert.ok((info?.remainingMs ?? 0) > 0);

        // Recover while lease is active (without excludeLeaseOwner) defers recovery.
        const deferred = await a.threadLog.recover!('t-recover', {
          eventsOnly: true,
        });

        assert.equal(deferred.recovered, false);
        assert.equal(deferred.deferredRecovery, true);

        // Reclaiming host-a's leases at boot clears the lease and allows immediate recovery.
        await a.threadLog.releaseOwnerLeases!('host-a');
        assert.equal(await a.threadLog.leaseOwner!('t-recover'), null);

        const recovered = await a.threadLog.recover!('t-recover', {
          eventsOnly: true,
        });

        assert.equal(recovered.recovered, true);
        assert.equal(recovered.deferredRecovery, undefined);
        assert.ok(
          recovered.events.some(
            e => e.type === 'turn.finished' && e.status === 'interrupted',
          ),
        );
      } finally {
        await close();
      }
    });
  });
}

suite('embedded-postgres', async () => {
  const sql = await openLocalPostgres();

  return {sql, close: () => sql.close()};
});

const PG_URL = process.env.LOOP_TEST_PG_URL;

if (PG_URL) {
  suite('postgres', async () => {
    const schema = `t_${randomUUID().replaceAll('-', '').slice(0, 16)}`;
    const sql = new ServerSql(PG_URL, schema);

    return {
      sql,
      close: async () => {
        await sql.exec(`drop schema if exists "${schema}" cascade`);
        await sql.close();
      },
    };
  });

  describe('ServerSql non-blocking event loop', () => {
    it('does not block timers while running 100 concurrent Postgres writes', async () => {
      const schema = `t_${randomUUID().replaceAll('-', '').slice(0, 16)}`;
      const sql = new ServerSql(PG_URL, schema);

      try {
        await migrate(sql);
        const s = pgStorage(sql);
        let ticks = 0;
        const timer = setInterval(() => {
          ticks++;
        }, 5);

        await Promise.all(
          Array.from({length: 100}, (_, i) =>
            s.documents.write(`doc-${i}.json`, JSON.stringify({i})),
          ),
        );

        clearInterval(timer);
        assert.ok(
          ticks > 0,
          `expected event-loop timer ticks during 100 Postgres writes, got ${ticks}`,
        );
      } finally {
        await sql.exec(`drop schema if exists "${schema}" cascade`);
        await sql.close();
      }
    });
  });

  describe('SharedPgPool multi-tenant RLS isolation', () => {
    it('isolates two accounts sharing one pool and one set of tables under concurrent load', async () => {
      const schema = `t_${randomUUID().replaceAll('-', '').slice(0, 16)}`;
      const admin = new SharedPgPool(PG_URL, {max: 6});

      try {
        await admin.ensureSchema(schema);
        await migrate(admin.forSchema(schema));

        // Create a non-superuser role to verify Postgres RLS is actually enforced (superusers bypass RLS).
        const role = `loop_rls_${randomUUID().replaceAll('-', '').slice(0, 8)}`;
        await admin.query(
          `create role "${role}" login password 'test' nosuperuser nobypassrls`,
        );

        await admin.query(`grant usage on schema "${schema}" to "${role}"`);
        await admin.query(
          `grant select, insert, update, delete on all tables in schema "${schema}" to "${role}"`,
        );

        await admin.query(
          `grant usage, select, update on all sequences in schema "${schema}" to "${role}"`,
        );

        const parsed = new URL(PG_URL);
        parsed.username = role;
        parsed.password = 'test';
        const appPool = new SharedPgPool(parsed.toString(), {max: 6});

        try {
          const sqlA = appPool.forAccount('acct_alpha', schema);
          const sqlB = appPool.forAccount('acct_beta', schema);
          const storeA = pgStorage(sqlA, {accountId: 'acct_alpha'});
          const storeB = pgStorage(sqlB, {accountId: 'acct_beta'});

          // Write overlapping ids simultaneously across both accounts on the same shared pool.
          await Promise.all([
            storeA.workspace.write({
              threads: {put: [{id: 't1', title: 'Alpha secret'}], delete: []},
            }),
            storeB.workspace.write({
              threads: {put: [{id: 't1', title: 'Beta secret'}], delete: []},
            }),
            storeA.documents.write('settings.json', '{"owner":"alpha"}'),
            storeB.documents.write('settings.json', '{"owner":"beta"}'),
            storeA.threadLog.write('t1', {
              history: [{role: 'user', content: 'from alpha'}],
              events: [],
            }),
            storeB.threadLog.write('t1', {
              history: [{role: 'user', content: 'from beta'}],
              events: [],
            }),
          ]);

          // Even raw unscoped queries without a WHERE clause only return the transaction's own account rows.
          const rawA = await sqlA.query<{account_id: string; id: string}>(
            'select account_id, id from records',
          );

          const rawB = await sqlB.query<{account_id: string; id: string}>(
            'select account_id, id from records',
          );

          assert.deepEqual(rawA, [{account_id: 'acct_alpha', id: 't1'}]);
          assert.deepEqual(rawB, [{account_id: 'acct_beta', id: 't1'}]);

          // Unscoped role without app.account_id sees zero rows (fail-closed RLS).
          const unscoped = appPool.forSchema(schema);
          const rawNone = await unscoped.query('select id from records');
          assert.equal(rawNone.length, 0);

          // Storage reads stay isolated across both accounts.
          assert.equal(
            await storeA.documents.read('settings.json'),
            '{"owner":"alpha"}',
          );

          assert.equal(
            await storeB.documents.read('settings.json'),
            '{"owner":"beta"}',
          );

          assert.equal(
            ((await storeA.workspace.load('threads'))[0] as {title: string})
              .title,
            'Alpha secret',
          );

          assert.equal(
            ((await storeB.workspace.load('threads'))[0] as {title: string})
              .title,
            'Beta secret',
          );

          // Deleting in A records a tombstone for A only and does not affect B.
          await storeA.workspace.write({threads: {put: [], delete: ['t1']}});
          assert.equal((await storeA.workspace.load('threads')).length, 0);
          assert.equal((await storeB.workspace.load('threads')).length, 1);
          assert.equal((await storeA.records.tombstones('threads')).length, 1);
          assert.equal((await storeB.records.tombstones('threads')).length, 0);
        } finally {
          await appPool.close();
          await admin.query(`drop schema if exists "${schema}" cascade`);
          await admin.query(`drop role if exists "${role}"`);
        }
      } finally {
        await admin.close();
      }
    });
  });
}

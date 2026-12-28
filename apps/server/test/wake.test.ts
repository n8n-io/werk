import assert from 'node:assert/strict';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';

import {pgStorage, SharedPgPool} from '@n8n-werk/host';

import {AccountHosts} from '../src/account-hosts.ts';

const PG_URL = process.env.LOOP_TEST_PG_URL;

test(
  'accounts with cloud threads nobody runs are found and started, and only those',
  {skip: !PG_URL},
  async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'werk-wake-'));
    const dataSchema = `wake_${process.pid}`;
    const pool = new SharedPgPool(PG_URL!, {max: 6});
    const hosts = new AccountHosts(
      {
        dataDir,
        secretKey: Buffer.alloc(32, 7).toString('base64'),
        databaseUrl: PG_URL!,
        dataSchema,
      },
      {pool, loadCatalog: false},
    );

    const [cutOff, onLaptop, running, unread, done] = [...'12345'].map(n =>
      n.repeat(16),
    ) as [string, string, string, string, string];

    try {
      await hosts.prepare();
      const runs = (id: string) =>
        pgStorage(pool.forAccount(id, dataSchema), {
          accountId: id,
          sharedWriter: true,
        }).threadLog.runs;

      const item = {messageId: 'm', body: null};
      for (const id of [cutOff, running, unread, done])
        await runs(id).put('t', item, 'cloud');
      await runs(onLaptop).put('t', item, 'laptop');

      const message = {kind: 'message', messageId: 'm'} as const;
      const seq: Record<string, number> = {};

      for (const id of [cutOff, running, done]) {
        const taken = await runs(id).take('t', 'h/p/1', 'cloud');
        assert.ok(taken);
        seq[id] = taken.seq;
      }

      await runs(cutOff).append('t', 'h/p/1', seq[cutOff]!, {
        entries: [message],
      });

      await runs(cutOff).quit('t', 'h/p/1', 'goes-on');
      await runs(done).append('t', 'h/p/1', seq[done]!, {
        entries: [message, {kind: 'end'}],
        release: 'finish',
      });

      assert.deepEqual((await hosts.wakeCutOff()).toSorted(), [cutOff, unread]);
      assert.ok(hosts.has(cutOff) && hosts.has(unread));
      assert.equal(hosts.size, 2);
      // Outside of that one search, an account still sees only its own.
      const rows = await pool
        .forAccount(done, dataSchema)
        .query<{account_id: string}>('select account_id from thread_runs');

      const [me] = await pool
        .forAccount(done, dataSchema)
        .query<{all: boolean}>(
          'select rolsuper or rolbypassrls as "all" from pg_roles where rolname = current_user',
        );

      if (!me!.all) assert.deepEqual(rows, [{account_id: done}]);
    } finally {
      await hosts.close();
      await pool.close();
      rmSync(dataDir, {recursive: true, force: true});
    }
  },
);

test(
  'something left for a sleeping cloud thread starts its account at once',
  {skip: !PG_URL},
  async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'werk-wake-'));
    const pool = new SharedPgPool(PG_URL!, {max: 6});
    const hosts = new AccountHosts(
      {
        dataDir,
        secretKey: Buffer.alloc(32, 7).toString('base64'),
        databaseUrl: PG_URL!,
        dataSchema: `wake_put_${process.pid}`,
      },
      {pool, loadCatalog: false, wake: true},
    );

    const [cloud, laptop] = ['6'.repeat(16), '7'.repeat(16)] as const;

    try {
      await hosts.prepare();
      const item = {messageId: 'm', body: null};
      await hosts.storageRpc(laptop, 'durable.put', ['t', item, 'laptop']);
      await hosts.storageRpc(cloud, 'durable.put', ['t', item, 'cloud']);
      // Sooner than the search that runs every 30 seconds.
      for (let i = 0; i < 250 && !hosts.has(cloud); i++)
        await new Promise(resolve => setTimeout(resolve, 20));
      assert.ok(hosts.has(cloud));
      assert.equal(hosts.has(laptop), false);
    } finally {
      await hosts.close();
      await pool.close();
      rmSync(dataDir, {recursive: true, force: true});
    }
  },
);

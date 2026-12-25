import assert from 'node:assert/strict';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {after, describe, test} from 'node:test';

import type {CoreEvent} from '@n8n-werk/protocol';

import {fileStorage} from '../src/data/file-storage.ts';
import {memoryStorage} from '../src/data/memory-storage.ts';
import {openLocalPostgres} from '../src/data/pg/local-pg.ts';
import {migrate} from '../src/data/pg/migrations.ts';
import {pgStorage} from '../src/data/pg/pg-storage.ts';
import {SharedPgPool} from '../src/data/pg/server-sql.ts';
import type {Sql} from '../src/data/pg/sql.ts';
import {dispatchStorageRpc} from '../src/data/remote-storage.ts';
import {MAX_TRIES} from '../src/data/runs/run-rules.ts';
import {ThreadMovedError} from '../src/data/runs/thread-runs.ts';
import type {Storage} from '../src/data/storage.ts';
import {overRpc} from './over-rpc.ts';
import {sharePostgresForFile} from './shared-postgres.ts';

sharePostgresForFile();

const said = (text: string, seq: number) => ({
  checkpoint: {
    at: seq,
    messages: [{role: 'user' as const, content: text}],
    pending: [],
  },
  events: [
    {type: 'user.message', sessionId: 's', seq, text} as unknown as CoreEvent,
  ],
});

interface Backend {
  storage: Storage;
  /** Lets every owner's time run out. */
  expire(): Promise<void>;
}

const dirs: string[] = [];
const open: Sql[] = [];

after(async () => {
  for (const sql of open) await sql.close();
  for (const dir of dirs) rmSync(dir, {recursive: true, force: true});
});

/** A real server, as the cloud host runs on (CI starts one in a container). */
const PG_URL = process.env['LOOP_TEST_PG_URL'];

async function server(): Promise<Backend> {
  const schema = `t_${process.pid}_${Math.random().toString(36).slice(2, 8)}`;
  const pool = new SharedPgPool(PG_URL!, {max: 4});
  const sql = pool.forAccount('acct', schema, {createSchema: true});
  const backend = await onPostgres(sql, 'acct');
  open.push({close: () => pool.close()} as Sql);

  return backend;
}

const postgres = async () => onPostgres(await openLocalPostgres());

async function onPostgres(sql: Sql, accountId?: string): Promise<Backend> {
  open.push(sql);
  await migrate(sql);

  return {
    storage: pgStorage(sql, {
      sharedWriter: true,
      ...(accountId && {accountId}),
    }),
    expire: async () => {
      await sql.query('update thread_runs set owner_until = 0');
    },
  };
}

function local(storage: Storage): Backend {
  const real = Date.now;
  let ahead = 0;

  return {
    storage,
    expire: async () => {
      ahead += 60_000;
      Date.now = () => real() + ahead;
    },
  };
}

const backends: Record<string, () => Promise<Backend>> = {
  memory: async () => local(memoryStorage()),
  files: async () => {
    const dir = mkdtempSync(join(tmpdir(), 'loop-runs-'));
    dirs.push(dir);

    return local(fileStorage(dir));
  },
  postgres,
  ...(PG_URL && {'postgres server': server}),
  'postgres over RPC': async () => {
    const {storage, expire} = await postgres();

    return {storage: overRpc(storage), expire};
  },
};

for (const [name, make] of Object.entries(backends))
  describe(name, () => {
    test('a run takes its message in, saves its steps and lets go', async () => {
      const {storage} = await make();
      const {runs} = storage.threadLog;
      assert.equal(await runs.take('t', 'h/p/1', 'h'), null);
      assert.equal(
        await runs.put('t', {messageId: 'm', body: 'hi'}, 'h'),
        true,
      );

      assert.equal(
        await runs.put('t', {messageId: 'm', body: 'hi'}, 'h'),
        false,
      );

      const got = await runs.take('t', 'h/p/1', 'h');
      assert.deepEqual(got, {seq: 0, inbox: [{messageId: 'm', body: 'hi'}]});
      assert.equal(await runs.take('t', 'h/p/2', 'h'), null);

      const first = {took: ['m'], journal: said('hi', 0)};
      assert.equal(await runs.append('t', 'h/p/1', 0, first), 'saved');
      assert.deepEqual(await runs.inbox('t'), []);
      assert.equal(
        await runs.put('t', {messageId: 'm', body: 'hi'}, 'h'),
        false,
      );

      assert.deepEqual(
        (await storage.threadLog.journal('t')).flatMap(e => e.events),
        said('hi', 0).events,
      );

      assert.equal(await runs.append('t', 'h/p/1', 1, {finish: true}), 'saved');
      const run = await runs.run('t');
      assert.equal(run?.state, 'idle');
      assert.equal(run?.owner, null);
    });

    test('a step sent twice is saved once, even the one that ends the run', async () => {
      const {storage} = await make();
      const {runs} = storage.threadLog;
      await runs.put('t', {messageId: 'm', body: 'hi'}, 'h');
      await runs.take('t', 'h/p/1', 'h');
      const first = {took: ['m'], journal: said('hi', 0)};
      await runs.append('t', 'h/p/1', 0, first);
      assert.equal(await runs.append('t', 'h/p/1', 0, first), 'saved');
      assert.equal((await storage.threadLog.journal('t')).length, 1);
      await runs.append('t', 'h/p/1', 1, {finish: true});
      assert.equal(await runs.append('t', 'h/p/1', 1, {finish: true}), 'saved');
      assert.equal((await runs.run('t'))?.nextSeq, 2);
    });

    test('who lost the thread saves nothing any more', async () => {
      const {storage, expire} = await make();
      const {runs} = storage.threadLog;
      await runs.put('t', {messageId: 'm', body: 'hi'}, 'h');
      await runs.take('t', 'h/old/1', 'h');
      await runs.append('t', 'h/old/1', 0, {took: ['m']});
      await expire();
      assert.deepEqual(await runs.renew('t', 'h/old/1'), {waiting: false});
      await expire();
      assert.ok(await runs.take('t', 'h/new/2', 'h'));
      assert.equal(await runs.renew('t', 'h/old/1'), null);
      const late = {journal: said('late', 0)};
      assert.equal(await runs.append('t', 'h/old/1', 1, late), 'not-owner');
      const data = {history: [], events: said('x', 1).events};
      await assert.rejects(
        () => storage.threadLog.write('t', data, {owner: 'h/old/1'}),
        ThreadMovedError,
      );

      // An app from before runs says nothing about who it is.
      await assert.rejects(
        () => storage.threadLog.write('t', data),
        ThreadMovedError,
      );

      await storage.threadLog.write('t', data, {owner: 'h/new/2'});
      await runs.append('t', 'h/new/2', 1, {finish: true});
      await assert.rejects(
        () => storage.threadLog.write('t', data, {owner: 'h/old/1'}),
        ThreadMovedError,
      );

      assert.equal(await runs.append('t', 'h/old/1', 2, late), 'not-owner');
    });

    test('a copy from before the last save cannot replace it', async () => {
      const {storage} = await make();
      const log = storage.threadLog;
      const data = {history: [], events: said('x', 1).events};
      await log.write('t', data, {version: 0});
      const version = await log.version('t');
      await assert.rejects(
        () => log.write('t', data, {version: 0}),
        ThreadMovedError,
      );

      await log.write('t', data, {version});
    });

    test('a message that arrives as the run ends keeps it going', async () => {
      const {storage} = await make();
      const {runs} = storage.threadLog;
      await runs.put('t', {messageId: 'a', body: 1}, 'h');
      await runs.take('t', 'h/p/1', 'h');
      await runs.append('t', 'h/p/1', 0, {took: ['a']});
      await runs.put('t', {messageId: 'later', body: 3, held: true}, 'h');
      await runs.put('t', {messageId: 'b', body: 2}, 'phone');
      assert.deepEqual(await runs.renew('t', 'h/p/1'), {waiting: true});
      const end = {finish: true};
      assert.equal(await runs.append('t', 'h/p/1', 1, end), 'inbox-not-empty');
      await runs.append('t', 'h/p/1', 1, {took: ['b']});
      assert.equal(await runs.append('t', 'h/p/1', 2, end), 'saved');
      assert.deepEqual(await runs.heldIds('h'), ['t']);
      assert.deepEqual(await runs.work('h', 1e6), []);
      const edited = {messageId: 'later', body: 4, held: true};
      assert.equal(await runs.put('t', edited, 'h'), true);
      assert.deepEqual(await runs.inbox('t'), [edited]);
      assert.equal(await runs.withdraw('t', 'later'), true);
      assert.equal(await runs.withdraw('t', 'later'), false);
    });

    test('a cut-off run is found, and given up after too many tries', async () => {
      const {storage, expire} = await make();
      const {runs} = storage.threadLog;
      await runs.put('t', {messageId: 'm', body: 'hi'}, 'h');

      for (let i = 0; i < MAX_TRIES; i++) {
        assert.deepEqual(await runs.work('h', 1e12), ['t']);
        assert.deepEqual(await runs.work('cloud', 1e12), []);
        assert.ok(await runs.take('t', `h/p/${i}`, 'h'));
        assert.deepEqual(await runs.work('h', 1e12), []);
        // Progress doesn't give tries back, or a thread that crashes the app every time would go on forever.
        await runs.append('t', `h/p/${i}`, i, i ? {} : {took: ['m']});
        await expire();
      }

      assert.deepEqual(await runs.work('h', 1e12), []);
      assert.equal(await runs.take('t', 'h/p/x', 'h'), null);
      await runs.put('t', {messageId: 'go', body: 'continue'}, 'h');
      assert.deepEqual(await runs.work('h', 1e12), ['t']);
    });

    test('a question keeps the thread waiting; quitting gives the try back', async () => {
      const {storage, expire} = await make();
      const {runs} = storage.threadLog;
      await runs.put('t', {messageId: 'm', body: 'hi'}, 'h');
      await runs.take('t', 'h/p/1', 'h');
      await runs.append('t', 'h/p/1', 0, {took: ['m'], asking: true});
      await expire();
      assert.deepEqual(await runs.work('h', 1e12), []);
      await runs.put('t', {messageId: 'yes', body: 'ok'}, 'h');
      assert.deepEqual(await runs.work('h', 1e12), ['t']);
      await runs.take('t', 'h/p/2', 'h');
      await runs.append('t', 'h/p/2', 1, {took: ['yes']});
      await runs.quit('t', 'h/p/2');
      assert.equal((await runs.run('t'))?.tries, 0);
      assert.deepEqual(await runs.work('h', 1e12), ['t']);
      await runs.quit('t', 'h/p/2');
      assert.equal((await runs.run('t'))?.tries, 0);
    });

    test('a message kept for later is sent once, by sending it again', async () => {
      const {storage} = await make();
      const {runs} = storage.threadLog;
      const later = {messageId: 'q', body: 'later'};
      assert.equal(await runs.put('t', {...later, held: true}, 'h'), true);
      assert.equal(await runs.take('t', 'h/p/1', 'h'), null);
      assert.equal(await runs.put('t', later, 'h'), true);
      assert.equal(await runs.put('t', later, 'h'), false);
      assert.deepEqual((await runs.take('t', 'h/p/1', 'h'))?.inbox, [later]);
      await runs.append('t', 'h/p/1', 0, {took: ['q']});
      assert.equal(await runs.put('t', {...later, held: true}, 'h'), false);
    });

    test('a stop with nothing running is dropped', async () => {
      const {storage} = await make();
      const {runs} = storage.threadLog;
      const stop = {messageId: 's', body: null, stops: true};
      assert.equal(await runs.put('t', stop, 'h'), false);
      await runs.put('t', {messageId: 'm', body: 'hi'}, 'h');
      assert.equal((await runs.take('t', 'h/p/1', 'h'))?.inbox.length, 1);
      assert.equal(await runs.put('t', stop, 'h'), true);
    });

    test("a host lets go of what its earlier processes had, and nobody else's", async () => {
      const {storage} = await make();
      const {runs} = storage.threadLog;

      for (const [id, owner] of [
        ['dead', 'h/old/1'],
        ['other', 'h2/old/1'],
      ] as const) {
        await runs.put(id, {messageId: 'm', body: 'hi'}, 'h');
        assert.ok(await runs.take(id, owner, 'h'));
      }

      await runs.disown('h');
      assert.deepEqual(await runs.work('h', 1e12), ['dead']);
    });

    test('a deleted thread takes its runs with it', async () => {
      const {storage} = await make();
      const {runs} = storage.threadLog;
      await runs.put('t', {messageId: 'm', body: 'hi'}, 'h');
      await runs.take('t', 'h/p/1', 'h');
      await storage.threadLog.remove('t');
      assert.equal(await runs.run('t'), null);
      const step = {took: ['m']};
      assert.equal(await runs.append('t', 'h/p/1', 0, step), 'not-owner');
    });
  });

test('every storage type answers the same random history the same way', async () => {
  const made: (readonly [string, Backend])[] = [];
  for (const [name, make] of Object.entries(backends))
    made.push([name, await make()]);

  let seed = 7;

  const random = (n: number) => {
    seed = (seed * 1103515245 + 12345) % 2147483648;

    return Math.floor((seed / 2147483648) * n);
  };

  const same = async <T>(what: string, ask: (s: Storage) => Promise<T>) => {
    const answers: [string, T][] = [];
    for (const [name, b] of made) answers.push([name, await ask(b.storage)]);
    for (const [name, answer] of answers)
      assert.deepEqual(answer, answers[0]![1], `${what} on ${name}`);

    return answers[0]![1];
  };

  const owners = ['h/a/0', 'h/b/0'];
  let refused = 0;

  for (let i = 0; i < 600; i++) {
    const id = `t${random(3)}`;
    const which = random(2);
    const owner = owners[which]!;
    const kind = random(10);

    if (kind < 3) {
      const item = {
        messageId: `m${random(i + 2)}`,
        body: i,
        ...(random(5) === 0 && {held: true}),
        ...(random(6) === 0 && {stops: true}),
      };

      await same(`put ${i}`, s => s.threadLog.runs.put(id, item, 'h'));
    } else if (kind === 3) {
      owners[which] = `h/${which ? 'b' : 'a'}/${i}`;
      await same(`take ${i}`, s =>
        s.threadLog.runs.take(id, owners[which]!, 'h'),
      );
    } else if (kind === 4) {
      await same(`renew ${i}`, s => s.threadLog.runs.renew(id, owner));
    } else if (kind === 5) {
      await same(`quit ${i}`, s => s.threadLog.runs.quit(id, owner));
    } else if (kind === 6 && random(3) === 0) {
      for (const [, b] of made) await b.expire();
    } else {
      const run = await made[0]![1].storage.threadLog.runs.run(id);
      const [head] = await made[0]![1].storage.threadLog.runs.inbox(id);
      const seq = Math.max(0, (run?.nextSeq ?? 0) - (random(5) === 0 ? 1 : 0));
      const step = {
        journal: said(`${i}`, i),
        ...(head && random(2) && {took: [head.messageId]}),
        ...(random(4) === 0 && {asking: true}),
        ...(random(3) === 0 && {finish: true}),
      };

      const answer = await same(`append ${i}`, s =>
        s.threadLog.runs.append(id, run?.owner ?? owner, seq, step),
      );

      if (answer !== 'saved') refused++;
    }

    await same(`state after ${i}`, async s => {
      const run = await s.threadLog.runs.run(id);

      return {
        // Whether a thread that never ran has an empty row is up to the storage.
        run: run?.lastAt ? {...run, ownerUntil: 0, lastAt: 0} : null,
        inbox: await s.threadLog.runs.inbox(id),
        journal: (await s.threadLog.journal(id)).map(e => e.events),
      };
    });
  }

  assert.ok(refused > 10, 'the history also tried what is not allowed');
});

test('an app that meets an older server still runs, one device at a time', async () => {
  const {storage} = await postgres();
  const old = {knows: (op: string) => !op.startsWith('runs.')};
  const [a, b] = [overRpc(storage, old), overRpc(storage, old)];
  await a.threadLog.runs.put('t', {messageId: 'm', body: 'hi'}, 'h1');
  await b.threadLog.runs.put('t', {messageId: 'n', body: 'hi'}, 'h2');
  assert.ok(await a.threadLog.runs.take('t', 'h1/p/1', 'h1'));
  assert.equal(await b.threadLog.runs.take('t', 'h2/p/1', 'h2'), null);
  const step = {took: ['m'], journal: said('hi', 0)};
  await a.threadLog.runs.append('t', 'h1/p/1', 0, step);
  assert.equal((await storage.threadLog.journal('t')).length, 1);
  await a.threadLog.runs.append('t', 'h1/p/1', 1, {finish: true});
  assert.ok(await b.threadLog.runs.take('t', 'h2/p/1', 'h2'));
});

test("an older app's lease and a run keep each other out", async () => {
  const {storage} = await postgres();
  const {threadLog: log} = storage;
  // Older apps send no time, which arrives as null.
  const args = ['t', 'phone', 45_000, null];
  await dispatchStorageRpc(storage, 'threadLog.acquireLease', args);
  assert.equal(await log.leaseOwner!('t'), 'phone');
  await log.runs.put('t', {messageId: 'm', body: 'hi'}, 'h');
  assert.equal(await log.runs.take('t', 'h/p/1', 'h'), null);
  await log.releaseLease!('t', 'phone');
  assert.ok(await log.runs.take('t', 'h/p/1', 'h'));
  assert.equal(await log.acquireLease!('t', 'phone', 45_000), false);
  assert.equal(await log.leaseOwner!('t'), 'h');
});

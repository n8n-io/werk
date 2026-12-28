import assert from 'node:assert/strict';
import {chmodSync, mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {after, describe, test} from 'node:test';

import type {CoreEvent} from '@n8n-werk/protocol';

import {copyStorage} from '../src/data/copy-storage.ts';
import {fileStorage} from '../src/data/file-storage.ts';
import {memoryStorage} from '../src/data/memory-storage.ts';
import {openLocalPostgres} from '../src/data/pg/local-pg.ts';
import {migrate} from '../src/data/pg/migrations.ts';
import {pgStorage} from '../src/data/pg/pg-storage.ts';
import {SharedPgPool} from '../src/data/pg/server-sql.ts';
import type {Sql} from '../src/data/pg/sql.ts';
import {dispatchStorageRpc} from '../src/data/remote-storage.ts';
import {foldThread} from '../src/data/runs/log-entry.ts';
import {MAX_TRIES} from '../src/data/runs/run-rules.ts';
import {ThreadMovedError} from '../src/data/runs/thread-runs.ts';
import type {Storage} from '../src/data/storage.ts';
import {importSyncThreadBatch} from '../src/data/sync.ts';
import {overRpc} from './over-rpc.ts';
import {sharePostgresForFile} from './shared-postgres.ts';

sharePostgresForFile();

const said = (text: string, seq: number) => ({
  kind: 'message' as const,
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

/** A step that takes these inbox items in. */
const took = (...ids: string[]) => ({
  entries: ids.map(messageId => ({kind: 'message' as const, messageId})),
});

const end = {entries: [{kind: 'end' as const}], release: 'finish' as const};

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
      const log = storage.threadLog;
      const {runs} = log;
      assert.equal(await runs.take('t', 'h/p/1', 'h'), null);
      const item = {messageId: 'm', body: 'hi'};
      assert.equal(await runs.put('t', item, 'h'), true);
      assert.equal(await runs.put('t', item, 'h'), false);

      const got = await runs.take('t', 'h/p/1', 'h');
      assert.deepEqual(got?.inbox, [item]);
      assert.equal(await runs.take('t', 'h/p/2', 'h'), null);
      const seq = got!.seq;
      const first = {entries: [{...said('hi', 0), messageId: 'm'}]};
      assert.equal(await runs.append('t', 'h/p/1', seq, first), 'saved');
      assert.deepEqual(await runs.inbox('t'), []);
      assert.equal(await runs.put('t', item, 'h'), false);
      assert.deepEqual(
        (await runs.entries('t')).at(-1)?.events,
        said('hi', 0).events,
      );

      // Search and sync see a turn once it's over, whole.
      assert.deepEqual((await log.read('t')).events, []);
      assert.equal(await runs.append('t', 'h/p/1', seq + 1, end), 'saved');
      assert.deepEqual(await runs.entries('t'), []);
      const saved = await log.read('t');
      assert.deepEqual(saved.events, said('hi', 0).events);
      assert.deepEqual(saved.history, said('hi', 0).checkpoint.messages);
      const run = await runs.run('t');
      assert.equal(run?.state, 'idle');
      assert.equal(run?.owner, null);
    });

    test('a step sent twice is saved once, even the one that ends the run', async () => {
      const {storage} = await make();
      const {runs} = storage.threadLog;
      await runs.put('t', {messageId: 'm', body: 'hi'}, 'h');
      const {seq} = (await runs.take('t', 'h/p/1', 'h'))!;
      const first = {
        entries: [{...said('hi', 0), messageId: 'm'}, said('more', 1)],
      };

      await runs.append('t', 'h/p/1', seq, first);
      const {length} = await runs.entries('t');
      assert.equal(await runs.append('t', 'h/p/1', seq, first), 'saved');
      assert.equal((await runs.entries('t')).length, length);
      await runs.append('t', 'h/p/1', seq + 2, end);
      const version = await storage.threadLog.version('t');
      assert.equal(await runs.append('t', 'h/p/1', seq + 2, end), 'saved');
      assert.equal((await runs.run('t'))?.nextSeq, seq + 3);
      assert.equal(await storage.threadLog.version('t'), version);
    });

    test('who lost the thread saves nothing any more', async () => {
      const {storage, expire} = await make();
      const {runs} = storage.threadLog;
      await runs.put('t', {messageId: 'm', body: 'hi'}, 'h');
      const {seq} = (await runs.take('t', 'h/old/1', 'h'))!;
      await runs.append('t', 'h/old/1', seq, took('m'));
      await expire();
      assert.deepEqual(await runs.renew('t', 'h/old/1'), {waiting: false});
      await expire();
      assert.ok(await runs.take('t', 'h/new/2', 'h'));
      assert.equal(await runs.renew('t', 'h/old/1'), null);
      const late = {entries: [said('late', 0)]};
      assert.equal(
        await runs.append('t', 'h/old/1', seq + 1, late),
        'not-owner',
      );

      const data = {history: [], events: said('x', 1).events};
      // An app from before runs says nothing about who it is.
      await assert.rejects(
        () => storage.threadLog.write('t', data),
        ThreadMovedError,
      );

      assert.equal(await runs.appendIdle('t', 0, late.entries[0]!), false);
      await runs.append('t', 'h/new/2', seq + 1, end);
      assert.equal(
        await runs.append('t', 'h/old/1', seq + 2, late),
        'not-owner',
      );
    });

    test('a thread nobody runs is changed only from its latest version', async () => {
      const {storage} = await make();
      const log = storage.threadLog;
      await log.runs.put('t', {messageId: 'm', body: 'hi'}, 'h');
      const {seq} = (await log.runs.take('t', 'h/p/1', 'h'))!;
      await log.runs.append('t', 'h/p/1', seq, {
        entries: [{...said('one', 0), messageId: 'm'}, said('two', 1)],
      });

      await log.runs.append('t', 'h/p/1', seq + 2, end);
      const version = await log.version('t');
      const rewind = {
        kind: 'rewind' as const,
        toSeq: 0,
        checkpoint: {at: 1, messages: [], pending: []},
      };

      assert.equal(await log.runs.appendIdle('t', version + 1, rewind), false);
      assert.equal(await log.runs.appendIdle('t', version, rewind), true);
      const saved = await log.read('t');
      assert.deepEqual(saved.events, said('one', 0).events);
      assert.equal(saved.history.length, 1);
      assert.equal(await log.runs.appendIdle('t', version, rewind), false);
    });

    test('a turn cut off in an app from before logs goes on from its steps', async () => {
      const {storage} = await make();
      const log = storage.threadLog;
      const start = {
        type: 'turn.started',
        sessionId: 's',
        seq: 2,
        text: 'more',
      } as unknown as CoreEvent;

      await log.write('t', {
        history: said('before', 0).checkpoint.messages,
        events: said('before', 0).events,
      });

      const {checkpoint} = said('more', 1);
      await log.appendJournal('t', {checkpoint, events: [start]});
      await log.runs.put('t', {messageId: 'm', body: 'go on'}, 'h');
      assert.deepEqual(await log.journal('t'), []);
      const folded = foldThread(
        await log.read('t'),
        await log.runs.entries('t'),
      );

      assert.equal(folded.history.length, 2);
      assert.deepEqual(folded.events.at(-1), start);
      assert.ok(folded.open);
      assert.equal((await log.runs.run('t'))?.state, 'running');
    });

    test('an old thread keeps its conversation, and what an older app adds later', async () => {
      const {storage} = await make();
      const log = storage.threadLog;
      const old = {
        history: said('before', 0).checkpoint.messages,
        events: said('before', 0).events,
      };

      await log.write('t', old);
      await log.runs.put('t', {messageId: 'm', body: 'hi'}, 'h');
      assert.deepEqual(await log.read('t'), old);
      const {seq} = (await log.runs.take('t', 'h/p/1', 'h'))!;
      await log.runs.append('t', 'h/p/1', seq, {
        entries: [{...said('new', 1), messageId: 'm'}],
      });

      await log.runs.append('t', 'h/p/1', seq + 1, end);

      const now = await log.read('t');
      assert.equal(now.history.length, 2);
      const added = {
        history: [...now.history, ...said('older app', 2).checkpoint.messages],
        events: [...now.events, ...said('older app', 2).events],
      };

      await log.write('t', added);
      await log.runs.put('t', {messageId: 'n', body: 'hi'}, 'h');
      const folded = foldThread(
        await log.read('t'),
        await log.runs.entries('t'),
      );

      assert.equal(folded.history.length, 3);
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
      const {seq} = (await runs.take('t', 'h/p/1', 'h'))!;
      await runs.append('t', 'h/p/1', seq, took('a'));
      await runs.put('t', {messageId: 'later', body: 3, held: true}, 'h');
      await runs.put('t', {messageId: 'b', body: 2}, 'phone');
      assert.deepEqual(await runs.renew('t', 'h/p/1'), {waiting: true});

      for (const release of ['finish', 'wait'] as const)
        assert.equal(
          await runs.append('t', 'h/p/1', seq + 1, {...end, release}),
          'inbox-not-empty',
        );

      await runs.append('t', 'h/p/1', seq + 1, took('b'));
      assert.equal(await runs.append('t', 'h/p/1', seq + 2, end), 'saved');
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
        const taken = await runs.take('t', `h/p/${i}`, 'h');
        assert.ok(taken);
        assert.deepEqual(await runs.work('h', 1e12), []);
        // Progress doesn't give tries back, or a thread that crashes the app every time would go on forever.
        await runs.append(
          't',
          `h/p/${i}`,
          taken.seq,
          i ? {entries: [{kind: 'reply'}]} : took('m'),
        );

        // Nor does the same message, sent again.
        await runs.put('t', {messageId: 'm', body: 'hi'}, 'h');
        await expire();
      }

      assert.deepEqual(await runs.work('h', 1e12), []);
      assert.equal(await runs.take('t', 'h/p/x', 'h'), null);
      await runs.put('t', {messageId: 'go', body: 'continue'}, 'h');
      assert.deepEqual(await runs.work('h', 1e12), ['t']);
    });

    test('a question lets the thread go, and its answer is work for anyone there', async () => {
      const {storage, expire} = await make();
      const {runs} = storage.threadLog;
      await runs.put('t', {messageId: 'm', body: 'hi'}, 'h');
      const {seq} = (await runs.take('t', 'h/p/1', 'h'))!;
      const asks = {
        entries: [...took('m').entries, {kind: 'question' as const}],
        release: 'wait' as const,
      };

      assert.equal(await runs.append('t', 'h/p/1', seq, asks), 'saved');
      const waiting = await runs.run('t');
      assert.equal(waiting?.state, 'waiting');
      assert.equal(waiting?.owner, null);
      assert.equal(waiting?.tries, 0);
      assert.ok((await runs.entries('t')).some(e => e.kind === 'question'));
      assert.equal(await runs.take('t', 'h/p/2', 'h'), null);
      await expire();
      assert.deepEqual(await runs.work('h', 1e12), []);
      await runs.put('t', {messageId: 'yes', body: 'ok'}, 'h');
      assert.deepEqual(await runs.work('h', 1e12), ['t']);
      const again = (await runs.take('t', 'h/p/2', 'h'))!;
      await runs.append('t', 'h/p/2', again.seq, took('yes'));
      await runs.quit('t', 'h/p/2', 'goes-on');
      assert.equal((await runs.run('t'))?.tries, 0);
      assert.deepEqual(await runs.work('h', 1e12), ['t']);
      await runs.quit('t', 'h/p/2', 'goes-on');
      assert.equal((await runs.run('t'))?.tries, 0);
    });

    test('a run the user quit waits for them, with what was still in its inbox', async () => {
      const {storage, expire} = await make();
      const {runs} = storage.threadLog;
      await runs.put('t', {messageId: 'm', body: 'hi'}, 'h');
      const {seq} = (await runs.take('t', 'h/p/1', 'h'))!;
      await runs.append('t', 'h/p/1', seq, took('m'));
      await runs.put('t', {messageId: 'more', body: 'and this'}, 'h');
      await runs.quit('t', 'h/p/1', 'user');
      await expire();
      assert.deepEqual(await runs.work('h', 1e12), []);
      assert.equal(await runs.take('t', 'h/p/2', 'h'), null);
      assert.equal((await runs.run('t'))?.state, 'running');

      await runs.put('t', {messageId: 'go on', body: ''}, 'h');
      const again = await runs.take('t', 'h/p/2', 'h');
      assert.deepEqual(
        again?.inbox.map(i => i.messageId),
        ['more', 'go on'],
      );
    });

    test('a message kept for later is sent once, by sending it again', async () => {
      const {storage} = await make();
      const {runs} = storage.threadLog;
      const later = {messageId: 'q', body: 'later'};
      assert.equal(await runs.put('t', {...later, held: true}, 'h'), true);
      assert.equal(await runs.take('t', 'h/p/1', 'h'), null);
      assert.equal(await runs.put('t', later, 'h'), true);
      assert.equal(await runs.put('t', later, 'h'), false);
      const taken = (await runs.take('t', 'h/p/1', 'h'))!;
      assert.deepEqual(taken.inbox, [later]);
      await runs.append('t', 'h/p/1', taken.seq, took('q'));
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

    test('a thread that lives elsewhere is not taken here', async () => {
      const {runs} = (await make()).storage.threadLog;
      await runs.put('t', {messageId: 'm', body: null}, 'h');
      assert.equal(await runs.take('t', 'cloud/p/1', 'cloud'), null);
      assert.ok(await runs.take('t', 'h/p/1', 'h'));
    });

    test('a message the running turn may have read can only be taken back by its owner', async () => {
      const {runs} = (await make()).storage.threadLog;
      await runs.put('t', {messageId: 'm', body: null}, 'h');
      assert.equal(await runs.withdraw('t', 'm'), true);
      await runs.put('t', {messageId: 'n', body: null}, 'h');
      assert.ok(await runs.take('t', 'h/p/1', 'h'));
      await runs.put('t', {messageId: 'o', body: null}, 'h');
      assert.equal(await runs.withdraw('t', 'o'), false);
      assert.equal(await runs.withdraw('t', 'o', 'h/p/1'), true);
      assert.deepEqual(
        (await runs.inbox('t')).map(i => i.messageId),
        ['n'],
      );
    });

    test('a conversation put in place of an open turn is not mixed with its steps', async () => {
      const {threadLog: log} = (await make()).storage;
      const {runs} = log;
      await runs.put('t', {messageId: 'm', body: null}, 'h');
      const old = await runs.take('t', 'h/p/1', 'h');
      await runs.append('t', 'h/p/1', old!.seq, {
        entries: [{...said('old', 0), messageId: 'm'}],
      });

      await runs.append('t', 'h/p/1', old!.seq + 1, {
        entries: [{kind: 'question'}],
        release: 'wait',
      });

      const {checkpoint, events} = said('other', 0);
      await log.write('t', {history: checkpoint.messages, events} as never);
      assert.deepEqual(await runs.entries('t'), []);
      await runs.put('t', {messageId: 'n', body: null}, 'h');
      const next = await runs.take('t', 'h/p/2', 'h');
      await runs.append('t', 'h/p/2', next!.seq, {
        entries: [{...said('new', 1), messageId: 'n'}, ...end.entries],
        release: 'finish',
      });

      assert.deepEqual(
        (await log.read('t')).history.map(m => m.content),
        ['other', 'new'],
      );
    });

    test('a copy never lands after its thread was taken', async () => {
      const {storage} = await make();
      const log = storage.threadLog;
      const events = Array.from(
        {length: 400},
        (_, i) => said('x'.repeat(200), i).events[0]!,
      );

      for (let i = 0; i < 24; i++) {
        const id = `t${i}`;
        await log.write(id, {history: [], events: events.slice(0, 2)});
        await log.runs.put(id, {messageId: 'm', body: null}, 'h');
        const start = performance.now();
        const taking = Promise.resolve(log.runs.take(id, 'h/p/1', 'h')).then(
          () => log.version(id),
        );

        // From before the thread is taken until just after, half a millisecond at a time.
        while (performance.now() - start < (i % 12) / 2)
          await new Promise(resolve => setImmediate(resolve));
        const copying = importSyncThreadBatch(storage, {
          version: 1,
          mode: 'merge',
          threads: {[id]: {history: [], events}},
        });

        const version = await taking;
        await copying;
        assert.equal(await log.version(id), version);
      }
    });

    test('a look at a thread while it saves does not hide the step', async () => {
      const {runs} = (await make()).storage.threadLog;

      for (let i = 0; i < 25; i++) {
        const id = `t${i}`;
        await runs.put(id, {messageId: 'm', body: null}, 'h');
        const {seq} = (await runs.take(id, 'h/p/1', 'h'))!;
        const saving = runs.append(id, 'h/p/1', seq, {
          entries: [{...said('hi', 0), messageId: 'm'}],
        });

        const looks = Array.from({length: 5}, () => runs.run(id));
        assert.equal(await saving, 'saved');
        await Promise.all(looks);
        assert.equal(
          (await runs.entries(id)).flatMap(e => e.events ?? []).length,
          1,
        );
      }
    });

    test('a deleted thread takes its runs with it', async () => {
      const {storage} = await make();
      const {runs} = storage.threadLog;
      await runs.put('t', {messageId: 'm', body: 'hi'}, 'h');
      await runs.take('t', 'h/p/1', 'h');
      await storage.threadLog.remove('t');
      assert.equal(await runs.run('t'), null);
      assert.equal(await runs.append('t', 'h/p/1', 0, took('m')), 'not-owner');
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
      await same(`quit ${i}`, s =>
        s.threadLog.runs.quit(id, owner, i % 2 === 0 ? 'goes-on' : 'user'),
      );
    } else if (kind === 6 && random(3) === 0) {
      for (const [, b] of made) await b.expire();
    } else {
      const run = await made[0]![1].storage.threadLog.runs.run(id);
      const [head] = await made[0]![1].storage.threadLog.runs.inbox(id);
      const seq = Math.max(0, (run?.nextSeq ?? 0) - (random(5) === 0 ? 1 : 0));
      const content = {
        kind: 'reply' as const,
        checkpoint: {
          at: 0,
          messages: said(`${i}`, 0).checkpoint.messages,
          pending: [],
        },
        events: said(`${i}`, i).events,
      };

      const step = {
        entries: [
          ...(head && random(2) ? took(head.messageId).entries : []),
          content,
        ],
        ...[{release: 'wait' as const}, {release: 'finish' as const}][
          random(5)
        ],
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
        entries: await s.threadLog.runs.entries(id),
        saved: await s.threadLog.read(id),
      };
    });
  }

  assert.ok(refused > 10, 'the history also tried what is not allowed');
});

test('an app that meets an older server still runs, one device at a time', async () => {
  const {storage} = await postgres();
  const old = {knows: (op: string) => !op.startsWith('durable.')};
  const [a, b] = [overRpc(storage, old), overRpc(storage, old)];
  await a.threadLog.runs.put('t', {messageId: 'm', body: 'hi'}, 'h1');
  await b.threadLog.runs.put('t', {messageId: 'n', body: 'hi'}, 'h2');
  const {seq} = (await a.threadLog.runs.take('t', 'h1/p/1', 'h1'))!;
  assert.equal(await b.threadLog.runs.take('t', 'h2/p/1', 'h2'), null);
  const step = {entries: [{...said('hi', 0), messageId: 'm'}]};
  await a.threadLog.runs.append('t', 'h1/p/1', seq, step);
  assert.equal((await storage.threadLog.journal('t')).length, 1);
  await a.threadLog.runs.append('t', 'h1/p/1', seq + 1, end);
  assert.deepEqual(
    (await storage.threadLog.read('t')).events,
    said('hi', 0).events,
  );

  assert.deepEqual(await storage.threadLog.journal('t'), []);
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

const unlessPrivileged = {
  skip: process.platform === 'win32' || process.getuid?.() === 0,
};

test(
  'files: a conversation that cannot be read for a moment is not replaced by an empty one',
  unlessPrivileged,
  async () => {
    const dir = mkdtempSync(join(tmpdir(), 'loop-runs-'));
    dirs.push(dir);
    const log = fileStorage(dir).threadLog;
    const {checkpoint, events} = said('keep', 0);
    await log.write('t', {history: checkpoint.messages, events} as never);
    const path = join(dir, 'threads', 't.json');
    chmodSync(path, 0o000);
    await assert.rejects(
      Promise.resolve(log.runs.put('t', {messageId: 'm', body: null}, 'h')),
    );

    chmodSync(path, 0o600);
    assert.equal(
      await log.runs.put('t', {messageId: 'm', body: null}, 'h'),
      true,
    );

    assert.deepEqual((await log.read('t')).events, events);
  },
);

test(
  'files: a message accepted after a save the disk refused halfway is still there after a restart',
  unlessPrivileged,
  async () => {
    const dir = mkdtempSync(join(tmpdir(), 'loop-runs-'));
    dirs.push(dir);
    const {runs} = fileStorage(dir).threadLog;
    await runs.put('t', {messageId: 'm', body: null}, 'h');
    const {seq} = (await runs.take('t', 'h/p/1', 'h'))!;
    await runs.append('t', 'h/p/1', seq, {
      entries: [{...said('one', 0), messageId: 'm'}],
    });

    const folder = join(dir, 'threads', 'runs');
    chmodSync(folder, 0o500);
    await assert.rejects(
      Promise.resolve(
        runs.append('t', 'h/p/1', seq + 1, {entries: [said('two', 1)]}),
      ),
    );

    chmodSync(folder, 0o700);
    assert.equal(
      await runs.put('t', {messageId: 'later', body: null}, 'h'),
      true,
    );

    const again = fileStorage(dir).threadLog.runs;
    assert.deepEqual(
      (await again.inbox('t')).map(i => i.messageId),
      ['later'],
    );
  },
);

test('switching where data is kept does not wake a turn cut off long ago', async () => {
  const from = local(memoryStorage());
  const {runs} = from.storage.threadLog;
  await runs.put('t', {messageId: 'm', body: null}, 'h');
  const {seq} = (await runs.take('t', 'h/p/1', 'h'))!;
  await runs.append('t', 'h/p/1', seq, {
    entries: [{...said('hi', 0), messageId: 'm'}],
  });

  const now = Date.now;
  Date.now = () => now() + 3 * 24 * 3_600_000;

  try {
    const to = memoryStorage();
    await copyStorage(from.storage, to);
    assert.equal((await to.threadLog.runs.entries('t')).length > 0, true);
    assert.deepEqual(await to.threadLog.runs.work('h', 3_600_000), []);
  } finally {
    Date.now = now;
  }
});

test(
  'a run file that cannot be opened does not keep the other threads from going on',
  {skip: process.platform === 'win32' || process.getuid?.() === 0},
  async t => {
    const dir = mkdtempSync(join(tmpdir(), 'werk-unreadable-'));
    t.after(() => rmSync(dir, {recursive: true, force: true}));
    const {runs} = fileStorage(dir).threadLog;
    for (const id of ['a', 'b'])
      assert.ok(await runs.put(id, {messageId: id, body: null}, 'here'));
    chmodSync(join(dir, 'threads', 'runs', 'a.json'), 0);

    const again = fileStorage(dir).threadLog.runs;
    assert.deepEqual(await again.work('here', 60_000), ['b']);
    await again.disown('p');
    await assert.rejects(again.run('a'), /EACCES/);
  },
);

test('a refusal is remembered when the call then needs a folder, and forgotten when it asks something else instead', () => {
  const call = {
    role: 'assistant' as const,
    content: [
      {type: 'tool-call' as const, toolCallId: 'c', toolName: 'x', input: {}},
    ],
  };

  const exec = (command: string) => ({kind: 'exec' as const, command});
  const asks = (requestId: string, seq: number, action: object) => ({
    kind: 'question' as const,
    events: [
      {
        type: 'approval.request',
        sessionId: 's',
        seq,
        requestId,
        callId: 'c',
        action,
      },
    ] as unknown as CoreEvent[],
  });

  const asked = (action: object) =>
    foldThread({history: [], events: []}, [
      {
        kind: 'reply',
        checkpoint: {at: 0, messages: [call], pending: []},
        events: [
          {type: 'turn.started', sessionId: 's', seq: 0, text: 'go'},
        ] as unknown as CoreEvent[],
      },
      asks('first', 1, exec('rm')),
      {
        kind: 'answer',
        events: [
          {
            type: 'approval.resolved',
            sessionId: 's',
            seq: 2,
            requestId: 'first',
            approved: false,
          },
        ] as unknown as CoreEvent[],
      },
      asks('second', 3, action),
    ]).open?.asked?.map(a => a.requestId);

  assert.deepEqual(asked({kind: 'external', path: '/a/b', directory: '/a'}), [
    'first',
    'second',
  ]);

  assert.deepEqual(asked(exec('ls')), ['second']);
});

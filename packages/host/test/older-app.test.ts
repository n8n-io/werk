import assert from 'node:assert/strict';
import {
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {after, describe, test} from 'node:test';

import type {CoreEvent} from '@n8n-werk/protocol';

import {openLocalPostgres} from '../src/data/pg/local-pg.ts';
import {migrate} from '../src/data/pg/migrations.ts';
import {pgStorage} from '../src/data/pg/pg-storage.ts';
import type {Sql} from '../src/data/pg/sql.ts';
import {dispatchStorageRpc} from '../src/data/remote-storage.ts';
import {foldThread, type LogEntry} from '../src/data/runs/log-entry.ts';
import {
  FileThreadLog,
  type ThreadLog,
} from '../src/stores/workspace/thread-log.ts';
import type {JournalEntry} from '../src/threads/thread-recovery.ts';
import {sharePostgresForFile} from './shared-postgres.ts';

sharePostgresForFile();

const dirs: string[] = [];
const open: Sql[] = [];

after(async () => {
  for (const sql of open) await sql.close();
  for (const dir of dirs) rmSync(dir, {recursive: true, force: true});
});

const started = (seq: number) =>
  ({type: 'turn.started', sessionId: 's', seq}) as unknown as CoreEvent;

const user = (text: string) => ({role: 'user' as const, content: text});

const step = (text: string, at: number): LogEntry => ({
  kind: 'message',
  checkpoint: {at, messages: [user(text)], pending: []},
  events: [started(at)],
});

const journaled = (text: string, at: number) =>
  ({
    checkpoint: {at, messages: [user(text)], pending: []},
    events: [started(at)],
  }) as JournalEntry;

const PLACE = 'laptop';
const OWNER = `${PLACE}/process/run`;
const item = (messageId: string) => ({messageId, body: null});

/** What the older app writes over the thread's file. */
const olderFile = (text: string) =>
  JSON.stringify({history: [user(text)], events: []});

function files() {
  const dir = mkdtempSync(join(tmpdir(), 'older-app-'));
  dirs.push(dir);

  return {dir, open: () => new FileThreadLog(dir)};
}

async function cutOff(log: Pick<ThreadLog, 'runs'>) {
  await log.runs.put('t', item('m1'), PLACE);
  const {seq} = (await log.runs.take('t', OWNER, PLACE))!;
  await log.runs.append('t', OWNER, seq, {entries: [step('cut off', 0)]});
}

const said = async (log: Pick<ThreadLog, 'runs' | 'read'>) =>
  foldThread(await log.read('t'), await log.runs.entries('t')).history.map(
    m => m.content,
  );

describe('files an older app went on with', () => {
  test('what it saved is the conversation, and the open turn is set aside', async () => {
    const {dir, open: reopen} = files();
    writeFileSync(join(dir, 't.json'), olderFile('before logs'));
    const log = reopen();
    await log.runs.put('t', item('m1'), PLACE);
    const {seq} = (await log.runs.take('t', OWNER, PLACE))!;
    await log.runs.append('t', OWNER, seq, {entries: [step('cut off', 1)]});
    assert.deepEqual(await said(reopen()), ['before logs', 'cut off']);

    writeFileSync(join(dir, 't.json'), olderFile('from the older app'));
    const later = reopen();
    assert.equal((await later.runs.run('t'))?.state, 'idle');
    assert.deepEqual(await said(later), ['from the older app']);
    const aside = readdirSync(join(dir, 'runs')).find(n =>
      n.includes('.replaced-'),
    );

    assert.ok(aside);
    assert.match(readFileSync(join(dir, 'runs', aside), 'utf8'), /cut off/);
  });

  test('so is a turn it only started', async () => {
    const {dir, open: reopen} = files();
    await cutOff(reopen());
    writeFileSync(
      join(dir, 't.journal.jsonl'),
      `${JSON.stringify(journaled('older turn', 0))}\n`,
    );

    const later = reopen();
    assert.equal((await later.runs.run('t'))?.state, 'idle');
    await later.runs.put('t', item('m2'), PLACE);
    assert.ok(await later.runs.take('t', OWNER, PLACE));
    assert.deepEqual(await said(later), ['older turn']);
  });

  test('without one, the open turn is kept', async () => {
    const {open: reopen} = files();
    await cutOff(reopen());
    const later = reopen();
    assert.equal((await later.runs.run('t'))?.state, 'running');
    assert.deepEqual(await said(later), ['cut off']);
  });
});

describe('a database an older app went on with', () => {
  const database = async (accountId: string) => {
    const sql = await openLocalPostgres();
    open.push(sql);
    await migrate(sql);
    const storage = () => pgStorage(sql, {accountId}).threadLog;

    /** As the older app saves a thread, asking nobody. */
    const older = () =>
      sql.query(
        `insert into thread_logs (account_id, thread_id, version, size) values ($1, 't', nextval('versions'), 1)
         on conflict (account_id, thread_id) do update set version = excluded.version`,
        [accountId],
      );

    return {sql, storage, older};
  };

  test('on a computer it is never refused, even right after a crash', async () => {
    const {storage, older} = await database('local');
    await cutOff(storage());
    await older();
    assert.equal((await storage().runs.run('t'))?.state, 'idle');
    assert.deepEqual(await storage().runs.entries('t'), []);
  });

  test('in the cloud it is refused while somebody runs the thread', async () => {
    const {sql, storage, older} = await database('acct');
    await cutOff(storage());
    await assert.rejects(older(), /continued somewhere else/);
    assert.equal((await storage().runs.run('t'))?.state, 'running');
    await sql.query('update thread_runs set owner_until = 0');
    await older();
    assert.equal((await storage().runs.run('t'))?.state, 'idle');
  });

  test('in the cloud it goes on after a crash of the newer app on the same computer', async () => {
    const {sql, storage, older} = await database('acct');
    await cutOff(storage());
    const ask = (host: string) =>
      dispatchStorageRpc(
        pgStorage(sql, {accountId: 'acct'}),
        'threadLog.acquireLease',
        ['t', host, 45_000],
      );

    assert.equal(await ask('other'), false);
    await assert.rejects(older(), /continued somewhere else/);
    assert.equal(await ask(PLACE), true);
    await older();
    assert.equal((await storage().runs.run('t'))?.state, 'idle');
  });

  test('its cut-off turn is taken in while its lease still runs', async () => {
    const {sql, storage} = await database('local');
    await storage().appendJournal('t', journaled('older turn', 0));
    await sql.query(
      `insert into thread_leases (account_id, thread_id, owner, expires_at)
       values ('local', 't', $1, floor(extract(epoch from clock_timestamp()) * 1000)::bigint + 45000)`,
      [PLACE],
    );

    const log = storage();
    await log.runs.put('t', item('m1'), PLACE);
    const {seq} = (await log.runs.take('t', OWNER, PLACE))!;
    await log.runs.append('t', OWNER, seq, {entries: [step('now', 1)]});
    assert.deepEqual(await said(storage()), ['older turn', 'now']);
  });
});

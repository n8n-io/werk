import assert from 'node:assert/strict';
import {after, before, test} from 'node:test';
import {setTimeout as wait} from 'node:timers/promises';

import {openLocalPostgres} from '../src/data/pg/local-pg.ts';
import {migrate} from '../src/data/pg/migrations.ts';
import {PgThreadLog} from '../src/data/pg/pg-storage.ts';
import type {Sql} from '../src/data/pg/sql.ts';
import type {ThreadData} from '../src/stores/workspace/types.ts';

let sql: Sql;

before(async () => {
  sql = await openLocalPostgres();
  await migrate(sql);
});

after(() => sql.close());

/** The database, with some of what goes to it watched or slowed down. */
const through = (over: Partial<Sql>): Sql => ({
  query: (text, params) => sql.query(text, params),
  exec: text => sql.exec(text),
  transaction: fn => sql.transaction(fn),
  close: async () => {},
  ...over,
});

/** A user message as the app saves it: what it told the model has the date in it, ahead of what seldom changes. */
const user = (turn: number) => ({
  role: 'user',
  content: `question ${turn}`,
  providerOptions: {
    rokura: {
      at: 1_760_000_000_000 + turn * 86_400_000,
      context: {Environment: `day ${turn >> 1}`, Skills: 'S', Catalog: 'C'},
    },
  },
});

const answer = (text: unknown) => ({role: 'assistant', content: `${text}`});

const turnEvents = (seq: number) => [
  {type: 'turn.started', seq, text: 'question'},
  {type: 'turn.finished', seq: seq + 1, status: 'completed'},
];

const turns = Array.from({length: 40}, (_, i) => i);

/** A thread of `n` turns, with two messages and two events each. */
const thread = (n: number) =>
  ({
    history: turns.slice(0, n).flatMap(i => [user(i), answer(i)]),
    events: turns.slice(0, n).flatMap(i => turnEvents(i * 2)),
  }) as unknown as ThreadData;

/** Saves the thread's `n`-th turn the way a run does: takes the thread, and adds to it from message `at` on. */
async function turn(
  log: PgThreadLog,
  id: string,
  n: number,
  events: unknown[] = turnEvents(n * 2),
  at = n * 2,
): Promise<void> {
  const owner = `h/p/${n}`;
  const messageId = `m${n}`;
  const checkpoint = {at, messages: [user(n), answer(n)], pending: []};
  await log.runs.put(id, {messageId, body: null}, 'h');
  const claim = await log.runs.take(id, owner, 'h');

  const saved = await log.runs.append(id, owner, claim!.seq, {
    entries: [{kind: 'message', messageId, checkpoint, events}, {kind: 'end'}],
    release: 'finish',
  } as never);

  assert.equal(saved, 'saved');
}

/** Everything kept of a thread. */
const rows = async (id: string) => ({
  messages: await sql.query<{idx: number}>(
    `select idx, hash, body::text, search_text, turn_num, occurred_at::text
     from thread_messages where thread_id = $1 order by idx`,
    [id],
  ),
  events: await sql.query(
    'select idx, hash, body::text, seq::text from thread_events where thread_id = $1 order by idx',
    [id],
  ),
});

/** Checks that a thread's rows are what saving `data` at once, as a new thread, gives. */
async function assertKept(id: string, data: ThreadData): Promise<void> {
  await new PgThreadLog(sql).write(`${id}-once`, data);
  assert.deepEqual(await rows(id), await rows(`${id}-once`));
}

/** The messages that `save` writes, by position: Postgres stamps a row with the transaction that wrote it. */
async function writtenBy(id: string, save: () => Promise<void>) {
  const stamps = async () =>
    (
      await sql.query<{x: string}>(
        'select xmin::text as x from thread_messages where thread_id = $1 order by idx',
        [id],
      )
    ).map(r => r.x);

  const before = await stamps();
  await save();

  return (await stamps()).flatMap((x, i) => (x === before[i] ? [] : [i]));
}

test('changing an early message of a loaded thread writes that one, not all after it', async () => {
  await new PgThreadLog(sql).write('early', thread(12));
  // A new log, as after a restart: it holds nothing of what was written.
  const log = new PgThreadLog(sql);
  const data = await log.read('early');
  data.history[3] = answer('edited') as never;
  assert.deepEqual(
    await writtenBy('early', () => log.write('early', data)),
    [3],
  );

  // Without this question, every later message is in an earlier turn.
  data.history[4] = answer('no question') as never;
  await log.write('early', data);
  await assertKept('early', data);
});

test('the end of a turn goes on from what the last one saved, without reading the thread again', async () => {
  let reads = 0;

  const query: Sql['query'] = (text, params) => {
    if (text.includes('string_agg(body')) reads++;

    return sql.query(text, params);
  };

  // No room to keep any thread's text, as for one bigger than the whole budget.
  const log = new PgThreadLog(through({query}), 0);
  await log.write('long', thread(20));
  await turn(log, 'long', 20);
  assert.deepEqual(
    await writtenBy('long', () => turn(log, 'long', 21)),
    [42, 43],
  );

  assert.equal(reads, 0);
  await assertKept('long', thread(22));
});

test('a slow read that ends after a turn was saved does not take that turn out of the next one', async () => {
  let release = () => {};

  const hold = new Promise<void>(r => (release = r));
  let holding = false;
  let held = 0;

  const query: Sql['query'] = async (text, params) => {
    const found = await sql.query(text, params);
    if (holding && text.includes('string_agg(body') && held++ < 2) await hold;

    return found as never;
  };

  // Room for one of the two threads, so that reading the first goes to the database.
  const log = new PgThreadLog(through({query}), 5_500);
  await log.write('slow', thread(10));
  await turn(log, 'slow', 10);
  await log.write('other', thread(14));

  holding = true;
  const reading = log.read('slow');
  while (held < 2) await wait(1);
  await turn(log, 'slow', 11);
  release();
  await reading;
  await turn(log, 'slow', 12);
  await assertKept('slow', thread(13));
  assert.deepEqual(await log.read('slow'), thread(13));
});

test('a save and any other change to its thread wait for each other', async () => {
  // It hears late that a change is saved, when one that waited for it may already be under way.
  const transaction: Sql['transaction'] = async fn => {
    const result = await sql.transaction(fn);
    await wait(5);

    return result;
  };

  const log = new PgThreadLog(through({transaction}));
  const base = thread(12);
  const patch = {
    msgFrom: 0,
    evtFrom: 0,
    messages: thread(3).history.map(body => ({body})),
    events: thread(3).events,
  };

  const changes: Record<string, (id: string) => Promise<unknown>> = {
    save: id => log.write(id, {...base, history: base.history.slice(0, 5)}),
    remove: id => log.remove(id),
    journal: id => log.clearJournal(id),
    batch: id => log.writeBatch([{id, data: thread(3)}]),
    patch: id => log.writePatch(id, patch as never),
  };

  for (const [name, change] of Object.entries(changes))
    for (let i = 0; i < 12; i++) {
      const id = `wait-${name}-${i}`;
      await log.write(id, base);
      await log.appendJournal(id, {events: []} as never);
      // One that writes every row again, or one that only adds; and either may come first.
      const history =
        i % 4 < 2
          ? base.history.slice(1)
          : [...base.history, ...thread(1).history];

      const both = [() => log.write(id, {...base, history}), () => change(id)];
      if (i % 2) both.reverse();
      await Promise.all(both.map(f => f()));

      const idx = (await rows(id)).messages.map(r => r.idx);
      assert.deepEqual(idx, [...idx.keys()], id);
      assert.equal((await log.read(id)).history.length, idx.length, id);
    }
});

test('a save that hears of its commit after a later one did is not taken for the last', async () => {
  for (const [shared, patched] of [
    [false, false],
    [true, false],
    [true, true],
  ] as const) {
    let hear = () => {};

    const heard = new Promise<void>(r => (hear = r));
    let committed: (() => void) | undefined;

    const transaction: Sql['transaction'] = async fn => {
      const tell = committed;
      committed = undefined;
      const result = await sql.transaction(fn);
      tell?.();
      if (tell) await heard;

      return result;
    };

    const id = `late-${shared}-${patched}`;
    const log = new PgThreadLog(through({transaction}), 0, 'local', shared);
    const data = thread(6);
    const but = (at: number, text: string): ThreadData => ({
      ...data,
      history: data.history.with(at, answer(text) as never),
    });

    await log.write(id, data);
    const saved = new Promise<void>(r => (committed = r));
    const early = log.write(id, but(1, 'early'));
    await saved;
    await log.write(id, but(3, 'late'));
    hear();
    await early;
    assert.deepEqual(await log.read(id), but(3, 'late'));
    const [kept] = await sql.query<{v: string}>(
      'select version::text as v from thread_logs where thread_id = $1',
      [id],
    );

    assert.equal(await log.version(id), Number(kept!.v));

    // One that only adds, here nothing, says of the rest that it stays as it is.
    const end = {msgFrom: 12, evtFrom: 12, messages: [], events: []};
    if (patched)
      await log.writePatch(id, {...end, baseVersion: Number(kept!.v)});

    // It takes out what the later one changed, which the early one knew nothing of.
    await log.write(id, but(5, 'last'));
    await assertKept(id, but(5, 'last'));
    await turn(log, id, 6);
    await assertKept(id, {
      ...thread(7),
      history: [...but(5, 'last').history, ...thread(7).history.slice(12)],
    });
  }
});

test('going back in a thread takes out what another instance added to it', async () => {
  // With no room for text, neither is told by it that the other saved the thread.
  const [a, b] = [1, 2].map(() => new PgThreadLog(sql, 0, 'local', true));
  await a!.write('shared', thread(6));
  const {history, events} = thread(8);
  history[11] = answer('changed') as never;
  await b!.write('shared', {history, events});
  await a!.write('shared', thread(6));
  await assertKept('shared', thread(6));
});

test('turns saved one after another keep what they would when each starts from the saved thread', async () => {
  let seed = 11;

  const random = (n: number) => {
    seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;

    return Math.floor((seed / 2_147_483_648) * n);
  };

  const log = new PgThreadLog(sql);
  const calls = [{callId: 'call', tool: 'run_command'}];

  for (let n = 0; n < 150; n++) {
    const {history, events: saved} = await new PgThreadLog(sql).read('read');
    let seq = (saved.at(-1)?.seq ?? -1) + 1;

    const events = Array.from({length: random(5)}, () => {
      // A new call, or one of an earlier turn: a background command, or one that was cut off.
      if (random(5) === 0)
        calls.push({
          callId: `call-${n}${random(4) ? '' : 'x'.repeat(80)}`,
          tool: random(3) ? 'run_command' : 'show_page',
        });
      const {callId, tool} = calls.at(-1 - random(Math.min(2, calls.length)))!;
      const output = random(2) ? {output: 'all'} : {};

      const event = [
        {type: 'turn.started', text: 'q'},
        {type: 'assistant.delta', text: 'some '},
        {type: 'tool.started', callId, tool},
        {type: 'tool.started', callId, tool, input: {}},
        {type: 'tool.output', callId, chunk: 'some '},
        {type: 'tool.output', callId, chunk: 'more '},
        {type: 'tool.finished', callId, ok: true, ...output},
        {type: 'job.updated', callId, jobId: 'j', state: 'ended', ...output},
      ][random(8)];

      return {...event, seq: seq++};
    });

    // Now and then it goes back to an earlier point first.
    const at = random(8) ? history.length : random(history.length + 1);
    await turn(log, 'kept', n, events, at);
    await turn(new PgThreadLog(sql), 'read', n, events, at);
    assert.deepEqual(await rows('kept'), await rows('read'), `turn ${n}`);
  }
});

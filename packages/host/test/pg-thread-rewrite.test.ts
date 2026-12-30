import assert from 'node:assert/strict';
import {after, before, test} from 'node:test';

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

const DAY = 24 * 60 * 60_000;

/** A user message as the app saves it: what it told the model has the date in it, ahead of what seldom changes. */
const user = (turn: number, text = `question ${turn}`) => ({
  role: 'user',
  content: text,
  providerOptions: {
    rokura: {
      at: 1_760_000_000_000 + turn * DAY,
      context: {Environment: `day ${turn >> 1}`, Skills: 'S', Catalog: 'C'},
    },
  },
});

const answer = (text: string) => ({role: 'assistant', content: text});

function thread(turns: number): ThreadData {
  const history: unknown[] = [];
  const events: unknown[] = [];

  for (let i = 0; i < turns; i++) {
    history.push(user(i), answer(`answer ${i}`));
    events.push(
      {type: 'turn.started', seq: i * 3, text: `question ${i}`},
      {type: 'assistant.delta', seq: i * 3 + 1, text: `answer ${i}`},
      {type: 'turn.finished', seq: i * 3 + 2, status: 'completed'},
    );
  }

  return {history, events} as ThreadData;
}

/** When each row was last written, by position: Postgres stamps a row with the transaction that did. */
const stamps = async (table: string, id: string) =>
  (
    await sql.query<{x: string}>(
      `select xmin::text as x from ${table} where thread_id = $1 order by idx`,
      [id],
    )
  ).map(r => r.x);

const written = (from: readonly string[], to: readonly string[]) =>
  to.flatMap((x, i) => (x === from[i] ? [] : [i]));

/** Everything kept of a thread's rows, to compare one saved in steps with one saved at once. */
const rows = async (id: string) => ({
  messages: await sql.query(
    `select idx, hash, body::text, search_text, turn_num, occurred_at::text from thread_messages
     where thread_id = $1 order by idx`,
    [id],
  ),
  events: await sql.query(
    'select idx, hash, body::text, seq::text from thread_events where thread_id = $1 order by idx',
    [id],
  ),
});

test('saving a thread that was just loaded writes none of its rows again', async () => {
  await new PgThreadLog(sql).write('same', thread(12));
  const messages = await stamps('thread_messages', 'same');
  const events = await stamps('thread_events', 'same');

  // A new log, as after a restart: it holds nothing of what was written.
  const log = new PgThreadLog(sql);
  await log.write('same', await log.read('same'));

  assert.deepEqual(
    written(messages, await stamps('thread_messages', 'same')),
    [],
  );

  assert.deepEqual(written(events, await stamps('thread_events', 'same')), []);
});

test('changing an early message writes that one, not all after it', async () => {
  await new PgThreadLog(sql).write('early', thread(12));
  const before = await stamps('thread_messages', 'early');
  const log = new PgThreadLog(sql);
  const {history, events} = await log.read('early');
  history[3] = answer('edited') as never;
  await log.write('early', {history, events});

  assert.deepEqual(
    written(before, await stamps('thread_messages', 'early')),
    [3],
  );

  const fresh = await new PgThreadLog(sql).read('early');
  assert.deepEqual(fresh, {history, events});
});

test('messages that stay get the turn and time that follow from what changed before them', async () => {
  const data = thread(6);
  await new PgThreadLog(sql).write('turns', data);
  const log = new PgThreadLog(sql);
  const {history, events} = await log.read('turns');
  // A question becomes part of the answer before it, so every later message is one turn earlier.
  history[4] = answer('not a question') as never;
  await log.write('turns', {history, events});
  await new PgThreadLog(sql).write('turns-once', {history, events});

  assert.deepEqual(await rows('turns'), await rows('turns-once'));
  const last = await log.readTurnWindow('turns', 5);
  assert.equal(last?.totalTurns, 5);
  assert.equal(last?.messages.length, 2);
});

test('a thread saved through any changes has the rows it would have saved at once', async () => {
  let seed = 7;

  const random = (n: number) => {
    seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;

    return Math.floor((seed / 2_147_483_648) * n);
  };

  let log = new PgThreadLog(sql);
  let data = thread(8);
  await log.write('steps', data);

  for (let step = 0; step < 60; step++) {
    // Now and then the app restarts, or lost what it held.
    if (random(4) === 0) {
      log = new PgThreadLog(sql);
      data = await log.read('steps');
    }

    const history = [...data.history] as unknown[];
    let events = [...data.events] as {seq: number}[];
    const at = random(history.length);

    switch (random(5)) {
      case 0:
        history[at] = answer(`edited ${step}`);
        break;
      case 1:
        history[at] = user(step, `asked again ${step}`);
        break;
      case 2:
        history.splice(at, random(3));
        events = events.slice(0, events.length - random(4));
        break;
      case 3:
        history.splice(at, 0, answer(`put in ${step}`));
        break;

      default: {
        const seq = (events.at(-1)?.seq ?? 0) + 1;
        history.push(user(step), answer(`more ${step}`));
        events.push(
          {type: 'turn.started', seq, text: 'more'} as never,
          {type: 'turn.finished', seq: seq + 1, status: 'completed'} as never,
        );
      }
    }

    data = {history, events} as unknown as ThreadData;
    await log.write('steps', data);
    const once = `once-${step}`;
    const other = new PgThreadLog(sql);
    await other.write(once, data);
    assert.deepEqual(await rows('steps'), await rows(once), `step ${step}`);
    assert.equal(await log.size('steps'), await other.size(once));
  }
});

test('the end of a turn goes on from what the last one saved, without reading the thread again', async () => {
  const seen: string[] = [];
  const watched: Sql = {
    query: (text, params) => {
      seen.push(text);

      return sql.query(text, params);
    },
    exec: text => sql.exec(text),
    transaction: fn => sql.transaction(fn),
    close: async () => {},
  };

  // No room to keep any thread's text, as for one bigger than the whole budget.
  const log = new PgThreadLog(watched, 0);
  await log.write('long', thread(20));

  const turn = async (n: number) => {
    await log.runs.put('long', {messageId: `m${n}`, body: null}, 'h');
    const claim = await log.runs.take('long', `h/p/${n}`, 'h');
    const seq = 60 + n * 2;
    const at = 40 + n * 2;

    const saved = await log.runs.append('long', `h/p/${n}`, claim!.seq, {
      entries: [
        {
          kind: 'message',
          messageId: `m${n}`,
          checkpoint: {
            at,
            messages: [user(20 + n), answer(`turn ${n}`)],
            pending: [],
          },
          events: [
            {type: 'turn.started', seq, text: 'q'},
            {type: 'turn.finished', seq: seq + 1, status: 'completed'},
          ],
        },
        {kind: 'end'},
      ],
      release: 'finish',
    } as never);

    assert.equal(saved, 'saved');
  };

  await turn(0);
  const before = await stamps('thread_messages', 'long');
  seen.length = 0;
  await turn(1);
  assert.equal(seen.filter(q => q.includes('string_agg(body')).length, 0);
  assert.deepEqual(
    written(before, await stamps('thread_messages', 'long')),
    [42, 43],
  );

  const {history, events} = await new PgThreadLog(sql).read('long');
  assert.equal(history.length, 44);
  assert.equal(events.length, 64);
  await new PgThreadLog(sql).write('long-once', {history, events});
  assert.deepEqual(await rows('long'), await rows('long-once'));
});

/** Saves a turn the way a run does: takes the thread, and adds these messages and events to it. */
async function turn(
  log: PgThreadLog,
  id: string,
  n: number,
  checkpoint: {at: number; messages: unknown[]},
  events: unknown[],
): Promise<void> {
  const owner = `h/p/${n}`;
  await log.runs.put(id, {messageId: `m${n}`, body: null}, 'h');
  const claim = await log.runs.take(id, owner, 'h');

  const saved = await log.runs.append(id, owner, claim!.seq, {
    entries: [
      {
        kind: 'message',
        messageId: `m${n}`,
        checkpoint: {...checkpoint, pending: []},
        events,
      },
      {kind: 'end'},
    ],
    release: 'finish',
  } as never);

  assert.equal(saved, 'saved');
}

const turnEvents = (seq: number, text: string) => [
  {type: 'turn.started', seq, text},
  {type: 'turn.finished', seq: seq + 1, status: 'completed'},
];

test('a slow read that ends after a turn was saved does not take that turn out of the next one', async () => {
  let hold: Promise<void> | undefined;
  let held = 0;
  const slow: Sql = {
    query: async (text, params) => {
      const rows = await sql.query(text, params);

      if (hold && held < 2 && text.includes('string_agg(body')) {
        held++;
        await hold;
      }

      return rows as never;
    },
    exec: text => sql.exec(text),
    transaction: fn => sql.transaction(fn),
    close: async () => {},
  };

  // Room for one of the two threads, so that reading the first goes to the database.
  const log = new PgThreadLog(slow, 6_000);
  await log.write('slow', thread(10));
  await turn(
    log,
    'slow',
    0,
    {at: 20, messages: [user(10)]},
    turnEvents(30, 'a'),
  );

  await log.write('other', thread(14));

  let release = () => {};

  hold = new Promise(r => (release = r));
  const reading = log.read('slow');
  while (held < 2) await new Promise(r => setImmediate(r));
  await turn(
    log,
    'slow',
    1,
    {at: 21, messages: [user(11)]},
    turnEvents(32, 'b'),
  );

  hold = undefined;
  release();
  await reading;
  await turn(
    log,
    'slow',
    2,
    {at: 22, messages: [user(12)]},
    turnEvents(34, 'c'),
  );

  const kept = await new PgThreadLog(sql).read('slow');
  assert.equal(kept.history.length, 23);
  assert.equal(kept.events.length, 36);
  assert.deepEqual(await log.read('slow'), kept);
});

test('two saves of a thread at once leave it as one of them has it', async () => {
  const log = new PgThreadLog(sql);
  const base = thread(6);
  const {history, events} = base;
  const shorter = {events, history: history.slice(0, 5)} as ThreadData;

  const longer = {
    events,
    history: [...history, user(6), answer('end')],
  } as ThreadData;

  for (let i = 0; i < 5; i++) {
    await log.write('twice', base);
    const saves = [shorter, longer].map(d => log.write('twice', d));
    await Promise.all(saves);
    const kept = await log.read('twice');
    const last = kept.history.length === 5 ? shorter : longer;
    await new PgThreadLog(sql).write(`twice-${i}`, last);
    assert.deepEqual(await rows('twice'), await rows(`twice-${i}`));
  }
});

test('a save and any other change to its thread wait for each other', async () => {
  const log = new PgThreadLog(sql);
  const base = thread(12);
  // Differs from the first message on, so every row is written again.
  const other = {...base, history: base.history.slice(1)} as ThreadData;
  const patch = {
    msgFrom: 0,
    evtFrom: 0,
    messages: base.history.map(body => ({body})),
    events: base.events,
  };

  const changes: Record<string, (id: string) => Promise<unknown>> = {
    remove: id => log.remove(id),
    journal: id => log.clearJournal(id),
    batch: id => log.writeBatch([{id, data: base}]),
    patch: id => log.writePatch(id, patch as never),
  };

  for (const [name, change] of Object.entries(changes))
    for (let i = 0; i < 12; i++) {
      const id = `wait-${name}-${i}`;
      await log.write(id, base);
      // Either may come first.
      const both = [() => log.write(id, other), () => change(id)];
      if (i % 2) both.reverse();
      await Promise.all(both.map(f => f()));

      const idx = (await rows(id)).messages.map(r => r.idx);
      assert.deepEqual(idx, [...idx.keys()], id);
      assert.equal((await log.read(id)).history.length, idx.length, id);
    }
});

test('an instance saves over what another one changed since', async () => {
  // With no room for text, neither is told by it that the other saved the thread.
  const [a, b] = [1, 2].map(() => new PgThreadLog(sql, 0, 'local', true));
  await a!.write('shared', thread(6));
  await a!.read('shared');

  // The other edits an early message and drops what followed.
  const {version} = (await b!.writePatch('shared', {
    baseVersion: Number(await b!.version('shared')),
    msgFrom: 4,
    evtFrom: 6,
    messages: [
      {body: user(2, 'edited'), searchText: 'edited', turnNum: 3},
      {body: answer('new'), searchText: 'new', turnNum: 3},
    ],
    events: turnEvents(6, 'edited'),
  } as never)) as {version: number};

  assert.ok(version > 0);
  const {history, events} = await a!.read('shared');
  assert.equal(history.length, 6);

  const next = {
    history: [...history, user(3), answer('after')],
    events: [...events, ...turnEvents(8, 'after')],
  } as ThreadData;

  await a!.write('shared', next);
  await new PgThreadLog(sql).write('shared-once', next);
  assert.deepEqual(await rows('shared'), await rows('shared-once'));

  // The other adds a turn; going back to before it here takes all of it out.
  await b!.write('shared', {
    history: [...next.history.slice(0, 7), answer('changed'), user(4)],
    events: [...next.events, ...turnEvents(10, 'other')],
  } as ThreadData);

  const back = {
    history: next.history.slice(0, 6),
    events: next.events.slice(0, 8),
  } as ThreadData;

  await a!.write('shared', back);
  await new PgThreadLog(sql).write('back-once', back);
  assert.deepEqual(await rows('shared'), await rows('back-once'));
});

test('events that follow one left out of the saved ones are kept', async () => {
  const log = new PgThreadLog(sql);
  await log.write('left-out', thread(1));
  const call = {callId: 'c', tool: 'run_command'};
  const late = {type: 'tool.output', ...call, chunk: 'late'};

  await turn(log, 'left-out', 0, {at: 2, messages: [user(1)]}, [
    {type: 'turn.started', seq: 3, text: 'a'},
    {type: 'tool.started', seq: 4, ...call, input: {}},
    {type: 'job.updated', seq: 5, ...call, state: 'ended', output: 'all'},
    {type: 'turn.finished', seq: 6, status: 'completed'},
    {...late, seq: 7},
  ]);

  const {events} = await new PgThreadLog(sql).read('left-out');
  assert.equal(events.at(-1)!.seq, 6);
  // Loaded again, the thread goes on from the last event it has.
  await turn(log, 'left-out', 1, {at: 3, messages: [user(2)]}, [
    ...turnEvents(7, 'b'),
    {...late, seq: 9},
  ]);

  const kept = await new PgThreadLog(sql).read('left-out');
  assert.deepEqual(
    kept.events.slice(-3).map(e => [e.type, e.seq]),
    [
      ['turn.finished', 6],
      ['turn.started', 7],
      ['turn.finished', 8],
    ],
  );
});

test('turns saved one after another keep what they would when each starts from the saved thread', async () => {
  let seed = 11;

  const random = (n: number) => {
    seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;

    return Math.floor((seed / 2_147_483_648) * n);
  };

  const log = new PgThreadLog(sql);
  await log.write('turns-kept', thread(4));
  await log.write('turns-read', thread(4));
  const calls: string[] = [];

  for (let n = 0; n < 50; n++) {
    const saved = await new PgThreadLog(sql).read('turns-read');
    let seq = (saved.events.at(-1)?.seq ?? -1) + 1;
    const events: unknown[] = [];
    const add = (e: object) => events.push({...e, seq: seq++});
    if (random(5) > 0) add({type: 'turn.started', text: `turn ${n}`});

    for (let i = random(6); i > 0; i--) {
      // Mostly a new call, at times one of an earlier turn: a background command, or one that was cut off.
      if (calls.length === 0 || random(3) > 0)
        calls.push(`call-${calls.length}${random(4) ? '' : 'x'.repeat(80)}`);
      const callId = calls.at(-1 - random(Math.min(3, calls.length)))!;
      const tool = random(5) ? 'run_command' : 'show_page';

      switch (random(8)) {
        case 0:
          add({type: 'tool.started', callId, tool});
          break;
        case 1:
        case 2:
          add({type: 'tool.started', callId, tool, input: {command: 'ls'}});
          break;
        case 3:
          add({type: 'tool.output', callId, chunk: 'some '});
          break;
        case 4:
          add({type: 'tool.finished', callId, ok: true, output: 'all'});
          break;
        case 5:
          add({type: 'tool.finished', callId, ok: true});
          break;
        case 6:
          add({
            type: 'job.updated',
            callId,
            jobId: callId,
            state: random(2) ? 'running' : 'ended',
            ...(random(2) && {output: 'end'}),
          });

          break;
        default:
          add({type: 'assistant.delta', text: `text ${seq}`});
      }
    }

    if (random(6) > 0) add({type: 'turn.finished', status: 'completed'});
    // Now and then it goes back to an earlier point first.
    const at = random(8) ? saved.history.length : random(saved.history.length);
    const checkpoint = {at, messages: [user(n), answer(`answer ${n}`)]};

    await turn(log, 'turns-kept', n, checkpoint, events);
    await turn(new PgThreadLog(sql), 'turns-read', n, checkpoint, events);
    assert.deepEqual(
      await rows('turns-kept'),
      await rows('turns-read'),
      `turn ${n}`,
    );

    if (random(3) === 0)
      assert.deepEqual(
        await log.read('turns-kept'),
        await new PgThreadLog(sql).read('turns-read'),
      );
  }
});

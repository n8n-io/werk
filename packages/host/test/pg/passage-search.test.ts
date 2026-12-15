import assert from 'node:assert/strict';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';

import {historyTool, memoryTools} from '@n8n-loop/core';

import {fixtureHistory} from '../../evals/memory/fixture-history';
import {LOCAL_PG_URL_ENV} from '../../src/data/pg/local-pg';
import {openStorage} from '../../src/data/pg/open-storage';
import {
  isPgStorage,
  pgStorage,
  type PgStorage,
} from '../../src/data/pg/pg-storage';
import {passageTools} from '../../src/memory/passage-search';
import type {History} from '../../src/stores/workspace/types';

type Result = Awaited<
  ReturnType<ReturnType<typeof passageTools>['searchPassages']>
>;
type Hit = Result['passages'][number];

function first(passages: Hit[]): Hit {
  const hit = passages[0];
  assert.ok(hit);

  return hit;
}

async function tools(db: PgStorage) {
  const caller = 'current';
  const live: History = [];
  const project = {memoryOff: false};
  const source = {
    id: 'saved',
    projectId: 'local',
    privateTo: false,
    reviewOf: false,
    startedBy: false,
  };

  const threads = [{id: caller, projectId: 'local'}, source];
  const blocked = new Set<string>();
  const bots = new Set<string>();
  const current = () => live;
  const {searchPassages, evidence} = passageTools({
    log: db.threadLog,
    caller,
    current,
    store: {
      threads,
      thread: id => threads.find(t => t.id === id),
      project: () => project,
    },
    ordinary: id => !blocked.has(id),
    bots: {ofThread: id => bots.has(id), ofProject: id => bots.has(id)},
  });

  const provider = await memoryTools({
    store: db.memories(() => []),
    threadId: caller,
    project: {kind: 'repo', remote: 'example.org/demo'},
    searchPassages,
  });

  const memory = provider.tools.memory;
  assert.ok(memory);
  const history = historyTool(current, {
    evidence,
    loadFull: async () => assert.fail('Unexpected full history read'),
  });

  const run = (
    query: string,
    passages: 'literal' | 'user' = 'user',
    subagent = false,
    cursor?: string,
  ) =>
    memory.run(
      {
        action: 'search',
        query,
        passages,
        ...(cursor && {passage_cursor: cursor}),
      },
      {subagent} as never,
    );

  async function search(
    query: string,
    mode: 'literal' | 'user' = 'user',
  ): Promise<Result> {
    const result = await run(query, mode);
    assert.ok(result.ok, result.output);

    return JSON.parse(result.output);
  }

  const reopen = (hit: Hit, subagent = false) =>
    history.run({evidence: hit.token}, {subagent} as never);

  async function verify(hit: Hit) {
    const result = await reopen(hit);
    assert.ok(result.ok, result.output);
    const {token, turn, quote} = hit;
    assert.deepEqual(JSON.parse(result.output), {token, turn, quote});
  }

  const save = (history: History, id = source.id) =>
    db.threadLog.write(id, fixtureHistory(history));

  return {
    live,
    project,
    source,
    blocked,
    bots,
    run,
    search,
    reopen,
    verify,
    save,
  };
}

async function open(dir: string) {
  assert.ok(
    !process.env[LOCAL_PG_URL_ENV]?.trim(),
    'Requires isolated local Postgres',
  );

  const {storage} = await openStorage(dir, true);
  assert.ok(isPgStorage(storage));

  return storage;
}

test('memory passage search → read_history evidence', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'loop-passages-'));
  let db: PgStorage;
  t.after(async () => {
    try {
      await db?.close();
    } finally {
      rmSync(dir, {recursive: true, force: true});
    }
  });

  db = await open(dir);
  const account = (accountId: string) => pgStorage(db.sql, {accountId});

  await t.test(
    'real user text survives generated context and steer reminders, never app or task origin',
    async () => {
      const db = account('session-shape');
      const {search, verify} = await tools(db);
      const prompts: History = [
        {role: 'user', content: 'Fuchsia report'},
        {
          role: 'user',
          content: 'Check receipts',
          providerOptions: {rokura: {steered: true}},
        },
      ];

      const {events} = fixtureHistory(prompts);
      const history: History = [
        {
          role: 'user',
          content: [
            {type: 'text', text: '<context>HiddenArea</context>'},
            {type: 'text', text: 'Fuchsia report'},
          ],
        },
        {
          role: 'user',
          content:
            'Check receipts\n\n<system_reminder>HiddenArea</system_reminder>',
          providerOptions: {rokura: {steered: true}},
        },
      ];

      await db.threadLog.write('saved', {history, events});
      const saved = first((await search('Fuchsia')).passages);
      assert.equal(saved.quote, 'Fuchsia report');
      await verify(saved);
      const steer = first((await search('receipts', 'literal')).passages);
      assert.equal(steer.quote, 'Check receipts');
      await verify(steer);
      assert.deepEqual((await search('HiddenArea', 'literal')).passages, []);
      await db.threadLog.write('saved', {
        history,
        events: events.map(e =>
          e.type === 'turn.steered'
            ? {...e, intent: {kind: 'task', fromId: 'bot', fromName: 'bot'}}
            : e,
        ),
      });

      assert.deepEqual((await search('Fuchsia')).passages, []);
      await db.threadLog.write('saved', {
        history: [
          {
            role: 'user',
            content: 'Fuchsia report',
            providerOptions: {rokura: {app: 'resume'}},
          },
        ],
        events: events.slice(0, 1),
      });

      assert.deepEqual((await search('Fuchsia')).passages, []);
    },
  );

  await t.test(
    'identical user updates defer, not erase, earlier repeats',
    async () => {
      const {save, run} = await tools(account('duplicates'));
      await save([
        {role: 'user', content: 'Spruce closed'},
        ...Array.from({length: 16}, () => ({
          role: 'user' as const,
          content: 'Spruce waiting',
        })),
      ]);

      const turns: number[] = [];
      let cursor: string | undefined;

      do {
        const p: Result = JSON.parse(
          (await run('Spruce', 'literal', false, cursor)).output,
        );

        turns.push(...p.passages.map(h => h.turn));
        cursor = p.next;
      } while (cursor && turns.length < 20);

      assert.deepEqual(turns.slice(0, 3), [17, 1, 16]);
      assert.equal(new Set(turns).size, 17);
    },
  );

  await t.test(
    'live discovery budgets messages separately from matches; a single repetitive log cannot bury another turn',
    async () => {
      const {live, search, verify} = await tools(account('large-live'));
      live.push({role: 'user', content: 'Flint active. UniqueReceipt-731.'});
      for (let i = 0; i < 999; i++)
        live.push({role: 'user', content: `Daily check ${i}`});
      const rare = await search('UniqueReceipt-731', 'literal');
      assert.equal(rare.passages[0]?.turn, 1);
      await verify(first(rare.passages));
      live.push({
        role: 'assistant',
        content: `Flint output ${'v'.repeat(500)}`.repeat(160),
      });

      const noisy = await search('Flint', 'literal');
      assert.equal(noisy.passages[0]?.turn, 1000);
      assert.equal(noisy.passages[1]?.turn, 1);
      assert.ok(noisy.incomplete);
      live.push({role: 'user', content: 'Z'.repeat(2_000_001)});
      assert.ok((await search('UniqueReceipt-731', 'literal')).incomplete);
    },
  );

  await t.test(
    'continuations reach past 50 saved and live turns and reject stale, foreign or malformed cursors',
    async () => {
      const {save, run, live, reopen} = await tools(account('pages'));
      const history: History = Array.from({length: 56}, (_, i) => ({
        role: 'user',
        content: `Indigo ${i}`,
      }));

      await save(history);
      live.push(...history);
      const seen = new Set<string>();
      let cursor: string | undefined;
      let initial = '';

      for (let i = 0; i < 14; i++) {
        const result = await run('Indigo', 'literal', false, cursor);
        assert.ok(result.ok);
        const data: Result = JSON.parse(result.output);
        for (const hit of data.passages)
          seen.add(`${hit.threadId}/${hit.turn}`);
        cursor = data.next;

        if (!i) {
          initial = cursor!;
          live.push({role: 'assistant', content: 'Next page'});
        }

        if (i === 13) assert.ok((await reopen(first(data.passages))).ok);
      }

      assert.equal(cursor, undefined);
      assert.equal(seen.size, 112);
      for (const [term, marker] of [
        ['Blue', initial],
        ['Indigo', 'not-a-marker'],
      ] as const)
        assert.equal((await run(term, 'literal', false, marker)).ok, false);
      live.push({role: 'user', content: 'Other'});
      assert.equal((await run('Indigo', 'literal', false, initial)).ok, false);
      live.pop();
      await save([...history, {role: 'user', content: 'Other'}]);
      assert.equal((await run('Indigo', 'literal', false, initial)).ok, false);
    },
  );

  await t.test(
    'missing, mismatched and delegated events stay invisible before ranking; restored versions invalidate tokens',
    async () => {
      const db = account('provenance');
      const {save, search, reopen} = await tools(db);
      const history: History = [
        {role: 'user', content: 'Marine source'},
        {role: 'user', content: 'Later'},
      ];

      await save(history);
      const hit = first((await search('Marine')).passages);
      const {events} = fixtureHistory(history);

      for (const invalid of [
        [],
        events.slice(1),
        [...events].reverse(),
        events.map((e, i) =>
          i ? e : {...e, intent: {kind: 'resume' as const}},
        ),
      ]) {
        await db.threadLog.write('saved', {history, events: invalid});
        assert.deepEqual(await search('Marine'), {
          passages: [],
          incomplete: false,
        });

        assert.equal((await reopen(hit)).ok, false);
      }

      await save(history);
      assert.equal((await reopen(hit)).ok, false);
      assert.equal((await search('Marine')).passages.length, 1);
    },
  );

  await t.test(
    'user mode ranks a correction above partial matches and excludes assistant decoys',
    async () => {
      const {save, search, verify} = await tools(account('ranking'));
      const correction = 'Correction: route tulip invoices to Lisbon instead.';
      await save([
        {role: 'user', content: 'Route tulip orders to Madrid.'},
        {role: 'assistant', content: 'Route tulip invoices to Rome.'},
        {role: 'user', content: correction},
        ...Array.from({length: 12}, () => ({
          role: 'user' as const,
          content: 'Other invoices',
        })),
      ]);

      const {passages, incomplete} = await search('tulip invoices');
      assert.equal(incomplete, true);
      assert.equal(passages.length, 8);
      assert.ok(passages.every(p => p.role === 'user'));
      assert.equal(passages[0]?.quote, correction);
      assert.equal(passages[0].turn, 2);
      await verify(passages[0]);
    },
  );

  await t.test(
    'current searches live history only and steered messages stay within their turn',
    async () => {
      const {save, search, verify, reopen, live} = await tools(account('live'));
      await save([{role: 'user', content: 'Quartz obsolete'}], 'current');
      live.push(
        {role: 'user', content: 'First'},
        {
          role: 'user',
          content: 'Quartz live',
          providerOptions: {rokura: {steered: true}},
        },
        {role: 'user', content: 'Next'},
      );

      const {passages} = await search('quartz');
      assert.equal(passages.length, 1);
      const hit = first(passages);
      assert.equal(hit.threadId, 'current');
      assert.equal(hit.quote, 'Quartz live');
      assert.equal(hit.turn, 1);
      await verify(hit);
      live.length = 0;
      assert.equal((await reopen(hit)).ok, false);
    },
  );

  await t.test(
    'literal finds deep retained output, not arguments, generated context or wildcard lookalikes',
    async () => {
      const {save, search, verify} = await tools(account('literal'));
      const needle = 'INV_42%[X]';
      const call = {toolName: 'lookup', toolCallId: 'lookup-1'};
      await save([
        {role: 'user', content: `<context>${needle}</context>Check invoices`},
        {
          role: 'user',
          content: 'Include archive',
          providerOptions: {rokura: {steered: true}},
        },
        {
          role: 'assistant',
          content: [{type: 'tool-call', ...call, input: {needle}}],
        },
        {
          role: 'tool',
          content: [
            {
              type: 'tool-result',
              ...call,
              output: {type: 'text', value: 'log '.repeat(12000) + needle},
            },
          ],
        },
        {role: 'user', content: 'INVZ42other[X] inv_42%[x]'},
      ]);

      const {passages} = await search(needle, 'literal');
      assert.equal(passages.length, 1);
      const hit = first(passages);
      assert.equal(hit.role, 'tool');
      assert.equal(hit.turn, 1);
      assert.ok(hit.quote.endsWith(needle) && hit.quote.length <= 360);
      await verify(hit);
      assert.deepEqual(
        (await search('archive')).passages.map(p => p.turn),
        [1],
      );
    },
  );

  await t.test(
    'a late output and two independent live and saved locations survive a follow-up search',
    async () => {
      const {save, search, live, verify} = await tools(account('late'));
      const call = {toolName: 'status', toolCallId: 'later'};
      const history: History = [
        {role: 'user', content: 'Find shipment'},
        {role: 'assistant', content: [{...call, type: 'tool-call', input: {}}]},
      ];

      await save(history);
      assert.deepEqual((await search('Box-837', 'literal')).passages, []);
      await save([
        ...history,
        {
          role: 'tool',
          content: [
            {
              ...call,
              type: 'tool-result',
              output: {
                type: 'text',
                value:
                  'Box-837 accepted' + ' '.repeat(35000) + 'Box-837 returned',
              },
            },
          ],
        },
      ]);

      live.push({role: 'user', content: 'Box-837 new address'});
      const hits = (await search('Box-837', 'literal')).passages;
      assert.deepEqual(
        hits.map(p => p.quote.trim()),
        ['Box-837 new address', 'Box-837 accepted', 'Box-837 returned'],
      );

      for (const hit of hits) await verify(hit);
      assert.deepEqual((await search('missing-spill', 'literal')).passages, []);
    },
  );

  await t.test(
    'matching thread IDs across accounts do not mix results or authorize tokens',
    async () => {
      const a = await tools(account('one'));
      const b = await tools(account('two'));
      await a.save([{role: 'user', content: 'Orchid blue'}]);
      await b.save([{role: 'user', content: 'Orchid yellow'}]);

      for (const mode of ['user', 'literal'] as const) {
        const {passages} = await a.search('Orchid', mode);
        assert.deepEqual(
          passages.map(p => p.quote),
          ['Orchid blue'],
        );

        await a.verify(first(passages));
        assert.equal((await b.reopen(first(passages))).ok, false);
        assert.deepEqual((await b.search('blue', mode)).passages, []);
      }

      await b.save([{role: 'user', content: 'Orchid blue'}]);
      assert.equal(
        (await b.reopen(first((await a.search('Orchid')).passages))).ok,
        false,
      );
    },
  );

  await t.test(
    'search and reopening enforce changing policy, leases and sanitized failures',
    async () => {
      const storage = account('policy');
      const {
        save,
        search,
        run,
        reopen,
        source,
        blocked,
        bots,
        project,
        verify,
      } = await tools(storage);

      await save([{role: 'user', content: 'Cobalt sample'}]);
      const hit = first((await search('cobalt')).passages);
      await verify(hit);
      const denied = await reopen(hit, true);
      assert.equal(denied.ok, false);
      const unavailable = await run('cobalt', 'user', true);
      assert.equal(unavailable.ok, false);
      assert.match(unavailable.output, /incomplete/i);
      assert.deepEqual(await run('abc', 'literal'), unavailable);

      for (const rule of [
        {privateTo: true},
        {reviewOf: true},
        {startedBy: true},
        {projectId: 'foreign'},
      ]) {
        const original = {...source};
        Object.assign(source, rule);
        assert.deepEqual((await search('cobalt')).passages, []);
        assert.deepEqual(await reopen(hit), denied);
        Object.assign(source, original);
      }

      for (const set of [blocked, bots]) {
        set.add('saved');
        assert.deepEqual((await search('Cobalt', 'literal')).passages, []);
        assert.deepEqual(await reopen(hit), denied);
        set.clear();
        set.add('current');
        assert.deepEqual(await run('cobalt'), unavailable);
        assert.deepEqual(await reopen(hit), denied);
        set.clear();
      }

      project.memoryOff = true;
      assert.deepEqual(await run('cobalt'), unavailable);
      assert.deepEqual(await reopen(hit), denied);
      project.memoryOff = false;
      await storage.threadLog.acquireLease('saved', 'writer', 60000);
      assert.deepEqual(await search('cobalt'), await search('imaginary'));
      assert.deepEqual(await search('cobalt'), {
        passages: [],
        incomplete: true,
      });

      assert.deepEqual(await reopen(hit), denied);
      await storage.threadLog.releaseLease('saved', 'writer');
      await verify(hit);
      t.mock.method(storage.threadLog, 'passageTurns', async () => {
        throw new Error('private DB details');
      });

      assert.deepEqual(await run('cobalt'), unavailable);
      assert.deepEqual(await reopen(hit), denied);
    },
  );

  await t.test(
    'pending journals, old turn numbers, oversized and concurrently revoked sources fail closed',
    async () => {
      const storage = account('changes');
      const {save, search, run, reopen, blocked} = await tools(storage);
      const history: History = [
        {role: 'user', content: 'Original'},
        {
          role: 'user',
          content: 'Adjust',
          providerOptions: {rokura: {steered: true}},
        },
      ];

      await save(history);
      await save([...history, {role: 'user', content: 'Violet stable'}]);
      const hit = first((await search('Violet')).passages);
      assert.equal(hit.turn, 2);
      await storage.threadLog.appendJournal('saved', {events: []});
      assert.deepEqual(await search('Violet'), await search('imaginary'));
      assert.equal((await reopen(hit)).ok, false);
      assert.deepEqual(await search('Violet'), {
        passages: [],
        incomplete: true,
      });

      await storage.threadLog.clearJournal('saved');
      await storage.sql.exec(
        "update thread_messages set turn_num=turn_num+1 where account_id='changes' and idx>=1",
      );

      assert.equal((await run('Violet')).ok, false);
      await save([
        {role: 'user', content: 'Violet extra'},
        {role: 'assistant', content: 'x '.repeat(530000)},
      ]);

      assert.deepEqual(await search('Violet'), {
        passages: [],
        incomplete: true,
      });

      await save([{role: 'user', content: 'Violet final'}]);
      const log = storage.threadLog;
      const original = log.passageTurns.bind(log);
      t.mock.method(
        log,
        'passageTurns',
        async (...args: Parameters<typeof original>) => {
          const result = await original(...args);
          if ('turns' in args[1]) blocked.add('saved');

          return result;
        },
      );

      const denied = await run('Violet');
      assert.equal(denied.ok, false);
      assert.doesNotMatch(denied.output, /Violet|saved/);
    },
  );

  await t.test(
    'saved tokens survive restart but not edits outside the quote or deletion',
    async () => {
      const before = await tools(db);
      const prefix = 'Saffron ' + 'detail '.repeat(100);
      await before.save([{role: 'user', content: prefix + 'old'}]);
      const original = first((await before.search('saffron')).passages);
      await before.verify(original);
      await db.close();
      db = await open(dir);
      const after = await tools(db);
      await after.verify(original);
      await after.save([{role: 'user', content: prefix + 'new'}]);
      assert.equal((await after.reopen(original)).ok, false);
      const edited = first((await after.search('saffron')).passages);
      assert.equal(edited.quote, original.quote);
      await after.verify(edited);
      await db.threadLog.remove('saved');
      assert.equal((await after.reopen(edited)).ok, false);
      assert.deepEqual((await after.search('saffron')).passages, []);
    },
  );
});

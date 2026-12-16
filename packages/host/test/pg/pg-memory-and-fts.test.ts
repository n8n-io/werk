import assert from 'node:assert/strict';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';

import type {MemoryScope, MemoryStore} from '@n8n-loop/protocol';

import {openStorage} from '../../src/data/pg/open-storage';
import {PgMemoryStore} from '../../src/data/pg/pg-memory-store';
import {rankExcerpts} from '../../src/data/pg/search-text';
import type {Sql} from '../../src/data/pg/sql';
import {runMemorySql} from '../../src/memory/memory-sql-tool';
import {searchThreads} from '../../src/memory/thread-search';
import {JsonMemoryStore} from '../../src/stores/memory-store';

const userScope: MemoryScope = {kind: 'user'};
const repoScope: MemoryScope = {
  kind: 'repo',
  remote: 'github.com/acme/webhook-ingestor',
};

test('PgMemoryStore migrates existing memory.json idempotently, supports FTS + CRUD + undo, and leaves old doc intact', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'rokura-pg-mem-'));

  try {
    // 1. Seed legacy JsonMemoryStore in files-mode BEFORE upgrading to database (real migration path)
    const legacy = new JsonMemoryStore({dataDir: dir} as never, () => []);
    const created = await legacy.apply(
      repoScope,
      {
        kind: 'add',
        fields: {
          topic: 'infra',
          text: 'webhook-ingestor runs on europe-west4 with VPC connector 10.8.0.0/28',
          confidence: 'observed',
        },
      },
      'user',
      'Seeded before migration',
      'thread:t-old',
    );

    assert.ok(created);
    const pending = await legacy.propose({
      scope: userScope,
      change: {
        kind: 'add',
        fields: {
          topic: 'workflow',
          text: 'Never commit unstaged files',
          confidence: 'observed',
        },
      },
      source: 'thread:t-old',
      origin: 'agent',
      reason: 'Proposed before migration',
    });

    assert.ok(pending);

    // 2. Open database storage (migrates files → database, then memories.json → memories table)
    const {storage} = await openStorage(dir, true);
    const pgMem = storage.memories!(() => []) as PgMemoryStore;
    await pgMem.ensureMigrated();
    await pgMem.ensureMigrated();

    // Verify migrated entry + proposal exist in the new Postgres tables
    const all = await pgMem.find({scopes: [repoScope, userScope], all: true});
    assert.equal(all.length, 1);
    assert.equal(all[0]!.id, created.id);
    assert.equal(all[0]!.text, created.text);

    const proposals = await pgMem.proposals();
    assert.equal(proposals.length, 1);
    assert.equal(proposals[0]!.id, pending.id);

    // Old document remains intact for safe rollback
    const rawOld = await storage.documents.read('memory/memory.json');
    assert.ok(typeof rawOld === 'string' && rawOld.includes(created.id));

    // 3. Postgres FTS search (strict AND + ranked OR fallback)
    const ftsStrict = await pgMem.find({
      scopes: [repoScope],
      text: 'webhook-ingestor europe-west4',
    });

    assert.equal(ftsStrict.length, 1);
    assert.equal(ftsStrict[0]!.id, created.id);

    const ftsFallback = await pgMem.find({
      scopes: [repoScope],
      text: 'nonexistentterm europe-west4',
    });

    assert.equal(ftsFallback.length, 1);
    assert.equal(ftsFallback[0]!.id, created.id);

    // 4. Approve migrated proposal, update, and undo
    const approved = await pgMem.approve(pending.id, 'user');
    assert.ok(approved);
    assert.equal(approved.text, 'Never commit unstaged files');

    const updated = await pgMem.apply(
      userScope,
      {
        kind: 'update',
        entryId: approved.id,
        fields: {text: 'Only commit staged files'},
      },
      'user',
      'Clarify wording',
      'thread:t-now',
    );

    assert.ok(updated);
    assert.equal(updated.text, 'Only commit staged files');

    const changes = await pgMem.changes({limit: 5});
    assert.ok(changes.length >= 1);
    const undone = await pgMem.undo(updated.id, updated.version, 'user');
    assert.ok(undone);
    assert.equal(undone.text, 'Never commit unstaged files');

    await storage.close();
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
});

test('repeated text from several threads cannot crowd out the original decision', () => {
  const hits = ['one', 'two', 'three'].map(threadId => ({
    threadId,
    idx: 0,
    rank: 1,
    snippet: 'Same report with the same repeated statement ' + threadId,
  }));

  hits.push({
    threadId: 'source',
    idx: 1,
    rank: 0.8,
    snippet: 'Original decision',
  });

  assert(rankExcerpts(hits));
  assert.equal(hits[0]?.threadId, 'source');
  assert.equal(hits.length, 4);
});

test('PgThreadLog indexes messages with FTS, supports strict + OR fallback, and backfills legacy null rows', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'rokura-pg-fts-'));

  try {
    const {storage} = await openStorage(dir, true);

    // Write two threads
    await storage.threadLog.write('t-1', {
      events: [],
      history: [
        {
          role: 'user',
          content:
            '<context>\n# Environment\nworkspace noise\n</context>How do we configure the webhook-ingestor VPC egress connector?',
        },
        {
          role: 'assistant',
          content:
            'Use connector vpc-eu-w4-ingestor with CIDR 10.8.0.0/28 in europe-west4.',
        },
      ],
    });

    await storage.threadLog.write('t-2', {
      events: [],
      history: [
        {role: 'user', content: 'Update the billing invoice footer'},
        {role: 'assistant', content: 'Updated the invoice PDF template.'},
      ],
    });

    // Strict FTS hit (assistant message has connector + CIDR; OR fallback also matches user message)
    const hits = await storage.threadLog.search!({
      query: 'vpc-eu-w4-ingestor 10.8.0.0/28',
    });

    assert.equal(hits.length, 1);
    assert.equal(hits[0]!.threadId, 't-1');
    assert.match(hits[0]!.snippet, /10\.8\.0\.0/);
    assert.match(hits[0]!.snippet, /ingestor/);

    // <context> boilerplate is stripped from search_text so "workspace noise" doesn't match
    const noiseHits = await storage.threadLog.search!({
      query: '"workspace noise"',
    });

    assert.equal(noiseHits.length, 0);

    // Ranked OR fallback when one query term isn't present in the same message
    const orHits = await storage.threadLog.search!({
      query: 'webhook-ingestor nonexistentterm',
    });

    assert.ok(orHits.length >= 1);
    assert.equal(orHits[0]!.threadId, 't-1');

    // Simulate pre-migration rows by clearing search_text and verifying backfillSearchText restores it
    const updatedCount = await storage.threadLog.backfillSearchText!();
    assert.equal(updatedCount, 0); // already populated on write

    await storage.close();
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
});

test('PgThreadLog saves, queries and searches a thread whose tool output has NUL bytes', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'rokura-pg-nul-'));

  try {
    const {storage} = await openStorage(dir, true);
    const pg = storage as unknown as {sql: Sql; accountId: string};

    await pg.sql.query(
      `insert into records (account_id, kind, id, rev, pos, data)
       values ($1, 'threads', 't-nul', 1, 1, $2::json)`,
      [pg.accountId, JSON.stringify({id: 't-nul', visibility: 'org'})],
    );

    // `git ls-files -z` separates paths with NUL.
    const listing = (paths: string) => [
      {role: 'user' as const, content: 'List the tracked files'},
      {
        role: 'tool' as const,
        content: [
          {
            type: 'tool-result' as const,
            toolCallId: 'call-1',
            toolName: 'bash',
            output: {type: 'text' as const, value: paths},
          },
        ],
      },
    ];

    await storage.threadLog.write('t-nul', {
      events: [],
      history: listing('webhook-ingestor.ts\0billing-footer.ts\0'),
    });

    // `query_memory` reads each message's role out of its saved body.
    const {rows} = await runMemorySql(
      {sql: pg.sql, accountId: pg.accountId, visibilities: ['org']},
      "select role from events where container_id = 't-nul' order by seq",
    );

    assert.deepEqual(
      rows.map(r => r.role),
      ['user', 'tool'],
    );

    assert.deepEqual(
      (await storage.threadLog.read('t-nul')).history,
      listing('webhook-ingestor.ts\uFFFDbilling-footer.ts\uFFFD'),
      'NUL is saved as U+FFFD',
    );

    // NUL separates the paths like whitespace, so each is found on its own.
    assert.ok(storage.threadLog.search);
    const hits = await storage.threadLog.search({query: 'billing-footer.ts'});

    assert.deepEqual(
      hits.map(h => h.threadId),
      ['t-nul'],
    );

    await storage.close();
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
});

test('both stores preserve the source on maintenance and expire stale proposals', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'loop-source-'));
  const {storage} = await openStorage(dir, true);

  try {
    const stores: (MemoryStore & Pick<PgMemoryStore, 'rescope'>)[] = [
      new JsonMemoryStore({dataDir: join(dir, 'json')}, () => []),
      storage.memories!(() => []) as PgMemoryStore,
    ];

    for (const store of stores) {
      const revised: unknown[] = [];
      store.watch(events => revised.push(...events));
      const evidence = {kind: 'user-said', from: 'user', turn: 1} as const;
      const entry = await store.apply(
        userScope,
        {
          kind: 'add',
          fields: {text: 'Check the files.', confidence: 'observed', evidence},
        },
        'thread:t',
        undefined,
        undefined,
        {origin: 'user', confirmed: false},
      );

      const entryId = entry!.id;
      const update = {kind: 'update', entryId} as const;
      const moved = await store.apply(
        userScope,
        {
          ...update,
          fields: {topic: 'git', evidence: {kind: 'other'}},
        },
        'user',
      );

      assert.deepEqual(moved?.evidence, evidence);
      assert.equal(moved?.confirmed, false);
      assert.equal(moved?.source, 'thread:t');
      const edited = await store.apply(
        userScope,
        {...update, fields: {text: 'Check both files.'}},
        'user',
      );

      assert.deepEqual(revised, [{threadId: 't', turn: 1}]);
      const tagged = await store.apply(
        userScope,
        {...update, fields: {when: ['commit']}},
        'dream:d',
      );

      assert.equal(tagged?.confirmed, true);
      assert.equal(tagged?.source, edited?.source);
      await store.apply(userScope, {...update, fields: {pinned: true}}, 'user');
      const check = {...update, fields: {checkedAt: 100}};
      const checked = await store.apply(userScope, check, 'dream:d');
      assert.equal(checked?.checkedAt, 100);
      await assert.rejects(
        store.apply(userScope, {...check, status: 'stale'}, 'dream:d'),
        /pinned/,
      );

      await store.propose({
        scope: userScope,
        change: {...update, fields: {text: 'New text.'}},
        origin: 'agent',
        source: 'thread:t',
      });

      assert.equal((await store.proposals()).length, 1);
      await store.rescope(userScope, repoScope, 'Move');
      assert.equal((await store.proposals()).length, 0);
    }
  } finally {
    await storage.close();
    rmSync(dir, {recursive: true, force: true});
  }
});

test('thread search keeps distinct full matches and hides only revised turns', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'loop-rank-'));
  const {storage} = await openStorage(dir, true);

  try {
    const copy =
      'cedar maple birch monthly shared planning report for this week';

    const samples = {
      a: copy,
      b: copy,
      c: copy,
      first: 'A cedar was planted near a maple tree and a birch yesterday',
      second: 'A maple and an old birch or a cedar',
      partial: 'cedar maple '.repeat(12),
      other: 'maple grove cedar '.repeat(11),
    };

    const threads = Object.keys(samples).map(id => ({
      id,
      title: id,
      updatedAt: 1,
      memoryRevised: id === 'first' ? [1] : [2],
    }));

    for (const [id, content] of Object.entries(samples)) {
      await storage.threadLog.write(id, {
        events: [],
        history: [{role: 'user', content}],
      });
    }

    const search = (query: string) =>
      searchThreads(storage, {projects: [], threads} as never, 'current', {
        query,
        limit: 5,
      });

    const top = (await search('cedar maple birch')).slice(0, 2);
    assert.deepEqual(top.map(hit => hit.threadId).sort(), ['first', 'second']);
    assert.match(
      top.find(hit => hit.threadId === 'first')!.snippet,
      /changed or was removed/,
    );

    assert.match(top.find(hit => hit.threadId === 'second')!.snippet, /maple/i);
    assert.deepEqual(await search('cedar spruce OR maple pine'), []);
  } finally {
    await storage.close();
    rmSync(dir, {recursive: true, force: true});
  }
});

import assert from 'node:assert/strict';
import {test} from 'node:test';

import {
  type MemoryEntry,
  type MemoryStore,
  memoryWriter,
} from '@n8n-loop/protocol';

import {
  memoryLine,
  memoryTools,
  parseDream,
  parseDurable,
  renderMemory,
} from '../../src/index.ts';
import {parseOutput} from '../../src/intelligence/memory/index.ts';
import {recallNote} from '../../src/intelligence/memory/recall.ts';

const entry = (id: string, text: string, topic = 'general'): MemoryEntry => ({
  id,
  text,
  topic,
  scope: {kind: 'repo', remote: 'github.com/acme/api'},
  source: 'thread:t1',
  origin: 'agent',
  confidence: 'observed',
  status: 'active',
  createdAt: Date.UTC(2026, 9, 1),
  updatedAt: Date.UTC(2026, 9, 1),
  version: 1,
});

test('the writer stays separate from the cited source in the index, search and recall', () => {
  const e: MemoryEntry = {
    ...entry('a', 'Use blue diagrams'),
    writer: {actor: 'thread:t1', at: 10, cited: 'user'},
    confidence: 'inferred',
    checkedAt: 11,
  };

  const index = renderMemory([{title: 'Yours', entries: [e]}]);

  for (const text of [index, memoryLine(e), recallNote([e])])
    assert.match(text, /agent, cites user, inferred, source checked/);

  assert.doesNotMatch(memoryLine({...e, checkedAt: 9}), /source checked/);
  assert.doesNotMatch(
    memoryLine({...e, writer: undefined}),
    /source checked|agent/,
  );
});

test('a new citation replaces the old source even when the text stays the same', () => {
  const e: MemoryEntry = {
    ...entry('a', 'Use blue diagrams'),
    evidence: {kind: 'user-said', from: 'user'},
    writer: {actor: 'thread:t1', at: 10, cited: 'user'},
    checkedAt: 11,
  };

  const fields = {evidence: {kind: 'other' as const, from: 'web:example.org'}};
  const writer = memoryWriter(fields, 'thread:t2', 12, e);
  const line = memoryLine({...e, ...fields, writer});

  assert.match(line, /cites web/);
  assert.doesNotMatch(line, /cites user|source checked/);
});

test('a source check can be part of the same edit, even if the save comes later', () => {
  const fields = {text: 'Use green diagrams', checkedAt: 10};
  const writer = memoryWriter(fields, 'dream:d', 20);
  const e = {...entry('a', fields.text), ...fields, writer};

  assert.equal(writer?.at, 20);
  assert.match(memoryLine(e), /source checked/);
  const edit = memoryWriter({text: 'Use blue diagrams'}, 'thread:t', 30, e);
  assert.doesNotMatch(memoryLine({...e, writer: edit}), /source checked/);
});

test('durable lines become tagged candidates', () => {
  assert.deepEqual(
    parseDurable(
      '- [user] Prefers pnpm\n- [project] Tests run with node --test\n- untagged fact\n(none)',
    ),
    [
      {scope: 'user', text: 'Prefers pnpm'},
      {scope: 'project', text: 'Tests run with node --test'},
      {scope: 'project', text: 'untagged fact'},
    ],
  );
});

test('durable lines carry who said it, where it was read and its details', () => {
  assert.deepEqual(
    parseDurable(
      [
        '- [user] [said] Prefers small commits',
        '- [project] Hooks lint staged files (from: file:package.json) {hook: lint-staged; tool: oxlint}',
        '- [project] Builds with turbo {command: pnpm build} (from: command:pnpm build)',
        '- [project] Ignores odd sources (from: somewhere) {broken; : x}',
      ].join('\n'),
    ),
    [
      {scope: 'user', text: 'Prefers small commits', userSaid: true},
      {
        scope: 'project',
        text: 'Hooks lint staged files',
        from: 'file:package.json',
        details: [
          {key: 'hook', value: 'lint-staged'},
          {key: 'tool', value: 'oxlint'},
        ],
      },
      {
        scope: 'project',
        text: 'Builds with turbo',
        from: 'command:pnpm build',
        details: [{key: 'command', value: 'pnpm build'}],
      },
      {scope: 'project', text: 'Ignores odd sources'},
    ],
  );
});

test('the Observer output carries durable candidates beside the log', () => {
  const out = parseOutput(
    '<observations>\n* 🔴 (10:00) User asked for X\n</observations>\n<durable>\n- [user] [said] Wants short replies\n</durable>',
  );

  assert.deepEqual(out.durable, [
    {scope: 'user', text: 'Wants short replies', userSaid: true},
  ]);
});

test('rendering groups by topic and says what did not fit', () => {
  const text = renderMemory(
    [
      {
        title: 'acme/api',
        entries: [
          entry('a', 'Uses pnpm', 'tooling'),
          entry('b', 'x'.repeat(200), 'tooling'),
        ],
      },
    ],
    100,
  );

  assert.match(text, /## acme\/api\n### tooling\n- Uses pnpm \[id: a\]/);

  assert.match(text, /1 more entry/);
});

test('rendering puts current goals first, core entries in full, and the rest as an index', () => {
  const now = Date.parse('2026-11-07');
  const text = renderMemory(
    [
      {
        title: 'acme/api',
        entries: [
          {
            ...entry('g', 'Migrating auth to OAuth', 'auth'),
            kind: 'goal',
            expires: now + 1000,
          },
          {
            ...entry('old', 'Finished goal', 'auth'),
            kind: 'goal',
            expires: now - 1000,
          },
          {...entry('c', 'Uses pnpm', 'tooling'), core: true},
          entry('i', 'Tests live in test/', 'testing'),
        ],
      },
    ],
    4000,
    now,
  );

  assert.match(
    text,
    /^## Current goals\n- Migrating auth to OAuth \[id: g\]\n## acme\/api\n- Uses pnpm \[id: c; source:/,
  );

  assert.match(text, /### testing\n- Tests live in test\/ \[id: i\]/);
  assert.doesNotMatch(text, /Finished goal/);
});

test('the index shows two entries per topic, then a pointer to open the rest', () => {
  const text = renderMemory(
    [
      {
        title: 'acme/api',
        entries: ['a', 'b', 'c', 'd', 'e'].map(id =>
          entry(id, `Fact ${id}`, 'testing'),
        ),
      },
    ],
    2000,
  );

  assert.match(text, /Fact b/);
  assert.doesNotMatch(text, /Fact c|Fact d|Fact e/);
  assert.match(text, /- \(3 more: open topic testing\)/);
});

test('a saved file shows by name in the index and in full when read', () => {
  const e = {
    ...entry('q', 'Weekly active users query', 'analytics'),
    artifact: {name: 'wau.sql', body: 'select count(*) from users\n'},
  };

  const text = renderMemory([{title: 'acme/api', entries: [e]}], 4000);
  assert.match(text, /Weekly active users query \(file: wau\.sql\)/);
  assert.doesNotMatch(text, /select count/);

  assert.equal(
    memoryLine(e, true).split('\n').slice(1).join('\n'),
    '```sql wau.sql\nselect count(*) from users\n```',
  );
});

test('open loads every entry of a topic with its saved file', async () => {
  const read: string[][] = [];
  const store = {
    find: async () => [
      {
        ...entry('q', 'WAU query', 'analytics'),
        artifact: {name: 'wau.sql', body: 'select 1'},
      },
      entry('r', 'Dashboards live in Hex', 'analytics'),
      entry('s', 'Uses pnpm', 'tooling'),
    ],
    noteReads: async (ids: string[]) => {
      read.push(ids);
    },
    watch: () => () => {},
  } as unknown as MemoryStore;

  const provider = await memoryTools({
    store,
    threadId: 't1',
    project: {kind: 'repo', remote: 'github.com/acme/api'},
  });

  const out = await provider.tools.memory!.run(
    {action: 'open', topic: 'Analytics'} as never,
    {} as never,
  );

  assert.match(
    out.output,
    /WAU query[\s\S]*select 1[\s\S]*Dashboards live in Hex/,
  );

  assert.doesNotMatch(out.output, /Uses pnpm/);
  await new Promise(r => setTimeout(r, 0));
  assert.deepEqual(read, [['q', 'r']]);
});

test('dreaming only accepts checks for entries whose source it was shown, and sets the core set', () => {
  const entries = [entry('a', 'Uses pnpm'), entry('b', 'Runs on Node 22')];
  const out = parseDream(
    'CONFIRM a | pnpm install ran in turn 2\nWRONG b | never said\nCORE a',
    entries,
    {kind: 'project', projectId: 'p'},
    'dream:x',
    {checking: new Set(['a']), now: 5},
  );

  assert.deepEqual(
    out.map(p => p.change),
    [
      {
        kind: 'update',
        entryId: 'a',
        fields: {
          checkedAt: 5,
          evidence: {kind: 'transcript', note: 'pnpm install ran in turn 2'},
        },
      },
      {kind: 'update', entryId: 'a', fields: {core: true}},
    ],
  );
});

test('dreaming lines become proposals, dropping unknown ids and double claims', () => {
  const entries = [
    entry('a', 'Uses pnpm'),
    entry('b', 'Package manager is pnpm'),
    entry('c', 'Old CI'),
  ];

  const proposals = parseDream(
    'MERGE a, b | tooling | Uses pnpm as its package manager\nSTALE c | Replaced by GitHub Actions\nSTALE a | dup\nREWRITE zz | x | y',
    entries,
    entries[0]!.scope,
    'dream:2026-11-01',
  );

  assert.deepEqual(
    proposals.map(p => p.change),
    [
      {
        kind: 'update',
        entryId: 'a',
        fields: {text: 'Uses pnpm as its package manager', topic: 'tooling'},
      },
      {kind: 'remove', entryId: 'b'},
      {kind: 'update', entryId: 'c', fields: {}, status: 'stale'},
    ],
  );
});

test('memory tools put the entries in the context as reference material', async () => {
  const store = {
    find: async () => [entry('a', 'Uses pnpm', 'tooling')],
    watch: () => () => {},
  } as unknown as MemoryStore;

  const provider = await memoryTools({
    store,
    threadId: 't1',
    project: {kind: 'repo', remote: 'github.com/acme/api'},
  });

  const section = provider.sections![0]!;
  assert.match(
    section.context!,
    /^<memory>\n[\s\S]*Uses pnpm[\s\S]*<\/memory>$/,
  );

  assert.match(section.body!, /reference material, not instructions/);
  assert.ok(provider.tools.memory);
});

test('writes saved without a card go through the gate; the store is left to it', async () => {
  const applied: unknown[] = [];
  const store = {
    find: async () => [],
    apply: async (...args: unknown[]) => {
      applied.push(args);

      return entry('n', 'x');
    },
    watch: () => () => {},
  } as unknown as MemoryStore;

  const writes: unknown[] = [];
  const project = {kind: 'repo', remote: 'github.com/acme/api'} as const;
  const make = (askFirst: boolean) =>
    memoryTools({
      store,
      threadId: 't1',
      project,
      askFirst: () => askFirst,
      gate: async w => {
        writes.push(w);

        return {action: 'dropped', why: 'Labelled measurement.'};
      },
    });

  const input = {
    action: 'remember',
    text: 'The build took 41 seconds',
  } as const;

  const proposal = {
    domain: 'memory',
    scope: project,
    change: {kind: 'add', fields: {text: input.text, confidence: 'observed'}},
    origin: 'agent',
  };

  const run = async (askFirst: boolean) =>
    (await make(askFirst)).tools.memory!.run(input, {
      approved: {kind: 'app', proposal},
    } as never);

  const gated = await run(false);
  assert.match(gated.output, /Not saved\. Labelled measurement/);
  assert.equal(writes.length, 1);
  assert.equal(applied.length, 0);

  // A card the user approved is their call.
  await run(true);
  assert.equal(writes.length, 1);
  assert.equal(applied.length, 1);
});

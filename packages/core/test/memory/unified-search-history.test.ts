import assert from 'node:assert/strict';
import test from 'node:test';

import type {MemoryEntry, MemoryScope, MemoryStore} from '@n8n-loop/protocol';
import type {ModelMessage} from 'ai';

import {memoryTools} from '../../src/control/capabilities/app/memory-tool.ts';
import {historyTool} from '../../src/control/capabilities/history-tool.ts';

const repo: MemoryScope = {kind: 'repo', remote: 'github.com/acme/api'};

test('disabled passage search cannot fall through to ordinary search', async () => {
  const {tools} = await memoryTools({
    store: fakeStore([]),
    threadId: 'current',
    project: repo,
    searchThreads: async () => assert.fail('no fallback'),
  });

  const input = {action: 'search', query: 'receipt', passages: 'literal'};
  const tool = tools.memory;
  assert.ok(tool);
  assert.equal(tool.spec.parse(input).ok, false);
  assert.equal(
    tool.spec.parse({action: 'search', tool_output: true, query: 'receipt'}).ok,
    false,
  );
  const history = historyTool(() => []);
  assert.equal(history.spec.parse({turn: 1, quote: 'receipt'}).ok, false);
  assert.equal(history.spec.parse({evidence: 'token'}).ok, false);
  assert.equal(
    tool.spec.parse({action: 'search', passage_cursor: 'bad'}).ok,
    false,
  );
  assert.equal(
    tool.spec.parse({action: 'search', query: 'receipt', unknown: true}).ok,
    true,
  );

  assert.equal((await tool.run(input, {} as never)).ok, false);
});

test('literal history search pages past 50 decoys and shows deep matches', async () => {
  const messages: ModelMessage[] = [
    {role: 'user', content: 'ticket[7] proposed\n'.repeat(50)},
    {role: 'user', content: 'ticket7 ignored'},
    {role: 'assistant', content: '🎯'.repeat(600) + 'ticket[7] final'},
  ];

  const tool = historyTool(
    () => messages,
    async () => messages,
  );

  for (const thread_id of [undefined, 'past']) {
    const args = {thread_id, search: 'ticket[7]', literal: true};
    const first = await tool.run(args, {} as never);
    assert.match(first.output, /offset=50/);
    assert.doesNotMatch(first.output, /final/);
    const last = await tool.run({...args, offset: 50}, {} as never);
    assert.match(last.output, /turn 2: .*ticket\[7\] final/);
    assert.doesNotMatch(last.output, /proposed|ignored|offset=/);
    const pastEnd = await tool.run({...args, offset: 51}, {} as never);
    assert.equal(pastEnd.ok, false);
  }

  const invalid = await tool.run({search: '['}, {} as never);
  assert.equal(invalid.ok, false);
  const literal = await tool.run({search: '[', literal: true}, {} as never);
  assert.ok(literal.ok);
});

function fakeStore(entries: MemoryEntry[]): MemoryStore {
  return {
    async find({scopes, text}) {
      const keys = new Set(scopes.map(s => JSON.stringify(s)));
      const q = (text ?? '').toLowerCase();

      return entries.filter(
        e =>
          keys.has(JSON.stringify(e.scope)) &&
          (!q || e.text.toLowerCase().includes(q)),
      );
    },
    async get(id) {
      return entries.find(e => e.id === id);
    },
    async scopes() {
      return [];
    },
    async reads() {
      return {};
    },
    async noteReads() {},
    async propose() {
      throw new Error('unused');
    },
    async proposals() {
      return [];
    },
    async approve() {
      return null;
    },
    async reject() {},
    async apply() {
      return null;
    },
    async history() {
      return [];
    },
    async changes() {
      return [];
    },
    async revert() {
      return null;
    },
    async undo() {
      return null;
    },
    watch() {
      return () => {};
    },
  };
}

test('tool-output mode is literal, scoped, and never falls back to ordinary search', async () => {
  let calls = 0;
  const provider = await memoryTools({
    store: fakeStore([]),
    threadId: 'now',
    project: repo,
    searchThreads: async () => assert.fail('No general search'),
    searchToolOutputs: async input => {
      calls++;
      if (calls > 1) throw new Error('private failure detail');
      assert.equal(input.query, 'INV_42%X');
      assert.equal(input.since, '2026-10-01');

      return [
        {
          threadId: 'old',
          title: 'private title',
          snippet: 'private result',
          turn: 3,
          updatedAt: '2026-11-01',
        },
      ];
    },
  });

  const tool = provider.tools.memory;
  assert.ok(tool);
  const input = {
    action: 'search',
    tool_output: true,
    query: 'INV_42%X',
    since: '2026-10-01',
  };

  assert.ok(tool.spec.parse(input).ok);
  const denied = await tool.run(input, {subagent: true} as never);
  assert.equal(denied.ok, false);
  assert.equal(calls, 0);
  const result = await tool.run(input, {} as never);
  assert.match(result.output, /thread_id: old, turn 3/);
  assert.doesNotMatch(result.output, /private/);
  const failed = await tool.run(input, {} as never);
  assert.equal(failed.ok, false);
  assert.match(failed.output, /incomplete/);
  assert.doesNotMatch(failed.output, /private/);
});

test('index failure is not reported as a successful negative search', async () => {
  const provider = await memoryTools({
    store: fakeStore([]),
    threadId: 'current',
    project: repo,
    searchThreads: async () => {
      throw new Error('internal database details');
    },
  });

  const tool = provider.tools.memory;
  assert.ok(tool);
  const result = await tool.run({action: 'search', query: 'test'}, {} as never);
  assert.match(result.output, /incomplete/);
  assert.doesNotMatch(result.output, /Nothing|internal database details/);
});

test('memory(action: "search") queries both explicit memories and past thread transcripts in one call', async () => {
  const entry: MemoryEntry = {
    id: 'm_1',
    scope: repo,
    topic: 'deploy',
    text: 'Production webhook-ingestor runs in europe-west4',
    source: 'thread:t0',
    origin: 'agent',
    confidence: 'observed',
    status: 'active',
    createdAt: Date.UTC(2026, 10, 1),
    updatedAt: Date.UTC(2026, 10, 1),
    version: 1,
  };

  let receivedQuery: unknown;
  const provider = await memoryTools({
    store: fakeStore([entry]),
    threadId: 't_current',
    project: repo,
    searchThreads: async q => {
      receivedQuery = q;

      return [
        {
          threadId: 't_past_42',
          title: 'Fix webhook-ingestor egress',
          project: 'acme/api',
          updatedAt: '2026-11-18',
          snippet: 'Configured <<webhook-ingestor>> VPC connector 10.8.0.0/28',
        },
      ];
    },
  });

  const memTool = provider.tools.memory;
  assert.ok(memTool);
  const res = await memTool.run(
    {
      action: 'search',
      query: 'webhook-ingestor',
      project: 'acme/api',
      since: '2026-11-01',
      until: '2026-11-30',
    },
    {} as never,
  );

  assert.equal(res.ok, true);
  assert.match(res.output, /Production webhook-ingestor runs in europe-west4/);
  assert.match(res.output, /Past threads/);
  assert.match(res.output, /thread_id: t_past_42/);
  assert.match(res.output, /10\.8\.0\.0\/28/);
  assert.deepEqual(receivedQuery, {
    query: 'webhook-ingestor',
    project: 'acme/api',
    since: '2026-11-01',
    until: '2026-11-30',
    limit: 12,
  });
});

test('read_history supports thread_id to list turns, read a turn, or regex-search another thread', async () => {
  const current: ModelMessage[] = [
    {role: 'user', content: 'Current thread turn 1'},
    {role: 'assistant', content: 'Current reply'},
  ];

  const archived: ModelMessage[] = [
    {role: 'user', content: 'Set up VPC connector for webhook-ingestor'},
    {
      role: 'assistant',
      content: 'Created connector vpc-eu-w4-ingestor on 10.8.0.0/28.',
    },
    {role: 'user', content: 'Verify firewall rules'},
    {role: 'assistant', content: 'Firewall rules verified.'},
  ];

  const tool = historyTool(
    () => current,
    async id => (id === 't_past_42' ? archived : null),
  );

  // Listing turns of another thread when no selector is passed
  const listed = await tool.run({thread_id: 't_past_42'}, {} as never);
  assert.equal(listed.ok, true);
  assert.match(listed.output, /Thread t_past_42 \(2 turns/);
  assert.match(listed.output, /turn 1: Set up VPC connector/);
  assert.match(listed.output, /turn 2: Verify firewall rules/);

  // Reading a specific turn of another thread
  const turn1 = await tool.run({thread_id: 't_past_42', turn: 1}, {} as never);
  assert.equal(turn1.ok, true);
  assert.match(turn1.output, /vpc-eu-w4-ingestor/);

  // Empty optional fields from a model must not block listing or turn reads.
  for (const [input, expected] of [
    [{thread_id: 't_past_42', search: ''}, listed],
    [{thread_id: 't_past_42', turn: 1, search: ''}, turn1],
  ] as const) {
    assert.equal(tool.spec.parse(input).ok, true);
    assert.deepEqual(await tool.run(input, {} as never), expected);
  }

  // Regex search within another thread
  const searched = await tool.run(
    {thread_id: 't_past_42', search: '10\\.8\\.0\\.0/28'},
    {} as never,
  );

  assert.equal(searched.ok, true);
  assert.match(searched.output, /turn 1:.*10\.8\.0\.0\/28/);

  // Unknown thread returns a clean failure
  const missing = await tool.run(
    {thread_id: 't_missing', turn: 1},
    {} as never,
  );

  assert.equal(missing.ok, false);
  assert.match(missing.output, /not found/i);

  // Current thread behavior remains unchanged
  const curTurn = await tool.run({turn: 1}, {} as never);
  assert.equal(curTurn.ok, true);
  assert.match(curTurn.output, /Current thread turn 1/);
});

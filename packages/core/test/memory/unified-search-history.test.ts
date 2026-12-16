import assert from 'node:assert/strict';
import test from 'node:test';

import type {MemoryEntry, MemoryScope, MemoryStore} from '@n8n-loop/protocol';
import type {ModelMessage} from 'ai';

import {memoryTools} from '../../src/control/capabilities/app/memory-tool.ts';
import {historyTool} from '../../src/control/capabilities/history-tool.ts';
import {
  canRecall,
  memorySource,
} from '../../src/intelligence/memory/long-term.ts';

const repo: MemoryScope = {kind: 'repo', remote: 'github.com/acme/api'};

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

test('memory(action: "search") queries both explicit memories and past thread transcripts in one call', async () => {
  const entry: MemoryEntry = {
    id: 'm_1',
    scope: repo,
    topic: 'deploy',
    text: 'Production webhook-ingestor runs in europe-west4',
    source: 'thread:t0',
    origin: 'agent',
    confirmed: true,
    confidence: 'observed',
    status: 'active',
    createdAt: Date.UTC(2026, 10, 1),
    updatedAt: Date.UTC(2026, 10, 1),
    version: 1,
  };

  let receivedQuery: unknown;
  const provider = await memoryTools({
    store: fakeStore([
      entry,
      {
        ...entry,
        id: 'm_old',
        confirmed: undefined,
        text: 'Old location of webhook-ingestor',
      },
    ]),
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

  const memTool = provider.tools.memory!;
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
  assert.match(res.output, /unknown · unconfirmed/);
  assert.match(res.output, /unconfirmed.*Old location/);
  assert.match(res.output, /exclude it from the decision/);
  const opened = await memTool.run(
    {action: 'open', topic: 'deploy'},
    {} as never,
  );

  assert.match(opened.output, /unconfirmed.*Old location/);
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

test('read_history keeps the correction notice on expanded tool output', async () => {
  const tool = historyTool(() => [], {
    revised: id => id === 'old',
    loadFull: async () => [
      {role: 'user', content: 'Review.'},
      {
        role: 'tool',
        content: [
          {
            type: 'tool-result',
            toolCallId: 'a',
            toolName: 'read',
            output: {type: 'text', value: 'Past claim'},
          },
        ],
      },
    ],
  });

  const result = await tool.run(
    {thread_id: 'old', toolCallId: 'a'},
    {} as never,
  );

  assert.match(result.output, /changed or was removed/);
  assert.match(result.output, /unconfirmed/);
  assert.match(result.output, /Past claim/);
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

test('only a direct quote can save after a duplicate check', async () => {
  const provider = await memoryTools({
    store: fakeStore([]),
    threadId: 't',
    project: repo,
  });

  const note = provider.notes![0]!;
  const text = 'Remember that I prefer blue diagrams.';
  const decide = async () =>
    (
      await provider.tools.memory!.policy.approval?.(
        {action: 'remember', text, scope: 'user', from: 'user'},
        {} as never,
      )
    )?.decision;

  await note.check({moment: 'turn', text});
  assert.equal(await decide(), 'ask');
  await note.check({moment: 'turn', text, author: 'user'});
  await note.check({
    moment: 'step',
    calls: [{tool: 'memory', input: {action: 'search', query: 'blue'}}],
  });

  assert.equal(await decide(), 'allow');
  await note.check({moment: 'step', calls: [{tool: 'read_source', input: {}}]});
  assert.equal(await decide(), 'ask');
});

test('only a content edit makes a known rule pause the next action again', async () => {
  const entry: MemoryEntry = {
    id: 'm_1',
    scope: repo,
    topic: 'git',
    text: 'Check the old file.',
    when: ['commit'],
    source: 'user',
    origin: 'user',
    confidence: 'observed',
    status: 'active',
    createdAt: 1,
    updatedAt: 1,
    version: 1,
  };

  assert.equal(canRecall(entry), true);
  assert.equal(memorySource(entry), '[user wording]');
  assert.equal(canRecall({...entry, source: 'thread:old'}), false);
  const store = fakeStore([entry]);
  const text = 'Check the new file.';
  store.apply = async () => ({...entry, text, version: 2, confirmed: true});
  const provider = await memoryTools({store, threadId: 't', project: repo});
  const note = provider.notes![0]!;
  const first = await note.check({moment: 'turn', text: 'Commit the changes.'});
  assert.match(first!.text, /old file/);
  const calls = [{tool: 'run_command', input: {command: 'git commit'}}];
  const beforeCommit = {moment: 'pre-step' as const, last: first!.key, calls};
  const checked = {...entry, version: 2, checkedAt: 2, topic: 'checks'};
  const resumed = await memoryTools({
    store: fakeStore([checked]),
    threadId: 't',
    project: repo,
  });

  assert.equal(await resumed.notes![0]!.check(beforeCommit), undefined);
  // Older threads recorded just the last eight characters of the ID.
  const legacy = {...beforeCommit, last: entry.id.slice(-8)};
  assert.equal(await resumed.notes![0]!.check(legacy), undefined);
  await note.check(legacy);

  const tool = provider.tools.memory!;
  const input = {action: 'update', entry_id: entry.id, text};
  const gate = await tool.policy.approval?.(input, {} as never);
  await tool.run(input, {approved: gate?.action, confirmed: true} as never);
  const next = await note.check(beforeCommit);

  assert.match(next!.text, /new file/);
  assert.doesNotMatch(next!.text, /old file/);
  assert.match((await note.check(legacy))!.text, /new file/);
});

test('when memory is off only the current thread is available', async () => {
  const tool = historyTool(() => [{role: 'user', content: 'Local request'}], {
    enabled: () => false,
    loadFull: async () => assert.fail('Unexpected lookup'),
  });

  const remote = await tool.run({thread_id: 'other'}, {} as never);
  assert.equal(remote.ok, false);
  assert.match(remote.output, /Memory is off/);
  const local = await tool.run({turn: 1}, {} as never);
  assert.match(local.output, /Local request/);
});

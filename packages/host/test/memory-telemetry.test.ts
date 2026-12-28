import assert from 'node:assert/strict';
import {test} from 'node:test';

import {memoryTools} from '@n8n-werk/core';
import type {
  MemoryEntry,
  MemoryProposal,
  MemoryScope,
  MemoryStore,
} from '@n8n-werk/protocol';

import {memoryHandlers} from '../src/handlers/memory-handlers.ts';
import {buildMemorySnapshot} from '../src/memory/memory-stats.ts';

function fakeEntry(
  overrides: Partial<MemoryEntry> & {id: string; scope: MemoryScope},
): MemoryEntry {
  return {
    topic: 'general',
    text: 'Private secret preference text that must never appear in telemetry',
    confidence: 'observed',
    source: 'user',
    origin: 'user',
    status: 'active',
    createdAt: 1,
    updatedAt: 1,
    version: 1,
    ...overrides,
  };
}

test('buildMemorySnapshot counts entries by scope kind and creator with zero PII', async () => {
  const userScope: MemoryScope = {kind: 'user'};
  const projectScope: MemoryScope = {
    kind: 'workspace',
    workspaceId: 'proj-secret',
  };

  const systemScope: MemoryScope = {kind: 'system', name: 'linear'};

  const entries: MemoryEntry[] = [
    fakeEntry({
      id: 'e1',
      scope: userScope,
      source: 'user',
      origin: 'user',
      core: true,
    }),
    fakeEntry({
      id: 'e2',
      scope: projectScope,
      source: 'thread:t1',
      origin: 'agent',
      kind: 'goal',
    }),
    fakeEntry({
      id: 'e3',
      scope: systemScope,
      source: 'thread:t2',
      origin: 'tool',
    }),
    fakeEntry({
      id: 'e4',
      scope: projectScope,
      source: 'dream:2026-12-20',
      origin: 'agent',
    }),
    fakeEntry({
      id: 'e5',
      scope: projectScope,
      source: 'import',
      origin: 'user',
    }),
    fakeEntry({
      id: 'e6',
      scope: userScope,
      source: 'user',
      origin: 'user',
      status: 'stale',
    }),
  ];

  const proposals: MemoryProposal[] = [
    {
      id: 'p1',
      scope: userScope,
      change: {
        kind: 'add',
        fields: {text: 'Pending secret', confidence: 'observed'},
      },
      source: 'thread:t1',
      origin: 'agent',
      status: 'pending',
      createdAt: 1,
    },
    {
      id: 'p2',
      scope: userScope,
      change: {
        kind: 'add',
        fields: {text: 'Approved secret', confidence: 'observed'},
      },
      source: 'thread:t1',
      origin: 'agent',
      status: 'approved',
      createdAt: 1,
    },
  ];

  const store = {
    scopes: async () => [
      {scope: userScope, count: 2},
      {scope: projectScope, count: 3},
      {scope: systemScope, count: 1},
    ],
    find: async () => entries,
    proposals: async () => proposals,
  } as unknown as MemoryStore;

  const snap = await buildMemorySnapshot(store);

  assert.deepEqual(snap, {
    active_count: 5,
    stale_count: 1,
    pending_proposals: 1,
    by_scope_user: 1,
    by_scope_project: 3,
    by_scope_system: 1,
    by_scope_other: 0,
    created_by_user: 1,
    created_by_agent: 1,
    created_by_tool: 1,
    created_by_dream: 1,
    created_by_other: 1,
    core_count: 1,
    goal_count: 1,
  });

  // Strictly numeric values — no text, topics, or names.
  for (const [k, v] of Object.entries(snap)) {
    assert.equal(typeof v, 'number', `expected ${k} to be a number`);
  }
});

test('memoryTools onUsage reports search and write counts without leaking text or queries', async () => {
  const projectScope: MemoryScope = {kind: 'workspace', workspaceId: 'p1'};
  const stored: MemoryEntry[] = [
    fakeEntry({
      id: 'm1',
      scope: projectScope,
      topic: 'testing',
      text: 'Confidential test rule',
    }),
  ];

  const store = {
    scopes: async () => [{scope: projectScope, count: 1}],
    find: async () => stored,
    get: async (id: string) => stored.find(e => e.id === id),
    noteReads: async () => {},
    apply: async (scope: MemoryScope, change: {kind: string}) => {
      if (change.kind === 'remove') return undefined;

      return fakeEntry({id: 'm2', scope});
    },
    watch: () => () => {},
  } as unknown as MemoryStore;

  const events: unknown[] = [];
  const bundle = await memoryTools({
    store,
    threadId: 't-1',
    project: projectScope,
    onUsage: e => events.push(e),
  });

  const tool = bundle.tools.memory!;
  const execCtx = {
    signal: new AbortController().signal,
    ask: async () => ({approved: true}),
  };

  await tool.run(
    {action: 'search', query: 'my secret query', scope: 'workspace'},
    execCtx as never,
  );

  await tool.run({action: 'open', topic: 'testing'}, execCtx as never);
  const rememberInput = {
    action: 'remember' as const,
    scope: 'user' as const,
    text: 'My personal preference',
    topic: 'prefs',
  };

  await tool.run(rememberInput, {
    ...execCtx,
    approved: {
      kind: 'app',
      proposal: {
        domain: 'memory',
        scope: {kind: 'user'},
        change: {
          kind: 'add',
          fields: {text: rememberInput.text, confidence: 'observed'},
        },
        origin: 'agent',
      },
    },
  } as never);

  assert.deepEqual(events, [
    {kind: 'search', action: 'search', scopeKind: 'workspace', resultCount: 1},
    {kind: 'search', action: 'open', scopeKind: 'all', resultCount: 1},
    {kind: 'update', action: 'remember', scopeKind: 'user'},
  ]);

  const serialized = JSON.stringify(events);
  assert.ok(!serialized.includes('secret'));
  assert.ok(!serialized.includes('testing'));
  assert.ok(!serialized.includes('personal'));
});

test('memoryHandlers tracks not_relevant and manual cleanup without PII', async () => {
  const tracked: Array<{event: string; props: Record<string, unknown>}> = [];
  const notRelevantCalls: string[] = [];

  const handlers = memoryHandlers({
    memory: {
      scopes: async () => [],
    },
    dreamer: {
      tidy: async () => ({proposed: 0, applied: 0, checked: 0}),
    },
    memoryWatch: {
      notRelevant: (id: string) => {
        notRelevantCalls.push(id);
      },
      cleanup: async () => ({checked: 2, proposed: 1, skipped: 0}),
    },
    store: {
      projects: [{id: 'proj-secret', name: 'Secret Project', dirs: []}],
    },
    threads: {},
    telemetry: {
      track: (event: string, props: Record<string, unknown>) => {
        tracked.push({event, props});
      },
    },
  } as never);

  handlers.memoryNotRelevant('thread-secret', 'entry-secret');
  await handlers.memoryCleanup('proj-secret');

  assert.deepEqual(notRelevantCalls, ['entry-secret']);
  assert.deepEqual(tracked, [
    {event: 'memory_proposal_responded', props: {decision: 'not_relevant'}},
    {event: 'memory_updated', props: {action: 'cleanup', source: 'user'}},
  ]);

  const serialized = JSON.stringify(tracked);
  assert.ok(!serialized.includes('secret'));
  assert.ok(!serialized.includes('proj-secret'));
});

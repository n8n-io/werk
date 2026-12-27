import assert from 'node:assert/strict';
import test from 'node:test';

import type {Bot} from '@n8n-werk/protocol/host-api/bots';
import type {ThreadSummary} from '@n8n-werk/protocol/host-api/types';

import {
  formatBotSchedule,
  indexThreadsById,
  partitionThreads,
  threadStateKey,
} from '../src/renderer/src/features/mobile/mobile-types.ts';

function makeThread(overrides: Partial<ThreadSummary> = {}): ThreadSummary {
  return {
    id: 't-1',
    workspaceId: 'p-1',
    title: 'Thread',
    status: 'idle',
    unread: false,
    interrupted: false,
    failed: false,
    createdAt: 1000,
    updatedAt: 1000,
    ...overrides,
  } as ThreadSummary;
}

test('threadStateKey prioritises waiting > running > interrupted > unread', () => {
  assert.equal(
    threadStateKey(
      makeThread({status: 'waiting', interrupted: true, unread: true}),
    ),
    'waiting',
  );

  assert.equal(
    threadStateKey(
      makeThread({status: 'running', interrupted: true, unread: true}),
    ),
    'running',
  );

  assert.equal(
    threadStateKey(makeThread({interrupted: true, unread: true})),
    'interrupted',
  );

  // A turn that ended in an error reads as failed, not finished.
  assert.equal(
    threadStateKey(makeThread({failed: true, unread: true})),
    'failed',
  );

  assert.equal(threadStateKey(makeThread({unread: true})), 'unread');
  assert.equal(threadStateKey(makeThread()), null);
});

test('partitionThreads splits attention (waiting/running/failed/interrupted/unread) and recent cleanly', () => {
  const threads = [
    makeThread({id: 'idle-1'}),
    makeThread({id: 'wait-1', status: 'waiting'}),
    makeThread({id: 'run-1', status: 'running'}),
    makeThread({id: 'fail-1', failed: true}),
    makeThread({id: 'int-1', interrupted: true}),
    makeThread({id: 'unread-1', unread: true}),
  ];

  const {attention, recent} = partitionThreads(threads);

  assert.deepEqual(
    attention.map(t => t.id),
    ['wait-1', 'run-1', 'fail-1', 'int-1', 'unread-1'],
  );

  assert.deepEqual(
    recent.map(t => t.id),
    ['idle-1'],
  );
});

test('indexThreadsById indexes threads in O(N) for O(1) lookup', () => {
  const t1 = makeThread({id: 'a'});
  const t2 = makeThread({id: 'b'});
  const map = indexThreadsById([t1, t2]);

  assert.equal(map.get('a'), t1);
  assert.equal(map.get('b'), t2);
  assert.equal(map.get('c'), undefined);
});

test('formatBotSchedule returns null for bots without enabled routines and describes daily routines', () => {
  const idleBot = {id: 'b1', routines: []} as unknown as Bot;
  assert.equal(formatBotSchedule(idleBot), null);

  const scheduledBot = {
    id: 'b2',
    routines: [
      {
        id: 'r1',
        enabled: true,
        schedule: {kind: 'daily', time: '09:00'},
      },
    ],
  } as unknown as Bot;

  const label = formatBotSchedule(scheduledBot);
  assert.ok(label && label.toLowerCase().includes('9'));
});

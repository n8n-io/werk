import assert from 'node:assert/strict';
import {test} from 'node:test';

import {historyTool} from '@n8n-loop/core';

import {
  canReadEvidence,
  evidenceReader,
  ordinaryStream,
} from '../src/memory/evidence';
import type {History} from '../src/stores/workspace/types';
import {
  ThreadRegistry,
  type ThreadRegistryDeps,
} from '../src/threads/thread-registry';

test('delegated, steered and resumed work cannot inherit ordinary caller access', () => {
  const user = {
    sessionId: 's',
    seq: 1,
    type: 'turn.started' as const,
    text: 'Check',
  };

  const task = {
    ...user,
    intent: {kind: 'task' as const, fromId: 'bot', fromName: 'bot'},
  };

  const resume = {...user, intent: {kind: 'resume' as const}};
  const history: History = [{role: 'user', content: 'Check'}];
  assert.ok(ordinaryStream([user], history));
  assert.ok(!ordinaryStream([task, user], [...history, ...history]));
  assert.ok(!ordinaryStream([user, resume], history));
  assert.ok(!ordinaryStream([user], []));
  assert.ok(!ordinaryStream([user], [{role: 'user', content: 'Changed'}]));
  assert.ok(!ordinaryStream([{...user, type: 'turn.steered', at: 1}], history));
  assert.equal(ordinaryStream([]), false);
  assert.equal(ordinaryStream([resume]), false);
  assert.equal(ordinaryStream([user, resume]), false);
  assert.equal(ordinaryStream([user, task, resume]), false);
  assert.equal(
    ordinaryStream([user, {...task, type: 'turn.steered', at: 1}, resume]),
    false,
  );
});

test('registry passage provenance binds the owner and checks loaded versions before allowing the PG check', async t => {
  const history: History = [{role: 'user', content: 'Inspect'}];
  const user = {
    sessionId: 's',
    seq: 0,
    type: 'turn.started' as const,
    text: 'Inspect',
  };

  const task = {
    ...user,
    intent: {kind: 'task' as const, fromId: 'bot', fromName: 'bot'},
  };

  const registry = new ThreadRegistry({
    store: {
      loadThreadEvents: async (id: string) => ({
        events: [id === 'delegated' ? task : user],
        history,
        version: 7,
        size: 5,
      }),
      threadVersion: async () => 7,
    },
  } as unknown as ThreadRegistryDeps);

  assert.equal(registry.passageOrigin('caller')('saved'), false);
  await registry.events('caller');
  const owner = {running: true, history};
  const session = t.mock.method(registry, 'liveSession', () => owner as never);
  const eligible = registry.passageOrigin('caller');
  assert.ok(eligible('caller'));
  assert.ok(eligible('saved', '7:2'));
  const pending = registry.events('saved');
  assert.equal(eligible('saved'), false);
  const events = await pending;
  assert.ok(eligible('saved', '7:2'));
  assert.ok(!eligible('saved', '8:0'));
  events.push(user);
  assert.ok(!eligible('saved', '7:2'));
  await registry.events('delegated');
  assert.ok(!eligible('delegated'));
  owner.running = false;
  assert.ok(!eligible('caller'));
  owner.running = true;
  session.mock.mockImplementation(() => ({...owner}) as never);
  assert.ok(!eligible('caller'));
});

test('evidence access requires live ordinary threads in one enabled project', () => {
  const store = {
    project: (id: string) =>
      id === 'gone' ? undefined : {memoryOff: id === 'disabled'},
    thread: (id: string) => {
      if (id === 'deleted') return undefined;
      const [projectId = ''] = id.split(':');

      return {projectId, reviewOf: id.endsWith(':review')};
    },
  };

  const bots = {
    ofThread: (id: string) => id.endsWith(':bot'),
    ofProject: (id: string) => id === 'bots',
  };

  assert.ok(canReadEvidence(store, bots, 'p:a', 'p:b'));
  assert.equal(canReadEvidence(store, undefined, 'p:a', 'p:b'), false);

  for (const id of ['deleted', 'p:review', 'p:bot', 'other:b']) {
    assert.equal(canReadEvidence(store, bots, 'p:a', id), false);
    assert.equal(canReadEvidence(store, bots, id, 'p:a'), false);
  }

  for (const id of ['gone', 'disabled', 'bots']) {
    assert.equal(canReadEvidence(store, bots, id, id), false);
  }
});

test('read_history issues and reopens unique quotes without falling back', async () => {
  const current: History = [
    {role: 'user', content: 'question'},
    {role: 'assistant', content: 'first answer'},
    {role: 'user', content: 'again again'},
  ];

  let allowed = true;
  let reads = 0;
  const tool = historyTool(() => current, {
    loadFull: async () => assert.fail('Never load the full transcript'),
    evidence: evidenceReader(
      'current',
      async id => allowed && ['past', 'current'].includes(id),
      async id => {
        reads++;
        assert.equal(id, 'past');

        return {
          messages: [{role: 'user', content: 'prior question'}],
          totalTurns: 1,
        };
      },
    ),
  });

  const run = (input: object) => tool.run(input, {} as never);
  const local = await run({turn: 1, quote: 'first answer'});
  assert.ok(local.ok);
  const evidence = JSON.parse(local.output).token;
  assert.deepEqual(await run({evidence}), local);
  assert.equal(reads, 0);
  assert.equal((await run({turn: 2, quote: 'again'})).ok, false);
  assert.equal((await run({turn: 2, quote: 'first answer'})).ok, false);
  assert.equal((await run({evidence, turn: 1})).ok, false);
  assert.equal((await run({evidence: 'broken'})).ok, false);
  const saved = await run({thread_id: 'past', turn: 1, quote: 'prior'});
  assert.ok(saved.ok);
  const token = JSON.parse(saved.output).token;
  assert.deepEqual(await run({evidence: token}), saved);
  allowed = false;
  const denied = await run({evidence: token});
  assert.equal(denied.ok, false);
  assert.doesNotMatch(denied.output, /prior|past/);
  assert.equal(reads, 2);
});

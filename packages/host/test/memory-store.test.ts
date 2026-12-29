import assert from 'node:assert/strict';
import {mkdtempSync, readFileSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {test} from 'node:test';

import {MemorySecretError, type MemoryScope} from '@n8n-werk/protocol';

import {JsonMemoryStore} from '../src/stores/memory-store.ts';
import {testEnv} from './host-env.ts';

const repo: MemoryScope = {kind: 'repo', remote: 'github.com/acme/api'};
const user: MemoryScope = {kind: 'user'};

function fresh(known: string[] = []) {
  const dir = mkdtempSync(path.join(tmpdir(), 'loop-memory-'));

  return {dir, store: new JsonMemoryStore(testEnv(dir), () => known)};
}

const add = (text: string, topic?: string) =>
  ({
    kind: 'add',
    fields: {text, confidence: 'observed', ...(topic && {topic})},
  }) as const;

test('a proposal becomes an entry only once approved', async () => {
  const {store} = fresh();
  const proposal = await store.propose({
    scope: repo,
    change: add('Tests need `pnpm turbo test --filter desktop`', 'testing'),
    source: 'thread:t1',
    origin: 'user',
  });

  assert.deepEqual(await store.find({scopes: [repo]}), []);
  assert.equal((await store.proposals([repo])).length, 1);

  const entry = await store.approve(proposal.id, 'user');
  assert.equal(entry?.topic, 'testing');
  assert.equal(entry?.source, 'thread:t1');
  assert.equal((await store.proposals()).length, 0);
  assert.equal((await store.find({scopes: [repo], text: 'TURBO'})).length, 1);
  assert.equal((await store.find({scopes: [user]})).length, 0);
  await assert.rejects(store.approve(proposal.id, 'user'));
});

test('a note kept from a thread remembers the thread, still as the user', async () => {
  const {store} = fresh();
  const kept = await store.apply(
    user,
    add('Uses pnpm'),
    'user',
    undefined,
    'thread:t9',
  );

  const plain = await store.apply(user, add('Prefers tabs'), 'user');

  assert.equal(kept?.source, 'thread:t9');
  assert.equal(kept?.origin, 'user');
  assert.equal(plain?.source, 'user');
});

test('rejected proposals change nothing', async () => {
  const {store} = fresh();
  const p = await store.propose({
    scope: user,
    change: add('Prefers tabs'),
    source: 'thread:t1',
    origin: 'agent',
  });

  await store.reject(p.id);
  assert.deepEqual(await store.find({scopes: [user]}), []);
});

test('edits, removals and reverts are kept in history', async () => {
  const {store} = fresh();
  const entry = (await store.apply(user, add('Uses pnpm'), 'user'))!;
  await store.apply(
    user,
    {kind: 'update', entryId: entry.id, fields: {text: 'Uses pnpm 10'}},
    'user',
  );

  await store.apply(user, {kind: 'remove', entryId: entry.id}, 'user');
  assert.equal(await store.get(entry.id), undefined);

  const back = await store.revert(entry.id, 2, 'user');
  assert.equal(back?.text, 'Uses pnpm 10');
  assert.equal(back?.version, 4);

  const history = await store.history(entry.id);
  assert.deepEqual(
    history.map(r => r.version),
    [1, 2, 3, 4],
  );

  assert.equal(history[2]!.after, null);
});

test('stale, expired and pinned entries', async () => {
  const {store} = fresh();
  const a = (await store.apply(user, add('Old fact'), 'user'))!;
  await store.apply(
    user,
    {kind: 'update', entryId: a.id, fields: {}, status: 'stale'},
    'user',
  );

  await store.apply(
    user,
    {
      kind: 'add',
      fields: {text: 'Expired', confidence: 'observed', expires: 1},
    },
    'user',
  );

  await store.apply(user, add('Newer'), 'user');
  await store.apply(
    user,
    {
      kind: 'add',
      fields: {text: 'Pinned', confidence: 'inferred', pinned: true},
    },
    'user',
  );

  const shown = await store.find({scopes: [user]});
  assert.deepEqual(
    shown.map(e => e.text),
    ['Pinned', 'Newer'],
  );

  assert.equal((await store.find({scopes: [user], all: true})).length, 4);
});

test('entries can only be changed within their scope', async () => {
  const {store} = fresh();
  const e = (await store.apply(repo, add('Repo fact'), 'user'))!;
  await assert.rejects(
    store.apply(user, {kind: 'remove', entryId: e.id}, 'user'),
    /not found/,
  );
});

test('secrets are refused, in proposals and direct writes', async () => {
  const {store} = fresh(['my-saved-key-123']);
  await assert.rejects(
    store.propose({
      scope: user,
      change: add('Key is sk-ant-api03-abcdefghijklmnopqrstuvwxyz'),
      source: 'thread:t1',
      origin: 'tool',
    }),
    MemorySecretError,
  );

  await assert.rejects(
    store.apply(user, add('Use my-saved-key-123 for prod'), 'user'),
    MemorySecretError,
  );

  assert.equal((await store.proposals()).length, 0);
});

test('undo removes what a change added and puts back what it changed', async () => {
  const {store} = fresh();
  const e = await store.apply(repo, add('Uses npm'), 'dream:d1');
  await store.apply(
    repo,
    {kind: 'update', entryId: e!.id, fields: {text: 'Uses pnpm'}},
    'dream:d1',
  );

  assert.equal((await store.undo(e!.id, 2, 'user'))?.text, 'Uses npm');
  assert.equal(await store.undo(e!.id, 1, 'user'), null);
  assert.deepEqual(await store.find({scopes: [repo]}), []);

  const feed = await store.changes({scopes: [repo]});
  assert.equal(feed.length, 4);
  assert.equal(feed[0]!.after, null);
});

test('unanswered proposals expire after a week, and old agent ones on upgrade', async () => {
  const {dir, store} = fresh();
  const p = await store.propose({
    scope: repo,
    change: add('Old suggestion'),
    source: 'thread:t1',
    origin: 'agent',
  });

  const file = path.join(dir, 'memory', 'memory.json');
  const data = JSON.parse(readFileSync(file, 'utf8'));
  data.proposals[0].createdAt = Date.now() - 8 * 24 * 60 * 60_000;
  writeFileSync(file, JSON.stringify(data));
  assert.deepEqual(await new JsonMemoryStore(testEnv(dir)).proposals(), []);

  data.version = 1;
  data.proposals[0].createdAt = Date.now();
  writeFileSync(file, JSON.stringify(data));
  assert.deepEqual(await new JsonMemoryStore(testEnv(dir)).proposals(), []);
  void p;
});

test('another copy of the app sees the same memory', async () => {
  const {dir, store} = fresh();
  await store.apply(user, add('Shared'), 'user');
  const other = new JsonMemoryStore(testEnv(dir));
  assert.equal((await other.find({scopes: [user]}))[0]?.text, 'Shared');
  await other.apply(user, add('From the other'), 'user');
  assert.equal((await store.find({scopes: [user]})).length, 2);
});

test('history() and changes() normalize legacy project/group scopes in history.jsonl', async () => {
  const {dir, store} = fresh();
  await store.apply(user, add('Init'), 'user');
  const historyPath = path.join(dir, 'memory', 'history.jsonl');
  const legacyRevision = {
    entryId: 'm_legacy_1',
    version: 1,
    at: Date.now(),
    actor: 'agent',
    before: null,
    after: {
      id: 'm_legacy_1',
      scope: {kind: 'project', projectId: 'ws-legacy'},
      topic: 'rules',
      text: 'Legacy workspace fact',
      status: 'active',
      version: 1,
      createdAt: Date.now(),
      updatedAt: Date.now(),
      source: 'thread:t1',
      origin: 'agent',
      confidence: 'stated',
    },
  };

  writeFileSync(historyPath, `${JSON.stringify(legacyRevision)}\n`, {
    flag: 'a',
  });

  const hist = await store.history('m_legacy_1');
  assert.equal(hist.length, 1);
  assert.deepEqual(hist[0]!.after?.scope, {
    kind: 'workspace',
    workspaceId: 'ws-legacy',
  });

  const changes = await store.changes({
    scopes: [{kind: 'workspace', workspaceId: 'ws-legacy'}],
  });

  assert.equal(changes.length, 1);
  assert.deepEqual(changes[0]!.after?.scope, {
    kind: 'workspace',
    workspaceId: 'ws-legacy',
  });
});

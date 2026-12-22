import assert from 'node:assert/strict';
import {mkdtempSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';

import {memoryTools} from '@n8n-werk/core';
import {type MemoryScope, memoryScopeKey} from '@n8n-werk/protocol';

import type {AppContext} from '../src/app-context.ts';
import {fileStorage} from '../src/data/file-storage.ts';
import {memoryHandlers} from '../src/handlers/memory-handlers.ts';
import {projectHandlers} from '../src/handlers/project-handlers.ts';
import {
  projectMemoryScopes,
  threadMemoryScopes,
} from '../src/memory/long-term-memory.ts';
import {JsonMemoryStore} from '../src/stores/memory-store.ts';
import {WorkspaceStore} from '../src/stores/workspace-store.ts';
import {testEnv} from './host-env.ts';

const add = (text: string) =>
  ({kind: 'add', fields: {text, confidence: 'observed'}}) as const;

async function fixture() {
  const dir = mkdtempSync(join(tmpdir(), 'werk-project-memory-'));
  const store = await WorkspaceStore.open(dir, join(dir, 'data'));
  const id = store.projects[0]!.id;
  const memory = new JsonMemoryStore(testEnv(join(dir, 'data')), () => []);

  for (const groupId of ['a', 'b'])
    store.saveWorkspaceGroup(id, {
      id: groupId,
      name: groupId.toUpperCase(),
      description: '',
      notes: '',
      issueIds: [],
      linearProjectIds: [],
      worktreeIds: [],
    });

  const scope = (groupId: string): MemoryScope => ({
    kind: 'group',
    projectId: id,
    groupId,
  });

  const ctx = {
    store,
    memory,
    storage: fileStorage(join(dir, 'data')),
    settings: {featureFlag: (flag: string) => flag === 'projects'},
    memoryWatch: {feedback() {}},
    telemetry: {track() {}},
    bots: {ofProject: () => undefined},
    threads: {discard() {}},
    queue: {clear() {}},
    drainOrchestrator: async () => {},
    activate() {},
    broadcastWorkspace() {},
  } as unknown as AppContext;

  const tools = (threadId: string, askFirst = false) =>
    memoryTools({
      store: memory,
      threadId,
      askFirst: () => askFirst,
      ...projectMemoryScopes(store, id),
      group: () => threadMemoryScopes(store, id, threadId, true).group,
    });

  return {store, id, memory, scope, ctx, tools};
}

test('a group scope has its own key', () => {
  assert.equal(
    memoryScopeKey({kind: 'group', projectId: 'p', groupId: 'g'}),
    'group:p:g',
  );

  assert.notEqual(
    memoryScopeKey({kind: 'group', projectId: 'p', groupId: 'g'}),
    memoryScopeKey({kind: 'project', projectId: 'group:p:g'}),
  );
});

test('a thread reads the memory of the named project it is in now', async () => {
  const {store, id, scope} = await fixture();
  const group = (threadId: string, on = true) =>
    threadMemoryScopes(store, id, threadId, on).group;

  store.addWorktree(id, {id: 'w', repos: [], createdAt: 1});
  store.moveWorktreesToGroup(id, 'a', ['w']);
  const tree = store.createThread(id, 'In a worktree', undefined, 'w');
  const plain = store.createThread(id, 'Plain');
  const loose = store.createThread(id, 'No project');
  const orchestrator = store.createThread(
    id,
    'B',
    undefined,
    undefined,
    'local',
    {
      orchestratorGroupId: 'b',
    },
  );

  store.moveThreadToGroup(id, 'a', plain.id);

  assert.deepEqual(group(tree.id), scope('a'));
  assert.deepEqual(group(plain.id), scope('a'));
  assert.deepEqual(group(orchestrator.id), scope('b'));
  assert.equal(group(loose.id), undefined);
  assert.equal(group('missing'), undefined);

  const scopes = threadMemoryScopes(store, id, plain.id, true);
  assert.deepEqual(scopes.project, {kind: 'project', projectId: id});
  assert.deepEqual(scopes.alsoRead, [scope('a')]);
  assert.deepEqual(threadMemoryScopes(store, id, loose.id, true).alsoRead, []);

  // Projects turned off: no named project's memory.
  assert.equal(group(plain.id, false), undefined);

  // A move changes what the next call gives.
  store.moveThreadToGroup(id, 'b', plain.id);
  store.moveWorktreesToGroup(id, 'b', ['w']);
  assert.deepEqual(group(plain.id), scope('b'));
  assert.deepEqual(group(tree.id), scope('b'));
  store.moveThreadToGroup(id, 'default', plain.id);
  store.moveWorktreesToGroup(id, 'default', ['w']);
  assert.equal(group(plain.id), undefined);
  assert.equal(group(tree.id), undefined);

  // The workspace's memory off turns the named project's off too.
  store.moveThreadToGroup(id, 'a', plain.id);
  store.project(id)!.memoryOff = true;
  assert.equal(group(plain.id), undefined);
});

test("a thread finds its own named project's entries and nobody else's", async () => {
  const {store, id, memory, scope, tools} = await fixture();
  const inA = store.createThread(id, 'In A');
  const loose = store.createThread(id, 'No project');
  store.moveThreadToGroup(id, 'a', inA.id);
  await memory.apply(scope('a'), add('Launch A ships in March'), 'user');
  await memory.apply(scope('b'), add('Launch B ships in June'), 'user');

  const provider = await tools(inA.id);
  const tool = provider.tools.memory!;
  const search = async (t: typeof tool, input: object = {}) =>
    (
      await t.run(
        {action: 'search', query: 'launch ships', ...input},
        {} as never,
      )
    ).output;

  assert.match(provider.sections![0]!.context!, /March/);
  assert.doesNotMatch(provider.sections![0]!.context!, /June/);
  assert.match(await search(tool), /March/);
  assert.doesNotMatch(await search(tool), /June/);
  assert.match(await search(tool, {scope: 'named-project'}), /March/);
  assert.doesNotMatch(await search(tool, {scope: 'project'}), /March|June/);

  const outside = await tools(loose.id);
  assert.doesNotMatch(outside.sections![0]!.context!, /March|June/);
  assert.doesNotMatch(await search(outside.tools.memory!), /March|June/);
  assert.doesNotMatch(
    await search(outside.tools.memory!, {scope: 'named-project'}),
    /March|June/,
  );

  // The same session after a move: the next turn's context and searches are the new project's.
  store.moveThreadToGroup(id, 'b', inA.id);
  const context = await provider.sections![0]!.refreshContext!();
  assert.match(context, /June/);
  assert.doesNotMatch(context, /March/);
  assert.match(await search(tool), /June/);
  assert.doesNotMatch(await search(tool), /March/);
});

test("a write to the named project's memory always waits for the user, and only while the thread is in it", async () => {
  const {store, id, memory, scope, ctx, tools} = await fixture();
  const thread = store.createThread(id, 'In A');
  const loose = store.createThread(id, 'No project');
  store.moveThreadToGroup(id, 'a', thread.id);
  const tool = (await tools(thread.id)).tools.memory!;
  const handlers = memoryHandlers(ctx);

  const remember = async (text: string) => {
    const input = {action: 'remember', scope: 'named-project', text};
    const approval = await tool.policy.approval!(input, {} as never);
    assert.ok(approval);
    // No card in the thread, even though nothing asked first: it waits in the store instead.
    assert.equal(approval.decision, 'allow');
    const out = await tool.run(input, {approved: approval.action} as never);
    assert.match(out.output, /Not saved yet/);
  };

  await remember('Launch A ships in March');
  assert.deepEqual(await memory.find({scopes: [scope('a')]}), []);
  const [first] = await memory.proposals();
  assert.deepEqual(first?.scope, scope('a'));
  assert.equal(first?.source, `thread:${thread.id}`);

  const entry = await handlers.memoryApprove(first!.id);
  assert.deepEqual(entry?.scope, scope('a'));
  assert.equal((await memory.find({scopes: [scope('a')]})).length, 1);

  // Changing or forgetting such an entry waits too.
  await tool.run({action: 'search', query: 'launch'}, {} as never);
  const forget = {action: 'forget', entry_id: entry!.id};
  const approval = await tool.policy.approval!(forget, {} as never);
  await tool.run(forget, {approved: approval!.action} as never);
  assert.equal((await memory.find({scopes: [scope('a')]})).length, 1);
  const [removal] = await memory.proposals();
  assert.equal(removal?.change.kind, 'remove');
  await memory.reject(removal!.id);

  // Approved after the thread left the project: refused, and no longer pending.
  await remember('Launch A needs sign-off from legal');
  const [second] = await memory.proposals();
  store.moveThreadToGroup(id, 'b', thread.id);
  await assert.rejects(
    async () => handlers.memoryApprove(second!.id),
    /no longer in that project/,
  );

  assert.deepEqual(await memory.proposals(), []);
  assert.equal((await memory.find({scopes: [scope('a')]})).length, 1);
  assert.deepEqual(await memory.find({scopes: [scope('b')]}), []);

  // A thread in no named project has nowhere to write it.
  const outside = (await tools(loose.id)).tools.memory!;
  await assert.rejects(
    async () =>
      outside.policy.approval!(
        {action: 'remember', scope: 'named-project', text: 'Nope'},
        {} as never,
      ),
    /not in a named project/,
  );
});

test('deleting a named project deletes its memory and pending proposals, and nothing else', async () => {
  const {store, id, memory, scope, ctx} = await fixture();
  const workspace: MemoryScope = {kind: 'project', projectId: id};
  const handlers = projectHandlers(ctx);
  const kept = await memory.apply(scope('b'), add('B stays'), 'user');
  const gone = await memory.apply(scope('a'), add('A goes'), 'user');
  await memory.apply(workspace, add('Workspace stays'), 'user');
  await memory.propose({
    scope: scope('a'),
    change: add('A pending'),
    source: 'thread:t',
    origin: 'agent',
  });

  await assert.rejects(memory.deleteGroupMemory(workspace), /named project/);

  // A rename keeps the memory: it's kept by the project's id.
  const group = store.project(id)!.groups!.find(g => g.id === 'a')!;
  await handlers.saveWorkspaceGroup(id, {...group, name: 'Renamed'}, 'edit');
  assert.equal((await memory.find({scopes: [scope('a')]})).length, 1);

  const impact = await handlers.workspaceGroupImpact(id, 'a');
  assert.equal(impact.memories, 1);
  await handlers.deleteWorkspaceGroup(id, 'a', impact.revision);

  assert.deepEqual(await memory.find({scopes: [scope('a')], all: true}), []);
  assert.deepEqual(await memory.proposals(), []);
  assert.deepEqual(await memory.history(gone!.id), []);
  assert.equal((await memory.find({scopes: [scope('b')]}))[0]?.id, kept!.id);
  assert.equal((await memory.find({scopes: [workspace]})).length, 1);
});

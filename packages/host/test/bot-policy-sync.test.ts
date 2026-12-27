import assert from 'node:assert/strict';
import {mkdirSync, mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {after, mock, test} from 'node:test';

import {listProviders, snapshotCatalog} from '@n8n-werk/core';
import type {BotInput} from '@n8n-werk/protocol/host-api/bots';

import type {AppContext} from '../src/app-context.ts';
import {botGate} from '../src/bots/bot-gate.ts';
import {botForThread, composeBots} from '../src/composition/bots.ts';
import {MemoryDocuments} from '../src/data/memory-storage.ts';
import {applySettings} from '../src/settings-apply.ts';
import {SettingsStore} from '../src/stores/settings-store.ts';
import {WorkspaceStore} from '../src/stores/workspace-store.ts';
import {testEnv} from './host-env.ts';

const catalog = snapshotCatalog();
const tempDirs: string[] = [];

after(() => {
  for (const dir of tempDirs) rmSync(dir, {recursive: true, force: true});
});

async function setup() {
  const home = mkdtempSync(join(tmpdir(), 'loop-bot-policy-'));
  tempDirs.push(home);
  const dataDir = join(home, 'data');
  const repoDir = join(home, 'repo');
  mkdirSync(dataDir, {recursive: true});
  mkdirSync(repoDir, {recursive: true});

  const env = testEnv(dataDir);
  const store = await WorkspaceStore.open(null, dataDir);
  const settings = await SettingsStore.open(env);
  const credentialId = settings.addCredential(
    {
      name: 'Anthropic',
      providerId: 'anthropic',
      adapter: 'anthropic',
      apiKey: 'key',
    },
    listProviders(catalog),
  );

  const [modelId] = settings.addModels(
    [
      {
        kind: 'catalog',
        providerId: 'anthropic',
        modelId: 'claude-sonnet-5-5',
        credentialId,
      },
    ],
    catalog,
  );

  const userProject = store.createWorkspace({
    name: 'repo',
    sources: [{kind: 'folder', path: repoDir}],
  });

  const applyPolicy = mock.fn<(threadId?: string) => void>();
  const invalidate = mock.fn<(threadId: string) => void>();
  const invalidateAll = mock.fn<() => void>();
  const broadcastSession = mock.fn<(withEvents?: boolean) => void>();
  const broadcastSettings = mock.fn<() => void>();
  const broadcastWorkspace = mock.fn<() => void>();
  const push = mock.fn<(event: string, payload: unknown) => void>();

  const ctx = {
    env,
    store,
    settings,
    catalog,
    storage: {documents: new MemoryDocuments()},
    threads: {
      applyPolicy,
      invalidate,
      invalidateAll,
      status: () => 'idle',
      peekEvents: () => [],
      discard: () => {},
    },
    events: {push},
    queue: {add: () => {}, list: () => []},
    attention: {markUnread: () => false},
    startTurn: () => {},
    broadcastSession,
    broadcastSettings,
    broadcastWorkspace,
  } as unknown as AppContext;

  const bots = await composeBots(ctx);
  (ctx as {bots: typeof bots}).bots = bots;

  const baseInput: BotInput = {
    name: 'Mira',
    job: 'Chief of staff.',
    mcpServers: ['linear', 'slack'],
    access: {linear: 'read', slack: 'ask'},
    policy: 'ask',
    routines: [],
  };

  return {
    ctx,
    store,
    settings,
    bots,
    modelId: modelId!,
    userProject,
    baseInput,
    applyPolicy,
    invalidate,
    broadcastSession,
    broadcastWorkspace,
    push,
  };
}

test('composer policy change syncs back to bot.policy and survives subsequent syncPlace', async () => {
  const s = await setup();
  const bot = s.bots.save(null, s.baseInput);

  assert.equal(bot.policy, 'ask');
  assert.equal(s.store.thread(bot.threadId)?.policy, 'ask');

  const pushesBefore = s.push.mock.callCount();

  // Change policy in the bot thread's composer.
  applySettings(s.ctx, {
    type: 'settings.setThreadAccess',
    threadId: bot.threadId,
    policy: 'yolo',
  });

  assert.equal(s.store.thread(bot.threadId)?.policy, 'yolo');
  assert.equal(s.bots.ofThread(bot.threadId)?.policy, 'yolo');
  assert.equal(s.applyPolicy.mock.callCount(), 1);
  assert.deepEqual(s.applyPolicy.mock.calls[0]?.arguments, [bot.threadId]);
  // Notified clients of the bot change without triggering syncPlace loops.
  assert.equal(s.push.mock.callCount(), pushesBefore + 1);
  assert.equal(s.push.mock.calls.at(-1)?.arguments[0], 'botsChanged');

  // Later saving an unrelated bot setting (e.g. a trigger or name) keeps yolo instead of reverting to ask.
  const current = s.bots.ofThread(bot.threadId)!;
  s.bots.save(bot.id, {
    name: 'Mira Updated',
    job: current.job,
    mcpServers: current.mcpServers,
    access: current.access,
    policy: current.policy,
    routines: current.routines,
    triggers: [
      {
        when: {source: 'loop', event: 'thread.finished'},
        prompt: 'Check the finished thread.',
        enabled: true,
      },
    ],
  });

  assert.equal(s.bots.ofThread(bot.threadId)?.policy, 'yolo');
  assert.equal(s.store.thread(bot.threadId)?.policy, 'yolo');
  assert.equal(s.store.thread(bot.threadId)?.title, 'Mira Updated');
});

test('updating bot.policy in Bot Settings applies immediately to the live bot session', async () => {
  const s = await setup();
  const bot = s.bots.save(null, s.baseInput);
  s.applyPolicy.mock.resetCalls();
  s.invalidate.mock.resetCalls();
  s.broadcastSession.mock.resetCalls();

  s.bots.save(bot.id, {...s.baseInput, policy: 'yolo'});

  assert.equal(s.store.thread(bot.threadId)?.policy, 'yolo');
  assert.equal(s.invalidate.mock.callCount(), 1);
  assert.deepEqual(s.invalidate.mock.calls[0]?.arguments, [bot.threadId]);
  assert.equal(s.applyPolicy.mock.callCount(), 1);
  assert.deepEqual(s.applyPolicy.mock.calls[0]?.arguments, [bot.threadId]);
  assert.equal(s.broadcastSession.mock.callCount(), 1);
  assert.deepEqual(s.broadcastSession.mock.calls[0]?.arguments, [false]);
});

test('bot policy changes from Bot Settings propagate to active spawned child threads only', async () => {
  const s = await setup();
  const bot = s.bots.save(null, s.baseInput);
  const otherBot = s.bots.save(null, {...s.baseInput, name: 'Other'});

  const activeChildA = s.store.createThread(
    s.userProject.id,
    'Active child A',
    s.modelId,
    undefined,
    'local',
    {policy: 'ask', startedBy: bot.threadId},
  );

  const activeChildB = s.store.createThread(
    s.userProject.id,
    'Active child B',
    s.modelId,
    undefined,
    'local',
    {policy: 'ask', startedBy: bot.threadId, privateTo: bot.id},
  );

  const archivedChild = s.store.createThread(
    s.userProject.id,
    'Archived child',
    s.modelId,
    undefined,
    'local',
    {policy: 'ask', startedBy: bot.threadId},
  );

  s.store.updateThread(archivedChild.id, {archivedAt: Date.now()});

  const unrelatedThread = s.store.createThread(
    s.userProject.id,
    'Unrelated user thread',
    s.modelId,
    undefined,
    'local',
    {policy: 'ask'},
  );

  const otherBotChild = s.store.createThread(
    s.userProject.id,
    'Other bot child',
    s.modelId,
    undefined,
    'local',
    {policy: 'ask', startedBy: otherBot.threadId},
  );

  s.applyPolicy.mock.resetCalls();

  // Change policy via Bot Settings.
  s.bots.save(bot.id, {...s.baseInput, policy: 'yolo'});

  assert.equal(s.store.thread(activeChildA.id)?.policy, 'yolo');
  assert.equal(s.store.thread(activeChildB.id)?.policy, 'yolo');
  assert.equal(s.store.thread(archivedChild.id)?.policy, 'ask');
  assert.equal(s.store.thread(unrelatedThread.id)?.policy, 'ask');
  assert.equal(s.store.thread(otherBotChild.id)?.policy, 'ask');

  const appliedTo = s.applyPolicy.mock.calls.map(c => c.arguments[0]);
  assert.deepEqual(
    appliedTo.toSorted(),
    [bot.threadId, activeChildA.id, activeChildB.id].toSorted(),
  );

  // Saving an unrelated bot edit does not overwrite a child's manually overridden policy.
  s.store.updateThread(activeChildA.id, {policy: 'read-only'});
  s.applyPolicy.mock.resetCalls();
  s.bots.save(bot.id, {...s.baseInput, name: 'Mira Renamed', policy: 'yolo'});

  assert.equal(s.store.thread(activeChildA.id)?.policy, 'read-only');
  assert.deepEqual(
    s.applyPolicy.mock.calls.map(c => c.arguments[0]),
    [bot.threadId],
  );
});

test('bot policy changes from the composer propagate to active spawned child threads only', async () => {
  const s = await setup();
  const bot = s.bots.save(null, s.baseInput);

  const activeChild = s.store.createThread(
    s.userProject.id,
    'Active child',
    s.modelId,
    undefined,
    'local',
    {policy: 'ask', startedBy: bot.threadId},
  );

  const archivedChild = s.store.createThread(
    s.userProject.id,
    'Archived child',
    s.modelId,
    undefined,
    'local',
    {policy: 'ask', startedBy: bot.threadId},
  );

  s.store.updateThread(archivedChild.id, {archivedAt: Date.now()});

  const unrelatedThread = s.store.createThread(
    s.userProject.id,
    'Unrelated',
    s.modelId,
    undefined,
    'local',
    {policy: 'ask'},
  );

  s.applyPolicy.mock.resetCalls();

  applySettings(s.ctx, {
    type: 'settings.setThreadAccess',
    threadId: bot.threadId,
    policy: 'auto',
  });

  assert.equal(s.bots.ofThread(bot.threadId)?.policy, 'auto');
  assert.equal(s.store.thread(bot.threadId)?.policy, 'auto');
  assert.equal(s.store.thread(activeChild.id)?.policy, 'auto');
  assert.equal(s.store.thread(archivedChild.id)?.policy, 'ask');
  assert.equal(s.store.thread(unrelatedThread.id)?.policy, 'ask');

  const appliedTo = s.applyPolicy.mock.calls.map(c => c.arguments[0]);
  assert.deepEqual(
    appliedTo.toSorted(),
    [bot.threadId, activeChild.id].toSorted(),
  );
});

test('hidden threads follow their owner even without a parent link; visible and archived threads keep their apps', async () => {
  const s = await setup();
  const bot = s.bots.save(null, s.baseInput);
  const project = s.userProject.id;
  const child = (title: string, privateTo?: string) =>
    s.store.createThread(project, title, s.modelId, undefined, 'local', {
      ...(privateTo ? {privateTo} : {startedBy: bot.threadId}),
      policy: 'ask',
      mcpServers: ['linear'],
    });

  const hidden = child('Hidden', bot.id);
  const archived = child('Archived', bot.id);
  const visible = child('Visible');
  s.store.updateThread(archived.id, {archivedAt: Date.now()});

  const owner = () => botForThread(s.ctx, project, hidden.id);
  assert.equal(botForThread(s.ctx, project, visible.id), undefined);
  const rule = {
    decision: 'deny',
    match: {kind: 'mcp', server: 'slack', tool: 'send'},
  } as const;

  s.bots.remember(bot.id, [rule]);
  assert.deepEqual(owner()?.rules, [rule]);

  const gate = botGate(s.ctx, owner);
  const write = () =>
    gate.gate?.(
      {} as never,
      {
        decision: 'allow',
        readOnly: false,
        action: {kind: 'mcp', server: 'slack', tool: 'send', input: {}},
      } as never,
    );

  s.bots.save(bot.id, {...s.baseInput, access: {slack: 'read'}});
  assert.equal((await write())?.decision, 'deny');
  assert.ok(s.invalidate.mock.calls.some(c => c.arguments[0] === hidden.id));
  s.invalidate.mock.resetCalls();
  s.bots.save(bot.id, {
    ...s.baseInput,
    access: {slack: 'read'},
    mcpServers: [],
  });

  assert.deepEqual(s.store.thread(hidden.id)?.mcpServers, []);

  for (const id of [archived.id, visible.id]) {
    assert.deepEqual(s.store.thread(id)?.mcpServers, ['linear']);
    assert.ok(!s.invalidate.mock.calls.some(c => c.arguments[0] === id));
  }

  assert.ok(s.invalidate.mock.calls.some(c => c.arguments[0] === hidden.id));

  applySettings(s.ctx, {
    type: 'settings.setThreadAccess',
    threadId: bot.threadId,
    policy: 'read-only',
  });

  assert.equal(s.store.thread(hidden.id)?.policy, 'read-only');
  assert.ok(s.applyPolicy.mock.calls.some(c => c.arguments[0] === hidden.id));
  assert.equal(s.store.thread(archived.id)?.policy, 'ask');

  s.invalidate.mock.resetCalls();
  s.bots.delete(bot.id);

  for (const id of [hidden.id, archived.id]) {
    assert.equal(s.store.thread(id)?.privateTo, undefined);
    assert.equal(s.store.thread(id)?.mcpServers, undefined);
    assert.ok(s.invalidate.mock.calls.some(c => c.arguments[0] === id));
  }

  assert.deepEqual(s.store.thread(visible.id)?.mcpServers, ['linear']);
  assert.equal(owner(), undefined);
  assert.equal((await write())?.decision, 'allow');
});

test('per-app botGate read and ask controls stay intact when bot policy is synced to yolo', async () => {
  const s = await setup();
  const bot = s.bots.save(null, s.baseInput);

  applySettings(s.ctx, {
    type: 'settings.setThreadAccess',
    threadId: bot.threadId,
    policy: 'yolo',
  });

  const gate = botGate(s.ctx, () => s.bots.ofThread(bot.threadId));
  const call = {signal: new AbortController().signal} as never;

  const linearWrite = await gate.gate!(call, {
    decision: 'allow',
    readOnly: false,
    action: {kind: 'mcp', server: 'linear', tool: 'save_issue', input: {}},
  } as never);

  assert.equal(linearWrite?.decision, 'deny');

  const slackWrite = await gate.gate!(call, {
    decision: 'allow',
    readOnly: false,
    action: {
      kind: 'mcp',
      server: 'slack',
      tool: 'slack_send_message',
      input: {},
    },
  } as never);

  assert.equal(slackWrite?.decision, 'ask');
});

test('syncPlace reuses an unbound bot folder source id and composeBots heals duplicate bot folder sources on startup', async () => {
  const s = await setup();
  const bot = s.bots.save(null, s.baseInput);
  const project = s.store.workspace(bot.workspaceId)!;
  const originalSource = project.sources[0]!;
  assert.equal(originalSource.kind, 'folder');

  // Simulate another host having synced this bot with an unbound own-folder source (empty path).
  project.sources = [{...originalSource, path: ''}];
  s.bots.save(bot.id, {...s.baseInput, name: 'Mira Synced'});

  const afterSync = s.store.workspace(bot.workspaceId)!;
  assert.equal(afterSync.sources.length, 1);
  assert.equal(afterSync.sources[0]!.id, originalSource.id);
  assert.equal(afterSync.sources[0]!.kind, 'folder');
  assert.ok(afterSync.sources[0]!.path.endsWith(bot.id));

  // Simulate an already-corrupted bot project with duplicate folder sources and reopen composeBots.
  afterSync.sources = [
    {...afterSync.sources[0]!},
    {id: 'dup-1', kind: 'folder', name: bot.id, path: ''},
    {
      id: 'dup-2',
      kind: 'folder',
      name: bot.id,
      path: afterSync.sources[0]!.path,
    },
  ];

  await s.bots.flush();
  await composeBots(s.ctx);

  const healed = s.store.workspace(bot.workspaceId)!;
  assert.equal(healed.sources.length, 1);
  assert.equal(healed.sources[0]!.id, originalSource.id);
});

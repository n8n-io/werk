import assert from 'node:assert/strict';
import {mkdirSync, mkdtempSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {mock, test} from 'node:test';

import {listProviders, snapshotCatalog} from '@n8n-werk/core';

import {testEnv} from './host-env.ts';

const catalog = snapshotCatalog();
const noMcp = {servers: []} as never;

/** Mia's app: one model with reasoning levels, a project, and the settings page and composer as they'd change things. */
async function miasApp() {
  const {WorkspaceStore} = await import('../src/stores/workspace-store.ts');
  const {SettingsStore} = await import('../src/stores/settings-store.ts');
  const {applySettings} = await import('../src/settings-apply.ts');
  const {threadOwnSettings} = await import('../src/threads/thread-defaults.ts');

  const {bundleRuntime} = await import('../src/thread-bundle/runtime.ts');

  const home = mkdtempSync(path.join(tmpdir(), 'loop-mia-'));
  const repo = path.join(home, 'repo');
  mkdirSync(repo, {recursive: true});
  const store = await WorkspaceStore.open(null, path.join(home, 'data'));
  const settings = await SettingsStore.open(testEnv(path.join(home, 'data')));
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

  const levels = settings.model(modelId!)!.reasoning!.levels;
  const project = store.createWorkspace({
    name: 'repo',
    sources: [{kind: 'folder', path: repo}],
  });

  const threads = {
    invalidate: mock.fn(),
    invalidateAll: mock.fn(),
    applyPolicy: mock.fn(),
  };

  const ctx = {
    settings,
    store,
    threads,
    catalog,
    broadcastSession: mock.fn(),
    broadcastSettings: mock.fn(),
  } as never;

  return {
    store,
    settings,
    modelId: modelId!,
    levels,
    apply: (req: object) => applySettings(ctx, req as never),
    /** A thread started the way the app starts one. */
    start: () =>
      store.createThread(
        project.id,
        'hi',
        modelId,
        undefined,
        'local',
        threadOwnSettings(settings, modelId),
      ),
    runtime: (id: string) =>
      bundleRuntime(settings, catalog, store.thread(id)!, noMcp),
  };
}

test("a new thread keeps the app's policy, network, effort and context window as they were when it started", async () => {
  const app = await miasApp();
  app.apply({type: 'settings.setPolicy', policy: 'ask'});
  const thread = app.start();
  const model = app.settings.model(app.modelId)!;

  assert.equal(thread.policy, 'ask');
  assert.equal(thread.network, app.settings.network);
  assert.equal(thread.effort, model.effort ?? undefined);
  assert.equal(
    thread.contextLimit,
    Math.min(model.contextLimit ?? model.contextWindow, model.contextWindow),
  );
});

test("changing Settings afterwards doesn't reach a thread already started", async () => {
  const app = await miasApp();
  app.apply({type: 'settings.setPolicy', policy: 'ask'});
  const thread = app.start();
  const before = app.runtime(thread.id);
  const other = app.levels.find(l => l !== before.effort)!;

  app.apply({type: 'settings.setPolicy', policy: 'yolo'});
  app.apply({
    type: 'settings.updateModel',
    modelId: app.modelId,
    update: {effort: other, contextLimit: 50_000},
  });

  const after = app.runtime(thread.id);
  assert.equal(after.policy, 'ask');
  assert.equal(after.effort, before.effort);
  assert.equal(after.contextWindow.effective, before.contextWindow.effective);
  // A thread started now gets the new ones.
  const fresh = app.runtime(app.start().id);
  assert.equal(fresh.policy, 'yolo');
  assert.equal(fresh.effort, other);
  assert.equal(fresh.contextWindow.effective, 50_000);
});

test('Read-only for new threads leaves threads already started alone, and switching back changes nothing', async () => {
  const app = await miasApp();
  app.apply({type: 'settings.setPolicy', policy: 'yolo'});
  const thread = app.start();

  // As picking Read only in the new-thread composer, or in Settings, does.
  app.apply({type: 'settings.setPolicy', policy: 'read-only'});
  assert.equal(app.runtime(thread.id).policy, 'yolo');
  const careful = app.start();
  assert.equal(app.runtime(careful.id).policy, 'read-only');

  app.apply({type: 'settings.setPolicy', policy: 'auto'});
  assert.equal(app.runtime(thread.id).policy, 'yolo');
  assert.equal(app.runtime(careful.id).policy, 'read-only');
  assert.equal(app.runtime(app.start().id).policy, 'auto');
});

test("a thread's own Read-only reaches its live session, and only its own", async () => {
  const app = await miasApp();
  const thread = app.start();
  const other = app.start();

  app.apply({
    type: 'settings.setThreadAccess',
    threadId: thread.id,
    policy: 'read-only',
  });

  assert.equal(app.runtime(thread.id).policy, 'read-only');
  assert.equal(app.runtime(other.id).policy, app.settings.policy);
  assert.notEqual(app.settings.policy, 'read-only');
});

test("the composer's effort is the thread's alone; the model's stays for new threads", async () => {
  const app = await miasApp();
  const thread = app.start();
  const modelEffort = app.settings.model(app.modelId)!.effort;
  const other = app.levels.find(l => l !== modelEffort)!;

  app.apply({
    type: 'settings.setThreadAccess',
    threadId: thread.id,
    effort: other,
  });

  assert.equal(app.runtime(thread.id).effort, other);
  assert.equal(app.settings.model(app.modelId)!.effort, modelEffort);
  assert.equal(app.runtime(app.start().id).effort, modelEffort);
});

test("permission rules stay the app's: a deny rule added later reaches threads already started", async () => {
  const app = await miasApp();
  const thread = app.start();
  const rule = {decision: 'deny', match: {kind: 'exec', command: 'rm -rf *'}};
  app.apply({type: 'settings.addRule', rule});

  assert.ok(
    app
      .runtime(thread.id)
      .rules.some(r => JSON.stringify(r).includes('rm -rf')),
  );
});

test('a fork keeps the source thread’s own settings', async () => {
  const app = await miasApp();
  const thread = app.start();
  app.apply({
    type: 'settings.setThreadAccess',
    threadId: thread.id,
    policy: 'ask',
    network: 'off',
  });

  const fork = await app.store.forkThread(thread.id, 0, () => ({
    history: [],
    events: [],
  }));

  assert.equal(fork.policy, 'ask');
  assert.equal(fork.network, 'off');
  assert.equal(fork.effort, thread.effort);
  assert.equal(fork.contextLimit, thread.contextLimit);
});

test('a thread from before this change, with none of its own, still follows Settings', async () => {
  const app = await miasApp();
  const {store} = app;
  const project = store.workspaces[0]!;
  const old = store.createThread(project.id, 'old', app.modelId);

  app.apply({type: 'settings.setPolicy', policy: 'ask'});
  assert.equal(app.runtime(old.id).policy, 'ask');
  app.apply({type: 'settings.setPolicy', policy: 'yolo'});
  assert.equal(app.runtime(old.id).policy, 'yolo');
});

test('fast mode is kept on new threads and preserved when forking', async () => {
  const app = await miasApp();
  const {store} = app;
  const project = store.workspaces[0]!;
  const thread = store.createThread(
    project.id,
    'fast thread',
    app.modelId,
    undefined,
    'local',
    {fast: true},
  );

  assert.equal(store.thread(thread.id)?.fast, true);

  const forked = await store.forkThread(thread.id, 0, () => ({
    history: [],
    events: [],
  }));

  assert.equal(store.thread(forked.id)?.fast, true);
});

test('Bubblewrap output access follows a thread through session rebuilds, not other threads', async () => {
  const {ThreadRegistry} = await import('../src/threads/thread-registry.ts');
  const {resolveRuntime} = await import('../src/runtime.ts');
  const {LocalSandbox, localSandboxes} = await import('@n8n-werk/sandbox');
  const {settings, store, start} = await miasApp();
  const makeSandbox = localSandboxes('bubblewrap');
  const files: Set<string>[] = [];
  const registry = new ThreadRegistry({
    settings,
    store,
    runtime: (workspaceId, threadId, _, toolOutputFiles) =>
      resolveRuntime(
        settings,
        store,
        catalog,
        request => {
          const sandbox = makeSandbox({...request, toolOutputFiles});
          assert.ok(sandbox instanceof LocalSandbox && sandbox.toolOutputFiles);
          files.push(sandbox.toolOutputFiles);

          return sandbox;
        },
        workspaceId,
        threadId,
      ),
    extraTools: async () => ({tools: []}) as never,
    onEvent: () => {},
    onTurnFinished: () => {},
    onStatusChanged: () => {},
    onThreadChanged: () => {},
    onTurnWithdrawn: () => {},
  });

  const owner = start().id;
  const other = start().id;
  await registry.session(owner);
  const initial = files[0];
  assert.ok(initial);
  initial.add('spill');
  registry.invalidateAll();
  await registry.session(owner);
  await registry.session(other);
  // A job started by the old session can register its log after the rebuild.
  initial.add('job.log');
  assert.deepEqual(files[1], new Set(['spill', 'job.log']));
  assert.deepEqual(files[2], new Set());
  registry.discard(owner);
  await registry.session(owner);
  assert.deepEqual(files[3], new Set());
  registry.discard(owner);
  registry.discard(other);
});

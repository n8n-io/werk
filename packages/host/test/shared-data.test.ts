import assert from 'node:assert/strict';
import {mkdtempSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {test} from 'node:test';

import type {CoreEvent} from '@n8n-werk/protocol';

import {testEnv} from './host-env.ts';

// Two stores on one folder stand in for a stable build and the dev server running side by side.
const dir = mkdtempSync(path.join(tmpdir(), 'loop-shared-'));

const env = testEnv(dir);

async function load() {
  const {WorkspaceStore} = await import('../src/stores/workspace-store.ts');

  const {SettingsStore} = await import('../src/stores/settings-store.ts');
  const {ThreadRegistry} = await import('../src/threads/thread-registry.ts');

  return {WorkspaceStore, SettingsStore, ThreadRegistry};
}

const message = (text: string, seq: number) =>
  ({type: 'assistant.delta', sessionId: 's', seq, text}) as CoreEvent;

test("each copy sees the other's threads after a refresh and keeps its own open thread", async () => {
  const {WorkspaceStore} = await load();
  const stable = await WorkspaceStore.open(null, dir);
  const project = stable.createWorkspace({
    name: 'p',
    sources: [{kind: 'folder', path: dir}],
  });

  await stable.flush();
  const dev = await WorkspaceStore.open(null, dir);
  const first = stable.createThread(project.id, 'first');
  await stable.flush();
  await dev.refresh();
  dev.setActive(project.id, first.id);
  await dev.flush();

  const second = stable.createThread(project.id, 'second');
  stable.setActive(project.id, second.id);
  await stable.flush();
  assert.equal(dev.thread(second.id), undefined);
  await dev.refresh();
  assert.equal(dev.thread(second.id)?.title, 'second');
  assert.equal(dev.activeThreadId, first.id);
});

test("a save doesn't drop what the other copy saved since this one last read", async () => {
  const {WorkspaceStore} = await load();
  const stable = await WorkspaceStore.open(null, dir);
  const dev = await WorkspaceStore.open(null, dir);
  const project = stable.workspaces[0]!;
  const added = stable.createThread(project.id, 'added in stable');
  await stable.flush();
  dev.updateThread(stable.threads[0]!.id, {title: 'renamed in dev'});
  await dev.flush();

  const fresh = await WorkspaceStore.open(null, dir);
  assert.equal(fresh.thread(added.id)?.title, 'added in stable');
  assert.equal(fresh.thread(stable.threads[0]!.id)?.title, 'renamed in dev');
});

test('an idle thread shows messages the other copy saved', async () => {
  const {WorkspaceStore, SettingsStore, ThreadRegistry} = await load();
  const registry = async (
    store: Awaited<ReturnType<typeof WorkspaceStore.open>>,
  ) =>
    new ThreadRegistry({
      settings: await SettingsStore.open(env),
      store,
      runtime: () => {
        throw new Error('unused');
      },
      extraTools: async () => ({tools: []}) as never,
      onEvent: () => {},
      onTurnFinished: () => {},
      onStatusChanged: () => {},
      onThreadChanged: () => {},
      onTurnWithdrawn: () => {},
    });

  const stableStore = await WorkspaceStore.open(null, dir);
  const devStore = await WorkspaceStore.open(null, dir);
  const thread = stableStore.createThread(
    stableStore.workspaces[0]!.id,
    'chat',
  );

  await stableStore.flush();
  await devStore.refresh();
  const dev = await registry(devStore);
  assert.deepEqual(await dev.events(thread.id), []);

  await stableStore.saveThread(thread.id, {
    history: [],
    events: [message('from stable', 0)],
  });

  assert.deepEqual(await dev.events(thread.id), [message('from stable', 0)]);
});

test('settings saved by one copy reach the other', async () => {
  const {SettingsStore} = await load();
  const stable = await SettingsStore.open(env);
  const dev = await SettingsStore.open(env);
  stable.update({policy: 'auto'});
  await stable.flush();
  assert.equal(await dev.refresh(), true);
  assert.equal(dev.policy, 'auto');
  assert.equal(await dev.refresh(), false);
});

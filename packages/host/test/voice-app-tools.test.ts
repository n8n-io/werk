import assert from 'node:assert/strict';
import {mkdtemp, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test, type TestContext} from 'node:test';

import {appTools} from '@n8n-werk/core';
import {mcpAppTool} from '@n8n-werk/mcp';
import {VOICE_APP_TOOL_GUIDE} from '@n8n-werk/protocol/host-api/voice-guide';

import {createHost} from '../src/create-host.ts';
import {testEnv} from './host-env.ts';

async function world(t: TestContext) {
  const dataDir = await mkdtemp(join(tmpdir(), 'loop-voice-tools-'));
  const host = await createHost({env: testEnv(dataDir), loadCatalog: false});

  t.after(async () => {
    await host.dispose();
    await rm(dataDir, {recursive: true, force: true});
  });

  await host.handlers.updateSettings({featureFlags: {voiceControl: true}});

  const run = (
    tool: string,
    input: Record<string, unknown>,
    confirmed = false,
  ) => host.handlers.voiceAppTool({tool, input, threadId: null, confirmed});

  return {host, run};
}

const watchdog = {
  action: 'create',
  name: 'Watchdog',
  job: 'You tell the user when a thread fails.',
  triggers: [
    {
      when: {
        source: 'loop',
        event: 'thread.finished',
        match: {status: ['failed']},
      },
      prompt: 'Tell me which thread failed.',
    },
  ],
};

test('a bot with a trigger is made in one call, the way an agent would make it', async t => {
  const {host, run} = await world(t);
  const made = await run('werk_bots', watchdog);
  assert.equal(made.status, 'done', JSON.stringify(made));
  const {bots} = await host.handlers.listBots();
  assert.equal(bots[0]?.name, 'Watchdog');
  assert.equal(bots[0]?.policy, 'ask');
  assert.equal(bots[0]?.triggers?.[0]?.enabled, true);

  const twice = await run('werk_bots', watchdog);
  assert.equal(twice.status, 'failed');
});

test('a bot gets another app only after a yes, and nothing is saved before it', async t => {
  const {host, run} = await world(t);
  await host.handlers.mcp({
    type: 'mcp.save',
    name: 'weather',
    config: {command: 'cat'},
  });

  await run('werk_bots', watchdog);
  const more = {action: 'update', bot: 'Watchdog', apps: ['weather']};
  const apps = async () => (await host.handlers.listBots()).bots[0]?.mcpServers;

  const asked = await run('werk_bots', more);
  assert.equal(asked.status, 'ask');
  assert.ok('what' in asked && asked.what.includes('Watchdog'));
  assert.deepEqual(await apps(), []);
  assert.equal((await run('werk_bots', more, true)).status, 'done');
  assert.deepEqual(await apps(), ['weather']);
});

test('acting without ever asking is for the user to switch on, whatever they say', async t => {
  const {host, run} = await world(t);
  const free = {...watchdog, policy: 'yolo'};
  assert.equal((await run('werk_bots', free, true)).status, 'user');
  assert.equal((await host.handlers.listBots()).bots.length, 0);

  await run('werk_bots', watchdog);
  const change = (policy: string) =>
    run('werk_bots', {action: 'update', bot: 'Watchdog', policy}, true);

  const policy = async () => (await host.handlers.listBots()).bots[0]?.policy;

  assert.equal((await change('yolo')).status, 'user');
  assert.equal((await change('auto')).status, 'user');
  assert.equal(await policy(), 'ask');
  assert.equal((await change('read-only')).status, 'done');
  assert.equal(await policy(), 'read-only', 'asking more is fine');
});

test('connections: an unknown command waits for a yes, switching one off does not', async t => {
  const {host, run} = await world(t);
  const add = {action: 'add', name: 'weather', command: 'cat'};
  assert.equal((await run('werk_mcp', add)).status, 'ask');

  await host.handlers.mcp({
    type: 'mcp.save',
    name: 'weather',
    config: {command: 'cat'},
  });

  const off = await run('werk_mcp', {action: 'disable', name: 'weather'});
  assert.equal(off.status, 'done', JSON.stringify(off));

  // Its settings and sign-in would be gone.
  assert.equal(
    (await run('werk_mcp', {action: 'remove', name: 'weather'}, true)).status,
    'user',
  );
});

test("removing a saved key is the user's, whatever they say", async t => {
  const {host, run} = await world(t);

  await host.handlers.addCredential({
    providerId: 'openai',
    name: 'My proxy',
    adapter: 'openai-compatible',
    baseURL: 'http://127.0.0.1:9/v1',
    apiKey: 'sk-test-key',
  });

  const saved = async () =>
    (await host.handlers.getSettings()).credentials.map(c => c.name);

  const before = await saved();
  assert.ok(before.includes('My proxy'));

  const gone = await run(
    'werk_settings',
    {action: 'remove_key', provider: 'My proxy'},
    true,
  );

  assert.equal(gone.status, 'user', JSON.stringify(gone));
  assert.deepEqual(await saved(), before);
});

test("a key is the user's to enter, and wrong input changes nothing", async t => {
  const {run} = await world(t);
  const key = await run('werk_settings', {
    action: 'set_key',
    provider: 'openai',
  });

  assert.notEqual(key.status, 'done');
  assert.equal(
    (await run('werk_settings', {action: 'explode'})).status,
    'failed',
  );

  assert.equal((await run('rm_rf', {})).status, 'failed');
});

test('voice tools need the feature flag', async t => {
  const {host, run} = await world(t);
  await host.handlers.updateSettings({featureFlags: {voiceControl: false}});
  await assert.rejects(run('werk_bots', {action: 'show'}), /disabled/);
});

test('voice is told only about actions and fields the tools have', () => {
  /** The schemas are fixed when a tool is made, so nothing here is ever called. */
  const unused = new Proxy({}, {get: () => () => undefined}) as never;

  const tools =
    appTools({
      mcp: mcpAppTool({service: unused}),
      settings: {host: unused, threadId: 't'},
      worktree: unused,
      workspace: unused,
      threads: unused,
    }).deferred?.[0]?.tools ?? {};

  assert.equal(VOICE_APP_TOOL_GUIDE.length, 5);

  for (const line of VOICE_APP_TOOL_GUIDE) {
    const name = /werk_\w+/.exec(line)?.[0] ?? '';

    const {properties} = (tools[name]?.spec.jsonSchema ?? {}) as {
      properties: Record<string, {enum?: string[]}>;
    };

    for (const [, input = ''] of line.matchAll(/\{(action:[^{}]*)/g)) {
      const [first = '', ...fields] = input.split(', ');

      for (const [, action = ''] of first.matchAll(/'(\w+)'/g))
        assert.ok(
          properties.action?.enum?.includes(action),
          `${name} has no ${action}`,
        );

      for (const field of fields) {
        const key = field.split(/[?:]/)[0] ?? '';
        assert.ok(key in properties, `${name} has no ${key}`);
      }
    }
  }
});

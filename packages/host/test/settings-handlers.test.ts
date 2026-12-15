import assert from 'node:assert/strict';
import {mkdtempSync, readFileSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {after, mock, test} from 'node:test';

import {listProviders, snapshotCatalog} from '@n8n-loop/core';

import type {AppContext} from '../src/app-context.ts';
import {testEnv} from './host-env.ts';

const dir = mkdtempSync(join(tmpdir(), 'rokura-key-test-'));
const env = testEnv(dir);

after(() => rmSync(dir, {recursive: true, force: true}));

const catalog = snapshotCatalog();

async function setup(credential = true, custom = false) {
  const {SettingsStore} = await import('../src/stores/settings-store.ts');
  const {settingsHandlers} =
    await import('../src/handlers/settings-handlers.ts');

  rmSync(join(dir, 'settings.json'), {force: true});
  const settings = await SettingsStore.open(env);
  const credentialId = credential
    ? settings.addCredential(
        {
          name: 'Provider key',
          providerId: custom ? 'custom' : 'anthropic',
          adapter: 'anthropic',
          baseURL: 'https://provider.test/v1',
          apiKey: 'old-key',
        },
        listProviders(catalog),
      )
    : undefined;

  const [modelId] = settings.addModels(
    custom
      ? [
          {
            kind: 'custom',
            name: 'My model',
            modelId: 'my-model',
            credentialId,
            contextWindow: 8000,
            reasoning: [],
          },
        ]
      : [
          {
            kind: 'catalog',
            providerId: 'anthropic',
            modelId: 'claude-sonnet-5-5',
            credentialId,
          },
        ],
    catalog,
  );

  await settings.flush();

  const invalidateAll = mock.fn();
  const broadcastSettings = mock.fn();
  const broadcastSession = mock.fn();
  // Any attempt to start a turn, emit a transcript event or touch history fails: the probe needs none of these.
  const ctx = {
    settings,
    catalog,
    threads: {invalidateAll},
    broadcastSettings,
    broadcastSession,
  } as unknown as AppContext;

  return {
    settings,
    modelId: modelId!,
    credentialId,
    invalidateAll,
    broadcastSettings,
    broadcastSession,
    handler: settingsHandlers(ctx),
  };
}

function accepted() {
  return Response.json({
    id: 'probe',
    type: 'message',
    role: 'assistant',
    model: 'test-model',
    content: [{type: 'text', text: 'OK'}],
    stop_reason: 'end_turn',
    stop_sequence: null,
    usage: {input_tokens: 5, output_tokens: 1},
  });
}

test('Retry tests the candidate on the saved endpoint, then saves without reloading the transcript', async t => {
  const state = await setup();
  const fetch = t.mock.method(
    globalThis,
    'fetch',
    async (...[url, init]: Parameters<typeof globalThis.fetch>) => {
      assert.equal(String(url), 'https://provider.test/v1/messages');
      assert.equal(
        new Headers(init?.headers).get('x-api-key'),
        'replacement-key',
      );

      assert.equal(
        state.settings.connection(state.modelId)!.keys.model,
        'old-key',
      );

      const body = JSON.parse(init?.body as string);
      assert.equal(body.model, 'claude-sonnet-5-5');
      assert.equal(body.max_tokens, 32);
      assert.deepEqual(body.messages, [
        {role: 'user', content: [{type: 'text', text: 'Reply with OK.'}]},
      ]);

      assert.ok(!body.tools?.length);

      return accepted();
    },
  );

  const result = await state.handler.testModelKey(
    state.modelId,
    'replacement-key',
  );

  assert.equal(fetch.mock.callCount(), 1);
  assert.equal(
    state.settings.connection(state.modelId)!.keys.model,
    'replacement-key',
  );

  assert.equal(result.credentials[0]!.hasKey, true);
  assert.ok(!JSON.stringify(result).includes('replacement-key'));
  assert.equal(state.invalidateAll.mock.callCount(), 1);
  assert.equal(state.broadcastSettings.mock.callCount(), 1);
  assert.equal(state.broadcastSession.mock.callCount(), 0);
});

test('a failed Retry leaves the saved credential and transcript untouched', async t => {
  const state = await setup();
  const before = readFileSync(join(dir, 'settings.json'), 'utf8');
  const fetch = t.mock.method(globalThis, 'fetch', async () =>
    Response.json(
      {
        type: 'error',
        error: {
          type: 'authentication_error',
          message: 'invalid replacement-key',
        },
      },
      {status: 401},
    ),
  );

  await assert.rejects(
    async () => state.handler.testModelKey(state.modelId, 'replacement-key'),
    /didn't accept this API key/,
  );

  assert.equal(fetch.mock.callCount(), 1);
  assert.equal(readFileSync(join(dir, 'settings.json'), 'utf8'), before);
  assert.equal(state.invalidateAll.mock.callCount(), 0);
  assert.equal(state.broadcastSettings.mock.callCount(), 0);
  assert.equal(state.broadcastSession.mock.callCount(), 0);
});

test('an uncredentialed model gets a credential only after a successful test', async t => {
  const state = await setup(false);
  t.mock.method(globalThis, 'fetch', async () => {
    assert.equal(state.settings.credentials.length, 0);

    return accepted();
  });

  await state.handler.testModelKey(state.modelId, 'replacement-key');
  assert.equal(state.settings.credentials.length, 1);
  assert.ok(state.settings.model(state.modelId)!.credentialId);
  assert.equal(
    state.settings.connection(state.modelId)!.keys.model,
    'replacement-key',
  );
});

test('custom models keep their own credential and endpoint', async t => {
  const state = await setup(true, true);
  t.mock.method(
    globalThis,
    'fetch',
    async (...[url, init]: Parameters<typeof globalThis.fetch>) => {
      assert.equal(String(url), 'https://provider.test/v1/messages');
      assert.equal(JSON.parse(init?.body as string).model, 'my-model');

      return accepted();
    },
  );

  await state.handler.testModelKey(state.modelId, 'replacement-key');
  assert.equal(
    state.settings.model(state.modelId)!.credentialId,
    state.credentialId,
  );

  assert.equal(
    state.settings.connection(state.modelId)!.keys.model,
    'replacement-key',
  );
});

test('a connection changed during the test cannot be overwritten', async t => {
  const state = await setup();
  t.mock.method(globalThis, 'fetch', async () => {
    state.settings.updateCredential(state.credentialId!, {
      baseURL: 'https://changed.test/v1',
      apiKey: 'newer-key',
    });

    return accepted();
  });

  await assert.rejects(
    async () => state.handler.testModelKey(state.modelId, 'replacement-key'),
    /connection changed/,
  );

  assert.equal(
    state.settings.connection(state.modelId)!.keys.model,
    'newer-key',
  );

  assert.equal(state.broadcastSettings.mock.callCount(), 0);
});

test('unknown models are rejected before making a provider request', async t => {
  const state = await setup();
  const fetch = t.mock.method(globalThis, 'fetch', async () => {
    throw new Error('Unexpected request');
  });

  await assert.rejects(
    async () => state.handler.testModelKey('missing', 'replacement-key'),
    /Model not found/,
  );

  assert.equal(fetch.mock.callCount(), 0);
});

test('getCatalog exposes each provider adapter', async () => {
  const {SettingsStore} = await import('../src/stores/settings-store.ts');
  const {settingsHandlers} =
    await import('../src/handlers/settings-handlers.ts');

  rmSync(join(dir, 'settings.json'), {force: true});
  const settings = await SettingsStore.open(env);
  const ctx = {
    settings,
    catalog,
    refreshCatalog: async () => {},
  } as unknown as AppContext;

  const list = await settingsHandlers(ctx).getCatalog();
  const anthropic = list.find(p => p.id === 'anthropic');
  const openai = list.find(p => p.id === 'openai');
  assert.equal(anthropic?.adapter, 'anthropic');
  assert.equal(openai?.adapter, 'openai');
  assert.deepEqual(openai?.models[0]?.input, catalog.openai?.models[0]?.input);
});

test('catalog lists local keys for multiple providers without disclosing them or taking a key from another service', async () => {
  const {settings} = await setup(false);
  const {settingsHandlers} =
    await import('../src/handlers/settings-handlers.ts');

  const provider = catalog.openai!;
  const ctx = {
    settings,
    catalog: {
      ...catalog,
      'test-provider': {
        ...provider,
        id: 'test-provider',
        env: ['TEST_PROVIDER_API_KEY'],
      },
      unrelated: {...provider, id: 'unrelated', env: ['TEST_PROVIDER_API_KEY']},
    },
    refreshCatalog: async () => {},
  } as unknown as AppContext;

  const before = {...process.env};

  try {
    process.env.TEST_PROVIDER_API_KEY = 'fixture-only-secret';
    process.env.OPENAI_API_KEY = 'fixture-only-secret';
    const result = await settingsHandlers(ctx).getCatalog();
    const ids = result.filter(p => p.hasEnvironmentKey).map(p => p.id);

    assert.ok(ids.includes('openai'));
    assert.ok(ids.includes('test-provider'));
    assert.ok(!ids.includes('unrelated'));
    assert.doesNotMatch(JSON.stringify(result), /fixture-only-secret/);
    assert.equal(settings.toPublic(catalog).credentials.length, 0);

    process.env.TEST_PROVIDER_API_KEY = '  ';
    const updated = await settingsHandlers(ctx).getCatalog();
    assert.ok(!updated.some(p => p.id === 'test-provider'));

    for (const key of [
      'sk-bf-fixture',
      'sk-ant-fixture',
      'OPENAI_API_KEY',
      '!printenv',
    ]) {
      process.env.OPENAI_API_KEY = key;
      assert.equal(settings.hasEnvironmentKey(provider), false);
    }
  } finally {
    for (const name of ['TEST_PROVIDER_API_KEY', 'OPENAI_API_KEY']) {
      if (before[name] === undefined) delete process.env[name];
      else process.env[name] = before[name];
    }
  }
});

test('a saved Bifrost key gets only its own live results and never changes the connection test', async t => {
  const {settings, handler, broadcastSettings} = await setup(false);
  const baseURL = 'https://gateway.example.test';
  const id = settings.addCredential(
    {name: 'Gateway', providerId: 'bifrost', apiKey: 'old-key', baseURL},
    listProviders(catalog),
  );

  let requests = 0;
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    assert.equal(String(url), baseURL + '/openai/v1/models');
    const key = new Headers(init.headers).get('x-bf-vk');
    requests++;
    if (requests === 2) settings.updateCredential(id, {apiKey: 'new-key'});

    return Response.json({
      data: [{id: key === 'old-key' ? 'first' : 'second'}],
    });
  });

  const list = async () =>
    (await handler.discoverCredentialModels(id)).map(m => m.id);

  const cached = async () =>
    (await handler.discoverCredentialModels(id, 'cached')).map(m => m.id);

  assert.deepEqual(await cached(), []);
  assert.deepEqual(await list(), ['first']);
  assert.deepEqual(await cached(), ['first']);
  assert.equal(requests, 1);
  await assert.rejects(list(), /connection changed/);
  assert.deepEqual(await cached(), []);
  assert.deepEqual(await list(), ['second']);
  assert.deepEqual(await cached(), ['second']);
  settings.updateCredential(id, {
    apiKey: 'new-key',
    baseURL: 'https://other.example.test',
  });

  assert.deepEqual(await cached(), []);
  assert.equal(requests, 3);
  assert.equal(broadcastSettings.mock.callCount(), 0);
  await settings.flush();
});

test('Bifrost shares a pending request and clears the list on expiry or rejection', async t => {
  const {settings, handler} = await setup(false);
  const id = settings.addCredential(
    {
      name: 'Gateway',
      providerId: 'bifrost',
      apiKey: 'key',
      baseURL: 'https://gateway.example.test',
    },
    listProviders(catalog),
  );

  // Start both requests in the same turn, independent of disk speed.
  t.mock.method(settings, 'refresh', async () => false);
  const clock = t.mock.method(Date, 'now', () => 1000);
  const fetch = t.mock.method(globalThis, 'fetch', async () =>
    Response.json({data: [{id: 'first'}]}),
  );

  const cached = () => handler.discoverCredentialModels(id, 'cached');
  const live = async () => handler.discoverCredentialModels(id);
  const [first, second] = await Promise.all([live(), live()]);
  assert.equal(fetch.mock.callCount(), 1);
  assert.deepEqual(first, second);
  assert.deepEqual(await cached(), first);
  clock.mock.mockImplementation(() => 301_000);
  assert.deepEqual(await cached(), []);
  fetch.mock.mockImplementation(async () =>
    Response.json({data: [{id: 'new'}]}),
  );

  assert.equal((await live())[0]?.id, 'new');
  assert.equal((await cached())[0]?.id, 'new');
  fetch.mock.mockImplementation(async () => new Response(null, {status: 403}));
  await assert.rejects(live(), /rejected/);
  assert.deepEqual(await cached(), []);
  await settings.flush();
});

test('multiple Bifrost credentials cache their model lists independently', async t => {
  const {settings, handler} = await setup(false);
  const firstId = settings.addCredential(
    {
      name: 'Work Gateway',
      providerId: 'bifrost',
      apiKey: 'key-one',
      baseURL: 'https://one.example.test',
    },
    listProviders(catalog),
  );

  const secondId = settings.addCredential(
    {
      name: 'Team Gateway',
      providerId: 'bifrost',
      apiKey: 'key-two',
      baseURL: 'https://two.example.test',
    },
    listProviders(catalog),
  );

  t.mock.method(globalThis, 'fetch', async (url: string) =>
    Response.json({
      data: [
        {
          id: String(url).includes('one.example.test')
            ? 'vertex/neon'
            : 'openai/gpt-5',
        },
      ],
    }),
  );

  const [first, second] = await Promise.all([
    handler.discoverCredentialModels(firstId),
    handler.discoverCredentialModels(secondId),
  ]);

  assert.deepEqual(
    first.map(m => m.id),
    ['vertex/neon'],
  );

  assert.deepEqual(
    second.map(m => m.id),
    ['openai/gpt-5'],
  );

  assert.deepEqual(
    (await handler.discoverCredentialModels(firstId, 'cached')).map(m => m.id),
    ['vertex/neon'],
  );

  assert.deepEqual(
    (await handler.discoverCredentialModels(secondId, 'cached')).map(m => m.id),
    ['openai/gpt-5'],
  );

  await settings.flush();
});

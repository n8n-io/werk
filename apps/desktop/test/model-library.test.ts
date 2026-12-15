import assert from 'node:assert/strict';
import {test} from 'node:test';

import type {
  AppSettings,
  CatalogModelSummary,
  CatalogProviderSummary,
  CredentialSummary,
  ModelSummary,
} from '@n8n-loop/protocol/host-api/types';

import {
  catalogId,
  configureChoice,
  modelLibrary,
  modelRoute,
  pickerRows,
  providerConnections,
} from '../src/renderer/src/features/settings/model-library.ts';

const empty = {favorites: [], recent: []};

const model = (id: string, name = id): CatalogModelSummary => ({
  id,
  name,
  releaseDate: '2025-02-01',
  contextWindow: 128000,
  reasoning: null,
});

const provider = (
  id: string,
  ...models: CatalogModelSummary[]
): CatalogProviderSummary => ({
  id,
  name: id,
  adapter: 'openai-compatible',
  models,
});

const key = (id: string, providerId: string): CredentialSummary => ({
  id,
  providerId,
  providerName: providerId,
  name: providerId,
  adapter: 'openai-compatible',
  hasKey: true,
  status: 'connected',
  modelCount: 0,
});

const saved = (
  providerId: string,
  modelId: string,
  credentialId: string | null,
): ModelSummary => ({
  id: catalogId(providerId, modelId),
  providerId,
  providerName: providerId,
  modelId,
  name: modelId,
  adapter: 'openai-compatible',
  source: 'catalog',
  credentialId,
  keySource: credentialId ? 'credential' : 'env',
  price: null,
  effort: 'high',
  contextWindow: 128000,
  contextLimit: 64000,
  reasoning: null,
});

const noWrite = async (): Promise<never> =>
  assert.fail('Unexpected settings change');

test('a connection exposes the complete catalog before the first selection', () => {
  const settings = {
    models: [],
    credentials: [
      key('one', 'direct'),
      {...key('two', 'failed'), status: 'error' as const},
      {...key('three', 'no-key'), hasKey: false},
      {
        ...key('four', 'vertex'),
        adapter: 'google-vertex' as const,
        hasKey: false,
        project: 'test',
        location: 'global',
      },
    ],
  };

  const lib = modelLibrary(
    settings,
    [
      provider('direct', model('a'), model('b'), model('c-preview')),
      {...provider('environment', model('d')), hasEnvironmentKey: true},
      provider('failed', model('e')),
      provider('no-key', model('f')),
      provider('vertex', model('g')),
      provider('not-connected', model('h')),
    ],
    new Map(),
  );

  assert.deepEqual(
    lib.choices.map(m => [m.id, m.credentialId]),
    [
      ['direct/a', 'one'],
      ['direct/b', 'one'],
      ['direct/c-preview', 'one'],
      ['environment/d', null],
      ['vertex/g', 'four'],
    ],
  );

  assert.equal(pickerRows(lib, empty, null, '').length, 5);
  assert.equal(settings.models.length, 0);
});

test('Bifrost search uses each live route and ignores stale and public lists', () => {
  const astra = saved('bifrost', 'openai/astra', 'second');
  const settings = {
    models: [astra, saved('bifrost', 'old/removed', 'first')],
    credentials: [key('first', 'bifrost'), key('second', 'bifrost')],
  };

  const catalog = [provider('bifrost', model('stale'))];
  assert.deepEqual(modelLibrary(settings, catalog, new Map()).choices, []);
  const lib = modelLibrary(
    settings,
    catalog,
    new Map([
      ['first', [model('vertex/neon', 'Gemini Neon'), model('openai/astra')]],
      [
        'second',
        [model('openrouter/google/neon', 'Gemini Neon'), model('openai/astra')],
      ],
    ]),
  );

  assert.equal(lib.choices.length, 3);
  assert.equal(
    lib.choices.find(m => m.id === astra.id),
    astra,
  );

  const rows = pickerRows(lib, empty, astra.id, 'Neon BIFROST');
  assert.deepEqual(rows.map(r => modelRoute(r.model)).sort(), [
    'bifrost · openrouter/google',
    'bifrost · vertex',
  ]);

  assert.deepEqual(
    pickerRows(lib, empty, null, 'vertex/neon').map(r => r.model.credentialId),
    ['first'],
  );

  assert.deepEqual(
    settings.models.map(m => m.id),
    ['bifrost/openai/astra', 'bifrost/old/removed'],
  );
});

test('stars, recents and recommendations change the order without hiding or duplicating models', () => {
  const custom = {
    ...saved('custom', 'local', 'local-key'),
    source: 'custom' as const,
  };

  const lib = modelLibrary(
    {models: [custom], credentials: [key('local-key', 'custom')]},
    [
      {
        ...provider(
          'cloud',
          model('one'),
          model('two'),
          model('three'),
          {...model('stable'), releaseDate: '2025-04-01'},
          model('preview'),
        ),
        hasEnvironmentKey: true,
      },
    ],
    new Map(),
  );

  const prefs = {
    favorites: ['cloud/two', 'removed'],
    recent: ['cloud/two', custom.id, 'gone'],
  };

  const rows = pickerRows(lib, prefs, 'cloud/one', '');
  assert.deepEqual(
    rows.map(r => [r.group, r.model.id]),
    [
      ['Favorites', 'cloud/two'],
      ['Recent', 'cloud/one'],
      ['Recent', custom.id],
      ['Recommended', 'cloud/stable'],
      ['All models', 'cloud/preview'],
      ['All models', 'cloud/three'],
    ],
  );

  assert.deepEqual(
    pickerRows(lib, prefs, null, 'cloud preview').map(r => r.model.id),
    ['cloud/preview'],
  );
});

test('a saved choice keeps its context limit, effort and key without a write', async () => {
  const m = saved('direct', 'full', 'key');
  const result = await configureChoice(
    {addModels: noWrite, updateModel: noWrite},
    {models: [m]},
    m,
  );

  assert.equal(result, m);
});

test('choosing a new gateway route configures only that route with its matching key', async () => {
  const settings = {models: [], credentials: [key('key', 'bifrost')]};
  const lib = modelLibrary(
    settings,
    [],
    new Map([['key', [model('vertex/neon'), model('openai/astra')]]]),
  );

  const m = saved('bifrost', 'vertex/neon', 'key');
  const choice = lib.choices.find(c => c.id === m.id);
  assert.ok(choice);
  const result = await configureChoice(
    {
      async addModels(input) {
        assert.deepEqual(input, [
          {
            kind: 'catalog',
            providerId: 'bifrost',
            modelId: 'vertex/neon',
            credentialId: 'key',
          },
        ]);

        return {models: [m]} as AppSettings;
      },
      updateModel: noWrite,
    },
    settings,
    choice,
  );

  assert.equal(result, m);
});

test('a model with a missing key can use an environment key without losing preferences', async () => {
  const m = saved('cloud', 'x', null);
  const settings = {
    models: [{...m, credentialId: 'gone', keySource: 'missing' as const}],
    credentials: [],
  };

  const lib = modelLibrary(
    settings,
    [{...provider('cloud', model('x')), hasEnvironmentKey: true}],
    new Map(),
  );

  const choice = lib.choices.find(c => c.id === m.id);
  assert.ok(choice);
  const result = await configureChoice(
    {
      addModels: noWrite,
      async updateModel(id, update) {
        assert.equal(id, m.id);
        assert.deepEqual(update, {credentialId: null});

        return {models: [m]} as AppSettings;
      },
    },
    settings,
    choice,
  );

  assert.equal(result, m);
});

test('a missing connection cannot become the selected model', async () => {
  const m = saved('cloud', 'x', null);
  await assert.rejects(
    configureChoice(
      {
        addModels: async () =>
          ({models: [{...m, keySource: 'missing'}]}) as AppSettings,
        updateModel: noWrite,
      },
      {models: []},
      m,
    ),
    /Check the connection to cloud/,
  );
});

test('each environment provider appears once with the other connections', () => {
  const credentials = [key('gateway', 'bifrost'), key('saved', 'direct')];
  const models = [
    saved('environment', 'one', null),
    saved('environment', 'two', null),
    saved('direct', 'three', null),
    {...saved('missing', 'four', null), keySource: 'missing' as const},
  ];

  const rows = providerConnections({models, credentials}, [
    {...provider('environment'), hasEnvironmentKey: true},
    {...provider('new'), hasEnvironmentKey: true},
    provider('import-only'),
  ]);

  assert.deepEqual(
    rows.map(r => [r.connection.providerId, r.connection.id]),
    [
      ['bifrost', 'gateway'],
      ['direct', 'saved'],
      ['environment', null],
      ['new', null],
    ],
  );
});

test('an errored credential never shadows a working credential or environment key', () => {
  const brokenDirect = saved('direct', 'a', 'broken');
  const brokenEnv = saved('cloud', 'b', 'broken-cloud');
  const brokenBifrost = saved('bifrost', 'openai/astra', 'broken-gw');

  const settings = {
    models: [brokenDirect, brokenEnv, brokenBifrost],
    credentials: [
      {...key('broken', 'direct'), status: 'error' as const},
      key('working', 'direct'),
      {...key('broken-cloud', 'cloud'), status: 'error' as const},
      {...key('broken-gw', 'bifrost'), status: 'error' as const},
      key('working-gw', 'bifrost'),
    ],
  };

  const lib = modelLibrary(
    settings,
    [
      provider('direct', model('a')),
      {...provider('cloud', model('b')), hasEnvironmentKey: true},
    ],
    new Map([['working-gw', [model('openai/astra')]]]),
  );

  assert.deepEqual(
    lib.choices.map(m => [m.id, m.credentialId]),
    [
      ['bifrost/openai/astra', 'working-gw'],
      ['cloud/b', null],
      ['direct/a', 'working'],
    ],
  );
});

test('a route can move to another key after the original gateway drops it', () => {
  const route = saved('bifrost', 'lab/one', 'first');
  const settings = {
    models: [route],
    credentials: [key('first', 'bifrost'), key('second', 'bifrost')],
  };

  const gateways = new Map([['second', [model('lab/one')]]]);
  // Wait for the saved key before offering a change.
  assert.deepEqual(modelLibrary(settings, [], gateways).choices, []);
  gateways.set('first', []);
  const result = modelLibrary(settings, [], gateways);
  assert.equal(result.choices.length, 1);
  assert.equal(result.choices[0]?.credentialId, 'second');
  assert.equal(route.credentialId, 'first');
});

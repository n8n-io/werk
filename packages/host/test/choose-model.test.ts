import assert from 'node:assert/strict';
import {mkdtempSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {test} from 'node:test';

import {listProviders, snapshotCatalog} from '@n8n-loop/core';

import {testEnv} from './host-env.ts';

const catalog = snapshotCatalog();

/** Two Anthropic models enabled, the way the settings page adds them. */
async function twoModels() {
  const {SettingsStore} = await import('../src/stores/settings-store.ts');
  const {chooseModel} = await import('../src/threads/thread-defaults.ts');
  const home = mkdtempSync(path.join(tmpdir(), 'rokura-choose-'));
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

  const ids = settings.addModels(
    ['claude-sonnet-5-5', 'claude-opus-5-5'].map(modelId => ({
      kind: 'catalog' as const,
      providerId: 'anthropic',
      modelId,
      credentialId,
    })),
    catalog,
  );

  const [sonnet, opus] = ids.map(id => settings.model(id)!);

  return {settings, sonnet: sonnet!, opus: opus!, chooseModel, credentialId};
}

test("with nothing asked, it runs on the parent's model, effort and context window", async () => {
  const {settings, sonnet, chooseModel} = await twoModels();
  const effort = sonnet.reasoning!.levels[0]!;
  const choice = chooseModel(
    settings,
    {
      modelId: sonnet.id,
      effort,
      contextLimit: 120_000,
    },
    {},
  );

  assert.equal(choice.model.id, sonnet.id);
  assert.equal(choice.effort, effort);
  assert.equal(choice.contextLimit, 120_000);
});

test("another model by name keeps the parent's effort and context window where it can", async () => {
  const {settings, sonnet, opus, chooseModel} = await twoModels();
  const effort = opus.reasoning!.levels.at(-1)!;
  const choice = chooseModel(
    settings,
    {modelId: sonnet.id, effort, contextLimit: 120_000},
    {model: opus.name},
  );

  assert.equal(choice.model.id, opus.id);
  assert.equal(choice.effort, effort);
  assert.equal(choice.contextLimit, Math.min(120_000, opus.contextWindow));
});

test('configured subagents inherit the effective thread window up to their own window', async () => {
  const {resolveSubagentModel, resolveRequestedSubagentModel} =
    await import('../src/runtime.ts');

  const {settings, sonnet, opus, credentialId} = await twoModels();
  settings.updateModel(sonnet.id, {contextLimit: 80_000});
  settings.update({subagentModelId: opus.id});
  const thread = {id: 't', projectId: 'p', modelId: sonnet.id};
  assert.equal(resolveSubagentModel(settings, thread)?.contextWindow, 80_000);

  const capped = {...thread, contextLimit: 120_000};
  assert.equal(resolveSubagentModel(settings, capped)?.contextWindow, 120_000);
  settings.updateModel(opus.id, {contextLimit: 48_000});
  assert.equal(resolveSubagentModel(settings, capped)?.contextWindow, 48_000);
  assert.equal(
    resolveRequestedSubagentModel(settings, capped, {contextLimit: 90_000})
      .contextWindow,
    90_000,
  );

  const [small] = settings.addModels(
    [
      {
        kind: 'custom',
        name: 'Small',
        modelId: 'small',
        credentialId,
        contextWindow: 32_000,
        reasoning: [],
      },
    ],
    catalog,
  );

  const child = {...capped, subagentModelId: small};
  assert.equal(resolveSubagentModel(settings, child)?.contextWindow, 32_000);
  assert.equal(
    resolveRequestedSubagentModel(settings, child, {contextLimit: 16_000})
      .contextWindow,
    16_000,
  );
});

test('effort and context limit can be asked for, and are checked against the model', async () => {
  const {settings, sonnet, opus, chooseModel} = await twoModels();
  const parent = {modelId: sonnet.id, effort: undefined, contextLimit: 100_000};
  const level = opus.reasoning!.levels[0]!;
  const choice = chooseModel(settings, parent, {
    model: 'opus',
    effort: level.toUpperCase(),
    contextLimit: 50_000,
  });

  assert.equal(choice.effort, level);
  assert.equal(choice.contextLimit, 50_000);

  assert.throws(
    () => chooseModel(settings, parent, {effort: 'ludicrous'}),
    /offers .* effort/,
  );

  assert.throws(
    () =>
      chooseModel(settings, parent, {contextLimit: sonnet.contextWindow + 1}),
    /can't exceed/,
  );

  assert.throws(
    () => chooseModel(settings, parent, {model: 'gpt-9'}),
    /No enabled model matches "gpt-9"/,
  );

  assert.throws(
    () => chooseModel(settings, parent, {model: 'claude'}),
    /could be .* Say which/,
  );
});

test('a model name of only separators matches nothing, even with one model enabled', async () => {
  const {settings, sonnet, opus, chooseModel} = await twoModels();
  settings.removeModel(opus.id);
  const parent = {modelId: sonnet.id};

  for (const model of ['---', ' . / _ '])
    assert.throws(
      () => chooseModel(settings, parent, {model}),
      /No enabled model matches/,
    );
});

test('a context limit that is not a whole number is refused', async () => {
  const {settings, sonnet, chooseModel} = await twoModels();
  const parent = {modelId: sonnet.id};

  for (const contextLimit of [Number.NaN, Infinity, -Infinity, 1500.5])
    assert.throws(
      () => chooseModel(settings, parent, {contextLimit}),
      /whole number of tokens/,
    );
});

/** A Bifrost gateway that offers one model under three routes, all with the same name, and Sonnet direct from Anthropic. */
async function gatewayRoutes() {
  const {SettingsStore} = await import('../src/stores/settings-store.ts');
  const {chooseModel} = await import('../src/threads/thread-defaults.ts');
  const home = mkdtempSync(path.join(tmpdir(), 'rokura-choose-gateway-'));
  const settings = await SettingsStore.open(testEnv(path.join(home, 'data')));
  settings.setCatalog(catalog);
  const providers = listProviders(catalog);
  const gateway = settings.addCredential(
    {
      name: '',
      providerId: 'bifrost',
      baseURL: 'https://gateway.test',
      apiKey: 'key',
    },
    providers,
  );

  const sample = catalog.anthropic!.models.find(
    m => m.id === 'claude-opus-5-5',
  )!;

  const routes = ['anthropic', 'vertex', 'bedrock'].map(
    r => `${r}/claude-opus-5-5`,
  );

  settings.setCredentialCheck(gateway, {
    ok: true,
    fingerprint: settings.credentialDiscoveryTarget(gateway)!.fingerprint,
    models: routes.map(id => ({...sample, id})),
  });

  const [anthropic, vertex, bedrock] = routes.map(r =>
    settings.model(`bifrost/${r}`)!,
  );

  // A parent on another model, so the one in use settles nothing.
  const [sonnetId] = settings.addModels(
    [
      {
        kind: 'catalog' as const,
        providerId: 'anthropic',
        modelId: 'claude-sonnet-5-5',
        credentialId: settings.addCredential(
          {
            name: 'Anthropic',
            providerId: 'anthropic',
            adapter: 'anthropic',
            apiKey: 'key',
          },
          providers,
        ),
      },
    ],
    catalog,
  );

  return {
    settings,
    sonnet: settings.model(sonnetId)!,
    anthropic: anthropic!,
    vertex: vertex!,
    bedrock: bedrock!,
    chooseModel,
  };
}

test('a name several gateway routes share picks the one in use, else the pinned one, else asks by id', async () => {
  const {settings, sonnet, anthropic, vertex, bedrock, chooseModel} =
    await gatewayRoutes();

  const parent = {modelId: sonnet.id};
  const name = vertex.name;
  assert.equal(anthropic.name, name);
  assert.equal(bedrock.name, name);

  // The parent already runs on one of them.
  assert.equal(
    chooseModel(settings, {modelId: vertex.id}, {model: name}).model.id,
    vertex.id,
  );

  // Asked for by id, it's that route whatever the parent runs on.
  assert.equal(
    chooseModel(settings, {modelId: vertex.id}, {model: bedrock.id}).model.id,
    bedrock.id,
  );

  // Nothing settles it: the answer names each route so the agent can ask again.
  assert.throws(
    () => chooseModel(settings, parent, {model: name}),
    (e: Error) =>
      /Say which/.test(e.message) &&
      [anthropic, vertex, bedrock].every(m => e.message.includes(m.id)),
  );

  // The user pinned one.
  settings.update({favoriteModels: [{modelId: bedrock.id}]});
  assert.equal(
    chooseModel(settings, parent, {model: name}).model.id,
    bedrock.id,
  );
});

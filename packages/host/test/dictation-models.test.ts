import assert from 'node:assert/strict';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {type TestContext, test} from 'node:test';

import {type Catalog, listProviders, snapshotCatalog} from '@n8n-werk/core';
import {OPENAI_DICTATION_ID} from '@n8n-werk/protocol';

import {testEnv} from './host-env.ts';

const snapshot = snapshotCatalog();
const base = snapshot.google!.models[0]!;
const catalog: Catalog = {
  ...snapshot,
  google: {
    ...snapshot.google!,
    models: [
      {...base, id: 'pricey', input: ['audio'], cost: {input: 2, output: 2}},
      {...base, id: 'deaf', input: ['image'], cost: {input: 0, output: 0}},
      {...base, id: 'cheap', input: ['audio'], cost: {input: 1, output: 1}},
    ],
  },
};

/** `openaiConnection()` also reads `OPENAI_API_KEY`, which a developer's shell may set. */
async function openStore(t: TestContext) {
  const key = process.env.OPENAI_API_KEY;
  delete process.env.OPENAI_API_KEY;
  t.after(() => {
    if (key !== undefined) process.env.OPENAI_API_KEY = key;
  });

  const {SettingsStore} = await import('../src/stores/settings-store.ts');
  const home = mkdtempSync(path.join(tmpdir(), 'werk-dictation-'));
  const settings = await SettingsStore.open(testEnv(path.join(home, 'data')));
  t.after(async () => {
    await settings.flush();
    rmSync(home, {recursive: true, force: true});
  });

  settings.setCatalog(catalog);

  return {settings, providers: listProviders(catalog)};
}

test('dictation offers live OpenAI first, then models that hear audio, cheapest first', async t => {
  const {settings, providers} = await openStore(t);
  const names = () =>
    settings.dictationModels().map(m => m.id.split('/').pop());

  assert.deepEqual(names(), []);

  settings.addCredential(
    {name: '', providerId: 'google', adapter: 'google', apiKey: 'key'},
    providers,
  );

  assert.deepEqual(names(), ['cheap', 'pricey']);

  settings.addCredential(
    {name: '', providerId: 'openai', adapter: 'openai', apiKey: 'key'},
    providers,
  );

  assert.deepEqual(settings.dictationModels()[0], {
    id: OPENAI_DICTATION_ID,
    name: 'GPT-4o mini Transcribe',
    live: true,
  });
});

test('dictation goes live through a gateway that routes OpenAI models', async t => {
  const {settings, providers} = await openStore(t);
  const id = settings.addCredential(
    {
      name: '',
      providerId: 'bifrost',
      baseURL: 'https://gateway.test',
      apiKey: 'key',
    },
    providers,
  );

  const fingerprint = settings.credentialDiscoveryTarget(id)?.fingerprint;
  const sample = snapshot.openai?.models[0];
  assert.ok(fingerprint && sample);
  settings.setCredentialCheck(id, {
    ok: true,
    fingerprint,
    models: [{...sample, id: 'openai/gpt-test'}],
  });

  assert.deepEqual(settings.openaiDictationConnection(), {
    providerId: 'bifrost',
    apiKey: 'key',
    baseURL: 'https://gateway.test/openai/v1',
    modelPrefix: 'openai/',
  });

  assert.equal(settings.dictationModels()[0]?.live, true);
});

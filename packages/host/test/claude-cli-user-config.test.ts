import assert from 'node:assert/strict';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';

import type {Catalog} from '@n8n-werk/core';

import {isPlanModelId, SettingsStore} from '../src/stores/settings-store.ts';

const TEST_CIPHER = {
  encrypt: (plain: string) => Buffer.from(plain, 'utf8').toString('base64'),
  decrypt: (enc: string) => Buffer.from(enc, 'base64').toString('utf8'),
};

const CATALOG: Catalog = {
  anthropic: {
    id: 'anthropic',
    name: 'Anthropic',
    adapter: 'anthropic',
    env: ['ANTHROPIC_API_KEY'],
    models: [
      {
        id: 'claude-sonnet-4-5',
        providerId: 'anthropic',
        name: 'Claude Sonnet 4.5',
        releaseDate: '2025-09-29',
        input: ['text'],
        contextWindow: 200_000,
        maxOutput: 8192,
        reasoning: null,
        cost: {input: 3, output: 15},
      },
    ],
  },
};

const PROVIDERS = [
  {
    id: 'anthropic',
    name: 'Anthropic',
    adapter: 'anthropic' as const,
  },
];

test('SettingsStore supports claude-cli-config credentials on local machine and isolates models from API key and plan', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'settings-cli-cfg-'));

  try {
    const store = await SettingsStore.open({
      dataDir: dir,
      cipher: TEST_CIPHER,
      ownMachine: true,
    });

    store.setCatalog(CATALOG);

    const id = store.addCredential(
      {
        name: 'Corp Gateway CLI',
        providerId: 'anthropic',
        authKind: 'claude-cli-config',
        configDir: '~/.claude-corp',
      },
      PROVIDERS,
    );

    const summary = store.toPublic(CATALOG).credentials.find(c => c.id === id);
    assert.ok(summary);
    assert.equal(summary.authKind, 'claude-cli-config');
    assert.equal(summary.configDir, '~/.claude-corp');
    assert.equal(summary.hasKey, true);

    const probe = store.credentialProbe(id, CATALOG);
    assert.ok(probe);
    assert.deepEqual(probe.keys.subscription, {
      kind: 'claude-cli',
      mode: 'user-config',
      configDir: '~/.claude-corp',
    });

    store.addModels(
      [
        {
          kind: 'catalog',
          providerId: 'anthropic',
          modelId: 'claude-sonnet-4-5',
          credentialId: id,
        },
      ],
      CATALOG,
    );

    const model = store.model('claude-cli-config/claude-sonnet-4-5');
    assert.ok(model);
    assert.equal(model.credentialId, id);
    assert.equal(isPlanModelId(model.id), false);

    // Updating configDir works; editing API key / baseURL / headers is rejected.
    store.updateCredential(id, {configDir: '~/.claude-alt'});
    assert.equal(
      store.toPublic(CATALOG).credentials.find(c => c.id === id)?.configDir,
      '~/.claude-alt',
    );

    assert.throws(
      () => store.updateCredential(id, {baseURL: 'https://other.example.com'}),
      /Claude Code settings/,
    );
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
});

test('SettingsStore rejects claude-cli-config on non-ownMachine hosts and allows optional baseURL on Anthropic API key', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'settings-cli-cloud-'));

  try {
    const cloudStore = await SettingsStore.open({
      dataDir: dir,
      cipher: TEST_CIPHER,
      ownMachine: false,
    });

    cloudStore.setCatalog(CATALOG);

    assert.throws(
      () =>
        cloudStore.addCredential(
          {
            name: 'Local CLI',
            providerId: 'anthropic',
            authKind: 'claude-cli-config',
          },
          PROVIDERS,
        ),
      /local desktop app/,
    );

    // Anthropic API key with optional custom Base URL works.
    const apiCredId = cloudStore.addCredential(
      {
        name: 'Anthropic via Gateway',
        providerId: 'anthropic',
        apiKey: 'sk-ant-api03-test',
        baseURL: 'https://gateway.corp/anthropic/v1',
      },
      PROVIDERS,
    );

    const summary = cloudStore
      .toPublic(CATALOG)
      .credentials.find(c => c.id === apiCredId);

    assert.equal(summary?.baseURL, 'https://gateway.corp/anthropic/v1');
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
});

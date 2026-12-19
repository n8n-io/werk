import assert from 'node:assert/strict';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {test} from 'node:test';

import {
  DEFAULT_SMALL_MODELS,
  type Catalog,
  snapshotCatalog,
} from '@n8n-loop/core';

import {SettingsStore} from '../src/stores/settings-store.ts';
import {autoSmallModelConfig} from '../src/thread-model.ts';
import {testEnv} from './host-env.ts';

test('autoSmallModelConfig falls back when DEFAULT_SMALL_MODELS is unavailable on a Claude subscription', async () => {
  const baseCatalog = snapshotCatalog();
  const haikuId = DEFAULT_SMALL_MODELS.anthropic!;
  const catalog: Catalog = {
    ...baseCatalog,
    anthropic: {
      ...baseCatalog.anthropic!,
      models: [
        {
          id: 'claude-opus-test',
          name: 'Claude Opus Test',
          providerId: 'anthropic',
          contextWindow: 200_000,
          maxOutput: 8192,
          reasoning: {via: 'effort', levels: ['low', 'medium', 'high']},
          cost: {input: 15, output: 75},
          releaseDate: '2026-01-01',
          input: ['text'],
        },
        {
          id: 'claude-sonnet-test',
          name: 'Claude Sonnet Test',
          providerId: 'anthropic',
          contextWindow: 200_000,
          maxOutput: 8192,
          reasoning: {via: 'effort', levels: ['low', 'medium', 'high']},
          cost: {input: 3, output: 15},
          releaseDate: '2026-01-01',
          input: ['text'],
        },
        {
          id: haikuId,
          name: 'Claude Haiku Default',
          providerId: 'anthropic',
          contextWindow: 200_000,
          maxOutput: 8192,
          reasoning: {via: 'effort', levels: ['low', 'medium', 'high']},
          cost: {input: 1, output: 5},
          releaseDate: '2026-01-01',
          input: ['text'],
        },
      ],
    },
  };

  const tmp = mkdtempSync(path.join(tmpdir(), 'rokura-thread-model-'));

  try {
    const settings = await SettingsStore.open(testEnv(tmp));
    settings.setCatalog(catalog);

    const subId = settings.saveSubscriptionCredential({
      providerId: 'anthropic',
      authKind: 'claude-subscription',
      accountEmail: 'sub@example.com',
      secretJson: JSON.stringify({
        type: 'claude_cli',
        accountId: 'acc-1',
        email: 'sub@example.com',
      }),
    });

    const fingerprint = settings.credentialDiscoveryTarget(subId)?.fingerprint;
    assert.ok(fingerprint);

    const ctx = {settings, catalog};

    // 1) When discovered models include the default small model, use it.
    settings.setSubscriptionModels(
      subId,
      catalog.anthropic!.models,
      fingerprint,
    );

    const opusConn = settings.connection(
      'claude-subscription/claude-opus-test',
    )!;

    assert.equal(autoSmallModelConfig(ctx, opusConn).modelId, haikuId);

    // 2) When discovered models exclude haiku but include a cheaper model (sonnet), fall back to sonnet.
    settings.setSubscriptionModels(
      subId,
      catalog.anthropic!.models.filter(m => m.id !== haikuId),
      fingerprint,
    );

    const opusConnNoHaiku = settings.connection(
      'claude-subscription/claude-opus-test',
    )!;

    const fallbackSonnet = autoSmallModelConfig(ctx, opusConnNoHaiku);
    assert.equal(fallbackSonnet.modelId, 'claude-sonnet-test');
    assert.equal(fallbackSonnet.effort, 'low');

    // 3) When only opus is available on the subscription, fall back to the thread's own model at minimal reasoning.
    settings.setSubscriptionModels(
      subId,
      [catalog.anthropic!.models[0]!],
      fingerprint,
    );

    const opusConnOnly = settings.connection(
      'claude-subscription/claude-opus-test',
    )!;

    const fallbackSelf = autoSmallModelConfig(ctx, opusConnOnly);
    assert.equal(fallbackSelf.modelId, 'claude-opus-test');
    assert.equal(fallbackSelf.effort, 'low');
  } finally {
    rmSync(tmp, {recursive: true, force: true});
  }
});

test('autoSmallModelConfig falls back when DEFAULT_SMALL_MODELS is not on a ChatGPT subscription', async () => {
  const baseCatalog = snapshotCatalog();
  const openaiSmallId = DEFAULT_SMALL_MODELS.openai!;
  const catalog: Catalog = {
    ...baseCatalog,
    openai: {
      ...baseCatalog.openai!,
      models: [
        {
          id: 'gpt-5-large',
          name: 'GPT-5 Large',
          providerId: 'openai',
          contextWindow: 400_000,
          maxOutput: 16_384,
          reasoning: {via: 'effort', levels: ['low', 'medium', 'high']},
          cost: {input: 10, output: 30},
          releaseDate: '2026-01-01',
          input: ['text'],
        },
        {
          id: openaiSmallId,
          name: 'OpenAI Default Small',
          providerId: 'openai',
          contextWindow: 128_000,
          maxOutput: 16_384,
          reasoning: {via: 'effort', levels: ['low', 'medium', 'high']},
          cost: {input: 1, output: 4},
          releaseDate: '2026-01-01',
          input: ['text'],
        },
      ],
    },
  };

  const tmp = mkdtempSync(path.join(tmpdir(), 'rokura-thread-model-gpt-'));

  try {
    const settings = await SettingsStore.open(testEnv(tmp));
    settings.setCatalog(catalog);

    const apiKeyId = settings.addCredential(
      {
        providerId: 'openai',
        name: 'OpenAI API',
        apiKey: 'sk-openai-123',
      },
      [{id: 'openai', name: 'OpenAI', adapter: 'openai'}],
    );

    const subId = settings.saveSubscriptionCredential({
      providerId: 'openai',
      authKind: 'chatgpt-subscription',
      accountEmail: 'gpt@example.com',
      secretJson: JSON.stringify({
        type: 'chatgpt_oauth',
        access: 'access_tok',
        refresh: 'refresh_tok',
        expires: Date.now() + 3_600_000,
        accountId: 'acc-gpt',
        clientId: 'client-gpt',
        idToken: 'eyJ.id',
      }),
    });

    const fingerprint = settings.credentialDiscoveryTarget(subId)?.fingerprint;
    assert.ok(fingerprint);
    settings.setSubscriptionModels(
      subId,
      [catalog.openai!.models.find(m => m.id === 'gpt-5-large')!],
      fingerprint,
    );

    // The default small model stays on the API key while the ChatGPT subscription has its own gpt-5-large model.
    assert.equal(
      settings.model(`openai/${openaiSmallId}`)?.credentialId,
      apiKeyId,
    );

    const conn = settings.connection('chatgpt-subscription/gpt-5-large')!;
    assert.equal(conn.config.credentialId, subId);

    const chosen = autoSmallModelConfig({settings, catalog}, conn);
    assert.equal(chosen.modelId, 'gpt-5-large');
    assert.equal(chosen.effort, 'low');
  } finally {
    rmSync(tmp, {recursive: true, force: true});
  }
});

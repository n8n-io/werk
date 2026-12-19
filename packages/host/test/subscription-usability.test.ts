import assert from 'node:assert/strict';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {test} from 'node:test';

import {
  type Catalog,
  DEFAULT_SMALL_MODELS,
  listProviders,
  snapshotCatalog,
} from '@n8n-loop/core';

import {mergeAuthJson} from '../src/data/sync.ts';
import {voiceHandlers} from '../src/handlers/voice-handlers.ts';
import {resolveMemoryModel} from '../src/runtime.ts';
import {SettingsStore} from '../src/stores/settings-store.ts';
import {chooseModel} from '../src/threads/thread-defaults.ts';
import {testEnv} from './host-env.ts';

function makeCatalog(): Catalog {
  const base = snapshotCatalog();
  const anthropicSmall = DEFAULT_SMALL_MODELS.anthropic!;
  const openaiSmall = DEFAULT_SMALL_MODELS.openai!;

  return {
    ...base,
    anthropic: {
      ...base.anthropic!,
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
          id: anthropicSmall,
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
    openai: {
      ...base.openai!,
      models: [
        {
          id: 'gpt-5.4',
          name: 'GPT-5.4',
          providerId: 'openai',
          contextWindow: 400_000,
          maxOutput: 32_000,
          reasoning: {via: 'effort', levels: ['low', 'medium', 'high']},
          cost: {input: 5, output: 15},
          releaseDate: '2026-01-01',
          input: ['text'],
        },
        {
          id: openaiSmall,
          name: 'GPT-5.4 Mini',
          providerId: 'openai',
          contextWindow: 400_000,
          maxOutput: 32_000,
          reasoning: {via: 'effort', levels: ['low', 'medium', 'high']},
          cost: {input: 0.5, output: 1.5},
          releaseDate: '2026-01-01',
          input: ['text'],
        },
      ],
    },
  };
}

test('modelFor and helper getters skip unusable claude-subscription on cloudOnly while keeping settings.models intact', async () => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'loop-sub-usable-'));
  const catalog = makeCatalog();

  try {
    // Save Claude subscription + OpenAI API key on a local desktop host.
    const localSettings = await SettingsStore.open(testEnv(tmp));
    localSettings.setCatalog(catalog);

    localSettings.saveSubscriptionCredential({
      providerId: 'anthropic',
      authKind: 'claude-subscription',
      accountEmail: 'claude@example.com',
      secretJson: JSON.stringify({
        type: 'claude_cli',
        accountId: 'acc-1',
        email: 'claude@example.com',
      }),
    });

    localSettings.addCredential(
      {
        name: 'OpenAI Key',
        providerId: 'openai',
        apiKey: 'sk-test-123',
      },
      listProviders(catalog),
    );

    // Persist the subscription model in settings.json (e.g. user customized it on desktop).
    localSettings.updateModel('claude-subscription/claude-opus-test', {
      effort: 'high',
    });

    localSettings.update({
      defaultModelId: 'claude-subscription/claude-opus-test',
    });

    localSettings.update({
      smallModelId: 'claude-subscription/claude-opus-test',
      observerModelId: 'claude-subscription/claude-opus-test',
      subagentModelId: 'claude-subscription/claude-opus-test',
    });

    assert.equal(
      localSettings.modelFor(null)?.id,
      'claude-subscription/claude-opus-test',
    );

    await localSettings.flush();

    // Reopen same data dir in cloudOnly mode: claude-subscription is unusable, OpenAI API key is usable.
    const cloudSettings = await SettingsStore.open({
      ...testEnv(tmp),
      cloudOnly: true,
    });

    cloudSettings.setCatalog(catalog);

    // Settings UI still sees the persisted claude-subscription model.
    assert.ok(
      cloudSettings.models.some(
        m => m.id === 'claude-subscription/claude-opus-test',
      ),
    );

    // Runtime pickers skip the unusable claude-subscription and fall back to OpenAI.
    assert.equal(
      cloudSettings.usableModels.some(
        m => m.id === 'claude-subscription/claude-opus-test',
      ),
      false,
    );

    assert.equal(cloudSettings.modelFor(null)?.providerId, 'openai');
    assert.equal(
      cloudSettings.modelFor('claude-subscription/claude-opus-test')
        ?.providerId,
      'openai',
    );

    assert.equal(cloudSettings.smallModel, undefined);
    assert.equal(cloudSettings.observerModel, undefined);
    assert.equal(cloudSettings.subagentModel, undefined);
  } finally {
    rmSync(tmp, {recursive: true, force: true});
  }
});

test('chooseModel matches provider/model on subscription-only setups and prefers exact id or API key when both exist', async () => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'loop-sub-choose-'));
  const catalog = makeCatalog();

  try {
    const settings = await SettingsStore.open(testEnv(tmp));
    settings.setCatalog(catalog);

    const subId = settings.saveSubscriptionCredential({
      providerId: 'openai',
      authKind: 'chatgpt-subscription',
      accountEmail: 'gpt@example.com',
      secretJson: JSON.stringify({
        type: 'chatgpt_oauth',
        access: 'a1',
        refresh: 'r1',
        expires: Date.now() + 3_600_000,
        accountId: 'acc-gpt',
        clientId: 'client-1',
        idToken: 'eyJ.id',
      }),
    });

    const fp = settings.credentialDiscoveryTarget(subId)?.fingerprint;
    assert.ok(fp);
    settings.setSubscriptionModels(subId, catalog.openai!.models, fp);

    // Subscription-only: openai/gpt-5.4 resolves to chatgpt-subscription/gpt-5.4.
    const subOnly = chooseModel(settings, undefined, {model: 'openai/gpt-5.4'});
    assert.equal(subOnly.model.id, 'chatgpt-subscription/gpt-5.4');

    // Now add an OpenAI API key too: exact ids win, and bare name prefers API key.
    settings.addCredential(
      {
        name: 'OpenAI Key',
        providerId: 'openai',
        apiKey: 'sk-test-123',
      },
      listProviders(catalog),
    );

    assert.equal(
      chooseModel(settings, undefined, {model: 'openai/gpt-5.4'}).model.id,
      'openai/gpt-5.4',
    );

    assert.equal(
      chooseModel(settings, undefined, {
        model: 'chatgpt-subscription/gpt-5.4',
      }).model.id,
      'chatgpt-subscription/gpt-5.4',
    );
  } finally {
    rmSync(tmp, {recursive: true, force: true});
  }
});

test('resolveMemoryModel respects subscriptionModelIds instead of picking an unavailable DEFAULT_SMALL_MODELS entry', async () => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'loop-sub-mem-'));
  const catalog = makeCatalog();

  try {
    const settings = await SettingsStore.open(testEnv(tmp));
    settings.setCatalog(catalog);

    const subId = settings.saveSubscriptionCredential({
      providerId: 'openai',
      authKind: 'chatgpt-subscription',
      accountEmail: 'gpt@example.com',
      secretJson: JSON.stringify({
        type: 'chatgpt_oauth',
        access: 'a1',
        refresh: 'r1',
        expires: Date.now() + 3_600_000,
        accountId: 'acc-gpt',
        clientId: 'client-1',
        idToken: 'eyJ.id',
      }),
    });

    const fp = settings.credentialDiscoveryTarget(subId)?.fingerprint;
    assert.ok(fp);

    // Only gpt-5.4 is on this ChatGPT plan (default small model gpt-5.4-mini is NOT).
    settings.setSubscriptionModels(
      subId,
      catalog.openai!.models.filter(m => m.id === 'gpt-5.4'),
      fp,
    );

    const conn = settings.connection('chatgpt-subscription/gpt-5.4');
    assert.ok(conn);

    const mem = resolveMemoryModel(settings, catalog, conn, {});
    assert.ok(mem);
    assert.equal(mem.id, 'chatgpt-subscription/gpt-5.4');
  } finally {
    rmSync(tmp, {recursive: true, force: true});
  }
});

test('mergeAuthJson updates chatgpt_oauth when incoming expires is newer for same accountId without clobbering API keys', () => {
  const older = JSON.stringify({
    type: 'chatgpt_oauth',
    access: 'old-access',
    refresh: 'old-refresh',
    expires: 1000,
    accountId: 'acc-1',
    clientId: 'c1',
    idToken: 'id1',
  });

  const newer = JSON.stringify({
    type: 'chatgpt_oauth',
    access: 'new-access',
    refresh: 'new-refresh',
    expires: 2000,
    accountId: 'acc-1',
    clientId: 'c1',
    idToken: 'id2',
  });

  const otherAccount = JSON.stringify({
    type: 'chatgpt_oauth',
    access: 'other-access',
    refresh: 'other-refresh',
    expires: 9999,
    accountId: 'acc-2',
    clientId: 'c1',
    idToken: 'id3',
  });

  const existingAuth = JSON.stringify({
    credentials: {sub1: older, sub2: older, api1: 'sk-local'},
  });

  const incomingAuth = JSON.stringify({
    credentials: {
      sub1: newer,
      sub2: otherAccount,
      api1: 'sk-remote',
      api2: 'sk-new',
    },
  });

  const mergedText = mergeAuthJson(existingAuth, incomingAuth);
  assert.ok(mergedText);
  const merged = JSON.parse(mergedText) as {
    credentials: Record<string, string>;
  };

  assert.equal(merged.credentials.sub1, newer);
  assert.equal(merged.credentials.sub2, older);
  assert.equal(merged.credentials.api1, 'sk-local');
  assert.equal(merged.credentials.api2, 'sk-new');

  // Older incoming token does NOT overwrite newer local token.
  const stale = mergeAuthJson(
    JSON.stringify({credentials: {sub1: newer}}),
    JSON.stringify({credentials: {sub1: older}}),
  );

  assert.equal(stale, null);
});

test('voiceHandlers explains that ChatGPT subscriptions do not support OpenAI Realtime', async () => {
  const handlers = voiceHandlers({
    settings: {
      featureFlag: () => true,
      openaiConnection: () => undefined,
      credentials: [{authKind: 'chatgpt-subscription'}],
    },
  } as never);

  await assert.rejects(
    () => handlers.voiceRealtimeConnect({sdp: 'v=0'}),
    /ChatGPT subscriptions do not support OpenAI Realtime/i,
  );
});

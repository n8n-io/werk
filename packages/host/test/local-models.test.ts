import assert from 'node:assert/strict';
import {mkdtempSync, rmSync} from 'node:fs';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {after, test} from 'node:test';

import {snapshotCatalog} from '@n8n-werk/core';

import type {AppContext} from '../src/app-context.ts';
import {settingsHandlers} from '../src/handlers/settings-handlers.ts';
import {SettingsStore} from '../src/stores/settings-store.ts';
import {testEnv} from './host-env.ts';

const dirs: string[] = [];

after(() => {
  for (const d of dirs) rmSync(d, {recursive: true, force: true});
});

async function makeContext() {
  const dir = mkdtempSync(join(tmpdir(), 'werk-local-models-'));
  dirs.push(dir);
  const env = {...testEnv(dir), ephemeral: true};
  const store = await SettingsStore.open(env);
  const ctx = {
    settings: store,
    catalog: snapshotCatalog(),
    env,
    store: {thread: () => undefined, updateThread: () => {}},
    threads: {invalidateAll: () => {}, applyPolicy: () => {}},
    syncFromDisk: async () => {},
    broadcastSession: () => {},
    broadcastSettings: () => {},
    refreshCatalog: async () => {},
  } as unknown as AppContext;

  return {dir, env, store, handlers: settingsHandlers(ctx)};
}

function startMockOllama(
  models: Array<{name: string; capabilities: string[]; ctx: number}>,
) {
  return new Promise<{url: string; close: () => Promise<void>}>(
    (resolve, reject) => {
      const server = createServer(async (req, res) => {
        const chunks: Buffer[] = [];
        for await (const c of req) chunks.push(c as Buffer);
        const body = Buffer.concat(chunks).toString('utf8');

        res.setHeader('content-type', 'application/json');

        if (req.url === '/api/tags') {
          res.end(JSON.stringify({models: models.map(m => ({name: m.name}))}));

          return;
        }

        if (req.url === '/api/show') {
          const parsed = JSON.parse(body || '{}') as {model?: string};
          const found = models.find(m => m.name === parsed.model);

          if (found) {
            res.end(
              JSON.stringify({
                capabilities: found.capabilities,
                model_info: {'qwen3.context_length': found.ctx},
              }),
            );

            return;
          }
        }

        res.statusCode = 404;
        res.end('{}');
      });

      server.on('error', reject);
      server.listen(0, '127.0.0.1', () => {
        const addr = server.address();

        if (!addr || typeof addr === 'string') {
          reject(new Error('No addr'));

          return;
        }

        resolve({
          url: `http://127.0.0.1:${addr.port}`,
          close: () => new Promise<void>(r => server.close(() => r())),
        });
      });
    },
  );
}

test('keyless Ollama & LM Studio credentials normalize baseURL, mark isLocal, and support multiple endpoints', async () => {
  const {handlers} = await makeContext();

  const mock1 = await startMockOllama([
    {
      name: 'qwen3:8b',
      capabilities: ['completion', 'tools', 'vision', 'thinking'],
      ctx: 131072,
    },
    {name: 'llama3.2:1b', capabilities: ['completion'], ctx: 32768},
  ]);

  const mock2 = await startMockOllama([
    {name: 'qwen3:8b', capabilities: ['completion', 'tools'], ctx: 65536},
  ]);

  try {
    // 1. Add first Ollama server without /v1 and without API key
    const s1 = await handlers.addCredential({
      name: 'Ollama Local',
      providerId: 'ollama',
      baseURL: mock1.url,
    });

    const cred1 = s1.credentials.find(c => c.name === 'Ollama Local')!;
    assert.ok(cred1);
    assert.equal(cred1.baseURL, `${mock1.url}/v1`);
    assert.equal(cred1.isLocal, true);
    assert.equal(cred1.hasKey, false);

    // 2. Add second Ollama server pointing to another host/port
    const s2 = await handlers.addCredential({
      name: 'Ollama Studio',
      providerId: 'ollama',
      baseURL: mock2.url,
    });

    const cred2 = s2.credentials.find(c => c.name === 'Ollama Studio')!;
    assert.ok(cred2);
    assert.notEqual(cred1.id, cred2.id);

    // 3. Discover models on both servers
    const discovered1 = await handlers.discoverCredentialModels(cred1.id);
    const discovered2 = await handlers.discoverCredentialModels(cred2.id);
    assert.equal(discovered1.length, 2);
    assert.equal(discovered2.length, 1);

    const qwen1 = discovered1.find(m => m.id === 'qwen3:8b')!;
    assert.equal(qwen1.capabilities?.tools, true);
    assert.equal(qwen1.capabilities?.vision, true);
    assert.equal(qwen1.capabilities?.reasoning, true);

    const llama1 = discovered1.find(m => m.id === 'llama3.2:1b')!;
    assert.equal(llama1.capabilities?.tools, false);

    // 4. Enable qwen3:8b on BOTH endpoints — they must get distinct model IDs and preserve capabilities
    const s3 = await handlers.addModels([
      {
        kind: 'catalog',
        providerId: 'ollama',
        modelId: 'qwen3:8b',
        credentialId: cred1.id,
      },
      {
        kind: 'catalog',
        providerId: 'ollama',
        modelId: 'qwen3:8b',
        credentialId: cred2.id,
      },
      {
        kind: 'catalog',
        providerId: 'ollama',
        modelId: 'llama3.2:1b',
        credentialId: cred1.id,
      },
    ]);

    const m1 = s3.models.find(
      m => m.credentialId === cred1.id && m.modelId === 'qwen3:8b',
    )!;

    const m2 = s3.models.find(
      m => m.credentialId === cred2.id && m.modelId === 'qwen3:8b',
    )!;

    const mLlama = s3.models.find(
      m => m.credentialId === cred1.id && m.modelId === 'llama3.2:1b',
    )!;

    assert.ok(m1 && m2 && mLlama);
    assert.notEqual(m1.id, m2.id);
    assert.equal(m1.isLocal, true);
    assert.equal(m1.contextWindow, 131072);
    assert.equal(m1.capabilities?.vision, true);
    assert.equal(m2.contextWindow, 65536);
    assert.equal(m2.capabilities?.vision, false);
    assert.equal(mLlama.capabilities?.tools, false);

    // 5. Override capabilities via updateModel
    const s4 = await handlers.updateModel(mLlama.id, {
      capabilities: {
        tools: true,
        vision: false,
        structuredOutput: true,
        reasoning: false,
        streaming: true,
      },
    });

    const updated = s4.models.find(m => m.id === mLlama.id)!;
    assert.equal(updated.capabilities?.tools, true);
  } finally {
    await Promise.all([mock1.close(), mock2.close()]);
  }
});

test('remote Ollama servers are not marked isLocal and discovered metadata survives restarts', async () => {
  const {env, store, handlers} = await makeContext();
  const mock = await startMockOllama([
    {name: 'tiny-chat:1b', capabilities: ['completion'], ctx: 8192},
  ]);

  try {
    // Remote public HTTPS Ollama credential must NOT be marked isLocal
    const sRemote = await handlers.addCredential({
      name: 'Remote Ollama',
      providerId: 'ollama',
      baseURL: 'https://ollama.example.com/v1',
    });

    const remoteCred = sRemote.credentials.find(
      c => c.name === 'Remote Ollama',
    )!;

    assert.equal(remoteCred.isLocal, undefined);

    // Local Ollama credential persists discovered metadata across SettingsStore restart
    const sLocal = await handlers.addCredential({
      name: 'Local Ollama',
      providerId: 'ollama',
      baseURL: mock.url,
    });

    const localCred = sLocal.credentials.find(c => c.name === 'Local Ollama')!;
    assert.equal(localCred.isLocal, true);

    await handlers.discoverCredentialModels(localCred.id);
    await store.flush();

    // Reopen SettingsStore from disk without re-discovering
    const reopened = await SettingsStore.open(env);
    const pub = reopened.toPublic(snapshotCatalog());
    const restoredModel = pub.models.find(
      m => m.credentialId === localCred.id && m.modelId === 'tiny-chat:1b',
    )!;

    assert.ok(restoredModel);
    assert.equal(restoredModel.contextWindow, 8192);
    assert.equal(restoredModel.capabilities?.tools, false);
    assert.equal(restoredModel.capabilities?.vision, false);
  } finally {
    await mock.close();
  }
});

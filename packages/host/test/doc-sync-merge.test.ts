import assert from 'node:assert/strict';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {describe, it} from 'node:test';

import {
  DOC_SYNC_META,
  DOC_TOMBSTONE_MAX_AGE_MS,
  mergeDocSyncMeta,
  parseDocSyncMeta,
} from '../src/data/doc-sync-meta';
import {fileStorage} from '../src/data/file-storage';
import {
  exportSyncMeta,
  importSyncMeta,
  mergeCollectionDocJson,
  mergeSettingsJson,
} from '../src/data/sync';

const plainCipher = {encrypt: (s: string) => s, decrypt: (s: string) => s};
import {SettingsStore} from '../src/stores/settings-store';

function tempDir(prefix: string): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

async function syncMerge(
  from: ReturnType<typeof fileStorage>,
  to: ReturnType<typeof fileStorage>,
  preferIncoming = false,
): Promise<void> {
  const meta = await exportSyncMeta(from);
  await importSyncMeta(to, meta, 'merge', undefined, {preferIncoming});
}

describe('document sync merges (timestamps, tombstones, resets)', () => {
  it('propagates resetting theme to n8n and iconTheme to default without reverting on pull', async () => {
    const devA = tempDir('werk-sync-a-');
    const serverDir = tempDir('werk-sync-srv-');
    const devB = tempDir('werk-sync-b-');

    try {
      const storageA = fileStorage(devA);
      const server = fileStorage(serverDir);
      const storageB = fileStorage(devB);

      const storeA = await SettingsStore.open(
        {dataDir: devA, cipher: plainCipher},
        storageA.documents,
      );

      storeA.setTheme('midnight');
      storeA.setIconTheme('material');
      await storeA.flush();

      // Initial sync A -> server -> B
      await syncMerge(storageA, server, false);
      await syncMerge(server, storageB, false);

      const storeB = await SettingsStore.open(
        {dataDir: devB, cipher: plainCipher},
        storageB.documents,
      );

      assert.equal(storeB.theme, 'midnight');
      assert.equal(storeB.iconTheme, 'material');

      // Reset to defaults on A (even offline, pushed with preferIncoming: false)
      storeA.setTheme('n8n');
      storeA.setIconTheme('default');
      await storeA.flush();

      // Pull from server first (simulating runInitialSync pull with stale server theme)
      await syncMerge(server, storageA, false);
      await storeA.refresh();
      assert.equal(storeA.theme, 'n8n');
      assert.equal(storeA.iconTheme, 'default');

      // Push A -> server -> B
      await syncMerge(storageA, server, false);
      await syncMerge(server, storageB, true);
      const reloadedB = await SettingsStore.open(
        {dataDir: devB, cipher: plainCipher},
        storageB.documents,
      );

      assert.equal(reloadedB.theme, 'n8n');
      assert.equal(reloadedB.iconTheme, 'default');

      // Subsequent live pull back to A must stay on defaults
      await syncMerge(server, storageA, true);
      const reloadedA = await SettingsStore.open(
        {dataDir: devA, cipher: plainCipher},
        storageA.documents,
      );

      assert.equal(reloadedA.theme, 'n8n');
      assert.equal(reloadedA.iconTheme, 'default');
    } finally {
      rmSync(devA, {recursive: true, force: true});
      rmSync(serverDir, {recursive: true, force: true});
      rmSync(devB, {recursive: true, force: true});
    }
  });

  it('propagates clearing model pickers to null and offline setting edits', async () => {
    const devA = tempDir('werk-sync-a-');
    const serverDir = tempDir('werk-sync-srv-');

    try {
      const storageA = fileStorage(devA);
      const server = fileStorage(serverDir);

      await storageA.documents.write(
        'settings.json',
        JSON.stringify({
          version: 5,
          policy: 'auto',
          credentials: [],
          models: [{id: 'm1', name: 'Model 1'}],
          defaultModelId: 'm1',
          smallModelId: 'm1',
          subagentModelId: 'm1',
        }),
      );

      await syncMerge(storageA, server, false);

      // Clear smallModelId and subagentModelId to null and change policy offline
      await storageA.documents.write(
        'settings.json',
        JSON.stringify({
          version: 5,
          policy: 'yolo',
          credentials: [],
          models: [{id: 'm1', name: 'Model 1'}],
          defaultModelId: 'm1',
          smallModelId: null,
          subagentModelId: null,
        }),
      );

      // Simulate runInitialSync: pull remote (preferIncoming: false), then push local (preferIncoming: false)
      await syncMerge(server, storageA, false);
      await syncMerge(storageA, server, false);

      const serverSettings = JSON.parse(
        (await server.documents.read('settings.json'))!,
      ) as Record<string, unknown>;

      assert.equal(serverSettings.policy, 'yolo');
      assert.equal(serverSettings.smallModelId, null);
      assert.equal(serverSettings.subagentModelId, null);
    } finally {
      rmSync(devA, {recursive: true, force: true});
      rmSync(serverDir, {recursive: true, force: true});
    }
  });

  it('does not let a fresh device default settings.json clobber existing cloud settings on first sign-in', async () => {
    const serverDir = tempDir('werk-sync-srv-');
    const freshDir = tempDir('werk-sync-fresh-');

    try {
      const server = fileStorage(serverDir);
      const fresh = fileStorage(freshDir);

      // Existing cloud account has custom theme and policy
      await server.documents.write(
        'settings.json',
        JSON.stringify({
          version: 5,
          policy: 'yolo',
          theme: 'midnight',
          credentials: [],
          models: [],
          defaultModelId: null,
        }),
      );

      // Simulate an earlier edit on cloud
      await server.documents.write(
        'settings.json',
        JSON.stringify({
          version: 5,
          policy: 'yolo',
          theme: 'sunset',
          credentials: [],
          models: [],
          defaultModelId: null,
        }),
      );

      // Fresh device creates default settings.json for the first time (prevText === undefined)
      const freshStore = await SettingsStore.open(
        {dataDir: freshDir, cipher: plainCipher},
        fresh.documents,
      );

      await freshStore.flush();

      // Fresh device signs into cloud: pull remote, then push local
      await syncMerge(server, fresh, false);
      await syncMerge(fresh, server, false);

      await freshStore.refresh();
      assert.equal(freshStore.theme, 'sunset');
      const serverSettings = JSON.parse(
        (await server.documents.read('settings.json'))!,
      ) as Record<string, unknown>;

      assert.equal(serverSettings.theme, 'sunset');
      assert.equal(serverSettings.policy, 'yolo');
    } finally {
      rmSync(serverDir, {recursive: true, force: true});
      rmSync(freshDir, {recursive: true, force: true});
    }
  });

  it('propagates deleted credentials, models, and auth secrets without storing secret values in doc-sync-meta', async () => {
    const devA = tempDir('werk-sync-a-');
    const serverDir = tempDir('werk-sync-srv-');
    const devB = tempDir('werk-sync-b-');

    try {
      const storageA = fileStorage(devA);
      const server = fileStorage(serverDir);
      const storageB = fileStorage(devB);

      await storageA.documents.write(
        'settings.json',
        JSON.stringify({
          version: 5,
          policy: 'auto',
          credentials: [{id: 'c1', providerId: 'openai'}],
          models: [{id: 'm1', name: 'GPT'}],
          defaultModelId: 'm1',
        }),
      );

      await storageA.documents.write(
        'auth.json',
        JSON.stringify({
          credentials: {c1: 'sk-super-secret-value'},
          mcpSecrets: {GH_TOKEN: 'ghp-secret-token'},
          daytona: {apiKey: 'dt-api-key', gitToken: 'dt-git-token'},
        }),
      );

      await syncMerge(storageA, server, false);
      await syncMerge(server, storageB, false);

      // Delete credential, model, and secrets on A
      await storageA.documents.write(
        'settings.json',
        JSON.stringify({
          version: 5,
          policy: 'auto',
          credentials: [],
          models: [],
          defaultModelId: null,
        }),
      );

      await storageA.documents.write(
        'auth.json',
        JSON.stringify({
          credentials: {},
          mcpSecrets: {},
          daytona: {},
        }),
      );

      // Verify doc-sync-meta.json never contains secret values
      const rawMeta = (await storageA.documents.read(DOC_SYNC_META))!;
      assert.ok(!rawMeta.includes('sk-super-secret-value'));
      assert.ok(!rawMeta.includes('ghp-secret-token'));
      assert.ok(!rawMeta.includes('dt-api-key'));
      assert.ok(!rawMeta.includes('dt-git-token'));

      await syncMerge(storageA, server, true);
      await syncMerge(server, storageB, true);

      const settingsB = JSON.parse(
        (await storageB.documents.read('settings.json'))!,
      ) as {credentials: unknown[]; models: unknown[]; defaultModelId: unknown};

      assert.deepEqual(settingsB.credentials, []);
      assert.deepEqual(settingsB.models, []);
      assert.equal(settingsB.defaultModelId, null);

      const authB = JSON.parse(
        (await storageB.documents.read('auth.json'))!,
      ) as {
        credentials: Record<string, string>;
        mcpSecrets: Record<string, string>;
        daytona: Record<string, string>;
      };

      assert.deepEqual(authB.credentials, {});
      assert.deepEqual(authB.mcpSecrets, {});
      assert.deepEqual(authB.daytona, {});
    } finally {
      rmSync(devA, {recursive: true, force: true});
      rmSync(serverDir, {recursive: true, force: true});
      rmSync(devB, {recursive: true, force: true});
    }
  });

  it('propagates edits and deletions across bots, mcp/servers, mod-secrets, view-state, and mcp/follows', async () => {
    const devA = tempDir('werk-sync-a-');
    const serverDir = tempDir('werk-sync-srv-');
    const devB = tempDir('werk-sync-b-');

    try {
      const storageA = fileStorage(devA);
      const server = fileStorage(serverDir);
      const storageB = fileStorage(devB);

      await storageA.documents.write(
        'bots.json',
        JSON.stringify({
          bots: [
            {id: 'b1', name: 'Bot 1', updatedAt: 100},
            {id: 'b2', name: 'Bot 2', updatedAt: 100},
          ],
          order: ['b1', 'b2'],
        }),
      );

      await storageA.documents.write(
        'mcp/servers.json',
        JSON.stringify({
          mcpServers: {
            linear: {url: 'https://old.example/mcp'},
            slack: {url: 'https://slack.example/mcp'},
          },
        }),
      );

      await storageA.documents.write(
        'mod-secrets.json',
        JSON.stringify({
          modA: {token: 'mod-secret-123', keep: 'mod-keep-456'},
        }),
      );

      await storageA.documents.write(
        'view-state.json',
        JSON.stringify({draft1: 'hello', tab: 'chat'}),
      );

      await storageA.documents.write(
        'mcp/follows.json',
        JSON.stringify([
          {
            threadId: 't1',
            name: 'github',
            event: 'pr',
            arguments: {repo: 'a'},
            cursor: '1',
          },
          {
            threadId: 't2',
            name: 'github',
            event: 'pr',
            arguments: {repo: 'b'},
            cursor: '1',
          },
        ]),
      );

      await syncMerge(storageA, server, false);
      await syncMerge(server, storageB, false);

      // Edit + delete on A
      await storageA.documents.write(
        'bots.json',
        JSON.stringify({
          bots: [{id: 'b1', name: 'Bot 1 Renamed', updatedAt: 200}],
          order: ['b1'],
        }),
      );

      await storageA.documents.write(
        'mcp/servers.json',
        JSON.stringify({
          mcpServers: {
            linear: {url: 'https://new.example/mcp'},
          },
        }),
      );

      await storageA.documents.write(
        'mod-secrets.json',
        JSON.stringify({
          modA: {keep: 'mod-keep-updated'},
        }),
      );

      await storageA.documents.write(
        'view-state.json',
        JSON.stringify({tab: 'settings'}),
      );

      await storageA.documents.write(
        'mcp/follows.json',
        JSON.stringify([
          {
            threadId: 't1',
            name: 'github',
            event: 'pr',
            arguments: {repo: 'a'},
            cursor: '2',
          },
        ]),
      );

      // Ensure mod-secrets values are not leaked into doc-sync-meta.json
      const rawMeta = (await storageA.documents.read(DOC_SYNC_META))!;
      assert.ok(!rawMeta.includes('mod-secret-123'));
      assert.ok(!rawMeta.includes('mod-keep-updated'));

      await syncMerge(storageA, server, false);
      await syncMerge(server, storageB, false);

      const botsB = JSON.parse(
        (await storageB.documents.read('bots.json'))!,
      ) as {
        bots: Array<{id: string; name: string}>;
        order: string[];
      };

      assert.deepEqual(
        botsB.bots.map(b => [b.id, b.name]),
        [['b1', 'Bot 1 Renamed']],
      );

      assert.deepEqual(botsB.order, ['b1']);

      const mcpB = JSON.parse(
        (await storageB.documents.read('mcp/servers.json'))!,
      ) as {mcpServers: Record<string, {url: string}>};

      assert.deepEqual(mcpB.mcpServers, {
        linear: {url: 'https://new.example/mcp'},
      });

      const modSecretsB = JSON.parse(
        (await storageB.documents.read('mod-secrets.json'))!,
      ) as Record<string, Record<string, string>>;

      assert.deepEqual(modSecretsB, {modA: {keep: 'mod-keep-updated'}});

      const viewB = JSON.parse(
        (await storageB.documents.read('view-state.json'))!,
      ) as Record<string, unknown>;

      assert.deepEqual(viewB, {tab: 'settings'});

      const followsB = JSON.parse(
        (await storageB.documents.read('mcp/follows.json'))!,
      ) as Array<{threadId: string; cursor: string}>;

      assert.equal(followsB.length, 1);
      assert.equal(followsB[0]?.threadId, 't1');
      assert.equal(followsB[0]?.cursor, '2');
    } finally {
      rmSync(devA, {recursive: true, force: true});
      rmSync(serverDir, {recursive: true, force: true});
      rmSync(devB, {recursive: true, force: true});
    }
  });

  it('supports legacy peers without doc-sync-meta and prunes expired tombstones', () => {
    const merged = mergeSettingsJson(
      JSON.stringify({smallModelId: 'm1', theme: 'midnight'}),
      JSON.stringify({smallModelId: null, theme: 'n8n'}),
      true,
    );

    assert.ok(merged);
    const parsed = JSON.parse(merged) as Record<string, unknown>;
    assert.equal(parsed.smallModelId, null);
    assert.equal(parsed.theme, 'n8n');

    const now = 1_800_000_000_000;
    const oldMeta = parseDocSyncMeta(
      JSON.stringify({
        version: 1,
        docs: {
          'bots.json': {
            deletedAt: {
              'bots.old': now - DOC_TOMBSTONE_MAX_AGE_MS - 1000,
              'bots.recent': now - 1000,
            },
          },
        },
      }),
    );

    const {merged: pruned} = mergeDocSyncMeta(
      oldMeta,
      {version: 1, docs: {}},
      now,
    );

    assert.equal(pruned.docs['bots.json']?.deletedAt?.['bots.old'], undefined);
    assert.equal(
      pruned.docs['bots.json']?.deletedAt?.['bots.recent'],
      now - 1000,
    );
  });

  it('upgraded peer unrelated edit does not clobber newer timestamped field or collection item', () => {
    // Device A changed theme at t=200. Device B (upgraded) edited only policy at t=300 and still carries old theme without a timestamp.
    const mergedSettings = mergeSettingsJson(
      JSON.stringify({theme: 'ember', policy: 'ask'}),
      JSON.stringify({theme: 'n8n', policy: 'auto'}),
      true,
      {
        existing: {updatedAt: {theme: 200}},
        incoming: {updatedAt: {policy: 300}},
        incomingTracked: true,
      },
    );

    assert.ok(mergedSettings);
    const parsedSettings = JSON.parse(mergedSettings) as Record<
      string,
      unknown
    >;

    assert.equal(parsedSettings.theme, 'ember');
    assert.equal(parsedSettings.policy, 'auto');

    // Same for collection items: an upgraded peer touching bot-2 must not overwrite bot-1's newer timestamped edit.
    const mergedBots = mergeCollectionDocJson(
      'bots.json',
      JSON.stringify({
        bots: [
          {id: 'b1', name: 'New Name'},
          {id: 'b2', name: 'Old B2'},
        ],
      }),
      JSON.stringify({
        bots: [
          {id: 'b1', name: 'Stale Name'},
          {id: 'b2', name: 'Updated B2'},
        ],
      }),
      true,
      {
        existing: {updatedAt: {'bots.b1': 200}},
        incoming: {updatedAt: {'bots.b2': 300}},
        incomingTracked: true,
      },
    );

    assert.ok(mergedBots);
    const parsedBots = JSON.parse(mergedBots) as {
      bots: Array<{id: string; name: string}>;
    };

    assert.equal(parsedBots.bots.find(b => b.id === 'b1')?.name, 'New Name');
    assert.equal(parsedBots.bots.find(b => b.id === 'b2')?.name, 'Updated B2');
  });

  it('importing clean docs does not leak skipped doc timestamps into a subsequent dirty-doc pass', async () => {
    const dir = tempDir('doc-sync-pass-');

    try {
      const storage = fileStorage(dir);
      await storage.documents.write(
        'settings.json',
        JSON.stringify({theme: 'n8n', policy: 'ask'}),
      );

      // Local device has an unsent policy edit (t=100), theme was never edited locally.
      await storage.documents.write(
        'settings.json',
        JSON.stringify({theme: 'n8n', policy: 'auto'}),
      );

      const remoteDocMeta = JSON.stringify({
        version: 1,
        docs: {
          'settings.json': {updatedAt: {theme: 9_999_999_999_999}},
          'bots.json': {updatedAt: {'bots.b1': 9_999_999_999_999}},
        },
      });

      // Pass 1: only bots.json is imported (settings.json is skipped because it is dirty).
      await importSyncMeta(
        storage,
        {
          version: 1,
          collections: {},
          documents: {
            'bots.json': JSON.stringify({bots: [{id: 'b1', name: 'Bot 1'}]}),
            [DOC_SYNC_META]: remoteDocMeta,
          },
          logs: {},
        },
        'merge',
        plainCipher,
        {preferIncoming: true},
      );

      // Local doc-sync-meta must NOT have absorbed settings.json's remote theme timestamp yet.
      const midMeta = parseDocSyncMeta(
        await storage.documents.read(DOC_SYNC_META),
      );

      assert.equal(midMeta.docs['settings.json']?.updatedAt?.theme, undefined);

      // Pass 2: settings.json is merged with preferIncoming: false; remote's newer theme timestamp must win!
      const dirtyResult = await importSyncMeta(
        storage,
        {
          version: 1,
          collections: {},
          documents: {
            'settings.json': JSON.stringify({theme: 'ember', policy: 'ask'}),
            [DOC_SYNC_META]: remoteDocMeta,
          },
          logs: {},
        },
        'merge',
        plainCipher,
        {preferIncoming: false},
      );

      assert.equal(dirtyResult.documents, 1);
      const finalSettings = JSON.parse(
        (await storage.documents.read('settings.json'))!,
      ) as Record<string, unknown>;

      assert.equal(finalSettings.theme, 'ember');
      assert.equal(finalSettings.policy, 'auto');
    } finally {
      rmSync(dir, {recursive: true, force: true});
    }
  });

  it('concurrent importSyncMeta calls preserve deletion tombstones across different documents', async () => {
    const dir = tempDir('doc-sync-concurrent-');

    try {
      const storage = fileStorage(dir);
      await storage.documents.write(
        'settings.json',
        JSON.stringify({
          credentials: [{id: 'c1', provider: 'openai', label: 'OpenAI'}],
        }),
      );

      await storage.documents.write(
        'bots.json',
        JSON.stringify({bots: [{id: 'b1', name: 'Bot 1'}]}),
      );

      const t = Date.now() + 10_000;

      // Two concurrent uploads to different documents: one deletes credential c1, the other deletes bot b1.
      await Promise.all([
        importSyncMeta(
          storage,
          {
            version: 1,
            collections: {},
            documents: {
              'settings.json': JSON.stringify({credentials: []}),
              [DOC_SYNC_META]: JSON.stringify({
                version: 1,
                docs: {'settings.json': {deletedAt: {'credentials.c1': t}}},
              }),
            },
            logs: {},
          },
          'merge',
          plainCipher,
          {preferIncoming: true},
        ),
        importSyncMeta(
          storage,
          {
            version: 1,
            collections: {},
            documents: {
              'bots.json': JSON.stringify({bots: []}),
              [DOC_SYNC_META]: JSON.stringify({
                version: 1,
                docs: {'bots.json': {deletedAt: {'bots.b1': t}}},
              }),
            },
            logs: {},
          },
          'merge',
          plainCipher,
          {preferIncoming: true},
        ),
      ]);

      const finalMeta = parseDocSyncMeta(
        await storage.documents.read(DOC_SYNC_META),
      );

      assert.equal(
        finalMeta.docs['settings.json']?.deletedAt?.['credentials.c1'],
        t,
      );

      assert.equal(finalMeta.docs['bots.json']?.deletedAt?.['bots.b1'], t);
    } finally {
      rmSync(dir, {recursive: true, force: true});
    }
  });
});

import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {describe, it} from 'node:test';
import {gunzipSync} from 'node:zlib';

import {previewHandler} from '../src/canvas/preview';
import {
  deduplicatePreviewDir,
  PREVIEW_ASSETS_DIR,
  PREVIEW_MANIFEST_NAME,
  previewHasFile,
  readPreviewFileBytes,
} from '../src/canvas/preview-cas';
import {standalonePage} from '../src/canvas/save-page';
import type {BlobStore} from '../src/data/blob-store';
import {isLegacyThreadBlobKey} from '../src/data/blob-sync';
import {openStorage} from '../src/data/pg/open-storage';
import {
  buildSyncManifest,
  diffSyncManifests,
  importSyncMeta,
  importSyncThreadBatch,
  isSafeSyncBlobKey,
} from '../src/data/sync';
import {sharePostgresForFile} from './shared-postgres';

sharePostgresForFile();

function tempDir(prefix: string): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

describe('cloud sync fast path', () => {
  it('excludes legacy threads/*.json and threads/*.journal.jsonl from sync blobs while keeping attachments and preview-assets', () => {
    assert.equal(isLegacyThreadBlobKey('threads/abc-123.json'), true);
    assert.equal(isLegacyThreadBlobKey('threads/abc-123.journal.jsonl'), true);
    assert.equal(isSafeSyncBlobKey('threads/abc-123.json'), false);
    assert.equal(isSafeSyncBlobKey('threads/abc-123.journal.jsonl'), false);

    assert.equal(
      isLegacyThreadBlobKey('threads/abc-123/attachments/img.png'),
      false,
    );

    assert.equal(
      isSafeSyncBlobKey('threads/abc-123/attachments/img.png'),
      true,
    );

    assert.equal(
      isSafeSyncBlobKey('threads/abc-123/previews/k1/manifest.json'),
      true,
    );

    assert.equal(isSafeSyncBlobKey('preview-assets/deadbeef.gz'), true);
  });

  it('bulk-imports threads via PgThreadLog.writeBatch and preserves messages and events', async () => {
    const dir = tempDir('loop-sync-batch-');

    try {
      // Write a legacy thread JSON file that must be ignored by buildSyncManifest.
      mkdirSync(join(dir, 'threads'), {recursive: true});
      writeFileSync(join(dir, 'threads', 'legacy-1.json'), '{"legacy":true}');
      writeFileSync(
        join(dir, 'threads', 'legacy-1.journal.jsonl'),
        '{"event":1}\n',
      );

      mkdirSync(join(dir, 'threads', 't1', 'attachments'), {recursive: true});
      writeFileSync(
        join(dir, 'threads', 't1', 'attachments', 'note.txt'),
        'hello',
      );

      const opened = await openStorage(dir, true);

      try {
        assert.equal(typeof opened.storage.threadLog.writeBatch, 'function');

        const imported = await importSyncThreadBatch(opened.storage, {
          version: 1,
          mode: 'merge',
          threads: {
            t1: {
              history: [
                {
                  role: 'user',
                  content: 'hello one',
                } as never,
                {
                  role: 'assistant',
                  content: [{type: 'text', text: 'hi back'}],
                } as never,
              ],
              events: [
                {
                  type: 'turn_start',
                  turn: 1,
                } as never,
              ],
            },
            t2: {
              history: [
                {
                  role: 'user',
                  content:
                    'second thread with "quotes", \\backslashes\\, {braces}, NULL,\nnewlines & 🚀',
                } as never,
              ],
              events: [],
            },
          },
        });

        assert.equal(imported.written, 2);

        const t1 = await opened.storage.threadLog.read('t1');
        const t2 = await opened.storage.threadLog.read('t2');
        assert.equal(t1.history.length, 2);
        assert.equal(t1.events.length, 1);
        assert.equal(t2.history.length, 1);
        assert.equal(
          (t2.history[0] as {content?: string}).content,
          'second thread with "quotes", \\backslashes\\, {braces}, NULL,\nnewlines & 🚀',
        );

        assert.equal(t2.events.length, 0);

        const manifest = await buildSyncManifest(opened.storage, {
          dataDir: dir,
        });

        assert.ok(manifest.threads['t1']);
        assert.ok(manifest.threads['t2']);
        assert.equal(manifest.blobs['threads/legacy-1.json'], undefined);
        assert.equal(
          manifest.blobs['threads/legacy-1.journal.jsonl'],
          undefined,
        );

        assert.ok(manifest.blobs['threads/t1/attachments/note.txt']);
      } finally {
        await opened.storage.close?.();
      }
    } finally {
      rmSync(dir, {recursive: true, force: true});
    }
  });

  it('merges local settings.json and auth.json into pre-existing partial cloud documents in merge mode', async () => {
    const dir = tempDir('loop-sync-meta-merge-');

    try {
      const opened = await openStorage(dir, true);
      const cipher = {
        encrypt: (s: string) => `enc:${s}`,
      };

      try {
        // Seed cloud target with pre-existing auth.json (only daytona.gitToken + one existing cred)
        // and an empty/partial settings.json (as created by updateSettings({gitToken})).
        await opened.storage.documents.write(
          'auth.json',
          JSON.stringify({
            credentials: {
              existingCred: 'enc:keep-existing-key',
              emptyCred: '',
            },
            daytona: {
              gitToken: 'enc:cloud-gh-token',
            },
            mcpSecrets: {
              EXISTING_SECRET: 'enc:keep-secret',
            },
          }),
        );

        await opened.storage.documents.write(
          'settings.json',
          JSON.stringify({
            version: 5,
            policy: 'auto',
            credentials: [
              {
                id: 'existingCred',
                name: 'Cloud Anthropic',
                providerId: 'anthropic',
                adapter: 'anthropic',
              },
            ],
            models: [],
            defaultModelId: null,
            smallModelId: 'cloud-small',
          }),
        );

        const res = await importSyncMeta(
          opened.storage,
          {
            version: 1,
            collections: {},
            documents: {
              'auth.json': JSON.stringify({
                credentials: {
                  existingCred: 'local-should-not-overwrite',
                  emptyCred: 'local-fills-empty',
                  localAnthropic: 'sk-ant-local',
                },
                daytona: {
                  gitToken: 'local-gh-token-ignored',
                  apiKey: 'local-daytona-key',
                },
                mcpSecrets: {
                  EXISTING_SECRET: 'local-ignored',
                  LINEAR_KEY: 'lin-secret',
                },
                mcpAuth: {
                  linear: '{"access_token":"tok"}',
                },
              }),
              'settings.json': JSON.stringify({
                version: 5,
                policy: 'prompt',
                credentials: [
                  {
                    id: 'existingCred',
                    name: 'Local Duplicate',
                    providerId: 'anthropic',
                    adapter: 'anthropic',
                  },
                  {
                    id: 'localAnthropic',
                    name: 'Anthropic',
                    providerId: 'anthropic',
                    adapter: 'anthropic',
                  },
                ],
                models: [
                  {
                    id: 'claude-sonnet',
                    name: 'Claude Sonnet',
                    providerId: 'anthropic',
                    credentialId: 'localAnthropic',
                  },
                ],
                defaultModelId: 'claude-sonnet',
                smallModelId: 'local-small-ignored',
                subagentModelId: 'claude-sonnet',
                observerModelId: 'claude-sonnet',
              }),
            },
            logs: {},
          },
          'merge',
          cipher,
        );

        assert.equal(res.documents, 2);

        const mergedAuth = JSON.parse(
          (await opened.storage.documents.read('auth.json')) ?? '{}',
        );

        assert.deepEqual(mergedAuth, {
          credentials: {
            existingCred: 'enc:keep-existing-key',
            emptyCred: 'enc:local-fills-empty',
            localAnthropic: 'enc:sk-ant-local',
          },
          daytona: {
            gitToken: 'enc:cloud-gh-token',
            apiKey: 'enc:local-daytona-key',
          },
          mcpSecrets: {
            EXISTING_SECRET: 'enc:keep-secret',
            LINEAR_KEY: 'enc:lin-secret',
          },
          mcpAuth: {
            linear: 'enc:{"access_token":"tok"}',
          },
        });

        const mergedSettings = JSON.parse(
          (await opened.storage.documents.read('settings.json')) ?? '{}',
        );

        assert.equal(mergedSettings.policy, 'auto');
        assert.equal(mergedSettings.credentials.length, 2);
        assert.equal(mergedSettings.credentials[0].name, 'Cloud Anthropic');
        assert.equal(mergedSettings.credentials[1].id, 'localAnthropic');
        assert.equal(mergedSettings.models.length, 1);
        assert.equal(mergedSettings.models[0].id, 'claude-sonnet');
        assert.equal(mergedSettings.defaultModelId, 'claude-sonnet');
        assert.equal(mergedSettings.smallModelId, 'cloud-small');
        assert.equal(mergedSettings.subagentModelId, 'claude-sonnet');
        assert.equal(mergedSettings.observerModelId, 'claude-sonnet');
      } finally {
        await opened.storage.close?.();
      }
    } finally {
      rmSync(dir, {recursive: true, force: true});
    }
  });

  it('PgThreadLog.manifestSummary returns batched (id, version, events), includes 0-event threads, and skips journal-only threads', async () => {
    const dir = tempDir('loop-manifest-summary-');

    try {
      const opened = await openStorage(dir, true);

      try {
        assert.equal(
          typeof opened.storage.threadLog.manifestSummary,
          'function',
        );

        await opened.storage.threadLog.write('t-events', {
          history: [{role: 'user', content: 'hi'} as never],
          events: [
            {type: 'turn_start', turn: 1} as never,
            {type: 'turn_end', turn: 1} as never,
            {type: 'turn_start', turn: 2} as never,
          ],
        });

        await opened.storage.threadLog.write('t-empty', {
          history: [{role: 'user', content: 'no events'} as never],
          events: [],
        });

        // Journal-only thread has version === 0 and must be excluded.
        await opened.storage.threadLog.appendJournal('t-journal-only', {
          type: 'user',
          text: 'in progress',
        } as never);

        const manifestSummary = opened.storage.threadLog.manifestSummary;
        assert.ok(manifestSummary, 'PgThreadLog should expose manifestSummary');

        const summary = await manifestSummary.call(opened.storage.threadLog);
        assert.equal(summary.length, 2);

        const byId = new Map(summary.map(s => [s.id, s]));
        assert.equal(byId.get('t-events')?.events, 3);
        assert.ok((byId.get('t-events')?.version ?? 0) > 0);
        assert.equal(byId.get('t-empty')?.events, 0);
        assert.ok((byId.get('t-empty')?.version ?? 0) > 0);
        assert.equal(byId.get('t-journal-only'), undefined);

        const manifest = await buildSyncManifest(opened.storage);
        assert.equal(manifest.threads['t-events']?.events, 3);
        assert.equal(manifest.threads['t-empty']?.events, 0);
        assert.equal(manifest.threads['t-journal-only'], undefined);
      } finally {
        await opened.storage.close?.();
      }
    } finally {
      rmSync(dir, {recursive: true, force: true});
    }
  });

  it('buildSyncManifest uses BlobStore.listMeta without downloading objects, falls back when digest is missing, and diffs via md5 or sha256', async () => {
    const dir = tempDir('loop-manifest-blobs-');

    try {
      mkdirSync(join(dir, 'threads', 't1'), {recursive: true});
      writeFileSync(join(dir, 'threads', 't1', 'same.txt'), 'identical-bytes');
      writeFileSync(join(dir, 'threads', 't1', 'changed.txt'), 'local-version');
      writeFileSync(join(dir, 'threads', 't1', 'nodigest.txt'), 'fallback-ok');

      const opened = await openStorage(dir, true);

      try {
        const localManifest = await buildSyncManifest(opened.storage, {
          dataDir: dir,
        });

        assert.ok(localManifest.blobs['threads/t1/same.txt']?.sha256);
        assert.ok(localManifest.blobs['threads/t1/same.txt']?.md5);

        const getCalls: string[] = [];
        const remoteBlobs: BlobStore = {
          async get(key) {
            getCalls.push(key);

            if (key === 'threads/t1/nodigest.txt') {
              return Buffer.from('fallback-ok');
            }

            return undefined;
          },
          put: async () => {},
          delete: async () => {},
          list: async () => [],
          deletePrefix: async () => {},
          async listMeta(prefix) {
            if (prefix !== 'threads/') return [];

            return [
              {
                key: 'threads/t1/same.txt',
                size: Buffer.byteLength('identical-bytes'),
                md5: createHash('md5').update('identical-bytes').digest('hex'),
              },
              {
                key: 'threads/t1/changed.txt',
                size: Buffer.byteLength('cloud-version'),
                md5: createHash('md5').update('cloud-version').digest('hex'),
              },
              {
                // Simulates a rare object without md5/sha256 (e.g. composite GCS object): must fall back to get().
                key: 'threads/t1/nodigest.txt',
                size: Buffer.byteLength('fallback-ok'),
              },
              {
                key: 'threads/legacy.json',
                size: 10,
                md5: createHash('md5').update('0123456789').digest('hex'),
              },
            ];
          },
        };

        const remoteManifest = await buildSyncManifest(opened.storage, {
          blobs: remoteBlobs,
        });

        // Only the digest-less object triggered a download; normal MD5 objects triggered zero get() calls.
        assert.deepEqual(getCalls, ['threads/t1/nodigest.txt']);
        assert.equal(remoteManifest.blobs['threads/legacy.json'], undefined);

        // New desktop ({sha256, md5}) vs new GCS server ({md5}): unchanged blobs are skipped.
        const diff = diffSyncManifests(localManifest, remoteManifest, 'merge');
        assert.deepEqual(diff.blobKeys, ['threads/t1/changed.txt']);
        assert.equal(diff.alreadySyncedBlobs, 2);

        // New desktop ({sha256, md5}) vs old server ({sha256} only): matches on sha256.
        const oldServerManifest = {
          version: 1 as const,
          threads: {},
          recordCounts: {},
          blobs: {
            'threads/t1/same.txt': {
              size: Buffer.byteLength('identical-bytes'),
              sha256: createHash('sha256')
                .update('identical-bytes')
                .digest('hex'),
            },
          },
        };

        const oldServerDiff = diffSyncManifests(
          localManifest,
          oldServerManifest,
          'merge',
        );

        assert.equal(oldServerDiff.alreadySyncedBlobs, 1);
        assert.ok(!oldServerDiff.blobKeys.includes('threads/t1/same.txt'));
      } finally {
        await opened.storage.close?.();
      }
    } finally {
      rmSync(dir, {recursive: true, force: true});
    }
  });
});

describe('content-addressed previews', () => {
  it('deduplicates identical assets across previews, serves gzip + immutable cache + 304, and exports standalone HTML', async () => {
    const dataDir = tempDir('loop-cas-preview-');
    const threadId = '11111111-1111-4111-8111-111111111111';
    const preview1 = join(
      dataDir,
      'threads',
      threadId,
      'previews',
      '0123456789abcdef',
    );

    const preview2 = join(
      dataDir,
      'threads',
      threadId,
      'previews',
      'fedcba9876543210',
    );

    try {
      for (const p of [preview1, preview2]) {
        mkdirSync(join(p, 'assets'), {recursive: true});
        writeFileSync(
          join(p, 'index.html'),
          '<!doctype html><html><head><link rel="stylesheet" href="./assets/app.css"></head><body><h1>Hi</h1><script type="module" src="./assets/app.js"></script></body></html>',
        );

        writeFileSync(
          join(p, 'assets', 'app.css'),
          'body { color: #111; font-size: 16px; }',
        );

        writeFileSync(
          join(p, 'assets', 'app.js'),
          'console.log("shared-bundle");',
        );
      }

      const m1 = await deduplicatePreviewDir(preview1, dataDir);
      const m2 = await deduplicatePreviewDir(preview2, dataDir);

      // Original raw files removed, replaced by tiny manifest.json.
      assert.equal(existsSync(join(preview1, PREVIEW_MANIFEST_NAME)), true);
      assert.equal(existsSync(join(preview1, 'assets', 'app.js')), false);
      assert.equal(previewHasFile(preview1, 'index.html'), true);
      assert.equal(previewHasFile(preview1, 'assets/app.js'), true);
      assert.equal(previewHasFile(preview1, 'missing.js'), false);

      // Identical files share the exact same SHA-256 hash in preview-assets/.
      assert.equal(
        m1.files['assets/app.js']!.sha256,
        m2.files['assets/app.js']!.sha256,
      );

      assert.equal(
        existsSync(
          join(
            dataDir,
            PREVIEW_ASSETS_DIR,
            `${m1.files['assets/app.js']!.sha256}.gz`,
          ),
        ),
        true,
      );

      // Serves HTML with no-store and JS with immutable cache + gzip + 304 ETag.
      const handler = previewHandler(id => join(dataDir, 'threads', id));
      const host = `${threadId}.0123456789abcdef`;

      const htmlRes = await handler(
        new Request(`http://localhost/_preview/${host}/index.html`),
      );

      assert.equal(htmlRes.status, 200);
      assert.equal(htmlRes.headers.get('cache-control'), 'no-store');
      assert.ok((await htmlRes.text()).includes('<h1>Hi</h1>'));

      const jsRes = await handler(
        new Request(`http://localhost/_preview/${host}/assets/app.js`, {
          headers: {'accept-encoding': 'gzip, br'},
        }),
      );

      assert.equal(jsRes.status, 200);
      assert.equal(jsRes.headers.get('content-encoding'), 'gzip');
      assert.equal(
        jsRes.headers.get('cache-control'),
        'public, max-age=31536000, immutable',
      );

      const etag = jsRes.headers.get('etag');
      assert.ok(etag);
      const jsText = gunzipSync(
        Buffer.from(await jsRes.arrayBuffer()),
      ).toString('utf8');

      assert.equal(jsText, 'console.log("shared-bundle");');

      const notModified = await handler(
        new Request(`http://localhost/_preview/${host}/assets/app.js`, {
          headers: {'if-none-match': etag},
        }),
      );

      assert.equal(notModified.status, 304);

      // readPreviewFileBytes + standalonePage work transparently on CAS previews.
      const rawCss = await readPreviewFileBytes(preview1, 'assets/app.css');
      assert.equal(
        rawCss?.toString('utf8'),
        'body { color: #111; font-size: 16px; }',
      );

      const exported = await standalonePage(preview1, 'index.html');
      assert.ok(exported.includes('color: #111'));
      assert.ok(exported.includes('shared-bundle'));
    } finally {
      rmSync(dataDir, {recursive: true, force: true});
    }
  });

  it('merges featureFlags per key (keeping cloud: true) and unwraps plain: prefixes on auth.json', async () => {
    const dir = tempDir('loop-sync-flags-');

    try {
      const opened = await openStorage(dir, true);

      try {
        await opened.storage.documents.write(
          'settings.json',
          JSON.stringify({
            featureFlags: {cloud: false, server: true},
          }),
        );

        await importSyncMeta(
          opened.storage,
          {
            version: 1,
            collections: {},
            documents: {
              'settings.json': JSON.stringify({
                featureFlags: {cloud: true, experimentalX: true},
              }),
              'auth.json': JSON.stringify({
                credentials: {openai: 'plain:sk-test-123'},
                daytona: {gitToken: 'plain:plain:ghp_token_456'},
              }),
            },
            logs: {},
          },
          'merge',
          {
            encrypt: v => `enc:${v}`,
          },
        );

        const settings = JSON.parse(
          (await opened.storage.documents.read('settings.json')) ?? '{}',
        ) as {featureFlags?: Record<string, boolean>};

        assert.equal(settings.featureFlags?.cloud, true);
        assert.equal(settings.featureFlags?.server, true);
        assert.equal(settings.featureFlags?.experimentalX, true);

        const auth = JSON.parse(
          (await opened.storage.documents.read('auth.json')) ?? '{}',
        ) as {
          credentials?: Record<string, string>;
          daytona?: {gitToken?: string};
        };

        assert.equal(auth.credentials?.openai, 'enc:sk-test-123');
        assert.equal(auth.daytona?.gitToken, 'enc:ghp_token_456');
      } finally {
        await opened.storage.close();
      }
    } finally {
      rmSync(dir, {recursive: true, force: true});
    }
  });
});

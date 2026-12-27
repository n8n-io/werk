import assert from 'node:assert/strict';
import {mkdir, mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {describe, it} from 'node:test';

import {memoryStorage} from '../src/data/memory-storage.ts';
import {
  exportStorageSnapshot,
  importStorageSnapshot,
} from '../src/data/snapshot.ts';
import {exportSyncMeta, importSyncMeta} from '../src/data/sync.ts';
import type {SecretCipher} from '../src/env.ts';
import {sandboxMounts} from '../src/sources.ts';

function prefixCipher(prefix: string): SecretCipher {
  return {
    encrypt(plain: string) {
      return `${prefix}:${plain}`;
    },
    decrypt(cipher: string) {
      return cipher.startsWith(`${prefix}:`)
        ? cipher.slice(prefix.length + 1)
        : undefined;
    },
  };
}

describe('storage snapshot export/import', () => {
  it('round-trips records, documents, logs, and threads while re-encrypting auth.json and excluding selection', async () => {
    const local = memoryStorage();
    const localCipher = prefixCipher('local');
    const cloudCipher = prefixCipher('cloud');

    const project = {
      id: 'proj-1',
      name: 'Alpha',
      dirs: ['/tmp/alpha'],
      createdAt: 100,
    };

    const thread = {
      id: 'thread-1',
      workspaceId: 'proj-1',
      title: 'Hello',
      createdAt: 101,
      updatedAt: 102,
      worktreeId: null,
      placement: 'local',
    };

    await local.workspace.write({
      workspaces: {put: [project], delete: []},
      threads: {put: [thread], delete: []},
      selection: {
        put: [
          {
            id: 'active',
            activeThreadId: 'thread-1',
            activeWorkspaceId: 'proj-1',
          },
        ],
        delete: [],
      },
    });

    await local.documents.write(
      'auth.json',
      JSON.stringify({
        credentials: {anthropic: localCipher.encrypt('sk-secret-123')},
        daytona: {gitToken: localCipher.encrypt('ghp-token-456')},
      }),
    );

    await local.documents.write(
      'settings.json',
      JSON.stringify({defaultPlacement: 'cloud', machineSize: 'large'}),
    );

    await local.logs.append('usage/2026-11.jsonl', [{cost: 1}]);
    await local.threadLog.write('thread-1', {events: [], history: []});

    const snapshot = await exportStorageSnapshot(local, localCipher);
    assert.equal(snapshot.version, 1);
    assert.ok(
      !snapshot.collections.selection,
      'selection must not be exported',
    );

    // Verify auth.json in snapshot is decrypted (plain) so another host can re-encrypt with its own cipher.
    assert.match(snapshot.documents['auth.json']!, /sk-secret-123/);
    assert.ok(!snapshot.documents['auth.json']!.includes('local:'));

    // Import into a cloud account that already has another project & thread (merge mode).
    const cloud = memoryStorage();
    await cloud.workspace.write({
      workspaces: {
        put: [{id: 'proj-existing', name: 'Existing', dirs: [], createdAt: 50}],
        delete: [],
      },
    });

    await importStorageSnapshot(cloud, snapshot, 'merge', cloudCipher);

    const cloudProjects = await cloud.workspace.load('workspaces');
    assert.equal(cloudProjects.length, 2);

    const cloudAuth = JSON.parse((await cloud.documents.read('auth.json'))!);
    assert.equal(cloudAuth.credentials.anthropic, 'cloud:sk-secret-123');
    assert.equal(cloudAuth.daytona.gitToken, 'cloud:ghp-token-456');

    assert.deepEqual(await cloud.threadLog.read('thread-1'), {
      events: [],
      history: [],
    });

    assert.deepEqual(await cloud.logs.read('usage/2026-11.jsonl'), [{cost: 1}]);

    // Copy back down in replace mode (sign-out): replaces local data cleanly.
    const downloaded = await exportStorageSnapshot(cloud, cloudCipher);
    const signedOutLocal = memoryStorage();
    await signedOutLocal.workspace.write({
      workspaces: {
        put: [{id: 'stale', name: 'Stale', dirs: [], createdAt: 1}],
        delete: [],
      },
    });

    await importStorageSnapshot(
      signedOutLocal,
      downloaded,
      'replace',
      localCipher,
    );

    const finalProjects = await signedOutLocal.workspace.load('workspaces');
    assert.deepEqual(finalProjects.map(r => (r as {id: string}).id).sort(), [
      'proj-1',
      'proj-existing',
    ]);

    const finalAuth = JSON.parse(
      (await signedOutLocal.documents.read('auth.json'))!,
    );

    assert.equal(finalAuth.credentials.anthropic, 'local:sk-secret-123');
  });

  it('merges newer local edits on re-sign-in and round-trips dataDir blobs', async () => {
    const localDir = await mkdtemp(join(tmpdir(), 'loop-snap-local-'));
    const cloudDir = await mkdtemp(join(tmpdir(), 'loop-snap-cloud-'));
    const backDir = await mkdtemp(join(tmpdir(), 'loop-snap-back-'));

    try {
      // Seed a thread attachment and custom theme on local disk.
      await mkdir(join(localDir, 'threads', 'thread-1', 'attachments'), {
        recursive: true,
      });

      await mkdir(join(localDir, 'themes'), {recursive: true});
      await writeFile(
        join(localDir, 'threads', 'thread-1', 'attachments', 'note.txt'),
        'hello from local',
      );

      await writeFile(join(localDir, 'themes', 'warm.json'), '{"bg":"#fff"}');

      const local = memoryStorage();
      const cloud = memoryStorage();

      // Cloud has an older version of thread-1 (1 event, updatedAt 100) and a newer version of thread-2 (updatedAt 300).
      await cloud.workspace.write({
        threads: {
          put: [
            {
              id: 'thread-1',
              workspaceId: 'p1',
              title: 'Old title',
              createdAt: 10,
              updatedAt: 100,
              worktreeId: null,
              placement: 'cloud',
            },
            {
              id: 'thread-2',
              workspaceId: 'p1',
              title: 'Cloud newer',
              createdAt: 10,
              updatedAt: 300,
              worktreeId: null,
              placement: 'cloud',
            },
          ],
          delete: [],
        },
      });

      await cloud.threadLog.write('thread-1', {
        events: [{type: 'text', text: 'turn 1'} as never],
        history: [],
      });

      await cloud.threadLog.write('thread-2', {
        events: [
          {type: 'text', text: 'a'} as never,
          {type: 'text', text: 'b'} as never,
        ],
        history: [],
      });

      // User signed out, edited thread-1 locally (2 events, updatedAt 200), left thread-2 older (updatedAt 150).
      await local.workspace.write({
        threads: {
          put: [
            {
              id: 'thread-1',
              workspaceId: 'p1',
              title: 'Updated locally',
              createdAt: 10,
              updatedAt: 200,
              worktreeId: null,
              placement: 'local',
            },
            {
              id: 'thread-2',
              workspaceId: 'p1',
              title: 'Stale local',
              createdAt: 10,
              updatedAt: 150,
              worktreeId: null,
              placement: 'local',
            },
          ],
          delete: [],
        },
      });

      await local.threadLog.write('thread-1', {
        events: [
          {type: 'text', text: 'turn 1'} as never,
          {type: 'text', text: 'turn 2 local'} as never,
        ],
        history: [],
      });

      await local.threadLog.write('thread-2', {
        events: [{type: 'text', text: 'a'} as never],
        history: [],
      });

      const uploaded = await exportStorageSnapshot(local, undefined, localDir);
      assert.ok(uploaded.blobs?.['threads/thread-1/attachments/note.txt']);
      assert.ok(uploaded.blobs?.['themes/warm.json']);

      const counts = await importStorageSnapshot(
        cloud,
        uploaded,
        'merge',
        undefined,
        cloudDir,
      );

      assert.equal(counts.blobs, 2);

      // thread-1 updated to newer local title & 2 events; thread-2 kept newer cloud title & 2 events.
      const mergedThreads = (await cloud.workspace.load('threads')) as {
        id: string;
        title: string;
      }[];

      assert.equal(
        mergedThreads.find(t => t.id === 'thread-1')?.title,
        'Updated locally',
      );

      assert.equal(
        mergedThreads.find(t => t.id === 'thread-2')?.title,
        'Cloud newer',
      );

      assert.equal((await cloud.threadLog.read('thread-1')).events.length, 2);
      assert.equal((await cloud.threadLog.read('thread-2')).events.length, 2);

      // Sign back out: export from cloud + cloudDir and replace into backDir.
      const downloaded = await exportStorageSnapshot(
        cloud,
        undefined,
        cloudDir,
      );

      const back = memoryStorage();
      await importStorageSnapshot(
        back,
        downloaded,
        'replace',
        undefined,
        backDir,
      );

      assert.equal(
        await readFile(
          join(backDir, 'threads', 'thread-1', 'attachments', 'note.txt'),
          'utf8',
        ),
        'hello from local',
      );

      assert.equal(
        await readFile(join(backDir, 'themes', 'warm.json'), 'utf8'),
        '{"bg":"#fff"}',
      );
    } finally {
      await rm(localDir, {recursive: true, force: true});
      await rm(cloudDir, {recursive: true, force: true});
      await rm(backDir, {recursive: true, force: true});
    }
  });

  it('preserves local project paths on replace and merges project repo metadata on merge', async () => {
    const local = memoryStorage();
    const cloud = memoryStorage();

    await local.workspace.write({
      workspaces: {
        put: [
          {
            id: 'p1',
            name: 'App',
            sources: [
              {
                id: 's1',
                kind: 'folder',
                name: 'app',
                path: '/Users/dev/app',
                repo: {
                  remote: 'https://github.com/org/app.git',
                  defaultBranch: 'main',
                },
              },
            ],
            worktrees: [
              {
                id: 'w1',
                placement: 'local',
                repos: [
                  {
                    repoRoot: '/Users/dev/app',
                    path: '/Users/dev/worktrees/w1',
                    branch: 'feat/x',
                  },
                ],
              },
            ],
          },
        ],
        delete: [],
      },
    });

    await cloud.workspace.write({
      workspaces: {
        put: [
          {
            id: 'p1',
            name: 'App',
            sources: [{id: 's1', kind: 'folder', name: 'app', path: ''}],
            worktrees: [
              {
                id: 'w1',
                placement: 'local',
                repos: [{repoRoot: '', path: '', branch: 'feat/x'}],
              },
            ],
            cloud: {state: 'ready', boxId: 'box-1'},
          },
        ],
        delete: [],
      },
    });

    // Re-sign-in merge: local -> cloud adds repo identity while preserving cloud config.
    const localMeta = await exportSyncMeta(local);
    await importSyncMeta(cloud, localMeta, 'merge');

    const cloudProjects = (await cloud.workspace.load('workspaces')) as {
      id: string;
      sources: {id: string; path?: string; repo?: {remote?: string}}[];
      cloud?: {boxId?: string};
    }[];

    assert.equal(
      cloudProjects[0]?.sources[0]?.repo?.remote,
      'https://github.com/org/app.git',
    );

    assert.equal(cloudProjects[0]?.cloud?.boxId, 'box-1');

    // Empty-path folder sources from cloud never resolve to process.cwd() in sandboxMounts.
    assert.deepEqual(
      sandboxMounts([{id: 's1', kind: 'folder', name: 'app', path: ''}]),
      [],
    );

    // Sign-out copy-down replace: cloud (empty paths) -> local preserves Mac's paths.
    const cloudMeta = await exportSyncMeta(cloud);
    await importSyncMeta(local, cloudMeta, 'replace');

    const localProjects = (await local.workspace.load('workspaces')) as {
      id: string;
      sources: {id: string; path?: string}[];
      worktrees?: {id: string; repos: {repoRoot?: string; path?: string}[]}[];
      cloud?: {boxId?: string};
    }[];

    assert.equal(localProjects[0]?.sources[0]?.path, '/Users/dev/app');
    assert.equal(
      localProjects[0]?.worktrees?.[0]?.repos[0]?.path,
      '/Users/dev/worktrees/w1',
    );

    assert.equal(
      localProjects[0]?.worktrees?.[0]?.repos[0]?.repoRoot,
      '/Users/dev/app',
    );

    assert.equal(localProjects[0]?.cloud?.boxId, 'box-1');
  });
});

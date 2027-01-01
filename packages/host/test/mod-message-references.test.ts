import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {mkdirSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {afterEach, test} from 'node:test';

import {
  MAX_MESSAGE_REFERENCES,
  MAX_REFERENCE_DATA_BYTES,
} from '@n8n-werk/protocol';

import {fileStorage} from '../src/data/file-storage.ts';
import {KeyCipher} from '../src/key-cipher.ts';
import {ModManager, type ModManagerDeps} from '../src/mods/mod-manager.ts';
import {ModStore} from '../src/mods/mod-store.ts';
import type {
  ModDeliverMessage,
  ModDraftThreadInput,
} from '../src/mods/types.ts';

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'werk-mod-refs-'));
  tempDirs.push(dir);

  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, {recursive: true, force: true});
  }
});

async function setupMod(permissions: string[], hostSource: string) {
  const dataDir = makeTempDir();
  const storage = fileStorage(dataDir);
  const cipher = new KeyCipher(randomBytes(32));
  const store = await ModStore.open(storage.documents, cipher);

  const delivered: Array<{threadId: string; message: ModDeliverMessage}> = [];
  const drafted: Array<{input: ModDraftThreadInput; modName: string}> = [];

  const modDir = join(dataDir, 'mods', 'cad-mod');
  mkdirSync(modDir, {recursive: true});
  writeFileSync(
    join(modDir, 'mod.json'),
    JSON.stringify({
      id: 'cad-mod',
      name: '3D Build',
      description: 'CAD reference test mod',
      host: 'host.ts',
      permissions,
    }),
  );

  writeFileSync(join(modDir, 'host.ts'), hostSource);

  const deps: ModManagerDeps = {
    userDir: join(dataDir, 'mods'),
    workspaceRoots: () => [],
    changed: () => {},
    allBots: () => [],
    getBot: () => undefined,
    botOfThread: () => undefined,
    deliver: (threadId, message) => {
      delivered.push({threadId, message});

      return 'queued-1';
    },
    draftThread: (input, modName) => {
      drafted.push({input, modName});
    },
    events: () => [],
    running: () => false,
    threadOwner: () => undefined,
    respondApproval: async () => {},
    saveAttachment: async () => ({
      id: 'att-1',
      name: 'photo.png',
      mediaType: 'image/png',
      size: 4,
    }),
    workspaceDirs: () => [],
  };

  const manager = new ModManager(store, deps);
  await manager.start();
  const mod = manager.view().mods.find(m => m.id === 'cad-mod');

  if (mod && mod.status !== 'active') {
    throw new Error(
      'mod status=' + mod.status + ' error=' + (mod.error ?? 'none'),
    );
  }

  return {manager, delivered, drafted};
}

test('ctx.bots.deliver and ctx.threads.draft validate, normalize, and forward structured references', async () => {
  const {manager, delivered, drafted} = await setupMod(
    ['threads.deliver', 'threads.draft'],
    `
    export default {
      onStart(ctx) {
        ctx.rpc.handle('deliverRef', () => {
          ctx.bots.deliver('thread-1', {
            text: '@Werk make it grey',
            references: [
              {
                label: '@radome_lid',
                kind: 'cad-part',
                summary: 'Radome lid shell',
                data: {
                  modelPath: 'cad/drone.glb',
                  partId: 'radome_lid',
                  coordinates: {x: 0, y: 12.5, z: 44},
                  measurementsMm: {width: 142, depth: 142, height: 38},
                },
              },
              {
                id: 'explicit-id',
                label: '@motor_bracket',
                source: 'Custom CAD',
              },
            ],
          });
        });

        ctx.rpc.handle('draftRef', () => {
          return ctx.threads.draft({
            target: 'thread',
            threadId: 'thread-1',
            prompt: '@Werk make it grey',
            references: [
              {
                id: 'part-1',
                label: '@radome_lid',
                kind: 'cad-part',
                data: {partId: 'radome_lid'},
              },
            ],
          });
        });

        ctx.rpc.handle('deliverPlain', () => {
          ctx.bots.deliver('thread-1', {text: 'Backwards compatible plain message'});
        });
      },
    };
    `,
  );

  await manager.callRpc('cad-mod', 'deliverRef', undefined);
  await manager.callRpc('cad-mod', 'draftRef', undefined);
  await manager.callRpc('cad-mod', 'deliverPlain', undefined);

  assert.equal(delivered.length, 2);
  const first = delivered[0]!;
  assert.equal(first.threadId, 'thread-1');
  assert.equal(first.message.text, '@Werk make it grey');
  assert.equal(first.message.references?.length, 2);
  assert.ok(first.message.references![0]!.id);
  assert.equal(first.message.references![0]!.label, '@radome_lid');
  assert.equal(first.message.references![0]!.source, '3D Build');
  assert.deepEqual(first.message.references![0]!.data, {
    modelPath: 'cad/drone.glb',
    partId: 'radome_lid',
    coordinates: {x: 0, y: 12.5, z: 44},
    measurementsMm: {width: 142, depth: 142, height: 38},
  });

  assert.equal(first.message.references![1]!.id, 'explicit-id');
  assert.equal(first.message.references![1]!.source, 'Custom CAD');

  assert.equal(
    delivered[1]!.message.text,
    'Backwards compatible plain message',
  );

  assert.equal(delivered[1]!.message.references, undefined);

  assert.equal(drafted.length, 1);
  assert.equal(drafted[0]!.modName, '3D Build');
  assert.equal(drafted[0]!.input.target, 'thread');
  assert.equal(drafted[0]!.input.threadId, 'thread-1');
  assert.equal(drafted[0]!.input.references?.[0]?.label, '@radome_lid');
  assert.equal(drafted[0]!.input.references?.[0]?.source, '3D Build');
});

test('reference validation rejects invalid labels, duplicate IDs, oversized payloads, and missing permissions', async () => {
  const {manager} = await setupMod(
    ['threads.deliver', 'threads.draft'],
    `
    export default {
      onStart(ctx) {
        ctx.rpc.handle('badLabel', () => {
          ctx.bots.deliver('thread-1', {
            text: 'hi',
            references: [{label: '   '}],
          });
        });
        ctx.rpc.handle('dupId', () => {
          ctx.bots.deliver('thread-1', {
            text: 'hi',
            references: [
              {id: 'same', label: '@a'},
              {id: 'same', label: '@b'},
            ],
          });
        });
        ctx.rpc.handle('tooMany', () => {
          const references = Array.from({length: ${MAX_MESSAGE_REFERENCES + 1}}, (_, i) => ({
            label: '@p' + i,
          }));
          ctx.bots.deliver('thread-1', {text: 'hi', references});
        });
        ctx.rpc.handle('tooBig', () => {
          return ctx.threads.draft({
            prompt: 'hi',
            references: [
              {
                label: '@huge',
                data: {blob: 'a'.repeat(${MAX_REFERENCE_DATA_BYTES + 200})},
              },
            ],
          });
        });
        ctx.rpc.handle('badTarget', () => {
          return ctx.threads.draft({
            target: 'thread',
            prompt: 'hi',
          });
        });
      },
    };
    `,
  );

  await assert.rejects(
    () => manager.callRpc('cad-mod', 'badLabel', undefined),
    /label must be a non-empty string/,
  );

  await assert.rejects(
    () => manager.callRpc('cad-mod', 'dupId', undefined),
    /duplicate reference id/,
  );

  await assert.rejects(
    () => manager.callRpc('cad-mod', 'tooMany', undefined),
    /at most/,
  );

  await assert.rejects(
    () => manager.callRpc('cad-mod', 'tooBig', undefined),
    /byte limit/,
  );

  await assert.rejects(
    () => manager.callRpc('cad-mod', 'badTarget', undefined),
    /threadId is required/,
  );

  // Permission boundaries remain enforced
  const noPerm = await setupMod(
    [],
    `
    export default {
      onStart(ctx) {
        ctx.rpc.handle('tryDeliver', () => {
          ctx.bots.deliver('thread-1', {
            text: 'hi',
            references: [{label: '@radome_lid'}],
          });
        });
        ctx.rpc.handle('tryDraft', () => {
          return ctx.threads.draft({
            prompt: 'hi',
            references: [{label: '@radome_lid'}],
          });
        });
      },
    };
    `,
  );

  await assert.rejects(
    () => noPerm.manager.callRpc('cad-mod', 'tryDeliver', undefined),
    /threads\.deliver/,
  );

  await assert.rejects(
    () => noPerm.manager.callRpc('cad-mod', 'tryDraft', undefined),
    /threads\.draft/,
  );
});

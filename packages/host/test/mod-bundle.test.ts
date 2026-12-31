import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {afterEach, test} from 'node:test';

import {strToU8, zipSync} from 'fflate';

import {fileStorage} from '../src/data/file-storage.ts';
import {modHandlers} from '../src/handlers/mod-handlers.ts';
import {KeyCipher} from '../src/key-cipher.ts';
import {
  packModBundle,
  readModBundle,
  sanitizeBundleFilename,
  validateModRelPath,
} from '../src/mods/mod-bundle.ts';
import {ModManager, type ModManagerDeps} from '../src/mods/mod-manager.ts';
import {ModStore} from '../src/mods/mod-store.ts';
import {testEnv} from './host-env.ts';

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'werk-mod-bundle-test-'));
  tempDirs.push(dir);

  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, {recursive: true, force: true});
  }
});

function writeMod(
  root: string,
  id: string,
  manifest: Record<string, unknown>,
  extraFiles: Record<string, string> = {},
): string {
  const dir = join(root, id);
  mkdirSync(dir, {recursive: true});
  writeFileSync(
    join(dir, 'mod.json'),
    JSON.stringify({id, ...manifest}, null, 2),
  );

  for (const [rel, content] of Object.entries(extraFiles)) {
    const full = join(dir, ...rel.split('/'));
    mkdirSync(join(full, '..'), {recursive: true});
    writeFileSync(full, content);
  }

  return dir;
}

async function createManager(
  extra: Partial<ModManagerDeps> = {},
  workspaceDir?: string,
) {
  const dataDir = makeTempDir();
  const userDir = join(dataDir, 'mods');
  mkdirSync(userDir, {recursive: true});

  const storage = fileStorage(dataDir);
  const cipher = new KeyCipher(randomBytes(32));
  const store = await ModStore.open(storage.documents, cipher);

  const deps: ModManagerDeps = {
    userDir,
    workspaceRoots: () =>
      workspaceDir
        ? [
            {
              workspaceId: 'ws-1',
              workspaceName: 'rokura',
              dir: workspaceDir,
            },
          ]
        : [],
    changed: () => {},
    allBots: () => [],
    getBot: () => undefined,
    botOfThread: () => undefined,
    deliver: () => null,
    events: () => [],
    running: () => false,
    threadOwner: () => undefined,
    respondApproval: async () => {},
    saveAttachment: async () => {
      throw new Error('not used');
    },
    workspaceDirs: () => [],
    draftThread: () => {},
    ...extra,
  };

  const manager = new ModManager(store, deps);

  return {dataDir, userDir, store, manager};
}

test('validateModRelPath rejects traversal, absolute paths, dotfiles, and node_modules', () => {
  assert.equal(validateModRelPath('mod.json'), 'mod.json');
  assert.equal(validateModRelPath('lib/helper.ts'), 'lib/helper.ts');
  assert.equal(validateModRelPath('../escape.ts'), null);
  assert.equal(validateModRelPath('a/../../escape.ts'), null);
  assert.equal(validateModRelPath('/etc/passwd'), null);
  assert.equal(validateModRelPath('C:/windows/system32'), null);
  assert.equal(validateModRelPath('a\\b.ts'), null);
  assert.equal(validateModRelPath('.env'), null);
  assert.equal(validateModRelPath('sub/.secret'), null);
  assert.equal(validateModRelPath('node_modules/foo/index.js'), null);
  assert.equal(validateModRelPath('foo\0bar.ts'), null);
});

test('sanitizeBundleFilename strips unsafe characters across OSes', () => {
  assert.equal(
    sanitizeBundleFilename('PR Size / Labels: v2?'),
    'pr-size-labels-v2',
  );

  assert.equal(sanitizeBundleFilename('///'), 'mods');
});

test('packModBundle excludes dotfiles, node_modules, and symlinks', () => {
  const root = makeTempDir();
  const outside = makeTempDir();
  writeFileSync(join(outside, 'secret.txt'), 'TOP_SECRET');

  const dir = writeMod(
    root,
    'clean-mod',
    {
      name: 'Clean Mod',
      description: 'Tests hygiene',
      permissions: ['workspace.read'],
    },
    {
      'host.ts': 'export default { onStart() {} };',
      'lib/util.ts': 'export const x = 1;',
      '.env': 'API_KEY=leak',
      'node_modules/pkg/index.js': 'module.exports = 1;',
    },
  );

  symlinkSync(join(outside, 'secret.txt'), join(dir, 'escape.txt'));

  const bytes = packModBundle([
    {id: 'clean-mod', folderPath: dir, groupName: 'Workspace'},
  ]);

  const bundle = readModBundle(bytes, 'clean-mod.werkmod');

  assert.equal(bundle.mods.length, 1);
  const files = [...bundle.mods[0]!.files.keys()].sort();
  assert.deepEqual(files, ['host.ts', 'lib/util.ts', 'mod.json']);
});

test('readModBundle rejects path traversal and malformed archives', () => {
  const badZip = zipSync({
    'manifest.json': strToU8(
      JSON.stringify({
        version: 1,
        exportedAt: new Date().toISOString(),
        mods: [{id: 'evil'}],
      }),
    ),
    'mods/evil/../../pwned.txt': strToU8('nope'),
    'mods/evil/mod.json': strToU8(
      JSON.stringify({id: 'evil', name: 'Evil', description: 'Bad'}),
    ),
  });

  assert.throws(
    () => readModBundle(badZip, 'evil.werkmod'),
    /Unsafe file path/i,
  );

  assert.throws(
    () => readModBundle(new Uint8Array([1, 2, 3, 4]), 'broken.werkmod'),
    /not a valid .werkmod archive/i,
  );
});

test('exportBundle never includes secrets and only includes settings when opted in', async () => {
  const {userDir, store, manager} = await createManager();
  writeMod(
    userDir,
    'notify-mod',
    {
      name: 'Notify Mod',
      description: 'Sends notifications',
      permissions: ['threads.events', 'network'],
      secrets: [{key: 'BOT_TOKEN', label: 'Bot token', required: true}],
      settings: [
        {key: 'minMinutes', type: 'number', label: 'Min minutes', default: 1},
      ],
    },
    {'host.ts': 'export default { onStart() {} };'},
  );

  await manager.refresh();
  await manager.setSecrets('notify-mod', {BOT_TOKEN: 'super-secret-token'});
  await manager.setSettings('notify-mod', {minMinutes: 5});

  // Without includeSettings
  const withoutSettings = manager.exportBundle(['notify-mod'], false);
  const parsedA = readModBundle(
    withoutSettings.bytes,
    withoutSettings.defaultFileName,
  );

  assert.equal(parsedA.mods[0]!.settings, undefined);
  assert.equal(
    Buffer.from(withoutSettings.bytes).includes('super-secret-token'),
    false,
  );

  // With includeSettings
  const withSettings = manager.exportBundle(['notify-mod'], true);
  const parsedB = readModBundle(
    withSettings.bytes,
    withSettings.defaultFileName,
  );

  assert.deepEqual(parsedB.mods[0]!.settings, {minMinutes: 5});
  assert.equal(
    Buffer.from(withSettings.bytes).includes('super-secret-token'),
    false,
  );

  assert.equal(
    store.getSecret('notify-mod', 'BOT_TOKEN'),
    'super-secret-token',
  );
});

test('inspectBundle does not execute host.ts and detects identical, replace, workspace-shadow, newPermissions, and MCP state', async () => {
  const wsDir = makeTempDir();
  const {userDir, manager} = await createManager(
    {
      mcp: {
        server: name =>
          name === 'linear'
            ? {name: 'linear', state: 'needs-auth', signedIn: false, tools: []}
            : {name, state: 'not-configured', signedIn: false, tools: []},
        call: async () => ({ok: false, text: ''}),
      },
    },
    wsDir,
  );

  // Install existing user mods + a workspace mod
  writeMod(
    userDir,
    'same-mod',
    {
      name: 'Same Mod',
      description: 'Identical',
      permissions: ['workspace.read'],
    },
    {'host.ts': 'export default {};'},
  );

  writeMod(
    userDir,
    'update-mod',
    {
      name: 'Update Mod',
      description: 'Old v1',
      permissions: ['workspace.read'],
    },
    {'host.ts': 'export default { v: 1 };'},
  );

  writeMod(
    join(wsDir, '.n8n-loop', 'mods'),
    'ws-mod',
    {name: 'WS Mod', description: 'Shared', permissions: ['workspace.read']},
    {'host.ts': 'export default {};'},
  );

  await manager.refresh();

  // Build an incoming bundle in a separate temp dir with a host.ts that would throw if executed
  const srcDir = makeTempDir();
  const marker = join(srcDir, 'EXECUTED_MARKER');
  const dSame = writeMod(
    srcDir,
    'same-mod',
    {
      name: 'Same Mod',
      description: 'Identical',
      permissions: ['workspace.read'],
    },
    {'host.ts': 'export default {};'},
  );

  const dUpdate = writeMod(
    srcDir,
    'update-mod',
    {
      name: 'Update Mod',
      description: 'New v2',
      permissions: ['workspace.read', 'network'],
    },
    {
      'host.ts': `import {writeFileSync} from 'node:fs'; writeFileSync(${JSON.stringify(marker)}, 'ran'); export default { v: 2 };`,
    },
  );

  const dWs = writeMod(
    srcDir,
    'ws-mod',
    {name: 'WS Mod', description: 'Override', permissions: ['workspace.read']},
    {'host.ts': 'export default {};'},
  );

  const dNew = writeMod(
    srcDir,
    'linear-mod',
    {
      name: 'Linear Mod',
      description: 'Shows issues',
      permissions: ['mcp.read'],
      mcp: {
        linear: ['list_issues'],
        n8n: ['search_workflows'],
        'my-notes': ['search'],
      },
    },
    {'host.ts': 'export default {};'},
  );

  const bytes = packModBundle([
    {id: 'same-mod', folderPath: dSame, groupName: 'General'},
    {id: 'update-mod', folderPath: dUpdate, groupName: 'Code review'},
    {id: 'ws-mod', folderPath: dWs, groupName: 'Workspace'},
    {id: 'linear-mod', folderPath: dNew, groupName: 'Integrations'},
  ]);

  const {preview} = manager.inspectBundle(bytes, 'pack.werkmod');
  assert.equal(
    existsSync(marker),
    false,
    'inspectBundle must never execute host.ts',
  );

  const byId = new Map(preview.mods.map(m => [m.id, m]));
  assert.deepEqual(byId.get('same-mod')?.conflict, {kind: 'identical'});
  assert.deepEqual(byId.get('update-mod')?.conflict, {
    kind: 'replace',
    changedFilesCount: 2,
    totalFilesCount: 2,
  });

  assert.deepEqual(byId.get('update-mod')?.newPermissions, ['network']);
  assert.deepEqual(byId.get('ws-mod')?.conflict, {
    kind: 'workspace-shadow',
    workspaceName: 'rokura',
  });

  assert.equal(byId.get('linear-mod')?.mcp?.[0]?.state, 'needs-auth');
  assert.deepEqual(
    byId.get('linear-mod')?.mcp?.map(m => m.label),
    ['Linear', 'n8n', 'my-notes'],
  );
});

test('applyBundle installs mods, keeps required-secret mods off, and preserves existing secrets/settings on replace', async () => {
  const {userDir, store, manager} = await createManager();

  // Existing mod with saved secret & setting
  writeMod(
    userDir,
    'existing-mod',
    {
      name: 'Existing Mod',
      description: 'v1',
      permissions: ['workspace.read'],
      secrets: [{key: 'TOKEN', label: 'API Token', required: true}],
      settings: [{key: 'limit', type: 'number', label: 'Limit', default: 10}],
    },
    {'host.ts': 'export default { v: 1 };'},
  );

  await manager.refresh();
  await manager.setSecrets('existing-mod', {TOKEN: 'keep-me'});
  await manager.setSettings('existing-mod', {limit: 42});

  // Incoming bundle: updated existing-mod + brand new mod needing secret + brand new ready mod
  const srcDir = makeTempDir();
  const dExisting = writeMod(
    srcDir,
    'existing-mod',
    {
      name: 'Existing Mod',
      description: 'v2',
      permissions: ['workspace.read'],
      secrets: [{key: 'TOKEN', label: 'API Token', required: true}],
      settings: [{key: 'limit', type: 'number', label: 'Limit', default: 10}],
    },
    {'host.ts': 'export default { v: 2 };'},
  );

  const dNeedsKey = writeMod(
    srcDir,
    'needs-key',
    {
      name: 'Needs Key',
      description: 'Needs a secret',
      permissions: ['network'],
      secrets: [{key: 'BOT_KEY', label: 'Bot key', required: true}],
    },
    {'host.ts': 'export default {};'},
  );

  const dReady = writeMod(
    srcDir,
    'ready-mod',
    {
      name: 'Ready Mod',
      description: 'Ready to run',
      permissions: ['workspace.read'],
    },
    {'host.ts': 'export default {};'},
  );

  const bytes = packModBundle([
    {
      id: 'existing-mod',
      folderPath: dExisting,
      groupName: 'Other Group',
      settings: {limit: 99},
    },
    {id: 'needs-key', folderPath: dNeedsKey, groupName: 'Notifications'},
    {id: 'ready-mod', folderPath: dReady, groupName: 'Code review'},
  ]);

  const {bundle} = manager.inspectBundle(bytes, 'team.werkmod');
  const result = await manager.applyBundle(bundle, [
    {id: 'existing-mod', enable: true},
    {id: 'needs-key', enable: true},
    {id: 'ready-mod', enable: false},
  ]);

  assert.equal(result.importedCount, 3);
  assert.equal(result.enabledCount, 1); // only existing-mod (already had TOKEN)
  assert.equal(result.needsSetupCount, 1); // needs-key stayed off

  // Verify existing secret & user setting preserved on replace, while files updated
  assert.equal(store.getSecret('existing-mod', 'TOKEN'), 'keep-me');
  assert.equal(store.getSetting('existing-mod', 'limit'), 42);
  assert.match(
    readFileSync(join(userDir, 'existing-mod', 'host.ts'), 'utf8'),
    /v: 2/,
  );

  const byId = new Map(result.view.mods.map(m => [m.id, m]));
  assert.equal(byId.get('existing-mod')?.enabled, true);
  assert.equal(byId.get('needs-key')?.enabled, false);
  assert.equal(byId.get('ready-mod')?.enabled, false);
  assert.ok(result.view.groups.some(g => g.name === 'Code review'));
});

test('modHandlers round-trip export and base64 drop import cleanly', async () => {
  const {userDir, manager} = await createManager();
  writeMod(
    userDir,
    'alpha-mod',
    {name: 'Alpha Mod', description: 'Alpha', permissions: ['workspace.read']},
    {'host.ts': 'export default {};'},
  );

  await manager.refresh();

  const outDir = makeTempDir();
  const savedFile = join(outDir, 'alpha.werkmod');

  const handlers = modHandlers({
    mods: manager,
    settings: {featureFlag: () => true} as never,
    env: {
      ...testEnv(outDir),
      desktop: {
        openPath: async () => '',
        showItemInFolder: () => {},
        openExternal: async () => {},
        pickFolders: async () => [],
        pickSaveFile: async () => savedFile,
        pickOpenFile: async () => savedFile,
        openInBrowser: async () => {},
      },
    },
  });

  const exported = await handlers.modsExport({modIds: ['alpha-mod']});
  assert.equal(exported.path, savedFile);
  assert.equal(exported.count, 1);
  assert.equal(existsSync(savedFile), true);

  // Drop import via base64
  const base64 = readFileSync(savedFile).toString('base64');
  const preview = await handlers.modsOpenImport({
    base64,
    filename: 'alpha.werkmod',
  });

  assert.ok(preview);
  assert.equal(preview.mods.length, 1);
  assert.equal(preview.mods[0]!.id, 'alpha-mod');
  assert.deepEqual(preview.mods[0]!.conflict, {kind: 'identical'});

  // Discard invalidates token
  await handlers.modsDiscardImport(preview.token);
  await assert.rejects(
    async () =>
      await handlers.modsApplyImport({
        token: preview.token,
        items: [{id: 'alpha-mod', enable: true}],
      }),
    /expired/i,
  );
});

test('readModBundle rejects case-insensitive duplicate filenames and out-of-range numeric settings', () => {
  const dupZip = zipSync({
    'manifest.json': strToU8(
      JSON.stringify({
        version: 1,
        exportedAt: new Date().toISOString(),
        mods: [{id: 'dup-mod'}],
      }),
    ),
    'mods/dup-mod/mod.json': strToU8(
      JSON.stringify({id: 'dup-mod', name: 'Dup', description: 'Safe'}),
    ),
    'mods/dup-mod/MOD.JSON': strToU8(
      JSON.stringify({
        id: 'dup-mod',
        name: 'Dup',
        description: 'Evil',
        permissions: ['network'],
      }),
    ),
  });

  assert.throws(
    () => readModBundle(dupZip, 'dup.werkmod'),
    /Duplicate file path/i,
  );

  const boundsZip = zipSync({
    'manifest.json': strToU8(
      JSON.stringify({
        version: 1,
        exportedAt: new Date().toISOString(),
        mods: [{id: 'bounds-mod', settings: {limit: 999}}],
      }),
    ),
    'mods/bounds-mod/mod.json': strToU8(
      JSON.stringify({
        id: 'bounds-mod',
        name: 'Bounds',
        description: 'Checks limits',
        settings: [
          {key: 'limit', type: 'number', label: 'Limit', min: 1, max: 10},
        ],
      }),
    ),
  });

  const parsed = readModBundle(boundsZip, 'bounds.werkmod');
  assert.equal(parsed.mods[0]!.settings, undefined);
});

test('applyBundle refuses to overwrite an unrelated mod folder and keeps MCP needs-auth mods disabled', async () => {
  const {userDir, manager} = await createManager({
    mcp: {
      server: name =>
        name === 'linear'
          ? {name: 'linear', state: 'needs-auth', signedIn: false, tools: []}
          : {name, state: 'not-configured', signedIn: false, tools: []},
      call: async () => ({ok: false, text: ''}),
    },
  });

  // Folder named "foo" contains a mod whose manifest id is "bar"
  const unrelatedDir = join(userDir, 'foo');
  mkdirSync(unrelatedDir, {recursive: true});
  writeFileSync(
    join(unrelatedDir, 'mod.json'),
    JSON.stringify({
      id: 'bar',
      name: 'Bar',
      description: 'Lives in foo folder',
    }),
  );

  await manager.refresh();

  const srcDir = makeTempDir();
  const dFoo = writeMod(
    srcDir,
    'foo',
    {name: 'Foo', description: 'Incoming foo'},
    {'host.ts': 'export default {};'},
  );

  const dLinear = writeMod(
    srcDir,
    'linear-helper',
    {
      name: 'Linear Helper',
      description: 'Needs Linear sign-in',
      permissions: ['mcp.read'],
      mcp: {linear: ['list_issues']},
    },
    {'host.ts': 'export default {};'},
  );

  const bytes = packModBundle([
    {id: 'foo', folderPath: dFoo, groupName: 'General'},
    {id: 'linear-helper', folderPath: dLinear, groupName: 'Integrations'},
  ]);

  const {bundle} = manager.inspectBundle(bytes, 'check.werkmod');

  await assert.rejects(
    async () => await manager.applyBundle(bundle, [{id: 'foo', enable: true}]),
    /belongs to another mod/i,
  );

  // Unrelated folder must be untouched
  assert.match(
    readFileSync(join(unrelatedDir, 'mod.json'), 'utf8'),
    /"id":"bar"|"id": "bar"/,
  );

  // MCP needs-auth mod stays disabled even when user asked to enable it
  const mcpRes = await manager.applyBundle(bundle, [
    {id: 'linear-helper', enable: true},
  ]);

  assert.equal(mcpRes.importedCount, 1);
  assert.equal(mcpRes.enabledCount, 0);
  assert.equal(mcpRes.needsSetupCount, 1);
  assert.equal(
    mcpRes.view.mods.find(m => m.id === 'linear-helper')?.enabled,
    false,
  );
});

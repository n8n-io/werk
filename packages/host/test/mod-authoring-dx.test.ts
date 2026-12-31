import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {afterEach, test} from 'node:test';

import type {ModUiEffect} from '@n8n-werk/protocol/host-api/mods';

import {
  previewHandler,
  PreviewStage,
  stagedDir,
} from '../src/canvas/preview.ts';
import {fileStorage} from '../src/data/file-storage.ts';
import {KeyCipher} from '../src/key-cipher.ts';
import {ModManager} from '../src/mods/mod-manager.ts';
import {ModStore} from '../src/mods/mod-store.ts';
import {modAppTool} from '../src/mods/mod-tool.ts';
import {cleanArtifact} from '../src/mods/mod-ui-input.ts';

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'werk-mod-dx-test-'));
  tempDirs.push(dir);

  return dir;
}

afterEach(() => {
  while (tempDirs.length) {
    const dir = tempDirs.pop()!;
    rmSync(dir, {recursive: true, force: true});
  }
});

async function createDxHarness() {
  const root = makeTempDir();
  const dataDir = join(root, 'data');
  const userDir = join(dataDir, 'mods');
  mkdirSync(userDir, {recursive: true});

  const cipher = new KeyCipher(randomBytes(32));
  const storage = fileStorage(dataDir);
  const store = await ModStore.open(storage.documents, cipher);
  const stage = new PreviewStage(stagedDir(dataDir));
  const effects: ModUiEffect[] = [];

  const manager = new ModManager(store, {
    userDir,
    workspaceRoots: () => [],
    changed: () => {},
    uiChanged: () => {},
    emitEvent: () => {},
    uiEffect: effect => {
      effects.push(effect);
    },
    stageHtml: (html, opts) => stage.page(html, opts),
    allBots: () => [],
    getBot: () => undefined,
    botOfThread: () => undefined,
    deliver: () => null,
    events: () => [],
    running: () => false,
    threadOwner: () => undefined,
    respondApproval: async () => {},
    saveAttachment: async () => {
      throw new Error('unused');
    },
    workspaceDirs: () => [],
    draftThread: () => {},
  });

  const handler = previewHandler(
    () => join(dataDir, 'threads'),
    undefined,
    undefined,
    () => stage.dir,
  );

  return {root, dataDir, userDir, manager, stage, handler, effects};
}

test('HTML mod serves sibling static assets via previewHandler and blocks sensitive/escaped paths', async () => {
  const h = await createDxHarness();
  const modDir = join(h.userDir, 'asset-mod');
  const uiDir = join(modDir, 'ui');
  const assetsDir = join(uiDir, 'assets');
  mkdirSync(assetsDir, {recursive: true});
  mkdirSync(join(modDir, 'node_modules', 'pkg'), {recursive: true});

  const outsideFile = join(h.root, 'secret.txt');
  writeFileSync(outsideFile, 'TOP_SECRET');
  writeFileSync(join(modDir, '.env'), 'SECRET_KEY=123');
  writeFileSync(join(modDir, 'helper.ts'), 'export const secret = 1;');
  writeFileSync(
    join(modDir, 'node_modules', 'pkg', 'index.js'),
    'export default 1;',
  );

  writeFileSync(join(assetsDir, 'style.css'), 'body { color: red; }');
  writeFileSync(join(assetsDir, 'data.json'), '{"hello":"world"}');
  writeFileSync(
    join(uiDir, 'panel.html'),
    '<html><head><link rel="stylesheet" href="assets/style.css"></head><body>Hi</body></html>',
  );

  // Symlinks pointing outside mod folder or to blocked internal paths (.env, node_modules).
  let hasSymlink = false;

  try {
    symlinkSync(outsideFile, join(assetsDir, 'escape.txt'));
    symlinkSync(join(modDir, '.env'), join(assetsDir, 'sneaky-env.css'));
    symlinkSync(
      join(modDir, 'node_modules', 'pkg', 'index.js'),
      join(assetsDir, 'sneaky-nm.js'),
    );

    hasSymlink = true;
  } catch {
    // Windows without Developer Mode may disallow symlinks.
  }

  writeFileSync(
    join(modDir, 'mod.json'),
    JSON.stringify({
      id: 'asset-mod',
      name: 'Asset Mod',
      description: 'Mod with static assets',
      host: 'host.ts',
      permissions: ['ui.slots'],
    }),
  );

  writeFileSync(
    join(modDir, 'host.ts'),
    `export default {
      onStart(ctx: any) {
        ctx.ui.registerRailPage({
          id: 'main',
          title: 'Assets',
          htmlFile: 'ui/panel.html',
        });
      },
    };`,
  );

  await h.manager.start();
  const rendered = await h.manager.renderUi({
    modId: 'asset-mod',
    kind: 'rail',
    slotId: 'main',
  });

  assert.equal(rendered.kind, 'html');
  assert.ok(
    rendered.url?.endsWith('/'),
    'staged URL should end with / for relative assets',
  );

  // 1. Main HTML loads
  const htmlRes = await h.handler(new Request(rendered.url!));
  assert.equal(htmlRes.status, 200);
  const htmlBody = await htmlRes.text();
  assert.match(htmlBody, /assets\/style\.css/);

  // 2. Relative CSS and JSON assets load with CORS header
  const cssRes = await h.handler(
    new Request(new URL('assets/style.css', rendered.url!).href),
  );

  assert.equal(cssRes.status, 200);
  assert.equal(cssRes.headers.get('access-control-allow-origin'), '*');
  assert.match(await cssRes.text(), /color: red/);

  const jsonRes = await h.handler(
    new Request(new URL('assets/data.json', rendered.url!).href),
  );

  assert.equal(jsonRes.status, 200);
  assert.equal(await jsonRes.text(), '{"hello":"world"}');

  // 3. HTTP /_preview/ mount works identically
  const key = new URL(rendered.url!).pathname.replace(/^\/|\/$/g, '');
  const httpCssRes = await h.handler(
    new Request(
      `http://127.0.0.1:3000/_preview/pending.attachments/${key}/assets/style.css`,
    ),
  );

  assert.equal(httpCssRes.status, 200);

  // 4. Sensitive files & traversal are blocked (404)
  for (const blocked of [
    '../mod.json',
    '../host.ts',
    '../helper.ts',
    '../.env',
    '../node_modules/pkg/index.js',
    '../NODE_MODULES/pkg/index.js',
    '../../secret.txt',
    ...(hasSymlink
      ? ['assets/escape.txt', 'assets/sneaky-env.css', 'assets/sneaky-nm.js']
      : []),
  ]) {
    const res = await h.handler(
      new Request(new URL(blocked, rendered.url!).href),
    );

    assert.equal(res.status, 404, `Expected 404 for blocked path: ${blocked}`);
  }

  await h.manager.stop();
});

test('werk_mods logs, check, open, rpc truncation, and multi-file/force reload work end to end', async () => {
  const h = await createDxHarness();
  const modDir = join(h.userDir, 'dx-mod');
  mkdirSync(modDir, {recursive: true});

  writeFileSync(join(modDir, 'data.json'), JSON.stringify({version: 1}));
  writeFileSync(
    join(modDir, 'page.html'),
    '<html><body><h1>Hello Mod</h1></body></html>',
  );

  writeFileSync(
    join(modDir, 'mod.json'),
    JSON.stringify({
      id: 'dx-mod',
      name: 'DX Mod',
      description: 'Test mod for DX',
      host: 'host.ts',
      permissions: ['ui.slots'],
    }),
  );

  writeFileSync(
    join(modDir, 'host.ts'),
    `import {readFileSync} from 'node:fs';
    import {join} from 'node:path';
    let starts = 0;
    export default {
      onStart(ctx: any) {
        starts++;
        const data = JSON.parse(readFileSync(join(ctx.folderPath, 'data.json'), 'utf8'));
        ctx.log.info('started', {version: data.version, starts});
        ctx.rpc.handle('version', () => data.version);
        ctx.rpc.handle('medium', () => ({blob: 'x'.repeat(20_000)}));
        ctx.rpc.handle('huge', () => ({blob: 'y'.repeat(100_000)}));
        ctx.ui.registerRailPage({
          id: 'main',
          title: 'Main Page',
          htmlFile: 'page.html',
        });
        ctx.ui.registerPanel({
          id: 'bad-view',
          title: 'Bad View',
          render: () => ({
            title: 'Bad',
            spec: {root: 'missing', elements: {}},
          }),
        });
      },
    };`,
  );

  await h.manager.start();

  const fakePng = new Uint8Array([137, 80, 78, 71]);
  const tool = modAppTool(h.manager, {
    inspect: async ({url, width, capture}) => {
      assert.ok(url.startsWith('werk-preview://'));
      assert.equal(width, 1200);
      assert.equal(capture, true);

      return {
        errors: [],
        issues: [],
        text: 'Hello Mod',
        screenshot: fakePng,
      };
    },
  });

  const ctx = {policy: 'yolo' as const};

  // 1. Logs capture ctx.log + UI errors and support clear
  h.manager.recordUiError('dx-mod', 'TypeError: boom in iframe');
  const logsRes = await tool.run({action: 'logs', id: 'dx-mod'}, ctx as never);
  assert.equal(logsRes.ok, true);
  assert.match(logsRes.output, /\[host\] \[INFO\] started/);
  assert.match(logsRes.output, /\[ui\] \[ERROR\] TypeError: boom in iframe/);

  const clearedRes = await tool.run(
    {action: 'logs', id: 'dx-mod', clear: true},
    ctx as never,
  );

  assert.equal(clearedRes.ok, true);
  const emptyLogs = await tool.run(
    {action: 'logs', id: 'dx-mod'},
    ctx as never,
  );

  assert.match(emptyLogs.output, /No logs recorded/);

  // 2. Check HTML slot runs inspector and returns screenshot
  const htmlCheck = await tool.run(
    {action: 'check', id: 'dx-mod', kind: 'rail'},
    ctx as never,
  );

  assert.equal(htmlCheck.ok, true);
  assert.match(htmlCheck.output, /Status: OK/);
  assert.match(htmlCheck.output, /Hello Mod/);
  assert.equal(htmlCheck.images?.length, 1);
  assert.equal(htmlCheck.images?.[0]?.mediaType, 'image/png');

  // 3. Check invalid ViewSpec slot reports problems
  const viewCheck = await tool.run(
    {action: 'check', id: 'dx-mod', kind: 'panel', slotId: 'bad-view'},
    ctx as never,
  );

  assert.equal(viewCheck.ok, true);
  assert.match(viewCheck.output, /Problems found/);

  // 4. Open slot emits open-rail UI effect
  const openRes = await tool.run({action: 'open', id: 'dx-mod'}, ctx as never);
  assert.equal(openRes.ok, true);
  assert.deepEqual(h.effects[h.effects.length - 1], {
    kind: 'open-rail',
    modId: 'dx-mod',
    modName: 'DX Mod',
    pageId: 'main',
  });

  // 5. RPC medium payload (20KB > old 8KB cap) returns full valid JSON; huge payload returns valid truncated JSON
  const medRes = await tool.run(
    {action: 'rpc', id: 'dx-mod', method: 'medium'},
    ctx as never,
  );

  assert.equal(medRes.ok, true);
  assert.equal(JSON.parse(medRes.output).blob.length, 20_000);

  const hugeRes = await tool.run(
    {action: 'rpc', id: 'dx-mod', method: 'huge'},
    ctx as never,
  );

  assert.equal(hugeRes.ok, true);
  const parsedHuge = JSON.parse(hugeRes.output);
  assert.equal(parsedHuge.truncated, true);
  assert.ok(parsedHuge.totalChars > 64_000);
  assert.equal(typeof parsedHuge.preview, 'string');

  // 6. Sibling data.json edit triggers reload via multi-file fingerprint
  assert.equal(await h.manager.callRpc('dx-mod', 'version', undefined), 1);
  writeFileSync(join(modDir, 'data.json'), JSON.stringify({version: 2}));
  await h.manager.refresh();
  assert.equal(await h.manager.callRpc('dx-mod', 'version', undefined), 2);

  // 7. Explicit reload with id force-restarts mod even with no file changes
  await tool.run({action: 'logs', id: 'dx-mod', clear: true}, ctx as never);
  const reloadRes = await tool.run(
    {action: 'reload', id: 'dx-mod'},
    ctx as never,
  );

  assert.equal(reloadRes.ok, true);
  const afterForceLogs = await tool.run(
    {action: 'logs', id: 'dx-mod'},
    ctx as never,
  );

  assert.match(afterForceLogs.output, /started/);

  await h.manager.stop();
});

test('reload picks up edited imported helper modules, check never disables a working mod, and open mod assets survive >30 staged previews', async () => {
  const h = await createDxHarness();
  const modDir = join(h.userDir, 'hardened-mod');
  mkdirSync(join(modDir, 'assets'), {recursive: true});

  writeFileSync(join(modDir, 'leaf.mjs'), 'export const leaf = "v1";\n');
  writeFileSync(
    join(modDir, 'helper.mjs'),
    'import {leaf} from "./leaf.mjs"; export const val = () => "helper:" + leaf;\n',
  );

  writeFileSync(join(modDir, 'assets', 'data.json'), '{"ok":true}');
  writeFileSync(join(modDir, 'page.html'), '<html><body>Mod</body></html>');
  writeFileSync(
    join(modDir, 'mod.json'),
    JSON.stringify({
      id: 'hardened-mod',
      name: 'Hardened Mod',
      description: 'Regression tests for DevHub findings',
      host: 'host.ts',
      permissions: ['ui.slots'],
    }),
  );

  writeFileSync(
    join(modDir, 'host.ts'),
    `import {val} from './helper.mjs';
    export default {
      onStart(ctx: any) {
        ctx.rpc.handle('val', () => val());
        ctx.ui.registerRailPage({id: 'main', title: 'Main', htmlFile: 'page.html'});
        ctx.ui.registerPanel({
          id: 'needs-thread',
          title: 'Needs Thread',
          render: (context: any) => {
            if (!context?.threadId) throw new Error('threadId required');
            return {title: 'OK', spec: {root: 't', elements: {t: {type: 'Text', props: {text: 'ok'}}}}};
          },
        });
      },
    };`,
  );

  await h.manager.start();
  const tool = modAppTool(h.manager);
  const ctx = {policy: 'yolo' as const};

  // 1. Transitive helper module edit is picked up on reload
  assert.equal(
    await h.manager.callRpc('hardened-mod', 'val', undefined),
    'helper:v1',
  );

  writeFileSync(join(modDir, 'leaf.mjs'), 'export const leaf = "v2";\n');
  await tool.run({action: 'reload', id: 'hardened-mod'}, ctx as never);
  assert.equal(
    await h.manager.callRpc('hardened-mod', 'val', undefined),
    'helper:v2',
  );

  // 2. Failing diagnostic check 4 times never trips circuit breaker or disables the mod
  for (let i = 0; i < 4; i++) {
    const res = await tool.run(
      {
        action: 'check',
        id: 'hardened-mod',
        kind: 'panel',
        slotId: 'needs-thread',
      },
      ctx as never,
    );

    assert.equal(res.ok, false);
    assert.match(res.output, /threadId required/);
  }

  const modView = h.manager.view().mods.find(m => m.id === 'hardened-mod')!;
  assert.equal(modView.status, 'active');
  assert.equal(modView.enabled, true);
  assert.equal(modView.errorCount, 0);

  // 3. Open mod page assets survive >30 newer staged previews
  const rendered = await h.manager.renderUi({
    modId: 'hardened-mod',
    kind: 'rail',
    slotId: 'main',
  });

  assert.equal(rendered.kind, 'html');

  for (let i = 0; i < 35; i++) {
    h.stage.page(`<html><body>Other preview ${i}</body></html>`);
  }

  const assetRes = await h.handler(
    new Request(new URL('assets/data.json', rendered.url!).href),
  );

  assert.equal(assetRes.status, 200);
  assert.equal(await assetRes.text(), '{"ok":true}');

  // 4. A late render from thread A does not delete assets for thread B's rendered page
  const renderedB = await h.manager.renderUi({
    modId: 'hardened-mod',
    kind: 'rail',
    slotId: 'main',
    context: {threadId: 'thread-b'},
  });

  await h.manager.renderUi({
    modId: 'hardened-mod',
    kind: 'rail',
    slotId: 'main',
    context: {threadId: 'thread-a'},
  });

  assert.equal(renderedB.kind, 'html');
  const assetB = await h.handler(
    new Request(new URL('assets/data.json', renderedB.url!).href),
  );

  assert.equal(assetB.status, 200);
  assert.equal(await assetB.text(), '{"ok":true}');

  await h.manager.stop();
});

test('Phase 1: werk_mods check wires live RPC bridge, themes, steps, and ctx.ui.openExternal', async () => {
  const h = await createDxHarness();
  const modDir = join(h.userDir, 'live-check-mod');
  mkdirSync(modDir, {recursive: true});
  writeFileSync(
    join(modDir, 'mod.json'),
    JSON.stringify({
      id: 'live-check-mod',
      name: 'Live Check Mod',
      description: 'Tests live RPC check bridge and openExternal.',
      host: 'host.ts',
      permissions: ['ui.slots'],
    }),
  );

  writeFileSync(
    join(modDir, 'page.html'),
    '<!doctype html><html><body><div id="out">loading</div><button id="go">Go</button></body></html>',
  );

  writeFileSync(
    join(modDir, 'host.ts'),
    `export default {
      onStart(ctx) {
        ctx.rpc.handle('load', async (p) => ({ greeting: 'hello ' + (p?.name ?? 'world') }));
        ctx.rpc.handle('openUrl', async (p) => {
          await ctx.ui.openExternal(p.url);
          return { opened: true };
        });
        ctx.ui.registerRailPage({ id: 'main', title: 'Live', htmlFile: 'page.html' });
      },
    };`,
  );

  await h.manager.start();

  // Verify openExternal rejects non-http(s) and credentialed URLs
  await assert.rejects(
    () =>
      h.manager.callRpc('live-check-mod', 'openUrl', {
        url: 'file:///etc/passwd',
      }),
    /http\(s\)/,
  );

  await assert.rejects(
    () =>
      h.manager.callRpc('live-check-mod', 'openUrl', {
        url: 'https://user:pass@example.com',
      }),
    /credentials/,
  );

  const openRes = await h.manager.callRpc('live-check-mod', 'openUrl', {
    url: 'https://n8n.io/workflows',
  });

  assert.deepEqual(openRes, {opened: true});

  // Verify werk_mods check starts a real loopback RPC bridge and passes it to inspect
  const inspectCalls: Array<{
    url: string;
    script: string;
    modRpcBridge?: {url: string; token: string};
  }> = [];

  const tool = modAppTool(h.manager, {
    inspect: async opts => {
      inspectCalls.push({
        url: opts.url,
        script: opts.script,
        modRpcBridge: opts.modRpcBridge,
      });

      // Call the live loopback RPC bridge as Electron main would!
      assert.ok(opts.modRpcBridge?.url);
      const rpcRes = await fetch(opts.modRpcBridge.url, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${opts.modRpcBridge.token}`,
        },
        body: JSON.stringify({method: 'load', payload: {name: 'werk'}}),
      });

      assert.equal(rpcRes.status, 200);
      const body = (await rpcRes.json()) as {
        ok: boolean;
        value: {greeting: string};
      };

      assert.equal(body.ok, true);
      assert.equal(body.value.greeting, 'hello werk');

      // Unauthorized request must be rejected
      const unauth = await fetch(opts.modRpcBridge.url, {method: 'POST'});
      assert.equal(unauth.status, 403);

      return {
        errors: [],
        issues: [],
        text: 'hello werk',
        stepResults: ['step 1: click #go ok'],
        screenshot: new Uint8Array([137, 80, 78, 71]),
      };
    },
  });

  const res = await tool.run(
    {
      action: 'check',
      id: 'live-check-mod',
      theme: 'both',
      steps: [{click: '#go'}],
    },
    {} as never,
  );

  assert.equal(res.ok, true);
  assert.equal(inspectCalls.length, 2);
  assert.match(res.output, /\[dark\] Status: OK/);
  assert.match(res.output, /\[light\] Status: OK/);
  assert.match(res.output, /live RPC calls: 2/);
  assert.match(res.output, /step 1: click #go ok/);
  assert.equal(res.images?.length, 2);

  // Verify the diagnostic preamble was injected into the staged HTML
  const stagedRes = await h.handler(new Request(inspectCalls[0]!.url));
  const stagedHtml = await stagedRes.text();
  assert.match(stagedHtml, /data-werk-check-bridge/);
  assert.match(stagedHtml, /__WERK_CHECK_RPC__/);

  assert.ok(
    h.effects.some(
      e => e.kind === 'open-external' && e.url === 'https://n8n.io/workflows',
    ),
  );

  await h.manager.stop();
});

test('Phase 2: mod artifacts, rail-page leftSidebar/headerActions, and rail-scoped right panels', async () => {
  const h = await createDxHarness();
  const modDir = join(h.userDir, 'surface-mod');
  mkdirSync(modDir, {recursive: true});
  writeFileSync(
    join(modDir, 'mod.json'),
    JSON.stringify({
      id: 'surface-mod',
      name: 'Surface Mod',
      description:
        'Tests artifacts, rail leftSidebar, headerActions, and rail-scoped panels.',
      host: 'host.ts',
      permissions: ['ui.slots', 'workspace.read'],
    }),
  );

  writeFileSync(
    join(modDir, 'host.ts'),
    `export default {
      onStart(ctx) {
        ctx.ui.registerRailPage({
          id: 'overview',
          title: 'Overview',
          icon: 'workflow',
          renderHtml: () => '<div>Main overview</div>',
          leftSidebar: {
            mode: 'nav',
            nav: {
              title: 'Explorer',
              searchPlaceholder: 'Filter items...',
              sections: [
                {
                  id: 'sec1',
                  label: 'Views',
                  items: [
                    { id: 'wf', label: 'Workflows', badge: 3, active: true, rpcMethod: 'select', rpcPayload: { view: 'wf' } },
                  ],
                },
              ],
            },
          },
          headerActions: [
            { id: 'refresh', label: 'Refresh', icon: 'refresh-cw', rpcMethod: 'refresh' },
          ],
        });

        ctx.ui.registerPanel({
          id: 'inspector',
          title: 'Inspector',
          railPage: 'overview',
          renderHtml: () => '<div>Inspector panel</div>',
        });

        ctx.ui.registerArtifact({
          id: 'exec-view',
          title: 'Execution Viewer',
          description: 'Inspect a workflow run side-by-side with chat.',
          icon: 'activity',
          filePatterns: ['.gltf', ' .STEP ', '.gltf', 'spine.yaml'],
          renderHtml: (c) => '<div>Exec #' + (c.params?.executionId ?? 'none') + '</div>',
        });

        ctx.rpc.handle('select', async (p) => {
          ctx.ui.setRailSidebar('overview', {
            title: 'Explorer Updated',
            sections: [{ id: 's', items: [{ id: 'ag', label: 'Agents', active: true }] }],
          });
          await ctx.ui.openPanel('inspector');
          return { selected: p };
        });

        ctx.rpc.handle('close', async () => {
          await ctx.ui.closePanel();
          return { closed: true };
        });

        ctx.rpc.handle('openExec', async (p) => {
          await ctx.ui.openArtifact('exec-view', {
            title: 'Run #' + p.executionId,
            instanceKey: String(p.executionId),
            params: { executionId: p.executionId },
            split: true,
          });
          return { opened: true };
        });

        ctx.rpc.handle('refresh', async () => ({ ok: true }));
      },
    };`,
  );

  await h.manager.start();

  const snap = h.manager.uiSnapshot();
  assert.equal(snap.railPages.length, 1);
  assert.equal(snap.railPages[0]?.leftSidebar?.mode, 'nav');
  assert.equal(snap.railPages[0]?.headerActions?.length, 1);
  assert.equal(snap.panels[0]?.railPage, 'overview');
  assert.equal(snap.artifacts?.length, 1);
  assert.equal(snap.artifacts?.[0]?.id, 'exec-view');
  assert.deepEqual(snap.artifacts?.[0]?.filePatterns, [
    '.gltf',
    '.STEP',
    'spine.yaml',
  ]);

  // Render artifact with params
  const artRender = await h.manager.renderUi({
    modId: 'surface-mod',
    kind: 'artifact',
    slotId: 'exec-view',
    context: {threadId: 't1', params: {executionId: '77'}},
  });

  assert.equal(artRender.kind, 'html');
  assert.match(artRender.html, /Exec #77/);

  // Update sidebar dynamically and open rail-scoped panel + closePanel + openArtifact
  await h.manager.callRpc('surface-mod', 'select', {view: 'ag'});
  const snap2 = h.manager.uiSnapshot();
  assert.equal(
    snap2.railPages[0]?.leftSidebar?.mode === 'nav'
      ? snap2.railPages[0].leftSidebar.nav.title
      : null,
    'Explorer Updated',
  );

  assert.ok(
    h.effects.some(e => e.kind === 'open-panel' && e.panelId === 'inspector'),
  );

  await h.manager.callRpc('surface-mod', 'close', undefined);
  assert.ok(h.effects.some(e => e.kind === 'close-panel'));

  await h.manager.callRpc('surface-mod', 'openExec', {executionId: '99'});
  assert.ok(
    h.effects.some(
      e =>
        e.kind === 'open-artifact' &&
        e.artifactId === 'exec-view' &&
        e.instanceKey === '99' &&
        e.split === true,
    ),
  );

  // werk_mods check supports kind: 'artifact'
  const tool = modAppTool(h.manager);
  const checkRes = await tool.run(
    {action: 'check', id: 'surface-mod', kind: 'artifact', slotId: 'exec-view'},
    {} as never,
  );

  assert.equal(checkRes.ok, true);
  assert.match(checkRes.output, /Checked artifact "Execution Viewer"/);

  await h.manager.stop();
});

test('Phase 3: portable mcpSlots, wildcard discovery, approval-gated mcp.write, and MCP resources', async () => {
  const root = makeTempDir();
  const dataDir = join(root, 'data');
  const userDir = join(dataDir, 'mods');
  mkdirSync(userDir, {recursive: true});

  const storage = fileStorage(dataDir);
  const cipher = new KeyCipher(randomBytes(32));
  const store = await ModStore.open(storage.documents, cipher);

  const prompts: Array<{requestId: string; title: string}> = [];
  let approveNext = true;
  const calls: Array<{
    server: string;
    tool: string;
    args: Record<string, unknown>;
    readOnlyOnly?: boolean;
  }> = [];

  const manager: ModManager = new ModManager(store, {
    userDir,
    workspaceRoots: () => [],
    changed: () => {},
    uiChanged: () => {},
    emitEvent: () => {},
    allBots: () => [],
    getBot: () => undefined,
    botOfThread: () => undefined,
    deliver: () => null,
    events: () => [],
    running: () => false,
    threadOwner: () => undefined,
    respondApproval: async () => {},
    saveAttachment: async () => {
      throw new Error('unused');
    },
    workspaceDirs: () => [],
    draftThread: () => {},
    promptRequest: req => {
      prompts.push({requestId: req.requestId, title: req.title});
      queueMicrotask(() => {
        manager.respondPrompt({
          requestId: req.requestId,
          cancelled: !approveNext,
          value: approveNext,
        });
      });
    },
    mcp: {
      listServers: () => ['n8n-internal', 'slack'],
      server: name => ({
        name,
        state: 'connected' as const,
        signedIn: true,
        tools:
          name === 'n8n-internal'
            ? [
                {name: 'list_workflows', readOnly: true},
                {name: 'execute_workflow', readOnly: false},
              ]
            : [{name: 'slack_read_channel', readOnly: true}],
      }),
      call: async (server, tool, args, _signal, opts) => {
        calls.push({server, tool, args, readOnlyOnly: opts?.readOnlyOnly});

        return {ok: true, text: `ran ${server}/${tool}`};
      },
      listResources: async server => ({
        ok: true,
        resources: [{uri: `${server}://context`, name: 'Context'}],
      }),
      readResource: async (_server, uri) => ({
        ok: true,
        uri,
        mimeType: 'application/json',
        text: '{"version":1}',
      }),
    },
  });

  const modDir = join(userDir, 'portable-mcp-mod');
  mkdirSync(modDir, {recursive: true});
  writeFileSync(
    join(modDir, 'mod.json'),
    JSON.stringify({
      id: 'portable-mcp-mod',
      name: 'Portable MCP Mod',
      description: 'Uses mcpSlots, mcp.write, and MCP resources.',
      host: 'host.ts',
      permissions: ['mcp.read', 'mcp.write'],
      mcpSlots: [
        {
          id: 'workflow-engine',
          label: 'n8n',
          match: ['n8n'],
          tools: ['*'],
          write: true,
        },
      ],
    }),
  );

  writeFileSync(
    join(modDir, 'host.ts'),
    `export default {
      onStart(ctx) {
        ctx.rpc.handle('slots', () => ({
          bound: ctx.mcp.slot('workflow-engine'),
          servers: ctx.mcp.servers().map(s => ({ name: s.name, tools: s.tools.map(t => t.name) })),
        }));
        ctx.rpc.handle('exec', async (p) => {
          const [srv] = ctx.mcp.slot('workflow-engine');
          return ctx.mcp.call(srv, 'execute_workflow', { id: p.id });
        });
        ctx.rpc.handle('resources', async () => {
          const [srv] = ctx.mcp.slot('workflow-engine');
          const list = await ctx.mcp.listResources(srv);
          const item = await ctx.mcp.readResource(srv, list.resources[0].uri);
          return { list, item };
        });
      },
    };`,
  );

  await manager.start();

  // 0. Settings view exposes resolved portable mcpSlots bindings
  const modView = manager.view().mods.find(m => m.id === 'portable-mcp-mod');
  assert.equal(modView?.mcpSlots?.length, 1);
  assert.equal(modView?.mcpSlots?.[0]?.spec.id, 'workflow-engine');
  assert.deepEqual(modView?.mcpSlots?.[0]?.boundServers, ['n8n-internal']);

  // 1. Portable slot auto-matches 'n8n-internal' and exposes both read & write tools
  const slotInfo = (await manager.callRpc(
    'portable-mcp-mod',
    'slots',
    undefined,
  )) as {bound: string[]; servers: Array<{name: string; tools: string[]}>};

  assert.deepEqual(slotInfo.bound, ['n8n-internal']);
  assert.deepEqual(slotInfo.servers[0]?.tools, [
    'list_workflows',
    'execute_workflow',
  ]);

  // 2. Approved mutating MCP call triggers native confirm and passes readOnlyOnly: false
  approveNext = true;
  const okExec = (await manager.callRpc('portable-mcp-mod', 'exec', {
    id: '42',
  })) as {ok: boolean; text: string};

  assert.equal(okExec.ok, true);
  assert.equal(okExec.text, 'ran n8n-internal/execute_workflow');
  assert.equal(prompts.length, 1);
  assert.equal(calls[0]?.readOnlyOnly, false);

  // 3. Denied mutating MCP call is blocked without invoking the MCP server
  approveNext = false;
  const deniedExec = (await manager.callRpc('portable-mcp-mod', 'exec', {
    id: '43',
  })) as {ok: boolean; error?: string};

  assert.equal(deniedExec.ok, false);
  assert.match(deniedExec.error ?? '', /User denied/);
  assert.equal(calls.length, 1);

  // 4. MCP resources list + read work cleanly
  const resInfo = (await manager.callRpc(
    'portable-mcp-mod',
    'resources',
    undefined,
  )) as {
    list: {ok: boolean; resources: unknown[]};
    item: {ok: boolean; text?: string};
  };

  assert.equal(resInfo.list.ok, true);
  assert.equal(resInfo.item.ok, true);
  assert.equal(resInfo.item.text, '{"version":1}');

  await manager.stop();
});

test('Phase 4: ctx.threads.create, listMine, per-thread prompt injection, and setRailThread', async () => {
  const root = makeTempDir();
  const dataDir = join(root, 'data');
  const userDir = join(dataDir, 'mods');
  mkdirSync(userDir, {recursive: true});

  const storage = fileStorage(dataDir);
  const cipher = new KeyCipher(randomBytes(32));
  const store = await ModStore.open(storage.documents, cipher);

  const createdThreads = new Map<
    string,
    {id: string; title: string; workspaceId: string; updatedAt: number}
  >();

  let seq = 0;
  const effects: ModUiEffect[] = [];

  const manager = new ModManager(store, {
    userDir,
    workspaceRoots: () => [],
    changed: () => {},
    uiChanged: () => {},
    emitEvent: () => {},
    uiEffect: e => effects.push(e),
    allBots: () => [],
    getBot: () => undefined,
    botOfThread: () => undefined,
    deliver: () => null,
    events: () => [],
    running: () => false,
    threadOwner: () => undefined,
    respondApproval: async () => {},
    saveAttachment: async () => {
      throw new Error('unused');
    },
    workspaceDirs: () => [],
    draftThread: () => {},
    createThread: input => {
      const id = `mod-thread-${++seq}`;
      const meta = {
        id,
        title: input.title ?? 'Untitled',
        workspaceId: input.workspaceId ?? 'default-proj',
        updatedAt: Date.now() + seq,
      };

      createdThreads.set(id, meta);

      return {...meta, ...(input.groupKey ? {groupKey: input.groupKey} : {})};
    },
    threadMeta: id => createdThreads.get(id),
  });

  const modDir = join(userDir, 'chat-mod');
  mkdirSync(modDir, {recursive: true});
  writeFileSync(
    join(modDir, 'mod.json'),
    JSON.stringify({
      id: 'chat-mod',
      name: 'Chat Mod',
      description: 'Creates and embeds native Werk threads.',
      host: 'host.ts',
      permissions: ['ui.slots', 'threads.create'],
    }),
  );

  writeFileSync(
    join(modDir, 'host.ts'),
    `export default {
      onStart(ctx) {
        ctx.ui.registerRailPage({
          id: 'hub',
          title: 'Hub',
          renderHtml: () => '<div>Hub</div>',
        });
        ctx.rpc.handle('newChat', async (p) => {
          const t = await ctx.threads.create({
            title: p.title,
            groupKey: p.groupKey,
            mcpServers: ['n8n'],
            systemPrompt: 'Act as a workflow debugger.',
          });
          ctx.ui.setRailThread('hub', t.id, { placement: 'main' });
          return t;
        });
        ctx.rpc.handle('list', (p) => ctx.threads.listMine(p?.groupKey));
        ctx.rpc.handle('back', () => {
          ctx.ui.setRailThread('hub', null);
          return { ok: true };
        });
      },
    };`,
  );

  await manager.start();

  const t1 = (await manager.callRpc('chat-mod', 'newChat', {
    title: 'Debug Rosie',
    groupKey: 'agents',
  })) as {id: string; groupKey?: string};

  assert.equal(t1.id, 'mod-thread-1');
  assert.equal(t1.groupKey, 'agents');

  // Verify open-rail-thread effect and activeThread in uiSnapshot
  assert.ok(
    effects.some(
      e =>
        e.kind === 'open-rail-thread' &&
        e.pageId === 'hub' &&
        e.threadId === 'mod-thread-1',
    ),
  );

  assert.equal(
    manager.uiSnapshot().railPages[0]?.activeThread?.threadId,
    'mod-thread-1',
  );

  // Verify listMine filters by groupKey
  const agentsList = (await manager.callRpc('chat-mod', 'list', {
    groupKey: 'agents',
  })) as Array<{id: string}>;

  assert.equal(agentsList.length, 1);
  assert.equal(agentsList[0]?.id, 'mod-thread-1');

  const otherList = (await manager.callRpc('chat-mod', 'list', {
    groupKey: 'other',
  })) as Array<{id: string}>;

  assert.equal(otherList.length, 0);

  // Verify per-thread systemPrompt and mcpServers are injected into threadPromptAdditions
  const prompts = manager.threadPromptAdditions({
    threadId: 'mod-thread-1',
    workspaceId: 'default-proj',
    workspaceDirs: [],
    isBot: false,
  });

  assert.equal(prompts.length, 1);
  assert.match(prompts[0]!, /Act as a workflow debugger/);
  assert.match(prompts[0]!, /n8n/);

  // Clear active thread
  await manager.callRpc('chat-mod', 'back', undefined);
  assert.equal(manager.uiSnapshot().railPages[0]?.activeThread, undefined);

  await manager.stop();
});

test('Phase 5: HTML mod slots automatically receive Werk UI kit CSS and Lucide icon helpers', async () => {
  const h = await createDxHarness();
  const modDir = join(h.userDir, 'uikit-mod');
  mkdirSync(modDir, {recursive: true});
  writeFileSync(
    join(modDir, 'mod.json'),
    JSON.stringify({
      id: 'uikit-mod',
      name: 'UI Kit Mod',
      description: 'Verifies injected Werk UI kit CSS and icons.',
      host: 'host.ts',
      permissions: ['ui.slots'],
    }),
  );

  writeFileSync(
    join(modDir, 'host.ts'),
    `export default {
      onStart(ctx) {
        ctx.ui.registerPanel({
          id: 'main',
          title: 'Kit',
          renderHtml: () => '<button class="werk-btn werk-btn-primary"><werk-icon name="workflow"></werk-icon> Run</button>',
        });
      },
    };`,
  );

  await h.manager.start();
  const rendered = await h.manager.renderUi({
    modId: 'uikit-mod',
    kind: 'panel',
    slotId: 'main',
  });

  assert.equal(rendered.kind, 'html');
  assert.match(
    rendered.html,
    /@font-face\{font-family:'Inter Variable';src:url\('werk-preview:\/\/kit\/inter\.woff2'\)/,
  );

  assert.match(
    rendered.html,
    /\.werk-btn-primary\{background:var\(--color-ink/,
  );

  assert.match(
    rendered.html,
    /\.werk-badge\{[^}]*background:var\(--color-surface-soft/,
  );

  assert.match(rendered.html, /\.werk-toolbar\{/);
  assert.match(rendered.html, /\.werk-stats\{/);
  assert.match(rendered.html, /\.werk-row\{/);
  assert.match(rendered.html, /"git-pull-request":/);
  assert.match(rendered.html, /"check-circle-2":"circle-check"/);
  assert.match(rendered.html, /data-werk-icon-fallback/);
  assert.match(rendered.html, /window\.n8nWerkMod\.icon = renderIcon/);
  assert.match(rendered.html, /customElements\.define\('werk-icon'/);

  // Verify icon helper sanitizes size and ignores prototype properties
  const {buildModUiKitScript} = await import('../src/mods/mod-ui-kit.ts');
  const mockWin: {
    n8nWerkMod: {
      icon?: (
        name: string,
        opts?: {size?: unknown; className?: unknown},
      ) => string;
    };
  } = {n8nWerkMod: {}};

  new Function('window', buildModUiKitScript())(mockWin);
  assert.equal(typeof mockWin.n8nWerkMod.icon, 'function');

  const injected = mockWin.n8nWerkMod.icon!('git-pull-request', {
    size: '" onload="alert(1)',
  });

  assert.match(injected, /width="14" height="14"/);
  assert.doesNotMatch(injected, /onload/);

  const protoIcon = mockWin.n8nWerkMod.icon!('constructor');
  assert.match(protoIcon, /data-werk-icon-fallback="1"/);

  const validAlias = mockWin.n8nWerkMod.icon!('check-circle-2', {size: 16});
  assert.match(validAlias, /width="16" height="16"/);
  assert.doesNotMatch(validAlias, /data-werk-icon-fallback/);

  await h.manager.stop();
});

test('cleanArtifact validates filePatterns and rejects catch-all wildcards', () => {
  const cleaned = cleanArtifact({
    id: 'cad-viewer',
    title: 'CAD Viewer',
    filePatterns: [
      ' .gltf ',
      '.GLTF',
      '.gitignore',
      'spine.yaml',
      '*.kicad_pcb',
      'cad/**',
      'cad/**/*.yaml',
      '',
    ],
    renderHtml: () => '<div />',
  });

  assert.deepEqual(cleaned.filePatterns, [
    '.gltf',
    '.gitignore',
    'spine.yaml',
    '*.kicad_pcb',
    'cad/**',
    'cad/**/*.yaml',
  ]);

  for (const broad of [
    '*',
    '**',
    '**/*',
    '*.*',
    '**/*.*',
    '.*',
    '*.',
    '/',
    '..',
  ]) {
    assert.throws(
      () =>
        cleanArtifact({
          id: 'too-broad',
          title: 'Too Broad',
          filePatterns: [broad],
          renderHtml: () => '<div />',
        }),
      /too broad/i,
      `expected catch-all pattern "${broad}" to be rejected`,
    );
  }

  assert.throws(
    () =>
      cleanArtifact({
        id: 'bad-type',
        title: 'Bad Type',
        filePatterns: '.gltf' as unknown as string[],
        renderHtml: () => '<div />',
      }),
    /must be an array/,
  );

  assert.throws(
    () =>
      cleanArtifact({
        id: 'too-long',
        title: 'Too Long',
        filePatterns: ['a'.repeat(121)],
        renderHtml: () => '<div />',
      }),
    /at most 120 characters/,
  );

  const capped = cleanArtifact({
    id: 'capped',
    title: 'Capped',
    filePatterns: Array.from({length: 40}, (_, i) => `.ext${i}`),
    renderHtml: () => '<div />',
  });

  assert.equal(capped.filePatterns?.length, 30);
});

test('registerArtifact with filePatterns requires workspace.read permission', async () => {
  const h = await createDxHarness();
  const modDir = join(h.userDir, 'ui-only-mod');
  mkdirSync(modDir, {recursive: true});

  writeFileSync(
    join(modDir, 'mod.json'),
    JSON.stringify({
      id: 'ui-only-mod',
      name: 'UI Only Mod',
      description: 'Tries to register a file viewer without workspace.read.',
      host: 'host.ts',
      permissions: ['ui.slots'],
    }),
  );

  writeFileSync(
    join(modDir, 'host.ts'),
    `export default {
      onStart(ctx) {
        ctx.ui.registerArtifact({
          id: 'plain-artifact',
          title: 'Plain Artifact',
          renderHtml: () => '<div>Plain</div>',
        });

        ctx.ui.registerArtifact({
          id: 'file-viewer',
          title: 'File Viewer',
          filePatterns: ['.gltf'],
          renderHtml: () => '<div>Viewer</div>',
        });
      },
    };`,
  );

  await h.manager.start();

  const snap = h.manager.uiSnapshot();
  assert.equal(
    snap.artifacts?.some(a => a.id === 'file-viewer'),
    false,
    'filePatterns artifact should not register without workspace.read',
  );

  const modInfo = h.manager.view().mods.find(m => m.id === 'ui-only-mod');
  assert.match(modInfo?.error ?? '', /workspace\.read/);

  await h.manager.stop();
});

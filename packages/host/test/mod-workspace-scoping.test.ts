import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {mkdirSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {afterEach, test} from 'node:test';

import type {CoreEvent} from '@n8n-werk/protocol';

import {fileStorage} from '../src/data/file-storage.ts';
import {KeyCipher} from '../src/key-cipher.ts';
import {ModManager} from '../src/mods/mod-manager.ts';
import {ModStore} from '../src/mods/mod-store.ts';
import {modAppTool} from '../src/mods/mod-tool.ts';

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'werk-mod-ws-test-'));
  tempDirs.push(dir);

  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, {recursive: true, force: true});
  }
});

async function createHarness(
  bots: Array<{
    id: string;
    name: string;
    job: string;
    threadId: string;
    workspaceId: string;
    projectId?: string;
  }> = [],
) {
  const dataDir = makeTempDir();
  const storage = fileStorage(dataDir);
  const cipher = new KeyCipher(randomBytes(32));
  const store = await ModStore.open(storage.documents, cipher);

  const workspaces = [
    {id: 'ws-alpha', name: 'Alpha', dirs: ['/tmp/alpha']},
    {id: 'ws-beta', name: 'Beta', dirs: ['/tmp/beta']},
  ];

  const threadWorkspaces: Record<string, string> = {
    't-alpha': 'ws-alpha',
    't-beta': 'ws-beta',
  };

  let uiChanges = 0;
  let toolChanges = 0;

  const manager = new ModManager(store, {
    userDir: join(dataDir, 'mods'),
    workspaceRoots: () => [],
    changed: () => {},
    uiChanged: () => {
      uiChanges++;
    },
    workspaces: () => workspaces,
    threads: wsId =>
      Object.entries(threadWorkspaces)
        .filter(([, w]) => !wsId || w === wsId)
        .map(([id, w]) => ({
          id,
          title: id,
          workspaceId: w,
          running: false,
          updatedAt: 1,
        })),
    threadMeta: threadId => {
      const ws = threadWorkspaces[threadId];
      if (!ws) return undefined;

      return {id: threadId, title: threadId, workspaceId: ws, updatedAt: 1};
    },
    allBots: () => bots,
    getBot: id => bots.find(b => b.id === id),
    botOfThread: tid => bots.find(b => b.threadId === tid),
    deliver: () => null,
    draftThread: async () => ({threadId: 'draft-1'}),
    events: () => [],
    running: () => false,
    threadOwner: () => undefined,
    respondApproval: async () => {},
    saveAttachment: async () => {
      throw new Error('unused');
    },
    workspaceDirs: () => [],
  });

  manager.onToolsChanged(() => {
    toolChanges++;
  });

  return {
    dataDir,
    userDir: join(dataDir, 'mods'),
    store,
    manager,
    uiChanges: () => uiChanges,
    toolChanges: () => toolChanges,
  };
}

function writeUserMod(
  userDir: string,
  id: string,
  manifest: Record<string, unknown>,
  hostCode: string,
) {
  const dir = join(userDir, id);
  mkdirSync(dir, {recursive: true});
  writeFileSync(
    join(dir, 'mod.json'),
    JSON.stringify({
      id,
      name: id,
      description: 'Test mod',
      host: 'index.mjs',
      ...manifest,
    }),
  );

  writeFileSync(join(dir, 'index.mjs'), hostCode);
}

test('per-workspace enablement filters tools, prompt hooks, thread events, and thread badges', async () => {
  const h = await createHarness();

  writeUserMod(
    h.userDir,
    'scoped-mod',
    {
      permissions: [
        'agent.tools',
        'threads.prompt',
        'threads.events',
        'ui.slots',
        'workspace.read',
      ],
    },
    `export default {
      onStart(ctx) {
        const events = [];
        const finishes = [];
        const enabledChanges = [];

        ctx.tools.register({
          name: 'ping',
          description: 'Ping with workspace id',
          readOnly: true,
          run: (_input, runCtx) => ({workspaceId: runCtx.workspaceId}),
        });

        ctx.extendThreadPrompt(pCtx => 'prompt:' + pCtx.workspaceId);
        ctx.onThreadEvent((tid) => events.push(tid));
        ctx.onTurnFinished((tid) => finishes.push(tid));
        ctx.workspace.onEnabledChange(ids => enabledChanges.push(ids));

        ctx.ui.setThreadBadge('t-alpha', {label: 'A'});
        ctx.ui.setThreadBadge('t-beta', {label: 'B'});

        ctx.rpc.handle('state', () => ({
          events,
          finishes,
          enabledChanges,
          enabledIds: ctx.workspace.enabledIds(),
          alphaEnabled: ctx.workspace.isEnabled('ws-alpha'),
          betaEnabled: ctx.workspace.isEnabled('ws-beta'),
          listed: ctx.workspace.list().map(w => w.id),
        }));
      },
    };`,
  );

  await h.manager.start();

  // Enabled globally by default.
  assert.equal(h.manager.view().workspaces.length, 2);
  assert.equal(
    h.manager.toolNamespaces({
      threadId: 't-alpha',
      projectId: 'ws-alpha',
      isBot: false,
    }).length,
    1,
  );

  assert.equal(
    h.manager.toolNamespaces({
      threadId: 't-beta',
      projectId: 'ws-beta',
      isBot: false,
    }).length,
    1,
  );

  // Restrict to ws-alpha only.
  const view = h.manager.setWorkspaces('scoped-mod', ['ws-alpha']);
  const modView = view.mods.find(m => m.id === 'scoped-mod')!;
  assert.deepEqual(modView.enabledWorkspaces, ['ws-alpha']);

  // UI snapshot reflects enabledWorkspaces and filters threadBadges by thread workspace.
  const snap = h.manager.uiSnapshot();
  assert.deepEqual(snap.enabledWorkspaces, {'scoped-mod': ['ws-alpha']});
  assert.deepEqual(
    snap.threadBadges.map(b => b.threadId),
    ['t-alpha'],
  );

  // Tools only exposed in ws-alpha.
  const alphaNs = h.manager.toolNamespaces({
    threadId: 't-alpha',
    workspaceId: 'ws-alpha',
    projectId: 'ws-alpha',
    isBot: false,
  });

  const betaNs = h.manager.toolNamespaces({
    threadId: 't-beta',
    workspaceId: 'ws-beta',
    projectId: 'ws-beta',
    isBot: false,
  });

  assert.equal(alphaNs.length, 1);
  assert.equal(betaNs.length, 0);

  // Prompt additions only run in ws-alpha and receive workspaceId.
  assert.deepEqual(
    h.manager.threadPromptAdditions({
      threadId: 't-alpha',
      projectId: 'ws-alpha',
      workspaceDirs: [],
      isBot: false,
    }),
    ['[scoped-mod]\nprompt:ws-alpha'],
  );

  assert.deepEqual(
    h.manager.threadPromptAdditions({
      threadId: 't-beta',
      projectId: 'ws-beta',
      workspaceDirs: [],
      isBot: false,
    }),
    [],
  );

  // Thread events and turn finishes only delivered for ws-alpha.
  const fakeEvent = {type: 'turn.started'} as unknown as CoreEvent;
  h.manager.onThreadEvent('t-alpha', fakeEvent);
  h.manager.onThreadEvent('t-beta', fakeEvent);
  h.manager.onTurnFinished('t-alpha');
  h.manager.onTurnFinished('t-beta');

  const state = (await h.manager.callRpc('scoped-mod', 'state', undefined)) as {
    events: string[];
    finishes: string[];
    enabledChanges: Array<string[] | null>;
    enabledIds: string[] | null;
    alphaEnabled: boolean;
    betaEnabled: boolean;
    listed: string[];
  };

  assert.deepEqual(state.events, ['t-alpha']);
  assert.deepEqual(state.finishes, ['t-alpha']);
  assert.deepEqual(state.enabledChanges, [['ws-alpha']]);
  assert.deepEqual(state.enabledIds, ['ws-alpha']);
  assert.equal(state.alphaEnabled, true);
  assert.equal(state.betaEnabled, false);
  assert.deepEqual(state.listed, ['ws-alpha', 'ws-beta']);

  // Resetting back to all workspaces (null) restores ws-beta.
  h.manager.setWorkspaces('scoped-mod', null);
  assert.equal(
    h.manager.toolNamespaces({
      threadId: 't-beta',
      projectId: 'ws-beta',
      isBot: false,
    }).length,
    1,
  );

  assert.equal(h.manager.uiSnapshot().enabledWorkspaces, undefined);

  await h.manager.stop();
});

test('per-workspace settings overrides and per-workspace storage isolate state with fallback', async () => {
  const h = await createHarness();

  writeUserMod(
    h.userDir,
    'cfg-mod',
    {
      settings: [
        {key: 'channel', type: 'string', label: 'Channel', default: '#general'},
        {key: 'retries', type: 'number', label: 'Retries', default: 2},
      ],
    },
    `export default {
      onStart(ctx) {
        const changes = [];
        ctx.settings.onChange((changed, wsId) => {
          changes.push({changed, workspaceId: wsId ?? null});
        });

        ctx.rpc.handle('readSettings', (wsId) => ({
          get: ctx.settings.get('channel', wsId),
          all: ctx.settings.all(wsId),
          forWs: wsId ? ctx.settings.forWorkspace(wsId).all() : null,
          changes,
        }));

        ctx.rpc.handle('writeStorage', ({wsId, key, val}) => {
          ctx.storage.forWorkspace(wsId).set(key, val);
          return ctx.storage.forWorkspace(wsId).all();
        });

        ctx.rpc.handle('readStorage', (wsId) => ({
          global: ctx.storage.all(),
          ws: ctx.storage.forWorkspace(wsId).all(),
        }));
      },
    };`,
  );

  await h.manager.start();

  // Global override applies to all workspaces without their own override.
  h.manager.setSettings('cfg-mod', {channel: '#alerts'});
  // Workspace-specific override applies only to ws-alpha.
  const viewAfter = h.manager.setSettings(
    'cfg-mod',
    {channel: '#alpha-ops'},
    'ws-alpha',
  );

  assert.deepEqual(
    viewAfter.mods.find(m => m.id === 'cfg-mod')?.workspaceSettings,
    {'ws-alpha': {channel: '#alpha-ops'}},
  );

  const alphaRes = (await h.manager.callRpc(
    'cfg-mod',
    'readSettings',
    'ws-alpha',
  )) as {
    get: string;
    all: Record<string, unknown>;
    forWs: Record<string, unknown>;
    changes: Array<{
      changed: Record<string, unknown>;
      workspaceId: string | null;
    }>;
  };

  const betaRes = (await h.manager.callRpc(
    'cfg-mod',
    'readSettings',
    'ws-beta',
  )) as {
    get: string;
    all: Record<string, unknown>;
  };

  assert.equal(alphaRes.get, '#alpha-ops');
  assert.deepEqual(alphaRes.all, {channel: '#alpha-ops', retries: 2});
  assert.deepEqual(alphaRes.forWs, {channel: '#alpha-ops', retries: 2});
  assert.equal(betaRes.get, '#alerts');
  assert.deepEqual(alphaRes.changes, [
    {changed: {channel: '#alerts'}, workspaceId: null},
    {changed: {channel: '#alpha-ops'}, workspaceId: 'ws-alpha'},
  ]);

  // Resetting ws-alpha override falls back to global setting '#alerts'.
  h.manager.setSettings('cfg-mod', {channel: null}, 'ws-alpha');
  const afterReset = (await h.manager.callRpc(
    'cfg-mod',
    'readSettings',
    'ws-alpha',
  )) as {
    get: string;
  };

  assert.equal(afterReset.get, '#alerts');

  // Per-workspace storage is isolated from global storage and other workspaces.
  await h.manager.callRpc('cfg-mod', 'writeStorage', {
    wsId: 'ws-alpha',
    key: 'cursor',
    val: 42,
  });

  await h.manager.callRpc('cfg-mod', 'writeStorage', {
    wsId: 'ws-beta',
    key: 'cursor',
    val: 99,
  });

  const alphaStore = (await h.manager.callRpc(
    'cfg-mod',
    'readStorage',
    'ws-alpha',
  )) as {
    global: Record<string, unknown>;
    ws: Record<string, unknown>;
  };

  const betaStore = (await h.manager.callRpc(
    'cfg-mod',
    'readStorage',
    'ws-beta',
  )) as {
    global: Record<string, unknown>;
    ws: Record<string, unknown>;
  };

  assert.deepEqual(alphaStore.global, {});
  assert.deepEqual(alphaStore.ws, {cursor: 42});
  assert.deepEqual(betaStore.ws, {cursor: 99});

  await h.manager.stop();
});

test('workspace-targeted status pills and composer banners preserve workspaceId and normalize render context', async () => {
  const h = await createHarness();

  writeUserMod(
    h.userDir,
    'ui-mod',
    {permissions: ['ui.slots']},
    `export default {
      onStart(ctx) {
        ctx.ui.setStatusPill('env', {
          slot: 'windowbar',
          label: 'Staging',
          workspaceId: 'ws-alpha',
        });
        ctx.ui.setComposerBanner('deploy', {
          text: 'Deploy paused',
          tone: 'warn',
          workspaceId: 'ws-alpha',
        });
        ctx.ui.registerCommand({
          id: 'inspect',
          title: 'Inspect context',
          run: renderCtx => renderCtx,
        });
      },
    };`,
  );

  await h.manager.start();

  const snap = h.manager.uiSnapshot();
  assert.equal(snap.statusPills[0]?.workspaceId, 'ws-alpha');
  assert.equal(snap.composerBanners[0]?.workspaceId, 'ws-alpha');

  // Render context normalizes projectId -> workspaceId and workspaceId -> projectId.
  const ctx1 = (await h.manager.runUiAction({
    modId: 'ui-mod',
    kind: 'command',
    itemId: 'inspect',
    context: {workspaceId: 'ws-alpha'},
  })) as {workspaceId?: string; projectId?: string};

  assert.equal(ctx1.workspaceId, 'ws-alpha');
  assert.equal(ctx1.projectId, 'ws-alpha');

  await h.manager.stop();
});

test('host enforces workspace scoping on tool.run, renderUi, runUiAction, and bot events', async () => {
  const h = await createHarness();

  writeUserMod(
    h.userDir,
    'guarded-mod',
    {permissions: ['agent.tools', 'ui.slots', 'bots.events']},
    `export default {
      onStart(ctx) {
        const botEvents = [];
        ctx.onBotEvent(evt => botEvents.push(evt));
        ctx.rpc.handle('botEvents', () => botEvents);
        ctx.tools.register({
          name: 'ping',
          description: 'Ping tool',
          readOnly: true,
          run: () => 'pong',
        });
        ctx.ui.registerPanel({
          id: 'status',
          title: 'Status',
          render: () => ({title: 'Status', spec: {root: 'r', elements: {r: {type: 'Text', props: {text: 'ok'}}}}}),
        });
        ctx.ui.registerCommand({
          id: 'run',
          title: 'Run',
          run: () => 'ran',
        });
      },
    };`,
  );

  await h.manager.start();
  h.manager.setWorkspaces('guarded-mod', ['ws-alpha']);

  // Capture tool while enabled in ws-alpha, then disable mid-turn and verify tool.run rejects.
  const alphaNs = h.manager.toolNamespaces({
    threadId: 't-alpha',
    projectId: 'ws-alpha',
    isBot: false,
  });

  const pingTool = alphaNs[0]?.tools.ping;
  assert.ok(pingTool);

  const okRes = await pingTool.run({}, {
    signal: new AbortController().signal,
  } as never);

  assert.equal(okRes.ok, true);

  h.manager.setWorkspaces('guarded-mod', ['ws-beta']);
  const blockedRes = await pingTool.run({}, {
    signal: new AbortController().signal,
  } as never);

  assert.equal(blockedRes.ok, false);
  assert.match(blockedRes.output, /not enabled in this workspace/i);

  // Host renderUi & runUiAction enforce workspace scoping.
  await assert.rejects(
    () =>
      h.manager.renderUi({
        modId: 'guarded-mod',
        kind: 'panel',
        slotId: 'status',
        context: {workspaceId: 'ws-alpha'},
      }),
    /not enabled in this workspace/i,
  );

  await assert.rejects(
    () =>
      h.manager.runUiAction({
        modId: 'guarded-mod',
        kind: 'command',
        itemId: 'run',
        context: {workspaceId: 'ws-alpha'},
      }),
    /not enabled in this workspace/i,
  );

  // A diagnostic must respect the caller's workspace, not only its sample data.
  const blocked = await modAppTool(h.manager, {workspaceId: 'ws-alpha'}).run(
    {action: 'check', id: 'guarded-mod', context: {workspaceId: 'ws-beta'}},
    {signal: new AbortController().signal} as never,
  );
  assert.equal(blocked.ok, false);
  assert.match(blocked.output, /not enabled in this workspace/i);
  const diag = await h.manager.renderUi(
    {
      modId: 'guarded-mod',
      kind: 'panel',
      slotId: 'status',
      context: {workspaceId: 'ws-beta'},
    },
    {diagnostic: true},
  );

  assert.equal(diag.kind, 'view');

  // Enabled workspace succeeds.
  const betaAction = await h.manager.runUiAction({
    modId: 'guarded-mod',
    kind: 'command',
    itemId: 'run',
    context: {workspaceId: 'ws-beta'},
  });

  assert.equal(betaAction, 'ran');

  // Bot events: scoped to ws-beta only; removed without projectId does not leak.
  h.manager.onBotEvent({type: 'removed', botId: 'b1', projectId: 'ws-alpha'});
  h.manager.onBotEvent({type: 'removed', botId: 'b2'});
  h.manager.onBotEvent({type: 'removed', botId: 'b3', projectId: 'ws-beta'});
  const events = (await h.manager.callRpc(
    'guarded-mod',
    'botEvents',
    undefined,
  )) as Array<{botId: string}>;

  assert.deepEqual(
    events.map(e => e.botId),
    ['b3'],
  );

  await h.manager.stop();
});

test('onWorkspaceDeleted prunes enablement/settings/storage, setWorkspaces deduplicates no-op, and setSettings rejects blank workspaceId', async () => {
  const h = await createHarness();

  writeUserMod(
    h.userDir,
    'prune-mod',
    {
      permissions: ['workspace.read'],
      settings: [{key: 'env', label: 'Env', type: 'string', default: 'dev'}],
    },
    `export default {
      onStart(ctx) {
        let starts = (ctx.storage.get('starts') ?? 0) + 1;
        ctx.storage.set('starts', starts);
        const changes = [];
        const settingChanges = [];
        const startupScope=ctx.workspace.enabledIds();
        ctx.rpc.handle('startupScope',()=>startupScope);
        const off = ctx.workspace.onEnabledChange(ids => changes.push(ids));
        ctx.settings.onChange((changed, wsId) => settingChanges.push({changed, wsId}));
        ctx.rpc.handle('starts', () => starts);
        ctx.rpc.handle('changes', () => changes);
        ctx.rpc.handle('settingChanges', () => settingChanges);
        ctx.rpc.handle('unsub', () => { off(); return true; });
        ctx.rpc.handle('writeWs', wsId => {
          ctx.storage.forWorkspace(wsId).set('k', 'v');
          return ctx.storage.forWorkspace(wsId).all();
        });
        ctx.rpc.handle('readWs', wsId => ctx.storage.forWorkspace(wsId).all());
      },
    };`,
  );

  await h.manager.start();
  h.manager.setWorkspaces('prune-mod', ['ws-alpha', 'ws-beta']);
  // Calling setWorkspaces with identical normalized list is a no-op (no duplicate handler call).
  h.manager.setWorkspaces('prune-mod', ['ws-alpha', 'ws-beta']);
  const changes1 = (await h.manager.callRpc(
    'prune-mod',
    'changes',
    undefined,
  )) as Array<string[] | null>;

  assert.equal(changes1.length, 1);

  // Blank workspaceId is rejected instead of falling back to global settings.
  assert.throws(
    () => h.manager.setSettings('prune-mod', {env: 'prod'}, '   '),
    /workspaceId/i,
  );

  // Setting override + reset passes fallback default to onChange.
  h.manager.setSettings('prune-mod', {env: 'staging'}, 'ws-alpha');
  h.manager.setSettings('prune-mod', {env: null}, 'ws-alpha');
  const sChanges = (await h.manager.callRpc(
    'prune-mod',
    'settingChanges',
    undefined,
  )) as Array<{
    changed: Record<string, unknown>;
    wsId?: string;
  }>;

  assert.deepEqual(sChanges, [
    {changed: {env: 'staging'}, wsId: 'ws-alpha'},
    {changed: {env: 'dev'}, wsId: 'ws-alpha'},
  ]);

  // Write override + storage in ws-alpha, then delete ws-alpha.
  h.manager.setSettings('prune-mod', {env: 'alpha-only'}, 'ws-alpha');
  await h.manager.callRpc('prune-mod', 'writeWs', 'ws-alpha');
  h.manager.onWorkspaceDeleted('ws-alpha');

  const view = h.manager.view().mods.find(m => m.id === 'prune-mod')!;
  assert.deepEqual(view.enabledWorkspaces, ['ws-beta']);
  assert.equal(view.workspaceSettings, undefined);
  assert.deepEqual(
    await h.manager.callRpc('prune-mod', 'readWs', 'ws-alpha'),
    {},
  );

  // Unsubscribe stops further onEnabledChange notifications.
  await h.manager.callRpc('prune-mod', 'unsub', undefined);
  h.manager.setWorkspaces('prune-mod', null);
  const changes2 = (await h.manager.callRpc(
    'prune-mod',
    'changes',
    undefined,
  )) as Array<string[] | null>;

  assert.equal(changes2.length, 2);

  // werk_mods tool: list shows Workspaces, enable validates unknown workspaceIds and avoids restart.
  const tool = modAppTool(h.manager);
  const sig = {signal: new AbortController().signal} as never;
  const listOut = await tool.run({action: 'list'}, sig);
  assert.equal(listOut.ok, true);
  assert.match(
    listOut.output,
    /Workspaces: Alpha \(ws-alpha\), Beta \(ws-beta\)/,
  );

  const badEnable = await tool.run(
    {action: 'enable', id: 'prune-mod', workspaceIds: ['ws-nonexistent']},
    sig,
  );

  assert.equal(badEnable.ok, false);
  assert.match(badEnable.output, /Unknown workspace id/i);

  const startsBefore = await h.manager.callRpc(
    'prune-mod',
    'starts',
    undefined,
  );

  const blankEnable = await tool.run(
    {action: 'enable', id: 'prune-mod', workspaceIds: ['   ']},
    sig,
  );

  assert.equal(blankEnable.ok, false);
  assert.match(blankEnable.output, /non-empty workspace id/i);

  const goodEnable = await tool.run(
    {action: 'enable', id: 'prune-mod', workspaceIds: ['ws-beta']},
    sig,
  );

  assert.equal(goodEnable.ok, true);
  const startsAfter = await h.manager.callRpc('prune-mod', 'starts', undefined);
  assert.equal(startsAfter, startsBefore);

  // RPC workspace enforcement: direct callRpc and werk_mods rpc reject disabled workspaces.
  await assert.rejects(
    () => h.manager.callRpc('prune-mod', 'starts', undefined, 'ws-alpha'),
    /not enabled in this workspace/i,
  );

  assert.equal(
    await h.manager.callRpc('prune-mod', 'starts', undefined, 'ws-beta'),
    startsBefore,
  );

  const alphaTool = modAppTool(h.manager, {workspaceId: 'ws-alpha'});
  const blockedRpc = await alphaTool.run(
    {action: 'rpc', id: 'prune-mod', method: 'starts'},
    sig,
  );

  assert.equal(blockedRpc.ok, false);
  assert.match(blockedRpc.output, /not enabled in this workspace/i);

  const betaTool = modAppTool(h.manager, {workspaceId: 'ws-beta'});
  const okRpc = await betaTool.run(
    {action: 'rpc', id: 'prune-mod', method: 'starts'},
    sig,
  );

  assert.equal(okRpc.ok, true);

  // Prototype-pollution keys are rejected by setSettings.
  assert.throws(
    () => h.manager.setSettings('prune-mod', {env: 'evil'}, '__proto__'),
    /invalid|forbidden|must/i,
  );

  assert.throws(
    () => h.manager.setSettings('prune-mod', {env: 'evil'}, 'constructor'),
    /invalid|forbidden|must/i,
  );

  // Deleting the last remaining enabled workspace leaves enabledWorkspaces as [] (not undefined).
  h.manager.onWorkspaceDeleted('ws-beta');
  const afterLastDelete = h.manager
    .view()
    .mods.find(m => m.id === 'prune-mod')!;

  assert.deepEqual(afterLastDelete.enabledWorkspaces, []);
  assert.equal(h.manager.isEnabledForWorkspace('prune-mod', 'ws-alpha'), false);

  await h.manager.setEnabled('prune-mod', false);
  const restart = await tool.run(
    {action: 'enable', id: 'prune-mod', workspaceIds: ['ws-alpha']},
    sig,
  );
  assert.equal(restart.ok, true);
  assert.deepEqual(
    await h.manager.callRpc('prune-mod', 'startupScope', undefined),
    ['ws-alpha'],
  );

  await h.manager.stop();
});

test('bot projects are selectable in view().workspaces and werk_mods enable, enabling bot hooks and tools', async () => {
  const botInfo = {
    id: 'bot-1',
    name: 'Release Bot',
    job: 'Manage releases',
    threadId: 'thread-bot-1',
    workspaceId: 'proj-bot-1',
    projectId: 'proj-bot-1',
  };

  const h = await createHarness([botInfo]);

  writeUserMod(
    h.userDir,
    'bot-scoped-mod',
    {permissions: ['agent.tools', 'bots.events', 'bots.prompt']},
    `export default {
      onStart(ctx) {
        const events = [];
        ctx.onBotEvent(e => events.push(e.type));
        ctx.extendBotPrompt(bot => 'bot-mod:' + bot.id);
        ctx.tools.register({
          name: 'bot_ping',
          description: 'Ping from bot',
          readOnly: true,
          run: () => 'pong',
        });
        ctx.rpc.handle('events', () => events);
      },
    };`,
  );

  await h.manager.start();

  // Bot appears in view().workspaces with isBot: true.
  const view = h.manager.view();
  const botOption = view.workspaces.find(w => w.id === 'proj-bot-1');
  assert.deepEqual(botOption, {
    id: 'proj-bot-1',
    name: 'Release Bot',
    isBot: true,
  });

  // werk_mods enable accepts the bot's projectId.
  const tool = modAppTool(h.manager);
  const sig = {signal: new AbortController().signal} as never;
  const listOut = await tool.run({action: 'list'}, sig);
  assert.match(listOut.output, /Release Bot \[bot\] \(proj-bot-1\)/);

  const enableOut = await tool.run(
    {action: 'enable', id: 'bot-scoped-mod', workspaceIds: ['proj-bot-1']},
    sig,
  );

  assert.equal(enableOut.ok, true);

  // Bot hooks, prompt additions, and tools work when scoped to the bot's projectId.
  h.manager.onBotEvent({type: 'updated', bot: botInfo});
  const events = await h.manager.callRpc(
    'bot-scoped-mod',
    'events',
    undefined,
    'proj-bot-1',
  );

  assert.deepEqual(events, ['updated']);

  const prompt = h.manager.botPromptAdditions(botInfo);
  assert.deepEqual(prompt.sections, ['bot-mod:bot-1']);

  const botNs = h.manager.toolNamespaces({
    threadId: 'thread-bot-1',
    workspaceId: 'proj-bot-1',
    projectId: 'proj-bot-1',
    isBot: true,
  });

  assert.equal(botNs.length, 1);

  const alphaNs = h.manager.toolNamespaces({
    threadId: 't-alpha',
    projectId: 'ws-alpha',
    workspaceId: 'ws-alpha',
    isBot: false,
  });

  assert.equal(alphaNs.length, 0);

  await h.manager.stop();
});

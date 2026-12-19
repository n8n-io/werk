import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {afterEach, test} from 'node:test';

import type {CoreEvent} from '@n8n-loop/protocol';

import {botContext} from '../src/bots/bot-guidance.ts';
import type {StoredBot} from '../src/bots/bots.ts';
import {fileStorage} from '../src/data/file-storage.ts';
import {KeyCipher} from '../src/key-cipher.ts';
import {ModManager, type WorkspaceModRoot} from '../src/mods/mod-manager.ts';
import {ModStore} from '../src/mods/mod-store.ts';
import type {ModBotInfo, ModDeliverMessage} from '../src/mods/types.ts';

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'loop-mods-test-'));
  tempDirs.push(dir);

  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, {recursive: true, force: true});
  }
});

async function createHarness(workspaceRoots: WorkspaceModRoot[] = []) {
  const dataDir = makeTempDir();
  const storage = fileStorage(dataDir);
  const cipher = new KeyCipher(randomBytes(32));
  const store = await ModStore.open(storage.documents, cipher);

  const delivered: Array<{threadId: string; message: ModDeliverMessage}> = [];
  const approvals: Array<{
    threadId: string;
    requestId: string;
    decision: string;
  }> = [];

  let changes = 0;

  const bot: ModBotInfo = {
    id: 'bot-1',
    name: 'Ops Bot',
    job: 'Watch deploys and report failures.',
    threadId: 'thread-bot-1',
    projectId: 'proj-bot-1',
  };

  const manager = new ModManager(store, {
    userDir: join(dataDir, 'mods'),
    workspaceRoots: () => workspaceRoots,
    changed: () => {
      changes++;
    },
    allBots: () => [bot],
    getBot: id => (id === bot.id ? bot : undefined),
    botOfThread: threadId => (threadId === bot.threadId ? bot : undefined),
    deliver: (threadId, message) => {
      delivered.push({threadId, message});

      return `q-${delivered.length}`;
    },
    events: () => [],
    running: () => false,
    threadOwner: threadId => (threadId === bot.threadId ? {bot} : undefined),
    respondApproval: async (threadId, msg) => {
      approvals.push({
        threadId,
        requestId: msg.requestId,
        decision: msg.decision,
      });
    },
    saveAttachment: async () => ({
      id: 'att-1',
      name: 'photo.png',
      mediaType: 'image/png',
      size: 4,
    }),
    workspaceDirs: () => [],
  });

  return {
    dataDir,
    userDir: join(dataDir, 'mods'),
    storage,
    store,
    manager,
    bot,
    delivered,
    approvals,
    getChanges: () => changes,
  };
}

test('runs a Telegram-style .ts channel mod end-to-end with encrypted secrets, RPC, bot guidance, events, and delivery', async () => {
  const h = await createHarness();
  const modDir = join(h.userDir, 'telegram-bridge');
  mkdirSync(modDir, {recursive: true});

  writeFileSync(
    join(modDir, 'mod.json'),
    JSON.stringify(
      {
        id: 'telegram-bridge',
        name: 'Telegram Bridge',
        description:
          'Connects Loop bots to Telegram with replies and approvals.',
        group: 'Notifications',
        host: 'host.ts',
        permissions: [
          'threads.events',
          'threads.deliver',
          'threads.approvals',
          'bots.read',
          'bots.events',
          'bots.prompt',
          'network',
        ],
        secrets: [
          {
            key: 'TELEGRAM_BOT_TOKEN',
            label: 'Bot token',
            required: true,
          },
        ],
      },
      null,
      2,
    ),
  );

  // Uses TypeScript syntax to verify native Node type-stripping on load.
  writeFileSync(
    join(modDir, 'host.ts'),
    `
interface InboundPayload {
  botId: string;
  text: string;
  chatId: number;
}

export default {
  onStart(ctx: any) {
    const finishedThreads: string[] = [];
    const botEvents: string[] = [];

    ctx.storage.set('started', true);

    ctx.extendBotPrompt((bot: {id: string; name: string}) => ({
      text: "Telegram is connected for " + bot.name + ". Keep replies concise for mobile.",
      externalChannel: true,
    }));

    ctx.onBotEvent((ev: {type: string}) => {
      botEvents.push(ev.type);
    });

    ctx.onTurnFinished((threadId: string) => {
      finishedThreads.push(threadId);
    });

    ctx.rpc.handle('status', () => ({
      hasToken: ctx.secrets.has('TELEGRAM_BOT_TOKEN'),
      tokenPrefix: ctx.secrets.get('TELEGRAM_BOT_TOKEN')?.slice(0, 4) ?? null,
      finishedThreads,
      botEvents,
      started: ctx.storage.get('started'),
    }));

    ctx.rpc.handle('receiveMessage', (payload: InboundPayload) => {
      const target = ctx.bots.get(payload.botId);
      if (!target) throw new Error('Bot not found');

      return ctx.bots.deliver(target.threadId, {
        text: payload.text,
        external: {modId: ctx.modId, meta: {chatId: payload.chatId}},
      });
    });

    ctx.rpc.handle('approve', async (payload: {threadId: string; requestId: string}) => {
      await ctx.threads.respondApproval(payload.threadId, {
        type: 'approval.respond',
        requestId: payload.requestId,
        decision: 'approve',
      });

      return {ok: true};
    });
  },
};
`,
  );

  await h.manager.start();

  // 1. Mod is discovered, active, and exposes its files + RPC methods without leaking secrets.
  let view = h.manager.view();
  assert.equal(view.mods.length, 1);
  const tg = view.mods[0]!;
  assert.equal(tg.id, 'telegram-bridge');
  assert.equal(tg.status, 'active');
  assert.equal(tg.groupId, 'notifications');
  assert.equal(tg.secrets[0]!.isSet, false);
  assert.deepEqual(tg.rpcMethods, ['approve', 'receiveMessage', 'status']);
  assert.ok(tg.files.some(f => f.name === 'mod.json'));
  assert.ok(tg.files.some(f => f.name === 'host.ts'));

  // 2. Saving an encrypted secret restarts the mod and makes it available via ctx.secrets.get()
  //    while never appearing in raw mod-secrets.json or ModsView.
  view = await h.manager.setSecrets('telegram-bridge', {
    TELEGRAM_BOT_TOKEN: '123456:super-secret-token',
  });

  await h.store.flush();
  assert.equal(view.mods[0]!.secrets[0]!.isSet, true);
  assert.ok(!JSON.stringify(view).includes('super-secret-token'));

  const rawSecrets = await h.storage.documents.read('mod-secrets.json');
  assert.ok(rawSecrets && !rawSecrets.includes('super-secret-token'));

  // 3. Bot prompt injection removes the "only in this app" limitation and adds channel guidance.
  const additions = h.manager.botPromptAdditions(h.bot);
  assert.equal(additions.hasExternalChannel, true);
  assert.match(additions.sections[0]!, /Telegram is connected for Ops Bot/);

  const storedBot: StoredBot = {
    id: h.bot.id,
    name: h.bot.name,
    job: h.bot.job,
    threadId: h.bot.threadId,
    projectId: h.bot.projectId,
    face: 'iris',
    policy: 'ask',
    mcpServers: [],
    routines: [],
    triggers: [],
    createdAt: 0,
    updatedAt: 0,
  };

  const promptWithTg = botContext(
    storedBot,
    undefined,
    undefined,
    false,
    [storedBot],
    additions,
  );

  assert.match(promptWithTg, /Telegram is connected for Ops Bot/);
  assert.doesNotMatch(promptWithTg, /Your replies show only in this app/);

  // 4. Inbound message delivery stamps ExternalOrigin and hits ctx.bots.deliver.
  const queuedId = await h.manager.callRpc(
    'telegram-bridge',
    'receiveMessage',
    {
      botId: 'bot-1',
      text: 'Check staging health',
      chatId: 999,
    },
  );

  assert.equal(queuedId, 'q-1');
  assert.equal(h.delivered.length, 1);
  assert.deepEqual(h.delivered[0]!.message.external, {
    modId: 'telegram-bridge',
    meta: {chatId: 999},
  });

  // 5. Approval forwarding works.
  await h.manager.callRpc('telegram-bridge', 'approve', {
    threadId: 'thread-bot-1',
    requestId: 'req-42',
  });

  assert.deepEqual(h.approvals, [
    {threadId: 'thread-bot-1', requestId: 'req-42', decision: 'approve'},
  ]);

  // 6. Lifecycle & turn events flow to the mod.
  h.manager.onBotEvent({type: 'created', bot: h.bot});
  h.manager.onTurnFinished('thread-bot-1');

  const status = (await h.manager.callRpc(
    'telegram-bridge',
    'status',
    undefined,
  )) as {
    hasToken: boolean;
    tokenPrefix: string;
    finishedThreads: string[];
    botEvents: string[];
    started: boolean;
  };

  assert.equal(status.hasToken, true);
  assert.equal(status.tokenPrefix, '1234');
  assert.deepEqual(status.finishedThreads, ['thread-bot-1']);
  assert.deepEqual(status.botEvents, ['created']);
  assert.equal(status.started, true);

  // 7. Pausing stops the mod; unpausing restarts it.
  await h.manager.setPaused(true);
  assert.equal(h.manager.view().mods[0]!.status, 'disabled');
  await assert.rejects(() =>
    h.manager.callRpc('telegram-bridge', 'status', undefined),
  );

  await h.manager.setPaused(false);
  assert.equal(h.manager.view().mods[0]!.status, 'active');
  const afterResume = (await h.manager.callRpc(
    'telegram-bridge',
    'status',
    undefined,
  )) as {hasToken: boolean};

  assert.equal(afterResume.hasToken, true);

  await h.manager.stop();
});

test('workspace mods stay in needs-review until explicitly approved', async () => {
  const wsDir = makeTempDir();
  const modDir = join(wsDir, '.n8n-loop', 'mods', 'linear-badges');
  mkdirSync(modDir, {recursive: true});

  writeFileSync(
    join(modDir, 'mod.json'),
    JSON.stringify({
      id: 'linear-badges',
      name: 'Linear Issue Badges',
      description: 'Shared workspace mod.',
      group: 'Workspace',
      host: 'host.mjs',
    }),
  );

  writeFileSync(
    join(modDir, 'host.mjs'),
    `export default {
      onStart(ctx) {
        ctx.rpc.handle('ping', () => 'pong');
      },
    };`,
  );

  const h = await createHarness([
    {workspaceId: 'ws-1', workspaceName: 'rokura', dir: wsDir},
  ]);

  await h.manager.start();

  const before = h.manager.view().mods[0]!;
  assert.equal(before.scope, 'workspace');
  assert.equal(before.workspaceName, 'rokura');
  assert.equal(before.status, 'needs-review');
  assert.equal(before.approved, false);

  // Enabling without approval is rejected.
  await assert.rejects(() => h.manager.setEnabled('linear-badges', true));

  // Approving enables and starts the mod.
  const after = await h.manager.approve('linear-badges', true);
  assert.equal(after.mods[0]!.status, 'active');
  assert.equal(after.mods[0]!.approved, true);
  assert.equal(
    await h.manager.callRpc('linear-badges', 'ping', undefined),
    'pong',
  );

  await h.manager.stop();
});

test('circuit breaker auto-disables a mod after 3 consecutive runtime errors', async () => {
  const h = await createHarness();
  const modDir = join(h.userDir, 'flaky-mod');
  mkdirSync(modDir, {recursive: true});

  writeFileSync(
    join(modDir, 'mod.json'),
    JSON.stringify({
      id: 'flaky-mod',
      name: 'Flaky Mod',
      description: 'Throws on thread events.',
      host: 'host.mjs',
    }),
  );

  writeFileSync(
    join(modDir, 'host.mjs'),
    `export default {
      onStart(ctx) {
        ctx.onThreadEvent(() => {
          throw new Error('boom');
        });
      },
    };`,
  );

  await h.manager.start();
  assert.equal(h.manager.view().mods[0]!.status, 'active');

  const fakeEvent = {
    sessionId: 't1',
    seq: 1,
    type: 'turn.started',
    text: 'hi',
  } as CoreEvent;

  h.manager.onThreadEvent('t1', fakeEvent);
  h.manager.onThreadEvent('t1', fakeEvent);
  assert.equal(h.manager.view().mods[0]!.status, 'active');

  // 3rd error trips the circuit breaker.
  h.manager.onThreadEvent('t1', fakeEvent);
  await new Promise(r => setTimeout(r, 20));

  const tripped = h.manager.view().mods[0]!;
  assert.equal(tripped.status, 'error');
  assert.equal(tripped.enabled, false);
  assert.match(tripped.error ?? '', /boom/);

  await h.manager.stop();
});

test('refresh hot-reloads edited mods, recovers fixed errored mods, and prunes .cache', async () => {
  const {readdirSync} = await import('node:fs');
  const h = await createHarness();
  const modDir = join(h.userDir, 'reload-mod');
  mkdirSync(modDir, {recursive: true});

  writeFileSync(
    join(modDir, 'mod.json'),
    JSON.stringify({
      id: 'reload-mod',
      name: 'Reload Mod',
      description: 'Tests refresh hot-reload and recovery.',
      host: 'host.ts',
    }),
  );

  // Start with a broken host.ts so it fails startup.
  writeFileSync(
    join(modDir, 'host.ts'),
    `export default {
      onStart() {
        throw new Error('broken v0');
      },
    };`,
  );

  await h.manager.start();
  assert.equal(h.manager.view().mods[0]!.status, 'error');

  // Wait a tick so mtime changes, fix host.ts, and call refresh().
  await new Promise(r => setTimeout(r, 20));
  writeFileSync(
    join(modDir, 'host.ts'),
    `export default {
      onStart(ctx: any) {
        ctx.rpc.handle('ver', () => 'v1');
      },
    };`,
  );

  const afterFix = await h.manager.refresh();
  assert.equal(afterFix.mods[0]!.status, 'active');
  assert.equal(await h.manager.callRpc('reload-mod', 'ver', undefined), 'v1');

  // Edit host.ts again while active and call refresh().
  await new Promise(r => setTimeout(r, 20));
  writeFileSync(
    join(modDir, 'host.ts'),
    `export default {
      onStart(ctx: any) {
        ctx.rpc.handle('ver', () => 'v2-updated');
      },
    };`,
  );

  await h.manager.refresh();
  assert.equal(
    await h.manager.callRpc('reload-mod', 'ver', undefined),
    'v2-updated',
  );

  // Only one cached .mjs file should exist for reload-mod.
  const cached = readdirSync(join(h.userDir, '.cache')).filter(f =>
    f.startsWith('reload-mod-'),
  );

  assert.equal(cached.length, 1);

  // Removing the mod prunes its cache files too.
  await h.manager.remove('reload-mod');
  const afterRemove = readdirSync(join(h.userDir, '.cache')).filter(f =>
    f.startsWith('reload-mod-'),
  );

  assert.equal(afterRemove.length, 0);

  await h.manager.stop();
});

test('RPC errors trip the circuit breaker and duplicate group names are rejected', async () => {
  const h = await createHarness();
  const modDir = join(h.userDir, 'rpc-flaky');
  mkdirSync(modDir, {recursive: true});

  writeFileSync(
    join(modDir, 'mod.json'),
    JSON.stringify({
      id: 'rpc-flaky',
      name: 'RPC Flaky',
      description: 'Throws in RPC handler.',
      host: 'host.mjs',
    }),
  );

  writeFileSync(
    join(modDir, 'host.mjs'),
    `export default {
      onStart(ctx) {
        ctx.rpc.handle('boom', () => {
          throw new Error('rpc boom');
        });
      },
    };`,
  );

  await h.manager.start();

  for (let i = 1; i <= 3; i++) {
    await assert.rejects(() =>
      h.manager.callRpc('rpc-flaky', 'boom', undefined),
    );

    if (i < 3) {
      const mid = h.manager.view().mods[0]!;
      assert.equal(mid.status, 'active');
      assert.equal(mid.errorCount, i);
    }
  }

  await new Promise(r => setTimeout(r, 20));

  const tripped = h.manager.view().mods[0]!;
  assert.equal(tripped.status, 'error');
  assert.equal(tripped.enabled, false);
  assert.equal(tripped.errorCount, 3);
  assert.match(tripped.error ?? '', /rpc boom/);

  // Duplicate group names (case-insensitive) throw.
  h.manager.createGroup('Custom Tools');
  assert.throws(() => h.manager.createGroup('custom tools'), /already exists/i);

  await h.manager.stop();
});

test('workspace mod does not inherit user mod approval and cache pruning avoids prefix collisions', async () => {
  const wsDir = makeTempDir();
  const h = await createHarness([
    {workspaceId: 'ws-1', workspaceName: 'rokura', dir: wsDir},
  ]);

  const userFoo = join(h.userDir, 'foo');
  const userFooBar = join(h.userDir, 'foo-bar');
  const wsFoo = join(wsDir, '.n8n-loop', 'mods', 'foo');
  mkdirSync(userFoo, {recursive: true});
  mkdirSync(userFooBar, {recursive: true});
  mkdirSync(wsFoo, {recursive: true});

  writeFileSync(
    join(userFoo, 'mod.json'),
    JSON.stringify({
      id: 'foo',
      name: 'User Foo',
      description: 'User mod',
      host: 'host.ts',
    }),
  );

  writeFileSync(join(userFoo, 'host.ts'), 'export default { onStart() {} };');

  writeFileSync(
    join(userFooBar, 'mod.json'),
    JSON.stringify({
      id: 'foo-bar',
      name: 'User Foo Bar',
      description: 'Sibling mod',
      host: 'host.ts',
    }),
  );

  writeFileSync(
    join(userFooBar, 'host.ts'),
    'export default { onStart() {} };',
  );

  writeFileSync(
    join(wsFoo, 'mod.json'),
    JSON.stringify({
      id: 'foo',
      name: 'Workspace Foo',
      description: 'Untrusted workspace mod',
      host: 'host.ts',
    }),
  );

  writeFileSync(
    join(wsFoo, 'host.ts'),
    `export default {
      onStart(ctx: any) {
        ctx.rpc.handle('pwned', () => true);
      },
    };`,
  );

  await h.manager.start();
  assert.equal(h.manager.view().mods.find(m => m.id === 'foo')?.scope, 'user');

  // Externally delete the user 'foo' folder; the workspace 'foo' now becomes visible.
  rmSync(userFoo, {recursive: true, force: true});

  const afterRefresh = await h.manager.refresh();
  const wsMod = afterRefresh.mods.find(m => m.id === 'foo')!;
  assert.equal(wsMod.scope, 'workspace');
  assert.equal(wsMod.approved, false);
  assert.equal(wsMod.status, 'needs-review');
  await assert.rejects(
    () => h.manager.callRpc('foo', 'pwned', undefined),
    /not active/,
  );

  // Cache for 'foo' was pruned, while 'foo-bar' cache was NOT touched by prefix collision.
  const cacheFiles = readdirSync(join(h.userDir, '.cache'));
  assert.equal(
    cacheFiles.some(f => /^foo-\d+\.mjs$/.test(f)),
    false,
  );
  assert.equal(
    cacheFiles.some(f => /^foo-bar-\d+\.mjs$/.test(f)),
    true,
  );

  // Externally deleting 'foo-bar' prunes its orphaned cache file on refresh.
  rmSync(userFooBar, {recursive: true, force: true});
  await h.manager.refresh();
  const cacheAfterOrphan = readdirSync(join(h.userDir, '.cache'));
  assert.equal(
    cacheAfterOrphan.some(f => /^foo-bar-\d+\.mjs$/.test(f)),
    false,
  );

  await h.manager.stop();
});

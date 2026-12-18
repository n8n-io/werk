import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {mkdirSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs';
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

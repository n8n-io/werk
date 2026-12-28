import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {mkdirSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {afterEach, describe, test} from 'node:test';

import type {BotInput} from '@n8n-werk/protocol/host-api/bots';
import {ModTriggerEventSpec} from '@n8n-werk/protocol/host-api/mods';
import {
  ModWhen,
  type TriggerEvent,
  describeTrigger,
  triggerMatches,
} from '@n8n-werk/protocol/host-api/triggers';

import {botContext} from '../src/bots/bot-guidance.ts';
import {botSettingsTools} from '../src/bots/bot-settings-tool.ts';
import {Bots} from '../src/bots/bots.ts';
import {fileStorage} from '../src/data/file-storage.ts';
import {MemoryDocuments} from '../src/data/memory-storage.ts';
import {KeyCipher} from '../src/key-cipher.ts';
import {ModManager} from '../src/mods/mod-manager.ts';
import {ModStore} from '../src/mods/mod-store.ts';
import type {OutgoingMessage} from '../src/threads/message-queue.ts';
import {ModTriggerSource} from '../src/triggers/mod-source.ts';
import {TriggerHub} from '../src/triggers/trigger-hub.ts';

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'werk-mod-triggers-'));
  tempDirs.push(dir);

  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, {recursive: true, force: true});
  }
});

function writeMod(
  userModsDir: string,
  id: string,
  manifest: Record<string, unknown>,
  hostCode: string,
) {
  const dir = join(userModsDir, id);
  mkdirSync(dir, {recursive: true});
  writeFileSync(
    join(dir, 'mod.json'),
    JSON.stringify(
      {id, description: 'Test mod', host: 'host.ts', ...manifest},
      null,
      2,
    ),
  );

  writeFileSync(join(dir, 'host.ts'), hostCode);
}

async function createPipeline() {
  const dataDir = makeTempDir();
  const userModsDir = join(dataDir, 'mods');
  mkdirSync(userModsDir, {recursive: true});

  const storage = fileStorage(dataDir);
  const cipher = new KeyCipher(randomBytes(32));
  const store = await ModStore.open(storage.documents, cipher);

  const modTriggers = new ModTriggerSource();
  const posted: Array<{threadId: string; message: OutgoingMessage}> = [];
  let placeCounter = 0;
  let now = Date.now();

  const managerRef: {current?: ModManager} = {};

  const bots = await Bots.open({
    documents: new MemoryDocuments(),
    allowTrigger: (bot, event) =>
      event.source !== 'mod' ||
      (managerRef.current?.isEnabledForBot(event.modId, bot) ?? true),
    makePlace: () => {
      placeCounter++;

      return {
        workspaceId: `proj-bot-${placeCounter}`,
        threadId: `thread-bot-${placeCounter}`,
      };
    },
    syncPlace: () => {},
    removePlace: () => {},
    busy: () => false,
    send: () => assert.fail('triggers post, never send'),
    post: (threadId, message) => {
      posted.push({threadId, message});
    },
    events: () => [],
    thread: () => undefined,
    changed: () => {},
    now: () => now,
  });

  const hub = new TriggerHub(event => bots.onTrigger(event));
  hub.add(modTriggers);
  hub.start();

  const manager = new ModManager(store, {
    userDir: userModsDir,
    workspaceRoots: () => [],
    changed: () => {},
    allBots: () => [],
    getBot: () => undefined,
    botOfThread: () => undefined,
    deliver: () => 'q-1',
    draftThread: () => {},
    events: () => [],
    running: () => false,
    threadOwner: () => undefined,
    respondApproval: async () => {},
    saveAttachment: async () => ({
      id: 'att-1',
      name: 'a.txt',
      mediaType: 'text/plain',
      size: 1,
    }),
    workspaceDirs: () => [],
    workspaces: () => [],
    threads: () => [],
    emitTrigger: event => modTriggers.emit(event),
  });

  managerRef.current = manager;

  return {
    dataDir,
    userModsDir,
    store,
    manager,
    bots,
    hub,
    modTriggers,
    posted,
    advanceNow: (ms: number) => {
      now += ms;
    },
  };
}

describe('Mod trigger protocol schemas & matching', () => {
  test('validates ModWhenSchema and ModTriggerEventSpecSchema', () => {
    assert.equal(
      ModWhen.safeParse({
        source: 'mod',
        modId: 'deploy-watch',
        event: 'deploy.failed',
        match: {env: ['prod']},
      }).success,
      true,
    );

    assert.equal(
      ModWhen.safeParse({
        source: 'mod',
        modId: 'Bad Id!',
        event: 'deploy.failed',
      }).success,
      false,
    );

    assert.equal(
      ModWhen.safeParse({
        source: 'mod',
        modId: 'deploy-watch',
        event: 'bad event!',
      }).success,
      false,
    );

    assert.equal(
      ModTriggerEventSpec.safeParse({
        id: 'deploy.failed',
        label: 'Deploy failed',
        description: 'Fires when a deployment exits non-zero.',
        fields: [
          {
            key: 'env',
            label: 'Environment',
            any: 'Any environment',
            options: [
              {value: 'staging', label: 'Staging'},
              {value: 'prod', label: 'Production'},
            ],
          },
        ],
        example: 'Inspect the logs and post a short triage note.',
      }).success,
      true,
    );
  });

  test('triggerMatches matches mod source, modId, event, and field filters', () => {
    const ev: TriggerEvent = {
      source: 'mod',
      modId: 'deploy-watch',
      type: 'deploy.failed',
      at: 1000,
      fields: {env: 'prod', severity: 'critical'},
      summary: 'Production deploy failed',
      details: [{label: 'Service', value: 'api'}],
    };

    assert.equal(
      triggerMatches(
        {source: 'mod', modId: 'deploy-watch', event: 'deploy.failed'},
        ev,
      ),
      true,
    );

    assert.equal(
      triggerMatches(
        {
          source: 'mod',
          modId: 'deploy-watch',
          event: 'deploy.failed',
          match: {env: ['prod', 'staging']},
        },
        ev,
      ),
      true,
    );

    assert.equal(
      triggerMatches(
        {
          source: 'mod',
          modId: 'deploy-watch',
          event: 'deploy.failed',
          match: {env: ['staging']},
        },
        ev,
      ),
      false,
    );

    assert.equal(
      triggerMatches(
        {source: 'mod', modId: 'other-mod', event: 'deploy.failed'},
        ev,
      ),
      false,
    );

    assert.equal(
      triggerMatches(
        {source: 'mod', modId: 'deploy-watch', event: 'deploy.succeeded'},
        ev,
      ),
      false,
    );

    assert.equal(
      triggerMatches({source: 'loop', event: 'thread.finished'}, ev),
      false,
    );
  });

  test('describeTrigger formats mod triggers with and without resolver', () => {
    const when = {
      source: 'mod' as const,
      modId: 'deploy-watch',
      event: 'deploy.failed',
      match: {env: ['prod']},
    };

    assert.equal(
      describeTrigger(when, undefined, () => ({
        modName: 'Deploy Watch',
        eventLabel: 'Deploy failed',
        fields: [
          {
            key: 'env',
            label: 'Environment',
            options: [{value: 'prod', label: 'Production'}],
          },
        ],
      })),
      'When Deploy Watch · Deploy failed · Environment: Production',
    );

    assert.equal(
      describeTrigger(when),
      'When Deploy watch · Deploy failed · Env: prod',
    );

    // Inherited prototype properties must not match unset event fields
    assert.equal(
      triggerMatches(
        {
          source: 'mod',
          modId: 'deploy-watch',
          event: 'deploy.failed',
          match: {constructor: ['prod']},
        },
        {
          source: 'mod',
          modId: 'deploy-watch',
          type: 'deploy.failed',
          at: Date.now(),
          fields: {env: 'prod'},
          summary: 'Deploy failed',
          details: [],
        },
      ),
      false,
    );
  });
});

describe('ModManager ctx.triggers & end-to-end delivery', () => {
  test('enforces bots.triggers permission on register and emit', async () => {
    const {userModsDir, manager} = await createPipeline();

    writeMod(
      userModsDir,
      'no-perm',
      {name: 'No Perm', permissions: []},
      `
      export default {
        onStart(ctx) {
          ctx.rpc.handle('tryRegister', () => {
            ctx.triggers.register({id: 'ping', label: 'Ping'});
          });
          ctx.rpc.handle('tryEmit', () => {
            ctx.triggers.emit('ping', {summary: 'hi'});
          });
        }
      };
      `,
    );

    await manager.start();
    await manager.setEnabled('no-perm', true);
    await assert.rejects(
      () => manager.callRpc('no-perm', 'tryRegister', {}),
      /bots\.triggers/,
    );

    await assert.rejects(
      () => manager.callRpc('no-perm', 'tryEmit', {}),
      /bots\.triggers/,
    );

    await manager.stop();
  });

  test('validates specs, enforces cap, rejects unregistered emits, and cleans up on disable', async () => {
    const {userModsDir, manager} = await createPipeline();

    writeMod(
      userModsDir,
      'guard-mod',
      {name: 'Guard Mod', permissions: ['bots.triggers']},
      `
      export default {
        onStart(ctx) {
          ctx.triggers.register({
            id: 'alert.fired',
            label: 'Alert fired',
            description: 'Raised on anomaly',
          });
          ctx.rpc.handle('emitUnknown', () => {
            ctx.triggers.emit('unknown.event', {summary: 'oops'});
          });
          ctx.rpc.handle('emitBlank', () => {
            ctx.triggers.emit('alert.fired', {summary: '   '});
          });
          ctx.rpc.handle('registerBad', () => {
            ctx.triggers.register({id: 'Bad Id!', label: 'Bad'});
          });
          ctx.rpc.handle('registerMany', () => {
            for (let i = 0; i < 25; i++) {
              ctx.triggers.register({id: 'ev-' + i, label: 'Event ' + i});
            }
          });
        }
      };
      `,
    );

    await manager.start();
    await manager.setEnabled('guard-mod', true);
    assert.equal(manager.listTriggerEvents().length, 1);
    assert.equal(manager.view().mods[0]?.triggerEvents.length, 1);

    await assert.rejects(
      () => manager.callRpc('guard-mod', 'emitUnknown', {}),
      /not registered|unregistered/i,
    );

    await assert.rejects(
      () => manager.callRpc('guard-mod', 'emitBlank', {}),
      /summary/,
    );

    await assert.rejects(
      () => manager.callRpc('guard-mod', 'registerBad', {}),
      /triggers\.register: id:/,
    );

    // Reload cleanly after intentional errors and verify cap of 25.
    await manager.setEnabled('guard-mod', false);
    await manager.setEnabled('guard-mod', true);
    await assert.rejects(
      () => manager.callRpc('guard-mod', 'registerMany', {}),
      /at most 20/,
    );

    // Disabling clears advertised events and reports disabled health.
    await manager.setEnabled('guard-mod', false);
    assert.equal(manager.listTriggerEvents().length, 0);
    assert.equal(
      manager.describeModTriggerHealth('guard-mod', 'alert.fired'),
      'Mod disabled',
    );

    assert.equal(
      manager.describeModTriggerHealth('missing-mod', 'alert.fired'),
      'Mod not installed',
    );

    await manager.stop();
  });

  test('delivers matching mod events to subscribed bots with filters, details, self-loop guard, and gather', async () => {
    const {userModsDir, manager, bots, posted, advanceNow} =
      await createPipeline();

    writeMod(
      userModsDir,
      'deploy-watch',
      {name: 'Deploy Watch', permissions: ['bots.triggers']},
      `
      export default {
        onStart(ctx) {
          ctx.triggers.register({
            id: 'deploy.failed',
            label: 'Deploy failed',
            description: 'Fires when a deployment exits non-zero.',
            fields: [
              {
                key: 'env',
                label: 'Environment',
                any: 'Any environment',
                options: [
                  {value: 'staging', label: 'Staging'},
                  {value: 'prod', label: 'Production'},
                ],
              },
            ],
            example: 'Summarize the failure and suggest a rollback.',
          });

          ctx.rpc.handle('fire', (payload) => {
            ctx.triggers.emit('deploy.failed', payload);
            return {ok: true};
          });
        }
      };
      `,
    );

    await manager.start();
    await manager.setEnabled('deploy-watch', true);
    assert.equal(
      manager.describeModTriggerHealth('deploy-watch', 'deploy.failed'),
      undefined,
    );

    assert.equal(
      manager.describeModTriggerHealth('deploy-watch', 'other.event'),
      'Event unavailable',
    );

    const prodBotInput: BotInput = {
      name: 'Prod On-Call',
      job: 'Triage production deploy failures.',
      mcpServers: [],
      policy: 'ask',
      routines: [],
      triggers: [
        {
          when: {
            source: 'mod',
            modId: 'deploy-watch',
            event: 'deploy.failed',
            match: {env: ['prod']},
          },
          prompt: 'Check the failing service and report impact.',
          enabled: true,
        },
      ],
    };

    const digestBotInput: BotInput = {
      name: 'Digest Bot',
      job: 'Collect deploy failures.',
      mcpServers: [],
      policy: 'ask',
      routines: [],
      triggers: [
        {
          when: {
            source: 'mod',
            modId: 'deploy-watch',
            event: 'deploy.failed',
          },
          prompt: 'Summarize all deploy failures.',
          gather: 15,
          enabled: true,
        },
      ],
    };

    const prodBot = bots.save(null, prodBotInput);
    const digestBot = bots.save(null, digestBotInput);

    // 1. Staging event: ignored by Prod On-Call, buffered by Digest Bot.
    await manager.callRpc('deploy-watch', 'fire', {
      summary: 'Staging deploy failed',
      fields: {env: 'staging'},
      details: [{label: 'Service', value: 'web'}],
    });

    assert.equal(posted.length, 0);

    // 2. Self-loop guard: event attributed to Prod On-Call's own thread is skipped for it.
    await manager.callRpc('deploy-watch', 'fire', {
      summary: 'Self-triggered prod event',
      fields: {env: 'prod'},
      threadId: prodBot.threadId,
    });

    assert.equal(posted.filter(p => p.threadId === prodBot.threadId).length, 0);

    // 3. Real prod event: immediately wakes Prod On-Call with summary + details.
    await manager.callRpc('deploy-watch', 'fire', {
      summary: 'Production API deploy failed',
      fields: {env: 'prod'},
      details: [
        {label: 'Service', value: 'api'},
        {label: 'Exit code', value: '137'},
      ],
    });

    await new Promise(r => setImmediate(r));
    const prodPosts = posted.filter(p => p.threadId === prodBot.threadId);
    assert.equal(prodPosts.length, 1);
    assert.match(prodPosts[0]!.message.text, /Check the failing service/);
    assert.match(prodPosts[0]!.message.text, /Production API deploy failed/);
    assert.match(prodPosts[0]!.message.text, /Service: api/);
    assert.match(prodPosts[0]!.message.text, /Exit code: 137/);

    // 4. Digest Bot gathered all 3 events; advancing past window and ticking delivers them together.
    await new Promise(r => setImmediate(r));
    advanceNow(16 * 60_000);
    bots.tick();
    const digestPosts = posted.filter(p => p.threadId === digestBot.threadId);
    assert.equal(
      digestPosts.length,
      1,
      JSON.stringify({posted, bots: bots.all()}),
    );

    assert.match(digestPosts[0]!.message.text, /1\. Staging deploy failed/);
    assert.match(
      digestPosts[0]!.message.text,
      /3\. Production API deploy failed/,
    );

    // 5. Pausing mods reports paused health.
    await manager.setPaused(true);
    assert.equal(
      manager.describeModTriggerHealth('deploy-watch', 'deploy.failed'),
      'Mods paused',
    );

    await manager.stop();
  });

  test('werk_bots events lists mod events, update validates/saves them, and botContext describes them', async () => {
    const {userModsDir, manager, bots} = await createPipeline();

    writeMod(
      userModsDir,
      'pr-radar',
      {name: 'PR Radar', permissions: ['bots.triggers']},
      `
      export default {
        onStart(ctx) {
          ctx.triggers.register({
            id: 'pr.stale',
            label: 'PR went stale',
            description: 'Fires when a PR has no review after 48h.',
            fields: [
              {
                key: 'priority',
                label: 'Priority',
                options: [
                  {value: 'high', label: 'High'},
                  {value: 'low', label: 'Low'},
                ],
              },
            ],
            example: 'Nudge the reviewers.',
          });
        }
      };
      `,
    );

    await manager.start();
    await manager.setEnabled('pr-radar', true);
    const bot = bots.save(null, {
      name: 'PR Helper',
      job: 'Keep PRs moving.',
      mcpServers: [],
      policy: 'ask',
      routines: [],
      triggers: [],
    });

    const tool = botSettingsTools({
      self: () => bots.all().find(b => b.id === bot.id),
      bots: () => bots.all(),
      events: () => [],
      save: (id, input) => bots.save(id, input),
      apps: () => [],
      appEvents: async () => ({events: [], failed: []}),
      modEvents: () => manager.listTriggerEvents(),
      modEventDisplay: (m, e) => manager.resolveTriggerDisplay(m, e),
      knownModel: () => true,
      rebuild: () => {},
      projects: () => [],
    }).tools.werk_bots!;

    const ctx = {signal: new AbortController().signal} as never;

    // events action includes PR Radar's trigger event.
    const eventsRes = (await tool.run({action: 'events'}, ctx)) as {
      ok: boolean;
      output?: string;
    };

    assert.equal(eventsRes.ok, true);
    assert.match(eventsRes.output!, /PR Radar/);
    assert.match(eventsRes.output!, /pr-radar/);
    assert.match(eventsRes.output!, /pr\.stale/);
    assert.match(eventsRes.output!, /priority/);

    // update rejects unknown mod trigger at approval/validation time.
    const badInput = {
      action: 'update',
      triggers: [
        {
          when: {source: 'mod', modId: 'pr-radar', event: 'does.not.exist'},
          prompt: 'Do something',
          enabled: true,
        },
      ],
    };

    await assert.rejects(
      () => tool.run(badInput, ctx),
      /does not expose trigger event/i,
    );

    // update rejects unknown match field keys with a clear error listing valid fields.
    await assert.rejects(
      () =>
        tool.run(
          {
            action: 'update',
            triggers: [
              {
                when: {
                  source: 'mod',
                  modId: 'pr-radar',
                  event: 'pr.stale',
                  match: {severity: ['high']},
                },
                prompt: 'Ping the PR author.',
                enabled: true,
              },
            ],
          },
          ctx,
        ),
      /Unknown match field "severity".*Valid fields: priority/,
    );

    // update rejects invalid option values with a clear error listing allowed values.
    await assert.rejects(
      () =>
        tool.run(
          {
            action: 'update',
            triggers: [
              {
                when: {
                  source: 'mod',
                  modId: 'pr-radar',
                  event: 'pr.stale',
                  match: {priority: ['urgent']},
                },
                prompt: 'Ping the PR author.',
                enabled: true,
              },
            ],
          },
          ctx,
        ),
      /Invalid value "urgent" for field "priority".*Allowed values: high, low/,
    );

    // update accepts valid mod trigger and saves it.
    const goodInput = {
      action: 'update',
      triggers: [
        {
          when: {
            source: 'mod',
            modId: 'pr-radar',
            event: 'pr.stale',
            match: {priority: ['high']},
          },
          prompt: 'Ping the PR author.',
          enabled: true,
        },
      ],
    };

    const card = (await tool.policy.approval?.(goodInput, ctx)) as {
      action: {kind: string; proposal: unknown};
    };

    const goodRes = (await tool.run(goodInput, {
      ...(ctx as object),
      approved: {kind: 'app', proposal: card.action.proposal},
    } as never)) as {ok: boolean; output?: string; error?: string};

    assert.equal(goodRes.ok, true, goodRes.error);
    assert.match(goodRes.output!, /Saved/);

    const updated = bots.all().find(b => b.id === bot.id)!;
    assert.equal(updated.triggers?.length, 1);
    assert.deepEqual(updated.triggers?.[0]?.when, {
      source: 'mod',
      modId: 'pr-radar',
      event: 'pr.stale',
      match: {priority: ['high']},
    });

    // botContext includes the mod trigger description.
    const guidance = botContext(
      updated,
      undefined,
      undefined,
      false,
      [updated],
      undefined,
      (m, e) => manager.resolveTriggerDisplay(m, e),
    );

    assert.match(guidance, /When PR Radar · PR went stale · Priority: High/);

    // Regular thread (self() === undefined) can still update a bot while preserving
    // its existing mod trigger even if that mod is currently disabled.
    await manager.setEnabled('pr-radar', false);
    const regularTool = botSettingsTools({
      self: () => undefined,
      bots: () => bots.all(),
      events: () => [],
      save: (id, input) => bots.save(id, input),
      apps: () => [],
      appEvents: async () => ({events: [], failed: []}),
      modEvents: () => manager.listTriggerEvents(),
      modEventDisplay: (m, e) => manager.resolveTriggerDisplay(m, e),
      knownModel: () => true,
      rebuild: () => {},
      projects: () => [],
    }).tools.werk_bots!;

    const preserveInput = {
      action: 'update',
      bot: updated.id,
      triggers: [
        {
          id: updated.triggers![0]!.id,
          when: updated.triggers![0]!.when,
          prompt: 'Updated prompt while mod is disabled.',
          enabled: true,
        },
      ],
    };

    const preserveCard = (await regularTool.policy.approval?.(
      preserveInput,
      ctx,
    )) as {action: {kind: string; proposal: unknown}};

    const preserveRes = (await regularTool.run(preserveInput, {
      ...(ctx as object),
      approved: {kind: 'app', proposal: preserveCard.action.proposal},
    } as never)) as {ok: boolean; output?: string; error?: string};

    assert.equal(preserveRes.ok, true, preserveRes.error);
    const preserved = bots.all().find(b => b.id === bot.id)!;
    assert.equal(
      preserved.triggers?.[0]?.prompt,
      'Updated prompt while mod is disabled.',
    );

    await manager.stop();
  });

  test('enforces mod workspace restrictions on delivery, discovery, and health', async () => {
    const {userModsDir, manager, bots, posted} = await createPipeline();

    writeMod(
      userModsDir,
      'ws-watch',
      {
        name: 'WS Watch',
        version: '0.1.0',
        permissions: ['bots.triggers'],
      },
      `export default {
        onStart(ctx) {
          ctx.triggers.register({ id: 'ping', label: 'Ping' });
          ctx.rpc.handle('fire', () => {
            ctx.triggers.emit('ping', { summary: 'Ping fired' });
            return { ok: true };
          });
        },
      };`,
    );

    await manager.start();
    await manager.setEnabled('ws-watch', true);

    const botA = bots.save(null, {
      name: 'Bot A',
      job: 'Handles ws-a',
      mcpServers: [],
      policy: 'auto',
      routines: [],
      workspaces: ['ws-a'],
      triggers: [
        {
          when: {source: 'mod', modId: 'ws-watch', event: 'ping'},
          prompt: 'Handle ping A',
          enabled: true,
        },
      ],
    });

    const botB = bots.save(null, {
      name: 'Bot B',
      job: 'Handles ws-b',
      mcpServers: [],
      policy: 'auto',
      routines: [],
      workspaces: ['ws-b'],
      triggers: [
        {
          when: {source: 'mod', modId: 'ws-watch', event: 'ping'},
          prompt: 'Handle ping B',
          enabled: true,
        },
      ],
    });

    // Restrict mod to ws-a only
    manager.setWorkspaces('ws-watch', ['ws-a']);

    // Discovery is scoped per workspace and per bot
    assert.equal(manager.listTriggerEvents({workspaceId: 'ws-a'}).length, 1);
    assert.equal(manager.listTriggerEvents({workspaceId: 'ws-b'}).length, 0);
    assert.equal(manager.listTriggerEvents({bot: botA}).length, 1);
    assert.equal(manager.listTriggerEvents({bot: botB}).length, 0);

    // Health annotates Bot B as disabled in workspace, Bot A stays healthy
    const viewBots = bots.all();
    manager.describeTriggers(viewBots);
    const viewA = viewBots.find(b => b.id === botA.id)!;
    const viewB = viewBots.find(b => b.id === botB.id)!;
    assert.equal(viewA.triggers?.[0]?.health, undefined);
    assert.equal(viewB.triggers?.[0]?.health, 'Mod disabled in workspace');

    // Delivery only wakes Bot A, never Bot B
    await manager.callRpc('ws-watch', 'fire', {});
    await new Promise(r => setTimeout(r, 20));
    assert.equal(posted.length, 1);
    assert.equal(posted[0]?.threadId, botA.threadId);

    await manager.stop();
  });

  test('detects mod trigger field key changes and surfaces app discovery errors alongside mod events', async () => {
    const {dataDir, bots} = await createPipeline();
    const modEventList = [
      {
        modId: 'route-mod',
        modName: 'Route Mod',
        event: 'route.changed',
        label: 'Route changed',
        fields: [
          {key: 'from', label: 'From'},
          {key: 'to', label: 'To'},
        ],
      },
    ];

    const bot = bots.save(null, {
      name: 'Router',
      job: 'Tracks routes',
      mcpServers: [],
      policy: 'auto',
      routines: [],
      triggers: [
        {
          when: {
            source: 'mod',
            modId: 'route-mod',
            event: 'route.changed',
            match: {from: ['prod']},
          },
          prompt: 'Check route',
          enabled: true,
        },
      ],
    });

    const tool = botSettingsTools({
      self: () => undefined,
      bots: () => bots.all(),
      events: () => [],
      save: (id, input) => bots.save(id, input),
      apps: () => [],
      appEvents: async () => {
        throw new Error('network down');
      },
      modEvents: () => modEventList,
      modEventDisplay: () => ({
        modName: 'Route Mod',
        eventLabel: 'Route changed',
        fields: modEventList[0]!.fields,
      }),
      knownModel: () => true,
      rebuild: () => {},
      projects: () => [],
    }).tools.werk_bots!;

    const ctx = {signal: new AbortController().signal, cwd: dataDir} as never;

    // App discovery failure while mod events exist must surface appDiscoveryError
    const eventsRes = (await tool.run({action: 'events'}, ctx)) as {
      ok: boolean;
      output?: string;
    };

    assert.equal(eventsRes.ok, true);
    const parsedEvents = JSON.parse(eventsRes.output!) as {
      events: unknown[];
      modEvents: unknown[];
      appDiscoveryError?: string;
    };

    assert.equal(parsedEvents.modEvents.length, 1);
    assert.match(parsedEvents.appDiscoveryError ?? '', /Could not discover/);

    // Changing filter field from {from: ['prod']} to {to: ['prod']} must produce an approval card with field names
    const updateInput = {
      action: 'update',
      bot: bot.id,
      triggers: [
        {
          id: bot.triggers![0]!.id,
          when: {
            source: 'mod',
            modId: 'route-mod',
            event: 'route.changed',
            match: {to: ['prod']},
          },
          prompt: 'Check route',
          enabled: true,
        },
      ],
    };

    const card = (await tool.policy.approval?.(updateInput, ctx)) as {
      action?: {
        proposal?: {
          changes?: {label: string; before?: string; after?: string}[];
        };
      };
    };

    assert.ok(card);
    const trigRow = card.action?.proposal?.changes?.find(
      c => c.label === 'Triggers',
    );

    assert.ok(trigRow, 'Triggers row should be in approval summary');
    assert.match(trigRow!.before ?? '', /From: prod/);
    assert.match(trigRow!.after ?? '', /To: prod/);
  });
});

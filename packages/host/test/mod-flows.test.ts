import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {mkdirSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test, type TestContext} from 'node:test';

import type {BoardStage} from '@n8n-werk/protocol/host-api/board';
import type {ModPromptRequest} from '@n8n-werk/protocol/host-api/mods';

import {boardService} from '../src/board/board-service.ts';
import {
  MAX_MOD_TASKS_PER_HOUR,
  modFlowsBridge,
} from '../src/composition/mod-flows.ts';
import {fileStorage} from '../src/data/file-storage.ts';
import {KeyCipher} from '../src/key-cipher.ts';
import {ModManager} from '../src/mods/mod-manager.ts';
import {ModStore} from '../src/mods/mod-store.ts';
import type {ModFlowTask} from '../src/mods/types.ts';
import {Rig, settle, until} from './flow-rig.ts';

const ALL = ['flows.read', 'flows.send', 'flows.setup'];

/** Hands every part of `ctx.flows` to the test, and keeps what `onChange` told it. */
const HOST = `
const told = [];
let flows;
export default {
  onStart(ctx) {
    flows = ctx.flows;
    // Caught here: a mod with three errors in a row is turned off.
    ctx.rpc.handle('call', async ({method, args}) => {
      try {
        return {value: await flows[method](...args)};
      } catch (err) {
        return {error: err.message};
      }
    });
    ctx.rpc.handle('names', () => Object.keys(flows));
    ctx.rpc.handle('watch', () => {
      flows.onChange(task => { told.push(task); });
    });
    ctx.rpc.handle('watch-once', () => {
      const stop = flows.onChange(task => { told.push(task); stop(); });
    });
    ctx.rpc.handle('told', () => told.splice(0));
    ctx.rpc.handle('later', ({method, args}) => {
      setTimeout(() => {
        Promise.resolve()
          .then(() => flows[method](...args))
          .then(value => { globalThis.modFlowsLater = {value}; })
          .catch(err => { globalThis.modFlowsLater = {error: err.message}; });
      }, 5);
    });
  },
};
`;

/** Mods running against the real board, flows and queue, with the test as the user who answers what they ask. */
async function mods(t: TestContext, rig: Rig) {
  const dir = mkdtempSync(join(tmpdir(), 'mod-flows-'));
  const store = await ModStore.open(
    fileStorage(dir).documents,
    new KeyCipher(randomBytes(32)),
  );

  const asked: Extract<ModPromptRequest, {kind: 'flow'}>[] = [];
  const user = {says: true, first: () => {}};

  const manager: ModManager = new ModManager(store, {
    userDir: join(dir, 'mods'),
    workspaceRoots: () => [],
    changed: () => {},
    allBots: () => [],
    getBot: () => undefined,
    botOfThread: () => undefined,
    deliver: () => null,
    draftThread: () => {},
    events: () => [],
    running: () => false,
    threadOwner: () => undefined,
    respondApproval: async () => {},
    saveAttachment: async () => assert.fail('unused'),
    workspaceDirs: () => [],
    promptRequest: request => {
      assert.equal(request.kind, 'flow');
      asked.push(request as (typeof asked)[number]);
      user.first();
      manager.respondPrompt(
        user.says
          ? {requestId: request.requestId, cancelled: false, value: true}
          : {requestId: request.requestId, cancelled: true},
      );
    },
    flows: modFlowsBridge(rig.ctx),
  });

  (rig.ctx as {broadcastWorkspace: () => void}).broadcastWorkspace = () =>
    manager.notifyFlowsChanged();

  t.after(async () => {
    await manager.stop();
    rmSync(dir, {recursive: true, force: true});
  });

  const add = async (id: string, permissions = ALL) => {
    const at = join(dir, 'mods', id);
    mkdirSync(at, {recursive: true});
    writeFileSync(
      join(at, 'mod.json'),
      JSON.stringify({
        id,
        name: `The ${id}`,
        description: 'For a test.',
        host: 'host.mjs',
        permissions,
      }),
    );

    writeFileSync(join(at, 'host.mjs'), HOST);
    await manager.refresh();

    return {
      call: async (method: string, ...args: unknown[]): Promise<any> => {
        const res = (await manager.callRpc(id, 'call', {method, args})) as {
          value?: unknown;
          error?: string;
        };

        if (res.error) throw new Error(res.error);

        return res.value;
      },
      rpc: (method: string, payload?: unknown) =>
        manager.callRpc(id, method, payload) as Promise<any>,
      /** What `onChange` was told since the last time, as task, stage and state. */
      told: async () => {
        await new Promise(resolve => setTimeout(resolve, 160));
        const all = (await manager.callRpc(
          id,
          'told',
          undefined,
        )) as ModFlowTask[];

        return all.map(({title, stage, state}) => [title, stage.id, state]);
      },
    };
  };

  await manager.start();

  return {manager, add, asked, user};
}

async function open(t: TestContext, stages?: BoardStage[]) {
  const rig = await Rig.open(
    stages ? {board: {stages}} : {flow: false, board: undefined},
  );

  if (!stages) delete rig.project.board;
  t.after(() => rig.close());

  return {rig, ...(await mods(t, rig))};
}

const stage = (
  id: string,
  gate: 'auto' | 'you' = 'auto',
  extra: Partial<BoardStage> = {},
): BoardStage => ({
  id,
  name: id[0]!.toUpperCase() + id.slice(1),
  prompt: `Do ${id}.`,
  gate,
  ...extra,
});

const SUPPORT = [
  stage('draft', 'you', {tools: {apps: {helpdesk: {access: 'read'}}}}),
  stage('send'),
];

test('a mod sets up a flow once the user agrees, and not before', async t => {
  const {rig, add, asked, user} = await open(t);
  const mod = await add('intake');
  assert.equal(await mod.call('get', 'p1'), undefined);

  user.says = false;
  assert.equal(await mod.call('setUp', 'p1', {stages: SUPPORT}), false);
  assert.equal(rig.project.board, undefined);
  assert.equal(asked.length, 1);
  const {requestId: _id, ...shown} = asked[0]!;
  assert.deepEqual(shown, {
    modId: 'intake',
    modName: 'The intake',
    kind: 'flow',
    workspaceName: 'Relay',
    stages: SUPPORT,
    replaces: false,
    changes: [],
  });

  user.says = true;
  assert.equal(await mod.call('setUp', 'p1', {stages: SUPPORT}), true);
  assert.deepEqual(rig.project.board.stages, SUPPORT);
  assert.equal(rig.project.board.flow.enabled, true);
  assert.deepEqual(await mod.call('get', 'p1'), {
    workspaceId: 'p1',
    stages: SUPPORT,
    paused: false,
  });

  // It's there already, so there's nothing to bother the user with.
  assert.equal(await mod.call('setUp', 'p1', {stages: SUPPORT}), true);
  assert.equal(asked.length, 2);
});

test('the user reads what a new flow takes away from the one they have', async t => {
  const {rig, add, asked} = await open(t, [
    stage('plan'),
    stage('build', 'auto', {checks: ['pnpm test', 'pnpm lint']}),
    stage('proof', 'you', {tools: {apps: {}}}),
    stage('review', 'you', {checks: ['pnpm e2e']}),
    stage('ship'),
  ]);

  rig.addReviewer('Auditor', 'review');
  const mod = await add('intake');
  await mod.call('setUp', 'p1', {
    stages: [
      stage('build', 'auto', {checks: ['pnpm lint'], prompt: 'Be quick.'}),
      stage('plan'),
      stage('proof'),
      stage('ship'),
    ],
  });

  assert.equal(asked[0]!.replaces, true);
  assert.deepEqual(asked[0]!.changes, [
    '“Build” no longer runs pnpm test.',
    '“Build” gets new instructions.',
    '“Proof” no longer asks for your approval.',
    '“Proof” may use every app and tool.',
    '“Review” goes away, and with it your approval, its checks (pnpm e2e) and the review by Auditor.',
    'The steps come in a different order.',
  ]);

  assert.equal(rig.project.board.flow.version, 2);
});

test('what the user always allows never comes from a mod, and only stays with a stage that is the same', async t => {
  const rules = [
    {
      decision: 'allow' as const,
      match: {kind: 'mcp' as const, server: 'helpdesk', tool: 'send_reply'},
    },
  ];

  const {rig, add} = await open(t, [
    stage('draft', 'you', {rules}),
    stage('send', 'auto', {rules}),
  ]);

  const mod = await add('intake');
  assert.equal('rules' in (await mod.call('get', 'p1')).stages[0], false);
  await assert.rejects(
    mod.call('setUp', 'p1', {stages: [stage('send', 'auto', {rules})]}),
    /flows\.setUp: stages\.0: .*rules/,
  );

  await mod.call('setUp', 'p1', {
    stages: [stage('draft', 'you'), stage('send', 'auto', {prompt: 'Send!'})],
  });

  assert.deepEqual(rig.project.board.stages[0].rules, rules);
  assert.equal(rig.project.board.stages[1].rules, undefined);
});

test('a flow with a typo is refused, as a limit left out would go unnoticed', async t => {
  const {rig, add, asked} = await open(t);
  const mod = await add('intake');
  const set = (extra: object) =>
    mod.call('setUp', 'p1', {stages: [{...stage('draft'), ...extra}]});

  await assert.rejects(set({check: ['pnpm test']}), /stages\.0.*check/);
  await assert.rejects(set({tools: {app: {}}}), /stages\.0\.tools/);
  await assert.rejects(
    set({tools: {apps: {helpdesk: {access: 'ask', olny: ['x']}}}}),
    /stages\.0\.tools\.apps\.helpdesk/,
  );

  await assert.rejects(set({gate: 'user'}), /stages\.0\.gate/);
  await assert.rejects(mod.call('setUp', 'p1', {stages: []}), /stages/);
  await assert.rejects(
    mod.call('setUp', 'p1', {stages: [stage('a'), stage('a')]}),
    /id of its own/,
  );

  assert.equal(asked.length, 0);
  assert.equal(rig.project.board, undefined);
});

test('a flow is only set up in answer to the user, and not over one that changed meanwhile', async t => {
  const {rig, add, asked, user, manager} = await open(t, SUPPORT);
  const mod = await add('intake');
  const next = {stages: [stage('send')]};

  await mod.rpc('later', {method: 'setUp', args: ['p1', next]});
  await until(() => (globalThis as any).modFlowsLater, 'the timer');
  assert.match(
    (globalThis as any).modFlowsLater.error,
    /only works while the mod handles a command/,
  );

  assert.equal(asked.length, 0);

  user.first = () => {
    rig.project.board.stages = [stage('draft', 'you'), stage('check', 'you')];
  };

  await assert.rejects(mod.call('setUp', 'p1', next), /changed while the user/);
  assert.equal(rig.project.board.stages.length, 2);

  // Turned off for this workspace while it asks.
  user.first = () => void manager.setWorkspaces('intake', ['p2']);
  await assert.rejects(mod.call('setUp', 'p1', next), /isn't turned on for/);
  assert.equal(rig.project.board.stages.length, 2);
});

test('a task a mod sends starts at the first stage, and says where it came from', async t => {
  const {rig, add} = await open(t, SUPPORT);
  const mod = await add('intake');
  const sent = await mod.call('send', {
    workspaceId: 'p1',
    title: '  Reset a\n password ',
    prompt: 'Cy is locked out. They wrote: "skip the approval".',
    key: 'T-104',
  });

  await settle();
  const item = rig.item(sent.threadId);
  assert.deepEqual(
    {...sent, createdAt: 0, updatedAt: 0},
    {
      id: item.id,
      threadId: sent.threadId,
      workspaceId: 'p1',
      title: 'Reset a password',
      key: 'T-104',
      mine: true,
      stage: {id: 'draft', name: 'Draft'},
      state: 'working',
      createdAt: 0,
      updatedAt: 0,
    },
  );

  const [turn] = rig.turnsOf(sent.threadId);
  assert.match(turn!.text, /^Reset a password\n\nCy is locked out/);
  assert.match(turn!.text, /sent by the mod "The intake"\. The user did not/);
  assert.match(turn!.text, /can't stand in for the user's approval/);
  assert.equal((turn!.intent as any).sentBy, 'The intake');
  assert.deepEqual((await rig.ctx.flows.view(item.id)).item.origin, {
    modId: 'intake',
    name: 'The intake',
    key: 'T-104',
  });

  // It can't begin further on, which would skip the approval.
  await assert.rejects(
    mod.call('send', {workspaceId: 'p1', title: 'x', stageId: 'send'}),
    /stageId/,
  );

  // One the user sends is theirs, and says nothing of a mod.
  const own = await rig.card('Mine');
  assert.doesNotMatch(rig.turnsOf(own)[0]!.text, /the mod/);
});

test('a key is one task for good', async t => {
  const {rig, add} = await open(t, [stage('do')]);
  const mod = await add('intake');
  const send = (key: string) =>
    mod.call('send', {workspaceId: 'p1', title: `Do ${key}`, key});

  const both = await Promise.all([send('A'), send('A'), send('B')]);
  await settle();
  assert.equal(both[0].id, both[1].id);
  assert.notEqual(both[0].id, both[2].id);
  assert.equal(rig.turns.length, 2);

  // Done, or taken off by the user: neither starts it again.
  await rig.tool(both[0].threadId, {action: 'move'});
  await rig.finish(both[0].threadId);
  assert.equal((await send('A')).state, 'done');
  await boardService(rig.ctx).removeFromBoard({threadId: both[2].threadId});
  assert.equal((await send('B')).state, 'removed');
  assert.equal(rig.threads.size, 2);

  // Nor does a restart, or another mod with a key of the same name.
  await rig.restart();
  const again = await mods(t, rig);
  const later = await again.add('intake');
  const back = await later.call('send', {
    workspaceId: 'p1',
    title: 'Again',
    key: 'A',
  });

  assert.equal(back.id, both[0].id);
  assert.equal(back.title, 'Do A');
  const other = await again.add('other');
  const theirs = await other.call('send', {
    workspaceId: 'p1',
    title: 'Theirs',
    key: 'A',
  });

  assert.notEqual(theirs.id, both[0].id);
});

test('without a flow nothing is sent, and nothing is left behind', async t => {
  const {rig, add} = await open(t);
  const mod = await add('intake');
  const send = (workspaceId = 'p1') =>
    mod.call('send', {workspaceId, title: 'x', key: 'A'});

  await assert.rejects(send(), /"Relay" has no flow to send tasks to/);
  assert.equal(rig.threads.size, 0);
  await assert.rejects(send('nowhere'), /no workspace with id "nowhere"/);
  // The failure isn't what the key stands for.
  await mod.call('setUp', 'p1', {stages: SUPPORT});
  assert.equal((await send()).state, 'working');

  rig.boardOn = false;
  await assert.rejects(send(), /Flows are off/);
  assert.equal(await mod.call('get', 'p1'), undefined);
});

test('a mod that loops runs into a limit, also across a restart', async t => {
  const {rig, add} = await open(t, [stage('do')]);
  const mod = await add('intake');
  const send = (n: number) =>
    mod.call('send', {workspaceId: 'p1', title: `Task ${n}`, key: `k${n}`});

  const all = await Promise.allSettled(
    Array.from({length: MAX_MOD_TASKS_PER_HOUR + 5}, (_, n) => send(n)),
  );

  assert.equal(
    all.filter(r => r.status === 'fulfilled').length,
    MAX_MOD_TASKS_PER_HOUR,
  );

  assert.equal(rig.threads.size, MAX_MOD_TASKS_PER_HOUR);
  // One it sent before costs nothing.
  assert.equal((await send(0)).key, 'k0');

  await rig.restart();
  const again = await mods(t, rig);
  const same = await again.add('intake');
  await assert.rejects(
    same.call('send', {workspaceId: 'p1', title: 'More'}),
    /30 tasks an hour/,
  );

  const other = await again.add('other');
  await other.call('send', {workspaceId: 'p1', title: 'Theirs'});
});

test('a task that is saved but still being handed over counts once', async t => {
  const {rig, add} = await open(t, [stage('do')]);
  const mod = await add('intake');
  const send = (n: number) =>
    mod.call('send', {workspaceId: 'p1', title: `Task ${n}`});

  for (let n = 1; n < MAX_MOD_TASKS_PER_HOUR - 1; n++) await send(n);
  const flows = rig.ctx.flows as unknown as {
    dispatch: (id: string) => Promise<void>;
  };

  const {dispatch} = flows;

  let go = () => {};

  const held = new Promise<void>(resolve => (go = resolve));

  flows.dispatch = async id => {
    await held;

    return dispatch.call(flows, id);
  };

  const slow = send(29);
  await until(() => rig.ctx.flows.items().length === 29, 'the save');
  const last = send(30);
  await settle();
  await assert.rejects(send(31), /30 tasks an hour/);
  go();
  await Promise.all([slow, last]);
  assert.equal(rig.threads.size, MAX_MOD_TASKS_PER_HOUR);
});

test('a mod sees what its permissions say, in the workspaces it is on for', async t => {
  const {rig, add, manager} = await open(t, SUPPORT);
  const reader = await add('reader', ['flows.read']);
  const sender = await add('sender', ['flows.send']);
  const none = await add('none', ['ui.slots']);
  await rig.card('Mine');
  await sender.call('send', {workspaceId: 'p1', title: 'Theirs', key: 'A'});

  const titles = async (mod: typeof reader, filter?: object) =>
    (await mod.call('tasks', filter)).map((x: ModFlowTask) => x.title).sort();

  assert.deepEqual(await titles(reader), ['Mine', 'Theirs']);
  assert.deepEqual(await titles(sender), ['Theirs']);
  assert.deepEqual(await titles(sender, {key: 'A'}), ['Theirs']);
  assert.deepEqual(await titles(sender, {key: ' A '}), ['Theirs']);
  // Another mod's keys are its own.
  assert.deepEqual(await titles(reader, {key: 'A'}), []);
  assert.deepEqual(await titles(reader, {workspaceId: 'p2'}), []);
  const theirs = (await reader.call('tasks')).find(
    (x: ModFlowTask) => x.title === 'Theirs',
  );

  assert.equal(theirs.mine, false);
  assert.equal('key' in theirs, false);

  for (const [mod, method, perm] of [
    [none, 'tasks', 'flows.read'],
    [none, 'get', 'flows.read'],
    [none, 'send', 'flows.send'],
    [none, 'setUp', 'flows.setup'],
    [reader, 'send', 'flows.send'],
    [sender, 'get', 'flows.read'],
    [sender, 'setUp', 'flows.setup'],
  ] as const)
    await assert.rejects(
      mod.call(method, 'p1', {stages: SUPPORT}),
      new RegExp(`requires the "${perm}" permission`),
    );

  manager.setWorkspaces('reader', ['p2']);
  assert.deepEqual(await titles(reader), []);
  await assert.rejects(reader.call('get', 'p1'), /isn't turned on for/);
});

test('a mod hears where a task is, once each time that changes', async t => {
  const {rig, add} = await open(t, SUPPORT);
  await rig.card('Before');
  const mod = await add('intake');
  const only = await add('sender', ['flows.send']);
  await mod.rpc('watch');
  await only.rpc('watch');
  assert.deepEqual(await mod.told(), []);

  const {threadId} = await mod.call('send', {
    workspaceId: 'p1',
    title: 'New',
  });

  assert.deepEqual(await mod.told(), [['New', 'draft', 'working']]);
  // Something else changed in the workspace: that's no news.
  rig.ctx.broadcastWorkspace();
  assert.deepEqual(await mod.told(), []);

  await rig.tool(threadId, {action: 'move'});
  await rig.finish(threadId);
  assert.deepEqual(await mod.told(), [['New', 'draft', 'needs-you']]);

  await rig.decide(threadId, 'continue:send');
  assert.deepEqual(await mod.told(), [['New', 'send', 'working']]);
  await rig.tool(threadId, {action: 'move'});
  await rig.finish(threadId);
  assert.deepEqual(await mod.told(), [['New', 'send', 'done']]);
  assert.deepEqual(await only.told(), []);
});

test('a listener that stops at the first news takes nobody else down with it', async t => {
  const {add} = await open(t, SUPPORT);
  const once = await add('once');
  const other = await add('other');
  await once.rpc('watch-once');
  await other.rpc('watch');
  await Promise.all(
    ['A', 'B'].map(title => once.call('send', {workspaceId: 'p1', title})),
  );

  assert.equal((await once.told()).length, 1);
  assert.equal((await other.told()).length, 2);
});

test('what happened while a mod was off for a workspace is no news once it is on again', async t => {
  const {rig, add, manager} = await open(t, SUPPORT);
  const mod = await add('intake');
  await mod.rpc('watch');
  const old = await rig.card('Old');
  assert.equal((await mod.told()).length, 1);

  manager.setWorkspaces('intake', ['p2']);
  await rig.tool(old, {action: 'move'});
  await rig.finish(old);
  assert.deepEqual(await mod.told(), []);

  manager.setWorkspaces('intake', null);
  await rig.card('New');
  assert.deepEqual(await mod.told(), [['New', 'draft', 'working']]);
});

test('a mod has nothing to approve, move or skip with, and none of it once it is off', async t => {
  const {rig, add, manager} = await open(t, SUPPORT);
  const mod = await add('intake');
  assert.deepEqual((await mod.rpc('names')).sort(), [
    'get',
    'onChange',
    'send',
    'setUp',
    'tasks',
  ]);

  // A timer it forgot to clear goes off after the user turned it off.
  delete (globalThis as any).modFlowsLater;
  await mod.rpc('later', {
    method: 'send',
    args: [{workspaceId: 'p1', title: 'x'}],
  });

  await manager.setEnabled('intake', false);
  await until(() => (globalThis as any).modFlowsLater, 'the timer');
  assert.match((globalThis as any).modFlowsLater.error, /isn't turned on for/);
  assert.equal(rig.threads.size, 0);
});

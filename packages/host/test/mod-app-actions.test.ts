import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {mkdirSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {after, before, describe, it} from 'node:test';
import {setTimeout as sleep} from 'node:timers/promises';

import type {ModUiEffect} from '@n8n-werk/protocol/host-api/mods';

import {fileStorage} from '../src/data/file-storage.ts';
import {KeyCipher} from '../src/key-cipher.ts';
import {ModAppActions} from '../src/mods/mod-app-actions.ts';
import {ModManager} from '../src/mods/mod-manager.ts';
import {ModStore} from '../src/mods/mod-store.ts';

type RunEffect = Extract<ModUiEffect, {kind: 'run-app-action'}>;

/** A mod that runs actions from a command, an RPC method, a timer and after its command came back. */
const HOST = `
export default {
  onStart(ctx) {
    let ctxRef = ctx;
    const later = [];
    ctx.ui.registerCommand({
      id: 'split',
      title: 'Split',
      run: async () => {
        globalThis.__results.push(await ctx.app.run('split-right'));
      },
    });
    ctx.ui.registerCommand({
      id: 'leave-timer',
      title: 'Leave a timer',
      run: () => {
        setTimeout(async () => {
          globalThis.__results.push(await ctxRef.app.run('split-right'));
        }, 20);
      },
    });
    ctx.rpc.handle('run', id => ctx.app.run(id));
    // Without the permission this rejects; only the answer of the mod that has it is kept.
    setTimeout(() => {
      ctx.app.run('split-right').then(
        result => globalThis.__started.push(result),
        () => {},
      );
    }, 0);
  },
};
`;

const results: unknown[] = [];
const started: unknown[] = [];
const effects: RunEffect[] = [];
let root: string;
let manager: ModManager;
/** What the window answers each effect with; undefined for no window to answer. */
let answer: {ok: boolean; reason?: string} | undefined = {ok: true};

const writeMod = (id: string, permissions: string[]) => {
  const dir = join(root, 'mods', id);
  mkdirSync(dir, {recursive: true});
  writeFileSync(
    join(dir, 'mod.json'),
    JSON.stringify({
      id,
      name: id,
      version: '1.0.0',
      description: 'Runs app actions.',
      host: 'host.mjs',
      permissions,
    }),
  );

  writeFileSync(join(dir, 'host.mjs'), HOST);
};

before(async () => {
  Object.assign(globalThis, {__results: results, __started: started});
  root = mkdtempSync(join(tmpdir(), 'werk-mod-actions-'));
  writeMod('runner', ['ui.slots', 'app.control']);
  writeMod('unpermitted', ['ui.slots']);
  const store = await ModStore.open(
    fileStorage(root).documents,
    new KeyCipher(randomBytes(32)),
  );

  manager = new ModManager(store, {
    userDir: join(root, 'mods'),
    workspaceRoots: () => [],
    changed: () => {},
    uiEffect: effect => {
      if (effect.kind !== 'run-app-action') return;
      effects.push(effect);
      const reply = answer;
      if (reply)
        queueMicrotask(() =>
          manager.appActionResult({requestId: effect.requestId, ...reply}),
        );
    },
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

  await manager.start();
  await manager.approve('runner', true);
  await manager.approve('unpermitted', true);
});

after(async () => {
  await manager.stop();
  rmSync(root, {recursive: true, force: true});
});

const command = (itemId: string, press?: string) =>
  manager.runUiAction({
    modId: 'runner',
    kind: 'command',
    itemId,
    ...(press ? {press} : {}),
  });

const rpc = (payload: string, press?: string, modId = 'runner') =>
  manager.callRpc(modId, 'run', payload, undefined, press);

const NOBODY = {
  ok: false,
  reason: 'A mod can only do this while it handles your press.',
};

describe('ctx.app.run', () => {
  it('asks the window that pressed, and answers as it does', async () => {
    results.length = effects.length = 0;
    answer = {ok: true};
    await command('split', 'press-1');
    answer = {ok: false, reason: 'Open a thread first.'};
    await command('split', 'press-2');

    assert.deepEqual(results, [
      {ok: true},
      {ok: false, reason: 'Open a thread first.'},
    ]);

    assert.deepEqual(
      effects.map(e => [e.press, e.action, e.modId]),
      [
        ['press-1', 'split-right', 'runner'],
        ['press-2', 'split-right', 'runner'],
      ],
    );

    answer = {ok: true};
  });

  it('is refused without a press: a timer, and an agent calling the method', async () => {
    effects.length = 0;
    await sleep(50);
    assert.ok(started.length > 0);
    for (const answered of started) assert.deepEqual(answered, NOBODY);
    // As the mod tool calls it for an agent, however often: the mod stays on.
    for (let i = 0; i < 4; i++)
      assert.deepEqual(await rpc('split-right'), NOBODY);

    results.length = 0;
    await command('split');
    assert.deepEqual(results, [NOBODY]);
    assert.equal(effects.length, 0);
  });

  it('is refused once the press has been handled, also from a timer it left', async () => {
    results.length = effects.length = 0;
    await command('leave-timer', 'press-3');
    await sleep(80);
    assert.deepEqual(results, [NOBODY]);
    assert.equal(effects.length, 0);
  });

  it("refuses what can end running work, and names it doesn't know", async () => {
    effects.length = 0;

    for (const id of ['archive-thread', 'close-tab'])
      assert.deepEqual(await rpc(id, 'press-4'), {
        ok: false,
        reason: `Mods can't run "${id}", as it can end running work.`,
      });

    assert.deepEqual(await rpc('reboot', 'press-5'), {
      ok: false,
      reason: 'There is no action named "reboot".',
    });

    assert.equal(effects.length, 0);
  });

  it('answers for a window that says nothing', async () => {
    const short = new ModAppActions(() => {}, 10);
    const handled = short.handling('runner', 'press-7');

    assert.deepEqual(
      await handled.run(() => short.run('runner', 'Runner', 'split-right')),
      {ok: false, reason: "The window you pressed in didn't answer."},
    );
  });

  it("doesn't lend a press to another mod, or to a call made inside its handling", async () => {
    const actions = new ModAppActions(() => assert.fail('nothing to send'));
    const pressed = actions.handling('runner', 'press-8');

    await pressed.run(async () => {
      assert.deepEqual(
        await actions.run('other', 'Other', 'split-right'),
        NOBODY,
      );

      const inside = actions.handling('runner', undefined);
      assert.deepEqual(
        await inside.run(() => actions.run('runner', 'Runner', 'split-right')),
        NOBODY,
      );
    });
  });

  it('needs the app.control permission', async () => {
    await assert.rejects(
      rpc('split-right', 'press-6', 'unpermitted'),
      /requires the "app.control" permission/,
    );
  });
});

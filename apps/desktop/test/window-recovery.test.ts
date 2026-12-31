import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {mock, test} from 'node:test';

import {
  ANSWER_MS,
  recoverWindow,
  WAITED_MS,
  WAKING_MS,
} from '../src/main/window-recovery.ts';

type Options = Parameters<Parameters<typeof recoverWindow>[0]['ask']>[0] & {
  signal?: AbortSignal;
};

/** Lets promises and setImmediate run. */
const settle = () => new Promise<void>(r => setImmediate(r));

/** A window's page that can hang, answer again and lose its process. */
function setup() {
  mock.timers.reset();
  mock.timers.enable({apis: ['setTimeout', 'Date'], now: 1_000_000});
  const page = {frozen: false, devtools: false, debugger: false};
  const waiting: (() => void)[] = [];
  const dialogs: {options: Options; answer(button: number): void}[] = [];
  const loads: boolean[] = [];
  const counts = {killed: 0, gone: 0, quit: 0};

  let cancelQuit = () => {};

  const contents = Object.assign(new EventEmitter(), {
    isDestroyed: () => false,
    isDevToolsOpened: () => page.devtools,
    debugger: {isAttached: () => page.debugger},
    mainFrame: {
      executeJavaScript: () =>
        page.frozen
          ? new Promise<void>(r => waiting.push(r))
          : Promise.resolve(),
    },
    forcefullyCrashRenderer: () => {
      counts.killed++;
      page.frozen = false;
      contents.emit('render-process-gone', {}, {reason: 'killed'});
    },
  });

  const power = new EventEmitter();

  const stop = recoverWindow({
    contents: contents as never,
    power: power as never,
    ask: options =>
      new Promise(resolve => {
        const asked = options as Options;
        // As Electron does: an aborted dialog closes as if cancelled.
        asked.signal?.addEventListener('abort', () => resolve({response: 0}));
        dialogs.push({
          options: asked,
          answer: response => resolve({response}),
        });
      }),
    load: noWindowMods => loads.push(noWindowMods),
    onPageGone: () => counts.gone++,
    quit: stayed => {
      counts.quit++;
      cancelQuit = stayed;
    },
  });

  const tick = async (ms: number) => {
    await settle();
    mock.timers.tick(ms);
    await settle();
  };

  return {
    page,
    contents,
    power,
    dialogs,
    dialog(index: number) {
      const dialog = dialogs[index];
      assert.ok(dialog, `dialog ${index + 1} was shown`);

      return dialog;
    },
    loads,
    counts,
    cancelQuit: () => cancelQuit(),
    stop,
    tick,
    open: () => dialogs.filter(d => !d.options.signal?.aborted),
    async hang() {
      page.frozen = true;
      contents.emit('unresponsive');
      await tick(ANSWER_MS);
    },
    async recover() {
      page.frozen = false;
      for (const answer of waiting.splice(0)) answer();
      contents.emit('responsive');
      await settle();
    },
    async crash(reason = 'crashed') {
      contents.emit('render-process-gone', {}, {reason});
      await settle();
    },
  };
}

test('a hung window asks once, with the three choices', async () => {
  const t = setup();
  await t.hang();
  await t.hang();

  assert.equal(t.dialogs.length, 1);
  assert.deepEqual(t.dialog(0).options.buttons, [
    'Wait',
    'Reload',
    'Reload without mods',
  ]);

  assert.equal(t.dialog(0).options.cancelId, 0);
});

for (const [button, noWindowMods] of [
  [1, false],
  [2, true],
] as const)
  test(`button ${button} ends the process and loads the page, noWindowMods ${noWindowMods}`, async () => {
    const t = setup();
    await t.hang();
    t.dialog(0).answer(button);
    await settle();
    await settle();

    assert.equal(t.counts.killed, 1);
    assert.equal(t.counts.gone, 1);
    assert.deepEqual(t.loads, [noWindowMods]);
  });

test('the dialog goes away when the window answers, and a later freeze asks again', async () => {
  const t = setup();
  await t.hang();
  await t.recover();

  assert.equal(t.open().length, 0);
  assert.equal(t.counts.killed, 0);

  await t.hang();
  assert.equal(t.open().length, 1);
});

test('after Wait the same freeze is left alone for a while, then can ask again', async () => {
  const t = setup();
  await t.hang();
  t.dialog(0).answer(0);
  await settle();
  await t.hang();
  assert.equal(t.dialogs.length, 1);

  await t.tick(WAITED_MS);
  await t.hang();
  assert.equal(t.dialogs.length, 2);
  assert.equal(t.counts.killed, 0);
});

test('a page that answers is not reported', async () => {
  const t = setup();
  t.contents.emit('unresponsive');
  await t.tick(ANSWER_MS);

  assert.equal(t.dialogs.length, 0);
});

for (const attached of ['devtools', 'debugger'] as const)
  test(`nothing is asked while ${attached} is attached`, async () => {
    const t = setup();
    t.page[attached] = true;
    await t.hang();

    assert.equal(t.dialogs.length, 0);

    t.page[attached] = false;
    await t.hang();
    assert.equal(t.dialogs.length, 1);
  });

test('a report right after sleep waits, and is dropped if the page comes back', async () => {
  const t = setup();
  t.power.emit('resume');
  await t.hang();
  assert.equal(t.dialogs.length, 0);
  await t.recover();
  await t.tick(WAKING_MS);
  assert.equal(t.dialogs.length, 0);

  t.power.emit('resume');
  await t.hang();
  await t.tick(WAKING_MS);
  await t.tick(ANSWER_MS);
  assert.equal(t.dialogs.length, 1, 'still hung once awake');
});

test('a page that crashes by itself is loaded again', async () => {
  const t = setup();
  await t.crash();

  assert.deepEqual(t.loads, [false]);
  assert.equal(t.counts.gone, 1);
  assert.equal(t.dialogs.length, 0);
});

test('a clean exit loads nothing', async () => {
  const t = setup();
  await t.crash('clean-exit');

  assert.deepEqual(t.loads, []);
});

test('a page that keeps crashing is loaded again only on the user’s word', async () => {
  const t = setup();
  await t.crash();
  await t.crash();
  await t.crash();

  assert.equal(t.loads.length, 2);
  assert.deepEqual(t.dialog(0).options.buttons, [
    'Reload',
    'Reload without mods',
    'Quit n8n Werk',
  ]);

  t.dialog(0).answer(1);
  await settle();
  await settle();
  assert.deepEqual(t.loads, [false, false, true]);

  await t.crash();
  t.dialog(1).answer(2);
  await settle();
  assert.equal(t.counts.quit, 1);

  // A command is still running, and the user would rather not stop it: there's no page to go back to.
  t.cancelQuit();
  assert.equal(t.dialogs.length, 3);
  t.dialog(2).answer(0);
  await settle();
  await settle();
  assert.deepEqual(t.loads, [false, false, true, false]);
});

test('crashes more than a minute apart are each just loaded again', async () => {
  const t = setup();

  for (let i = 0; i < 4; i++) {
    await t.crash();
    await t.tick(60_000);
  }

  assert.equal(t.loads.length, 4);
  assert.equal(t.dialogs.length, 0);
});

test('a crash while asking about a freeze closes that dialog and loads the page', async () => {
  const t = setup();
  await t.hang();
  await t.crash();

  assert.equal(t.open().length, 0);
  assert.deepEqual(t.loads, [false]);
});

test('closing the window closes the dialog', async () => {
  const t = setup();
  await t.hang();
  t.stop();

  assert.equal(t.open().length, 0);
});

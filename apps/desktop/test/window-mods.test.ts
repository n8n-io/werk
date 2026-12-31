import assert from 'node:assert/strict';
import {type TestContext, mock, test} from 'node:test';

import type {Question} from '@n8n-werk/protocol';
import type {
  ModView,
  ModWindowCode,
  ModWindowRun,
} from '@n8n-werk/protocol/host-api/mods';

import {
  addWindowCommand,
  answerQuestion,
  type CommandRow,
  isApprovalWaiting,
  listCommands,
  openReplacement,
  provideApp,
  replacePalette,
  runCommand,
  saveFocus,
  setApprovalWaiting,
  setAsked,
  watchApproval,
  watchQuestions,
} from '../src/renderer/src/features/mods/window/app-side.ts';
import {
  askedIn,
  isApprovalAsked,
  isAsked,
  toAnswers,
  toWerkQuestion,
} from '../src/renderer/src/features/mods/window/questions.ts';
import type {WindowModBridge} from '../src/shared/window-mods.ts';

// Not checked with the rest of the tests, as they use the renderer's own paths.
const LOADER: string = '../src/renderer/src/features/mods/window/loader.ts';
const STATUS: string = '../src/renderer/src/features/mods/window/status.ts';

interface Loader {
  runWindowMods(): () => void;
}

interface Status {
  whyWindowModIdle(
    mod: ModView,
    state: {
      mods: Map<string, never>;
      off: 'shift' | 'switch' | 'reload' | null;
    },
  ): string | null;
}

/** The notices on screen, by id. */
const notices = new Set<unknown>();

mock.module('../src/renderer/src/lib/notify.tsx', {
  namedExports: {
    showNotice: ({id}: {id?: unknown}) => void notices.add(id),
    dismissNotice: (id: unknown) => void notices.delete(id),
  },
});

const QUESTIONS: Question[] = [
  {
    type: 'choice',
    prompt: 'Which database?',
    options: [{label: 'Postgres'}, {label: 'SQLite', description: 'A file'}],
    recommended: 'SQLite',
  },
  {
    type: 'choice',
    prompt: 'Which checks?',
    multiple: true,
    options: [{label: 'Lint'}, {label: 'Types'}],
  },
  {type: 'confirm', prompt: 'Go on?', labels: ['Do it', 'Stop']},
  {type: 'text', prompt: 'Name?'},
];

/** What the app offers, for a test to put its own over. */
const APP: Parameters<typeof provideApp>[0] = {
  rows: () => [],
  openRow: () => {},
  openPalette: () => false,
  focus: () => false,
  focusBeforePalette: () => null,
  answer: async () => {},
};

const settle = () => new Promise(r => setTimeout(r, 20));

test('a question reads as options, whatever its kind', () => {
  const q = toWerkQuestion({id: 'r1', questions: QUESTIONS}, 't1');
  assert.equal(q.thread, 't1');
  assert.equal(q.title, 'Which database?');
  assert.deepEqual(
    q.questions.map(i => [i.id, i.multiple, i.options.map(o => o.label)]),
    [
      ['0', false, ['Postgres', 'SQLite']],
      ['1', true, ['Lint', 'Types']],
      ['2', false, ['Do it', 'Stop']],
      ['3', false, []],
    ],
  );

  assert.deepEqual(q.questions[0]?.options[1], {
    label: 'SQLite',
    description: 'A file',
    recommended: true,
  });
});

test('answers fit the questions, or none is sent', () => {
  assert.deepEqual(
    toAnswers(QUESTIONS, {
      0: 'SQLite',
      1: ['Types', 'Lint', 'and format'],
      2: 'Stop',
      3: 'loop',
    }),
    [
      {choices: ['SQLite']},
      {choices: ['Lint', 'Types'], text: 'and format'},
      {yes: false},
      {text: 'loop'},
    ],
  );

  assert.deepEqual(toAnswers(QUESTIONS, {0: 'MySQL', 2: 'maybe'}), [
    {text: 'MySQL'},
    null,
    {text: 'maybe'},
    null,
  ]);

  const misfits: Record<string, string | string[]>[] = [
    {},
    {0: ''},
    {0: ['Postgres', 'SQLite']},
    {1: ['one', 'two']},
    {2: ['Do it', 'Stop']},
    {3: ['a', 'b']},
    {9: 'x'},
    {x: 'x'},
  ];

  for (const wrong of misfits)
    assert.equal(toAnswers(QUESTIONS, wrong), null, JSON.stringify(wrong));
});

test('mods hear of questions, never of something to allow', () => {
  const item = (id: string, action: unknown, status = 'pending') =>
    ({kind: 'approval', id, action, status}) as never;

  const items = [
    item('cmd', {kind: 'command', command: 'rm -rf /'}),
    item('mcp', {kind: 'mcp', server: 's', tool: 't', input: {}}),
    item('q', {kind: 'question', questions: QUESTIONS}),
    item('done', {kind: 'question', questions: QUESTIONS}, 'approved'),
  ];

  assert.deepEqual(items.map(isAsked), [false, false, true, false]);
  assert.deepEqual(
    askedIn(items).map(a => a.id),
    ['q'],
  );
});

test('an answer goes out once, and again only when it failed', async () => {
  const sent: unknown[] = [];
  let fails = true;
  provideApp({
    ...APP,
    rows: () => [],
    answer: async (id, _questions, answers) => {
      sent.push([id, answers]);
      if (fails) throw new Error('offline');
    },
  });

  const heard: number[] = [];
  const stop = watchQuestions(q => heard.push(q.length));
  setAsked('t1', [{id: 'r1', questions: QUESTIONS.slice(0, 1)}]);
  assert.equal(answerQuestion('gone', {0: 'SQLite'}), false);
  assert.equal(answerQuestion('r1', {0: 'SQLite'}), true);
  assert.equal(answerQuestion('r1', {0: 'Postgres'}), false);
  await settle();
  fails = false;
  assert.equal(answerQuestion('r1', {0: 'Postgres'}), true);
  assert.equal(sent.length, 2);
  setAsked('t1', []);
  stop();
  assert.deepEqual(heard, [0, 1, 0]);
});

test("commands are the palette's own rows, and say why they can't run", () => {
  const ran: string[] = [];
  const opened: string[] = [];
  const rows: CommandRow[] = [
    {
      id: 'new-thread',
      group: 'Panels',
      label: 'New thread',
      shortcut: '⌘N',
      run: () => ran.push('new'),
    },
    {
      id: 'close-tab',
      group: 'Panels',
      label: 'Close tab',
      unavailable: 'Only one.',
      run: () => ran.push('close'),
    },
    {id: 'split', group: 'Panels', label: 'Split', run: () => false},
    {id: 'model', group: 'Panels', label: 'Change model', items: () => []},
    {
      id: 'settings:mods',
      group: 'Panels',
      label: 'Mods',
      searchOnly: true,
      run: () => ran.push('mods'),
    },
    {
      id: 'breaks',
      group: 'Panels',
      label: 'Breaks',
      run: () => {
        throw new Error('no');
      },
    },
  ];

  provideApp({
    ...APP,
    rows: () => rows,
    openRow: id => opened.push(id),
    answer: async () => {},
  });

  assert.deepEqual(
    listCommands().map(c => c.id),
    ['new-thread', 'close-tab', 'split', 'model', 'breaks'],
  );

  assert.equal(listCommands()[0]?.shortcut, '⌘N');
  assert.deepEqual(runCommand('new-thread', false), {ok: true});
  assert.deepEqual(runCommand('close-tab', true), {
    ok: false,
    reason: 'Only one.',
  });

  assert.equal(runCommand('split', false).ok, false);
  assert.deepEqual(runCommand('model', false), {ok: true});
  assert.deepEqual(opened, ['model']);
  assert.deepEqual(runCommand('breaks', false), {ok: false, reason: 'no'});
  assert.equal(runCommand('nope', false).ok, false);
  assert.deepEqual(ran, ['new']);
});

test('commands say their group, the mod they are from, and whether they open a list', () => {
  provideApp({
    ...APP,
    rows: () => [
      {id: 'a', group: 'Panels', label: 'A', run: () => {}},
      {
        id: 'mod:x/b',
        group: 'Mods',
        label: 'B',
        mod: {id: 'x', name: 'X'},
        run: () => {},
      },
      {id: 'model', group: 'Model', label: 'Model', items: () => []},
    ],
  });

  assert.deepEqual(listCommands(), [
    {id: 'a', title: 'A', group: 'Panels'},
    {id: 'mod:x/b', title: 'B', group: 'Mods', mod: {id: 'x', name: 'X'}},
    {id: 'model', title: 'Model', group: 'Model', opensList: true},
  ]);
});

test("what can end running work runs only in the user's own press", () => {
  const ran: string[] = [];
  provideApp({
    ...APP,
    rows: () =>
      ['archive-thread', 'close-tab', 'new-thread'].map(id => ({
        id,
        group: 'Threads',
        label: id,
        run: () => ran.push(id),
      })),
  });

  for (const id of ['archive-thread', 'close-tab']) {
    const refused = runCommand(id, false);
    assert.match(refused.ok ? '' : refused.reason, /your own key press/);
  }

  assert.deepEqual(ran, []);
  assert.equal(runCommand('new-thread', false).ok, true);
  assert.equal(runCommand('archive-thread', true).ok, true);
  assert.equal(runCommand('close-tab', true).ok, true);
  assert.deepEqual(ran, ['new-thread', 'archive-thread', 'close-tab']);
});

test('approvals: a yes or no, told only when it changes', () => {
  const item = (kind: string, status = 'pending') =>
    ({kind: 'approval', id: kind, status, action: {kind}}) as never;

  assert.equal(isApprovalAsked(item('command')), true);
  assert.equal(isApprovalAsked(item('command', 'approved')), false);
  assert.equal(isApprovalAsked(item('question')), false);

  const heard: boolean[] = [];
  const stop = watchApproval(now => heard.push(now));
  assert.equal(isApprovalWaiting(), false);
  setApprovalWaiting(true);
  setApprovalWaiting(true);
  assert.equal(isApprovalWaiting(), true);
  setApprovalWaiting(false);
  stop();
  setApprovalWaiting(true);
  setApprovalWaiting(false);
  assert.deepEqual(heard, [true, false]);
});

test('focus.save puts the keyboard back, also from the palette, or says it can not', t => {
  class El {
    isConnected = true;
    isContentEditable = false;
    inside = '';
    closest(selector: string) {
      return this.inside && selector.includes(this.inside) ? this : null;
    }
    contains(other: unknown) {
      return other === this;
    }
    focus() {
      page.activeElement = this;
    }
    blur() {
      page.activeElement = page.body;
    }
  }

  const body = new El();
  const page = {body, activeElement: body};
  const before = {
    window: globalThis.window,
    document: globalThis.document,
    HTMLElement: globalThis.HTMLElement,
  };

  Object.assign(globalThis, {
    window: {getSelection: () => null},
    document: page,
    HTMLElement: El,
  });

  t.after(() => void Object.assign(globalThis, before));

  const field = new El();
  const search = new El();
  search.inside = '[data-command-palette]';
  provideApp({...APP, focusBeforePalette: () => field as never});

  field.focus();
  const toField = saveFocus();
  search.focus();
  const fromPalette = saveFocus();
  body.focus();
  const toPage = saveFocus();

  search.focus();
  assert.equal(toField(), true);
  assert.equal(page.activeElement, field);
  search.focus();
  assert.equal(fromPalette(), true);
  assert.equal(page.activeElement, field);
  assert.equal(toPage(), true);
  assert.equal(page.activeElement, body);
  field.isConnected = false;
  assert.equal(toField(), false);
  assert.equal(page.activeElement, body);
});

test("the newest mod's palette opens, unless it won't", () => {
  assert.equal(openReplacement(), false);
  const first = replacePalette(() => true);
  const second = replacePalette(() => false);
  assert.equal(openReplacement(), false);
  second();
  assert.equal(openReplacement(), true);
  const broken = replacePalette(() => {
    throw new Error('gone');
  });

  mock.method(console, 'error', () => {});
  assert.equal(openReplacement(), false);
  broken();
  first();
  assert.equal(openReplacement(), false);
});

// ---- The loader, over a host and a preload of its own ----

interface Started {
  code: string;
  bridge: WindowModBridge;
}

function browser(t: TestContext, {desktop = true} = {}) {
  const onWindow = new Map<string, Set<(e: unknown) => void>>();
  const started: Started[] = [];
  const reported: string[] = [];
  const stored: unknown[] = [];
  /** What was asked of the host, and what a test adds. */
  const order: string[] = [];
  const state = {
    wanted: [] as ModWindowRun[],
    off: null as 'shift' | 'switch' | null,
    asked: 0,
    changed: () => {},
  };

  const fake = {
    n8nWerk: {
      capabilities: {local: desktop},
      modsWindowList: async () => {
        state.asked++;

        return state.wanted;
      },
      modsWindowCode: async (id: string): Promise<ModWindowCode> => {
        order.push('code');
        const item = state.wanted.find(w => w.id === id);
        if (id === 'gone') throw new Error('no such mod');

        return {
          hash: 'h',
          text: `code of ${item?.run}`,
          run: item?.run ?? null,
          storage: {n: 1},
        };
      },
      modsReportUiError: async (e: {message: string}) =>
        void reported.push(e.message),
      modsWindowStore: async (e: unknown) => {
        stored.push(e);
        order.push('store');
      },
      onModsChanged: (fn: () => void) => {
        state.changed = fn;

        return () => {
          state.changed = () => {};
        };
      },
    },
    ...(desktop
      ? {
          n8nWerkWindowMods: {
            off: async () => state.off,
            opens: () => {},
            start: (code: string, bridge: WindowModBridge) =>
              void started.push({code, bridge}),
          },
        }
      : {}),
    open: () => null,
    addEventListener: (type: string, fn: (e: unknown) => void) =>
      void onWindow.set(type, (onWindow.get(type) ?? new Set()).add(fn)),
    removeEventListener: (type: string, fn: (e: unknown) => void) =>
      void onWindow.get(type)?.delete(fn),
  };

  const before = {window: globalThis.window, document: globalThis.document};
  Object.assign(globalThis, {
    window: fake,
    HTMLElement: class {
      click() {}
    },
    document: {querySelectorAll: () => [], baseURI: 'http://app/'},
  });

  t.after(() => void Object.assign(globalThis, before));

  return {
    state,
    started,
    reported,
    stored,
    order,
    fire: (type: string, e: unknown) => {
      for (const fn of onWindow.get(type) ?? []) fn(e);
    },
  };
}

const item = (
  run: string,
  id = 'vim',
  settings: ModWindowRun['settings'] = {},
): ModWindowRun => ({
  id,
  name: 'Vim',
  run,
  hasHost: false,
  settings,
});

test('the loader runs what the host says: starts, reloads, stops, and gives up on what fails', async t => {
  const b = browser(t);
  const {runWindowMods} = (await import(LOADER)) as Loader;

  b.state.wanted = [item('one')];
  const stopAll = runWindowMods();
  await settle();
  assert.deepEqual(
    b.started.map(s => s.code),
    ['code of one'],
  );

  const first = b.started[0]!.bridge;
  const {order} = b;
  first.ready(() => {
    first.store('n', '2');

    return [];
  });

  first.started();
  first.addCommand({id: 'a', title: 'A'}, () => {});

  // Nothing changed for it, so it goes on.
  b.state.changed();
  await settle();
  assert.equal(b.started.length, 1);

  // A setting changes what runs without starting it again.
  const told: unknown[] = [];
  first.watchSettings(all => told.push(all));
  b.state.wanted = [item('one', 'vim', {leader: ','})];
  b.state.changed();
  await settle();
  b.state.changed();
  await settle();
  assert.equal(b.started.length, 1);
  assert.deepEqual(told, [{leader: ','}]);

  // Only while the user presses something.
  provideApp({
    ...APP,
    rows: () => [],
    focus: () => true,
    answer: async () => {},
  });

  setAsked('t1', [{id: 'r1', questions: QUESTIONS.slice(0, 1)}]);
  assert.equal(first.answerQuestion('r1', {0: 'SQLite'}), false);
  b.fire('keydown', {isTrusted: false});
  assert.equal(first.answerQuestion('r1', {0: 'SQLite'}), false);
  b.fire('keydown', {isTrusted: true, repeat: true});
  assert.equal(first.answerQuestion('r1', {0: 'SQLite'}), false);
  b.fire('keydown', {isTrusted: true});
  await settle();
  assert.equal(first.answerQuestion('r1', {0: 'SQLite'}), false);
  b.fire('keydown', {isTrusted: true});
  assert.equal(first.answerQuestion('r1', {0: 'SQLite'}), true);
  setAsked('t1', []);

  // Other code: the old one ends before the new one starts, and reaches nothing any more.
  b.state.wanted = [item('two')];
  b.state.changed();
  await settle();
  // What it stored while stopping is there for the new one.
  assert.deepEqual(order, ['code', 'store', 'code']);
  assert.deepEqual(b.stored, [{id: 'vim', key: 'n', value: 2}]);
  assert.equal(b.started.length, 2);
  assert.equal(first.setFocus('composer'), false);
  assert.equal(first.runCommand('x').ok, false);
  assert.deepEqual(first.listCommands(), []);

  // The next one throws while it starts, so it's stopped, and isn't tried again until it changes.
  const second = b.started[1]!.bridge;
  second.ready(() => {
    order.push('stopped two');

    return [];
  });

  second.failed('Error: at start');
  second.started();
  assert.equal(order.at(-1), 'stopped two');
  assert.deepEqual(b.reported, ['Error: at start']);
  b.state.changed();
  await settle();
  assert.equal(b.started.length, 2);

  // One that doesn't stop cleanly keeps its next version from starting beside it.
  b.state.wanted = [item('three')];
  b.state.changed();
  await settle();
  b.started[2]!.bridge.ready(() => ['Error: still here']);
  b.started[2]!.bridge.started();
  b.state.wanted = [item('four')];
  b.state.changed();
  await settle();
  assert.equal(b.started.length, 3);
  assert.ok(b.reported.includes('Error: still here'));

  // It's gone for good once the host doesn't want it, and everything ends with the page.
  mock.method(console, 'error', () => {});
  b.state.wanted = [item('zero', 'gone'), item('one', 'other')];
  b.state.changed();
  await settle();
  assert.equal(b.started.length, 4);
  let ended = false;
  b.started[3]!.bridge.ready(() => {
    ended = true;

    return [];
  });

  stopAll();
  assert.equal(ended, true);
  addWindowCommand({modId: 'x', modName: 'X', id: 'x', title: 'X', run() {}})();
});

test('the warning about a mod that did not stop stays when mods are turned off', async t => {
  const b = browser(t);
  const {runWindowMods} = (await import(LOADER)) as Loader;
  b.state.wanted = [item('one', 'stubborn')];
  const stopAll = runWindowMods();
  await settle();
  b.started[0]!.bridge.ready(() => ['Error: still here']);
  stopAll();
  await settle();
  assert.ok(notices.has('window-mod-stuck:stubborn'));
});

test('none start with Shift held or --no-window-mods, nor on the web, and the page says why', async t => {
  const {runWindowMods} = (await import(LOADER)) as Loader;
  const {whyWindowModIdle} = (await import(STATUS)) as Status;

  const mod = {
    id: 'vim',
    window: {file: 'w.js', hash: 'h', changed: false, allowsChanges: false},
  } as ModView;

  const none = {mods: new Map<string, never>(), off: null};

  const b = browser(t);
  b.state.wanted = [item('one')];
  b.state.off = 'shift';
  const stop = runWindowMods();
  await settle();
  stop();
  assert.equal(b.started.length, 0);
  assert.equal(whyWindowModIdle(mod, none), null);
  assert.match(
    whyWindowModIdle(mod, {...none, off: 'shift'})!,
    /Shift was held/,
  );

  assert.match(
    whyWindowModIdle(mod, {...none, off: 'switch'})!,
    /--no-window-mods/,
  );

  assert.match(
    whyWindowModIdle(mod, {...none, off: 'reload'})!,
    /reloaded without mods/,
  );

  // The desktop app over a host on another computer, which says so itself.
  const remote = {
    ...mod,
    window: {...mod.window!, unavailable: 'Not on this computer.'},
  };

  assert.equal(whyWindowModIdle(remote, none), 'Not on this computer.');

  const web = browser(t, {desktop: false});
  runWindowMods()();
  await settle();
  assert.equal(web.state.asked, 0);
  assert.match(whyWindowModIdle(mod, none)!, /only in the desktop app/);
});

// ---- Main ----

type Handler = (e: unknown, arg?: unknown) => unknown;

test('main: the switch and Shift turn them off for this start, and only announced addresses leave', async t => {
  const handlers = new Map<string, Handler>();
  let hasSwitch = false;
  t.mock.module('electron', {
    namedExports: {
      app: {commandLine: {hasSwitch: () => hasSwitch}},
      ipcMain: {
        on: (name: string, fn: Handler) => handlers.set(name, fn),
        handle: (name: string, fn: Handler) => handlers.set(name, fn),
      },
    },
  });

  const {mayOpenOutside, registerWindowMods, shiftQuery} =
    await import('../src/main/window-mods.ts');

  const {PAGE_OPENS_CHANNEL, WINDOW_MODS_OFF_CHANNEL, WINDOW_MODS_RUN_CHANNEL} =
    await import('../src/shared/window-mods.ts');

  const ask = (shift: boolean) =>
    handlers.get(WINDOW_MODS_OFF_CHANNEL)!({}, shift);

  registerWindowMods();
  assert.equal(await ask(true), 'shift');
  // It stays so when the window loads again.
  assert.equal(await ask(false), 'shift');

  hasSwitch = true;
  registerWindowMods();
  assert.equal(await ask(false), 'switch');

  const page = {sender: {id: 7}} as Record<string, unknown>;
  const run = handlers.get(WINDOW_MODS_RUN_CHANNEL)!;
  const opens = handlers.get(PAGE_OPENS_CHANNEL)!;
  assert.equal(mayOpenOutside(7, 'https://a/'), true);
  run(page, true);
  assert.equal(mayOpenOutside(7, 'https://a/'), false);
  opens(page, 'https://a/');
  assert.equal(mayOpenOutside(7, 'https://b/'), false);
  assert.equal(mayOpenOutside(7, 'https://a/'), true);
  assert.equal(mayOpenOutside(7, 'https://a/'), false);
  assert.equal(mayOpenOutside(8, 'https://a/'), true);
  // A page that loads again starts without any.
  run(page, false);
  assert.equal(mayOpenOutside(7, 'https://a/'), true);

  assert.equal(shiftQuery('darwin')?.file, '/usr/bin/osascript');
  assert.match(shiftQuery('win32')!.args.at(-1)!, /GetAsyncKeyState\(16\)/);
  assert.equal(shiftQuery('linux'), null);
});

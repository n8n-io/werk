import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createContext, runInContext} from 'node:vm';

import type {WerkWindow} from '@n8n-werk/protocol/host-api/window-mods';

import {windowModKit} from '../src/preload/window-mod-kit.ts';
import type {WindowModBridge} from '../src/shared/window-mods.ts';

/** As much of a page as the kit uses. An element matches the selectors it was made with. */
class FakeElement {
  dataset: Record<string, string> = {};
  style = {cssText: ''};
  textContent = '';
  parent: FakeElement | null = null;
  children: FakeElement[] = [];

  constructor(readonly is: string[] = []) {}

  get isConnected(): boolean {
    return this.is.includes('page') || Boolean(this.parent?.isConnected);
  }

  append(child: FakeElement) {
    child.parent = this;
    this.children.push(child);
  }

  remove() {
    if (this.parent)
      this.parent.children = this.parent.children.filter(c => c !== this);
    this.parent = null;
  }

  contains(other: FakeElement | null): boolean {
    for (let el = other; el; el = el.parent) if (el === this) return true;

    return false;
  }

  closest(selector: string): FakeElement | null {
    const parts = selector.split(', ');
    if (this.is.some(tag => parts.some(p => p.startsWith(tag)))) return this;

    return this.parent?.closest(selector) ?? null;
  }
}

type Listener = (e: unknown) => void;

function listeners() {
  const all = new Map<string, Set<Listener>>();

  return {
    add: (type: string, fn: Listener) =>
      void all.set(type, (all.get(type) ?? new Set()).add(fn)),
    remove: (type: string, fn: Listener) => void all.get(type)?.delete(fn),
    fire: (type: string, e: unknown) => {
      for (const fn of all.get(type) ?? []) fn(e);
    },
    count: () => [...all.values()].reduce((n, set) => n + set.size, 0),
  };
}

function page() {
  const head = new FakeElement(['page']);
  const body = new FakeElement(['page']);
  const onDocument = listeners();
  /** The page's root: a press reaches its listeners after all of the document's. */
  const onRoot = listeners();
  let now = 0;

  return {
    head,
    body,
    onDocument,
    onRoot,
    document: {
      head,
      body,
      documentElement: {
        addEventListener: onRoot.add,
        removeEventListener: onRoot.remove,
      },
      createElement: () => new FakeElement(),
      addEventListener: onDocument.add,
      removeEventListener: onDocument.remove,
    },
    /** Presses keys one after another, 100 ms apart; true when the last one was taken. */
    press(
      keys: string[],
      {at = body, taken = false, ...more}: Record<string, unknown> = {},
    ): boolean {
      let prevented = taken as boolean;

      for (const key of keys) {
        prevented = taken as boolean;
        let stopped = false;
        now += 100;
        const e = {
          key,
          code: '',
          metaKey: false,
          ctrlKey: false,
          altKey: false,
          shiftKey: false,
          isComposing: false,
          timeStamp: now,
          composedPath: () => [at],
          preventDefault: () => {
            prevented = true;
          },
          stopPropagation: () => {
            stopped = true;
          },
          get defaultPrevented() {
            return prevented;
          },
          ...more,
        };

        onDocument.fire('keydown', e);
        if (!stopped) onRoot.fire('keydown', e);
      }

      return prevented;
    },
    wait: (ms: number) => {
      now += ms;
    },
  };
}

function start(
  on: ReturnType<typeof page>,
  code: (werk: WerkWindow) => void,
  extra: Partial<WindowModBridge> = {},
) {
  const errors: string[] = [];
  const calls: unknown[][] = [];
  const onWindow = listeners();
  let stop = (): string[] => [];

  const note =
    <T>(name: string, result: T) =>
    (...args: unknown[]) => {
      calls.push([name, ...args]);

      return result;
    };

  const bridge: WindowModBridge = {
    mod: {id: 'vim', name: 'Vim'},
    mac: true,
    hasHost: false,
    stored: {},
    settings: {},
    watchSettings: () => () => {},
    ready: fn => {
      stop = fn;
    },
    started: () => {},
    failed: message => void errors.push(message),
    listCommands: note('list', []),
    runCommand: note('run', {ok: true as const}),
    addCommand: note('add', () => void calls.push(['removed'])),
    setFocus: note('focus', true),
    saveFocus: note('save', () => true),
    openPalette: note('open', true),
    colorMode: () => 'dark',
    watchColorMode: note('mode', () => {}),
    colorsChanged: note('colors', undefined),
    approvalWaiting: () => true,
    watchApproval: note('approval', () => {}),
    composerText: note('text', 'hi'),
    insertInComposer: note('insert', true),
    replacePalette: note('palette', () => {}),
    watchQuestions: note('watch', () => {}),
    answerQuestion: note('answer', true),
    store: note('store', undefined),
    callHost: async (...args) => note('host', 'pong')(...args),
    onHostEvent: note('event', () => {}),
    ...extra,
  };

  const world = createContext({
    bridge,
    document: on.document,
    Element: FakeElement,
    addEventListener: onWindow.add,
    removeEventListener: onWindow.remove,
    RTCPeerConnection: class {},
    // The mods here are written out here, so they throw these.
    Error,
    Promise,
    // Tests run it through tsx, which names functions with this.
    __name: (fn: unknown) => fn,
  });

  // As the preload does: as text, in another context.
  runInContext(`(${windowModKit.toString()})(bridge)`, world);
  const werk = runInContext('werk', world) as WerkWindow;
  code(werk);

  return {werk, world, errors, calls, onWindow, stop: () => stop()};
}

const typing = new FakeElement(['textarea']);
const terminal = new FakeElement(['.xterm']);
const editor = new FakeElement(['.monaco-editor']);
const dialog = new FakeElement(['[role="dialog"]']);

test('keys: a combination and a run each run once, and are taken', () => {
  const on = page();
  const got: string[] = [];
  start(on, werk => {
    werk.keys.on('Cmd+Shift+P', () => got.push('palette'));
    werk.keys.on('g t', () => got.push('next'));
    werk.keys.on('G', () => got.push('end'));
    werk.keys.on('?', () => got.push('help'));
    werk.keys.on('Escape', () => got.push('out'));
    werk.keys.on('Alt+j', () => got.push('alt'));
    werk.keys.on('Space f', () => got.push('files'));
  });

  assert.equal(on.press(['P'], {metaKey: true, shiftKey: true}), true);
  assert.equal(on.press(['p'], {metaKey: true}), false);
  assert.equal(on.press(['P'], {ctrlKey: true, shiftKey: true}), false);
  assert.equal(on.press(['g', 't']), true);
  assert.equal(on.press(['x', 't']), false);
  on.press(['G'], {shiftKey: true});
  on.press(['?'], {shiftKey: true});
  on.press(['Escape']);
  // What Option+J writes on a Mac.
  on.press(['∆'], {altKey: true, code: 'KeyJ'});
  on.press([' ', 'f']);
  assert.deepEqual(got, [
    'palette',
    'next',
    'end',
    'help',
    'out',
    'alt',
    'files',
  ]);
});

test('keys: Cmd is Ctrl off macOS', () => {
  const on = page();
  const got: string[] = [];
  start(on, werk => werk.keys.on('Cmd+Shift+P', () => got.push('palette')), {
    mac: false,
  });

  on.press(['P'], {metaKey: true, shiftKey: true});
  assert.deepEqual(got, []);
  on.press(['P'], {ctrlKey: true, shiftKey: true});
  assert.deepEqual(got, ['palette']);
});

test('keys: a run forgets its start after a second, or another key', () => {
  const on = page();
  const got: string[] = [];
  start(on, werk => werk.keys.on('g t', () => got.push('next')));
  on.press(['g']);
  on.wait(1500);
  on.press(['t']);
  on.press(['g', 'x', 't']);
  assert.deepEqual(got, []);
  on.press(['g', 'g', 't']);
  assert.deepEqual(got, ['next']);
});

test('keys: what is typed in the message box, a terminal, an editor or a dialog stays there', () => {
  const on = page();
  const got: string[] = [];
  start(on, werk => {
    werk.keys.on('g t', () => got.push('next'));
    werk.keys.on('Escape', () => got.push('escape'));
    werk.keys.on('Ctrl+B', () => got.push('ctrl'));
    werk.keys.on('Cmd+Shift+P', () => got.push('cmd'));
  });

  for (const at of [typing, terminal, editor, dialog]) {
    assert.equal(on.press(['g', 't'], {at}), false);
    assert.equal(on.press(['Escape'], {at}), false);
  }

  // Ctrl+B is a shell's own.
  assert.equal(on.press(['b'], {at: terminal, ctrlKey: true}), false);
  assert.deepEqual(got, []);
  on.press(['P'], {at: typing, metaKey: true, shiftKey: true});
  assert.deepEqual(got, ['cmd']);
  // A character being composed (Japanese, an accent) is no key yet.
  assert.equal(on.press(['Escape'], {isComposing: true}), false);
});

test("keys: the app's own come first, and a button is still pressed", () => {
  const on = page();
  const got: string[] = [];
  start(on, werk => {
    werk.keys.on('Cmd+B', () => got.push('b'));
    werk.keys.on('Space', () => got.push('space'));
  });

  on.press(['b'], {metaKey: true, taken: true});
  assert.equal(on.press([' '], {at: new FakeElement(['button'])}), false);
  assert.deepEqual(got, []);
  on.press([' ']);
  assert.deepEqual(got, ['space']);
});

test('keys: one that can never match is refused where it is written', () => {
  const on = page();
  start(on, werk => {
    for (const keys of ['', 'Hyper+K', 'escape!', 'Cmd+'])
      assert.throws(() => werk.keys.on(keys, () => {}), /is no key/, keys);
  });
});

test('after 10 reloads one press runs one handler, and one of each element is left', () => {
  const on = page();
  let runs = 0;

  const code = (werk: WerkWindow) => {
    werk.keys.on('g t', () => runs++);
    werk.ui.root();
    werk.ui.style('body {}');
  };

  let mod = start(on, code);

  for (let i = 0; i < 10; i++) {
    assert.deepEqual([...mod.stop()], []);
    mod = start(on, code);
  }

  on.press(['g', 't']);
  assert.equal(runs, 1);
  assert.equal(on.body.children.length, 1);
  assert.equal(on.head.children.length, 1);

  mod.stop();
  on.press(['g', 't']);
  assert.equal(runs, 1);
  assert.equal(on.body.children.length + on.head.children.length, 0);
  assert.equal(on.onDocument.count() + on.onRoot.count(), 0);
  assert.equal(mod.onWindow.count(), 0);
});

test('stopping runs onStop first, says what it threw, and undoes the rest anyway', () => {
  const on = page();
  const order: string[] = [];
  const mod = start(on, werk => {
    werk.commands.register({id: 'a', title: 'A', run: () => {}});
    werk.ui.root();
    werk.onStop(() => {
      order.push('first');
      werk.storage.set('last', 'words');
    });

    werk.onStop(() => {
      order.push('second');
      throw new Error('stuck');
    });
  });

  const problems = [...mod.stop()];
  assert.deepEqual(order, ['second', 'first']);
  assert.equal(problems.length, 1);
  assert.match(problems[0]!, /stuck/);
  assert.equal(on.body.children.length, 0);
  assert.deepEqual(mod.calls.slice(-2), [
    ['store', 'last', '"words"'],
    ['removed'],
  ]);

  // A timer it left behind reaches nothing any more.
  const before = mod.calls.length;
  assert.equal(mod.werk.commands.run('new-thread').ok, false);
  assert.equal(mod.werk.composer.insert('x'), false);
  assert.equal(mod.werk.questions.answer('q', {0: 'x'}), false);
  mod.werk.keys.on('x', () => {});
  mod.werk.ui.style('body {}');
  mod.werk.ui.root();
  assert.equal(mod.calls.length, before);
  assert.equal(on.body.children.length + on.head.children.length, 0);
});

test('what a mod throws is told, and goes no further', async () => {
  const on = page();
  let open: () => boolean = () => true;
  const mod = start(
    on,
    werk => {
      werk.keys.on('x', () => {
        throw new Error('in a key');
      });

      werk.keys.on('y', async () => {
        throw new Error('in a promise');
      });

      werk.palette.replace(() => {
        throw new Error('in the palette');
      });
    },
    {
      replacePalette: fn => {
        open = fn;

        return () => {};
      },
    },
  );

  on.press(['x']);
  on.press(['y']);
  assert.equal(open(), false);
  mod.onWindow.fire('error', {error: new Error('in a timer')});
  mod.onWindow.fire('unhandledrejection', {reason: 'plain text'});
  await new Promise(r => setTimeout(r));
  for (const where of ['a key', 'a promise', 'the palette', 'a timer'])
    assert.ok(
      mod.errors.some(e => e.includes(`in ${where}`)),
      where,
    );
  assert.ok(mod.errors.includes('plain text'));
});

test('storage gives back copies, keeps JSON only, and has a limit', () => {
  const mod = start(page(), () => {}, {stored: {old: '{"a":1}'}});
  const {storage} = mod.werk;
  const old = storage.get<{a: number}>('old')!;
  old.a = 2;
  assert.equal(storage.get<{a: number}>('old')?.a, 1);
  assert.equal(storage.get('none'), undefined);

  storage.set('list', [1, 2]);
  storage.set('list', [1, 2]);
  assert.deepEqual(mod.calls, [['store', 'list', '[1,2]']]);
  storage.set('list', undefined);
  assert.deepEqual(mod.calls.at(-1), ['store', 'list', undefined]);

  storage.set('big', 'x'.repeat(1024 * 1024 - 100));
  assert.throws(() => storage.set('more', 'x'.repeat(200)), /1 MB/);
  storage.set('big', 'small again');
  storage.set('more', 'x'.repeat(200));
  assert.throws(() => storage.set('', 1), /key/);
});

test('commands need an id and a title, and host.call needs a host.ts', async () => {
  const {werk} = start(page(), () => {});

  const run = () => {};

  for (const bad of [
    {id: 'a b', title: 'A', run},
    {id: 'a', title: ' ', run},
    {id: 'a', title: 'A'},
  ])
    assert.throws(() => werk.commands.register(bad as never), /werk\.commands/);
  await assert.rejects(werk.host.call('x'), /no host\.ts/);

  const withHost = start(page(), () => {}, {hasHost: true});
  assert.equal(await withHost.werk.host.call('ping', 1), 'pong');
});

test('the kit leaves no way around the policy it can close', () => {
  const {world} = start(page(), () => {});
  assert.equal(runInContext('typeof RTCPeerConnection', world), 'undefined');
  assert.throws(() => runInContext('"use strict"; werk.keys.on = 1', world));
  assert.throws(() => runInContext('"use strict"; werk = 1', world));
});

/** An element inside a mod's own part of the page. */
const partOf = (id: string) => {
  const part = new FakeElement(['[data-werk-mod]']);
  part.dataset.werkMod = id;
  const child = new FakeElement();
  child.parent = part;

  return child;
};

test("keys: while the keyboard is in a mod's part of the page, only that mod gets them", () => {
  const on = page();
  const got: string[] = [];

  for (const id of ['vim', 'ask'])
    start(
      on,
      werk => {
        werk.keys.on('x', () => got.push(`${id} on`));
        werk.keys.capture(e => {
          got.push(`${id} saw`);
          assert.equal(werk.keys.isMine(e), true);
        });
      },
      {mod: {id, name: id}},
    );

  on.press(['x'], {at: partOf('ask')});
  assert.deepEqual(got.splice(0), ['ask saw', 'ask on']);
  // A mod that isn't running, or an old one with only listeners of its own.
  assert.equal(on.press(['x'], {at: partOf('other')}), false);
  assert.deepEqual(got.splice(0), []);
  on.press(['x']);
  assert.deepEqual(got, ['vim saw', 'ask saw', 'vim on']);
});

test('keys.isMine: not what was taken, is being composed, or is for another mod', () => {
  const on = page();
  const {werk, stop} = start(on, () => {});
  const press = (more: object) =>
    werk.keys.isMine({
      defaultPrevented: false,
      isComposing: false,
      keyCode: 74,
      composedPath: () => [on.body],
      ...more,
    } as never);

  assert.equal(press({}), true);
  assert.equal(press({composedPath: () => [partOf('vim')]}), true);
  assert.equal(press({composedPath: () => [partOf('ask')]}), false);
  assert.equal(press({defaultPrevented: true}), false);
  assert.equal(press({isComposing: true}), false);
  assert.equal(press({keyCode: 229}), false);
  stop();
  assert.equal(press({}), false);
});

test('keys.capture: hears all that is left, in order, until one takes it', () => {
  const on = page();
  const got: string[] = [];
  let takes = '';

  let off = () => {};

  const capture = (id: string) => (werk: WerkWindow) => {
    werk.keys.on('g t', () => got.push(`${id} on`));
    const stop = werk.keys.capture(e => {
      got.push(`${id} ${e.key}`);

      return takes === id;
    });

    off = stop;
  };

  const first = start(on, capture('a'), {mod: {id: 'a', name: 'A'}});
  start(on, capture('b'), {mod: {id: 'b', name: 'B'}});

  // In a field and a terminal too, and a key held alone.
  for (const at of [typing, terminal])
    assert.equal(on.press(['Escape'], {at}), false);
  on.press(['Shift']);
  assert.deepEqual(got.splice(0), [
    'a Escape',
    'b Escape',
    'a Escape',
    'b Escape',
    'a Shift',
    'b Shift',
  ]);

  // Taken by the first, neither the second nor any mod's `on` gets it.
  takes = 'a';
  assert.equal(on.press(['g', 't']), true);
  assert.deepEqual(got.splice(0), ['a g', 'a t']);

  // The last one before single keys, though the first mod's `on` was there before it.
  takes = 'b';
  assert.equal(on.press(['g', 't']), true);
  assert.deepEqual(got.splice(0), ['a g', 'b g', 'a t', 'b t']);

  // What the app took, or a character being composed, is no one's.
  on.press(['g'], {taken: true});
  on.press(['g'], {isComposing: true});
  assert.deepEqual(got.splice(0), []);

  off();
  first.stop();
  on.press(['g', 't']);
  assert.deepEqual(got, ['b on']);
});

test('keys.capture: one that throws, or answers later, takes nothing', () => {
  const on = page();
  const mod = start(on, werk => {
    werk.keys.capture(() => {
      throw new Error('in capture');
    });

    werk.keys.capture((async () => true) as never);
  });

  assert.equal(on.press(['j']), false);
  assert.match(mod.errors[0]!, /in capture/);
});

test('settings: what is set now, and only what changed is told', () => {
  let tell: (all: Record<string, string | number | boolean>) => void = () => {};

  const heard: unknown[] = [];
  const {werk, stop} = start(
    page(),
    w => w.settings.onChange(changed => heard.push({...changed})),
    {
      settings: {leader: 'Space', size: 0},
      watchSettings: fn => {
        tell = fn;

        return () => {};
      },
    },
  );

  assert.equal(werk.settings.get('leader'), 'Space');
  assert.equal(werk.settings.get('size'), 0);
  assert.equal(werk.settings.get('none'), undefined);
  assert.equal(werk.settings.get('toString'), undefined);
  tell({leader: 'Space', size: 0});
  tell({leader: ',', on: false});
  assert.equal(werk.settings.get('leader'), ',');
  assert.equal(werk.settings.get('size'), undefined);
  assert.deepEqual(heard, [{leader: ',', size: undefined, on: false}]);
  tell({leader: ',', on: false, toString: 'a'});
  tell({leader: ',', on: false});
  assert.deepEqual(heard.slice(1), [{toString: 'a'}, {toString: undefined}]);
  stop();
  tell({leader: ';'});
  assert.equal(heard.length, 3);
});

test('the rest reaches the app, and nothing does after a stop', () => {
  const {werk, calls, stop} = start(page(), () => {});
  assert.equal(werk.palette.open('split'), true);
  assert.equal(werk.palette.open(), true);
  assert.equal(werk.approvals.waiting(), true);
  assert.equal(werk.theme.mode(), 'dark');
  assert.equal(werk.focus.save()(), true);
  assert.deepEqual(calls.splice(0), [
    ['open', 'split'],
    ['open', ''],
    ['save'],
  ]);

  stop();
  // It never touched the colours, so nothing reads them again.
  assert.deepEqual(calls, []);
  assert.equal(werk.palette.open(), false);
  assert.equal(werk.approvals.waiting(), false);
  assert.equal(werk.focus.save()(), false);
  assert.deepEqual(calls, []);
});

test('theme.changed: editors read the colours again, also once the mod is gone', () => {
  const on = page();
  const mod = start(on, werk => {
    werk.ui.style('body {}');
    werk.theme.changed();
  });

  assert.deepEqual(mod.calls.splice(0), [['colors']]);
  mod.stop();
  assert.equal(on.head.children.length, 0);
  assert.deepEqual(mod.calls, [['colors']]);
});

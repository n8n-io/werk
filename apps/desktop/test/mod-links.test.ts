import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {test} from 'node:test';

import type {WebContents} from 'electron';

import {FrameGestures} from '../src/main/frame-gestures.ts';
import {modMessageHandler} from '../src/renderer/src/features/mods/mod-bridge.ts';
import {
  frameCallGesture,
  userGesture,
  watchFramePresses,
} from '../src/renderer/src/features/mods/mod-gesture.ts';
import {ModLinkPresses} from '../src/renderer/src/features/mods/mod-link-presses.ts';
import {
  setLinkTarget,
  webLinkTarget,
  webUrl,
} from '../src/renderer/src/lib/web-links.ts';

let mods = 0;

function panel() {
  const opened: {url: string; modified?: boolean}[] = [];
  const tabs: unknown[] = [];
  const replies: {ok: boolean; error?: string}[] = [];
  const frame = {
    postMessage: (reply: {ok: boolean; error?: string}) => replies.push(reply),
  } as unknown as Window;

  const bridge = {
    frame: (): Window | null => frame,
    nonce: 'n',
    modId: `mod-${++mods}`,
    ready: () => {},
    rpc: async () => undefined,
    browserOpenModIds: async () => [bridge.modId],
    openBrowserTab: async (url: unknown) => void tabs.push(url),
    userGesture: async () => true,
    openWebLink: (url: string, options?: {modified?: boolean}) =>
      void opened.push({url, modified: options?.modified}),
  };

  const handle = modMessageHandler(bridge);
  const send = (payload: unknown, type = 'open-link') =>
    handle({
      source: frame,
      data: {__loopModNonce: 'n', type, reqId: 1, payload},
    } as MessageEvent);

  return {bridge, opened, tabs, replies, send};
}

test('a mod link the user activated opens, with how it was pressed', async () => {
  const {opened, replies, send} = panel();
  await send({url: 'https://example.com/a'});
  await send({url: 'http://example.com/b', modified: true});
  assert.deepEqual(opened, [
    {url: 'https://example.com/a', modified: false},
    {url: 'http://example.com/b', modified: true},
  ]);

  assert.ok(replies.every(reply => reply.ok));
});

test('a mod link posted without a press is refused, whatever the message claims', async () => {
  const {bridge, opened, replies, send} = panel();
  bridge.userGesture = async () => false;
  await send({url: 'https://example.com/', userGesture: true, isTrusted: true});
  assert.deepEqual(opened, []);
  assert.match(replies[0]?.error ?? '', /only opens when the user/);
});

test('a mod link must be a web address, checked before a press is used up', async () => {
  const {bridge, opened, replies, send} = panel();
  let asked = 0;

  bridge.userGesture = async () => {
    asked += 1;

    return true;
  };

  const refused = [
    null,
    'https://example.com/',
    {},
    {url: 7},
    {url: 'file:///etc/hosts'},
    {url: 'javascript:alert(1)'},
    {url: 'werk-preview://x/'},
    {url: 'https://user:pw@example.com/'},
    {url: '/relative'},
  ];

  for (const payload of refused) await send(payload);

  assert.deepEqual(opened, []);
  assert.equal(asked, 0);
  assert.equal(replies.filter(reply => !reply.ok).length, refused.length);
});

test('a frame replaced while its press is checked opens nothing', async () => {
  const {bridge, opened, send} = panel();

  bridge.userGesture = async () => {
    bridge.frame = () => null;

    return true;
  };

  await send({url: 'https://example.com/'});
  assert.deepEqual(opened, []);
});

test("the link wins over the mod's own request for the same address, once per press", async () => {
  const {bridge, opened, tabs, send} = panel();
  const url = 'http://localhost:3000/';
  // As the frame posts them: the mod's handler first, the link right after it.
  await Promise.all([send(url, 'open-browser-tab'), send({url})]);
  assert.deepEqual([tabs, opened.length], [[], 1]);
  await send(url, 'open-browser-tab');
  assert.deepEqual([tabs, opened.length], [[url], 1]);

  // A refused link leaves the mod's own request alone.
  bridge.userGesture = async () => false;
  await Promise.all([send(url, 'open-browser-tab'), send({url})]);
  assert.deepEqual([tabs, opened.length], [[url, url], 1]);
});

test('a press is only for its mod, its address and its moment', async () => {
  let now = 0;
  const presses = new ModLinkPresses(() => now);
  const yes = Promise.resolve(true);
  presses.add('a', 'https://x/', yes);
  assert.equal(await presses.take('b', 'https://x/'), false);
  assert.equal(await presses.take('a', 'https://y/'), false);
  assert.equal(await presses.take('a', 'https://x/'), true);
  assert.equal(await presses.take('a', 'https://x/'), false);
  presses.add('a', 'https://x/', yes);
  now = 2_001;
  assert.equal(await presses.take('a', 'https://x/'), false);
});

test('a check that fails refuses the link and is reported to the frame', async () => {
  const {bridge, opened, replies, send} = panel();

  bridge.userGesture = async () => {
    throw new Error('main is gone');
  };

  await send({url: 'https://example.com/'});
  assert.deepEqual(opened, []);
  assert.equal(replies[0]?.error, 'main is gone');
});

test('webUrl takes http(s) addresses without a name or password', () => {
  assert.equal(webUrl(' HTTPS://Example.com '), 'https://example.com/');
  assert.equal(webUrl('http://example.com/a?b#c'), 'http://example.com/a?b#c');
  for (const url of ['mailto:a@b.c', 'https://a@b.c/', 'example.com', '#a', 1])
    assert.equal(webUrl(url), undefined);
});

test('a link goes where the user chose, or to the default browser when modified or with no tab to open', () => {
  for (const target of ['system', 'tab', 'side'] as const) {
    setLinkTarget(target);
    assert.equal(webLinkTarget(true), target);
    assert.equal(webLinkTarget(true, {modified: true}), 'system');
    assert.equal(webLinkTarget(false), 'system');
  }

  setLinkTarget('system');
});

function contents() {
  const app = {url: 'http://localhost:5173/', parent: null};
  const mod = {url: 'werk-preview://a/?nonce=one#part', parent: app};
  const other = {url: 'werk-preview://b/?nonce=two', parent: app};
  const inner = {url: 'about:srcdoc', parent: mod};
  const events = Object.assign(new EventEmitter(), {
    focusedFrame: app as {url: string; parent: unknown},
  });

  let now = 0;
  const told: number[] = [];
  const gestures = new FrameGestures(
    press => told.push(press),
    () => now,
  );

  gestures.watch(events as unknown as WebContents);

  return {
    app,
    mod,
    other,
    inner,
    gestures,
    told,
    wait: (ms: number) => (now += ms),
    click: (frame: {url: string; parent: unknown}, button = 'left') => {
      events.focusedFrame = frame;
      events.emit('before-mouse-event', {}, {type: 'mouseUp', button});
      // Electron sends this one only for the page's own input.
      if (frame === app) events.emit('input-event', {}, {type: 'mouseUp'});
    },
    mouseDown: (frame: {url: string; parent: unknown}) => {
      events.focusedFrame = frame;
      events.emit(
        'before-mouse-event',
        {},
        {type: 'mouseDown', button: 'left'},
      );
    },
    move: () => events.emit('before-mouse-event', {}, {type: 'mouseMove'}),
    key: (frame: {url: string; parent: unknown}, input: object) => {
      events.focusedFrame = frame;
      events.emit('before-input-event', {}, {type: 'keyDown', ...input});
    },
    ownClickWhileFrameHasFocus: () => {
      events.focusedFrame = mod;
      events.emit('before-mouse-event', {}, {type: 'mouseUp', button: 'left'});
      events.emit('input-event', {}, {type: 'mouseUp'});
    },
  };
}

test('a press counts once, for the frame it was made in', () => {
  const {gestures, click, mod, other, inner} = contents();
  assert.equal(gestures.take('one'), null, 'no input seen');
  click(mod);
  assert.equal(gestures.take('two'), false);
  assert.equal(gestures.take('one'), true);
  assert.equal(gestures.take('one'), false);
  click(inner, 'middle');
  assert.equal(gestures.take('one'), true);
  click(other);
  assert.equal(gestures.take('one'), false);
  click(mod, 'right');
  assert.equal(gestures.take('one'), false);
});

test("a press in Werk's own page never counts for a frame, even one that took the focus", () => {
  const {gestures, app, mod, click, ownClickWhileFrameHasFocus} = contents();
  click(app);
  assert.equal(gestures.take('one'), false);
  ownClickWhileFrameHasFocus();
  assert.equal(gestures.take('one'), false);
  click(mod);
  click(app);
  assert.equal(gestures.take('one'), false);
});

test('Enter and Space count, other keys, repeats and old presses do not', () => {
  const {gestures, mod, key, wait} = contents();
  key(mod, {key: 'Enter'});
  assert.equal(gestures.take('one'), true);
  key(mod, {key: ' '});
  assert.equal(gestures.take('one'), true);
  key(mod, {key: 'a'});
  key(mod, {key: 'Enter', isAutoRepeat: true});
  assert.equal(gestures.take('one'), false);
  key(mod, {key: 'Enter'});
  wait(2_001);
  assert.equal(gestures.take('one'), false);
});

test('a press made after the frame asked is not used for it, and stays for what it is for', () => {
  const {gestures, told, mod, click} = contents();
  click(mod);
  assert.equal(gestures.take('one'), true);
  const asked = told.at(-1);
  // At the same moment, on its way to the frame while the question is on its way here.
  click(mod);
  assert.equal(gestures.take('one', asked), false);
  assert.equal(gestures.take('one', told.at(-1)), true);
});

test('a call from a frame carries the last press told before it, not one told since', async t => {
  const told = new Set<(press: number) => void>();
  const asked: (number | undefined)[] = [];
  const frame = {} as HTMLIFrameElement;
  const app = {
    onFramePress: (fn: (press: number) => void) => {
      told.add(fn);

      return () => void told.delete(fn);
    },
    takeFrameGesture: async (_nonce: string, upTo?: number) => {
      asked.push(upTo);

      return true;
    },
  };

  const press = (n: number) => told.forEach(fn => fn(n));
  t.after(watchFramePresses(app)!);
  const before = globalThis.document;
  Object.assign(globalThis, {document: {activeElement: frame}});
  t.after(() => void Object.assign(globalThis, {document: before}));

  press(4);
  const byItself = frameCallGesture(app, frame, 'one');
  press(5);
  const pressed = frameCallGesture(app, frame, 'one');
  await byItself();
  await pressed();
  assert.deepEqual(asked, [4, 5]);
});

test('typing, a held button and a used press leave no room for an activation', () => {
  const {gestures, mod, key, click, mouseDown, wait} = contents();
  key(mod, {key: 'a'});
  assert.equal(gestures.take('one'), false, 'typing');
  wait(6_000);
  assert.equal(gestures.take('one'), null, 'long after it');
  mouseDown(mod);
  assert.equal(gestures.take('one'), false, 'before the button is let go');
  click(mod);
  assert.equal(gestures.take('one'), true);
  assert.equal(gestures.take('one'), false, 'the press was used');
});

test('input that is no activation leaves touch and screen readers their link', () => {
  const {gestures, mod, key, move} = contents();
  move();
  for (const name of ['Control', 'Alt', 'Escape']) key(mod, {key: name});
  assert.equal(gestures.take('one'), null);
});

/** A desktop window whose activation is on and whose frame has the focus: only the clocks can refuse. */
function activation() {
  let now = 0;
  let usedUntil = -Infinity;
  const own = {at: -Infinity};

  return {
    own,
    at: (ms: number) => (now = ms),
    checks: {
      take: async (): Promise<boolean | null> => null,
      active: () => true,
      focused: () => true,
      sinceOwnPress: () => now - own.at,
      used: () => now < usedUntil,
      use: (ms: number) => void (usedUntil = now + ms),
    },
  };
}

test("without Electron's record, the activation counts only when it can't be Werk's own", async () => {
  const {own, at, checks} = activation();
  assert.equal(await userGesture({...checks, active: () => false}), false);
  assert.equal(await userGesture({...checks, focused: () => false}), false);
  own.at = 0;
  at(4_999);
  assert.equal(await userGesture(checks), false);
  at(5_000);
  assert.equal(await userGesture(checks), true);
  assert.equal(await userGesture(checks), false);
});

test("the activation doesn't count when Electron saw input that isn't a press to use", async () => {
  const {checks} = activation();
  assert.equal(await userGesture({...checks, take: async () => false}), false);
  assert.equal(await userGesture(checks), true);
});

test("a press in Electron's record needs no more proof, and can't count again as an activation", async () => {
  const {own, checks} = activation();
  own.at = 0;
  const recorded = {...checks, take: async () => true, active: () => false};
  assert.equal(await userGesture(recorded), true);
  own.at = -Infinity;
  assert.equal(await userGesture(checks), false);
  assert.equal(await userGesture(recorded), true, 'the next press');
});

test("in a browser a press right after one in Werk's page counts, but not a burst", async () => {
  const {own, at, checks} = activation();
  const {take: _, ...web} = checks;
  own.at = 0;
  assert.equal(await userGesture(web), true);
  assert.equal(await userGesture(web), false);
  at(500);
  assert.equal(await userGesture(web), true, 'if it is still active');
  at(1_000);
  assert.equal(await userGesture({...web, active: () => false}), false);
});

test('in a browser a press used for something that opens no window is used up while it is still active', async () => {
  const {at, checks} = activation();
  const {take: _, ...web} = checks;
  assert.equal(await userGesture(web, false), true);
  at(4_999);
  assert.equal(await userGesture(web, false), false);
  assert.equal(await userGesture(web), false, 'nor for a link');
  at(5_000);
  assert.equal(await userGesture(web, false), true);
});

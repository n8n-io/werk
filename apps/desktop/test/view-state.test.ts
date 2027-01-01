import assert from 'node:assert/strict';
import {before, beforeEach, mock, test} from 'node:test';

import {withViewStateEntries} from '@n8n-werk/protocol/host-api/view-state';

type Entries = Record<string, unknown>;
type Push = (event: {key: string; value: unknown}) => void;

/** The host, as every window shares it. */
let stored: Entries;
let calls: Entries[];
/** What a call waits for before it reaches the host. */
let arrives: Promise<void>;
let online: boolean;
const listeners = new Set<Push>();

/** Changes entries on the host, as any window does; `heard` is whether its push reaches this one. */
function change(changes: Entries, heard = true) {
  const drafts = withViewStateEntries(stored.drafts, changes);
  stored = {...stored, drafts};
  if (!heard) return;
  for (const push of listeners) push({key: 'drafts', value: drafts ?? null});
}

const page = Object.assign(new EventTarget(), {
  n8nWerk: {
    getViewState: async () => stored,
    updateViewState: async (_key: string, changes: Entries) => {
      calls.push(changes);
      await arrives;
      if (!online) throw new Error('offline');
      change(changes);
    },
    onViewStateChanged: (push: Push) => {
      listeners.add(push);

      return () => listeners.delete(push);
    },
  },
});

let reconnected: string;
let viewState: typeof import('../src/renderer/src/lib/view-state.ts').viewState;

before(async () => {
  // Before the module loads: it listens to the window for reconnecting and for the page going.
  (globalThis as {window?: unknown}).window = page;
  mock.timers.enable({apis: ['setTimeout']});
  stored = {copiedFromWindow: true};

  const host = await import('../src/renderer/src/lib/host.ts');
  const module = await import('../src/renderer/src/lib/view-state.ts');
  reconnected = host.HOST_RECONNECTED_EVENT;
  viewState = module.viewState;
  await module.loadViewState();
});

/** Lets calls and what follows them finish; only setTimeout is mocked. */
const settle = () => new Promise<void>(resolve => setImmediate(resolve));

const wait = async (ms: number) => {
  mock.timers.tick(ms);
  await settle();
};

beforeEach(() => {
  arrives = Promise.resolve();
  online = true;
  change({a: null, b: null, c: null});
  change({a: 'one', b: 'two'});
  calls = [];
});

test('a change waiting to be sent does not bring back what another window removed', async () => {
  viewState.update('drafts', {b: 'typing'}, {delay: 300});
  change({a: null});
  assert.deepEqual(viewState.get('drafts'), {b: 'typing'});

  await wait(300);
  assert.deepEqual(calls, [{b: 'typing'}]);
  assert.deepEqual(stored.drafts, {b: 'typing'});
});

test('a removal made while the text is being saved goes out after it', async () => {
  let arrive = () => {};
  arrives = new Promise(resolve => {
    arrive = resolve;
  });

  viewState.update('drafts', {a: 'last words'});
  await wait(0);
  viewState.update('drafts', {a: null});
  await wait(0);
  assert.deepEqual(calls, [{a: 'last words'}]);

  arrive();
  await settle();
  assert.deepEqual(calls, [{a: 'last words'}, {a: null}]);
  assert.deepEqual(stored.drafts, {b: 'two'});
  assert.deepEqual(viewState.get('drafts'), {b: 'two'});
});

test('reconnecting sends a removal the host never got', async t => {
  t.mock.method(console, 'error', () => {});
  online = false;
  viewState.update('drafts', {a: null});
  await wait(0);
  assert.deepEqual(stored.drafts, {a: 'one', b: 'two'});

  online = true;
  page.dispatchEvent(new Event(reconnected));
  await settle();
  assert.deepEqual(stored.drafts, {b: 'two'});
});

test('reconnecting takes in what other windows changed meanwhile', async () => {
  change({b: null, c: 'elsewhere'}, false);
  assert.deepEqual(viewState.get('drafts'), {a: 'one', b: 'two'});

  page.dispatchEvent(new Event(reconnected));
  await settle();
  assert.deepEqual(viewState.get('drafts'), {a: 'one', c: 'elsewhere'});
  assert.deepEqual(calls, []);
});

test('a page that goes away posts what it has not saved', () => {
  viewState.update('drafts', {a: 'unsaved'}, {delay: 300});
  page.dispatchEvent(new Event('beforeunload'));
  assert.deepEqual(calls, [{a: 'unsaved'}]);
});

test('over the most a map keeps, the entries changed longest ago drop out', async () => {
  viewState.update('drafts', {a: 'one again'}, {max: 2});
  viewState.update('drafts', {c: 'three'}, {max: 2});
  await wait(0);
  assert.deepEqual(stored.drafts, {a: 'one again', c: 'three'});
});

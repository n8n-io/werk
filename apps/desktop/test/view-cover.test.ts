import assert from 'node:assert/strict';
import {mock, test} from 'node:test';

mock.module('@/features/hub', {
  exports: {isHubView: () => true},
});

mock.module('@/features/workspaces', {
  exports: {PROJECT_TABS: [{id: 'general'}]},
});

mock.module('@/lib/hooks', {
  exports: {useStableCallback: (fn: unknown) => fn},
});

mock.module('@/lib/unsaved-changes', {
  exports: {leaveBlocked: () => false},
});

// Loaded through a variable so tsconfig.node.json doesn't pull renderer aliases into its program.
const viewModule = '../src/renderer/src/app/use-view.ts';
const load = () => import(viewModule);

const conversation = {
  page: {kind: 'conversation' as const},
  covers: [],
  tab: null,
};

test('closing Usage reveals the Bots rail it was opened over', async () => {
  const {frontCover, viewReducer} = await load();
  const bots = viewReducer(conversation, {
    type: 'cover',
    cover: {kind: 'rail', page: 'bots'},
  });

  const usage = viewReducer(bots, {
    type: 'cover',
    cover: {kind: 'usage'},
  });

  assert.deepEqual(usage.covers, [
    {kind: 'rail', page: 'bots'},
    {kind: 'usage'},
  ]);

  assert.deepEqual(frontCover(usage), {kind: 'usage'});

  const closed = viewReducer(usage, {type: 'uncover', kind: 'usage'});

  assert.deepEqual(closed.covers, [{kind: 'rail', page: 'bots'}]);
  assert.deepEqual(frontCover(closed), {kind: 'rail', page: 'bots'});
});

test('opening another cover from Usage closes Usage', async () => {
  const {frontCover, viewReducer} = await load();
  const bots = viewReducer(conversation, {
    type: 'cover',
    cover: {kind: 'rail', page: 'bots'},
  });

  const usage = viewReducer(bots, {
    type: 'cover',
    cover: {kind: 'usage'},
  });

  const memory = viewReducer(usage, {
    type: 'cover',
    cover: {kind: 'rail', page: 'memory'},
  });

  assert.deepEqual(memory.covers, [{kind: 'rail', page: 'memory'}]);
  assert.deepEqual(frontCover(memory), {kind: 'rail', page: 'memory'});
});

test('leaving for a thread clears Usage and the cover underneath it', async () => {
  const {frontCover, viewReducer} = await load();
  const bots = viewReducer(conversation, {
    type: 'cover',
    cover: {kind: 'rail', page: 'bots'},
  });

  const usage = viewReducer(bots, {
    type: 'cover',
    cover: {kind: 'usage'},
  });

  const thread = viewReducer(usage, {type: 'leave'});

  assert.deepEqual(thread.covers, []);
  assert.equal(frontCover(thread), undefined);
});

test('switching threads from Usage clears Usage and the cover underneath it', async () => {
  const {frontCover, viewReducer} = await load();
  const bots = viewReducer(conversation, {
    type: 'cover',
    cover: {kind: 'rail', page: 'bots'},
  });

  const usage = viewReducer(bots, {
    type: 'cover',
    cover: {kind: 'usage'},
  });

  const next = viewReducer(usage, {
    type: 'thread-shown',
    keepCovers: false,
  });

  assert.deepEqual(next.covers, []);
  assert.equal(frontCover(next), undefined);
});

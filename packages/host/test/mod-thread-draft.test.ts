import assert from 'node:assert/strict';
import {test} from 'node:test';

import type {AppContext} from '../src/app-context.ts';
import {draftModThread} from '../src/composition/mods.ts';

function setup(cloudOnly = false) {
  const pushed: unknown[] = [];
  const projects = [
    {id: 'app', worktrees: [{id: 'wt', placement: 'local'}]},
    {id: 'site', worktrees: []},
    {id: 'bot-place', worktrees: []},
  ];

  const threads = [
    {id: 't', workspaceId: 'app', worktreeId: 'wt', placement: 'local'},
  ];

  const ctx = {
    env: {cloudOnly},
    events: {push: (_name: string, payload: unknown) => pushed.push(payload)},
    bots: {
      all: () => [{workspaceId: 'bot-place'}],
      ofWorkspace: (id: string) => (id === 'bot-place' ? {} : undefined),
    },
    store: {
      projects,
      threads,
      thread: (id: string) => threads.find(t => t.id === id),
      workspace: (id: string) => projects.find(p => p.id === id),
    },
  } as unknown as AppContext;

  return {ctx, pushed};
}

const at = (
  workspaceId: string,
  worktreeId: string | null,
  placement: string,
) => ({
  modName: 'M',
  workspaceId,
  worktreeId,
  placement,
  prompt: 'p',
});

test('a draft opens where the named thread works, else in the main checkout', () => {
  const {ctx, pushed} = setup();
  draftModThread(ctx, {prompt: 'p', threadId: 't'}, 'M');
  draftModThread(ctx, {prompt: 'p', workspaceId: 'app'}, 'M');
  draftModThread(ctx, {prompt: 'p', workspaceId: 'site', threadId: 't'}, 'M');

  assert.deepEqual(pushed, [
    at('app', 'wt', 'local'),
    at('app', null, 'local'),
    at('site', null, 'local'),
  ]);
});

test('a cloud-only host opens it in the cloud checkout', () => {
  const {ctx, pushed} = setup(true);
  draftModThread(ctx, {prompt: 'p', threadId: 't'}, 'M');

  assert.deepEqual(pushed, [at('app', null, 'cloud')]);
});

test('a draft without workspaceId or threadId defaults to the most recent non-bot workspace', () => {
  const {ctx, pushed} = setup();
  draftModThread(ctx, {prompt: 'p'}, 'M');

  assert.deepEqual(pushed, [at('app', null, 'local')]);
});

test('a draft forwards structured references and supports drafting into an existing thread', () => {
  const {ctx, pushed} = setup();
  const references = [
    {
      id: 'part-radome-lid',
      label: '@radome_lid',
      kind: 'cad-part',
      summary: 'Radome lid shell',
      source: '3D Build',
      data: {
        modelPath: 'cad/drone.glb',
        partId: 'radome_lid',
        coordinates: {x: 0, y: 12.5, z: 44},
        measurementsMm: {width: 142, depth: 142, height: 38},
      },
    },
  ];

  draftModThread(
    ctx,
    {prompt: '@Werk make it grey', workspaceId: 'app', references},
    '3D Build',
  );

  draftModThread(
    ctx,
    {
      target: 'thread',
      threadId: 't',
      prompt: '@Werk make it grey',
      references,
    },
    '3D Build',
  );

  assert.deepEqual(pushed, [
    {
      modName: '3D Build',
      workspaceId: 'app',
      worktreeId: null,
      placement: 'local',
      prompt: '@Werk make it grey',
      references,
    },
    {
      modName: '3D Build',
      workspaceId: 'app',
      worktreeId: 'wt',
      placement: 'local',
      threadId: 't',
      prompt: '@Werk make it grey',
      references,
    },
  ]);

  assert.throws(() =>
    draftModThread(ctx, {target: 'thread', prompt: 'missing threadId'}, 'M'),
  );
});

test('a draft is refused without a workspace a thread can start in', () => {
  const {ctx, pushed} = setup();

  for (const input of [
    {threadId: 'gone'},
    {workspaceId: 'gone'},
    {workspaceId: 'bot-place'},
  ])
    assert.throws(() => draftModThread(ctx, {prompt: 'p', ...input}, 'M'));

  // Also throws when no non-bot workspaces exist at all
  const emptyCtx = {
    env: {cloudOnly: false},
    events: {push: () => {}},
    bots: {all: () => [], ofWorkspace: () => undefined},
    store: {
      workspaces: [],
      threads: [],
      thread: () => undefined,
      workspace: () => undefined,
    },
  } as unknown as AppContext;

  assert.throws(() => draftModThread(emptyCtx, {prompt: 'p'}, 'M'));
  assert.equal(pushed.length, 0);
});

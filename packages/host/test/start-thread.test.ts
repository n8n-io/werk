import assert from 'node:assert/strict';
import {mkdirSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test, type TestContext} from 'node:test';

import {StartThreadInput} from '@n8n-werk/protocol/host-api/inputs';
import type {
  ModPromptRequest,
  ModWorkspaceOverview,
} from '@n8n-werk/protocol/host-api/mods';

import {createHost} from '../src/index.ts';
import {testEnv} from './host-env.ts';

async function setup(t: TestContext, projects = true) {
  const dir = mkdtempSync(join(tmpdir(), 'werk-start-thread-'));
  const {
    handlers,
    context: ctx,
    dispose,
  } = await createHost({
    env: {...testEnv(join(dir, 'data')), featureFlags: {projects}},
    loadCatalog: false,
  });

  t.after(async () => {
    await dispose();
    rmSync(dir, {recursive: true, force: true});
  });

  const {store} = ctx;
  const {id: workspaceId} = store.createWorkspace({
    name: 'App',
    sources: [{kind: 'folder', path: dir}],
  });

  store.saveWorkspaceGroup(workspaceId, {
    id: 'release',
    name: 'Release',
    description: '',
    notes: '',
    worktreeIds: [],
    issueIds: [],
    linearProjectIds: [],
  });

  store.addWorktree(workspaceId, {
    id: 'tree',
    createdAt: Date.now(),
    repos: [{repoRoot: dir, path: dir, branch: 'release', baseBranch: null}],
  });

  t.mock.method(ctx, 'runtime', () => ({}));
  const turns = t.mock.method(ctx, 'startTurn', async () => {});
  const start = async (destination: Partial<StartThreadInput> = {}) =>
    handlers.startThread(
      StartThreadInput.parse({
        workspaceId,
        text: 'Check changes',
        attachments: [],
        autoTitle: false,
        ...destination,
      }),
    );

  return {ctx, store, workspaceId, start, turns};
}

test('background starts preserve selection, settings and worktree ownership', async t => {
  const {ctx, store, workspaceId, start, turns} = await setup(t);
  const open = store.createThread(workspaceId, 'Already open');
  ctx.activate(workspaceId, open.id);
  const direct = await start({
    workspaceGroupId: 'release',
    policy: 'read-only',
  });

  assert.equal(store.thread(direct)?.workspaceGroupId, 'release');
  assert.equal(store.thread(direct)?.policy, 'read-only');
  assert.equal(store.activeThreadId, open.id);

  store.moveWorktreesToGroup(workspaceId, 'release', ['tree']);
  ctx.activate(workspaceId, null, 'tree', 'local');
  const main = await start();
  assert.equal(store.thread(main)?.workspaceGroupId, undefined);
  assert.ok(!store.thread(main)?.worktreeId);
  const child = await start({workspaceGroupId: 'release', worktreeId: 'tree'});
  assert.equal(store.thread(child)?.worktreeId, 'tree');
  assert.equal(store.thread(child)?.workspaceGroupId, undefined);
  assert.equal(store.thread(child)?.placement, 'local');
  assert.equal(store.activeThreadId, null);
  assert.equal(store.draftWorktreeId, 'tree');
  assert.equal(store.workspace(workspaceId)?.worktrees?.length, 1);
  assert.deepEqual(
    turns.mock.calls.map(c => c.arguments[0]),
    [direct, main, child],
  );
});

test('stale worktree projects and foreign destinations fail before a thread is created', async t => {
  const {store, workspaceId, start, turns} = await setup(t);
  const other = store.createWorkspace({name: 'Other', sources: []});
  await assert.rejects(
    start({workspaceId: other.id, workspaceGroupId: 'release'}),
    /project not found/i,
  );

  await assert.rejects(
    start({workspaceId: other.id, worktreeId: 'tree'}),
    /worktree not found/i,
  );

  const pending = start({workspaceGroupId: 'default', worktreeId: 'tree'});
  store.moveWorktreesToGroup(workspaceId, 'release', ['tree']);
  await assert.rejects(pending, /no longer in this project/);
  store.moveWorktreesToGroup(workspaceId, 'default', ['tree']);
  await assert.rejects(
    start({workspaceGroupId: 'release', worktreeId: 'tree'}),
    /no longer in this project/,
  );

  assert.equal(store.threads.length, 0);
  assert.equal(turns.mock.callCount(), 0);
});

test('explicit projects require the flag but worktrees alone do not', async t => {
  const {store, start} = await setup(t, false);
  await assert.rejects(
    start({workspaceGroupId: 'release'}),
    /Projects is turned off/,
  );

  assert.equal(
    store.thread(await start({worktreeId: 'tree'}))?.worktreeId,
    'tree',
  );
});

test('an unavailable worktree never falls back to the main checkout', async t => {
  const {store, workspaceId, start} = await setup(t);

  for (const placement of ['local', 'cloud'] as const) {
    store.addWorktree(workspaceId, {
      id: placement,
      ...(placement === 'cloud' && {placement}),
      createdAt: Date.now(),
      repos: [{repoRoot: '', path: '', branch: 'elsewhere', baseBranch: null}],
    });

    await assert.rejects(
      start({worktreeId: placement}),
      placement === 'local' ? /another computer/ : /Cloud is turned off/,
    );
  }

  assert.equal(store.threads.length, 0);
});

async function modFixture(
  t: TestContext,
  permissions = [
    'workspace.read',
    'ui.slots',
    'threads.events',
    'threads.control',
    'threads.approvals',
  ],
) {
  const fixture = await setup(t);
  const {ctx, workspaceId} = fixture;
  const dir = join(ctx.mods.userDir, 'monitor');
  mkdirSync(dir, {recursive: true});
  writeFileSync(
    join(dir, 'mod.json'),
    JSON.stringify({
      id: 'monitor',
      name: 'Monitor',
      description: 'Test the ordinary thread APIs.',
      host: 'host.mjs',
      permissions,
    }),
  );

  writeFileSync(
    join(dir, 'host.mjs'),
    `export default {onStart(ctx) {
      if(${permissions.includes('ui.slots')})ctx.ui.registerPanel({id:'monitor',title:'Monitor',renderHtml:async()=>JSON.stringify(ctx.workspace.overview())});
      ctx.rpc.handle('overview',()=>ctx.workspace.overview());
      for(const name of ['start','turn','toolOutput','message','stop','confirmResponse'])
        ctx.rpc.handle(name,args=>ctx.threads[name](...args));
    }};`,
  );

  await ctx.mods.start();
  ctx.mods.setWorkspaces('monitor', [workspaceId]);
  let approve = true;
  ctx.events.subscribe((name, payload) => {
    if (name === 'modPromptRequest')
      ctx.mods.respondPrompt({
        requestId: (payload as ModPromptRequest).requestId,
        cancelled: false,
        value: approve,
      });
  });

  return {
    ...fixture,
    deny: () => {
      approve = false;
    },
    rpc: (name: string, ...args: unknown[]) =>
      ctx.mods.callRpc('monitor', name, args),
  };
}

test('mod overview and direct targets enforce the same visibility and workspace scope', async t => {
  const {ctx, workspaceId, store, rpc} = await modFixture(t);
  const other = store.createWorkspace({name: 'Other', sources: []});
  const outside = store.createThread(other.id, 'Outside');
  const hidden = store.createThread(workspaceId, 'Hidden');
  store.updateThread(hidden.id, {archivedAt: Date.now()});
  const visible = store.createThread(workspaceId, 'Visible');
  store.moveWorktreesToGroup(workspaceId, 'release', ['tree']);
  const overview = (await rpc('overview')) as ModWorkspaceOverview;
  assert.deepEqual(
    overview.threads.map(t => t.id),
    [visible.id],
  );

  assert.deepEqual(
    overview.workspaces.map(w => w.id),
    [workspaceId],
  );

  assert.equal(
    overview.workspaces[0]?.worktrees?.[0]?.workspaceGroupId,
    'release',
  );

  assert.equal('credentials' in overview.settings, false);
  await assert.rejects(
    ctx.mods.renderUi(
      {
        modId: 'monitor',
        kind: 'panel',
        slotId: 'monitor',
        context: {workspaceId},
      },
      {diagnostic: true},
    ),
    /not available to agents/,
  );
  await assert.rejects(rpc('turn', hidden.id), /not available/);
  await assert.rejects(rpc('message', outside.id, 'No'), /not available/);
  await assert.rejects(
    ctx.mods.callRpc('monitor', 'stop', [visible.id], workspaceId, 'agent'),
    /agents/,
  );
});

test('mod control validates before starting, sends idle messages, steers busy threads and respects cancellation', async t => {
  const {ctx, workspaceId, store, turns, rpc, deny} = await modFixture(t);
  const input = {
    workspaceId,
    workspaceGroupId: 'release',
    text: 'Review',
    policy: 'read-only',
  };

  await assert.rejects(
    rpc('start', {...input, unattended: true}),
    /unattended/,
  );

  const id = (await rpc('start', input)) as string;
  assert.equal(store.thread(id)?.policy, 'read-only');
  await rpc('message', id, 'Next');
  assert.equal(turns.mock.callCount(), 2);
  t.mock.method(ctx.threads, 'busy', () => true);
  t.mock.method(ctx.queue, 'add', () => 'queued');
  const steer = t.mock.method(ctx.queue, 'steer', () => 'steer');
  await rpc('message', id, 'Update');
  assert.deepEqual(steer.mock.calls[0]?.arguments, [id, 'queued']);
  const tell = t.mock.method(ctx, 'tell', async () => {});
  await rpc('stop', id);
  assert.deepEqual(tell.mock.calls[0]?.arguments, [
    id,
    {type: 'session.cancel'},
  ]);

  deny();
  await assert.rejects(rpc('stop', id), /cancelled/);
  assert.equal(tell.mock.callCount(), 1);
});

test('question responses must match the pending request and cannot inject other client messages', async t => {
  const {ctx, workspaceId, store, rpc} = await modFixture(t);
  const {id} = store.createThread(workspaceId, 'Visible');
  const action = {
    kind: 'question',
    questions: [{type: 'confirm', prompt: 'Proceed?'}],
  };

  t.mock.method(ctx.threads, 'busy', () => true);
  t.mock.method(ctx.threads, 'cachedEvents', () => [
    {type: 'approval.request', requestId: 'ask', action},
  ]);

  const tell = t.mock.method(ctx, 'tell', async () => {});
  const reply = {
    type: 'approval.respond',
    decision: 'approve',
    requestId: 'ask',
    revised: {...action, answers: [{yes: true}]},
  };

  await assert.rejects(rpc('confirmResponse', id, {type: 'session.cancel'}));
  await assert.rejects(rpc('confirmResponse', id, {...reply, remember: []}));
  await rpc('confirmResponse', id, reply);
  assert.deepEqual(
    tell.mock.calls.map(c => c.arguments),
    [[id, reply]],
  );
});

test('mod access permissions are independent', async t => {
  const {rpc} = await modFixture(t, []);
  for (const [method, permission] of Object.entries({
    overview: 'workspace.read',
    turn: 'threads.events',
    start: 'threads.control',
    confirmResponse: 'threads.approvals',
  }))
    await assert.rejects(rpc(method), new RegExp(permission));
});

test('mod reads page persisted turns by exclusive sequence and resolve one child result', async t => {
  const {store, workspaceId, rpc} = await modFixture(t);
  const {id: sessionId} = store.createThread(workspaceId, 'Recorded');
  const usage = {inputTokens: 1, outputTokens: 1};
  await store.saveThread(sessionId, {
    history: [],
    events: [
      {sessionId, seq: 1, type: 'turn.started', text: 'One'},
      {
        sessionId,
        seq: 2,
        type: 'tool.finished',
        callId: 'child',
        ok: true,
        summary: 'done',
        output: 'report',
      },
      {sessionId, seq: 3, type: 'turn.finished', status: 'completed', usage},
      {sessionId, seq: 4, type: 'turn.started', text: 'Two'},
      {sessionId, seq: 5, type: 'turn.finished', status: 'completed', usage},
    ],
  });

  const page = async (before?: number) =>
    ((await rpc('turn', sessionId, before)) as {seq: number}[]).map(e => e.seq);

  assert.deepEqual(await page(), [4, 5]);
  assert.deepEqual(await page(4), [1, 2, 3]);
  assert.equal(await rpc('toolOutput', sessionId, 2), 'report');
  assert.equal(await rpc('toolOutput', sessionId, 3), null);
});

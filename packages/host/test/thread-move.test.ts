import assert from 'node:assert/strict';
import {test} from 'node:test';

import {appTools} from '@n8n-werk/core';
import {AppProposal} from '@n8n-werk/protocol';

import type {AppContext} from '../src/app-context';
import {threadWorktreeHost} from '../src/worktrees/thread-move';

function fixture(projects = true) {
  const group = {id: 'g', name: 'Launch', worktreeIds: ['one']};
  const project = {
    id: 'ws',
    name: 'Product',
    sources: [],
    groups: [group],
    worktrees: [
      {id: 'one', name: 'Search', repos: []},
      {id: 'two', name: 'API', repos: [{branch: 'feat/api'}]},
    ],
  };

  const thread = {
    workspaceId: 'ws',
    worktreeId: 'one' as string | null,
  };

  const writes: unknown[] = [];
  const retargets: string[] = [];
  const host = threadWorktreeHost(
    {
      // A move between projects changes membership only: no thread's sandbox follows it.
      threads: {retarget: (id: string) => retargets.push(id)},
      store: {
        thread: () => thread,
        workspace: () => project,
        refresh: async () => {},
        moveWorktreesToGroup: (...args: unknown[]) => writes.push(args),
      },
      settings: {
        featureFlag: (id: string) => projects && id === 'projects',
        worktreeCopy: [],
      },
      effectivePlacement: () => 'local',
      broadcastWorkspace: () => writes.push('broadcast'),
    } as unknown as AppContext,
    't',
  );

  const tool = (auto = false) =>
    appTools({worktree: host, projects, autoApprove: {worktree: () => auto}})
      .deferred![0]!.tools.werk_worktree!;

  return {project, thread, writes, retargets, host, tool};
}

const move = {
  action: 'move_to_project',
  to: 'Launch',
  worktree: 'feat/api',
} as const;

test('werk_worktree lists memberships and moves only the approved tree, without switching this thread', async () => {
  const {host, writes, tool} = fixture();
  const shown = await host.show();
  assert.match(shown, /Search .*current.* in Launch/);
  assert.match(shown, /API .*feat\/api.* in No project/);
  const chat = tool();
  const approval = await chat.policy.approval!(move, {} as never);
  assert.ok(approval?.action.kind === 'app');
  assert.equal(approval.decision, 'ask');
  const proposal = AppProposal.parse(approval.action.proposal);
  assert.ok(
    proposal.domain === 'worktree' && proposal.action === 'move_to_project',
  );

  assert.equal(proposal.worktreeId, 'two');
  assert.deepEqual(
    approval.revise!({kind: 'app', proposal: {...proposal, worktreeId: 'one'}}),
    approval.action,
  );

  assert.deepEqual(writes, []);
  const result = await chat.run(move, {approved: approval.action} as never);
  assert.equal(result.ok, true);
  assert.deepEqual(writes, [['ws', 'g', ['two']], 'broadcast']);
});

test('with projects off, show lists other worktrees without memberships, and moves between projects are refused', async () => {
  const {host, thread, tool, writes} = fixture(false);
  const shown = await host.show();
  assert.match(
    shown,
    /Other places: main \(the main checkout\), API \(feat\/api\)\./,
  );

  assert.doesNotMatch(shown, /Launch|No project|Projects in workspace/);
  thread.worktreeId = null;
  assert.match(await host.show(), /Other places: Search .*API/);
  assert.equal(tool().spec.parse(move).ok, false);
  await assert.rejects(host.plan(move), /Projects is turned off/);
  assert.deepEqual(writes, []);
});

test('omitting worktree moves the current tree to default under the existing auto-approval setting', async () => {
  const {host, tool, writes} = fixture();
  const allowed = await tool(true).policy.approval!(
    {action: move.action, to: 'default'},
    {} as never,
  );

  assert.equal(allowed?.decision, 'allow');
  assert.ok(allowed?.action.kind === 'app');
  assert.ok(allowed.action.proposal.domain === 'worktree');
  await host.apply(allowed.action.proposal);
  assert.deepEqual(writes, [['ws', 'default', ['one']], 'broadcast']);
});

test('project moves refuse ambiguous, unknown and main checkout targets', async () => {
  const {host, thread, project} = fixture();
  thread.worktreeId = null;
  await assert.rejects(
    host.plan({action: move.action, to: 'g'}),
    /main checkout/,
  );

  await assert.rejects(
    host.plan({...move, worktree: 'unknown'}),
    /No worktree/,
  );

  await assert.rejects(host.plan({...move, to: 'unknown'}), /No project/);
  project.groups.push({id: 'g2', name: 'LAUNCH', worktreeIds: []});
  await assert.rejects(host.plan(move), /Ambiguous project/);
  project.worktrees[0]!.name = 'feat/api';
  await assert.rejects(host.plan({...move, to: 'g'}), /Ambiguous worktree/);
});

test('approval cannot follow a thread to another workspace or overwrite a newer assignment', async () => {
  const {host, project, writes} = fixture();
  const plan = await host.plan(move);
  assert.ok(plan.action === 'move_to_project');
  const approved = {...plan, domain: 'worktree' as const};
  project.id = 'other';
  await assert.rejects(host.apply(approved), /changed workspaces/);
  project.id = 'ws';
  project.groups.push({id: 'g2', name: 'New', worktreeIds: ['two']});
  await assert.rejects(host.apply(approved), /changed since/);
  assert.deepEqual(writes, []);
});

test('worktree switch waits for an in-flight project git lock instead of failing immediately', async () => {
  const {GitLocks} = await import('../src/git/git-locks');
  const gitLocks = new GitLocks();
  const retargets: string[] = [];
  let movedTo: string | null = null;
  const project = {
    id: 'ws',
    name: 'Product',
    sources: [],
    worktrees: [
      {id: 'one', name: 'Search', repos: []},
      {
        id: 'two',
        name: 'API',
        repos: [{repoRoot: '/r', path: '/wt-two', branch: 'feat/api'}],
      },
    ],
  };

  const thread = {
    id: 'th-1',
    workspaceId: 'ws',
    worktreeId: 'one' as string | null,
    placement: 'local' as const,
  };

  const host = threadWorktreeHost(
    {
      gitLocks,
      threads: {
        retarget: (id: string) => retargets.push(id),
        invalidate: () => {},
      },
      store: {
        thread: () => thread,
        workspace: () => project,
        setThreadsWorktree: (_ids: string[], wtId: string | null) => {
          movedTo = wtId;
          thread.worktreeId = wtId;
        },
        toPublicWorkspace: () => ({
          id: 'ws',
          name: 'Product',
          sources: [],
          worktrees: [],
        }),
      },
      settings: {
        featureFlag: () => false,
        worktreeCopy: [],
      },
      effectivePlacement: () => 'local',
      broadcastWorkspace: () => {},
      broadcastSession: () => {},
      broadcastThreads: () => {},
      activeRun: () => undefined,
      env: {cloudOnly: false, worktreesDir: '/tmp'},
    } as unknown as AppContext,
    'th-1',
  );

  let releaseFirst!: () => void;
  const firstDone = new Promise<void>(r => (releaseFirst = r));
  const first = gitLocks.acquire([GitLocks.repo('/wt-two')], () => firstDone, {
    wait: true,
    label: 'Updating API',
  });

  let settled = false;
  const applying = host
    .apply({
      domain: 'worktree',
      action: 'switch',
      worktreeId: 'two',
      branch: 'feat/api',
      base: null,
      from: 'Search',
      to: 'API',
      changes: [],
      carry: false,
    })
    .then(res => {
      settled = true;

      return res;
    });

  await new Promise(r => setTimeout(r, 25));
  assert.equal(
    settled,
    false,
    'switch should wait for the active project lock',
  );

  releaseFirst();
  await first;
  const summary = await applying;
  assert.equal(settled, true);
  assert.equal(movedTo, 'two');
  assert.deepEqual(retargets, ['th-1']);
  assert.match(summary, /API/);
});

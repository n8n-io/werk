import assert from 'node:assert/strict';
import {test} from 'node:test';

import {
  type ThreadStarterHost,
  threadAppTool,
} from '../../src/control/capabilities/app/thread-tool.ts';
import {
  type WorktreeHost,
  type WorktreePlan,
  worktreeAppTool,
} from '../../src/control/capabilities/app/worktree-tool.ts';
import type {
  PolicyContext,
  RunContext,
} from '../../src/control/capabilities/tools/define-tool.ts';
import {ApprovalFlow} from '../../src/control/policy/approval-flow.ts';

const ctx = {} as PolicyContext;

const worktreeHost = (changes: string[]): WorktreeHost => ({
  async show() {
    return '';
  },
  async plan(): Promise<WorktreePlan> {
    return {
      action: 'create',
      branch: 'riqwan/x',
      base: 'main',
      from: 'Local',
      to: 'x',
      changes,
    };
  },
  async apply() {
    return 'moved';
  },
});

const threadHost: ThreadStarterHost = {
  plan: ({title, prompt, branch, from, existing}) => ({
    threadId: 't2',
    title,
    prompt,
    projectId: 'p1',
    worktreeId: null,
    placement: 'local',
    places: [
      {
        projectId: 'p1',
        projectName: 'App',
        worktreeId: null,
        placement: 'local',
        name: 'Local',
      },
      {
        projectId: 'p1',
        projectName: 'App',
        worktreeId: 'w1',
        placement: 'local',
        name: 'spike',
      },
    ],
    ...(branch && {
      newWorktree: existing
        ? {branch, base: null, existing: true}
        : {branch, base: from ?? 'spike'},
    }),
  }),
  start: () => 'started',
  check: () => '',
  list: () => '- Notes (id t1), in App: idle',
  planMessage: (threadId, prompt) => ({
    threadId,
    title: 'Notes',
    prompt,
    projectId: 'p1',
    worktreeId: null,
    placement: 'local',
    places: [
      {
        projectId: 'p1',
        projectName: 'App',
        worktreeId: null,
        placement: 'local',
        name: 'Local',
      },
    ],
  }),
  message: () => 'sent',
  planSchedule: ({threadId}) =>
    threadId === 't1'
      ? {
          threadId: 't1',
          title: 'Notes',
          prompt: 'Look again',
          projectId: 'p1',
          worktreeId: null,
          placement: 'local',
          places: [],
          changes: [{label: 'Schedule', after: 'Once'}],
        }
      : null,
  schedule: () => 'scheduled',
  schedules: () => 'none',
  unschedule: () => 'removed',
};

const decide = async (
  tool: ReturnType<typeof worktreeAppTool>,
  input: unknown,
) => (await tool.policy.approval?.(input, ctx))?.decision;

const move = {action: 'create', branch: 'riqwan/x'};
const start = {action: 'start', title: 'Fix it', prompt: 'Fix the thing.'};

test('worktree moves ask by default', async () => {
  assert.equal(await decide(worktreeAppTool(worktreeHost([])), move), 'ask');
});

test('worktree moves run without a card when the user allows it', async () => {
  const tool = worktreeAppTool(worktreeHost([]), {autoApprove: () => true});
  assert.equal(await decide(tool, move), 'allow');
});

test('worktree moves with uncommitted changes run too when allowed, and leave the changes behind', async () => {
  const tool = worktreeAppTool(worktreeHost(['a.ts']), {
    autoApprove: () => true,
  });

  const gate = await tool.policy.approval?.(move, ctx);
  assert.equal(gate?.decision, 'allow');
  assert.ok(
    gate.action.kind === 'app' &&
      gate.action.proposal.domain === 'worktree' &&
      gate.action.proposal.action !== 'move_to_project',
  );

  assert.equal(gate.action.proposal.carry, false);
});

test('new threads ask by default and start without a card when allowed', async () => {
  assert.equal(await decide(threadAppTool(threadHost), start), 'ask');
  assert.equal(
    await decide(threadAppTool(threadHost, {autoApprove: () => true}), start),
    'allow',
  );
});

test('a thread in a new worktree starts without a card only when both threads and worktrees are allowed', async () => {
  const inWorktree = {...start, branch: 'fix/login'};
  assert.equal(await decide(threadAppTool(threadHost), inWorktree), 'ask');
  assert.equal(
    await decide(
      threadAppTool(threadHost, {autoApprove: () => true}),
      inWorktree,
    ),
    'ask',
  );

  assert.equal(
    await decide(
      threadAppTool(threadHost, {autoApproveWorktree: () => true}),
      inWorktree,
    ),
    'ask',
  );

  assert.equal(
    await decide(
      threadAppTool(threadHost, {
        autoApprove: () => true,
        autoApproveWorktree: () => true,
      }),
      inWorktree,
    ),
    'allow',
  );
});

test('from needs a branch to cut', async () => {
  await assert.rejects(
    async () =>
      threadAppTool(threadHost).policy.approval?.(
        {...start, from: 'main'},
        ctx,
      ),
    /from goes with branch/,
  );
});

test('existing needs a branch and cannot be combined with from', async () => {
  await assert.rejects(
    async () =>
      threadAppTool(threadHost).policy.approval?.(
        {...start, existing: true},
        ctx,
      ),
    /existing goes with branch/,
  );

  await assert.rejects(
    async () =>
      threadAppTool(threadHost).policy.approval?.(
        {...start, branch: 'feat/stack-1', from: 'main', existing: true},
        ctx,
      ),
    /from cannot be used with existing/,
  );

  const approval = await threadAppTool(threadHost).policy.approval?.(
    {...start, branch: 'feat/stack-1', existing: true},
    ctx,
  );

  assert.ok(approval && approval.action.kind === 'app');
  const proposed = approval.action.proposal;
  assert.ok(proposed.domain === 'thread');
  assert.deepEqual(proposed.newWorktree, {
    branch: 'feat/stack-1',
    base: null,
    existing: true,
  });

  const kept = approval.revise!({
    kind: 'app',
    proposal: {...proposed, title: 'Renamed'},
  });

  assert.ok(kept.kind === 'app' && kept.proposal.domain === 'thread');
  assert.deepEqual(kept.proposal.newWorktree, proposed.newWorktree);
});

test('on the card the user keeps the new worktree, or picks an existing place, which drops it', async () => {
  const approval = await threadAppTool(threadHost).policy.approval?.(
    {...start, branch: 'fix/login', from: 'main'},
    ctx,
  );

  assert.ok(approval && approval.action.kind === 'app');
  const proposed = approval.action.proposal;
  assert.ok(proposed.domain === 'thread');
  assert.deepEqual(proposed.newWorktree, {branch: 'fix/login', base: 'main'});

  const kept = approval.revise!({
    kind: 'app',
    proposal: {...proposed, title: 'Renamed'},
  });

  assert.ok(kept.kind === 'app' && kept.proposal.domain === 'thread');
  assert.deepEqual(kept.proposal.newWorktree, proposed.newWorktree);
  assert.equal(kept.proposal.title, 'Renamed');

  const {newWorktree: _, ...existing} = proposed;
  const moved = approval.revise!({
    kind: 'app',
    proposal: {...existing, worktreeId: 'w1'},
  });

  assert.ok(moved.kind === 'app' && moved.proposal.domain === 'thread');
  assert.equal(moved.proposal.newWorktree, undefined);
  assert.equal(moved.proposal.worktreeId, 'w1');

  assert.throws(
    () =>
      approval.revise!({
        kind: 'app',
        proposal: {...proposed, newWorktree: {branch: 'other', base: 'main'}},
      }),
    /isn't a worktree/,
  );
});

test("a bot's thread is its own unless it says it's for the user; other threads never are", async () => {
  const proposal = async (
    tool: ReturnType<typeof threadAppTool>,
    input: unknown,
  ) => {
    const approval = await tool.policy.approval?.(input, ctx);
    assert.ok(approval && approval.action.kind === 'app');
    const p = approval.action.proposal;
    assert.ok(p.domain === 'thread');

    return p;
  };

  const bot = threadAppTool(threadHost, {reportsBack: true});
  assert.equal((await proposal(bot, start)).private, true);
  assert.equal(
    (await proposal(bot, {...start, for_user: true})).private,
    undefined,
  );

  assert.equal(
    (await proposal(threadAppTool(threadHost), start)).private,
    undefined,
  );
});

test('the setting is read on each call', async () => {
  let on = false;
  const tool = threadAppTool(threadHost, {autoApprove: () => on});
  assert.equal(await decide(tool, {...start}), 'ask');
  on = true;
  assert.equal(await decide(tool, {...start}), 'allow');
});

test('messaging an existing thread always asks in a regular thread, even when autoThreads is on, and runs directly for a bot', async () => {
  const msg = {action: 'message', thread: 't1', message: 'Check tests.'};
  assert.equal(await decide(threadAppTool(threadHost), {...msg}), 'ask');
  assert.equal(
    await decide(threadAppTool(threadHost, {autoApprove: () => true}), {
      ...msg,
    }),
    'ask',
  );

  const approval = await threadAppTool(threadHost).policy.approval?.(
    {...msg},
    ctx,
  );

  assert.ok(approval && approval.action.kind === 'app');
  assert.equal(approval.action.proposal.domain, 'thread');

  if (approval.action.proposal.domain === 'thread') {
    assert.equal(approval.action.proposal.action, 'message');
    assert.equal(approval.action.proposal.threadId, 't1');
    assert.equal(approval.action.proposal.prompt, 'Check tests.');
  }

  // A bot runs unattended and sends without a proposal card.
  assert.equal(
    await threadAppTool(threadHost, {reportsBack: true}).policy.approval?.(
      {...msg},
      ctx,
    ),
    null,
  );
});

test('a reminder on this thread runs without a card; one on another thread always asks', async () => {
  const remind = {
    action: 'schedule',
    prompt: 'Look again',
    schedule: {kind: 'once', inMinutes: 30},
  };

  assert.equal(await decide(threadAppTool(threadHost), remind), undefined);
  assert.equal(
    await decide(threadAppTool(threadHost, {autoApprove: () => true}), {
      ...remind,
      thread: 't1',
    }),
    'ask',
  );

  assert.equal(
    await decide(threadAppTool(threadHost), {
      action: 'unschedule',
      schedule_id: 'r1',
    }),
    undefined,
  );
});

test('schedule needs a prompt and a schedule, or an id to change', async () => {
  await assert.rejects(
    async () =>
      threadAppTool(threadHost).policy.approval?.(
        {action: 'schedule', prompt: 'x'},
        ctx,
      ),
    /prompt and a schedule/,
  );
});

test('a schedule approved on a card is saved as the card showed it, not counted again from approval', async () => {
  const saved: unknown[] = [];
  const at = {kind: 'once', date: '2026-12-14', time: '14:29'} as const;
  const tool = threadAppTool({
    ...threadHost,
    planSchedule: () => ({
      threadId: 't1',
      title: 'Notes',
      prompt: 'Look again',
      projectId: 'p1',
      worktreeId: null,
      placement: 'local',
      places: [],
      changes: [{label: 'Schedule', after: 'Once'}],
      schedule: at,
    }),
    schedule: call => {
      saved.push(call);

      return 'scheduled';
    },
  });

  const input = {
    action: 'schedule',
    thread: 't1',
    prompt: 'Look again',
    schedule: {kind: 'once', inMinutes: 2},
  };

  const approval = await tool.policy.approval?.(input, ctx);
  assert.ok(approval && approval.action.kind === 'app');
  const res = await tool.run(input, {
    approved: approval.action,
    signal: new AbortController().signal,
  } as never);

  assert.equal(res.ok, true);
  assert.deepEqual(saved, [
    {threadId: 't1', prompt: 'Look again', schedule: at},
  ]);
});

const orchestrator = (started: string[]): ThreadStarterHost => ({
  ...threadHost,
  orchestration: () => ({groupId: 'release', askBeforeStart: true}),
  async plan(input) {
    return {
      ...(await threadHost.plan(input)),
      orchestratorGroupId: 'release',
      places: [],
    };
  },
  async planMessage(id, text) {
    return {
      ...(await threadHost.planMessage!(id, text)),
      ...(id === 'child' && {orchestratorGroupId: 'release'}),
    };
  },
  start(p) {
    started.push(p.title);

    return p.title;
  },
});

test('project permissions apply only to delegated starts and live direct replies', async () => {
  let askBeforeStart = true;
  let replies = true;
  const sent: string[] = [];
  const tool = threadAppTool(
    {
      ...orchestrator([]),
      orchestration: () => ({groupId: 'release', askBeforeStart}),
      autoReplyGroup: id => (id === 'child' && replies ? 'release' : undefined),
      message: id => {
        sent.push(id);

        return id;
      },
    },
    {autoApprove: () => true, autoApproveWorktree: () => true},
  );

  assert.equal(await decide(tool, {...start, branch: 'fix'}), 'ask');
  askBeforeStart = false;
  assert.equal(await decide(tool, {...start, branch: 'fix'}), 'allow');
  const msg = {action: 'message', thread: 'child', message: 'Status?'};
  assert.equal(await decide(tool, {...msg, thread: 'sibling'}), 'ask');
  const gate = await tool.policy.approval?.(msg, ctx);
  assert.equal(gate?.decision, 'allow');
  replies = false;
  assert.equal(
    (await tool.run(msg, {approved: gate?.action} as RunContext)).ok,
    false,
  );

  assert.deepEqual(sent, []);
});

test('project starts and replies that ask keep their card with Full access', async () => {
  const needsUser = async (host: ThreadStarterHost, input: object) =>
    Boolean(
      (await threadAppTool(host).policy.approval?.(input, ctx))?.needsUser,
    );

  const message = {action: 'message', thread: 'child', message: 'Status?'};
  const inWorktree = {...start, branch: 'fix'};

  assert.equal(await needsUser(orchestrator([]), inWorktree), true);
  assert.equal(await needsUser(orchestrator([]), message), true);
  assert.equal(
    await needsUser(orchestrator([]), {...message, thread: 'existing'}),
    false,
  );

  assert.equal(await needsUser(threadHost, inWorktree), false);
  assert.equal(await needsUser(threadHost, message), false);
});

test('a plan uses the multiple choice card and launches only explicit selections', async () => {
  const started: string[] = [];
  const tool = threadAppTool(orchestrator(started));
  const items = ['A', 'B', 'C'].map(title => ({
    title,
    branch: 'fix/' + title,
    prompt: 'Fix ' + title,
  }));

  const input = {action: 'plan', items};
  let skip = true;
  let decision: 'allow' | 'deny' = 'allow';
  const cards: string[] = [];
  let sharedFolder = false;
  const signal = new AbortController().signal;
  const flow = new ApprovalFlow({
    opts: {
      policy: 'auto',
      sandbox: {} as RunContext['sandbox'],
      permissions: {
        rules: () => [{decision, match: {kind: 'app', domain: 'thread'}}],
        remember: () => {},
      },
      askApproval: async gate => {
        cards.push(gate.action.kind);

        if (gate.action.kind === 'app') {
          assert.equal(gate.noRemember, true);

          return {approved: false};
        }

        assert.equal(gate.action.kind, 'question');
        const q = gate.action.questions[0]!;
        assert.equal(q.multiple, true);
        assert.equal(q.threadPlan, true);
        assert.equal(
          q.options?.[1]?.description,
          sharedFolder ? 'Fix B' : 'fix/B: Fix B',
        );

        return {
          approved: true,
          action: gate.revise!({
            ...gate.action,
            ...(skip
              ? {skipped: true}
              : {answers: [{choices: ['2. B', '3. C']}]}),
          }),
        };
      },
    },
    emit: () => {},
    signal: () => signal,
  });

  const authorizeTool: NonNullable<RunContext['authorizeTool']> = (
    def,
    input,
    toolName,
  ) =>
    flow.authorize(def, input, {
      sessionId: 'session',
      callId: 'call',
      input,
      toolName,
      signal,
    });

  const run = {signal, authorizeTool} as RunContext;

  // Even a saved app:thread allow cannot stand in for either project-specific permission.
  for (const call of [
    {...start, branch: 'fix'},
    {action: 'message', thread: 'child', message: 'Status?'},
  ]) {
    assert.ok('refused' in (await authorizeTool(tool, call, 'werk_threads')));
  }

  assert.deepEqual(cards, ['app', 'app']);

  assert.equal(
    tool.spec.parse({...input, items: [...items, ...items]}).ok,
    false,
  );

  assert.equal((await threadAppTool(threadHost).run(input, run)).ok, false);
  assert.equal((await tool.run(input, run)).ok, true);
  assert.deepEqual(started, []);
  skip = false;
  assert.equal((await tool.run(input, run)).ok, true);
  assert.deepEqual(started, ['B', 'C']);
  assert.deepEqual(cards, ['app', 'app', 'question', 'question']);
  decision = 'deny';
  assert.equal((await tool.run(input, run)).ok, false);
  assert.deepEqual(started, ['B', 'C']);
  assert.deepEqual(cards, ['app', 'app', 'question', 'question', 'question']);

  sharedFolder = true;
  decision = 'allow';
  const plain = threadAppTool({
    ...orchestrator(started),
    orchestration: () => ({
      groupId: 'release',
      sharedFolder,
      askBeforeStart: false,
    }),
  });

  const branchless = {
    action: 'plan',
    items: items.map(({title, prompt}) => ({title, prompt})),
  };

  assert.ok(plain.spec.parse(branchless).ok);
  assert.equal((await tool.run(branchless, run)).ok, false);
  assert.equal((await plain.run(branchless, run)).ok, true);
  assert.deepEqual(started, ['B', 'C', 'B', 'C']);
  assert.equal(await decide(plain, start), 'allow');
});

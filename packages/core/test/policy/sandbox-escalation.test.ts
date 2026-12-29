import assert from 'node:assert/strict';
import {test} from 'node:test';

import type {
  ApprovalPolicy,
  CoreEventInput,
  PermissionRule,
} from '@n8n-werk/protocol';
import {LocalSandbox, type Sandbox} from '@n8n-werk/sandbox';

import {builtinTools} from '../../src/control/capabilities/tools/registry.ts';
import type {Middleware} from '../../src/control/loop/middleware.ts';
import {ApprovalFlow} from '../../src/control/policy/approval-flow.ts';

function fakeSandbox(canEscalate: boolean): Sandbox {
  const base = new LocalSandbox({root: '/tmp', isolation: 'none'});

  return Object.assign(Object.create(Object.getPrototypeOf(base)), base, {
    canEscalate,
  });
}

function authorizeRunCommand(
  command: string,
  policy: ApprovalPolicy,
  canEscalate: boolean,
  rules: PermissionRule[] = [],
  middleware: Middleware[] = [],
) {
  const signal = new AbortController().signal;
  const flow = new ApprovalFlow({
    opts: {
      policy,
      sandbox: fakeSandbox(canEscalate),
      permissions: {rules: () => rules, remember: () => {}},
      middleware,
    },
    emit: () => {},
    signal: () => signal,
  });

  return flow.authorize(
    builtinTools.run_command!,
    {command},
    {
      sessionId: 'sess_1',
      callId: 'call_1',
      toolName: 'run_command',
      input: {command},
      signal,
    },
  );
}

test('yolo policy marks run_command outsideSandbox on first attempt when sandbox can escalate', async () => {
  const auth = await authorizeRunCommand('pnpm test', 'yolo', true);
  assert.ok(!('refused' in auth));
  assert.equal(auth.approved?.kind, 'exec');
  assert.equal(
    auth.approved?.kind === 'exec' && auth.approved.outsideSandbox,
    true,
  );
});

test('yolo policy does not set outsideSandbox when sandbox cannot escalate', async () => {
  const auth = await authorizeRunCommand('pnpm test', 'yolo', false);
  assert.ok(!('refused' in auth));
  assert.equal(
    auth.approved?.kind === 'exec' && auth.approved.outsideSandbox,
    undefined,
  );
});

test('saved outsideSandbox allow rule promotes first attempt to unsandboxed in auto and ask modes', async () => {
  const rules: PermissionRule[] = [
    {
      decision: 'allow',
      match: {kind: 'exec', command: 'gh pr *', outsideSandbox: true},
    },
  ];

  for (const policy of ['auto', 'ask'] as const) {
    const auth = await authorizeRunCommand('gh pr status', policy, true, rules);
    assert.ok(!('refused' in auth), policy);
    assert.equal(
      auth.approved?.kind === 'exec' && auth.approved.outsideSandbox,
      true,
      policy,
    );
  }
});

test('saved outsideSandbox allow rule does NOT promote when policy is read-only or a deny rule matches', async () => {
  const allowOutside: PermissionRule = {
    decision: 'allow',
    match: {kind: 'exec', command: 'gh pr *', outsideSandbox: true},
  };

  const readOnly = await authorizeRunCommand(
    'gh pr status',
    'read-only',
    true,
    [allowOutside],
  );

  assert.ok('refused' in readOnly);

  const denied = await authorizeRunCommand('gh pr status', 'auto', true, [
    allowOutside,
    {decision: 'deny', match: {kind: 'exec', command: 'gh *'}},
  ]);

  assert.ok('refused' in denied);
});

test('plain exec allow rule (without outsideSandbox) stays sandboxed on first attempt', async () => {
  const rules: PermissionRule[] = [
    {decision: 'allow', match: {kind: 'exec', command: 'pnpm test *'}},
  ];

  const auth = await authorizeRunCommand(
    'pnpm test --watch',
    'ask',
    true,
    rules,
  );

  assert.ok(!('refused' in auth));
  assert.equal(
    auth.approved?.kind === 'exec' && auth.approved.outsideSandbox,
    undefined,
  );
});

test('run_command forwards description as summary on exec approval actions', async () => {
  const tool = builtinTools.run_command!;
  const ctx = {
    policy: 'ask' as const,
    workspace: fakeSandbox(true),
    signal: new AbortController().signal,
  };

  const normal = await tool.policy.approval!(
    {command: 'node script.mjs', description: 'Filter inbox search results'},
    ctx,
  );

  assert.ok(normal);
  assert.equal(normal.decision, 'ask');
  assert.equal(normal.action.kind, 'exec');
  assert.equal(
    normal.action.kind === 'exec' ? normal.action.summary : undefined,
    'Filter inbox search results',
  );

  const escalated = await tool.policy.approval!(
    {
      command: 'gh pr status',
      description: 'Check open pull requests',
      outside_sandbox: true,
      justification: 'gh needs its auth token',
    },
    ctx,
  );

  assert.ok(escalated);
  assert.equal(escalated.decision, 'ask');
  assert.equal(escalated.action.kind, 'exec');
  assert.equal(
    escalated.action.kind === 'exec' ? escalated.action.summary : undefined,
    'Check open pull requests',
  );
});

test('a command a gate keeps in the sandbox stays there under Full access and with a saved rule', async () => {
  const outside: PermissionRule = {
    decision: 'allow',
    match: {kind: 'exec', command: 'gh pr *', outsideSandbox: true},
  };

  const inside: Middleware = {
    name: 'inside',
    gate: (_call, gate) => {
      if (gate?.action.kind !== 'exec') return gate;
      const {outsideSandbox: _outside, ...action} = gate.action;

      return {...gate, action, sandboxed: true};
    },
  };

  const free = await authorizeRunCommand('gh pr status', 'auto', true, [
    outside,
  ]);

  assert.ok(!('refused' in free) && free.approved?.kind === 'exec');
  assert.ok(
    free.approved.outsideSandbox,
    'the rule does apply without the gate',
  );

  for (const [policy, rules] of [
    ['yolo', []],
    ['yolo', [outside]],
    ['auto', [outside]],
    ['ask', [outside]],
  ] as const) {
    const auth = await authorizeRunCommand(
      'gh pr status',
      policy,
      true,
      [...rules],
      [inside],
    );

    assert.ok(!('refused' in auth), policy);
    assert.deepEqual(
      auth.approved,
      {kind: 'exec', command: 'gh pr status'},
      policy,
    );
  }
});

test('a command runs where it was allowed to, not where the agent asked for', async () => {
  const seen: boolean[] = [];
  const sandbox = Object.assign(fakeSandbox(true), {
    exec: async (_command: string, opts: {unsandboxed?: boolean}) => {
      seen.push(Boolean(opts.unsandboxed));

      return {exitCode: 0, output: 'ok'};
    },
  });

  const run = (approved?: {outsideSandbox?: boolean}) =>
    builtinTools.run_command!.run({command: 'ls', outside_sandbox: true}, {
      sandbox,
      ...(approved && {
        approved: {kind: 'exec', command: 'ls', ...approved},
      }),
    } as never);

  await run({});
  await run({outsideSandbox: true});
  await run();
  assert.deepEqual(seen, [false, true, true]);
});

test('a command started in the background runs where it was allowed to as well', async () => {
  const seen: {background: boolean; unsandboxed: boolean}[] = [];
  const jobs = {
    atBackgroundLimit: () => false,
    start: (
      _sandbox: Sandbox,
      opts: {background: boolean; unsandboxed: boolean},
    ) => {
      seen.push({background: opts.background, unsandboxed: opts.unsandboxed});

      return {
        running: false,
        result: {exitCode: 0, output: 'ok'},
        wait: async () => 'done',
      };
    },
  };

  const run = (asks: boolean, outsideSandbox?: boolean) =>
    builtinTools.run_command!.run(
      {command: 'ls', background: true, ...(asks && {outside_sandbox: true})},
      {
        sandbox: fakeSandbox(true),
        jobs,
        approved: {
          kind: 'exec',
          command: 'ls',
          ...(outsideSandbox && {outsideSandbox}),
        },
      } as never,
    );

  await run(true);
  await run(true, true);
  await run(false, true);
  await run(false);
  assert.deepEqual(seen, [
    {background: true, unsandboxed: false},
    {background: true, unsandboxed: true},
    {background: true, unsandboxed: true},
    {background: true, unsandboxed: false},
  ]);
});

test('"Always allow" is saved for the place the question named, whatever happens until the answer', async () => {
  let here = {id: 'draft', name: 'Draft'};
  const saved: unknown[] = [];
  const asked: CoreEventInput[] = [];
  const flow = new ApprovalFlow({
    opts: {
      policy: 'ask',
      sandbox: fakeSandbox(false),
      permissions: {
        rules: () => [],
        scope: () => here,
        remember: (rules, scope) => saved.push({rules, scope}),
      },
    },
    emit: e => asked.push(e),
    signal: () => undefined,
  });

  const outcome = flow.request(
    {decision: 'ask', action: {kind: 'exec', command: 'pnpm test'}},
    'call_1',
  );

  const request = asked[0]!;
  assert.ok(request.type === 'approval.request');
  assert.deepEqual(request.scope, {id: 'draft', name: 'Draft'});

  here = {id: 'send', name: 'Send'};
  flow.respond(request.requestId, {approved: true, remember: request.suggest});
  assert.ok((await outcome).approved);
  assert.deepEqual(saved, [
    {rules: request.suggest, scope: {id: 'draft', name: 'Draft'}},
  ]);
});

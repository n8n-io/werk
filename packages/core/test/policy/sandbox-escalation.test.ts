import assert from 'node:assert/strict';
import {test} from 'node:test';

import type {ApprovalPolicy, PermissionRule} from '@n8n-werk/protocol';
import {LocalSandbox, type Sandbox} from '@n8n-werk/sandbox';

import {builtinTools} from '../../src/control/capabilities/tools/registry.ts';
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
) {
  const signal = new AbortController().signal;
  const flow = new ApprovalFlow({
    opts: {
      policy,
      sandbox: fakeSandbox(canEscalate),
      permissions: {rules: () => rules, remember: () => {}},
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

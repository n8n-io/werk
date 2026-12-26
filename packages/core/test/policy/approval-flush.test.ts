import assert from 'node:assert/strict';
import {mkdtempSync, realpathSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {test} from 'node:test';

import type {CoreEventInput} from '@n8n-werk/protocol';
import {LocalSandbox} from '@n8n-werk/sandbox';

import {ApprovalFlow} from '../../src/control/policy/approval-flow.ts';

type Asked = Extract<CoreEventInput, {type: 'approval.request'}>;

const tempDir = (name: string) =>
  realpathSync(mkdtempSync(path.join(tmpdir(), name)));

const settle = () => new Promise(resolve => setTimeout(resolve, 20));

const commandGate = {
  decision: 'ask' as const,
  action: {kind: 'exec' as const, command: 'echo hello'},
};

test('ApprovalFlow waits for onApprovalResolved before resolving an approved request', async () => {
  const sandbox = new LocalSandbox({
    root: tempDir('werk-approval-flush-'),
    isolation: 'none',
  });

  const events: CoreEventInput[] = [];
  const turn = new AbortController();
  let releaseFlush!: () => void;
  let flushCalls = 0;

  const flow = new ApprovalFlow({
    opts: {policy: 'ask', sandbox},
    emit: e => events.push(e),
    signal: () => turn.signal,
    onApprovalResolved: () => {
      flushCalls++;

      return new Promise<void>(resolve => {
        releaseFlush = resolve;
      });
    },
  });

  let outcome: Awaited<ReturnType<ApprovalFlow['request']>> | undefined;
  const pending = flow.request(commandGate, 'call-1').then(res => {
    outcome = res;

    return res;
  });

  const req = events.find((e): e is Asked => e.type === 'approval.request');
  assert.ok(req);

  flow.respond(req.requestId, {approved: true});

  // approval.resolved is emitted immediately and flush has started,
  // but the tool must not be released until the journal write settles.
  assert.equal(flushCalls, 1);
  assert.ok(
    events.some(
      e =>
        e.type === 'approval.resolved' &&
        e.requestId === req.requestId &&
        e.approved === true,
    ),
  );

  await settle();
  assert.equal(outcome, undefined);

  releaseFlush();
  const resolved = await pending;
  assert.equal(resolved.approved, true);
});

test('ApprovalFlow cancels cleanly if aborted while onApprovalResolved is still pending', async () => {
  const sandbox = new LocalSandbox({
    root: tempDir('werk-approval-abort-'),
    isolation: 'none',
  });

  const events: CoreEventInput[] = [];
  const turn = new AbortController();
  let releaseFlush!: () => void;

  const flow = new ApprovalFlow({
    opts: {policy: 'ask', sandbox},
    emit: e => events.push(e),
    signal: () => turn.signal,
    onApprovalResolved: () =>
      new Promise<void>(resolve => {
        releaseFlush = resolve;
      }),
  });

  const pending = flow.request(commandGate, 'call-2');
  const req = events.find((e): e is Asked => e.type === 'approval.request');
  assert.ok(req);

  flow.respond(req.requestId, {approved: true});
  turn.abort();

  const resolved = await pending;
  assert.deepEqual(resolved, {approved: false, note: 'Cancelled'});

  // Resolving the delayed flush afterwards is a harmless no-op.
  releaseFlush();
  await settle();
});

test('ApprovalFlow still resolves if onApprovalResolved rejects', async () => {
  const sandbox = new LocalSandbox({
    root: tempDir('werk-approval-reject-'),
    isolation: 'none',
  });

  const events: CoreEventInput[] = [];
  const turn = new AbortController();

  const flow = new ApprovalFlow({
    opts: {policy: 'ask', sandbox},
    emit: e => events.push(e),
    signal: () => turn.signal,
    onApprovalResolved: () => Promise.reject(new Error('disk full')),
  });

  const pending = flow.request(commandGate, 'call-3');
  const req = events.find((e): e is Asked => e.type === 'approval.request');
  assert.ok(req);

  flow.respond(req.requestId, {approved: true});
  const resolved = await pending;
  assert.equal(resolved.approved, true);
});

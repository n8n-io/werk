import assert from 'node:assert/strict';
import {mkdtempSync, realpathSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {test} from 'node:test';

import type {CoreEventInput, PermissionRule} from '@n8n-werk/protocol';
import {LocalSandbox} from '@n8n-werk/sandbox';

import {builtinTools} from '../../src/control/capabilities/tools/registry.ts';
import {
  ApprovalFlow,
  type AskApproval,
} from '../../src/control/policy/approval-flow.ts';

type Asked = Extract<CoreEventInput, {type: 'approval.request'}>;

const tempDir = (name: string) =>
  realpathSync(mkdtempSync(path.join(tmpdir(), name)));

/** Lets every call that can go on without an answer get as far as it will. */
const settle = () => new Promise(resolve => setTimeout(resolve, 20));

function setup(opts: {expireAfterMs?: number} = {}) {
  const outside = tempDir('werk-outside-');
  for (const f of ['a.txt', 'b.txt', 'c.txt'])
    writeFileSync(path.join(outside, f), f);

  const sandbox = new LocalSandbox({
    root: tempDir('werk-workspace-'),
    isolation: 'none',
  });

  const events: CoreEventInput[] = [];
  const saved: PermissionRule[] = [];
  const turn = new AbortController();

  const flowSignals = new WeakMap<ApprovalFlow, AbortSignal>();

  const flowFor = (controller: AbortController, askApproval?: AskApproval) => {
    const f = new ApprovalFlow({
      opts: {
        policy: 'auto',
        sandbox,
        permissions: {
          rules: () => saved,
          remember: rules => saved.push(...rules),
        },
        ...(askApproval && {askApproval}),
      },
      emit: e => events.push(e),
      signal: () => controller.signal,
      expireAfterMs: () => opts.expireAfterMs,
    });

    flowSignals.set(f, controller.signal);

    return f;
  };

  const flow = flowFor(turn);

  const read = (
    file: string,
    from = flow,
    signal = flowSignals.get(from) ?? turn.signal,
  ) =>
    from.authorize(
      builtinTools.read_file!,
      {path: path.join(outside, file)},
      {
        sessionId: 's',
        callId: 'call',
        toolName: 'read_file',
        input: {},
        signal,
      },
    );

  return {
    outside,
    sandbox,
    saved,
    turn,
    flow,
    read,
    /** A subagent's flow: it asks through the parent, with a turn of its own. */
    child: (controller = new AbortController()) =>
      flowFor(controller, (gate, callId, signal) =>
        flow.request(gate, callId, signal),
      ),
    asked: () =>
      events.filter((e): e is Asked => e.type === 'approval.request'),
    resolved: () =>
      events.flatMap(e => (e.type === 'approval.resolved' ? [e.approved] : [])),
  };
}

const refusedReason = (auth: Awaited<ReturnType<ApprovalFlow['authorize']>>) =>
  'refused' in auth ? auth.refused.reason : undefined;

test('parallel calls into one outside folder share a card, and its approval', async () => {
  const s = setup();
  const reads = Promise.all(['a.txt', 'b.txt', 'c.txt'].map(f => s.read(f)));
  // The first call of the run also loads what it needs, which can take longer than the rest.
  for (let i = 0; i < 100 && s.asked().length === 0; i++) await settle();
  await settle();
  assert.equal(s.asked().length, 1);

  s.flow.respond(s.asked()[0]!.requestId, {approved: true});
  assert.deepEqual((await reads).map(refusedReason), [
    undefined,
    undefined,
    undefined,
  ]);

  assert.equal(s.asked().length, 1);
});

test('"Always allow" on the shared card saves one rule and lets every waiting call run', async () => {
  const s = setup();
  const reads = Promise.all(['a.txt', 'b.txt'].map(f => s.read(f)));
  await settle();
  const [card] = s.asked();
  s.flow.respond(card!.requestId, {approved: true, remember: card!.suggest});

  assert.deepEqual((await reads).map(refusedReason), [undefined, undefined]);
  assert.equal(s.saved.length, 1);
  assert.equal(s.asked().length, 1);
});

test('a rejection, with its note, applies to every call waiting on the folder, but not to later ones', async () => {
  const s = setup();
  const reads = Promise.all(['a.txt', 'b.txt'].map(f => s.read(f)));
  await settle();
  s.flow.respond(s.asked()[0]!.requestId, {approved: false, note: 'private'});

  for (const auth of await reads)
    assert.match(refusedReason(auth) ?? '', /didn't allow access.*private/);

  assert.equal(s.asked().length, 1);
  assert.ok(s.sandbox.outsideFolder(path.join(s.outside, 'a.txt')));

  const later = s.read('a.txt');
  await settle();
  assert.equal(s.asked().length, 2);
  s.flow.respond(s.asked()[1]!.requestId, {approved: true});
  assert.equal(refusedReason(await later), undefined);
});

test('an unanswered card expires for every call waiting on it', async () => {
  const s = setup({expireAfterMs: 30});
  const reads = await Promise.all(['a.txt', 'b.txt'].map(f => s.read(f)));

  for (const auth of reads)
    assert.match(refusedReason(auth) ?? '', /Nobody answered/);

  assert.equal(s.asked().length, 1);
});

test('unrelated folders are still asked about at the same time', async () => {
  const s = setup();
  const other = path.join(tempDir('werk-other-'), 'x.txt');
  writeFileSync(other, 'x');
  const inside = s.read('a.txt');
  await settle();
  const reads = Promise.all([inside, s.read(path.relative(s.outside, other))]);
  await settle();
  assert.equal(s.asked().length, 2);
  s.flow.respond(s.asked()[0]!.requestId, {approved: false});
  s.flow.respond(s.asked()[1]!.requestId, {approved: true});

  const [first, second] = await reads;
  assert.ok(refusedReason(first!));
  assert.equal(refusedReason(second!), undefined);
});

test('subagents share the card with each other and the main agent', async () => {
  const s = setup();
  const reads = Promise.all([
    s.read('a.txt'),
    s.read('b.txt', s.child()),
    s.read('c.txt', s.child()),
  ]);

  await settle();
  assert.equal(s.asked().length, 1);
  s.flow.respond(s.asked()[0]!.requestId, {approved: true});
  assert.deepEqual((await reads).map(refusedReason), [
    undefined,
    undefined,
    undefined,
  ]);
});

test('a stopped subagent leaves the card it asked for to the others waiting on it', async () => {
  const s = setup();
  const stopped = new AbortController();
  const first = s.read('a.txt', s.child(stopped));
  await settle();
  const second = s.read('b.txt', s.child());
  await settle();

  stopped.abort();
  assert.ok(refusedReason(await first));
  assert.deepEqual(s.resolved(), []);

  s.flow.respond(s.asked()[0]!.requestId, {approved: true});
  assert.equal(refusedReason(await second), undefined);
  assert.equal(s.asked().length, 1);
});

test('the card closes once every subagent waiting on it is stopped, and can be asked again', async () => {
  const s = setup();
  const stopped = new AbortController();
  const reads = Promise.all(
    ['a.txt', 'b.txt'].map(f => s.read(f, s.child(stopped))),
  );

  await settle();
  stopped.abort();
  for (const auth of await reads) assert.ok(refusedReason(auth));
  assert.deepEqual(s.resolved(), [false]);

  const later = s.read('c.txt');
  await settle();
  assert.equal(s.asked().length, 2);
  s.flow.respond(s.asked()[1]!.requestId, {approved: true});
  assert.equal(refusedReason(await later), undefined);
});

test('stopping the turn ends every waiting call without another card', async () => {
  const s = setup();
  const reads = Promise.all(['a.txt', 'b.txt', 'c.txt'].map(f => s.read(f)));
  await settle();
  s.turn.abort();
  s.flow.cancelAll();

  for (const auth of await reads) assert.ok(refusedReason(auth));
  assert.equal(s.asked().length, 1);
  assert.deepEqual(s.resolved(), [false]);
});

test('aborting a per-call signal cancels a pending outside-folder card and ignores late approval', async () => {
  const s = setup();
  const callAbort = new AbortController();
  const pending = s.read('a.txt', s.flow, callAbort.signal);
  await settle();
  assert.equal(s.asked().length, 1);
  const [card] = s.asked();

  callAbort.abort();
  assert.ok(refusedReason(await pending));
  assert.deepEqual(s.resolved(), [false]);
  assert.ok(s.sandbox.outsideFolder(path.join(s.outside, 'a.txt')));

  // A late approval with "Always allow" must be a complete no-op.
  s.flow.respond(card!.requestId, {approved: true, remember: card!.suggest});
  assert.equal(s.saved.length, 0);
  assert.deepEqual(s.resolved(), [false]);
  assert.ok(s.sandbox.outsideFolder(path.join(s.outside, 'a.txt')));
});

test('aborting a per-call signal cancels a pending gated tool card and ignores late approval', async () => {
  const s = setup();
  const callAbort = new AbortController();
  const pending = s.flow.authorize(
    builtinTools.run_command!,
    {command: 'rm -rf /tmp/never-runs'},
    {
      sessionId: 's',
      callId: 'call',
      toolName: 'run_command',
      input: {command: 'rm -rf /tmp/never-runs'},
      signal: callAbort.signal,
    },
  );

  await settle();
  assert.equal(s.asked().length, 1);
  const [card] = s.asked();

  callAbort.abort();
  assert.ok(refusedReason(await pending));
  assert.deepEqual(s.resolved(), [false]);

  s.flow.respond(card!.requestId, {approved: true, remember: card!.suggest});
  assert.equal(s.saved.length, 0);
  assert.deepEqual(s.resolved(), [false]);
});

test('already-aborted signal refuses without granting folder access even under yolo policy', async () => {
  const outside = tempDir('werk-outside-yolo-');
  writeFileSync(path.join(outside, 'a.txt'), 'a');
  const sandbox = new LocalSandbox({
    root: tempDir('werk-workspace-yolo-'),
    isolation: 'none',
  });

  const flow = new ApprovalFlow({
    opts: {policy: 'yolo', sandbox},
    emit: () => {},
    signal: () => new AbortController().signal,
  });

  const callAbort = new AbortController();
  callAbort.abort();

  const auth = await flow.authorize(
    builtinTools.read_file!,
    {path: path.join(outside, 'a.txt')},
    {
      sessionId: 's',
      callId: 'call',
      toolName: 'read_file',
      input: {},
      signal: callAbort.signal,
    },
  );

  assert.ok(refusedReason(auth));
  assert.ok(sandbox.outsideFolder(path.join(outside, 'a.txt')));
});

test('a folder that may be read is read without a question, and asked about before a change', async () => {
  const s = setup();
  s.sandbox.allowReading(() => [s.outside]);
  assert.equal(refusedReason(await s.read('a.txt')), undefined);
  assert.equal(s.asked().length, 0);

  const write = s.flow.authorize(
    builtinTools.write_file!,
    {path: path.join(s.outside, 'a.txt'), content: 'changed'},
    {
      sessionId: 's',
      callId: 'write',
      toolName: 'write_file',
      input: {},
      signal: s.turn.signal,
    },
  );

  await settle();
  assert.equal(s.asked().length, 1);
  assert.equal(s.asked()[0]!.action.kind, 'external');
  s.flow.respond(s.asked()[0]!.requestId, {approved: false});
  assert.match(refusedReason(await write) ?? '', /didn't allow access/);
});

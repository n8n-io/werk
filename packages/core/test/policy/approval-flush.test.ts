import assert from 'node:assert/strict';
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {test} from 'node:test';

import type {LanguageModelV4StreamPart} from '@ai-sdk/provider';
import type {CoreEvent, CoreEventInput} from '@n8n-werk/protocol';
import {LocalSandbox} from '@n8n-werk/sandbox';
import {simulateReadableStream} from 'ai';
import {MockLanguageModelV4} from 'ai/test';

import {ApprovalFlow} from '../../src/control/policy/approval-flow.ts';
import {Session, tools} from '../../src/index.ts';

type Asked = Extract<CoreEventInput, {type: 'approval.request'}>;

const usage = {
  inputTokens: {total: 10, noCache: 10, cacheRead: 0, cacheWrite: 0},
  outputTokens: {total: 5, text: 5, reasoning: 0},
};

const tempDir = (name: string) =>
  realpathSync(mkdtempSync(path.join(tmpdir(), name)));

const settle = () => new Promise(resolve => setTimeout(resolve, 25));

const commandGate = {
  decision: 'ask' as const,
  action: {kind: 'exec' as const, command: 'echo hello'},
};

function toolCallStep(toolName: string, input: object, id = 'call-1') {
  const chunks: LanguageModelV4StreamPart[] = [
    {type: 'tool-call', toolCallId: id, toolName, input: JSON.stringify(input)},
    {
      type: 'finish',
      usage,
      finishReason: {unified: 'tool-calls', raw: 'tool_use'},
    },
  ];

  return {stream: simulateReadableStream({chunks})};
}

function textStep(text: string) {
  const chunks: LanguageModelV4StreamPart[] = [
    {type: 'text-start', id: 't'},
    {type: 'text-delta', id: 't', delta: text},
    {type: 'text-end', id: 't'},
    {type: 'finish', usage, finishReason: {unified: 'stop', raw: 'end_turn'}},
  ];

  return {stream: simulateReadableStream({chunks})};
}

test('ApprovalFlow waits for the save before resolving an approved request', async () => {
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
    saved: () => {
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

test('ApprovalFlow cancels cleanly if aborted while the save is still pending', async () => {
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
    saved: () =>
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

  releaseFlush();
  await settle();
});

test('an approval that could not be saved never lets the call run', async () => {
  const sandbox = new LocalSandbox({
    root: tempDir('werk-approval-errors-'),
    isolation: 'none',
  });

  for (const mode of ['sync-throw', 'async-reject'] as const) {
    const events: CoreEventInput[] = [];
    const turn = new AbortController();
    const flow = new ApprovalFlow({
      opts: {policy: 'ask', sandbox},
      emit: e => events.push(e),
      signal: () => turn.signal,
      saved: () => {
        if (mode === 'sync-throw') throw new Error('sync failure');

        return Promise.reject(new Error('async failure'));
      },
    });

    const pending = flow.request(commandGate, `call-${mode}`);
    const req = events.find((e): e is Asked => e.type === 'approval.request');
    assert.ok(req);

    flow.respond(req.requestId, {approved: true});
    await assert.rejects(pending, /failure/);
  }
});

test('Session does not execute an approved write_file tool until the save settles', async () => {
  const dir = tempDir('werk-session-approval-flush-');
  let releaseFlush!: () => void;
  const flushed = new Promise<void>(resolve => {
    releaseFlush = resolve;
  });

  let flushStarted = false;
  let answered = false;
  const events: CoreEvent[] = [];

  try {
    const model = new MockLanguageModelV4({
      doStream: [
        toolCallStep('write_file', {
          path: 'side-effect.txt',
          content: 'written\n',
        }),
        textStep('Done.'),
      ],
    });

    const session: Session = new Session({
      model,
      policy: 'ask',
      tools,
      sandbox: new LocalSandbox({root: dir, isolation: 'none'}),
      onEvent: e => {
        events.push(e);
        answered ||= e.type === 'approval.resolved';

        if (e.type === 'approval.request') {
          void session.handle({
            type: 'approval.respond',
            requestId: e.requestId,
            decision: 'approve',
          });
        }
      },
      saved: async () => {
        if (!answered) return;
        flushStarted = true;
        await flushed;
      },
    });

    const turnPromise = session.run('write the file');

    // Wait until approval.resolved has been emitted and the flush hook has started.
    for (let i = 0; i < 40 && !flushStarted; i++) await settle();
    assert.equal(flushStarted, true);
    assert.ok(events.some(e => e.type === 'approval.resolved' && e.approved));

    // Give the event loop extra ticks: the file must NOT exist while flush is pending.
    await settle();
    assert.equal(existsSync(path.join(dir, 'side-effect.txt')), false);

    // Once the journal flush finishes, the tool executes and completes the turn.
    releaseFlush();
    const result = await turnPromise;
    assert.equal(result.status, 'completed');
    assert.equal(
      readFileSync(path.join(dir, 'side-effect.txt'), 'utf8'),
      'written\n',
    );
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
});

test('Session never executes an approved write_file tool if cancelled while the save is pending', async () => {
  const dir = tempDir('werk-session-approval-cancel-');
  let releaseFlush!: () => void;
  const flushed = new Promise<void>(resolve => {
    releaseFlush = resolve;
  });

  let flushStarted = false;
  let answered = false;

  try {
    const model = new MockLanguageModelV4({
      doStream: [
        toolCallStep('write_file', {path: 'never.txt', content: 'nope\n'}),
        textStep('Should not reach'),
      ],
    });

    const session: Session = new Session({
      model,
      policy: 'ask',
      tools,
      sandbox: new LocalSandbox({root: dir, isolation: 'none'}),
      onEvent: e => {
        answered ||= e.type === 'approval.resolved';

        if (e.type === 'approval.request') {
          void session.handle({
            type: 'approval.respond',
            requestId: e.requestId,
            decision: 'approve',
          });
        }
      },
      saved: async () => {
        if (!answered) return;
        flushStarted = true;
        await flushed;
      },
    });

    const turnPromise = session.run('write the file');
    for (let i = 0; i < 40 && !flushStarted; i++) await settle();
    assert.equal(flushStarted, true);

    session.cancel();
    const result = await turnPromise;
    assert.equal(result.status, 'cancelled');

    releaseFlush();
    await settle();
    assert.equal(existsSync(path.join(dir, 'never.txt')), false);
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
});

test('ApprovalFlow.respond keeps the first answer for a parked question and ignores a later conflicting approval', () => {
  const dir = tempDir('werk-approval-first-answer-');

  try {
    const flow = new ApprovalFlow({
      opts: {
        policy: 'ask',
        sandbox: new LocalSandbox({root: dir, isolation: 'none'}),
      },
      emit: () => {},
      signal: () => undefined,
    });

    flow.restore([
      {
        requestId: 'req-1',
        callId: 'call-1',
        action: {kind: 'exec', command: 'rm -rf /tmp/demo'},
      },
    ]);

    flow.respond('req-1', {approved: false, note: 'Denied on laptop'});
    flow.respond('req-1', {approved: true, note: 'Late approval from phone'});

    const [asked] = flow.questionsAsked;
    assert.ok(asked);
    assert.deepEqual(asked.answer, {approved: false, note: 'Denied on laptop'});
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
});

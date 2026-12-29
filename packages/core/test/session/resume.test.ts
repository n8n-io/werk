import assert from 'node:assert/strict';
import {mkdtempSync, realpathSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';

import type {CoreEvent} from '@n8n-werk/protocol';
import type {ModelMessage} from 'ai';
import {MockLanguageModelV4} from 'ai/test';
import {z} from 'zod';

import {appTool} from '../../src/control/capabilities/app/app-tool.ts';
import {
  defineTool,
  ok,
  toolFromDef,
} from '../../src/control/capabilities/tools/define-tool.ts';
import {
  applyCheckpoint,
  type Checkpoint,
  type OpenTurn,
  Session,
  type SessionOptions,
} from '../../src/index.ts';
import {tools} from '../../src/index.ts';
import {usesState} from '../../src/intelligence/context/script-state-notes.ts';
import {callsStep, tempSandbox, textStep} from '../helpers.ts';

type Step = ReturnType<typeof textStep>;

/** A thread whose sessions share nothing but what was reported to be saved. */
function thread() {
  const {sandbox} = tempSandbox();
  const events: CoreEvent[] = [];
  const history: ModelMessage[] = [];
  const ran: string[] = [];
  let checkpoint: Checkpoint | undefined;

  const act = (name: string, asks: boolean) =>
    toolFromDef(
      defineTool({
        description: name,
        schema: z.object({}),
        ...(asks && {
          approval: async () => ({
            decision: 'ask' as const,
            action: {kind: 'exec' as const, command: name},
          }),
        }),
        async run() {
          ran.push(name);

          return ok(`${name} done`, name);
        },
      }),
    );

  const open = (doStream: Step[], rest: Partial<SessionOptions> = {}) => {
    const model = new MockLanguageModelV4({doStream});
    const session = new Session({
      model,
      sandbox,
      pauses: true,
      history: structuredClone(history),
      firstSeq: events.length,
      loadTools: async () => ({
        tools: {ask: act('ask', true), plain: act('plain', false)},
      }),
      onEvent: e => events.push(e),
      onCheckpoint: c => {
        checkpoint = structuredClone(c);
        applyCheckpoint(history, checkpoint);
      },
      ...rest,
    });

    return {session, model};
  };

  const request = () => {
    const e = events.findLast(e => e.type === 'approval.request');
    assert.ok(e?.type === 'approval.request');

    return e.requestId;
  };

  const last = () => events.at(-1);
  const resultOf = (id: string) =>
    JSON.stringify(
      history.flatMap(m =>
        m.role === 'tool'
          ? m.content.filter(
              p => p.type === 'tool-result' && p.toolCallId === id,
            )
          : [],
      ),
    );

  return {
    open,
    events,
    history,
    ran,
    request,
    last,
    resultOf,
    checkpoint: () => checkpoint,
  };
}

const saved = (s: Session): OpenTurn =>
  JSON.parse(JSON.stringify(s.openTurn)) as OpenTurn;

test('a question ends the work here, and the answer runs the call in another process', async () => {
  const t = thread();
  const first = t.open([
    callsStep(['plain', {}, 'c1'], ['ask', {}, 'c2'], ['plain', {}, 'c3']),
  ]);

  await first.session.handle({type: 'session.message', text: 'go'});

  assert.equal(first.session.running, false);
  assert.equal(saved(first.session).modelCallCount, 1);
  assert.equal(t.checkpoint()?.modelCallCount, 1);
  assert.deepEqual(t.ran, ['plain']);
  assert.ok(!t.events.some(e => e.type === 'turn.finished'));

  const second = t.open([textStep('All done.')], {
    open: saved(first.session),
  });

  await second.session.handle({
    type: 'approval.respond',
    requestId: t.request(),
    decision: 'approve',
  });

  await second.session.resume();

  assert.deepEqual(t.ran, ['plain', 'ask', 'plain']);
  assert.match(t.resultOf('c2'), /ask done/);
  assert.doesNotMatch(JSON.stringify(t.history), /Interrupted|Not run/);
  assert.equal(t.events.filter(e => e.type === 'turn.started').length, 1);
  assert.equal(t.events.filter(e => e.type === 'approval.request').length, 1);
  assert.equal(
    t.events.filter(e => e.type === 'tool.started' && e.callId === 'c2').length,
    1,
  );

  const end = t.last();
  assert.equal(end?.type === 'turn.finished' && end.status, 'completed');
  assert.equal(end?.type === 'turn.finished' && end.modelCallCount, 2);
});

test('a change to the app runs as the user saw it, also when the answer comes to another process', async () => {
  const t = thread();
  const applied: string[] = [];
  let made = 0;

  const create = appTool({
    description: 'Creates a bot',
    schema: z.object({}),
    domain: 'bot',
    propose: () => ({
      domain: 'bot',
      action: 'create',
      name: `Bot with face ${++made}`,
      input: {
        name: 'Bot',
        job: 'Watch',
        mcpServers: [],
        policy: 'ask',
        routines: [],
      },
      changes: [],
    }),
    run: async (_input, approved) => {
      applied.push(`${approved!.proposal.name}, edited: ${approved!.edited}`);

      return ok('created', 'Created');
    },
  });

  const loadTools = async () => ({tools: {create}});
  const first = t.open([callsStep(['create', {}, 'c1'])], {loadTools});
  await first.session.handle({type: 'session.message', text: 'go'});

  const second = t.open([textStep('All done.')], {
    loadTools,
    open: saved(first.session),
  });

  // Something else woke the turn before the answer came: it doesn't ask again.
  await second.session.resume();
  assert.equal(t.events.filter(e => e.type === 'approval.request').length, 1);

  await second.session.handle({
    type: 'approval.respond',
    requestId: t.request(),
    decision: 'approve',
  });

  await second.session.resume();

  assert.equal(made, 1);
  assert.deepEqual(applied, ['Bot with face 1, edited: false']);
  assert.equal(t.events.filter(e => e.type === 'approval.request').length, 1);
});

test('a refused call never runs, and the model is told', async () => {
  const t = thread();
  const first = t.open([callsStep(['ask', {}, 'c1'])]);
  await first.session.handle({type: 'session.message', text: 'go'});
  const second = t.open([textStep('Fine.')], {open: saved(first.session)});
  await second.session.handle({
    type: 'approval.respond',
    requestId: t.request(),
    decision: 'reject',
    note: 'not today',
  });

  await second.session.resume();
  assert.deepEqual(t.ran, []);
  assert.match(t.resultOf('c1'), /not today/);
});

test('a message sent instead of an answer closes the question, and the model reads it', async () => {
  const t = thread();
  const first = t.open([callsStep(['ask', {}, 'c1'])]);
  await first.session.handle({type: 'session.message', text: 'go'});
  let sent = false;
  const second = t.open([textStep('Changed course.')], {
    open: saved(first.session),
    takeIn: async () => {
      if (!sent) second.session.steer('do something else');
      sent = true;
    },
  });

  await second.session.resume();
  assert.deepEqual(t.ran, []);
  assert.match(t.resultOf('c1'), /superseded/);
  assert.match(
    JSON.stringify(second.model.doStreamCalls[0]?.prompt),
    /do something else/,
  );

  assert.ok(t.events.some(e => e.type === 'approval.resolved' && !e.approved));
});

test('a call cut off after its approval is reported, not run again', async () => {
  const t = thread();
  const first = t.open([callsStep(['ask', {}, 'c1'], ['plain', {}, 'c2'])]);
  await first.session.handle({type: 'session.message', text: 'go'});
  const open = saved(first.session);
  open.asked[0]!.resolved = {approved: true};
  const second = t.open([textStep('Let me check.')], {open});
  await second.session.resume();
  assert.deepEqual(t.ran, []);
  assert.match(t.resultOf('c1'), /whether it took effect is unknown/);
});

test('stopping at a question ends the turn', async () => {
  const t = thread();
  const first = t.open([callsStep(['ask', {}, 'c1'])]);
  await first.session.handle({type: 'session.message', text: 'go'});
  const second = t.open([], {
    open: saved(first.session),
    takeIn: async () => second.session.cancel(),
  });

  await second.session.resume();
  assert.deepEqual(t.ran, []);
  const end = t.last();
  assert.equal(end?.type === 'turn.finished' && end.status, 'cancelled');
});

test('a stop that waited ends the turn before anything else is loaded', async () => {
  const t = thread();
  const first = t.open([callsStep(['ask', {}, 'c1'])]);
  await first.session.handle({type: 'session.message', text: 'go'});
  let loaded = false;
  const second = t.open([], {
    open: saved(first.session),
    takeIn: async () => second.session.cancel(),
    loadTools: async () => {
      loaded = true;

      return {tools: {}};
    },
  });

  await second.session.resume();
  assert.equal(loaded, false);
  const end = t.last();
  assert.equal(end?.type === 'turn.finished' && end.status, 'cancelled');
});

for (const decision of ['approve', 'reject'] as const)
  test(`calls that need the same folder ask once, and share the answer in another process: ${decision}`, async () => {
    const t = thread();
    const outside = realpathSync(mkdtempSync(join(tmpdir(), 'werk-outside-')));
    for (const name of ['a.txt', 'b.txt'])
      writeFileSync(join(outside, name), `text of ${name}`);
    const loadTools = async () => ({tools: {read_file: tools.read_file}});
    const read = (name: string, id: string): [string, object, string] => [
      'read_file',
      {path: join(outside, name)},
      id,
    ];

    const first = t.open(
      [callsStep(read('a.txt', 'c1'), read('b.txt', 'c2'))],
      {
        loadTools,
        policy: 'auto',
      },
    );

    await first.session.handle({type: 'session.message', text: 'go'});
    assert.equal(first.session.running, false);
    const asked = () =>
      t.events.filter(e => e.type === 'approval.request').length;

    assert.equal(asked(), 1);

    // Refused once, a later call asks again.
    const again = decision === 'reject';
    const second = t.open(
      again ? [callsStep(read('a.txt', 'c3'))] : [textStep('Read both.')],
      {
        loadTools,
        policy: 'auto',
        sandbox: tempSandbox().sandbox,
        open: saved(first.session),
      },
    );

    await second.session.handle({
      type: 'approval.respond',
      requestId: t.request(),
      decision,
      ...(again && {note: 'use workspace files instead'}),
    });

    await second.session.resume();
    assert.equal(asked(), again ? 2 : 1);
    assert.equal(
      t.events.filter(e => e.type === 'approval.resolved').length,
      1,
    );

    for (const [id, name] of [
      ['c1', 'a.txt'],
      ['c2', 'b.txt'],
    ] as const) {
      assert.match(
        t.resultOf(id),
        again ? /didn't allow access/ : new RegExp(`text of ${name}`),
      );

      if (again) assert.match(t.resultOf(id), /use workspace files instead/);
    }
  });

test('a message from anywhere reaches the turn before its next model call', async () => {
  const t = thread();
  let calls = 0;
  const {session, model} = t.open(
    [callsStep(['plain', {}, 'c1']), textStep('ok')],
    {
      takeIn: async () => {
        if (++calls === 2) session.steer('and the tests');
      },
    },
  );

  await session.handle({type: 'session.message', text: 'go'});
  assert.match(JSON.stringify(model.doStreamCalls[1]?.prompt), /and the tests/);
  assert.equal(t.events.filter(e => e.type === 'turn.started').length, 1);
});

test('a finished reply whose end was not saved is not asked for again', async () => {
  const t = thread();
  const first = t.open([textStep('The answer.')]);
  await first.session.handle({type: 'session.message', text: 'go'});
  const second = t.open([], {
    open: {
      startedAt: 1,
      usage: {inputTokens: 0, outputTokens: 0},
      steps: 1,
      pending: [],
      started: [],
      asked: [],
    },
  });

  await second.session.resume();
  assert.equal(second.model.doStreamCalls.length, 0);
  const end = t.last();
  assert.equal(end?.type === 'turn.finished' && end.status, 'completed');
});

test('a turn that no longer fits its model keeps the results it had', async () => {
  const t = thread();
  const first = t.open([callsStep(['plain', {}, 'c1'], ['ask', {}, 'c2'])]);
  await first.session.handle({
    type: 'session.message',
    text: 'long '.repeat(12_000),
  });

  const second = t.open([], {
    open: saved(first.session),
    contextWindow: 8_000,
  });

  await second.session.handle({
    type: 'approval.respond',
    requestId: t.request(),
    decision: 'approve',
  });

  await second.session.resume();
  const end = t.events.findLast(e => e.type === 'turn.finished');
  assert.equal(end?.type === 'turn.finished' && end.status, 'context-full');
  assert.match(t.resultOf('c1'), /plain done/);
  assert.notEqual(t.resultOf('c2'), '[]');
  assert.doesNotMatch(t.resultOf('c2'), /Interrupted/);
  assert.equal(t.events.filter(e => e.type === 'approval.resolved').length, 1);
});

for (const said of ['reason', 'summary'])
  test(`an approval stands when only its ${said} is worded anew`, async () => {
    const t = thread();
    const asks = (text: string, command = 'deploy') => ({
      loadTools: async () => ({
        tools: {
          ask: toolFromDef(
            defineTool({
              description: 'deploy',
              schema: z.object({}),
              approval: async () => ({
                decision: 'ask' as const,
                action: {kind: 'exec' as const, command, [said]: text},
              }),
              async run() {
                t.ran.push(command);

                return ok('done', 'deploy');
              },
            }),
          ),
        },
      }),
    });

    const approve = {type: 'approval.respond', decision: 'approve'} as const;
    const first = t.open([callsStep(['ask', {}, 'c1'])], asks('It is public'));
    await first.session.handle({type: 'session.message', text: 'go'});

    const second = t.open([textStep('Done.')], {
      ...asks('Everyone can see it'),
      open: saved(first.session),
    });

    await second.session.handle({...approve, requestId: t.request()});
    await second.session.resume();
    assert.deepEqual(t.ran, ['deploy']);
    assert.equal(t.events.filter(e => e.type === 'approval.request').length, 1);
  });

test('an approval of something else than would run now is asked again, once', async () => {
  const t = thread();
  const asks = (command: string) => ({
    loadTools: async () => ({
      tools: {
        ask: toolFromDef(
          defineTool({
            description: 'deploy',
            schema: z.object({}),
            approval: async () => ({
              decision: 'ask' as const,
              action: {kind: 'exec' as const, command},
            }),
            async run() {
              t.ran.push(command);

              return ok('done', 'deploy');
            },
          }),
        ),
      },
    }),
  });

  const approve = {type: 'approval.respond', decision: 'approve'} as const;
  const open = () =>
    t.events.flatMap(e =>
      e.type === 'approval.request' &&
      !t.events.some(
        r => r.type === 'approval.resolved' && r.requestId === e.requestId,
      )
        ? [e.requestId]
        : [],
    );

  const first = t.open([callsStep(['ask', {}, 'c1'])], asks('deploy one'));
  await first.session.handle({type: 'session.message', text: 'go'});
  const old = t.request();

  const second = t.open([], {
    ...asks('deploy two'),
    open: saved(first.session),
  });

  await second.session.handle({...approve, requestId: old});
  await second.session.resume();
  assert.deepEqual(t.ran, []);
  assert.deepEqual(open(), [t.request()]);
  assert.notEqual(t.request(), old);

  const third = t.open([textStep('Done.')], {
    ...asks('deploy two'),
    open: saved(second.session),
  });

  await third.session.handle({...approve, requestId: t.request()});
  await third.session.resume();
  assert.deepEqual(t.ran, ['deploy two']);
  assert.deepEqual(open(), []);
});

test('an action asked anew after another took its place was never refused', async () => {
  const t = thread();
  const asks = (command: string) => ({
    loadTools: async () => ({
      tools: {
        ask: toolFromDef(
          defineTool({
            description: 'deploy',
            schema: z.object({}),
            approval: async () => ({
              decision: 'ask' as const,
              action: {kind: 'exec' as const, command},
            }),
            async run() {
              t.ran.push(command);

              return ok('done', 'deploy');
            },
          }),
        ),
      },
    }),
  });

  const approve = {type: 'approval.respond', decision: 'approve'} as const;
  let {session} = t.open([callsStep(['ask', {}, 'c1'])], asks('one'));
  await session.handle({type: 'session.message', text: 'go'});

  for (const command of ['two', 'one', 'one']) {
    const requestId = t.request();
    ({session} = t.open([textStep('Done.')], {
      ...asks(command),
      open: saved(session),
    }));

    await session.handle({...approve, requestId});
    await session.resume();
  }

  assert.deepEqual(t.ran, ['one']);
  assert.equal(t.events.filter(e => e.type === 'approval.request').length, 3);
});

test('session reset notes cover Python variables and explicit Luau state', () => {
  assert.ok(usesState({python: 'x = 1'}));
  assert.ok(usesState({luau: 'state.a = 1'}));
  assert.equal(usesState({luau: 'return 1'}), false);
});

const keeps = {title: 'Keep', code: "state.sent = 'Ann'; return 'kept';"};
const EMPTIED = /`state` in run_script was emptied/g;
const told = (prompt: unknown) =>
  JSON.stringify(prompt).match(EMPTIED)?.length ?? 0;

/** The process died after `steps` replies, with `started` still running. */
const died = (steps: number, started: string[] = []): OpenTurn => ({
  startedAt: 1,
  usage: {inputTokens: 0, outputTokens: 0},
  steps,
  pending: [],
  started,
  asked: [],
});

/** A thread that died asking the model what to do after `script` ran. */
async function ranScript(script: object) {
  const t = thread();
  const {session} = t.open([
    callsStep(['run_script', script, 's1']),
    textStep('Never saved.'),
  ]);

  await session.handle({type: 'session.message', text: 'go'});
  t.history.pop();
  assert.equal(t.history.at(-1)?.role, 'tool');

  return t;
}

test('a turn that goes on elsewhere is told once, before its next reply, that `state` is empty', async () => {
  const t = await ranScript(keeps);
  const second = t.open([textStep('ok')], {open: died(1)});
  await second.session.resume();
  const {prompt} = second.model.doStreamCalls[0]!;
  assert.equal(prompt.at(-1)?.role, 'tool');
  assert.equal(told(prompt.at(-1)), 1);

  t.history.pop();
  const third = t.open([textStep('ok')], {open: died(1)});
  await third.session.resume();
  assert.equal(told(third.model.doStreamCalls[0]!.prompt), 1);

  const fourth = t.open([textStep('ok')]);
  await fourth.session.handle({type: 'session.message', text: 'and now?'});
  assert.equal(told(fourth.model.doStreamCalls[0]!.prompt), 1);
});

test('what was kept in `state` again since is said to be gone again', async () => {
  const t = await ranScript(keeps);
  const second = t.open(
    [callsStep(['run_script', keeps, 's2']), textStep('ok')],
    {open: died(1)},
  );

  await second.session.resume();
  assert.equal(told(second.model.doStreamCalls[1]!.prompt), 1);
  const third = t.open([textStep('ok')]);
  await third.session.handle({type: 'session.message', text: 'and now?'});
  const {prompt} = third.model.doStreamCalls[0]!;
  assert.equal(told(prompt), 2);
  assert.equal(told(prompt.at(-1)), 1);
});

test('a script cut off while it may have used `state` counts too', async () => {
  const t = await ranScript(keeps);
  t.history.pop();
  const second = t.open([textStep('ok')], {open: died(1, ['s1'])});
  await second.session.resume();
  const last = second.model.doStreamCalls[0]!.prompt.at(-1);
  assert.match(JSON.stringify(last), /Interrupted/);
  assert.equal(told(last), 1);
});

test('a message that came in last carries the note about `state`', async () => {
  const t = await ranScript(keeps);
  t.history.push({role: 'user', content: 'and Bob'});
  const second = t.open([textStep('ok')], {open: died(1)});
  await second.session.resume();
  const last = second.model.doStreamCalls[0]!.prompt.at(-1);
  assert.equal(last?.role, 'user');
  assert.match(JSON.stringify(last), /and Bob/);
  assert.equal(told(last), 1);
});

test('a large result kept as `state._last` counts too', async () => {
  const t = await ranScript({title: 'Big', code: "return 'x'.repeat(60_000);"});
  const second = t.open([textStep('ok')], {open: died(1)});
  await second.session.resume();
  assert.equal(told(second.model.doStreamCalls[0]!.prompt), 1);
});

test('nothing is said of `state` when no script used it', async () => {
  const t = await ranScript({title: 'Count', code: 'return 1;'});
  const second = t.open([textStep('ok')], {open: died(1)});
  await second.session.resume();
  assert.equal(told(second.model.doStreamCalls[0]!.prompt), 0);
});

test('nothing is said of `state` while it is still there', async () => {
  const t = thread();
  const {session, model} = t.open([
    callsStep(['run_script', keeps, 's1']),
    callsStep(['ask', {}, 'c1']),
    textStep('ok'),
  ]);

  const approve = () =>
    ({
      type: 'approval.respond',
      requestId: t.request(),
      decision: 'approve',
    }) as const;

  await session.handle({type: 'session.message', text: 'go'});
  await session.handle(approve());
  await session.resume();
  assert.equal(told(model.doStreamCalls[2]!.prompt), 0);

  const other = thread();
  const first = other.open([
    callsStep(['ask', {}, 'c1'], ['run_script', keeps, 's1']),
  ]);

  await first.session.handle({type: 'session.message', text: 'go'});
  const second = other.open([textStep('ok')], {open: saved(first.session)});
  await second.session.handle({...approve(), requestId: other.request()});
  await second.session.resume();
  assert.match(other.resultOf('s1'), /kept/);
  assert.equal(told(second.model.doStreamCalls[0]!.prompt), 0);
});

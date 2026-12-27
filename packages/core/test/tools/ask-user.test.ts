import assert from 'node:assert/strict';
import {existsSync, readFileSync} from 'node:fs';
import path from 'node:path';
import {test} from 'node:test';

import {
  type ApprovalPolicy,
  type ClientMsg,
  type CoreEvent,
  parseConfirmAnswer,
  type PendingAction,
  type Question,
} from '@n8n-werk/protocol';
import {MockLanguageModelV4} from 'ai/test';

import {askUserTools, Session, tools} from '../../src/index.ts';
import {callsStep, tempSandbox, textStep} from '../helpers.ts';

type Respond = (
  action: PendingAction,
) => Omit<Extract<ClientMsg, {type: 'approval.respond'}>, 'type' | 'requestId'>;

const questions: Question[] = [
  {
    type: 'choice',
    prompt: 'Which database?',
    options: [
      {label: 'Postgres'},
      {label: 'SQLite', description: 'A file, no server'},
    ],
    recommended: 'SQLite',
  },
  {
    type: 'choice',
    prompt: 'Which features?',
    options: [{label: 'Auth'}, {label: 'Search'}],
    multiple: true,
  },
  {
    type: 'confirm',
    prompt: 'Keep the old API?',
    labels: ['Keep it', 'Drop it'],
  },
  {type: 'text', prompt: 'What should it be called?', placeholder: 'my-app'},
];

async function ask(
  input: object,
  respond: Respond,
  policy: ApprovalPolicy = 'auto',
) {
  const model = new MockLanguageModelV4({
    doStream: [callsStep(['ask_user', input, 'q1']), textStep('Thanks.')],
  });

  const events: CoreEvent[] = [];
  const session: Session = new Session({
    model,
    policy,
    sandbox: tempSandbox().sandbox,
    loadTools: async () => askUserTools(),
    onEvent: e => {
      events.push(e);

      if (e.type === 'approval.request') {
        void session.handle({
          type: 'approval.respond',
          requestId: e.requestId,
          ...respond(e.action),
        });
      }
    },
  });

  await session.handle({type: 'session.message', text: 'set it up'});
  const finished = events.find(e => e.type === 'tool.finished');

  return {
    events,
    model,
    finished: finished?.type === 'tool.finished' ? finished : undefined,
  };
}

test('questions are asked even under auto, and the answers go back to the model', async () => {
  const {events, model, finished} = await ask({questions}, action => {
    assert.equal(action.kind, 'question');
    if (action.kind !== 'question') throw new Error('expected questions');
    const answers = [
      {choices: ['SQLite']},
      {choices: ['Auth'], text: 'Billing'},
      {yes: false},
      {text: 'roku'},
    ];

    return {decision: 'approve', revised: {...action, answers}};
  });

  assert.equal(events.filter(e => e.type === 'approval.request').length, 1);
  assert.equal(finished?.ok, true);
  assert.equal(finished?.summary, 'Answered 4 of 4 questions');
  const output = finished?.output ?? '';
  assert.match(output, /1\. Which database\?\n {3}Answer: SQLite/);
  assert.match(output, /Answer: Auth; their own answer: Billing/);
  assert.match(output, /Answer: Drop it/);
  assert.match(output, /Answer: roku/);
  assert.match(
    JSON.stringify(model.doStreamCalls[0]?.prompt),
    /Asking the user/,
  );
});

test('a yes/no question can be answered in the user’s own words, but not both ways at once', async () => {
  const answer = (a: object) =>
    ask(
      {questions: questions.slice(2, 3)},
      action =>
        ({
          decision: 'approve',
          revised: {...action, answers: [a]},
        }) as ReturnType<Respond>,
    );

  const own = await answer({text: ' Keep it until March '});
  assert.match(
    own.finished?.output ?? '',
    /Answer: their own answer: Keep it until March$/,
  );

  assert.equal(own.finished?.summary, 'Keep it until March');

  const both = await answer({yes: true, text: 'Until March'});
  assert.equal(both.finished?.ok, false);
});

test('typed and spoken yes/no answers pick a side only when they say just that', () => {
  const q = questions[2]!;
  assert.deepEqual(parseConfirmAnswer(q, 'keep it'), {yes: true});
  assert.deepEqual(parseConfirmAnswer(q, 'Drop it'), {yes: false});
  assert.deepEqual(parseConfirmAnswer(q, 'Y'), {yes: true});
  assert.deepEqual(parseConfirmAnswer(q, 'no'), {yes: false});
  assert.deepEqual(parseConfirmAnswer(q, 'yes, but until March'), {
    text: 'yes, but until March',
  });
});

test('confirmation labels are sent as a fixed-length array with a single item schema', async () => {
  const question = {
    type: 'confirm',
    prompt: 'Should we proceed?',
    labels: ['Proceed', 'Cancel'],
  };

  const {model} = await ask({questions: [question]}, action => {
    assert.equal(action.kind, 'question');

    return {decision: 'approve', revised: {...action, skipped: true}};
  });

  const tool = model.doStreamCalls[0]?.tools?.find(
    t => t.type === 'function' && t.name === 'ask_user',
  );

  assert.ok(tool?.type === 'function');
  assert.partialDeepStrictEqual(tool.inputSchema, {
    properties: {
      questions: {
        items: {
          properties: {
            labels: {
              type: 'array',
              minItems: 2,
              maxItems: 2,
              items: {type: 'string'},
            },
          },
        },
      },
    },
  });

  const spec = askUserTools().tools.ask_user?.spec;
  assert.ok(spec);
  for (const labels of [['Proceed'], ['Proceed', 'Cancel', 'Later']])
    assert.equal(spec.parse({questions: [{...question, labels}]}).ok, false);
});

test('skipping tells the model to decide itself', async () => {
  const {finished} = await ask({questions: questions.slice(0, 1)}, action => ({
    decision: 'approve',
    revised: {...action, skipped: true} as PendingAction,
  }));

  assert.equal(finished?.summary, 'Skipped');
  assert.match(finished?.output ?? '', /skipped/);
});

test("answers that don't fit the questions are refused", async () => {
  const {finished, events} = await ask(
    {questions: questions.slice(0, 1)},
    action => ({
      decision: 'approve',
      revised: {
        ...action,
        answers: [{choices: ['Postgres', 'SQLite']}],
      } as PendingAction,
    }),
  );

  assert.equal(finished?.ok, false);
  const resolved = events.find(e => e.type === 'approval.resolved');
  assert.equal(
    resolved?.type === 'approval.resolved' && resolved.approved,
    false,
  );
});

/** A session playing `steps` that calls `onEvent` with each event, for tests that steer instead of answering. */
function steerable(
  steps: ReturnType<typeof textStep>[],
  onEvent: (e: CoreEvent, session: Session) => void,
  policy: ApprovalPolicy = 'auto',
) {
  const model = new MockLanguageModelV4({doStream: steps});
  const events: CoreEvent[] = [];
  const {sandbox, dir: root} = tempSandbox();
  const session: Session = new Session({
    model,
    policy,
    sandbox,
    loadTools: async () => {
      const asking = askUserTools();

      // A tool the model calls itself rather than from a script, as a connected service's is.
      return {
        ...asking,
        tools: {...asking.tools, write_file: tools.write_file},
      };
    },
    onEvent: e => {
      events.push(e);
      onEvent(e, session);
    },
  });

  return {model, events, session, root};
}

test('steering while questions wait closes the card unanswered, and the agent reads the message', async () => {
  const {model, events, session} = steerable(
    [
      callsStep(['ask_user', {questions: questions.slice(0, 1)}, 'q1']),
      textStep('Using MySQL then.'),
    ],
    (e, s) => {
      if (e.type === 'approval.request') s.steer('neither, use MySQL');
    },
  );

  await session.handle({type: 'session.message', text: 'set it up'});

  const resolved = events.find(e => e.type === 'approval.resolved');
  assert.equal(
    resolved?.type === 'approval.resolved' && resolved.approved,
    false,
  );

  const finished = events.find(e => e.type === 'tool.finished');
  assert.equal(
    finished?.type === 'tool.finished' && finished.summary,
    'Not answered',
  );

  const types = events.map(e => e.type);
  assert.ok(types.indexOf('turn.steered') > types.indexOf('tool.finished'));
  assert.equal(model.doStreamCalls.length, 2);
  const prompt = JSON.stringify(model.doStreamCalls[1]?.prompt);
  assert.match(prompt, /sent you a message instead/);
  assert.match(prompt, /neither, use MySQL/);
  const end = events.at(-1);
  assert.equal(end?.type === 'turn.finished' && end.status, 'completed');
});

test('questions asked after the user steered close at once, without a card', async () => {
  const {model, events, session} = steerable(
    [
      callsStep(['ask_user', {questions: questions.slice(0, 1)}, 'q1']),
      textStep('OK.'),
    ],
    (e, s) => {
      if (e.type === 'tool.started') s.steer('use MySQL');
    },
  );

  await session.handle({type: 'session.message', text: 'set it up'});

  assert.equal(events.filter(e => e.type === 'approval.request').length, 0);
  assert.match(JSON.stringify(model.doStreamCalls[1]?.prompt), /use MySQL/);
});

test('steering while an action waits for approval closes it, and the action never runs', async () => {
  const {model, events, session, root} = steerable(
    [
      callsStep(['write_file', {path: 'a.txt', content: 'hi'}, 'w1']),
      textStep('Left it.'),
    ],
    (e, s) => {
      if (e.type === 'approval.request') s.steer('leave that file alone');
    },
    'ask',
  );

  await session.handle({type: 'session.message', text: 'write it'});

  const resolved = events.find(e => e.type === 'approval.resolved');
  assert.equal(
    resolved?.type === 'approval.resolved' && resolved.approved,
    false,
  );

  assert.ok(!existsSync(path.join(root, 'a.txt')));
  assert.match(
    JSON.stringify(model.doStreamCalls[1]?.prompt),
    /leave that file alone/,
  );
});

test('steering leaves a question from inside a script waiting for the user', async () => {
  let approvalId = '';
  const {events, session, root} = steerable(
    [
      callsStep([
        'run_script',
        {title: 'write a.txt', code: "await fs.write('a.txt', 'hi');"},
        'w1',
      ]),
      textStep('Written.'),
    ],
    (e, s) => {
      if (e.type !== 'approval.request') return;
      approvalId = e.requestId;
      s.steer('also add a newline');
      // Still waiting after the steer: the user answers it a moment later.
      setTimeout(() => {
        assert.ok(!events.some(x => x.type === 'approval.resolved'));
        void s.handle({
          type: 'approval.respond',
          requestId: approvalId,
          decision: 'approve',
        });
      }, 20);
    },
    'ask',
  );

  await session.handle({type: 'session.message', text: 'write it'});

  const resolved = events.find(e => e.type === 'approval.resolved');
  assert.equal(
    resolved?.type === 'approval.resolved' && resolved.approved,
    true,
  );

  assert.equal(readFileSync(path.join(root, 'a.txt'), 'utf8'), 'hi');
});

test('the questions themselves are checked before the user sees them', async () => {
  const bad = {
    questions: [
      {
        type: 'choice',
        prompt: 'Pick',
        options: [{label: 'A'}],
        recommended: 'B',
      },
    ],
  };

  const {events} = await ask(bad, () => ({decision: 'reject'}));
  assert.equal(events.filter(e => e.type === 'approval.request').length, 0);
});

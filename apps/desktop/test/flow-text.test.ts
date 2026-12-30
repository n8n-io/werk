import assert from 'node:assert/strict';
import {test} from 'node:test';

import type {
  FlowAttempt,
  FlowDecision,
  FlowItemView,
  FlowReviewer,
} from '@n8n-werk/protocol/host-api/flows';

import {
  answerLabel,
  questionOf,
  timelineOf,
  toolsText,
  pathText,
} from '../src/renderer/src/features/board/flow-text.ts';

const stages = [
  {id: 'build', name: 'Build'},
  {id: 'proof', name: 'Proof'},
  {id: 'pr', name: 'Prepare PR'},
];

const attempt = (over: Partial<FlowAttempt>): FlowAttempt => ({
  id: 'a',
  stageId: 'build',
  number: 1,
  cause: 'entered',
  startedAt: 1,
  ...over,
});

const view = (over: Partial<FlowItemView> = {}): FlowItemView => ({
  item: {
    id: 'i',
    threadId: 't',
    title: 'Fix export',
    stageId: 'proof',
    status: 'waiting',
    revision: 3,
    attempt: attempt({
      id: 'c',
      stageId: 'proof',
      number: 2,
      fromStageId: 'build',
      startedAt: 30,
    }),
    request: {
      id: 'q',
      attemptId: 'c',
      stageId: 'proof',
      kind: 'gate',
      openedAt: 31,
      choices: [
        {id: 'continue:pr', outcome: 'continue', to: 'pr'},
        {id: 'send-back:build', outcome: 'send-back', to: 'build'},
      ],
    },
  },
  stages,
  evaluated: false,
  attempts: [],
  decisions: [],
  comparisons: [],
  ...over,
});

const decision = (over: Partial<FlowDecision>): FlowDecision => ({
  id: 'd',
  revision: 1,
  flowVersion: 1,
  attemptId: 'a',
  outcome: 'continue',
  from: 'build',
  to: 'proof',
  status: 'working',
  actor: {kind: 'worker', threadId: 't'},
  at: 20,
  ...over,
});

test('the question names what a yes leads to', () => {
  assert.equal(questionOf(view()), 'Is this ready for Prepare PR?');
  const v = view();
  v.item.request!.choices[0]!.to = null;
  assert.equal(questionOf(v), 'Is this done?');
  v.item.request!.kind = 'limit';
  assert.equal(questionOf(v), 'Where should this go next?');
});

test("an earlier answer reads as its button did, also for a stage that's gone", () => {
  assert.equal(answerLabel('send-back:build', stages), 'Send back to Build');
  assert.equal(
    answerLabel('more-evidence:proof', stages),
    'Ask for more evidence',
  );

  assert.equal(answerLabel('continue:done', stages), 'Mark as done');
  assert.equal(answerLabel('continue:old:one', stages), 'Continue to old:one');
});

test('the history tells checked, failed, gone and late reviews apart', () => {
  const entries = timelineOf(
    view({
      attempts: [
        attempt({
          review: {
            phase: 'checked',
            reviewers: [
              {
                botId: '1',
                name: 'A',
                status: 'checked',
                at: 10,
                feedback: 'Add a test.',
              },
              {botId: '2', name: 'B', status: 'failed', at: 11},
              {botId: '3', name: 'C', status: 'removed', at: 12},
              {botId: '4', name: 'D', status: 'pending'},
            ],
          },
          lateReviews: [{botId: '2', name: 'B', at: 25, feedback: 'Too late.'}],
        }),
      ],
      decisions: [
        decision({at: 30}),
        decision({
          id: 'e',
          at: 40,
          actor: {kind: 'person'},
          outcome: 'send-back',
          to: 'build',
          reason: 'Not yet.',
        }),
      ],
    }),
  );

  assert.deepEqual(
    entries.map(e => [e.text, e.detail, Boolean(e.problem)]),
    [
      ['Started in Build', undefined, false],
      ['A checked it', 'Add a test.', false],
      ["B couldn't finish its review", undefined, true],
      ['C stopped reviewing this stage, so it never answered', undefined, true],
      [
        "B answered about attempt 1 at Build after the card had moved on. It didn't count",
        'Too late.',
        false,
      ],
      ['The agent moved it on to Proof (attempt 2)', undefined, false],
      ['You sent it back to Build', 'Not yet.', false],
    ],
  );
});

test('the history says what each reviewer found, who was left out, and what was approved', () => {
  const at = {
    review: {
      phase: 'checked' as const,
      reviewers: [
        {botId: '1', name: 'A', status: 'checked', verdict: 'pass', at: 10},
        {
          botId: '2',
          name: 'B',
          status: 'checked',
          verdict: 'changes',
          feedback: 'Too long.',
          at: 11,
        },
        {
          botId: '3',
          name: 'C',
          status: 'skipped',
          problem: 'it was stopped.',
          at: 12,
        },
      ] satisfies FlowReviewer[],
    },
    handIn: 'Hi Ana.',
  };

  const entries = timelineOf(
    view({
      attempts: [attempt(at)],
      decisions: [
        decision({actor: {kind: 'person'}, requestId: 'r', reason: 'Good.'}),
      ],
    }),
  );

  assert.deepEqual(
    entries.slice(1).map(e => [e.text, e.detail]),
    [
      ['A checked it and found nothing to change', undefined],
      ['B asked for changes', 'Too long.'],
      ["You went on without C's review", 'it was stopped.'],
      ['You moved it on to Proof', 'Good.\nWhat you approved: Hi Ana.'],
    ],
  );
});

test('the history says which mod sent a task the user did not', () => {
  const v = view();
  const first = attempt({cause: 'created', endedAt: 9});
  const text = (item: FlowItemView['item']) =>
    timelineOf(view({item, attempts: [first]}))[0]!.text;

  assert.equal(
    text({...v.item, origin: {modId: 'intake', name: 'Issue intake'}}),
    'The mod Issue intake sent it to Build',
  );

  assert.equal(text(v.item), 'Started in Build');
});

test('a finished attempt that is also the current one is told once', () => {
  const v = view();
  v.item.attempt = attempt({endedAt: 50});
  v.attempts = [v.item.attempt];
  assert.deepEqual(
    timelineOf(v).map(e => e.text),
    ['Started in Build'],
  );
});

test('a path reads in order, with every time work went back', () => {
  const go = (from: string, to: string | null) => ({from, to}) as FlowDecision;

  assert.deepEqual(
    pathText({
      stages,
      item: {stageId: 'pr'},
      decisions: [
        go('build', 'pr'),
        go('pr', 'build'),
        go('build', 'proof'),
        go('proof', 'proof'),
        go('proof', 'pr'),
      ],
    }),
    [
      'Moved from Build to Prepare PR',
      'Sent back from Prepare PR to Build',
      'Moved from Build to Proof',
      'Stayed in Proof for more evidence',
      'Moved from Proof to Prepare PR',
      'Now in Prepare PR',
    ],
  );

  assert.deepEqual(
    pathText({stages, item: {stageId: 'pr'}, decisions: [go('pr', null)]})[0],
    'Finished after Prepare PR',
  );
});

test('the history tells what the user did themselves, and how they left it', () => {
  const entries = timelineOf(
    view({
      attempts: [attempt({yours: true, endedAt: 20})],
      decisions: [
        decision({
          actor: {kind: 'person'},
          outcome: 'go-on',
          to: 'build',
          override: true,
          reason: 'Add the tests.',
        }),
        decision({
          id: 'z',
          at: 60,
          actor: {kind: 'person'},
          to: null,
          override: true,
        }),
      ],
    }),
  );

  assert.deepEqual(
    entries.map(e => [e.text, e.detail]),
    [
      ['Started in Build', undefined],
      ['You worked on Build yourself', undefined],
      ['You handed it back for the agent to finish Build', 'Add the tests.'],
      ['You said it is all done', undefined],
    ],
  );
});

test('the history says how the checks went, and names the ones that failed', () => {
  const ran = (state: 'passed' | 'failed', round: number, ok: boolean) =>
    timelineOf(
      view({
        attempts: [
          attempt({
            checks: {
              state,
              round,
              at: 5,
              files: 'f',
              turn: 1,
              results: [
                {command: 'pnpm lint', ok: true, exitCode: 0, ms: 1},
                {command: 'pnpm test', ok, exitCode: ok ? 0 : 1, ms: 1},
              ],
            },
          }),
        ],
      }),
    ).find(e => e.key === 'a:checks');

  assert.deepEqual(ran('failed', 1, false), {
    key: 'a:checks',
    at: 5,
    problem: true,
    text: '1 of 2 checks failed',
    detail: 'pnpm test',
  });

  assert.deepEqual(ran('passed', 2, true), {
    key: 'a:checks',
    at: 5,
    text: 'The checks passed on try 2',
    detail: 'pnpm lint, pnpm test',
  });
});

test('a step says what it may use', () => {
  assert.equal(
    toolsText({
      apps: {
        helpdesk: {access: 'ask', only: ['save_draft']},
        crm: {access: 'read'},
        browser: {access: 'auto'},
      },
      files: 'read',
    }),
    'May use helpdesk (only save_draft, asks first); crm (reads only); the browser. Only reads files.',
  );

  assert.equal(toolsText({apps: {}}), 'May use no apps.');
});

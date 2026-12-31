import assert from 'node:assert/strict';
import {test} from 'node:test';

import {type GoalUpdate, MAX_GOAL} from '@n8n-werk/protocol';

import {
  goalProblem,
  parseGoal,
} from '../src/renderer/src/features/composer/parse-goal.ts';
import {
  goalChecks,
  goalLine,
  goalStatus,
  type GoalView,
} from '../src/renderer/src/features/goals/goal-text.ts';
import {
  groupItems,
  lastSentId,
} from '../src/renderer/src/features/transcript/group-items.ts';

const update = (u: Partial<GoalUpdate>): GoalUpdate => ({
  goalId: 'g',
  condition: 'Tests pass',
  change: 'not-met',
  turns: 1,
  tokens: 1_000,
  elapsedMs: 65_000,
  ...u,
});

test('/goal sets, clears and shows; other text is a message', () => {
  assert.deepEqual(parseGoal('/goal All tests\npass '), {
    kind: 'set',
    condition: 'All tests\npass',
  });

  assert.deepEqual(parseGoal('/GOAL clear'), {kind: 'clear'});
  assert.deepEqual(parseGoal('/goal'), {kind: 'show'});
  assert.deepEqual(parseGoal('/goal clear the cache'), {
    kind: 'set',
    condition: 'clear the cache',
  });

  assert.equal(parseGoal('/goals x'), null);
  assert.equal(parseGoal('set a /goal'), null);
});

test('a goal that would lose something stays in the box', () => {
  const set = {kind: 'set', condition: 'Tests pass'} as const;
  const idle = {running: false, attached: true};

  assert.equal(goalProblem(set, idle), null);
  assert.equal(goalProblem(set, {running: true, attached: false}), null);
  assert.match(
    goalProblem(set, {running: true, attached: true})!,
    /files or comments/,
  );

  assert.equal(
    goalProblem({kind: 'clear'}, {running: true, attached: true}),
    null,
  );

  assert.match(
    goalProblem({...set, condition: 'x'.repeat(MAX_GOAL + 1)}, idle)!,
    /at most 4000/,
  );
});

test('the bar says what the goal is doing', () => {
  const goal: GoalView = {
    id: 'g',
    condition: 'x',
    state: 'active',
    startedAt: 0,
    seenAt: 0,
    turns: 0,
    tokens: 0,
    idleTurns: 0,
    runBy: 'p',
    checking: false,
  };

  assert.match(goalStatus(goal, false), /Checked after each turn/);
  assert.match(goalStatus({...goal, checking: true}, false), /^Checking/);
  assert.match(goalStatus(goal, true), /your answer/);
  assert.equal(
    goalStatus({...goal, lastReason: 'Two fail.'}, false),
    'Not met yet: Two fail.',
  );

  assert.equal(
    goalStatus({...goal, state: 'paused', pausedBy: 'restart'}, false),
    'Paused because n8n Werk restarted',
  );

  assert.equal(
    goalStatus(
      {
        ...goal,
        state: 'paused',
        pausedBy: 'check-failed',
        lastReason: 'No key',
      },
      false,
    ),
    "Paused because the goal couldn't be checked: No key",
  );
});

test('a met goal says what it took', () => {
  assert.match(
    goalLine(update({change: 'met', turns: 3})).title,
    /^Goal met · 3 turns · 1m · .*tokens$/,
  );
});

test('what the user did with the goal stays out of the folded work', () => {
  const grouped = groupItems([
    {kind: 'user', id: 'u', text: 'go', threadId: 't', attachments: []},
    {kind: 'goal', id: 'g', update: update({change: 'set'})},
    {kind: 'assistant', id: 'a', text: 'Looking.'},
    {kind: 'assistant', id: 'b', text: 'Done.'},
    {kind: 'turn-end', id: 'e', durationMs: 1, stopped: false} as never,
  ]);

  assert.deepEqual(
    grouped.map(i => i.kind),
    ['user', 'goal', 'worked', 'assistant', 'fork-point'],
  );
});

test("a goal's own message doesn't take the reader back to the end", () => {
  const user = {
    kind: 'user' as const,
    text: 'x',
    threadId: 't',
    attachments: [],
  };

  const sent = {...user, id: 'mine'};
  const auto = {
    ...user,
    id: 'auto',
    intent: {kind: 'goal' as const, goalId: 'g'},
  };

  assert.equal(lastSentId([sent, auto]), 'mine');
  assert.equal(lastSentId([sent, auto, {...user, id: 'next'}]), 'next');
});

test("the bar lists only this goal's checks", () => {
  const items = [
    {kind: 'goal', update: update({change: 'set'})},
    {kind: 'goal', update: update({goalId: 'old'})},
    {kind: 'user'},
    {kind: 'goal', update: update({reason: 'Mine'})},
  ];

  assert.deepEqual(
    goalChecks(items, 'g').map(u => u.reason),
    ['Mine'],
  );
});

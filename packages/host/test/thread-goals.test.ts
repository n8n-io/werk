import assert from 'node:assert/strict';
import {test} from 'node:test';
import {setTimeout as wait} from 'node:timers/promises';

import type {GoalVerdict} from '@n8n-werk/core';
import type {
  CoreEvent,
  GoalUpdate,
  ThreadGoal,
  TurnStatus,
} from '@n8n-werk/protocol';

import {ThreadGoals} from '../src/threads/thread-goals.ts';

const T = 't';

/** A thread whose turns, checks and queue the test plays by hand. */
function setup(opts: {goal?: ThreadGoal; checkInMs?: number[]} = {}) {
  const s = {
    goal: opts.goal,
    busy: false,
    queued: false,
    interrupting: false,
    running: [] as string[],
    events: [] as CoreEvent[],
    sent: [] as string[],
    updates: [] as GoalUpdate[],
    work: [] as string[],
    checks: [] as {
      signal: AbortSignal;
      answer(verdict: GoalVerdict['verdict'], reason?: string): Promise<void>;
      fail(): Promise<void>;
    }[],
    sendFails: false,
    archived: false,
    held: false,
    /** Times the queue was asked to send the user's waiting message. */
    handedOver: 0,
    alive: [] as string[],
    now: 0,
  };

  const goals = new ThreadGoals({
    goal: () => s.goal,
    save: (_id, goal) => {
      s.goal = goal;
    },
    withGoal: () => (s.goal ? [T] : []),
    busy: () => s.busy,
    process: 'me',
    alive: async id => s.alive.includes(id),
    archived: () => s.archived,
    held: () => s.held,
    sendQueued: () => {
      s.handedOver++;
    },
    handoverMs: 20,
    queued: () => s.queued,
    interrupting: () => s.interrupting,
    running: () => s.running,
    events: () => s.events,
    check: (_id, _goal, _running, signal) =>
      new Promise((resolve, reject) => {
        s.checks.push({
          signal,
          answer: (verdict, reason = 'Because.') => {
            resolve({verdict, reason});

            return wait(5);
          },
          fail: () => {
            reject(new Error('Overloaded'));

            return wait(5);
          },
        });
      }),
    send: async (_id, _goalId, text, canStart) => {
      if (s.sendFails) throw new Error('No key');
      if (!canStart()) throw new Error('Not ready');
      s.sent.push(text);
    },
    record: async (_id, update) => {
      s.updates.push(update);
    },
    hold: () => s.work.push('hold'),
    release: () => s.work.push('release'),
    drop: () => s.work.push('drop'),
    forget: () => s.work.push('forget'),
    changed: () => {},
    now: () => s.now,
    checkInMs: opts.checkInMs,
  });

  const event = (e: object) => {
    s.events.push(e as CoreEvent);
    goals.onThreadEvent(T, e as CoreEvent);
  };

  const start = () => {
    s.busy = true;
    event({type: 'turn.started', text: 'go'});
  };

  const end = async (status: TurnStatus = 'completed', error?: string) => {
    event({
      type: 'turn.finished',
      status,
      error,
      usage: {inputTokens: 90, outputTokens: 10},
    });

    s.busy = false;
    await wait(5);
  };

  const turn = async (o: {status?: TurnStatus; tool?: boolean} = {}) => {
    start();
    if (o.tool !== false) event({type: 'tool.started'});
    await end(o.status);
  };

  goals.start();

  return {
    s,
    goals,
    event,
    start,
    end,
    turn,
    last: () => s.checks.at(-1)!,
    changes: () => s.updates.map(u => u.change),
  };
}

test('it carries on with the reason until the goal is met, then says the work is over', async () => {
  const g = setup();
  g.goals.set(T, 'All tests pass');
  await g.turn();
  assert.equal(g.goals.checking(T), true);
  await g.last().answer('not-met', 'Two tests fail.');

  assert.equal(g.s.sent.length, 1);
  assert.match(g.s.sent[0]!, /not a message from the user/);
  assert.match(g.s.sent[0]!, /Two tests fail\./);
  assert.match(g.s.sent[0]!, /All tests pass/);
  assert.equal(g.s.work.includes('release'), false);

  await g.turn();
  await g.last().answer('met', '214 passed.');
  assert.equal(g.s.goal, undefined);
  assert.equal(g.s.sent.length, 1);
  assert.deepEqual(g.s.work, ['hold', 'release']);
  assert.deepEqual(g.changes(), ['set', 'not-met', 'met']);
  assert.equal(g.s.updates.at(-1)?.turns, 2);
  assert.equal(g.s.updates.at(-1)?.tokens, 200);
});

test('an impossible goal ends', async () => {
  const g = setup();
  g.goals.set(T, 'x');
  await g.turn();
  await g.last().answer('impossible');

  assert.equal(g.s.goal, undefined);
  assert.equal(g.s.sent.length, 0);
});

for (const [status, by] of [
  ['cancelled', 'user'],
  ['failed', 'error'],
  ['step-limit', 'step-limit'],
  ['context-full', 'context-full'],
] as const)
  test(`a turn that ended ${status} pauses the goal`, async () => {
    const g = setup();
    g.goals.set(T, 'x');
    await g.turn({status});

    assert.equal(g.s.goal?.pausedBy, by);
    assert.equal(g.s.checks.length, 0);
    // The user knows they stopped it; anything else is news.
    assert.equal(g.s.work.at(-1), by === 'user' ? 'drop' : 'release');
  });

test('a turn stopped to send the next message does not pause the goal', async () => {
  const g = setup();
  g.goals.set(T, 'x');
  g.start();
  g.s.interrupting = g.s.queued = true;
  await g.end('cancelled');

  assert.equal(g.s.goal?.state, 'active');
  assert.equal(g.s.checks.length, 0);
});

test('a failed turn pauses the goal even when a message waits', async () => {
  const g = setup();
  g.goals.set(T, 'x');
  g.s.queued = true;
  await g.turn({status: 'failed'});

  assert.equal(g.s.goal?.pausedBy, 'error');
});

test('a queued message runs first, and the goal is checked after it', async () => {
  const g = setup();
  g.goals.set(T, 'x');
  g.s.queued = true;
  await g.turn();
  assert.equal(g.s.checks.length, 0);

  g.s.queued = false;
  await g.turn();
  assert.equal(g.s.checks.length, 1);
});

test('a turn that starts during a check drops the check', async () => {
  const g = setup();
  g.goals.set(T, 'x');
  await g.turn();
  const old = g.last();
  g.start();
  assert.equal(old.signal.aborted, true);
  await old.answer('met');

  assert.equal(g.s.goal?.state, 'active');
  await g.end();
  assert.equal(g.s.checks.length, 2);
});

for (const [name, act] of [
  ['pausing', (g: ThreadGoals) => g.pause(T, 'user')],
  ['clearing', (g: ThreadGoals) => g.clear(T)],
  ['replacing', (g: ThreadGoals) => g.set(T, 'other')],
] as const)
  test(`${name} the goal during a check drops its verdict`, async () => {
    const g = setup();
    g.goals.set(T, 'x');
    await g.turn();
    act(g.goals);
    const goal = g.s.goal;
    await g.last().answer('not-met');

    assert.equal(g.s.sent.length, 0);
    assert.equal(g.s.goal, goal);
  });

test('three turns in a row without a tool pause the goal', async () => {
  const g = setup();
  g.goals.set(T, 'x');

  for (let i = 0; i < 3; i++) {
    await g.turn({tool: false});
    await g.last().answer('not-met');
  }

  assert.equal(g.s.goal?.pausedBy, 'no-progress');
  assert.equal(g.s.sent.length, 2);
});

test('a check that fails twice pauses the goal, and never counts as met', async () => {
  const g = setup();
  g.goals.set(T, 'x');
  await g.turn();
  await g.last().fail();
  assert.equal(g.s.checks.length, 2);
  assert.equal(g.s.goal?.state, 'active');
  await g.last().fail();

  assert.equal(g.s.goal?.pausedBy, 'check-failed');
  assert.equal(g.s.goal?.lastReason, 'Overloaded');
});

test('a turn that cannot start pauses the goal', async () => {
  const g = setup();
  g.goals.set(T, 'x');
  await g.turn();
  g.s.sendFails = true;
  await g.last().answer('not-met');

  assert.equal(g.s.goal?.pausedBy, 'error');
  assert.equal(g.s.goal?.lastReason, 'No key');
});

/** As it was saved by the process that ran it. */
const LEFT: ThreadGoal = {
  id: 'g',
  condition: 'x',
  state: 'waiting',
  startedAt: 0,
  seenAt: 1_000,
  turns: 4,
  tokens: 10,
  idleTurns: 2,
  runBy: 'other',
};

test('resuming sends a waiting message first, and checks after its turn', async () => {
  const g = setup();
  g.goals.set(T, 'x');
  g.s.queued = true;
  await g.turn({status: 'cancelled'});
  g.goals.resume(T);
  assert.equal(g.s.handedOver, 1);
  assert.equal(g.s.checks.length, 0);

  g.s.queued = false;
  await g.turn();
  await wait(30);
  assert.equal(g.s.checks.length, 1);
});

test('a waiting message that cannot be sent pauses the goal instead of leaving it stuck', async () => {
  const g = setup();
  g.goals.set(T, 'x');
  g.s.queued = true;
  await g.turn();
  await wait(40);

  assert.equal(g.s.goal?.state, 'paused');
  assert.equal(g.s.goal?.pausedBy, 'error');
});

for (const queued of [true, false])
  test(`a git change is waited for, ${queued ? 'with' : 'without'} a message waiting too`, async () => {
    const g = setup();
    g.goals.set(T, 'x');
    await g.turn();
    g.s.held = true;
    g.s.queued = queued;
    await g.last().answer('not-met');
    await wait(150);
    assert.equal(g.s.goal?.state, 'active');
    assert.equal(g.s.sent.length, 0);
    assert.equal(g.s.handedOver, 0);

    g.s.queued = g.s.held = false;
    await wait(150);
    assert.equal(g.s.sent.length, 1);
  });

test('a thread that is only tidying up is tried again', async () => {
  const g = setup();
  g.goals.set(T, 'x');
  await g.turn();
  // Busy without a turn, so no end of a turn will follow.
  g.s.busy = true;
  await g.last().answer('not-met');
  assert.equal(g.s.sent.length, 0);
  g.s.busy = false;
  await wait(150);
  assert.equal(g.s.sent.length, 1);
});

test('a stop pauses the goal however late it comes', async () => {
  // The turn was already ending, and still ends as completed.
  const late = setup();
  late.goals.set(T, 'x');
  late.start();
  late.goals.stopped(T);
  await late.end('completed');
  assert.equal(late.s.goal?.pausedBy, 'user');
  assert.equal(late.s.checks.length, 0);

  // The turn is over, and the check or the next message is on its way.
  const between = setup();
  between.goals.set(T, 'x');
  await between.turn();
  between.goals.stopped(T);
  assert.equal(between.s.goal?.pausedBy, 'user');
  await between.last().answer('not-met');
  assert.equal(between.s.sent.length, 0);

  // Before the first turn has started.
  const early = setup();
  early.goals.set(T, 'x');
  early.goals.stopped(T);
  await early.turn();
  assert.equal(early.s.goal?.pausedBy, 'user');
});

test('an archived thread is not brought back by its goal', async () => {
  const g = setup();
  g.goals.set(T, 'x');
  await g.turn();
  g.s.archived = true;
  await g.last().answer('not-met');

  assert.equal(g.s.goal, undefined);
  assert.equal(g.s.sent.length, 0);
  assert.equal(g.s.work.at(-1), 'forget');
});

test('pausing during a check tells about the turn that ended; a stopped turn has nothing to tell', async () => {
  const g = setup();
  g.goals.set(T, 'x');
  await g.turn();
  g.goals.pause(T, 'user');
  assert.equal(g.s.work.at(-1), 'release');

  g.goals.resume(T);
  await g.last().answer('not-met');
  await g.turn({status: 'cancelled'});
  assert.equal(g.s.work.at(-1), 'drop');
});

test('a goal another process still runs is left alone until that process is gone', async () => {
  const g = setup({goal: LEFT});
  g.s.alive = ['other'];
  await g.goals.pauseLeft();
  assert.equal(g.s.goal, LEFT);
  await g.turn();
  assert.equal(g.s.goal, LEFT);
  assert.equal(g.s.checks.length, 0);

  g.s.alive = [];
  await g.goals.pauseLeft();
  assert.equal(g.s.goal?.pausedBy, 'restart');
});

test('after a restart the goal is paused, and resuming checks it first without the time away', async () => {
  const g = setup({goal: LEFT});
  await g.goals.pauseLeft();

  assert.equal(g.s.goal?.pausedBy, 'restart');
  assert.equal(g.s.checks.length, 0);

  g.s.now = 5_000;
  g.goals.resume(T);
  assert.equal(g.s.goal?.state, 'active');
  // One second was worked before the app closed.
  assert.equal(g.s.goal?.startedAt, 4_000);
  assert.equal(g.s.goal?.turns, 4);
  assert.equal(g.s.goal?.idleTurns, 0);
  await g.last().answer('not-met');
  assert.equal(g.s.sent.length, 1);
});

test('continuing a stopped turn goes on with its goal, checked once that turn ends', async () => {
  const g = setup();
  g.goals.set(T, 'x');
  await g.turn({status: 'cancelled'});
  g.s.busy = true;
  g.event({type: 'turn.started', text: '', intent: {kind: 'resume'}});
  assert.equal(g.s.goal?.state, 'active');
  assert.equal(g.s.checks.length, 0);
  await g.end();
  assert.equal(g.s.checks.length, 1);
});

test('a waiting goal carries on when its command ends', async () => {
  const g = setup();
  g.goals.set(T, 'x');
  g.s.running = ['pnpm build'];
  await g.turn();
  await g.last().answer('waiting');
  assert.equal(g.s.goal?.state, 'waiting');
  assert.equal(g.s.sent.length, 0);

  g.event({type: 'job.updated', state: 'exited'});
  g.event({type: 'job.updated', state: 'exited'});
  await wait(5);
  assert.equal(g.s.sent.length, 1);
  g.start();
  assert.equal(g.s.goal?.state, 'active');
});

test('a command that ended during the check is not waited for', async () => {
  const g = setup();
  g.goals.set(T, 'x');
  g.s.running = ['pnpm build'];
  await g.turn();
  g.s.running = [];
  await g.last().answer('waiting');

  assert.equal(g.s.goal?.state, 'active');
  assert.equal(g.s.sent.length, 1);
});

test('a command that never ends is looked in on, then the goal pauses', async () => {
  const g = setup({checkInMs: [1, 1]});
  g.goals.set(T, 'x');
  g.s.running = ['pnpm dev'];

  for (let i = 0; i < 3; i++) {
    await g.turn();
    await g.last().answer('waiting');
    await wait(10);
  }

  assert.equal(g.s.sent.length, 2);
  assert.equal(g.s.goal?.pausedBy, 'no-progress');
});

test('pausing while a turn runs leaves telling to that turn', async () => {
  const g = setup();
  g.goals.set(T, 'x');
  g.start();
  g.goals.clear(T);
  assert.equal(g.s.work.at(-1), 'drop');
  await g.end();
  assert.equal(g.s.checks.length, 0);
});

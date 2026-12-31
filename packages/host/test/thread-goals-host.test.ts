import assert from 'node:assert/strict';
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join} from 'node:path';
import {test, type TestContext} from 'node:test';
import {setTimeout as wait} from 'node:timers/promises';

import type {GoalVerdict} from '@n8n-werk/core';
import type {CoreEvent, GoalUpdate} from '@n8n-werk/protocol';
import {RESUME_MESSAGE} from '@n8n-werk/protocol/constants';
import {LocalSandbox} from '@n8n-werk/sandbox';
import {MockLanguageModelV4} from 'ai/test';

import {taskAsker} from '../src/bots/bot-handoff.ts';
import {createHost, type Host} from '../src/index.ts';
import type {MessageQueueDeps} from '../src/threads/message-queue.ts';
import type {ThreadGoalDeps} from '../src/threads/thread-goals.ts';
import {testEnv} from './host-env.ts';

async function until(check: () => boolean) {
  const deadline = Date.now() + 7000;

  while (!check()) {
    assert.ok(Date.now() < deadline, 'Timed out: ' + check);
    await wait(15);
  }
}

/** A real host with a project. The agent only says "Done", and the goal's checks answer with `verdicts` in order. */
async function setup(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'goals-'));
  const repo = join(dir, 'repo');
  mkdirSync(repo);
  const verdicts: GoalVerdict[] = [];
  const gate = {hold: false};

  const model = new MockLanguageModelV4({
    doStream: async ({abortSignal}) => ({
      stream: new ReadableStream({
        async start(c) {
          c.enqueue({type: 'text-start', id: 't'});
          c.enqueue({type: 'text-delta', id: 't', delta: 'Done'});
          while (gate.hold && !abortSignal?.aborted) await wait(5);
          if (abortSignal?.aborted) return c.error(abortSignal.reason);
          c.enqueue({type: 'text-end', id: 't'});
          c.enqueue({
            type: 'finish',
            usage: {
              inputTokens: {total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0},
              outputTokens: {total: 1, text: 1, reasoning: 0},
            },
            finishReason: {unified: 'stop', raw: 'test'},
          });

          c.close();
        },
      }),
    }),
  });

  let host!: Host;
  const hooks: string[] = [];

  const open = () =>
    createHost({
      env: testEnv(join(dir, 'data')),
      loadCatalog: false,
      picksUpThreads: true,
    });

  const boot = async () => {
    host = await open();

    const ctx = host.context;
    ctx.runtime = () =>
      ({
        model,
        sandbox: new LocalSandbox({root: repo, isolation: 'none'}),
        inputs: {image: true, pdf: false},
        label: 'fake',
      }) as never;

    ctx.scripts.runHooksForTrigger = async (_place, trigger) => {
      if (trigger === 'agent:finished') hooks.push(trigger);

      return undefined as never;
    };

    const {deps} = ctx.goals as unknown as {deps: ThreadGoalDeps};

    deps.check = async () => {
      const verdict = verdicts.shift();
      assert.ok(verdict, 'An unexpected check');

      return verdict;
    };
  };

  await boot();
  t.after(async () => {
    await host.dispose();
    rmSync(dir, {recursive: true, force: true});
  });

  const project = host.context.store.createWorkspace({
    name: 'repo',
    sources: [{kind: 'folder', path: repo}],
  });

  host.handlers.newThread(project.id, null);

  const send = async (text: string) => {
    await host.handlers.sendMessage({
      text,
      attachments: [],
      typed: true,
      goal: text,
    });

    return host.context.store.activeThreadId!;
  };

  /** Makes the next check wait for its answer. */
  const holdChecks = () => {
    const {deps} = host.context.goals as unknown as {deps: ThreadGoalDeps};
    const {check} = deps;
    let answer!: (verdict: GoalVerdict) => void;

    deps.check = () => {
      deps.check = check;

      return new Promise(resolve => (answer = resolve));
    };

    return {answer: (verdict: GoalVerdict) => answer(verdict)};
  };

  return {
    model,
    holdChecks,
    another: open,
    /** Sets a goal in a new thread and stops its first turn. */
    sendAndPause: async (text: string) => {
      gate.hold = true;
      const id = await send(text);
      await until(() => model.doStreamCalls.length === 1);
      host.context.stop(id);
      await until(
        () => host.context.store.thread(id)?.goal?.state === 'paused',
      );

      gate.hold = false;

      return id;
    },
    verdicts,
    gate,
    hooks,
    send,
    host: () => host,
    goal: (id: string) => host.context.store.thread(id)?.goal,
    events: (id: string) => host.context.threads.peekEvents(id),
    data: join(dir, 'data'),
    restart: async (whileClosed?: () => void) => {
      await host.dispose();
      whileClosed?.();
      await boot();
    },
  };
}

test('a goal set in a new thread runs until it is met, tells once, and its history is saved', async t => {
  const s = await setup(t);
  s.verdicts.push(
    {verdict: 'not-met', reason: 'Nothing ran.'},
    {verdict: 'met', reason: '3 passed.'},
  );

  const id = await s.send('All tests pass');
  await until(() => !s.goal(id));
  await wait(50);
  assert.equal(s.hooks.length, 1);

  await s.restart();
  const events = await s.events(id);
  const turns = events.filter(e => e.type === 'turn.started');
  assert.equal(turns.length, 2);
  // The user's words, then the check's, which mustn't pass for theirs.
  assert.equal(turns[0]?.typed, true);
  assert.equal(turns[0]?.text, 'All tests pass');
  assert.equal(turns[1]?.typed, undefined);
  assert.equal(turns[1]?.intent?.kind, 'goal');
  assert.deepEqual(
    events.flatMap(e => (e.type === 'goal.updated' ? [e.change] : [])),
    ['set', 'not-met', 'met'],
  );

  const seqs = events.map(e => e.seq);
  assert.deepEqual(
    seqs,
    [...new Set(seqs)].sort((a, b) => a - b),
  );
});

test('stopping the turn pauses the goal, and resuming goes on', async t => {
  const s = await setup(t);
  s.gate.hold = true;
  const id = await s.send('x');
  await until(() => s.model.doStreamCalls.length === 1);

  s.host().context.stop(id);
  await until(() => s.goal(id)?.state === 'paused');
  assert.equal(s.goal(id)?.pausedBy, 'user');
  assert.equal(s.hooks.length, 0);

  s.gate.hold = false;
  s.verdicts.push(
    {verdict: 'not-met', reason: 'No.'},
    {verdict: 'met', reason: 'Yes.'},
  );

  await s.host().handlers.resumeGoal(id);
  await until(() => !s.goal(id));
  assert.equal(s.verdicts.length, 0);
});

test('a goal comes back paused after a restart, and archiving its thread clears it', async t => {
  const s = await setup(t);
  s.verdicts.push({verdict: 'not-met', reason: 'No.'});
  const id = await s.send('x');
  await until(() => s.verdicts.length === 0);
  s.gate.hold = true;
  await s.restart();

  assert.equal(s.goal(id)?.state, 'paused');
  assert.equal(s.goal(id)?.pausedBy, 'restart');
  s.gate.hold = false;
  await wait(300);
  // A turn cut off by the restart is finished, but nothing goes on after it.
  assert.equal(s.goal(id)?.state, 'paused');

  s.host().handlers.archiveThreads([id], true);
  assert.equal(s.goal(id), undefined);
});

const changes = (events: readonly CoreEvent[]) =>
  events.flatMap(e => (e.type === 'goal.updated' ? [e.change] : []));

/** Waits until the transcript says so: it's saved a moment after the goal itself. */
async function noted(
  s: {events: (id: string) => Promise<readonly CoreEvent[]>},
  id: string,
  change: GoalUpdate['change'],
) {
  const deadline = Date.now() + 7000;

  for (;;) {
    const events = await s.events(id);
    if (changes(events).includes(change)) return events;
    assert.ok(Date.now() < deadline, `No note: ${change}`);
    await wait(15);
  }
}

test('resuming with a message still queued sends it, then goes on to the end', async t => {
  const s = await setup(t);
  s.gate.hold = true;
  const id = await s.send('x');
  await until(() => s.model.doStreamCalls.length === 1);
  await s.host().handlers.queueMessage({
    text: 'And the docs',
    attachments: [],
    mode: 'queue',
  });

  s.host().context.stop(id);
  await until(() => s.goal(id)?.state === 'paused');
  assert.equal(s.host().context.queue.list(id).length, 1);

  s.gate.hold = false;
  s.verdicts.push({verdict: 'met', reason: 'Yes.'});
  await s.host().handlers.resumeGoal(id);
  await until(() => !s.goal(id));
  assert.equal(s.host().context.queue.list(id).length, 0);
  assert.ok(
    (await s.events(id)).some(
      e => e.type === 'turn.started' && e.text === 'And the docs',
    ),
  );
});

test('a stop in the moment a turn ends keeps the goal from starting another', async t => {
  for (const delay of [0, 1, 5]) {
    const s = await setup(t);
    s.verdicts.push({verdict: 'not-met', reason: 'No.'});
    const ctx = s.host().context;
    let stops = 0;
    ctx.events.subscribe((channel, event) => {
      const e = event as CoreEvent;
      if (channel !== 'event' || e.type !== 'turn.finished' || stops++) return;
      const stop = () => ctx.stop(e.sessionId);
      if (delay) setTimeout(stop, delay);
      else stop();
    });

    const id = await s.send('x');
    await until(() => s.goal(id)?.state === 'paused');
    await wait(100);
    assert.equal(s.goal(id)?.pausedBy, 'user');
    assert.equal(s.model.doStreamCalls.length, 1, `stopped after ${delay} ms`);

    s.verdicts.length = 0;
    s.verdicts.push({verdict: 'met', reason: 'Yes.'});
    await s.host().handlers.resumeGoal(id);
    await until(() => !s.goal(id));
  }
});

test('archiving a thread any way ends its goal, also during a check', async t => {
  const s = await setup(t);
  const checking = s.holdChecks();
  const id = await s.send('x');
  await until(() => s.host().context.goals.checking(id));
  // As removing a worktree with its threads does.
  s.host().context.store.updateThread(id, {archivedAt: Date.now()});
  assert.equal(s.goal(id), undefined);
  checking.answer({verdict: 'not-met', reason: 'No.'});
  await wait(100);

  assert.ok(s.host().context.store.thread(id)?.archivedAt);
  assert.equal(s.model.doStreamCalls.length, 1);
});

test('continuing a turn the restart cut off goes on with its goal, and its history is whole', async t => {
  const s = await setup(t);
  s.gate.hold = true;
  const id = await s.send('x');
  await until(() => s.model.doStreamCalls.length === 1);
  await s.restart();
  assert.equal(s.goal(id)?.pausedBy, 'restart');
  await until(() => !!s.host().context.store.thread(id)?.interrupted);

  s.gate.hold = false;
  s.verdicts.push({verdict: 'met', reason: 'Yes.'});
  await s.host().handlers.messageThread(id, {
    text: RESUME_MESSAGE,
    attachments: [],
    intent: {kind: 'resume'},
  });

  await until(() => !s.goal(id));
  await wait(50);
  await s.restart();
  const saved = await s.events(id);
  assert.deepEqual(changes(saved), ['set', 'paused', 'resumed', 'met']);
  const seqs = saved.map(e => e.seq);
  assert.equal(new Set(seqs).size, seqs.length);
});

test('pausing during a check and resuming still tells that the work ended', async t => {
  const s = await setup(t);
  s.holdChecks();
  const id = await s.send('x');
  await until(() => s.host().context.goals.checking(id));
  s.host().handlers.pauseGoal(id);
  assert.equal(s.hooks.length, 1);

  const second = s.holdChecks();
  await s.host().handlers.resumeGoal(id);
  await until(() => s.host().context.goals.checking(id));
  second.answer({verdict: 'met', reason: 'Yes.'});
  await until(() => !s.goal(id));
  // Nothing ran since it was told.
  assert.equal(s.hooks.length, 1);
});

test('a bot gets its answer once, from the turn that did its task, while the goal carries on', async t => {
  const s = await setup(t);
  const id = await s.sendAndPause('x');
  const ctx = s.host().context;
  let answers = 0;
  const {onTurnFinished} = ctx.bots;

  ctx.bots.onTurnFinished = async threadId => {
    const events = ctx.threads.cachedEvents(threadId);
    if (taskAsker(events) === 'mira') answers++;

    return onTurnFinished.call(ctx.bots, threadId);
  };

  s.holdChecks();
  await s.host().handlers.resumeGoal(id);
  await until(() => ctx.goals.checking(id));
  s.verdicts.push(
    {verdict: 'not-met', reason: 'No.'},
    {verdict: 'met', reason: 'Yes.'},
  );

  ctx.queue.add(id, {
    text: 'Look at this',
    attachments: [],
    intent: {kind: 'task', fromId: 'mira', fromName: 'Mira'},
  });

  await until(() => !s.goal(id));
  await wait(50);
  assert.equal(answers, 1);
});

test('a second host on the same data leaves a running goal alone', async t => {
  const s = await setup(t);
  const check = s.holdChecks();
  const id = await s.send('x');
  await until(() => s.host().context.goals.checking(id));

  const second = await s.another();
  await wait(100);
  assert.equal(second.context.store.thread(id)?.goal?.state, 'active');
  await second.dispose();
  assert.equal(s.goal(id)?.state, 'active');
  check.answer({verdict: 'met', reason: 'Yes.'});
  await until(() => !s.goal(id));
});

/** A goal whose next turn waits for a git change in its place. */
async function heldGoal(t: TestContext) {
  const s = await setup(t);
  const check = s.holdChecks();
  const id = await s.send('x');
  await until(() => s.host().context.goals.checking(id));
  const {gitQueue} = s.host().context;
  const git = {held: true};
  gitQueue.holds = () => git.held;
  check.answer({verdict: 'not-met', reason: 'No.'});
  await wait(150);
  assert.equal(s.model.doStreamCalls.length, 1);

  return {...s, id, git};
}

test('a goal waiting for a git change does not start by itself after a restart', async t => {
  const s = await heldGoal(t);
  assert.equal(s.host().context.queue.list(s.id).length, 0);
  await s.restart();
  await wait(300);
  assert.equal(s.goal(s.id)?.pausedBy, 'restart');
  assert.equal(s.model.doStreamCalls.length, 1);
});

test('a message sent while a git change runs goes before the goal', async t => {
  const s = await heldGoal(t);
  await s.host().handlers.queueMessage({
    text: 'And the docs',
    attachments: [],
    mode: 'queue',
  });

  s.verdicts.push(
    {verdict: 'not-met', reason: 'No.'},
    {verdict: 'met', reason: 'Yes.'},
  );

  s.git.held = false;
  await until(() => !s.goal(s.id));
  assert.deepEqual(
    (await s.events(s.id)).flatMap(e =>
      e.type === 'turn.started' ? [e.intent?.kind ?? e.text] : [],
    ),
    ['x', 'And the docs', 'goal'],
  );
});

test('a goal that cannot start once the git change is done pauses', async t => {
  const s = await heldGoal(t);
  const ctx = s.host().context;

  ctx.startTurn = async () => {
    throw new Error('No key');
  };

  s.git.held = false;
  await until(() => s.goal(s.id)?.state === 'paused');
  assert.equal(s.goal(s.id)?.lastReason, 'No key');
});

test('resuming the goal goes on with the turn a restart cut off, and leaves its trace', async t => {
  const s = await setup(t);
  s.gate.hold = true;
  const id = await s.send('x');
  await until(() => s.model.doStreamCalls.length === 1);
  await s.restart();
  await until(() => !!s.host().context.store.thread(id)?.interrupted);

  s.gate.hold = false;
  s.verdicts.push({verdict: 'met', reason: 'Yes.'});
  await s.host().handlers.resumeGoal(id);
  await until(() => !s.goal(id));
  await wait(50);
  await s.restart();
  const saved = await s.events(id);
  assert.deepEqual(changes(saved), ['set', 'paused', 'resumed', 'met']);
  assert.equal(saved.filter(e => e.type === 'turn.started').length, 1);
  assert.equal(
    saved.findLast(e => e.type === 'turn.finished')?.type,
    'turn.finished',
  );
});

/** A goal set while a git change runs, so its first message waits in the queue. */
async function heldFirst(t: TestContext) {
  const s = await setup(t);
  const ctx = s.host().context;
  const {deps} = ctx.goals as unknown as {deps: ThreadGoalDeps};
  deps.handoverMs = 30;
  const git = {held: true};
  ctx.gitQueue.holds = () => git.held;
  const id = await s.send('x');
  await wait(150);
  assert.equal(s.goal(id)?.state, 'active');
  assert.equal(ctx.queue.list(id).length, 1);

  return {...s, id, git, ctx};
}

test('a goal whose first message waits for a git change starts after it', async t => {
  const s = await heldFirst(t);
  s.verdicts.push({verdict: 'met', reason: 'Yes.'});
  s.git.held = false;
  s.ctx.queue.resume(s.id);
  await until(() => !s.goal(s.id));
  assert.deepEqual(changes(await noted(s, s.id, 'met')), ['set', 'met']);
});

test('a goal whose first message is taken out of the queue pauses', async t => {
  const s = await heldFirst(t);
  s.ctx.queue.remove(s.id, s.ctx.queue.list(s.id)[0]!.id);
  await until(() => s.goal(s.id)?.state === 'paused');
  assert.equal(s.goal(s.id)?.pausedBy, 'user');
  // At once: closing the app waits for what the transcript is still to say.
  await s.restart();
  assert.deepEqual(changes(await s.events(s.id)), ['set', 'paused']);
});

test('a goal is not paused while its first message is slow to go out', async t => {
  const s = await heldFirst(t);
  const {deps} = s.ctx.queue as unknown as {deps: MessageQueueDeps};
  const {start} = deps;

  deps.start = async (...args) => {
    await wait(300);
    await start(...args);
  };

  s.verdicts.push({verdict: 'met', reason: 'Yes.'});
  s.git.held = false;
  s.ctx.queue.resume(s.id);
  await until(() => !s.goal(s.id));
  assert.deepEqual(changes(await noted(s, s.id, 'met')), ['set', 'met']);
});

test('a goal whose first message cannot start pauses', async t => {
  const s = await heldFirst(t);

  s.ctx.startTurn = async () => {
    throw new Error('No key');
  };

  s.git.held = false;
  s.ctx.queue.resume(s.id);
  await until(() => s.goal(s.id)?.state === 'paused');
  assert.equal(s.goal(s.id)?.pausedBy, 'error');
  assert.equal(s.ctx.queue.list(s.id).length, 1);
  assert.deepEqual(changes(await noted(s, s.id, 'paused')), ['set', 'paused']);
});

test('resuming while a queued message is slow to go out goes on with the goal after it', async t => {
  const s = await setup(t);
  s.gate.hold = true;
  const id = await s.send('x');
  await until(() => s.model.doStreamCalls.length === 1);
  await s.restart();
  await until(() => !!s.host().context.store.thread(id)?.interrupted);
  s.gate.hold = false;
  const ctx = s.host().context;
  const git = {held: true};
  ctx.gitQueue.holds = () => git.held;
  ctx.queue.add(id, {text: 'And the docs', attachments: []});

  const {deps} = ctx.queue as unknown as {deps: MessageQueueDeps};
  const {start} = deps;

  deps.start = async (...args) => {
    await wait(300);
    await start(...args);
  };

  s.verdicts.push({verdict: 'met', reason: 'Yes.'});
  git.held = false;
  ctx.queue.resume(id);
  assert.ok(ctx.queue.sending(id));
  await s.host().handlers.resumeGoal(id);
  await until(() => !s.goal(id));
  assert.deepEqual(
    (await s.events(id)).flatMap(e =>
      e.type === 'turn.started' ? [e.text] : [],
    ),
    ['x', 'And the docs'],
  );
});

test('a goal note keeps what is saved with the thread at the same moment', async t => {
  const s = await setup(t);
  const id = await s.sendAndPause('x');
  const {threads} = s.host().context;
  const inner = threads as unknown as {
    deps: {store: {threadVersion: (id: string) => Promise<unknown>}};
    current: (...args: unknown[]) => Promise<boolean>;
    live: Map<string, {writing: boolean}>;
    runs: {owner: (id: string) => unknown};
  };

  await noted(s, id, 'paused');
  // The stopped turn is let go of a moment after it ends.
  await until(() => !inner.live.get(id)?.writing && !inner.runs.owner(id));

  const {store} = inner.deps;
  const {threadVersion} = store;
  const {current} = inner;
  const note = (reason: string) => ({
    goalId: 'g',
    condition: 'x',
    change: 'not-met' as const,
    reason,
    turns: 1,
    tokens: 0,
    elapsedMs: 0,
  });

  let third: Promise<void> | undefined;

  // While the first note compares, another one is saved and a third is on its way.
  inner.current = (...args) => {
    inner.current = current;

    store.threadVersion = async threadId => {
      store.threadVersion = threadVersion;
      await threads.recordGoal(id, note('second'));
      const version = await threadVersion.call(store, threadId);
      third = threads.recordGoal(id, note('third'));

      return version;
    };

    return current.apply(threads, args);
  };

  await threads.recordGoal(id, note('first'));
  assert.ok(third);
  await third;
  await s.restart();
  assert.deepEqual(
    (await s.events(id))
      .flatMap(e => (e.type === 'goal.updated' ? [e.reason] : []))
      .filter(reason => reason !== undefined)
      .sort(),
    ['first', 'second', 'third'],
  );
});

test('a goal adds nothing to a damaged history until it is repaired', async t => {
  const s = await setup(t);
  const id = await s.sendAndPause('x');
  let log = '';

  const step = {
    entries: [
      {
        kind: 'message',
        messageId: 'bad',
        checkpoint: {
          at: 99,
          messages: [{role: 'user', content: 'bad'}],
          pending: [],
        },
        events: [],
      },
    ],
    kept: {
      run: {state: 'idle', nextSeq: 99, foldedSeq: 1, inbox: [], seq: 1},
      log: [],
      rev: 99,
      gen: 1,
    },
  };

  await s.restart(() => {
    const saved = readdirSync(s.data, {recursive: true, encoding: 'utf8'}).find(
      file => file.endsWith(`${id}.json`),
    );

    assert.ok(saved);
    const runs = join(s.data, dirname(saved), 'runs');
    mkdirSync(runs, {recursive: true});
    log = join(runs, `${id}.log.jsonl`);
    writeFileSync(log, JSON.stringify(step) + '\n');
  });

  const before = readFileSync(log, 'utf8');
  const {handlers, context: ctx} = s.host();
  await assert.rejects(
    async () => handlers.resumeGoal(id),
    /incomplete history/,
  );

  assert.equal(s.goal(id)?.state, 'paused');
  const {deps} = ctx.threads as unknown as {
    deps: {onEvent: (event: CoreEvent) => void};
  };

  const {onEvent} = deps;
  const shown: CoreEvent[] = [];

  deps.onEvent = event => {
    shown.push(event);
    onEvent(event);
  };

  await ctx.threads.recordGoal(id, {
    goalId: 'g',
    condition: 'x',
    change: 'cleared',
    turns: 1,
    tokens: 0,
    elapsedMs: 0,
  });

  assert.equal(readFileSync(log, 'utf8'), before);
  // Nor is it shown, only to be gone the next time.
  assert.deepEqual(changes(shown), []);

  await handlers.repairThreadHistory(id);
  s.verdicts.push({verdict: 'met', reason: 'Yes.'});
  await handlers.resumeGoal(id);
  await until(() => !s.goal(id));
});

test('pressing Resume twice while a git change runs goes on once', async t => {
  const s = await setup(t);
  s.gate.hold = true;
  const id = await s.send('x');
  await until(() => s.model.doStreamCalls.length === 1);
  await s.restart();
  await until(() => !!s.host().context.store.thread(id)?.interrupted);
  s.gate.hold = false;
  const ctx = s.host().context;
  const git = {held: true};
  ctx.gitQueue.holds = () => git.held;
  await s.host().handlers.resumeGoal(id);
  await s.host().handlers.resumeGoal(id);
  assert.equal(ctx.queue.list(id).length, 1);

  s.verdicts.push({verdict: 'met', reason: 'Yes.'});
  git.held = false;
  ctx.queue.resume(id);
  await until(() => !s.goal(id));
  assert.equal(
    (await s.events(id)).filter(e => e.type === 'turn.started').length,
    1,
  );
});

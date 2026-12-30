import assert from 'node:assert/strict';
import {existsSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {after, test} from 'node:test';
import {setTimeout as wait} from 'node:timers/promises';

import {tools} from '@n8n-werk/core';
import type {ApprovalPolicy, CoreEvent} from '@n8n-werk/protocol';
import {RESUME_MESSAGE} from '@n8n-werk/protocol/constants';
import {LocalSandbox} from '@n8n-werk/sandbox';
import {MockLanguageModelV4} from 'ai/test';

import {fileStorage} from '../src/data/file-storage.ts';
import {memoryStorage} from '../src/data/memory-storage.ts';
import type {Storage} from '../src/data/storage.ts';
import {BindingBackend, createHost, type Host, hostId} from '../src/index.ts';
import {applySettings} from '../src/settings-apply.ts';
import {runningWork} from '../src/threads/running-work.ts';
import type {ThreadRegistry} from '../src/threads/thread-registry.ts';
import {testEnv} from './host-env.ts';

const usage = {
  inputTokens: {total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0},
  outputTokens: {total: 1, text: 1, reasoning: 0},
};

const dirs: string[] = [];
const hosts: Host[] = [];

after(async () => {
  await Promise.all(hosts.map(h => h.dispose(200)));
  for (const dir of dirs) rmSync(dir, {recursive: true, force: true});
});

const folder = () => {
  const dir = mkdtempSync(join(tmpdir(), 'werk-runs-'));
  dirs.push(dir);

  return dir;
};

async function until(check: () => unknown, what: string) {
  const deadline = Date.now() + 8_000;

  while (!(await check())) {
    assert.ok(Date.now() < deadline, `Timed out: ${what}`);
    await wait(10);
  }
}

/**
 * Runs each command in a message's `run <command>!`, or does so from a script for `script <command>!`, and answers `said`
 * to anything else once `gate` opens.
 */
function model(gate: () => Promise<unknown> = async () => {}) {
  return new MockLanguageModelV4({
    doStream: async ({prompt, abortSignal}) => {
      const last = prompt.at(-1)!;
      const text = JSON.stringify(last.content);
      const calls =
        last.role === 'user'
          ? [...text.matchAll(/(run|script) ([\w ]+)!/g)].map(m => ({
              script: m[1] === 'script',
              command: m[2]!,
            }))
          : [];

      const stopped = new Promise((_, reject) => {
        abortSignal?.addEventListener('abort', () =>
          reject(abortSignal.reason),
        );
      });

      stopped.catch(() => {});
      if (!calls.length) await Promise.race([gate(), stopped]);

      return {
        stream: new ReadableStream({
          start(c) {
            for (const [i, {script, command}] of calls.entries())
              c.enqueue({
                type: 'tool-call',
                toolCallId: `c${i + 1}`,
                toolName: script ? 'run_script' : 'run_command',
                input: JSON.stringify(
                  script
                    ? {
                        title: 'A command',
                        code: `await sh(${JSON.stringify(command)});`,
                      }
                    : {command},
                ),
              });

            if (!calls.length) {
              c.enqueue({type: 'text-start', id: 't'});
              c.enqueue({type: 'text-delta', id: 't', delta: 'said'});
              c.enqueue({type: 'text-end', id: 't'});
            }

            c.enqueue({
              type: 'finish',
              usage,
              finishReason: {
                unified: calls.length ? 'tool-calls' : 'stop',
                raw: 'x',
              },
            });

            c.close();
          },
        }),
      };
    },
  });
}

/** Stands for the tools that aren't called from a script, such as a connected service's: a turn can stop at those. */
function withDirectCommands(threads: ThreadRegistry): void {
  const {deps} = threads as unknown as {
    deps: ConstructorParameters<typeof ThreadRegistry>[0];
  };

  const {extraTools} = deps;

  deps.extraTools = async (...args) => {
    const provider = await extraTools(...args);

    return {
      ...provider,
      tools: {...provider.tools, run_command: tools.run_command},
    };
  };
}

async function device(
  shared: Storage,
  gate?: () => Promise<unknown>,
  {dir = folder(), own = false} = {},
) {
  const host = await createHost({
    env: {
      ...testEnv(dir),
      mcp: 'disabled',
      globalSkills: false,
      // On files every renewal waits for the disk: too many, and the tests next to this one stand still.
      runTiming: {renewMs: own ? 250 : 20, patienceMs: 300},
    },
    storage: own
      ? shared
      : {
          ...shared,
          workspace: new BindingBackend(shared.workspace, hostId(dir)),
          close: async () => {},
        },
    loadCatalog: false,
    picksUpThreads: true,
  });

  host.context.runtime = () =>
    ({
      model: model(gate),
      sandbox: new LocalSandbox({root: dir, isolation: 'none'}),
      inputs: {image: true, pdf: false},
      label: 'fake',
    }) as never;

  withDirectCommands(host.context.threads);
  hosts.push(host);

  return {host, dir, context: host.context, store: host.context.store};
}

type Device = Awaited<ReturnType<typeof device>>;

/** Closes the app on `d`. A new process sees that the old one is gone; here both are one, so it has to have let go. */
async function turnOff(d: Device) {
  await d.host.dispose(5_000);

  for (const {id} of d.store.threads)
    await until(
      async () =>
        !(await d.store.runs.run(id))?.owner?.startsWith(`${d.store.hostId}/`),
      'it let go of its threads',
    );
}

async function twoDevices(
  gate: () => Promise<unknown>,
  policy: ApprovalPolicy = 'yolo',
) {
  const shared = memoryStorage();
  const a = await device(shared, gate);
  const project = a.store.createWorkspace({
    name: 'p',
    sources: [{kind: 'folder', path: a.dir}],
  });

  const {id} = a.store.createThread(
    project.id,
    't',
    undefined,
    undefined,
    'local',
    {policy} as never,
  );

  await a.store.flush();
  const b = await device(shared);
  await b.context.syncFromDisk();
  b.store.updateWorkspace(project.id, {
    name: 'p',
    sources: [{kind: 'folder', path: b.dir}],
  });

  return {shared, a, b, id};
}

const say = (d: Device, id: string, text: string, messageId?: string) =>
  d.context.startTurn(id, {
    text,
    attachments: [],
    ...(messageId && {id: messageId}),
  });

const texts = (events: CoreEvent[]) =>
  events.flatMap(e => (e.type === 'turn.started' ? [e.text] : []));

/** What people said, whether it started a turn or joined one. */
const said = (events: CoreEvent[]) =>
  events.flatMap(e =>
    e.type === 'turn.started' || e.type === 'turn.steered' ? [e.text] : [],
  );

const idle = (d: Device, id: string) =>
  until(async () => {
    const run = await d.store.runs.run(id);

    return run?.state === 'idle' && !d.context.threads.running(id);
  }, 'the thread is idle');

function latch() {
  let open!: () => void;
  const opened = new Promise<void>(resolve => {
    open = resolve;
  });

  return {open, wait: () => opened};
}

test('a stop from another device reaches the turn', async () => {
  const {a, b, id} = await twoDevices(async () => {});
  await say(a, id, 'run sleep 20!');
  await until(
    () =>
      a.context.threads.cachedEvents(id).some(e => e.type === 'tool.started'),
    'the command runs',
  );

  await b.host.handlers.sendToThread(id, {type: 'session.cancel'});
  await idle(a, id);
  assert.equal(await a.context.threads.lastEnded(id), 'cancelled');
});

test('an answer from another device lets the call run', async () => {
  const {a, b, id} = await twoDevices(async () => {}, 'ask');
  await say(a, id, 'run touch here!');
  await until(
    () => a.context.threads.status(id) === 'waiting',
    'the call waits for approval',
  );

  await until(
    async () => (await b.store.runs.run(id))?.state === 'waiting',
    'the question is saved',
  );

  const request = a.context.threads
    .cachedEvents(id)
    .findLast(e => e.type === 'approval.request');

  await b.host.handlers.sendToThread(id, {
    type: 'approval.respond',
    requestId: request!.type === 'approval.request' ? request!.requestId : '',
    decision: 'approve',
  });

  // As the account's change feed tells it.
  a.context.threads.savedElsewhere(id);

  await idle(a, id);
  assert.equal(await a.context.threads.lastEnded(id), 'completed');
});

test('a device that lost the thread stops, and changes nothing any more', async () => {
  const gate = latch();
  let asked = false;
  const {shared, a, b, id} = await twoDevices(() => {
    asked = true;

    return gate.wait();
  });

  await say(a, id, 'first');
  await until(() => asked, 'the first turn waits for the model');

  // The first computer sleeps: it renews nothing, and its time runs out.
  const {renew} = shared.threadLog.runs;
  const asleep = a.context.threads.runs.owner(id);

  shared.threadLog.runs.renew = async () => {
    throw new Error('asleep');
  };

  const now = Date.now;
  Date.now = () => now() + 60_000;

  try {
    await say(b, id, 'second');
    await until(
      async () => said((await b.store.loadThread(id)).events).length === 2,
      'the other device went on',
    );

    await idle(b, id);
  } finally {
    Date.now = now;
  }

  const before = await b.store.loadThread(id);
  assert.notEqual((await b.store.runs.run(id))?.owner, asleep);
  // Its next save comes before its next renewal, so only the refused save can tell it.
  gate.open();
  await until(() => !a.context.threads.running(id), 'the first device stopped');
  await a.context.threads.flush();
  shared.threadLog.runs.renew = renew;
  assert.deepEqual(await b.store.loadThread(id), before);
  assert.deepEqual(said(before.events), ['first', 'second']);
  // What it shows from then on is what the other device saved.
  assert.deepEqual(await a.context.threads.events(id), before.events);
});

test('two devices sending at once: both messages are answered, one turn at a time', async () => {
  const {a, b, id} = await twoDevices(() => wait(5));

  for (let round = 0; round < 5; round++) {
    await Promise.all([say(a, id, `a${round}`), say(b, id, `b${round}`)]);
    await until(async () => {
      const {events} = await a.store.loadThread(id);

      return said(events).length === (round + 1) * 2;
    }, 'both were answered');

    await idle(a, id);
    await idle(b, id);
  }

  const {events} = await a.store.loadThread(id);
  let running = false;

  for (const e of events) {
    if (e.type === 'turn.started') assert.ok(!running, 'one turn at a time');
    if (e.type === 'turn.started') running = true;
    if (e.type === 'turn.finished') running = false;
  }

  assert.deepEqual(
    events.map(e => e.seq),
    events.map((_, i) => events[0]!.seq + i),
  );
});

test('the same message sent twice is answered once', async () => {
  const {a, b, id} = await twoDevices(async () => {});
  await say(a, id, 'hi', 'one');
  await idle(a, id);
  await say(a, id, 'hi', 'one');
  await say(b, id, 'hi', 'one');
  await idle(a, id);
  assert.deepEqual(texts((await a.store.loadThread(id)).events), ['hi']);
});

test('a second message to a turn that is starting here is refused', async () => {
  const gate = latch();
  const {a, id} = await twoDevices(gate.wait);
  const first = say(a, id, 'first');
  assert.equal(a.context.isStartingTurn(id), true);
  await assert.rejects(say(a, id, 'second'), /still working/);
  await first;
  assert.equal(a.context.isStartingTurn(id), false);
  gate.open();
  await idle(a, id);
});

for (const quit of [false, true])
  test(`queued messages are still there after ${quit ? 'the user quit and continues' : 'a restart'}, and go out in order`, async () => {
    const dir = folder();
    const storage = fileStorage(dir);
    const first = await device(storage, () => new Promise(() => {}), {
      dir,
      own: true,
    });

    const project = first.store.createWorkspace({
      name: 'p',
      sources: [{kind: 'folder', path: dir}],
    });

    const {id} = first.store.createThread(project.id, 't');
    await first.store.flush();
    await say(first, id, 'running');
    await until(() => first.context.threads.running(id), 'the turn runs');
    for (const text of ['one', 'two', 'three'])
      first.context.queue.add(id, {text, attachments: []});
    first.context.queue.remove(id, first.context.queue.list(id)[1]!.id);
    assert.equal(runningWork(first.context).queued, 2);
    if (!quit) first.context.threads.goOnAfterRestart();
    await turnOff(first);
    const again = await device(fileStorage(dir), undefined, {dir, own: true});

    if (quit) {
      await until(
        () => again.store.thread(id)?.interrupted === true,
        'it waits for the user',
      );

      assert.equal(again.context.queue.list(id).length, 2);
      await again.context.startTurn(id, {
        text: RESUME_MESSAGE,
        attachments: [],
        intent: {kind: 'resume'},
      });
    }

    await until(
      async () => texts(await again.context.threads.events(id)).length === 3,
      'the cut-off turn went on, and then the queue',
    );

    await idle(again, id);
    assert.deepEqual(texts(await again.context.threads.events(id)), [
      'running',
      'one',
      'three',
    ]);

    assert.deepEqual(await again.store.runs.inbox(id), []);
  });

test('a turn stops when its steps cannot be saved, and goes on once they can', async () => {
  const {shared, a, id} = await twoDevices(async () => {});
  const {append} = shared.threadLog.runs;

  shared.threadLog.runs.append = async () => {
    throw new Error('out of reach');
  };

  await say(a, id, 'run touch never!');
  await until(() => !a.context.threads.running(id), 'the turn gave up');
  await a.context.threads.flush();
  shared.threadLog.runs.append = append;
  const now = Date.now;
  Date.now = () => now() + 60_000;

  try {
    await a.context.pickUp();
    await until(
      async () => texts((await a.store.loadThread(id)).events).length > 0,
      'the message was picked up',
    );

    await idle(a, id);
  } finally {
    Date.now = now;
  }

  const {events} = await a.store.loadThread(id);
  assert.equal(texts(events)[0], 'run touch never!');
  assert.equal(await a.context.threads.lastEnded(id), 'completed');
});

const asked = async (d: Device, id: string) => {
  const {events} = await d.store.loadThread(id);
  const answered = new Set(
    events.flatMap(e => (e.type === 'approval.resolved' ? [e.requestId] : [])),
  );

  return events.flatMap(e =>
    e.type === 'approval.request' && !answered.has(e.requestId)
      ? [e.requestId]
      : [],
  );
};

const answer = (d: Device, id: string, requestId: string, yes = true) =>
  d.host.handlers.sendToThread(id, {
    type: 'approval.respond',
    requestId,
    decision: yes ? 'approve' : 'reject',
  });

/** One computer, whose app can be closed and started again on the same files. */
async function computer(
  policy: ApprovalPolicy = 'ask',
  gate?: () => Promise<unknown>,
) {
  const dir = folder();
  const start = () => device(fileStorage(dir), gate, {dir, own: true});

  const first = await start();
  const project = first.store.createWorkspace({
    name: 'p',
    sources: [{kind: 'folder', path: dir}],
  });

  const {id} = first.store.createThread(
    project.id,
    't',
    undefined,
    undefined,
    'local',
    {policy} as never,
  );

  await first.store.flush();

  return {first, start, id, dir};
}

const waiting = (d: Device, id: string) =>
  until(
    async () =>
      (await d.store.runs.run(id))?.state === 'waiting' &&
      !d.context.threads.running(id),
    'the turn waits for an answer',
  );

const outputs = async (d: Device, id: string) =>
  JSON.stringify(
    (await d.store.loadThread(id)).history.filter(m => m.role === 'tool'),
  );

for (const yes of [true, false])
  test(`a question answered ${yes ? 'yes' : 'no'} after a restart: the turn goes on from it`, async () => {
    const {first, start, id, dir} = await computer();
    await say(first, id, 'run touch here!');
    await waiting(first, id);
    const [request] = await asked(first, id);
    assert.equal((await first.store.runs.run(id))?.owner, null);
    await turnOff(first);

    const again = await start();
    await until(
      () => again.context.threads.status(id) === 'waiting',
      'it still says it waits',
    );

    assert.deepEqual(await asked(again, id), [request]);
    assert.equal(existsSync(join(dir, 'here')), false);
    await answer(again, id, request!, yes);
    await idle(again, id);
    assert.equal(existsSync(join(dir, 'here')), yes);
    assert.equal(await again.context.threads.lastEnded(id), 'completed');
    assert.doesNotMatch(await outputs(again, id), /cut off|taken effect/i);
    const {events} = await again.store.loadThread(id);
    assert.deepEqual(texts(events), ['run touch here!']);
    assert.equal(events.filter(e => e.type === 'tool.started').length, 1);
  });

test('a question answered on another device while its computer is off is acted on when it starts', async () => {
  const {a, b, id} = await twoDevices(async () => {}, 'ask');
  await say(a, id, 'run touch here!');
  await waiting(a, id);
  await turnOff(a);
  await b.context.pickUp();
  assert.equal(b.context.threads.status(id), 'waiting');
  await answer(b, id, (await asked(b, id))[0]!);
  assert.equal((await b.store.runs.run(id))?.place, a.store.hostId);
  assert.equal(b.context.threads.running(id), false);
});

test('a message instead of an answer: the call is not run, and the agent reads the message', async () => {
  const {first, id, dir} = await computer();
  await say(first, id, 'run touch here!');
  await waiting(first, id);
  await say(first, id, 'leave it');
  await idle(first, id);
  assert.equal(existsSync(join(dir, 'here')), false);
  assert.match(await outputs(first, id), /superseded/);
  assert.deepEqual(await asked(first, id), []);
  const {events} = await first.store.loadThread(id);
  assert.deepEqual(
    events.flatMap(e => (e.type === 'turn.steered' ? [e.text] : [])),
    ['leave it'],
  );
});

test('a stop ends a turn that waits for an answer, also after a restart', async () => {
  const {first, start, id, dir} = await computer();
  await say(first, id, 'run touch here!');
  await waiting(first, id);
  await turnOff(first);
  const again = await start();
  await again.host.handlers.sendToThread(id, {type: 'session.cancel'});
  await idle(again, id);
  assert.equal(await again.context.threads.lastEnded(id), 'cancelled');
  assert.equal(existsSync(join(dir, 'here')), false);
});

test('a message from another device steers the running turn', async () => {
  const gate = latch();
  const {a, b, id} = await twoDevices(gate.wait);
  await say(a, id, 'first');
  await until(() => a.context.threads.running(id), 'the turn runs');
  await say(b, id, 'and this');
  gate.open();
  await idle(a, id);
  const {events} = await a.store.loadThread(id);
  assert.deepEqual(texts(events), ['first']);
  assert.deepEqual(
    events.flatMap(e => (e.type === 'turn.steered' ? [e.text] : [])),
    ['and this'],
  );
});

test('a turn cut off long ago waits for the user, who can go on with it or move on', async () => {
  for (const goOn of [true, false]) {
    const {first, start, id} = await computer(
      'yolo',
      () => new Promise(() => {}),
    );

    await say(first, id, 'hello');
    await until(() => first.context.threads.running(id), 'the turn runs');
    await turnOff(first);
    const now = Date.now;
    Date.now = () => now() + 2 * 60 * 60_000;

    try {
      const again = await start();
      await again.context.pickUp();
      assert.equal(again.context.threads.running(id), false);
      assert.equal(again.store.thread(id)?.interrupted, true);
      const shown = (await again.context.threads.events(id)).at(-1)!;
      assert.equal(
        shown.type === 'turn.finished' && shown.status,
        'interrupted',
      );

      const mocked = model();
      again.context.runtime = () =>
        ({
          model: mocked,
          sandbox: new LocalSandbox({root: again.dir, isolation: 'none'}),
          inputs: {image: true, pdf: false},
          label: 'fake',
        }) as never;

      await again.context.startTurn(id, {
        text: goOn ? 'Continue' : 'something else',
        attachments: [],
        ...(goOn && {intent: {kind: 'resume'}}),
      });

      await idle(again, id);
      const {events} = await again.store.loadThread(id);
      assert.deepEqual(
        texts(events),
        goOn ? ['hello'] : ['hello', 'something else'],
      );

      assert.deepEqual(
        events.flatMap(e => (e.type === 'turn.finished' ? [e.status] : [])),
        goOn ? ['completed'] : ['interrupted', 'completed'],
      );

      const seqs = events.map(e => e.seq);
      assert.equal(new Set(seqs).size, seqs.length);
    } finally {
      Date.now = now;
    }
  }
});

test('two commands that each need a yes: each answer counts for its own, before and after a restart', async () => {
  const {first, start, id, dir} = await computer();
  await say(first, id, 'run touch one! run touch two!');
  await waiting(first, id);
  const [one] = await asked(first, id);
  await answer(first, id, one!);
  await until(async () => {
    const [now] = await asked(first, id);

    return now !== undefined && now !== one;
  }, 'the second one is asked');

  await waiting(first, id);
  const [two] = await asked(first, id);
  assert.equal(existsSync(join(dir, 'one')), true);
  await turnOff(first);
  const again = await start();
  assert.deepEqual(await asked(again, id), [two]);
  await answer(again, id, two!, false);
  await idle(again, id);
  assert.equal(existsSync(join(dir, 'two')), false);
  const {events} = await again.store.loadThread(id);
  assert.equal(events.filter(e => e.type === 'approval.request').length, 2);
});

test('a question from inside a script: its process ends with it, so it closes and the model hears of it', async () => {
  const {first, start, id, dir} = await computer('ask');
  await say(first, id, 'script touch here!');
  await until(
    async () => (await asked(first, id)).length === 1,
    'the script asks',
  );

  const [request] = await asked(first, id);
  // Killed: nothing is said on the way out.
  const {runs} = first.store;
  const owner = (await runs.run(id))!.owner!;
  await runs.disown(owner.slice(0, owner.lastIndexOf('/')));
  await until(() => !first.context.threads.running(id), 'the old run is over');
  const again = await start();
  await idle(again, id);
  const {events} = await again.store.loadThread(id);
  assert.deepEqual(
    events.flatMap(e =>
      e.type === 'approval.resolved' ? [[e.requestId, e.approved]] : [],
    ),
    [[request, false]],
  );

  assert.match(await outputs(again, id), /cut off|stopped while this call/i);
  assert.equal(existsSync(join(dir, 'here')), false);
});

test('a message taken back before the agent said anything is gone after a restart too', async () => {
  let asks = 0;
  const {first, start, id} = await computer('yolo', () =>
    asks++ === 0 ? Promise.resolve() : new Promise(() => {}),
  );

  await say(first, id, 'hello');
  await idle(first, id);
  await say(first, id, 'never mind');
  await until(() => asks === 2, 'the model is asked');
  await first.host.handlers.sendToThread(id, {type: 'session.cancel'});
  await idle(first, id);
  await turnOff(first);
  const again = await start();
  const {history, events} = await again.store.loadThread(id);
  assert.deepEqual(texts(events), ['hello']);
  assert.doesNotMatch(JSON.stringify(history), /never mind/);
});

test('a flow hears of a turn that ended and of one the user stopped', async () => {
  const {first, id} = await computer();
  const heard: (string | undefined)[] = [];

  first.context.flows.onTurnFinished = async threadId => {
    if (threadId === id) heard.push(first.context.threads.lastTurnStatus(id));
  };

  await say(first, id, 'hello');
  await idle(first, id);
  await say(first, id, 'run touch here!');
  await waiting(first, id);
  await first.host.handlers.sendToThread(id, {type: 'session.cancel'});
  await idle(first, id);
  assert.deepEqual(heard, ['completed', 'cancelled']);
});

test('a message taken back before the agent answered is no turn a flow hears of', async () => {
  let asks = 0;
  const {first, id} = await computer('yolo', () =>
    asks++ === 0 ? Promise.resolve() : new Promise(() => {}),
  );

  await say(first, id, 'hello');
  await idle(first, id);
  let heard = 0;
  first.context.flows.onTurnFinished = async () => void heard++;
  await say(first, id, 'never mind');
  await until(() => asks === 2, 'the model is asked');
  await first.host.handlers.sendToThread(id, {type: 'session.cancel'});
  await idle(first, id);
  assert.equal(heard, 0);
});

test('allowing everything while a question waits leaves the question, and it can still be answered', async () => {
  const {first, id, dir} = await computer();
  await say(first, id, 'run touch here!');
  await waiting(first, id);
  applySettings(first.context, {type: 'settings.setPolicy', policy: 'yolo'});

  assert.equal((await asked(first, id)).length, 1);
  assert.equal(existsSync(join(dir, 'here')), false);
  await answer(first, id, (await asked(first, id))[0]!);
  await idle(first, id);
  assert.equal(existsSync(join(dir, 'here')), true);
});

test('going back to an earlier message in a thread that waits: the open turn goes, also after a restart', async () => {
  const {first, start, id, dir} = await computer();
  await say(first, id, 'hello');
  await idle(first, id);
  await say(first, id, 'run touch here!');
  await waiting(first, id);
  await first.host.handlers.sendToThread(id, {type: 'session.cancel'});
  await idle(first, id);
  await first.host.handlers.rewindThread(id, 1, 'something else');
  await idle(first, id);
  await turnOff(first);
  const again = await start();
  const {events, history} = await again.store.loadThread(id);
  assert.deepEqual(texts(events)[0], 'hello');
  assert.doesNotMatch(JSON.stringify(history), /touch here/);
  assert.equal(existsSync(join(dir, 'here')), false);
  const seqs = events.map(e => e.seq);
  assert.deepEqual(
    seqs,
    [...new Set(seqs)].sort((x, y) => x - y),
  );
});

test('a freshly created thread answered on another device keeps that turn when the creator messages it next', async () => {
  const {a, b, id} = await twoDevices(async () => {});
  a.context.threads.seedEmpty(id);
  await say(b, id, 'first from other device');
  await idle(b, id);
  await say(a, id, 'second from creator');
  await idle(a, id);
  const {history, events} = await a.store.loadThread(id);
  assert.deepEqual(texts(events), [
    'first from other device',
    'second from creator',
  ]);

  assert.match(JSON.stringify(history), /first from other device/);
  assert.match(JSON.stringify(history), /second from creator/);
});

/** Has the thread show a background command that still runs on `a`. */
async function leaveCommand(a: Awaited<ReturnType<typeof device>>, id: string) {
  const saved = await a.store.loadThread(id);
  const lastSeq = saved.events.at(-1)?.seq ?? 0;
  const runningJob = {
    type: 'job.updated' as const,
    sessionId: id,
    seq: lastSeq + 1,
    callId: 'c1',
    jobId: 'job-1',
    command: 'npm run dev',
    state: 'running' as const,
    waiting: false,
    startedAt: Date.now(),
    logFile: '/tmp/job-1.log',
  };

  const version = await a.store.threadVersion(id);
  assert.equal(
    await a.store.runs.appendIdle(id, version, {
      kind: 'notice',
      events: [runningJob],
    }),
    true,
  );
}

test('opening a thread on another device does not mark its owner host background job as ended', async () => {
  const {a, b, id} = await twoDevices(async () => {});
  await say(a, id, 'hello');
  await idle(a, id);
  await leaveCommand(a, id);
  const beforeVersion = await b.store.threadVersion(id);
  const viewed = await b.context.threads.events(id);
  await b.context.threads.flush(id);
  assert.equal(await b.store.threadVersion(id), beforeVersion);
  assert.equal(
    viewed.some(e => e.type === 'job.updated' && e.state === 'ended'),
    false,
  );
});

for (const seen of [false, true])
  test(`a background command ends when another computer takes its thread over${seen ? ', also one that showed it before' : ''}`, async () => {
    const {a, b, id} = await twoDevices(async () => {});
    await say(a, id, 'hello');
    await idle(a, id);
    await leaveCommand(a, id);
    if (seen) await b.context.threads.events(id);
    await say(b, id, 'go on');
    await idle(b, id);
    const {events, history} = await b.store.loadThread(id);
    const command = events.findLast(e => e.type === 'job.updated');
    assert.equal(command?.type === 'job.updated' && command.state, 'ended');
    assert.match(JSON.stringify(history), /npm run dev/);
  });

test('a parked waiting thread, and what is queued behind it, does not hold up a restart when idle', async () => {
  const {first, id} = await computer();
  await say(first, id, 'run touch here!');
  await waiting(first, id);
  first.context.queue.add(id, {text: 'later', attachments: []});
  assert.equal(first.context.threads.status(id), 'waiting');
  assert.equal(first.context.queue.list(id).length, 1);
  assert.deepEqual(runningWork(first.context), {
    agents: [],
    commands: 0,
    queued: 0,
  });
});

/** What the thread runs on, for the turns that start from now on. */
const runOn = (d: Device, mocked: MockLanguageModelV4) => {
  d.context.runtime = () =>
    ({
      model: mocked,
      sandbox: new LocalSandbox({root: d.dir, isolation: 'none'}),
      inputs: {image: true, pdf: false},
      label: 'fake',
    }) as never;
};

const goOn = (d: Device, id: string) =>
  d.context.startTurn(id, {
    text: RESUME_MESSAGE,
    attachments: [],
    intent: {kind: 'resume'},
  });

const statuses = (events: CoreEvent[]) =>
  events.flatMap(e => (e.type === 'turn.finished' ? [e.status] : []));

test('a refused command does not run, though a rule has allowed it since', async () => {
  const {first, id, dir} = await computer();
  await say(first, id, 'run touch here!');
  await waiting(first, id);
  const [request] = await asked(first, id);
  first.context.settings.addRules([
    {decision: 'allow', match: {kind: 'exec', command: 'touch here'}},
  ]);

  await answer(first, id, request!, false);
  await idle(first, id);
  assert.equal(existsSync(join(dir, 'here')), false);
  assert.deepEqual(await asked(first, id), []);
});

test('an answer to a question a rule has settled since does not keep the turn going round', async () => {
  const {first, id} = await computer();
  await say(first, id, 'run touch one! run touch two!');
  await waiting(first, id);
  const [request] = await asked(first, id);
  first.context.settings.addRules([
    {decision: 'allow', match: {kind: 'exec', command: 'touch one'}},
  ]);

  await answer(first, id, request!);
  await until(
    async () => (await asked(first, id)).some(q => q !== request),
    'the second command asks',
  );

  await waiting(first, id);
  const {nextSeq} = (await first.store.runs.run(id))!;
  await wait(500);
  assert.equal((await first.store.runs.run(id))!.nextSeq, nextSeq);
  assert.equal((await asked(first, id)).length, 1);
});

for (const how of ['stop', 'send now'] as const)
  test(`a message the turn never read is not lost on ${how}`, async () => {
    const {first, id} = await computer('yolo');
    const {queue, threads} = first.context;
    await say(first, id, 'run sleep 20!');
    await until(
      () => threads.cachedEvents(id).some(e => e.type === 'tool.started'),
      'the command runs',
    );

    queue.add(id, {text: 'important', attachments: []});
    const message = queue.list(id)[0]!.id;
    queue.steer(id, message);
    await until(
      () => threads.liveSession(id)?.steersWaiting === 1,
      'it was handed over',
    );

    if (how === 'stop') await first.context.stop(id);
    else queue.sendNow(id, message);
    await until(
      async () =>
        texts(await threads.events(id)).includes('important') ||
        queue.list(id).some(m => !m.steering),
      'it is in the queue again, or was sent',
    );

    if (how === 'send now')
      await until(
        async () => texts(await threads.events(id)).includes('important'),
        'it was sent',
      );
  });

test('a message sent while the thread is tidied up after a stop waits for that, and goes out', async () => {
  const {first, id} = await computer('yolo');
  const {threads} = first.context;
  await say(first, id, 'first');
  await until(
    async () =>
      (await threads.lastEnded(id)) === 'completed' && !threads.busy(id),
    'the turn is over',
  );

  const tidied = latch();
  const begin = threads.begin.bind(threads);

  threads.begin = async (threadId, item) => {
    if (!item) await tidied.wait();

    return begin(threadId, item);
  };

  (first.context as unknown as {goOn(id: string): void}).goOn(id);
  assert.ok(first.context.isStartingTurn(id));
  const sent = say(first, id, 'second');
  tidied.open();
  await sent;
  await until(
    async () => texts(await threads.events(id)).includes('second'),
    'it was sent',
  );
});

test('a message steered before the model is asked is part of what it reads', async () => {
  let replies = 0;
  const {first, id} = await computer('yolo', async () => {
    replies++;
  });

  const {queue, threads} = first.context;
  const loaded = latch();
  const {deps} = threads as unknown as {
    deps: ConstructorParameters<typeof ThreadRegistry>[0];
  };

  const {extraTools} = deps;

  deps.extraTools = async (...args) => {
    await loaded.wait();

    return extraTools(...args);
  };

  await say(first, id, 'first');
  await until(() => threads.running(id), 'the turn runs');
  queue.add(id, {text: 'and this', attachments: []});
  queue.steer(id, queue.list(id)[0]!.id);
  await until(
    () => threads.liveSession(id)?.steersWaiting === 1,
    'the turn has it',
  );

  loaded.open();
  await idle(first, id);
  assert.deepEqual(queue.list(id), []);
  assert.ok((await threads.events(id)).some(e => e.type === 'turn.steered'));
  assert.equal(replies, 1, 'one reply to both');
});

test('a message taken back and steered again reaches the turn', async () => {
  const gate = latch();
  let asked = false;
  const {first, id} = await computer('yolo', () => {
    asked = true;

    return gate.wait();
  });

  const {queue, threads} = first.context;
  await say(first, id, 'first');
  // Before that, the turn takes a message in at once.
  await until(() => asked, 'the model is asked');
  queue.add(id, {text: 'and this', attachments: []});
  const message = queue.list(id)[0]!.id;
  const handed = () =>
    until(
      () => threads.liveSession(id)?.steersWaiting === 1,
      'the turn has it',
    );

  queue.steer(id, message);
  await handed();
  queue.unsteer(id, message);
  await until(() => !queue.list(id)[0]?.steering, 'it is back');
  queue.steer(id, message);
  await handed();
  gate.open();
  await idle(first, id);
  const events = await threads.events(id);
  assert.deepEqual(texts(events), ['first']);
  assert.ok(events.some(e => e.type === 'turn.steered'));
});

test('a turn that cannot go on yet keeps Continue, and waits for no answer', async () => {
  const {first, start, id} = await computer(
    'yolo',
    () => new Promise(() => {}),
  );

  await say(first, id, 'hello');
  await until(() => first.context.threads.running(id), 'the turn runs');
  await turnOff(first);
  const again = await start();

  again.context.runtime = () => {
    throw new Error('No key for this model');
  };

  await assert.rejects(goOn(again, id));
  assert.notEqual((await again.store.runs.run(id))?.state, 'waiting');
  await until(
    () => again.store.thread(id)?.interrupted === true,
    'Continue is offered',
  );

  runOn(again, model());
  await goOn(again, id);
  await idle(again, id);
  assert.deepEqual(texts(await again.context.threads.events(id)), ['hello']);
  assert.equal(await again.context.threads.lastEnded(id), 'completed');
});

test('a message whose turn cannot start is tried a few times, not for ever', async () => {
  const {first, id} = await computer('yolo');
  let tried = 0;

  first.context.runtime = () => {
    tried++;
    throw new Error('No key for this model');
  };

  await first.store.runs.put(
    id,
    {
      messageId: 'm',
      body: {message: {text: 'hello', attachments: []}},
    } as never,
    hostId(first.dir),
  );

  for (let i = 0; i < 8; i++) {
    await first.context.pickUp();
    await wait(30);
  }

  assert.ok(tried > 0 && tried <= 5, `tried ${tried} times`);
  assert.equal((await first.store.runs.inbox(id)).length, 1);
});

test("a turn's own step limit outlives a question, and ends with the turn", async () => {
  for (const restart of [false, true]) {
    const {first, start, id} = await computer();
    await first.context.startTurn(id, {
      text: 'run touch one!',
      attachments: [],
      firstTurn: {maxSteps: 1},
    } as never);

    await waiting(first, id);
    let d = first;

    if (restart) {
      await turnOff(first);
      d = await start();
    }

    await answer(d, id, (await asked(d, id))[0]!);
    await idle(d, id);
    assert.equal(await d.context.threads.lastEnded(id), 'step-limit');
    await say(d, id, 'run touch two!');
    await waiting(d, id);
    await answer(d, id, (await asked(d, id))[0]!);
    await idle(d, id);
    assert.equal(await d.context.threads.lastEnded(id), 'completed');
  }
});

test('"Run now" on a git change ends the turn that waits for an answer in its way', async () => {
  const {first, id} = await computer();
  await say(first, id, 'run touch here!');
  await waiting(first, id);
  const {workspaceId} = first.store.thread(id)!;
  let ran = false;
  const job = first.context.gitQueue.add(
    {
      workspaceId,
      worktreeId: null,
      placement: 'local',
      kind: 'pull',
      label: 'Git pull',
      place: 'main',
    } as never,
    async () => {
      ran = true;

      return {ok: true} as never;
    },
  );

  await wait(200);
  assert.equal(ran, false);
  first.context.gitQueue.runNow(job.id);
  await until(() => ran, 'the change ran');
});

test('a reply cut off halfway is replaced by the whole one', async () => {
  const {first, start, id} = await computer('yolo');
  runOn(
    first,
    new MockLanguageModelV4({
      doStream: async () => ({
        stream: new ReadableStream({
          start(c) {
            c.enqueue({type: 'text-start', id: 't'});
            c.enqueue({type: 'text-delta', id: 't', delta: 'half an ans'});
          },
        }),
      }),
    }),
  );

  await say(first, id, 'hello');
  await until(
    () =>
      JSON.stringify(first.context.threads.cachedEvents(id)).includes('half'),
    'half of it is shown',
  );

  first.context.threads.goOnAfterRestart();
  await turnOff(first);
  const again = await start();
  await until(
    async () => (await again.context.threads.lastEnded(id)) === 'completed',
    'the turn went on',
  );

  await idle(again, id);
  const events = await again.context.threads.events(id);
  const reply = events.flatMap(e =>
    e.type === 'assistant.delta' ? [e.text] : [],
  );

  assert.equal(reply.join(''), 'said');
  const seqs = events.map(e => e.seq);
  assert.equal(new Set(seqs).size, seqs.length);
});

/** Shows a background command as started in the turn, by its session. */
function startsJob(d: Device, id: string) {
  const threads = d.context.threads as unknown as {
    live: Map<string, {session: {reserveEventSeq(): number}}>;
    onSessionEvent(id: string, t: unknown, e: unknown): void;
  };

  const t = threads.live.get(id)!;
  threads.onSessionEvent(id, t, {
    type: 'job.updated',
    sessionId: id,
    seq: t.session.reserveEventSeq(),
    callId: 'c0',
    jobId: 'job-1',
    command: 'npm run dev',
    state: 'running',
    waiting: false,
    startedAt: Date.now(),
    logFile: '/tmp/job-1.log',
  });
}

test('a reply cut off halfway goes as a whole, also when something else was shown in between', async () => {
  const {first, start, id} = await computer('yolo');
  let stream: ReadableStreamDefaultController | undefined;
  runOn(
    first,
    new MockLanguageModelV4({
      doStream: async () => ({
        stream: new ReadableStream({
          start(c) {
            stream = c;
            c.enqueue({type: 'text-start', id: 't'});
            c.enqueue({type: 'text-delta', id: 't', delta: 'half an '});
          },
        }),
      }),
    }),
  );

  const shows = (text: string) =>
    until(
      () =>
        JSON.stringify(first.context.threads.cachedEvents(id)).includes(text),
      `${text} is shown`,
    );

  await say(first, id, 'hello');
  await shows('half an');
  startsJob(first, id);
  stream!.enqueue({type: 'text-delta', id: 't', delta: 'answer'});
  await shows('answer');
  first.context.threads.goOnAfterRestart();
  await turnOff(first);
  const again = await start();
  await until(
    async () => (await again.context.threads.lastEnded(id)) === 'completed',
    'the turn went on',
  );

  await idle(again, id);
  const {events} = await again.store.loadThread(id);
  const reply = events.flatMap(e =>
    e.type === 'assistant.delta' ? [e.text] : [],
  );

  assert.equal(reply.join(''), 'said');
  const seqs = events.map(e => e.seq);
  assert.deepEqual(
    seqs,
    [...new Set(seqs)].sort((x, y) => x - y),
  );

  const command = events.findLast(e => e.type === 'job.updated');
  assert.equal(command?.type === 'job.updated' && command.state, 'ended');
});

test('an answer is kept when a command that ended with the app was stopped before it', async () => {
  const {first, start, id, dir} = await computer();

  let go = () => {};

  const started = new Promise<void>(resolve => {
    go = resolve;
  });

  const replies = model();
  runOn(
    first,
    new MockLanguageModelV4({
      doStream: async options => {
        await started;

        return replies.doStream(options);
      },
    }),
  );

  await say(first, id, 'run touch here!');
  await until(() => first.context.threads.running(id), 'the turn runs');
  startsJob(first, id);
  go();
  await waiting(first, id);
  const [request] = await asked(first, id);
  await turnOff(first);
  const again = await start();
  await until(
    () => again.context.threads.status(id) === 'waiting',
    'it still waits',
  );

  await again.host.handlers.sendToThread(id, {
    type: 'job.stop',
    jobId: 'job-1',
  });

  await answer(again, id, request!);
  await idle(again, id);
  assert.equal(existsSync(join(dir, 'here')), true);
  const {events} = await again.store.loadThread(id);
  assert.ok(events.some(e => e.type === 'approval.resolved'));
  assert.equal(new Set(events.map(e => e.seq)).size, events.length);
});

test('a background command that ended with the app is closed when its turn goes on', async () => {
  const {first, start, id} = await computer('yolo');
  runOn(
    first,
    model(() => new Promise(() => {})),
  );

  await say(first, id, 'hello');
  await until(() => first.context.threads.running(id), 'the turn runs');
  const {threads} = first.context;
  const live = threads as unknown as {
    live: Map<string, unknown>;
    onSessionEvent(id: string, t: unknown, e: unknown): void;
  };

  live.onSessionEvent(id, live.live.get(id), {
    type: 'job.updated',
    sessionId: id,
    seq: threads.cachedEvents(id).at(-1)!.seq + 1,
    callId: 'c1',
    jobId: 'job-1',
    command: 'npm run dev',
    state: 'running',
    waiting: false,
    startedAt: Date.now(),
    logFile: '/tmp/job-1.log',
  });

  threads.goOnAfterRestart();
  await turnOff(first);
  const again = await start();
  await until(
    async () => (await again.context.threads.lastEnded(id)) === 'completed',
    'the turn went on',
  );

  await idle(again, id);
  // Its last reply asked for nothing more, so it hears of it at its next turn.
  await say(again, id, 'and now?');
  await idle(again, id);
  const {events, history} = await again.store.loadThread(id);
  const command = events.findLast(e => e.type === 'job.updated');
  assert.equal(command?.type === 'job.updated' && command.state, 'ended');
  assert.match(JSON.stringify(history), /npm run dev/);
});

for (const age of [0, 60 * 60_000])
  test(`an update from an app without logs, ${age ? 'long ago' : 'just now'}: its turn ${age ? 'waits for the user' : 'goes on'}`, async () => {
    const {first, start, id, dir} = await computer('yolo');
    await turnOff(first);
    const storage = fileStorage(dir);
    await storage.threadLog.appendJournal(id, {
      checkpoint: {
        at: 0,
        messages: [{role: 'user', content: 'old'}],
        pending: [],
      },
      events: [{type: 'turn.started', seq: 1, sessionId: id, text: 'old'}],
    });

    const note = join(dir, 'resume-after-restart.json');
    writeFileSync(
      note,
      JSON.stringify({at: Date.now() - age, threadIds: [id]}),
    );

    const again = await start();
    await until(() => !existsSync(note), 'the note was read');

    if (age) {
      await wait(500);
      assert.equal(again.context.threads.running(id), false);
      assert.deepEqual(statuses(await again.context.threads.events(id)), [
        'interrupted',
      ]);

      return;
    }

    await until(
      async () => (await again.context.threads.lastEnded(id)) === 'completed',
      'the turn went on',
    );
  });

test('instructions the user no longer wants are dropped while the thread gets ready, and what waits behind them goes out', async () => {
  const working = latch();
  const {first, id} = await computer('yolo', working.wait);
  const {threads, flows, queue} = first.context;
  await say(first, id, 'hello');
  await until(() => threads.running(id), 'a turn runs');

  const ready = latch();
  const session = threads.session.bind(threads);
  let preparing = false;

  threads.session = async threadId => {
    preparing = true;
    await ready.wait();

    return session(threadId);
  };

  let yours = false;
  flows.stillWanted = (_id, intent) => !(yours && intent?.kind === 'board');
  queue.add(id, {
    text: 'next step',
    attachments: [],
    intent: {kind: 'board', stageId: 'build', stageName: 'Build'} as never,
  });

  queue.add(id, {text: 'mine', attachments: []});
  working.open();
  await until(() => preparing, 'the thread gets ready');
  assert.equal(queue.list(id).length, 1);
  // The user takes the card over now.
  yours = true;
  ready.open();
  await until(
    () => texts([...threads.cachedEvents(id)]).includes('mine'),
    'their own message goes out',
  );

  await idle(first, id);
  assert.deepEqual(texts([...threads.cachedEvents(id)]), ['hello', 'mine']);
  assert.equal(queue.list(id).length, 0);
  assert.deepEqual(await first.store.runs.inbox(id), []);
});

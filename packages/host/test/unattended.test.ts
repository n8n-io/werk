import assert from 'node:assert/strict';
import {mkdtempSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {test, type TestContext} from 'node:test';
import {setTimeout as wait} from 'node:timers/promises';

import type {CoreEvent, MessageIntent} from '@n8n-werk/protocol';
import {LocalSandbox} from '@n8n-werk/sandbox';

import type {StoredBot} from '../src/bots/bots.ts';
import {
  BotNotices,
  startedByRoutine,
  UNANSWERED_AFTER_MS,
  unansweredAfterMs,
} from '../src/bots/unattended.ts';
import {createHost} from '../src/create-host.ts';
import {testEnv} from './host-env.ts';

const folder = () => mkdtempSync(path.join(tmpdir(), 'loop-unattended-'));
const work = mkdtempSync(path.join(tmpdir(), 'loop-unattended-work-'));
writeFileSync(path.join(work, 'a.txt'), 'alpha\n');

const usage = {
  inputTokens: {total: 10, noCache: 10, cacheRead: 0, cacheWrite: 0},
  outputTokens: {total: 5, text: 5, reasoning: 0},
};

/** A language model that streams the given replies in order, and keeps what it was sent. */
function fakeModel(replies: unknown[][]) {
  let next = 0;
  const prompts: unknown[] = [];

  return {
    prompts,
    specificationVersion: 'v4',
    provider: 'fake',
    modelId: 'fake',
    supportedUrls: {},
    async doGenerate() {
      throw new Error('unused');
    },
    async doStream(opts: {prompt: unknown}) {
      prompts.push(opts.prompt);
      const chunks = replies[next++] ?? [
        {type: 'finish', usage, finishReason: {unified: 'stop', raw: 'stop'}},
      ];

      return {
        stream: new ReadableStream({
          start(c) {
            for (const chunk of chunks) c.enqueue(chunk);
            c.close();
          },
        }),
      };
    },
  };
}

const finish = (unified: string) => ({
  type: 'finish',
  usage,
  finishReason: {unified, raw: unified},
});

const question = {type: 'confirm', prompt: 'Send the report?'};

const asks = () => [
  [
    {
      type: 'tool-call',
      toolCallId: 'q1',
      toolName: 'ask_user',
      input: JSON.stringify({questions: [question]}),
    },
    finish('tool-calls'),
  ],
];

const skips = () => [
  [
    {type: 'text-start', id: 't'},
    {type: 'text-delta', id: 't', delta: 'Skipped the report: it needs you.'},
    {type: 'text-end', id: 't'},
    finish('stop'),
  ],
];

/** The app, started on `dir`; what nobody answers there expires after `expireMs`. */
async function app(
  t: TestContext,
  dir: string,
  expireMs: number,
  replies: unknown[][],
) {
  process.env['WERK_UNANSWERED_AFTER_MS'] = String(expireMs);
  const model = fakeModel(replies);
  const host = await createHost({
    env: {...testEnv(dir), mcp: 'disabled', globalSkills: false},
    loadCatalog: false,
    picksUpThreads: true,
  });

  t.after(async () => {
    delete process.env['WERK_UNANSWERED_AFTER_MS'];
    await host.dispose(500);
  });

  const {context} = host;
  context.runtime = () =>
    ({
      model,
      sandbox: new LocalSandbox({root: work, isolation: 'none'}),
      inputs: {image: true, pdf: false},
      label: 'fake',
    }) as never;

  const status = async (id: string, is: string) => {
    for (let i = 0; context.threads.status(id) !== is; i++) {
      assert.ok(i < 500, `Timed out: ${is}`);
      await wait(10);
    }
  };

  const newThread = async () => {
    const project = context.store.createWorkspace({
      name: 'p',
      sources: [{kind: 'folder', path: work}],
    });

    const thread = context.store.createThread(project.id, 'routine');
    await context.store.flush();

    return thread.id;
  };

  return {host, context, model, status, newThread};
}

const routine = {
  text: 'send the weekly report',
  attachments: [],
  intent: {kind: 'routine', routineId: 'weekly'} as const,
};

type App = Awaited<ReturnType<typeof app>>;

/** The turn ended by itself, told that nobody answered, and says so. */
async function skipped({context, model}: App, id: string) {
  await context.threads.flush();
  const {events} = await context.store.loadThread(id);
  const resolved = events.filter(e => e.type === 'approval.resolved');
  assert.equal(resolved.length, 1);
  assert.equal(resolved[0]?.approved, false);
  assert.equal(resolved[0]?.expired, true);
  const done = events.find(
    e => e.type === 'tool.finished' && e.callId === 'q1',
  );

  assert.match(JSON.stringify(done), /Skipped, nobody answered/);
  // The model is told plainly that it was skipped and to say so.
  assert.match(
    JSON.stringify(model.prompts),
    /Nobody answered in 1 second; skipped\. Say in your reply that this needs the user/,
  );

  const finished = events.findLast(e => e.type === 'turn.finished');
  assert.equal(
    finished?.type === 'turn.finished' && finished.status,
    'completed',
  );
}

test("a routine's card nobody answers expires after the timeout, and the turn finishes saying what it skipped", async t => {
  const a = await app(t, folder(), 60, [...asks(), ...skips()]);
  const id = await a.newThread();
  await a.context.startTurn(id, routine);
  await a.status(id, 'waiting');
  await a.status(id, 'idle');
  await skipped(a, id);
});

test("a routine's card expires after a restart too, counted from when it was asked", async t => {
  const dir = folder();
  const first = await app(t, dir, 60_000, asks());
  const id = await first.newThread();
  await first.context.startTurn(id, routine);
  await first.status(id, 'waiting');
  await first.host.dispose(500);
  await wait(400);

  const again = await app(t, dir, 400, skips());
  await again.context.pickUp();
  await again.status(id, 'idle');
  await skipped(again, id);
});

test("a card in a turn the user started doesn't expire; it waits for their answer", async t => {
  const a = await app(t, folder(), 20, [...asks(), ...skips()]);
  const id = await a.newThread();
  await a.context.startTurn(id, {text: 'send the report', attachments: []});
  await a.status(id, 'waiting');
  await wait(120);
  assert.equal(a.context.threads.status(id), 'waiting');
  const events = () => a.context.threads.cachedEvents(id);
  assert.ok(!events().some(e => e.type === 'approval.resolved'));
  const request = events().find(e => e.type === 'approval.request');
  assert.ok(request);

  await a.context.tell(id, {
    type: 'approval.respond',
    requestId: request.requestId,
    decision: 'approve',
    revised: {kind: 'question', questions: [question], answers: [{yes: true}]},
  } as never);

  await a.status(id, 'idle');
  const resolved = events().find(e => e.type === 'approval.resolved');
  assert.equal(resolved?.approved, true);
  assert.equal(resolved?.expired, undefined);
});

test('the timeout is one constant, which an environment variable can shorten for trying it out', () => {
  assert.equal(UNANSWERED_AFTER_MS, 30 * 60 * 1000);
  assert.equal(unansweredAfterMs({}), UNANSWERED_AFTER_MS);
  assert.equal(unansweredAfterMs({LOOP_UNANSWERED_AFTER_MS: '5000'}), 5000);
  assert.equal(
    unansweredAfterMs({LOOP_UNANSWERED_AFTER_MS: 'soon'}),
    UNANSWERED_AFTER_MS,
  );
});

const bot = (id: string, name: string): StoredBot =>
  ({id, name, threadId: `t-${id}`, job: 'job'}) as StoredBot;

const started = (intent?: MessageIntent): CoreEvent =>
  ({type: 'turn.started', ...(intent && {intent})}) as CoreEvent;

test('work another bot handed over during its routine counts as unattended; work the user asked for does not', () => {
  const chief = bot('chief', 'Chief');
  const mail = bot('mail', 'Mail');
  const events: Record<string, CoreEvent[]> = {
    't-chief': [started({kind: 'routine', routineId: 'r'})],
    't-mail': [],
  };

  const src = {
    events: (id: string) => events[id] ?? [],
    bots: () => [chief, mail],
  };

  const handed: MessageIntent = {
    kind: 'bot',
    fromId: 'chief',
    fromName: 'Chief',
    chain: ['chief'],
  } as MessageIntent;

  assert.equal(startedByRoutine('t-mail', handed, src), true);
  // The answer coming back carries on the routine's run.
  events['t-chief']!.push(started({kind: 'bot-reply'} as MessageIntent));
  assert.equal(
    startedByRoutine('t-chief', {kind: 'bot-reply'} as MessageIntent, src),
    true,
  );

  // Once the user is talking to Chief, what it hands over is attended work.
  events['t-chief']!.push(started());
  assert.equal(startedByRoutine('t-mail', handed, src), false);
  assert.equal(startedByRoutine('t-chief', undefined, src), false);
});

function notices(
  watching: boolean,
  events: CoreEvent[] = [],
  extra: Partial<StoredBot> = {},
) {
  const sent: {title: string; body: string; threadId?: string}[] = [];
  const mail = {...bot('mail', 'Mail'), ...extra};

  return {
    sent,
    notices: new BotNotices({
      events: () => events,
      bots: () => [mail],
      watching: () => watching,
      waitingOnOthers: () => false,
      notify: note => sent.push(note),
    }),
  };
}

const card = {
  type: 'approval.request',
  requestId: 'r1',
  callId: 'c1',
  action: {kind: 'exec', command: 'git push', cwd: '/'},
} as unknown as CoreEvent;

test("a bot's card tells the user with a notification that opens its chat, unless they're looking at it", () => {
  const away = notices(false);
  away.notices.onThreadEvent('t-mail', card);
  assert.deepEqual(away.sent, [
    {title: 'Mail needs your OK', body: 'Run `git push`', threadId: 't-mail'},
  ]);

  const looking = notices(true);
  looking.notices.onThreadEvent('t-mail', card);
  // A thread that isn't a bot's says nothing either.
  looking.notices.onThreadEvent('t-other', card);
  assert.deepEqual(looking.sent, []);
});

test("a routine's run that ends while the user is away says so once, naming what it skipped", async () => {
  const routine = [
    started({kind: 'routine', routineId: 'r'}),
    card,
    {
      type: 'approval.resolved',
      requestId: 'r1',
      approved: false,
      expired: true,
    } as CoreEvent,
  ];

  const away = notices(false, routine);
  await away.notices.onTurnFinished('t-mail');
  assert.equal(away.sent.length, 1);
  assert.equal(away.sent[0]?.title, 'Mail finished, but skipped something');
  assert.match(away.sent[0]?.body ?? '', /Nobody answered: run `git push`/);

  // A turn the user started, or one they watched, sends nothing.
  const typed = notices(false, [started()]);
  await typed.notices.onTurnFinished('t-mail');
  const watched = notices(true, routine);
  await watched.notices.onTurnFinished('t-mail');
  assert.deepEqual([...typed.sent, ...watched.sent], []);
});

test('a muted bot sends neither approval nor routine-finished notifications', async () => {
  const routine = [started({kind: 'routine', routineId: 'r'}), card];
  const muted = notices(false, routine, {muted: true});
  muted.notices.onThreadEvent('t-mail', card);
  await muted.notices.onTurnFinished('t-mail');
  assert.deepEqual(muted.sent, []);
});

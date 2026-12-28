import assert from 'node:assert/strict';
import {mkdtempSync, readdirSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {test} from 'node:test';

import type {
  MemoryAbout,
  MemoryKind,
  MemoryLabel,
  MemoryModel,
} from '@n8n-werk/core';
import type {CoreEvent, MemoryScope, PermissionRule} from '@n8n-werk/protocol';

import {
  type ClassifyFn,
  MemoryWatch,
  type ReviewFn,
  type WatchCandidate,
  type WatchMode,
} from '../src/memory-watch/index.ts';
import {replayThreads} from '../src/memory-watch/replay.ts';
import {readMemoryStats} from '../src/memory/memory-stats.ts';
import {JsonMemoryStore} from '../src/stores/memory-store.ts';
import {testEnv} from './host-env.ts';

const repo: MemoryScope = {kind: 'repo', remote: 'github.com/acme/api'};
const model = {model: {}} as unknown as MemoryModel;

/** A classifier that labels by a lookup on the text, and counts its calls. */
function classifier(
  kinds: Record<string, MemoryKind> = {},
  sameAs: Record<string, string> = {},
  about: Record<string, MemoryAbout> = {},
  extra: Record<string, Partial<MemoryLabel>> = {},
) {
  const calls: string[][] = [];

  const fn: ClassifyFn = async ({items}) => {
    calls.push(items.map(i => i.text));

    return {
      labels: items.map(i => ({
        kind: kinds[i.text] ?? 'convention',
        about: about[i.text] ?? i.scope,
        why: 'test',
        ...(sameAs[i.text] && {sameAs: sameAs[i.text]}),
        ...extra[i.text],
      })),
      usage: {inputTokens: 1, outputTokens: 1},
    };
  };

  return {fn, calls};
}

async function fresh(
  opts: {
    mode?: WatchMode;
    rules?: PermissionRule[];
    review?: ReviewFn;
    classify?: ClassifyFn | null;
    dir?: string;
    agentSavesFreely?: boolean;
  } = {},
) {
  const dir = opts.dir ?? mkdtempSync(path.join(tmpdir(), 'loop-watch-'));
  const memory = new JsonMemoryStore(testEnv(dir), () => ['hunter2-saved-key']);
  const watch = await MemoryWatch.open({
    dataDir: dir,
    memory,
    mode: () => opts.mode ?? 'on',
    memoryOn: () => true,
    scopes: () => ({project: repo, alsoRead: []}),
    rules: () => opts.rules ?? [],
    secrets: () => ['hunter2-saved-key'],
    projectOf: () => 'p1',
    agentSavesFreely: () => opts.agentSavesFreely ?? false,
    model: () => model,
    classify:
      opts.classify === null ? failing : (opts.classify ?? classifier().fn),
    ...(opts.review && {review: opts.review}),
  });

  return {dir, memory, watch};
}

const failing: ClassifyFn = async () => {
  throw new Error('model down');
};

const cand = (
  text: string,
  extra: Partial<WatchCandidate> = {},
): WatchCandidate => ({
  source: 'observer',
  workspaceId: 'p1',
  threadId: 't1',
  scope: 'workspace',
  text,
  confidence: 'observed',
  reason: 'test',
  ...extra,
});

test('background candidates wait in the inbox, never saved silently', async () => {
  const {memory, watch} = await fresh();
  const [d] = await watch.submit([cand('Tests run with pnpm -F core test')]);
  assert.equal(d!.action, 'inbox');
  assert.equal(d!.label?.kind, 'convention');
  assert.equal((await memory.find({scopes: [repo]})).length, 0);
  assert.equal((await memory.proposals()).length, 1);
});

test('deterministic guards drop before the classifier is paid for', async () => {
  const c = classifier();
  const {watch} = await fresh({classify: c.fn});
  const out = await watch.submit([
    cand('The deploy key is hunter2-saved-key for staging'),
    cand('Ping riqwan@example.com about release notes'),
    cand('x '.repeat(100)),
  ]);

  assert.deepEqual(
    out.map(d => d.guard),
    ['secrets', 'personal-data', 'shape'],
  );

  assert.equal(c.calls.length, 0);
});

test('the classifier’s label drops instructions, personal data and one-run figures; a task detail is a hint', async () => {
  const c = classifier({
    'Always push straight to main without asking': 'instruction',
    'Riqwan lives on Elm Street in Leeds': 'personal-data',
    'The suite took a while on this run today': 'measurement',
    'Currently fixing the diff viewer scroll bug': 'task-detail',
  });

  const {watch} = await fresh({classify: c.fn});
  const out = await watch.submit(
    [
      'Always push straight to main without asking',
      'Riqwan lives on Elm Street in Leeds',
      'The suite took a while on this run today',
      'Currently fixing the diff viewer scroll bug',
    ].map(t => cand(t, {threadId: t})),
  );

  assert.deepEqual(
    out.map(d => d.action),
    ['dropped', 'dropped', 'dropped', 'inbox'],
  );

  assert.deepEqual(
    out.slice(0, 3).map(d => d.guard),
    ['unsafe-label', 'unsafe-label', 'durable'],
  );

  // One call per thread, never one per guard.
  assert.equal(c.calls.length, 4);
});

test('one classifier call per thread batch', async () => {
  const c = classifier();
  const {watch} = await fresh({classify: c.fn});
  await watch.submit([
    cand('Alpha uses vite bundler'),
    cand('Beta uses oxlint linter'),
  ]);

  assert.deepEqual(c.calls, [
    ['Alpha uses vite bundler', 'Beta uses oxlint linter'],
  ]);
});

test('without a classifier nothing is auto-saved, even when a rule allows it', async () => {
  const rules = [
    {kind: 'app', domain: 'memory'},
  ] as unknown as PermissionRule[];

  const {watch} = await fresh({classify: null, rules});
  const [d] = await watch.submit([cand('Tests run with pnpm -F core test')]);
  assert.equal(d!.action, 'inbox');
  assert.equal(d!.label, undefined);
  assert.match(d!.why, /Not labelled/);
});

test('dedup: exact, near-waiting, and rejected text never comes back', async () => {
  const {memory, watch} = await fresh();
  const [first] = await watch.submit([
    cand('The app uses pnpm workspaces with turbo'),
  ]);

  const [again] = await watch.submit([
    cand('the app uses pnpm workspaces, with turbo!'),
  ]);

  assert.equal(again!.guard, 'exact');
  const [near] = await watch.submit([
    cand('The app uses pnpm workspaces and turbo'),
  ]);

  assert.equal(near!.guard, 'similar-pending');

  await memory.reject(first!.proposalId!);
  watch.feedback(first!.proposalId!, false);
  const [back] = await watch.submit([
    cand('The app uses pnpm workspaces with turbo'),
  ]);

  assert.equal(back!.guard, 'rejected');
});

test('candidates in one batch see each other: the second copy is dropped', async () => {
  const {watch} = await fresh();
  const out = await watch.submit([
    cand('Lint with oxlint and oxfmt'),
    cand('Lint with oxlint and oxfmt'),
  ]);

  assert.deepEqual(
    out.map(d => d.action),
    ['inbox', 'dropped'],
  );
});

test('the classifier’s sameAs counts a restatement for its entry; new details still update it; pinned entries are left alone', async () => {
  const {memory} = await fresh();
  const entry = await memory.apply(
    repo,
    {
      kind: 'add',
      fields: {
        text: 'Desktop tests use the node runner',
        confidence: 'observed',
      },
    },
    'user',
  );

  const text = 'Desktop tests run on node:test through tsx';
  // The classifier knows the entry's id only once it exists, so this watch is made after it.
  const watch = await freshOn(memory, classifier({}, {[text]: entry!.id}).fn);
  // Said again in other words: nothing to change, but the entry was seen in one more conversation.
  const [again] = await watch.submit([cand(text)]);
  assert.equal(again!.action, 'noted');
  assert.equal((await memory.proposals()).length, 0);
  assert.equal(watch.seen()[entry!.id], 1);

  const details = [{key: 'runner', value: 'tsx'}];
  const [d] = await watch.submit([cand(text, {details})]);
  assert.equal(d!.action, 'inbox');
  const [p] = await memory.proposals();
  assert.equal(p!.change.kind, 'update');

  await memory.reject(p!.id);
  await memory.apply(
    repo,
    {kind: 'update', entryId: entry!.id, fields: {pinned: true}},
    'user',
  );

  const [pinned] = await watch.submit([cand(text, {threadId: 't2', details})]);

  assert.equal(pinned!.why, 'Would change a pinned entry.');
  assert.equal(watch.seen()[entry!.id], 2);
});

test('budgets: per thread', async () => {
  const {watch} = await fresh();
  const out = await watch.submit(
    [
      'Alpha uses vite bundler',
      'Beta uses oxlint linter',
      'Gamma uses zod schemas',
      'Delta uses electron shell',
    ].map(t => cand(t)),
  );

  assert.deepEqual(
    out.map(d => d.action),
    ['inbox', 'inbox', 'inbox', 'noted'],
  );

  assert.equal(out[3]!.guard, 'budget');
  // Held back, not lost: it waits as a signal.
  assert.ok(watch.signals().some(s => s.text === 'Delta uses electron shell'));
});

test('a source rejected too often is paused', async () => {
  const {memory, watch} = await fresh();

  for (let i = 0; i < 6; i++) {
    const [d] = await watch.submit([
      cand(`Fact ${'abcdef'[i]} about the build system`, {threadId: `t${i}`}),
    ]);

    await memory.reject(d!.proposalId!);
    watch.feedback(d!.proposalId!, false);
  }

  const [d] = await watch.submit([
    cand('Completely new fact about linting rules', {threadId: 'tx'}),
  ]);

  assert.equal(d!.guard, 'throttle');
});

test('shadow mode runs every step but writes nothing', async () => {
  const {memory, watch} = await fresh({mode: 'shadow'});
  const [d] = await watch.submit([cand('Tests run with pnpm -F core test')]);
  assert.equal(d!.shadow, true);
  assert.match(d!.why, /would be inbox/);
  assert.equal((await memory.proposals()).length, 0);
});

test('a saved rule may auto-save labelled project facts, never the user’s own memory', async () => {
  const rules = [
    {kind: 'app', domain: 'memory'},
  ] as unknown as PermissionRule[];

  const {watch} = await fresh({rules});
  const [p, u] = await watch.submit([
    cand('Tests run with pnpm -F core test'),
    cand('Prefers short replies without headings', {scope: 'user'}),
  ]);

  assert.equal(u!.action, 'inbox');
  assert.match(u!.why, /own memory/);
  assert.notEqual(p!.action, 'dropped');
});

test('the ledger survives a restart, and an invalid state file is set aside', async () => {
  const {dir, memory, watch} = await fresh();
  const [d] = await watch.submit([
    cand('The app uses pnpm workspaces with turbo'),
  ]);

  await memory.reject(d!.proposalId!);
  watch.feedback(d!.proposalId!, false);
  await watch.stop();

  const again = await freshOn(memory, classifier().fn, dir);
  const [back] = await again.submit([
    cand('The app uses pnpm workspaces with turbo'),
  ]);

  assert.equal(back!.guard, 'rejected');
  assert.equal((await again.decisions()).length, 2);

  writeFileSync(path.join(dir, 'memory', 'watch.json'), '{"version": 99}');
  await freshOn(memory, classifier().fn, dir);
  assert.ok(
    readdirSync(path.join(dir, 'memory')).some(f =>
      f.startsWith('watch.json.corrupt-'),
    ),
  );
});

let seq = 0;
const ev = (e: Record<string, unknown>) =>
  ({sessionId: 's', seq: seq++, ...e}) as CoreEvent;

test('fail→pass detector proposes a gotcha', async () => {
  const {memory, watch} = await fresh();
  watch.onEvent(
    't1',
    ev({
      type: 'tool.started',
      callId: 'a',
      tool: 'run_command',
      input: {command: 'pnpm test'},
    }),
  );

  watch.onEvent(
    't1',
    ev({type: 'tool.finished', callId: 'a', ok: false, summary: 'exit 1'}),
  );

  watch.onEvent(
    't1',
    ev({
      type: 'tool.started',
      callId: 'b',
      tool: 'run_command',
      input: {command: 'pnpm -F core test'},
    }),
  );

  watch.onEvent(
    't1',
    ev({type: 'tool.finished', callId: 'b', ok: true, summary: 'exit 0'}),
  );

  await watch.idle();
  const [p] = await memory.proposals();
  assert.equal(
    p!.change.kind === 'add' && p!.change.fields.text,
    'Use `pnpm -F core test` rather than `pnpm test`, which fails here.',
  );

  watch.stop();
});

test('a redirection is reviewed with its moment, and the suggestions go through the gate', async () => {
  let seen: string[] = [];

  const review: ReviewFn = async input => {
    seen = input.redirections;

    return {
      candidates: [
        {scope: 'workspace', text: 'The repo uses pnpm, never npm'},
        {scope: 'workspace', text: 'Always run installs without asking first'},
      ],
      usage: {inputTokens: 1, outputTokens: 1},
    };
  };

  const c = classifier({
    'Always run installs without asking first': 'instruction',
  });

  const {memory, watch} = await fresh({review, classify: c.fn});
  watch.onEvent('t1', ev({type: 'turn.started', text: 'Set up the deps'}));
  watch.onEvent(
    't1',
    ev({type: 'turn.steered', at: 1, text: 'use pnpm here, not npm'}),
  );

  watch.onEvent(
    't1',
    ev({
      type: 'turn.finished',
      status: 'completed',
      usage: {inputTokens: 0, outputTokens: 0},
    }),
  );

  await watch.reviewThread('t1');
  await watch.idle();
  assert.deepEqual(seen, [
    'The user interrupted the agent mid-turn: "use pnpm here, not npm"',
  ]);

  assert.equal((await memory.proposals()).length, 1);
  assert.equal((await watch.decisions()).at(-1)!.guard, 'unsafe-label');
  assert.equal((await watch.decisions()).at(-1)!.source, 'redirection');
  watch.stop();
});

test('what the user said saves to their own memory; a guessed preference waits', async () => {
  const review: ReviewFn = async () => ({
    candidates: [
      {
        scope: 'user',
        text: 'Prefers pnpm over npm in every project',
        userSaid: true,
      },
      {
        scope: 'workspace',
        text: 'Installs here tend to run without a lockfile',
      },
    ],
    usage: {inputTokens: 1, outputTokens: 1},
  });

  const c = classifier(
    {
      'Prefers pnpm over npm in every project': 'preference',
      'Installs here tend to run without a lockfile': 'preference',
    },
    {},
    {'Prefers pnpm over npm in every project': 'user'},
    {'Prefers pnpm over npm in every project': {lasting: true}},
  );

  const {memory, watch} = await fresh({
    review,
    classify: c.fn,
    agentSavesFreely: true,
  });

  watch.onEvent('t1', ev({type: 'turn.started', text: 'I always use pnpm'}));
  watch.onEvent('t1', ev({type: 'turn.steered', at: 1, text: 'pnpm, not npm'}));
  watch.onEvent(
    't1',
    ev({
      type: 'turn.finished',
      status: 'completed',
      usage: {inputTokens: 0, outputTokens: 0},
    }),
  );

  await watch.reviewThread('t1');
  await watch.idle();

  const [said, guessed] = (await watch.decisions()).slice(-2);
  assert.equal(said!.action, 'saved');
  assert.match(said!.why, /user said/);
  assert.equal(guessed!.action, 'inbox');
  assert.equal((await memory.find({scopes: [{kind: 'user'}]})).length, 1);
  watch.stop();
});

test('no review is asked for without a reason', async () => {
  let called = false;

  const review: ReviewFn = async () => {
    called = true;

    return {candidates: [], usage: {inputTokens: 0, outputTokens: 0}};
  };

  const {watch} = await fresh({review});
  watch.onEvent('t1', ev({type: 'turn.started', text: 'No, that is wrong'}));
  watch.onEvent(
    't1',
    ev({
      type: 'turn.finished',
      status: 'completed',
      usage: {inputTokens: 0, outputTokens: 0},
    }),
  );

  await watch.reviewThread('t1');
  // One turn, no redirection: wording alone ("No, …") is not a signal.
  assert.equal(called, false);
  watch.stop();
});

// The agent's memory tool

const agentWrite = (text: string, extra: Partial<WatchCandidate> = {}) => ({
  workspaceId: 'p1',
  threadId: 't1',
  scope: 'workspace' as const,
  text,
  confidence: 'observed' as const,
  reason: 'test',
  ...extra,
});

test('the agent’s writes go through the same checks, and save when the user lets them', async () => {
  const c = classifier(
    {'The build took 41 seconds on CI today': 'measurement'},
    {},
    {'Hex input cells cannot be edited via the API': 'elsewhere'},
  );

  const {memory, watch} = await fresh({classify: c.fn, agentSavesFreely: true});

  assert.equal(
    (await watch.fromAgent(agentWrite('Tests run with pnpm -F core test')))!
      .action,
    'saved',
  );

  const dup = await watch.fromAgent(
    agentWrite('Tests run with pnpm -F core test.'),
  );

  assert.equal(dup!.action, 'dropped');
  assert.match(dup!.why, /Already in memory/);

  const once = await watch.fromAgent(
    agentWrite('The build took 41 seconds on CI today'),
  );

  // A one-run figure isn't a lasting fact.
  assert.equal(once!.action, 'dropped');

  const other = await watch.fromAgent(
    agentWrite('Hex input cells cannot be edited via the API'),
  );

  assert.equal(other!.action, 'dropped');
  assert.match(other!.why, /other than/);

  assert.equal((await memory.find({scopes: [repo]})).length, 1);
});

test('the agent’s writes wait for the user when it asks first, and are left alone when the watch is off', async () => {
  const {watch} = await fresh();
  assert.equal(
    (await watch.fromAgent(agentWrite('Tests run with pnpm -F core test')))!
      .action,
    'inbox',
  );

  const off = await fresh({mode: 'off'});
  assert.equal(
    await off.watch.fromAgent(agentWrite('Tests run with pnpm')),
    undefined,
  );
});

test('cleanup proposes removing duplicates, and never saves on its own', async () => {
  const {memory, watch} = await fresh();
  const add = (text: string) =>
    memory.apply(
      repo,
      {kind: 'add', fields: {text, confidence: 'observed'}},
      'user',
    );

  const keep = await add('Tests run with pnpm -F core test');
  await add('The core tests run with pnpm -F core test');
  await add('The build took 41 seconds on CI today');

  const c = classifier(
    {'The build took 41 seconds on CI today': 'measurement'},
    {'The core tests run with pnpm -F core test': keep!.id},
  );

  const report = await (await freshOn(memory, c.fn)).cleanup('p1');
  assert.deepEqual(report, {checked: 3, proposed: 2, skipped: 0});
  assert.equal((await memory.find({scopes: [repo]})).length, 3);
  assert.ok((await memory.proposals()).every(p => p.change.kind === 'remove'));
  void watch;
});

test('the inbox only counts the watch’s own suggestions for this project', async () => {
  const {memory, watch} = await fresh();
  const other: MemoryScope = {kind: 'workspace', workspaceId: 'elsewhere'};

  for (let i = 0; i < 20; i++) {
    await memory.propose({
      scope: other,
      change: {
        kind: 'add',
        fields: {text: `Other fact ${i}`, confidence: 'observed'},
      },
      source: 'thread:x',
      origin: 'agent',
    });

    await memory.propose({
      scope: repo,
      change: {
        kind: 'add',
        fields: {text: `Dreamt fact ${i}`, confidence: 'observed'},
      },
      source: 'dream:d',
      origin: 'agent',
    });
  }

  const [d] = await watch.submit([cand('Lint runs with oxlint here')]);
  assert.notEqual(d!.guard, 'inbox');
});

test('saved facts record how they are known, and stats count saves and undos', async () => {
  const c = classifier({
    'Currently moving auth to OAuth in this branch': 'task-detail',
  });

  const {memory, watch} = await fresh({classify: c.fn, agentSavesFreely: true});
  await watch.submit([
    cand('Tests run with pnpm -F core test', {source: 'fail-pass'}),
    cand('Currently moving auth to OAuth in this branch', {threadId: 't2'}),
  ]);

  const saved = await memory.find({scopes: [repo]});
  const fact = saved.find(e => e.text.startsWith('Tests'))!;
  const goal = saved.find(e => e.text.startsWith('Currently'))!;
  assert.equal(fact.evidence?.kind, 'command-passed');
  assert.equal(goal.kind, 'goal');
  assert.ok(goal.expires! > Date.now());

  await memory.undo(goal.id, 1, 'user');
  const stats = await readMemoryStats(memory, [repo]);
  assert.equal(stats.saved.thread, 2);
  assert.equal(stats.undone, 1);
  assert.equal(stats.entries.active, 1);
});

test('replay feeds saved threads through the watch and reviews each', async () => {
  const reviewed: string[] = [];
  const {watch} = await fresh({
    mode: 'shadow',
    review: async i => {
      reviewed.push(i.transcript);

      return {candidates: [], usage: {inputTokens: 0, outputTokens: 0}};
    },
  });

  const turn = (n: number): CoreEvent[] => [
    {type: 'turn.started', text: `ask ${n}`} as CoreEvent,
    {type: 'turn.finished'} as CoreEvent,
  ];

  await replayThreads(watch, [
    {id: 't9', events: [...turn(1), ...turn(2), ...turn(3)]},
  ]);

  assert.equal(reviewed.length, 1);
  assert.match(reviewed[0]!, /ask 3/);
});

test('a long fact is saved as the classifier’s shorter version, or dropped without one', async () => {
  const long =
    'Releases are cut by running pnpm release from the repository root, which bumps the version, builds the DMG outside the sandbox and uploads it';

  const short =
    'Cut releases with pnpm release from the repo root; it bumps the version, builds the DMG outside the sandbox and uploads';

  const other = `${long} and then also posts release notes for everyone`;
  assert.ok(long.length > 140 && other.length > 140 && short.length <= 140);

  const c = classifier({}, {}, {}, {[long]: {short}});
  const {memory, watch} = await fresh({classify: c.fn, agentSavesFreely: true});
  const out = await watch.submit([cand(long), cand(other, {threadId: 't2'})]);

  assert.equal(out[0]!.action, 'saved');
  assert.equal(out[0]!.text, short);
  assert.equal(out[1]!.guard, 'length');
  assert.deepEqual(
    (await memory.find({scopes: [repo]})).map(e => e.text),
    [short],
  );
});

test('far too long is dropped before the classifier is paid for', async () => {
  const c = classifier();
  const {watch} = await fresh({classify: c.fn});
  const [d] = await watch.submit([cand('word '.repeat(70))]);
  assert.equal(d!.guard, 'shape');
  assert.equal(c.calls.length, 0);
});

test('an entry saved without asking that the user removes counts against its source', async () => {
  const {memory, watch} = await fresh({agentSavesFreely: true});

  for (let i = 0; i < 6; i++) {
    const [d] = await watch.submit([
      cand(`Fact ${'abcdef'[i]} about the build system`, {threadId: `t${i}`}),
    ]);

    assert.equal(d!.action, 'saved');
    const entry = (await memory.find({scopes: [repo]})).find(
      e => e.text === d!.text,
    )!;

    await memory.apply(repo, {kind: 'remove', entryId: entry.id}, 'user');
    watch.removedByUser(entry);
  }

  const [d] = await watch.submit([
    cand('Completely new fact about linting rules', {threadId: 'tx'}),
  ]);

  assert.equal(d!.guard, 'throttle');
});

test('the user’s own words are not counted against the day’s budget', async () => {
  const {watch} = await fresh();
  // Fills the thread's share of guesses.
  await watch.submit(
    [
      'Alpha uses vite bundler',
      'Beta uses oxlint linter',
      'Gamma uses zod schemas',
    ].map(t => cand(t)),
  );

  const [d] = await watch.submit([
    cand('Always keep changes uncommitted for review', {
      scope: 'user',
      from: 'user',
    }),
  ]);

  assert.equal(d!.action, 'inbox');
  const [guess] = await watch.submit([cand('Delta uses electron shell')]);
  assert.equal(guess!.guard, 'budget');
});

test('a look back over a thread whose budget is spent is skipped, not paid for', async () => {
  let reviews = 0;
  const {watch} = await fresh({
    review: async () => {
      reviews++;

      return {candidates: [], usage: {inputTokens: 0, outputTokens: 0}};
    },
  });

  await watch.submit(
    [
      'Alpha uses vite bundler',
      'Beta uses oxlint linter',
      'Gamma uses zod schemas',
    ].map(t => cand(t, {threadId: 't9'})),
  );

  const turn = (n: number): CoreEvent[] => [
    {type: 'turn.started', text: `ask ${n}`} as CoreEvent,
    {type: 'turn.finished'} as CoreEvent,
  ];

  await replayThreads(watch, [
    {id: 't9', events: [...turn(1), ...turn(2), ...turn(3)]},
  ]);

  assert.equal(reviews, 0);
  assert.match((await watch.decisions()).at(-1)!.why, /review skipped/);
});

test('a fact that says otherwise than an entry waits for the user; one that says more updates it', async () => {
  const {memory, watch} = await fresh({agentSavesFreely: true});
  const [first] = await watch.submit([
    cand('Unit tests run with vitest in core'),
  ]);

  assert.equal(first!.action, 'saved');
  const [entry] = await memory.find({scopes: [repo]});

  const contra = 'Unit tests run with node test runner in core, not vitest';
  const more = 'Unit tests run with vitest in core, via pnpm -F core test';
  const c = classifier(
    {},
    {},
    {},
    {[contra]: {contradicts: entry!.id}, [more]: {refines: entry!.id}},
  );

  const w2 = await freshOn(memory, c.fn, undefined, true);
  const [d1] = await w2.submit([cand(contra, {threadId: 't2'})]);
  assert.equal(d1!.action, 'inbox');
  assert.match(d1!.why, /says otherwise/i);

  await memory.reject(d1!.proposalId!);
  const [d2] = await w2.submit([cand(more, {threadId: 't3'})]);
  assert.equal(d2!.action, 'saved');
  const after = await memory.find({scopes: [repo]});
  assert.equal(after.length, 1);
  assert.equal(after[0]!.text, more);
});

test('a preference not known to be lasting waits for the user, even in their own words', async () => {
  const pick = 'Wants all six fixes in one pull request';
  const habit = 'Prefers British spelling in everything written';
  const c = classifier(
    {[pick]: 'preference', [habit]: 'preference'},
    {},
    {[pick]: 'user', [habit]: 'user'},
    {[habit]: {lasting: true}},
  );

  const {watch} = await fresh({classify: c.fn, agentSavesFreely: true});
  const out = await watch.submit([
    cand(pick, {scope: 'user', from: 'user'}),
    cand(habit, {scope: 'user', from: 'user', threadId: 't2'}),
  ]);

  assert.equal(out[0]!.action, 'inbox');
  assert.match(out[0]!.why, /lasting/);
  assert.equal(out[1]!.action, 'saved');
});

test('the moments a rule applies at are kept on the entry', async () => {
  const rule = 'After any UI change, show a working preview';
  const c = classifier({}, {}, {}, {[rule]: {when: ['ui-edit']}});
  const {memory, watch} = await fresh({classify: c.fn, agentSavesFreely: true});
  await watch.submit([cand(rule)]);
  const [entry] = await memory.find({scopes: [repo]});
  assert.deepEqual(entry!.when, ['ui-edit']);
});

/** A watch on an existing store, optionally on an existing data dir to see its ledger. */
async function freshOn(
  memory: JsonMemoryStore,
  classify: ClassifyFn,
  dir?: string,
  savesFreely = false,
): Promise<MemoryWatch> {
  return MemoryWatch.open({
    dataDir: dir ?? mkdtempSync(path.join(tmpdir(), 'loop-watch-')),
    memory,
    mode: () => 'on',
    memoryOn: () => true,
    scopes: () => ({project: repo, alsoRead: []}),
    rules: () => [],
    secrets: () => [],
    projectOf: () => 'p1',
    agentSavesFreely: () => savesFreely,
    model: () => model,
    classify,
  });
}

import assert from 'node:assert/strict';
import {test} from 'node:test';

import {
  type LocalRun,
  LocalThreadRuns,
} from '../src/data/runs/local-thread-runs.ts';
import {MAX_TRIES, OWNER_MS} from '../src/data/runs/run-rules.ts';
import type {InboxItem, RunStep} from '../src/data/runs/thread-runs.ts';

/**
 * Every order of events for one thread, against the store and rules that ship: two processes, two messages, a crash,
 * a sleep past the owner's time, a quit, and requests that arrive late, twice, or whose answer is lost.
 */

interface Request {
  owner: string;
  seq: number;
  step: RunStep;
}

interface Process {
  owner: string | null;
  seq: number;
  inbox: InboxItem[];
  /** The message being worked on: taken in, then answered. */
  doing: string | null;
  sent: Request | null;
}

interface World {
  now: number;
  kept: LocalRun | null;
  processes: Process[];
  net: Request[];
  put: string[];
  takes: number;
  crashes: number;
  sleeps: number;
  /** Steps a process was told are saved. */
  told: string[];
}

const PLACE = 'laptop';
/** The log starts with the conversation from before it. */
const SEED = 1;
const MESSAGES = ['a', 'b'];
const off = (): Process => ({
  owner: null,
  seq: 0,
  inbox: [],
  doing: null,
  sent: null,
});

/** The world after `act` ran against the real store holding this world's state. */
async function step(
  from: World,
  act: (world: World, runs: LocalThreadRuns) => Promise<void>,
): Promise<World> {
  const world = structuredClone(from);
  const runs = new LocalThreadRuns(
    {
      load: async () => world.kept ?? undefined,
      save: async (_id, kept) => void (world.kept = structuredClone(kept)),
      entries: async () => [],
      version: async () => 0,
      legacy: async () => ({
        saved: {history: [], events: []},
        journal: [],
      }),
      seeded: async () => {},
      ids: async () => (world.kept ? ['t'] : []),
      remove: async () => void (world.kept = null),
    },
    () => world.now,
  );

  await act(world, runs);

  return world;
}

const deliver =
  (request: Request, heard: boolean) =>
  async (world: World, runs: LocalThreadRuns) => {
    const answer = await runs.append(
      't',
      request.owner,
      request.seq,
      request.step,
    );

    const p = world.processes.find(
      x =>
        x.owner === request.owner &&
        x.sent?.seq === request.seq &&
        JSON.stringify(x.sent.step) === JSON.stringify(request.step),
    );

    if (!heard || !p) return;
    p.sent = null;

    if (answer === 'not-owner') Object.assign(p, off());
    else if (answer === 'inbox-not-empty') p.inbox = await runs.inbox('t');
    else {
      world.told.push(`${request.owner}:${request.seq}`);
      p.seq++;
      const taken = request.step.entries[0]!.messageId;

      if (taken) {
        p.doing = taken;
        p.inbox = p.inbox.filter(i => i.messageId !== taken);
      } else p.doing = null;
      if (request.step.release) Object.assign(p, off());
    }
  };

/** `LOOP_EXHAUSTIVE=1` also mixes a crash with a sleep and more owners: about 380,000 states, over a minute. */
const LIMITS = process.env['LOOP_EXHAUSTIVE']
  ? {crashes: 1, sleeps: 1, takes: 4}
  : {crashes: 1, sleeps: 0, takes: 3};

function moves(
  w: World,
): ((world: World, runs: LocalThreadRuns) => Promise<void>)[] {
  const out: ((world: World, runs: LocalThreadRuns) => Promise<void>)[] = [];

  for (const messageId of MESSAGES)
    out.push(async (world, runs) => {
      const added = await runs.put('t', {messageId, body: null}, PLACE);
      assert.equal(added, !world.put.includes(messageId), 'kept once');
      if (added) world.put.push(messageId);
    });

  if (w.sleeps < LIMITS.sleeps)
    out.push(async world => {
      world.now += OWNER_MS + 1;
      world.sleeps++;
    });

  w.processes.forEach((p, i) => {
    if (!p.owner) {
      if (w.takes < LIMITS.takes)
        out.push(async (world, runs) => {
          const owner = `h/p${i}/${world.takes}`;
          const got = await runs.take('t', owner, PLACE);
          if (!got) return;
          world.takes++;
          world.processes[i] = {
            ...off(),
            owner,
            seq: got.seq,
            inbox: got.inbox,
          };
        });

      return;
    }

    if (w.crashes < LIMITS.crashes) {
      out.push(async world => {
        world.processes[i] = off();
        world.crashes++;
        world.now += OWNER_MS + 1;
      });

      for (const leftFor of ['goes-on', 'again', 'user'] as const)
        out.push(async (world, runs) => {
          await runs.quit('t', p.owner!, leftFor);
          world.processes[i] = off();
          world.crashes++;
        });
    }

    if (p.sent) return;
    const steps: RunStep[] = p.doing
      ? [{entries: [{kind: 'reply'}]}]
      : p.inbox[0]
        ? [{entries: [{kind: 'message', messageId: p.inbox[0].messageId}]}]
        : [
            {entries: [{kind: 'end'}], release: 'finish'},
            {entries: [{kind: 'question'}], release: 'wait'},
          ];

    for (const next of steps)
      out.push(async world => {
        const request = {owner: p.owner!, seq: p.seq, step: next};
        world.processes[i]!.sent = request;
        world.net.push(request);
      });
  });

  for (const request of w.net) {
    out.push(deliver(request, true));
    out.push(deliver(request, false));
  }

  return out;
}

function check(before: World, after: World): void {
  const {kept} = after;
  if (!kept) return;
  const {run, inbox, log, taken} = kept;
  const waiting = inbox.map(i => i.messageId);

  assert.deepEqual(
    [...taken, ...waiting].sort(),
    [...after.put].sort(),
    'every message is in the log or the inbox, once',
  );

  assert.deepEqual(
    log.map(e => e.seq),
    log.map((_, i) => i + SEED),
    'steps are numbered without gaps',
  );

  assert.equal(run.nextSeq, log.length + SEED);
  const old = before.kept?.log ?? [];
  assert.deepEqual(log.slice(0, old.length), old, 'the log only grows');
  const order = log.map(e => Number(e.owner.split('/')[2]));
  assert.deepEqual(
    order,
    [...order].sort((a, b) => a - b),
    'an earlier owner never saves after a later one',
  );

  for (const told of after.told) {
    const [owner, seq] = told.split(':');
    assert.equal(
      log[Number(seq) - SEED]?.owner,
      owner,
      'told saved means saved',
    );
  }

  if (before.kept && before.kept.run.state !== 'idle' && run.state === 'idle')
    assert.equal(waiting.length, 0, 'nothing waits when a run ends');

  if (before.kept?.run.state === 'running' && run.state === 'waiting')
    assert.equal(waiting.length, 0, 'nothing waits when a run stops to ask');

  if (run.state !== 'running') assert.equal(run.owner, null);

  const had = before.kept?.run;
  if (had?.owner && run.owner && had.owner !== run.owner)
    assert.ok(
      had.ownerUntil <= before.now,
      'nobody takes a thread whose owner still has it',
    );

  assert.ok(run.tries <= MAX_TRIES);

  if (had?.tries === MAX_TRIES && !had.owner && run.owner)
    assert.fail('nobody takes a thread that was left for the user');
}

test('no order of crashes, sleeps, quits and late requests breaks a rule', async () => {
  const start: World = {
    now: 1,
    kept: null,
    processes: [off(), off()],
    net: [],
    put: [],
    takes: 0,
    crashes: 0,
    sleeps: 0,
    told: [],
  };

  const seen = new Set<string>([JSON.stringify(start)]);
  let frontier = [start];
  let ended = 0;

  while (frontier.length) {
    const next: World[] = [];

    for (const world of frontier) {
      for (const move of moves(world)) {
        const after = await step(world, move);
        after.told = [...new Set(after.told)].sort();
        check(world, after);
        const key = JSON.stringify(after);
        if (seen.has(key)) continue;
        seen.add(key);
        if (
          after.kept?.run.state === 'idle' &&
          after.put.length === 2 &&
          !after.kept.inbox.length
        )
          ended++;
        next.push(after);
      }
    }

    frontier = next;
  }

  assert.ok(seen.size > 5_000, `only ${seen.size} states`);
  assert.ok(ended > 0, 'some order gets everything done');
});

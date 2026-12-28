/**
 * The rules for who may run a thread and what they may save. Every storage type applies these same functions to the
 * thread's row while holding it, so there is one copy of the rules to get right. They are pure: the tests try every
 * order of events against them, and `docs/design/durable-threads/DurableThreads.tla` checks the protocol around them.
 */

/** How long an owner keeps a thread without renewing or saving. */
export const OWNER_MS = 30_000;

/** Times a thread is picked up again without a new message before it waits for the user. */
export const MAX_TRIES = 5;

/** A thread cut off longer ago than this waits for the user instead of going on by itself. */
export const DESKTOP_PICKUP_MS = 60 * 60_000;
export const CLOUD_PICKUP_MS = 24 * 60 * 60_000;

export const pickupMs = (place: string): number =>
  place === 'cloud' ? CLOUD_PICKUP_MS : DESKTOP_PICKUP_MS;

/**
 * How a thread is let go of in the middle of a run: it `goes-on` by itself and this try doesn't count, it's tried
 * `again` until its tries are used up, or it waits for the `user`.
 */
export type LeftFor = 'goes-on' | 'again' | 'user';

/** `waiting`: a question is open and nobody runs the thread, until something arrives in its inbox. */
export type RunState = 'idle' | 'running' | 'waiting';

/** Who runs a thread, and how far its log goes. */
export interface ThreadRun {
  /** `<host>/<process>/<run>`, new for every take; null when nobody has it. */
  owner: string | null;
  ownerUntil: number;
  state: RunState;
  tries: number;
  /** Which computer runs it: a host's id, or `cloud`. */
  place: string;
  nextSeq: number;
  /** The entries before this one are in the saved conversation too. */
  foldedSeq: number;
  lastAt: number;
}

export type Refusal = 'not-owner' | 'inbox-not-empty';

export const newRun = (place: string): ThreadRun => ({
  owner: null,
  ownerUntil: 0,
  state: 'idle',
  tries: 0,
  place,
  nextSeq: 0,
  foldedSeq: 0,
  lastAt: 0,
});

/** The host part of an owner's name. */
export const hostOf = (owner: string): string => owner.split('/')[0]!;

export const isLive = (run: ThreadRun, now: number): boolean =>
  run.owner !== null && run.ownerUntil > now;

/**
 * Something new for the thread's inbox. It gives the thread its tries back, and a message moves a thread nobody runs to
 * where it came from; an answer or a stop is for the turn where it is. Null when there is no turn for those.
 */
export function onPut(
  run: ThreadRun,
  item: {place: string; stops: boolean; inboxEmpty: boolean},
  now: number,
): ThreadRun | null {
  if (item.stops && run.state === 'idle' && item.inboxEmpty) return null;

  return {
    ...run,
    tries: 0,
    lastAt: now,
    place: isLive(run, now) || item.stops ? run.place : item.place,
  };
}

/** The run after `owner` takes the thread, or null when it can't. */
export function onTake(
  run: ThreadRun,
  claim: {owner: string; place: string; inboxEmpty: boolean},
  now: number,
): ThreadRun | null {
  if (isLive(run, now) || run.place !== claim.place) return null;
  if (run.tries >= MAX_TRIES) return null;
  if (claim.inboxEmpty && run.state !== 'running') return null;

  return {
    ...run,
    owner: claim.owner,
    ownerUntil: now + OWNER_MS,
    state: 'running',
    tries: run.tries + 1,
  };
}

/** Whether `asker` may take an item back: only the owner knows whether its turn has read it already. */
export const canWithdraw = (
  run: ThreadRun,
  item: {held: boolean},
  asker?: string,
): boolean => item.held || run.owner === null || run.owner === asker;

/** An owner whose time ran out still renews, as long as nobody took over. */
export function onRenew(
  run: ThreadRun,
  owner: string,
  now: number,
): ThreadRun | null {
  return run.owner === owner ? {...run, ownerUntil: now + OWNER_MS} : null;
}

/**
 * The run after `owner` saves its step number `seq`. `savedBy` is who saved that step, if anyone did: the same owner
 * sending it again, because the answer got lost, is told it's saved even when that step gave the thread up.
 */
export function onAppend(
  run: ThreadRun,
  step: {
    owner: string;
    seq: number;
    savedBy: string | null;
    entries: number;
    /** How the step lets the thread go: the turn is over, or it stops at a question. */
    release?: 'finish' | 'wait';
    inboxEmpty: boolean;
  },
  now: number,
): ThreadRun | 'saved-before' | Refusal {
  if (step.savedBy === step.owner) return 'saved-before';
  if (run.owner !== step.owner || step.seq !== run.nextSeq) return 'not-owner';
  if (step.release && !step.inboxEmpty) return 'inbox-not-empty';
  const nextSeq = run.nextSeq + step.entries;
  const saved = {...run, nextSeq, lastAt: now};
  if (!step.release)
    return {...saved, ownerUntil: now + OWNER_MS, state: 'running'};
  const free = {...saved, owner: null, ownerUntil: 0, tries: 0};

  return step.release === 'wait'
    ? {...free, state: 'waiting'}
    : {...free, state: 'idle', foldedSeq: nextSeq};
}

/** The run after a change to a thread that nobody runs, such as a rewind; null when somebody does. */
export function onIdleAppend(
  run: ThreadRun,
  entries: number,
  now: number,
): ThreadRun | null {
  if (run.owner !== null || run.state !== 'idle') return null;
  const nextSeq = run.nextSeq + entries;

  return {...run, nextSeq, foldedSeq: nextSeq, lastAt: now};
}

/**
 * The run after an app from before logs replaced the saved conversation, which it may while nobody has the thread. It
 * knew nothing of a turn left open here, so the conversation goes on from what it saved.
 */
export const onReplaced = (run: ThreadRun): ThreadRun => ({
  ...run,
  owner: null,
  ownerUntil: 0,
  state: 'idle',
  foldedSeq: run.nextSeq,
});

/** The run after the log takes in what an app from before logs left: the saved conversation, and maybe an open turn. */
export function onSeed(
  run: ThreadRun,
  seed: {entries: number; open: boolean},
): ThreadRun {
  const nextSeq = run.nextSeq + seed.entries;

  return seed.open
    ? {...run, nextSeq, state: 'running'}
    : {...run, nextSeq, foldedSeq: nextSeq};
}

/** Whether the log has yet to take in what an app from before logs left. */
export const needsSeed = (run: ThreadRun, journaled: boolean): boolean =>
  run.nextSeq === 0 ||
  (journaled && run.owner === null && run.state === 'idle');

/** The run after its owner lets it go in the middle. Without tries left it waits until the user sends something. */
export function onQuit(
  run: ThreadRun,
  owner: string,
  leftFor: LeftFor,
): ThreadRun | null {
  if (run.owner !== owner) return null;
  const tries = {
    'goes-on': Math.max(0, run.tries - 1),
    again: run.tries,
    user: MAX_TRIES,
  }[leftFor];

  return {...run, owner: null, ownerUntil: 0, tries};
}

/** Whether a cut-off run was left for the user: they quit, it was picked up too often, or it's too long ago. */
export const gaveUp = (
  run: ThreadRun,
  maxAgeMs: number,
  now: number,
): boolean =>
  run.state === 'running' &&
  !isLive(run, now) &&
  (run.tries >= MAX_TRIES || run.lastAt <= now - maxAgeMs);

/** Whether somebody should pick the thread up: it was cut off lately, or a message waits that nobody is running. */
export function needsPickup(
  run: ThreadRun,
  look: {place: string; inboxEmpty: boolean; maxAgeMs: number},
  now: number,
): boolean {
  if (run.place !== look.place || isLive(run, now) || run.tries >= MAX_TRIES)
    return false;

  return (
    !look.inboxEmpty ||
    (run.state === 'running' && run.lastAt > now - look.maxAgeMs)
  );
}

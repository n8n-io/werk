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

/** `waiting`: the owner asked the user something. If it dies there, the thread stays put until somebody writes. */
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
  lastAt: 0,
});

/** The host part of an owner's name. */
export const hostOf = (owner: string): string => owner.split('/')[0]!;

export const isLive = (run: ThreadRun, now: number): boolean =>
  run.owner !== null && run.ownerUntil > now;

/**
 * Something new for the thread's inbox. A new message gives the thread its tries back and, when nobody is running it,
 * moves it to where the message came from. Null when there is nothing to stop.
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
    place: isLive(run, now) ? run.place : item.place,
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
    asking: boolean;
    finish: boolean;
    inboxEmpty: boolean;
  },
  now: number,
): ThreadRun | 'saved-before' | Refusal {
  if (step.savedBy === step.owner) return 'saved-before';
  if (run.owner !== step.owner || step.seq !== run.nextSeq) return 'not-owner';
  if (step.finish && !step.inboxEmpty) return 'inbox-not-empty';
  const saved = {...run, nextSeq: run.nextSeq + 1, lastAt: now};

  return step.finish
    ? {...saved, owner: null, ownerUntil: 0, state: 'idle', tries: 0}
    : {
        ...saved,
        ownerUntil: now + OWNER_MS,
        state: step.asking ? 'waiting' : 'running',
      };
}

/** The app quits in the middle of a run: the thread is left to be picked up, and this try doesn't count. */
export function onQuit(run: ThreadRun, owner: string): ThreadRun | null {
  return run.owner === owner
    ? {...run, owner: null, ownerUntil: 0, tries: Math.max(0, run.tries - 1)}
    : null;
}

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

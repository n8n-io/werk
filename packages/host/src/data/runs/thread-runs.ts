import type {LogEntry} from './log-entry';
import {isLive, type LeftFor, type Refusal, type ThreadRun} from './run-rules';

/** Something for a thread's owner: a message, an answer or a stop, from any device. */
export interface InboxItem {
  messageId: string;
  body: unknown;
  /** Kept for later, such as a queued message: it doesn't start a run or hold up the end of one. */
  held?: boolean;
  /** Only stops what is running; dropped when nothing is. */
  stops?: boolean;
}

/** One step of a run, saved whole or not at all. Inbox items its entries took in leave the inbox with it. */
export interface RunStep {
  entries: LogEntry[];
  /** The step lets the thread go: the turn is over, or it stops at a question. */
  release?: 'finish' | 'wait';
}

/**
 * Who may replace a saved conversation: the thread's owner, or anyone who saw its latest version while nobody has it.
 * `betweenTurns` is for a copy from elsewhere, which knows nothing of a turn that waits or was cut off here.
 */
export type ThreadWriter =
  | {owner: string}
  | {version: number; betweenTurns?: true};

/** Somebody else runs the thread or saved it since: what this process has of it is out of date. */
export class ThreadMovedError extends Error {
  readonly code = 'THREAD_MOVED';

  constructor(readonly threadId: string) {
    super('This thread was continued somewhere else.');
  }
}

/**
 * A thread's runs: one owner at a time saves its steps in order, and everyone else leaves things in its inbox. Each call
 * is one transaction.
 */
export interface ThreadRuns {
  /**
   * Leaves an item for the thread; whether that changed anything. The same `messageId` is taken in once, however often
   * it's sent. Until then, sending an item kept for later again replaces it, and sends it for real without `held`.
   */
  put(id: string, item: InboxItem, place: string): Promise<boolean>;
  /** Takes the thread for `owner`; null when somebody has it or there's nothing to do. */
  take(
    id: string,
    owner: string,
    place: string,
  ): Promise<{seq: number; inbox: InboxItem[]} | null>;
  /** Keeps the thread, and says whether something waits in its inbox; null when it was lost. */
  renew(id: string, owner: string): Promise<{waiting: boolean} | null>;
  append(
    id: string,
    owner: string,
    seq: number,
    step: RunStep,
  ): Promise<'saved' | Refusal>;
  /** Changes a thread nobody runs, last seen at `version`; whether it could. */
  appendIdle(id: string, version: number, entry: LogEntry): Promise<boolean>;
  /** The log's entries that the saved conversation doesn't hold yet, in order. */
  entries(id: string): Promise<LogEntry[]>;
  /** Leaves the thread in the middle of a run. */
  quit(id: string, owner: string, leftFor: LeftFor): Promise<void>;
  /** The items waiting, in order. */
  inbox(id: string): Promise<InboxItem[]>;
  /**
   * Takes back an item nobody took in yet; whether it could. While somebody has the thread, only that `owner` can, unless
   * the item is kept for later.
   */
  withdraw(id: string, messageId: string, owner?: string): Promise<boolean>;
  run(id: string): Promise<ThreadRun | null>;
  /** Threads at `place` that somebody should pick up. */
  work(place: string, maxAgeMs: number): Promise<string[]>;
  /** The threads whose turn is open, wherever they run: running, cut off or waiting for an answer. */
  open(): Promise<{id: string; run: ThreadRun}[]>;
  /** Threads at `place` with items kept for later. */
  heldIds(place: string): Promise<string[]>;
  /** Lets go of what `process`, named as in an owner, was running; only for a host that knows it is gone. */
  disown(process: string): Promise<void>;
}

export const tookIn = (entries: readonly LogEntry[]): string[] =>
  entries.flatMap(e => (e.messageId === undefined ? [] : [e.messageId]));

export const inboxEmpty = (items: readonly InboxItem[]): boolean =>
  items.every(i => i.held);

/** Whether somebody runs the thread right now. */
export async function isRunning(
  runs: Pick<ThreadRuns, 'run'>,
  id: string,
): Promise<boolean> {
  const run = await runs.run(id);

  return run !== null && isLive(run, Date.now());
}

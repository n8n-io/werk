import {randomUUID} from 'node:crypto';

import type {LogEntry} from '../data/runs/log-entry';
import {OWNER_MS} from '../data/runs/run-rules';
import {
  type InboxItem,
  type RunStep,
  ThreadMovedError,
  type ThreadRuns,
} from '../data/runs/thread-runs';

export interface RunTiming {
  renewMs: number;
  /** How long a save is tried again when storage can't be reached. */
  patienceMs: number;
}

const TIMING: RunTiming = {renewMs: OWNER_MS / 3, patienceMs: OWNER_MS};

interface HeldRun {
  owner: string;
  seq: number;
  timer: ReturnType<typeof setInterval>;
  /** Steps save one after the other. */
  last: Promise<unknown>;
  /** Inbox items the conversation took in, to be saved with the next step. */
  took: LogEntry[];
}

/** The threads this process runs: takes them, keeps them while it works, and finds out when one is lost. */
export class RunKeeper {
  private readonly process = randomUUID();
  private readonly held = new Map<string, HeldRun>();
  private readonly timing: RunTiming;

  constructor(
    private readonly deps: {
      runs: ThreadRuns;
      host: string;
      /** Where this host's threads run: its own id, or `cloud`. */
      place: string;
      /** Somebody else has the thread now; nothing this process does to it counts any more. */
      onLost(id: string): void;
      /** Something waits in the inbox of a thread this process runs. */
      onArrived(id: string): void;
      timing?: Partial<RunTiming>;
    },
  ) {
    this.timing = {...TIMING, ...deps.timing};
  }

  owner(id: string): string | undefined {
    return this.held.get(id)?.owner;
  }

  put(id: string, item: InboxItem): Promise<boolean> {
    return this.deps.runs.put(id, item, this.deps.place);
  }

  /** Takes the thread unless this process has it already; false when somebody else has it or there's nothing to do. */
  async take(id: string): Promise<boolean> {
    if (this.held.has(id)) return true;
    const {runs, host, place} = this.deps;
    const owner = `${host}/${this.process}/${randomUUID()}`;

    const seq = await this.patiently(async () => {
      const taken = await runs.take(id, owner, place);
      if (taken) return taken.seq;
      // It's ours after all when an earlier try took it and only the answer got lost.
      const run = await runs.run(id);

      return run?.owner === owner ? run.nextSeq : null;
    });

    if (seq === null) return false;
    const timer = setInterval(() => void this.check(id), this.timing.renewMs);
    timer.unref?.();
    this.held.set(id, {owner, seq, timer, last: Promise.resolve(), took: []});

    return true;
  }

  /** The conversation took this item in: it leaves the inbox with the next step saved. */
  takeIn(
    id: string,
    messageId: string,
    kind: 'message' | 'answer' | 'stop' = 'message',
  ): void {
    const took = this.held.get(id)?.took;
    if (took && !took.some(e => e.messageId === messageId))
      took.push({kind, messageId});
  }

  /**
   * Saves a step; false when it would let the thread go and something still waits in the inbox. Throws when the thread was
   * lost, or storage stayed out of reach: either way this process no longer runs it.
   */
  append(id: string, step: RunStep): Promise<boolean> {
    const run = this.held.get(id);
    if (!run) return Promise.reject(new ThreadMovedError(id));

    const save = async (): Promise<boolean> => {
      if (this.held.get(id) !== run) throw new ThreadMovedError(id);
      const took = [...run.took];
      const full = {...step, entries: [...took, ...step.entries]};
      let result: Awaited<ReturnType<ThreadRuns['append']>>;

      try {
        result = await this.patiently(() =>
          this.deps.runs.append(id, run.owner, run.seq, full),
        );
      } catch (err) {
        // Left alone, its time runs out and whoever can reach storage picks it up.
        this.drop(id);
        throw err;
      }

      if (result === 'inbox-not-empty') return false;

      if (result === 'not-owner') {
        this.lose(id, run);
        throw new ThreadMovedError(id);
      }

      run.seq += full.entries.length;
      run.took = run.took.filter(e => !took.includes(e));
      if (step.release) this.drop(id);

      return true;
    };

    const next = run.last.then(save, save);
    run.last = next.catch(() => {});

    return next;
  }

  /** Renews now, which also tells whether the thread was lost or something arrived for it. */
  async check(id: string): Promise<void> {
    const run = this.held.get(id);
    if (!run) return;
    let kept: Awaited<ReturnType<ThreadRuns['renew']>>;

    try {
      kept = await this.deps.runs.renew(id, run.owner);
    } catch {
      return;
    }

    if (this.held.get(id) !== run) return;
    if (!kept) this.lose(id, run);
    else if (kept.waiting) this.deps.onArrived(id);
  }

  checkAll(): void {
    for (const id of this.held.keys()) void this.check(id);
  }

  /** Stops keeping the thread, without a word to storage. */
  drop(id: string): void {
    const run = this.held.get(id);
    if (!run) return;
    clearInterval(run.timer);
    this.held.delete(id);
  }

  /** Leaves every thread for the next start to pick up. */
  async quit(): Promise<void> {
    await Promise.allSettled([...this.held.keys()].map(id => this.quitOne(id)));
  }

  async quitOne(id: string): Promise<void> {
    const run = this.held.get(id);
    if (!run) return;
    await run.last;
    this.drop(id);
    await this.deps.runs.quit(id, run.owner);
  }

  /** Tries again for a while when storage can't be reached. Losing the thread is an answer, not a failure. */
  async patiently<T>(work: () => Promise<T>): Promise<T> {
    const deadline = Date.now() + this.timing.patienceMs;

    for (let wait = 100; ; wait = Math.min(wait * 2, 2_000)) {
      try {
        return await work();
      } catch (err) {
        if (err instanceof ThreadMovedError || Date.now() + wait > deadline)
          throw err;
        await new Promise(resolve => setTimeout(resolve, wait));
      }
    }
  }

  private lose(id: string, run: HeldRun): void {
    if (this.held.get(id) !== run) return;
    this.drop(id);
    this.deps.onLost(id);
  }
}

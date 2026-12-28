import {randomUUID} from 'node:crypto';

import {type LeftFor, OWNER_MS} from '../data/runs/run-rules';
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
}

/** The threads this process runs: takes them, keeps them while it works, and finds out when one is lost. */
export class RunKeeper {
  private readonly process: string;
  private readonly held = new Map<string, HeldRun>();
  private readonly taking = new Map<string, Promise<boolean>>();
  private readonly timing: RunTiming;

  constructor(
    private readonly deps: {
      runs: ThreadRuns;
      host: string;
      process?: string;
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
    this.process = deps.process ?? randomUUID();
  }

  /** Whether this process runs any thread, also one that only waits for an answer to a script. */
  get busy(): boolean {
    return this.held.size > 0;
  }

  owner(id: string): string | undefined {
    return this.held.get(id)?.owner;
  }

  /** The log entry this process writes next in a thread it runs. */
  nextSeq(id: string): number | undefined {
    return this.held.get(id)?.seq;
  }

  put(id: string, item: InboxItem): Promise<boolean> {
    return this.deps.runs.put(id, item, this.deps.place);
  }

  /** Takes the thread unless this process has it already; false when somebody else has it or there's nothing to do. */
  take(id: string): Promise<boolean> {
    if (this.held.has(id)) return Promise.resolve(true);
    const inFlight = this.taking.get(id);
    if (inFlight) return inFlight;

    const p = (async () => {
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
      this.held.set(id, {owner, seq, timer, last: Promise.resolve()});

      return true;
    })().finally(() => {
      this.taking.delete(id);
    });

    this.taking.set(id, p);

    return p;
  }

  /**
   * Saves a step and gives the log's next entry; null when it would let the thread go and something still waits in the
   * inbox. Throws when the thread was lost, or storage stayed out of reach: either way this process no longer runs it.
   */
  append(id: string, step: RunStep): Promise<number | null> {
    const run = this.held.get(id);
    if (!run) return Promise.reject(new ThreadMovedError(id));

    const save = async (): Promise<number | null> => {
      if (this.held.get(id) !== run) throw new ThreadMovedError(id);
      let result: Awaited<ReturnType<ThreadRuns['append']>>;

      try {
        result = await this.patiently(() =>
          this.deps.runs.append(id, run.owner, run.seq, step),
        );
      } catch (err) {
        // Left alone, its time runs out and whoever can reach storage picks it up.
        this.lose(id, run);
        throw err;
      }

      if (result === 'inbox-not-empty') return null;

      if (result === 'not-owner') {
        this.lose(id, run);
        throw new ThreadMovedError(id);
      }

      run.seq += step.entries.length;
      if (step.release) this.drop(id, run);

      return run.seq;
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
  drop(id: string, expected?: HeldRun): void {
    const run = this.held.get(id);
    if (!run || (expected && run !== expected)) return;
    clearInterval(run.timer);
    this.held.delete(id);
  }

  /** Leaves every thread. */
  async quit(leftFor: (id: string) => LeftFor): Promise<void> {
    await Promise.allSettled(
      [...this.held.keys()].map(id => this.quitOne(id, leftFor(id))),
    );
  }

  async quitOne(id: string, leftFor: LeftFor): Promise<void> {
    const run = this.held.get(id);
    if (!run) return;
    await run.last;
    if (this.held.get(id) !== run) return;
    this.drop(id, run);
    await this.deps.runs.quit(id, run.owner, leftFor);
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
    this.drop(id, run);
    this.deps.onLost(id);
  }
}

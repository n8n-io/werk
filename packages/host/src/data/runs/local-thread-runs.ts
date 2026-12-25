import {
  isLive,
  needsPickup,
  newRun,
  onAppend,
  onPut,
  onQuit,
  onRenew,
  onTake,
  type Refusal,
  type ThreadRun,
} from './run-rules';
import {
  type InboxItem,
  inboxEmpty,
  type RunStep,
  ThreadMovedError,
  type ThreadRuns,
  type ThreadWriter,
} from './thread-runs';

/** All that's kept of one thread's runs. */
export interface LocalRun {
  run: ThreadRun;
  inbox: InboxItem[];
  /** The items steps took in, to know one that's sent again. */
  taken: string[];
  /** Who saved each step. */
  log: {seq: number; owner: string}[];
}

/** Where local runs keep a thread's state and its steps. */
export interface LocalRunStore {
  load(id: string): Promise<LocalRun | undefined>;
  save(id: string, kept: LocalRun, step?: RunStep): Promise<void>;
  ids(): Promise<string[]>;
  remove(id: string): Promise<void>;
}

/** Runs for storage only this process writes, in memory or in files. */
export class LocalThreadRuns implements ThreadRuns {
  private readonly turns = new Map<string, Promise<unknown>>();

  constructor(
    private readonly store: LocalRunStore,
    private readonly now: () => number = () => Date.now(),
  ) {}

  put(id: string, item: InboxItem, place: string): Promise<boolean> {
    return this.exclusive(id, async () => {
      const kept = (await this.store.load(id)) ?? {
        run: newRun(place),
        inbox: [],
        taken: [],
        log: [],
      };

      const at = kept.inbox.findIndex(i => i.messageId === item.messageId);
      if (kept.taken.includes(item.messageId)) return false;
      if (at !== -1 && !kept.inbox[at]!.held) return false;
      const run = item.held
        ? kept.run
        : onPut(
            kept.run,
            {
              place,
              stops: item.stops ?? false,
              inboxEmpty: inboxEmpty(kept.inbox),
            },
            this.now(),
          );

      if (!run) return false;
      const inbox =
        at === -1 ? [...kept.inbox, item] : kept.inbox.with(at, item);

      await this.store.save(id, {...kept, run, inbox});

      return true;
    });
  }

  take(
    id: string,
    owner: string,
    place: string,
  ): Promise<{seq: number; inbox: InboxItem[]} | null> {
    return this.change(id, kept => {
      const claim = {owner, place, inboxEmpty: inboxEmpty(kept.inbox)};
      const run = onTake(kept.run, claim, this.now());

      return run && {run, result: {seq: run.nextSeq, inbox: kept.inbox}};
    });
  }

  renew(id: string, owner: string): Promise<{waiting: boolean} | null> {
    return this.change(id, kept => {
      const run = onRenew(kept.run, owner, this.now());

      return run && {run, result: {waiting: !inboxEmpty(kept.inbox)}};
    });
  }

  append(
    id: string,
    owner: string,
    seq: number,
    step: RunStep,
  ): Promise<'saved' | Refusal> {
    return this.exclusive(id, async () => {
      const kept = await this.store.load(id);
      if (!kept) return 'not-owner';
      const took = step.took ?? [];
      const inbox = kept.inbox.filter(i => !took.includes(i.messageId));
      const run = onAppend(
        kept.run,
        {
          owner,
          seq,
          savedBy: kept.log.find(e => e.seq === seq)?.owner ?? null,
          asking: step.asking ?? false,
          finish: step.finish ?? false,
          inboxEmpty: inboxEmpty(inbox),
        },
        this.now(),
      );

      if (run === 'saved-before') return 'saved';
      if (typeof run === 'string') return run;
      await this.store.save(
        id,
        {
          run,
          inbox,
          taken: [...kept.taken, ...took],
          log: [...kept.log, {seq, owner}],
        },
        step,
      );

      return 'saved';
    });
  }

  async quit(id: string, owner: string): Promise<void> {
    await this.change(id, kept => {
      const run = onQuit(kept.run, owner);

      return run && {run, result: null};
    });
  }

  async inbox(id: string): Promise<InboxItem[]> {
    return (await this.store.load(id))?.inbox ?? [];
  }

  withdraw(id: string, messageId: string): Promise<boolean> {
    return this.exclusive(id, async () => {
      const kept = await this.store.load(id);
      const inbox = kept?.inbox.filter(i => i.messageId !== messageId);
      if (!kept || !inbox || inbox.length === kept.inbox.length) return false;
      await this.store.save(id, {...kept, inbox});

      return true;
    });
  }

  async run(id: string): Promise<ThreadRun | null> {
    return (await this.store.load(id))?.run ?? null;
  }

  async work(place: string, maxAgeMs: number): Promise<string[]> {
    const now = this.now();

    return this.idsWhere(({run, inbox}) =>
      needsPickup(run, {place, inboxEmpty: inboxEmpty(inbox), maxAgeMs}, now),
    );
  }

  heldIds(place: string): Promise<string[]> {
    return this.idsWhere(
      kept => kept.run.place === place && kept.inbox.some(i => i.held),
    );
  }

  async disown(host: string): Promise<void> {
    const earlier = ({run}: LocalRun) =>
      Boolean(run.owner?.startsWith(`${host}/`));

    for (const id of await this.idsWhere(earlier))
      await this.change(id, kept =>
        earlier(kept)
          ? {run: {...kept.run, owner: null, ownerUntil: 0}, result: null}
          : null,
      );
  }

  /** Throws unless `writer` may replace the conversation now, which is at `version`. */
  async check(
    id: string,
    writer: ThreadWriter | undefined,
    version: number,
  ): Promise<void> {
    const run = await this.run(id);
    const owner = writer && 'owner' in writer ? writer.owner : undefined;
    const moved =
      owner !== undefined
        ? run?.owner !== owner
        : (run !== null && isLive(run, this.now())) ||
          (writer && 'version' in writer && writer.version !== version);

    if (moved) throw new ThreadMovedError(id);
  }

  /** Drops all it keeps of a deleted thread; its owner, if any, can't save any more. */
  forget(id: string): Promise<void> {
    return this.exclusive(id, () => this.store.remove(id));
  }

  async live(id: string): Promise<boolean> {
    const run = await this.run(id);

    return run !== null && isLive(run, this.now());
  }

  private async idsWhere(match: (kept: LocalRun) => boolean) {
    const found: string[] = [];

    for (const id of await this.store.ids()) {
      const kept = await this.store.load(id);
      if (kept && match(kept)) found.push(id);
    }

    return found;
  }

  private change<T>(
    id: string,
    next: (kept: LocalRun) => {run: ThreadRun; result: T} | null,
  ): Promise<T | null> {
    return this.exclusive(id, async () => {
      const kept = await this.store.load(id);
      const to = kept && next(kept);
      if (!kept || !to) return null;
      await this.store.save(id, {...kept, run: to.run});

      return to.result;
    });
  }

  /** One change to a thread at a time, as a database's row lock gives. */
  private exclusive<T>(id: string, fn: () => Promise<T>): Promise<T> {
    const next = (this.turns.get(id) ?? Promise.resolve()).then(fn, fn);
    const settled = next.catch(() => {});
    this.turns.set(id, settled);
    void settled.then(() => {
      if (this.turns.get(id) === settled) this.turns.delete(id);
    });

    return next;
  }
}

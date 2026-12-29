import type {ThreadData} from '../../stores/workspace/types';
import type {JournalEntry} from '../../threads/thread-recovery';
import {type LogEntry, seedEntries} from './log-entry';
import {
  canWithdraw,
  isLive,
  type LeftFor,
  needsPickup,
  needsSeed,
  newRun,
  onAppend,
  onIdleAppend,
  onPut,
  onQuit,
  onRenew,
  onReplaced,
  onSeed,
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
  tookIn,
} from './thread-runs';

/** All that's kept of one thread's runs. */
export interface LocalRun {
  run: ThreadRun;
  inbox: InboxItem[];
  /** The items steps took in, to know one that's sent again. */
  taken: string[];
  /** Who saved each entry. */
  log: {seq: number; owner: string}[];
}

/** Where local runs keep a thread's state and its steps. */
export interface LocalRunStore {
  load(id: string): Promise<LocalRun | undefined>;
  /** Keeps `kept`, with the entries it's new for; `fold` puts all entries so far into the saved conversation. */
  save(
    id: string,
    kept: LocalRun,
    step?: {entries: readonly LogEntry[]; fold: boolean; seed?: true},
    options?: {replaced?: true},
  ): Promise<void>;
  /** The entries the saved conversation doesn't hold yet. */
  entries(id: string, kept: LocalRun): Promise<LogEntry[]>;
  version(id: string): Promise<number>;
  /** What an app from before logs left of the thread; `seeded` once the log has it. */
  legacy(id: string): Promise<{saved: ThreadData; journal: JournalEntry[]}>;
  seeded(id: string): Promise<void>;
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
      const kept = await this.seeded(id, place);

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
    return this.exclusive(id, async () => {
      const kept = await this.seeded(id, place);
      const claim = {owner, place, inboxEmpty: inboxEmpty(kept.inbox)};
      const run = onTake(kept.run, claim, this.now());
      if (!run) return null;
      await this.store.save(id, {...kept, run});

      return {seq: run.nextSeq, inbox: kept.inbox};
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
      const took = tookIn(step.entries);
      const inbox = kept.inbox.filter(i => !took.includes(i.messageId));
      const run = onAppend(
        kept.run,
        {
          owner,
          seq,
          savedBy: kept.log.find(e => e.seq === seq)?.owner ?? null,
          entries: step.entries.length,
          ...(step.release && {release: step.release}),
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
          log: [
            ...kept.log,
            ...step.entries.map((_, i) => ({seq: seq + i, owner})),
          ],
        },
        {entries: step.entries, fold: step.release === 'finish'},
      );

      return 'saved';
    });
  }

  appendIdle(id: string, version: number, entry: LogEntry): Promise<boolean> {
    return this.exclusive(id, async () => {
      const kept = await this.store.load(id);
      const run = kept && onIdleAppend(kept.run, 1, this.now());
      if (!run || (await this.store.version(id)) !== version) return false;
      await this.store.save(id, {...kept, run}, {entries: [entry], fold: true});

      return true;
    });
  }

  async entries(id: string): Promise<LogEntry[]> {
    const kept = await this.store.load(id);

    return kept ? this.store.entries(id, kept) : [];
  }

  async quit(id: string, owner: string, leftFor: LeftFor): Promise<void> {
    await this.change(id, kept => {
      const run = onQuit(kept.run, owner, leftFor);

      return run && {run, result: null};
    });
  }

  async inbox(id: string): Promise<InboxItem[]> {
    return (await this.store.load(id))?.inbox ?? [];
  }

  withdraw(id: string, messageId: string, owner?: string): Promise<boolean> {
    return this.exclusive(id, async () => {
      const kept = await this.store.load(id);
      const item = kept?.inbox.find(i => i.messageId === messageId);
      if (!kept || !item) return false;
      if (!canWithdraw(kept.run, {held: item.held ?? false}, owner))
        return false;
      const inbox = kept.inbox.filter(i => i !== item);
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

  async open(): Promise<{id: string; run: ThreadRun}[]> {
    const ids = await this.idsWhere(({run}) => run.state !== 'idle');

    return Promise.all(ids.map(async id => ({id, run: (await this.run(id))!})));
  }

  heldIds(place: string): Promise<string[]> {
    return this.idsWhere(
      kept => kept.run.place === place && kept.inbox.some(i => i.held),
    );
  }

  async disown(process: string): Promise<void> {
    const earlier = ({run}: LocalRun) =>
      Boolean(run.owner?.startsWith(`${process}/`));

    for (const id of await this.idsWhere(earlier))
      await this.change(id, kept =>
        earlier(kept)
          ? {run: {...kept.run, owner: null, ownerUntil: 0}, result: null}
          : null,
      );
  }

  /** Replaces the conversation with `write`, or throws when `writer` may not. Nobody takes the thread meanwhile. */
  replace(
    id: string,
    writer: ThreadWriter | undefined,
    write: () => Promise<void>,
  ): Promise<void> {
    return this.exclusive(id, async () => {
      const kept = await this.store.load(id);
      const run = kept?.run;
      const owner = writer && 'owner' in writer ? writer.owner : undefined;
      const idle = !run || run.state === 'idle';

      const moved =
        owner !== undefined
          ? run?.owner !== owner
          : (run && isLive(run, this.now())) ||
            (writer &&
              'version' in writer &&
              (writer.version !== (await this.store.version(id)) ||
                (writer.betweenTurns && !idle)));

      if (moved) throw new ThreadMovedError(id);
      await write();

      const pendingUnfolded =
        kept !== undefined && kept.run.nextSeq !== kept.run.foldedSeq;

      if (kept && (!idle || pendingUnfolded) && owner === undefined)
        await this.store.save(
          id,
          {...kept, run: onReplaced(kept.run)},
          undefined,
          {replaced: true},
        );
    });
  }

  /** Drops all it keeps of a deleted thread; its owner, if any, can't save any more. */
  forget(id: string): Promise<void> {
    return this.exclusive(id, () => this.store.remove(id));
  }

  /** The thread's runs, after its log took in whatever an app from before logs left. */
  private async seeded(id: string, place: string): Promise<LocalRun> {
    const kept = (await this.store.load(id)) ?? {
      run: newRun(place),
      inbox: [],
      taken: [],
      log: [],
    };

    const {saved, journal} = await this.store.legacy(id);
    if (!needsSeed(kept.run, journal.length > 0)) return kept;
    const {entries, open} = seedEntries(saved, journal);
    const run = onSeed(kept.run, {entries: entries.length, open});
    const next = {
      ...kept,
      run,
    };

    await this.store.save(id, next, {entries, fold: !open, seed: true});
    await this.store.seeded(id);

    return next;
  }

  private async idsWhere(match: (kept: LocalRun) => boolean) {
    const found: string[] = [];

    for (const id of await this.store.ids()) {
      try {
        const kept = await this.store.load(id);
        if (kept && match(kept)) found.push(id);
      } catch (err) {
        // The others still go on; using this one says what is wrong with it.
        console.error(`Couldn't read how thread ${id} was left:`, err);
      }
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

import type {ThreadData} from '../../stores/workspace/types';
import type {JournalEntry} from '../../threads/thread-recovery';
import {foldForSave, type LogEntry, seedEntries} from '../runs/log-entry';
import {
  canWithdraw,
  isLive,
  type LeftFor,
  MAX_TRIES,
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
  type RunState,
  type ThreadRun,
} from '../runs/run-rules';
import {
  type InboxItem,
  inboxEmpty,
  type RunStep,
  ThreadMovedError,
  type ThreadRuns,
  type ThreadWriter,
  tookIn,
} from '../runs/thread-runs';
import {bodyJson, LOCAL_ACCOUNT_ID, pgTextArray} from './pg-helpers';
import type {Sql} from './sql';

const NOW = 'floor(extract(epoch from clock_timestamp()) * 1000)::bigint';
const COLUMNS =
  'owner, owner_until::text, state, tries, place, next_seq::text, folded_seq::text, last_at::text';

interface RunRow {
  owner: string | null;
  owner_until: string;
  state: RunState;
  tries: number;
  place: string;
  next_seq: string;
  folded_seq: string;
  last_at: string;
}

const toRun = (r: RunRow): ThreadRun => ({
  owner: r.owner,
  ownerUntil: Number(r.owner_until),
  state: r.state,
  tries: r.tries,
  place: r.place,
  nextSeq: Number(r.next_seq),
  foldedSeq: Number(r.folded_seq),
  lastAt: Number(r.last_at),
});

/** Accounts with threads at `place` that somebody should pick up, across everyone sharing the database. */
export function accountsWithWork(
  sql: Sql,
  place: string,
  maxAgeMs: number,
): Promise<string[]> {
  return sql.transaction(async tx => {
    await tx.query("select set_config('app.find_work', 'on', true)");
    const rows = await tx.query<{account_id: string}>(
      `select r.account_id from thread_runs r
       where r.place = $1 and r.tries < $2 and (r.owner is null or r.owner_until <= ${NOW}) and (
         (r.state = 'running' and r.last_at > ${NOW} - $3::bigint) or exists (
           select 1 from thread_inbox i
           where i.account_id = r.account_id and i.thread_id = r.thread_id and not i.held
         )
       )
       group by r.account_id
       order by min(r.last_at)`,
      [place, MAX_TRIES, maxAgeMs],
    );

    return rows.map(r => r.account_id);
  });
}

/** The saved conversations that runs keep up to date, as tables that search and sync read. */
export interface SavedThreads {
  read(id: string): Promise<ThreadData>;
  /** As `read`, but shared with what was last written, so not to be changed: a fold makes its own lists from it. */
  latest(id: string): Promise<ThreadData>;
  /** Works out what to change for the thread to hold `data`; `save` does it in `tx`, `saved` follows its commit. */
  prepare(
    id: string,
    data: ThreadData,
  ): {save(tx: Sql): Promise<void>; saved(): Promise<void>};
  /** Steps left by an app from before logs. */
  journal(id: string): Promise<JournalEntry[]>;
  dropJournal(tx: Sql, id: string): Promise<void>;
  journalDropped(id: string): Promise<void>;
}

/** Runs in Postgres: each call locks the thread's row, applies the shared rules to it and saves, in one transaction. */
export class PgThreadRuns implements ThreadRuns {
  /** What was read of each run, while only this process writes them. A change drops it, also from a read under way. */
  private readonly known = new Map<string, {run?: ThreadRun | null}>();

  constructor(
    private readonly sql: Sql,
    private readonly accountId: string = LOCAL_ACCOUNT_ID,
    private readonly saved: SavedThreads,
    private readonly sharedWriter = false,
  ) {}

  /** A transaction that may change the runs of `ids`. */
  async change<T>(
    ids: readonly string[],
    fn: (tx: Sql) => Promise<T>,
  ): Promise<T> {
    try {
      return await this.sql.transaction(fn);
    } finally {
      for (const id of ids) this.forget(id);
    }
  }

  /** Drops what it remembers of a thread, or of all, that was changed elsewhere than here. */
  forget(id?: string): void {
    if (id === undefined) this.known.clear();
    else this.known.delete(id);
  }

  async put(id: string, item: InboxItem, place: string): Promise<boolean> {
    await this.seed(id, place);

    return this.change([id], async tx => {
      const locked = await this.lock(tx, id);
      if (!locked) return false;
      const {run, now} = locked;
      const known = await tx.query(
        `select 1 from thread_inbox where account_id = $1 and thread_id = $2 and message_id = $3 and not held
         union all
         select 1 from thread_log_entries where account_id = $1 and thread_id = $2 and message_id = $3`,
        [this.accountId, id, item.messageId],
      );

      if (known.length > 0) return false;

      if (!item.held) {
        const next = onPut(
          run,
          {
            place,
            stops: item.stops ?? false,
            inboxEmpty: inboxEmpty(await this.items(tx, id)),
          },
          now,
        );

        if (!next) return false;
        await this.save(tx, id, next);
      }

      await tx.query(
        `insert into thread_inbox (account_id, thread_id, message_id, message, held, stops, created_at)
         values ($1, $2, $3, $4, $5, $6, $7)
         on conflict (account_id, thread_id, message_id) do update
           set message = excluded.message, held = excluded.held, stops = excluded.stops`,
        [
          this.accountId,
          id,
          item.messageId,
          bodyJson(item.body ?? null),
          item.held ?? false,
          item.stops ?? false,
          now,
        ],
      );

      return true;
    });
  }

  async take(
    id: string,
    owner: string,
    place: string,
  ): Promise<{seq: number; inbox: InboxItem[]} | null> {
    await this.seed(id, place, owner);

    return this.change([id], async tx => {
      const locked = await this.lock(tx, id);
      if (!locked) return null;
      const inbox = await this.items(tx, id);
      const claim = {owner, place, inboxEmpty: inboxEmpty(inbox)};
      const next = onTake(locked.run, claim, locked.now);
      if (!next || (await this.leasedByOlderApp(tx, id, owner))) return null;
      await this.save(tx, id, next);

      return {seq: next.nextSeq, inbox};
    });
  }

  renew(id: string, owner: string): Promise<{waiting: boolean} | null> {
    return this.change([id], async tx => {
      const locked = await this.lock(tx, id);
      const next = locked && onRenew(locked.run, owner, locked.now);
      if (!next) return null;
      await this.save(tx, id, next);

      return {waiting: !inboxEmpty(await this.items(tx, id))};
    });
  }

  async append(
    id: string,
    owner: string,
    seq: number,
    {entries, release}: RunStep,
  ): Promise<'saved' | Refusal> {
    // Nobody but the owner changes what's read here, and the step is refused unless that's still who sends it.
    const folded =
      release === 'finish' ? await this.folded(id, entries) : undefined;

    const result = await this.change([id], async tx => {
      const locked = await this.lock(tx, id);
      if (!locked) return 'not-owner';
      const before = await tx.query<{owner: string}>(
        'select owner from thread_log_entries where account_id = $1 and thread_id = $2 and seq = $3',
        [this.accountId, id, seq],
      );

      const took = tookIn(entries);
      const left = release
        ? (await this.items(tx, id)).filter(i => !took.includes(i.messageId))
        : [];

      const next = onAppend(
        locked.run,
        {
          owner,
          seq,
          savedBy: before[0]?.owner ?? null,
          entries: entries.length,
          ...(release && {release}),
          inboxEmpty: inboxEmpty(left),
        },
        locked.now,
      );

      if (next === 'saved-before') return 'saved';
      if (typeof next === 'string') return next;
      await this.save(tx, id, next);
      await this.write(tx, id, seq, owner, entries, locked.now);

      if (took.length > 0)
        await tx.query(
          'delete from thread_inbox where account_id = $1 and thread_id = $2 and message_id = any($3::text[])',
          [this.accountId, id, pgTextArray(took)],
        );

      await folded?.save(tx);

      return 'moved';
    });

    if (result !== 'moved') return result;
    await folded?.saved();

    return 'saved';
  }

  async appendIdle(
    id: string,
    version: number,
    entry: LogEntry,
  ): Promise<boolean> {
    const folded = await this.folded(id, [entry]);

    const done = await this.change([id], async tx => {
      const locked = await this.lock(tx, id);
      const next = locked && onIdleAppend(locked.run, 1, locked.now);
      if (!next || (await this.savedVersion(tx, id)) !== version) return false;
      await this.save(tx, id, next);
      await this.write(tx, id, locked.run.nextSeq, '', [entry], locked.now);
      await folded.save(tx);

      return true;
    });

    if (done) await folded.saved();

    return done;
  }

  async entries(id: string): Promise<LogEntry[]> {
    const rows = await this.sql.query<{entry: LogEntry}>(
      `select e.entry from thread_log_entries e
       join thread_runs r on r.account_id = e.account_id and r.thread_id = e.thread_id
       where e.account_id = $1 and e.thread_id = $2 and e.seq >= r.folded_seq order by e.seq`,
      [this.accountId, id],
    );

    return rows.map(r => r.entry);
  }

  /** The conversation with `more` added, for the tables search and sync read. */
  private async folded(id: string, more: readonly LogEntry[]) {
    const [saved, entries] = await Promise.all([
      this.saved.latest(id),
      this.entries(id),
    ]);

    return this.saved.prepare(id, foldForSave(saved, [...entries, ...more]));
  }

  /** Starts the thread's log, or takes in what an app from before logs left in it since. */
  private async seed(id: string, place: string, owner = ''): Promise<void> {
    for (let attempt = 0; attempt < 3; attempt++) {
      const journal = await this.saved.journal(id);
      const known = await this.run(id);
      if (known && !needsSeed(known, journal.length > 0)) return;
      const savedData = journal.length > 0 ? await this.saved.read(id) : null;
      const {entries, open} = savedData
        ? seedEntries(savedData, journal)
        : {entries: [{kind: 'seed' as const}], open: false};

      let dropped = false;
      let retry = false;

      await this.change([id], async tx => {
        const fresh = newRun(place);
        await tx.query(
          `insert into thread_runs (account_id, thread_id, place, state) values ($1, $2, $3, $4)
           on conflict do nothing`,
          [this.accountId, id, fresh.place, fresh.state],
        );

        const {run, now} = (await this.lock(tx, id))!;
        // That app still adds to its journal; its thread is taken in once it lets go.
        if (await this.leasedByOlderApp(tx, id, owner)) return;

        const liveJournal = await tx.query<{body: JournalEntry}>(
          'select body from thread_journal where account_id = $1 and thread_id = $2 order by idx',
          [this.accountId, id],
        );

        if (!needsSeed(run, liveJournal.length > 0)) return;

        // If an older app changed the journal while we read outside the lock, re-read cleanly once it is settled.
        if (liveJournal.length !== journal.length) {
          retry = true;

          return;
        }

        await this.save(tx, id, onSeed(run, {entries: entries.length, open}));
        await this.write(tx, id, run.nextSeq, '', entries, now);
        if (liveJournal.length === 0) return;
        await this.saved.dropJournal(tx, id);
        dropped = true;
      });

      if (dropped) await this.saved.journalDropped(id);
      if (!retry) return;
    }
  }

  private async write(
    tx: Sql,
    id: string,
    seq: number,
    owner: string,
    entries: readonly LogEntry[],
    now: number,
  ): Promise<void> {
    for (const [i, entry] of entries.entries())
      await tx.query(
        `insert into thread_log_entries (account_id, thread_id, seq, owner, message_id, entry, created_at)
         values ($1, $2, $3, $4, $5, $6, $7)`,
        [
          this.accountId,
          id,
          seq + i,
          owner,
          entry.messageId ?? null,
          bodyJson(entry),
          now,
        ],
      );
  }

  private async savedVersion(tx: Sql, id: string): Promise<number> {
    const rows = await tx.query<{version: string}>(
      'select version::text as version from thread_logs where account_id = $1 and thread_id = $2 for update',
      [this.accountId, id],
    );

    return Number(rows[0]?.version ?? 0);
  }

  async quit(id: string, owner: string, leftFor: LeftFor): Promise<void> {
    await this.change([id], async tx => {
      const locked = await this.lock(tx, id);
      const next = locked && onQuit(locked.run, owner, leftFor);
      if (next) await this.save(tx, id, next);
    });
  }

  inbox(id: string): Promise<InboxItem[]> {
    return this.items(this.sql, id);
  }

  withdraw(id: string, messageId: string, owner?: string): Promise<boolean> {
    return this.change([id], async tx => {
      const locked = await this.lock(tx, id);
      const item = (await this.items(tx, id)).find(
        i => i.messageId === messageId,
      );

      if (!locked || !item) return false;
      if (!canWithdraw(locked.run, {held: item.held ?? false}, owner))
        return false;
      await tx.query(
        'delete from thread_inbox where account_id = $1 and thread_id = $2 and message_id = $3',
        [this.accountId, id, messageId],
      );

      return true;
    });
  }

  async run(id: string): Promise<ThreadRun | null> {
    const known = this.known.get(id) ?? {};
    if (known.run !== undefined) return known.run;
    if (!this.sharedWriter) this.known.set(id, known);
    const rows = await this.sql.query<RunRow>(
      `select ${COLUMNS} from thread_runs where account_id = $1 and thread_id = $2`,
      [this.accountId, id],
    );

    known.run = rows[0] ? toRun(rows[0]) : null;

    return known.run;
  }

  async work(place: string, maxAgeMs: number): Promise<string[]> {
    const rows = await this.sql.query<
      RunRow & {thread_id: string; now: string; waiting: boolean}
    >(
      `select * from (
         select r.thread_id, ${COLUMNS}, ${NOW}::text as now,
           exists (
             select 1 from thread_inbox i
             where i.account_id = r.account_id and i.thread_id = r.thread_id and not i.held
           ) as waiting
         from thread_runs r
         where r.account_id = $1 and r.place = $2 and r.tries < $3
       ) found
       where waiting or state = 'running'`,
      [this.accountId, place, MAX_TRIES],
    );

    return rows
      .filter(r =>
        needsPickup(
          toRun(r),
          {place, inboxEmpty: !r.waiting, maxAgeMs},
          Number(r.now),
        ),
      )
      .map(r => r.thread_id);
  }

  async open(): Promise<{id: string; run: ThreadRun}[]> {
    const rows = await this.sql.query<RunRow & {thread_id: string}>(
      `select thread_id, ${COLUMNS} from thread_runs
       where account_id = $1 and state <> 'idle'`,
      [this.accountId],
    );

    return rows.map(r => ({id: r.thread_id, run: toRun(r)}));
  }

  async heldIds(place: string): Promise<string[]> {
    const rows = await this.sql.query<{thread_id: string}>(
      `select distinct i.thread_id from thread_inbox i
       join thread_runs r on r.account_id = i.account_id and r.thread_id = i.thread_id
       where i.account_id = $1 and r.place = $2 and i.held`,
      [this.accountId, place],
    );

    return rows.map(r => r.thread_id);
  }

  async disown(process: string): Promise<void> {
    await this.sql.query(
      `update thread_runs set owner = null, owner_until = 0
       where account_id = $1 and starts_with(owner, $2)`,
      [this.accountId, `${process}/`],
    );

    this.known.clear();
  }

  /** Throws unless `writer` may replace the conversation, and keeps it so until `tx` ends. */
  async check(
    tx: Sql,
    id: string,
    writer: ThreadWriter | undefined,
  ): Promise<void> {
    const locked = await this.lock(tx, id);

    if (writer && 'owner' in writer) {
      if (locked?.run.owner !== writer.owner) throw new ThreadMovedError(id);

      return;
    }

    if (locked && isLive(locked.run, locked.now))
      throw new ThreadMovedError(id);

    if (writer && (await this.savedVersion(tx, id)) !== writer.version)
      throw new ThreadMovedError(id);
    if (writer?.betweenTurns && locked && locked.run.state !== 'idle')
      throw new ThreadMovedError(id);
    if (
      locked &&
      (locked.run.state !== 'idle' ||
        locked.run.foldedSeq !== locked.run.nextSeq)
    )
      await this.save(tx, id, onReplaced(locked.run));
  }

  private async lock(
    tx: Sql,
    id: string,
  ): Promise<{run: ThreadRun; now: number} | null> {
    const rows = await tx.query<RunRow>(
      `select ${COLUMNS} from thread_runs where account_id = $1 and thread_id = $2 for update`,
      [this.accountId, id],
    );

    if (!rows[0]) return null;
    // Read once the row is ours: waiting for it can take longer than an owner's time.
    // The setting tells the triggers on the older tables that this transaction goes through the log.
    const [clock] = await tx.query<{now: string}>(
      `select ${NOW}::text as now, set_config('app.thread_writer', 'log', true)`,
    );

    return {run: toRun(rows[0]), now: Number(clock!.now)};
  }

  private async save(tx: Sql, id: string, run: ThreadRun): Promise<void> {
    await tx.query(
      `update thread_runs
       set owner = $3, owner_until = $4, state = $5, tries = $6, place = $7, next_seq = $8, folded_seq = $9, last_at = $10
       where account_id = $1 and thread_id = $2`,
      [
        this.accountId,
        id,
        run.owner,
        run.ownerUntil,
        run.state,
        run.tries,
        run.place,
        run.nextSeq,
        run.foldedSeq,
        run.lastAt,
      ],
    );
  }

  private async items(sql: Sql, id: string): Promise<InboxItem[]> {
    const rows = await sql.query<{
      message_id: string;
      message: unknown;
      held: boolean;
      stops: boolean;
    }>(
      `select message_id, message, held, stops from thread_inbox
       where account_id = $1 and thread_id = $2 order by pos`,
      [this.accountId, id],
    );

    return rows.map(r => ({
      messageId: r.message_id,
      body: r.message,
      ...(r.held && {held: true}),
      ...(r.stops && {stops: true}),
    }));
  }

  /** Apps from before runs hold a thread with a lease instead. */
  private async leasedByOlderApp(
    tx: Sql,
    id: string,
    owner: string,
  ): Promise<boolean> {
    const rows = await tx.query<{owner: string}>(
      `select owner from thread_leases where account_id = $1 and thread_id = $2 and expires_at > ${NOW}`,
      [this.accountId, id],
    );

    return rows[0] !== undefined && !owner.startsWith(`${rows[0].owner}/`);
  }
}

import {
  accessSync,
  constants,
  existsSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
} from 'node:fs';
import {join} from 'node:path';

import type {CoreEvent} from '@n8n-werk/protocol';

import type {
  ThreadSearchHit,
  ThreadSearchOptions,
} from '../../data/pg/search-text';
import {
  type LocalRun,
  type LocalRunStore,
  LocalThreadRuns,
} from '../../data/runs/local-thread-runs';
import {
  foldForSave,
  type LogEntry,
  MissingCheckpointError,
} from '../../data/runs/log-entry';
import {onReplaced} from '../../data/runs/run-rules';
import {
  isRunning,
  type ThreadRuns,
  type ThreadWriter,
} from '../../data/runs/thread-runs';
import type {JournalEntry} from '../../threads/thread-recovery';
import {
  appendLinesDurableAsync,
  readLines,
  waitForPath,
  writeFileAtomicAsync,
} from '../durable-file';
import {fileVersion} from '../file-version';
import {packHistory, unpackHistory} from '../thread-packing';
import {compactEvents} from './event-compaction';
import type {History, ThreadData} from './types';

export {
  compactEvents,
  normalizeCallId,
  projectEventsForView,
  trimTailToByteBudget,
} from './event-compaction';

/** How recently another copy of the app must have written a turn's journal for the turn to count as still running. */
const LIVE_JOURNAL_MS = 30 * 60_000;

/** Minimum interval between `fdatasync` calls for rapid non-checkpoint journal appends on the same thread. */
const JOURNAL_SYNC_INTERVAL_MS = 250;

/** Incremental write payload for `ThreadLog.writePatch`: replaces rows from `msgFrom` / `evtFrom` onward. */
export interface ThreadLogPatch {
  /** Expected server version before applying; omitted means unconditional replace (typically from 0). */
  baseVersion?: number;
  /** Number of unchanged prefix rows in `thread_messages`; rows at `idx >= msgFrom` are replaced. */
  msgFrom: number;
  /** Packed messages starting at `msgFrom`, with precomputed search text, 1-based turn number, and optional ms timestamp. */
  messages: readonly {
    body: unknown;
    searchText: string;
    turnNum: number;
    occurredAt?: number | null;
  }[];
  /** Number of unchanged prefix rows in `thread_events`; rows at `idx >= evtFrom` are replaced. */
  evtFrom: number;
  /** Compacted events starting at `evtFrom`. */
  events: readonly CoreEvent[];
}

export type ThreadLogPatchResult =
  | {applied: true; version: number; size: number}
  | {applied: false};

export interface ThreadLogRecoverResult {
  events: CoreEvent[];
  history: History | null;
  recovered: boolean;
  version: number;
  size: number;
}

/**
 * A thread's conversation: its history and events as of the last finished turn, and a running turn's journal of steps
 * since. Attachments, subagent records and turn history are files beside it (see ThreadFiles), not part of the log.
 */
export interface ThreadLog {
  /** Who runs each thread and what waits for it; a run's steps go into the thread's journal through here. */
  runs: ThreadRuns;
  /** The thread as last saved; empty when it has nothing saved. */
  read(id: string): Promise<ThreadData>;
  /** Only the saved events, without reading or unpacking history. */
  readEvents?(id: string): Promise<CoreEvent[]>;
  /** Reads the last `limit` saved events (ascending by idx) plus total count, without loading the whole log. */
  readEventTail?(
    id: string,
    limit: number,
  ): Promise<{
    events: CoreEvent[];
    total: number;
    omittedFinishedTurns?: number;
    hasJournal?: boolean;
    version?: number;
    size?: number;
  }>;
  /** Same payload as `readEventTail`, returned as pre-serialized JSON to avoid parse→stringify on RPC servers. */
  readEventTailRaw?(id: string, limit: number): Promise<string | null>;
  /** Reads up to `limit` saved events with `seq < beforeSeq` (ascending by idx) plus total count. */
  readEventsBefore?(
    id: string,
    beforeSeq: number,
    limit: number,
  ): Promise<{
    events: CoreEvent[];
    total: number;
    hasMore: boolean;
    omittedFinishedTurns?: number;
  }>;
  /** Reads specific saved events by their `seq` numbers (ascending by idx), used for lazy tool-detail hydration. */
  readEventsBySeqs?(id: string, seqs: readonly number[]): Promise<CoreEvent[]>;
  /** Only the saved history, without reading events. */
  readHistory?(id: string): Promise<History>;
  /**
   * Saves the whole thread, which then holds what its journal did; backends that can keep only what's new do. Refused with `ThreadMovedError` unless `writer`
   * may, and always while somebody else runs the thread.
   */
  write(id: string, data: ThreadData, writer?: ThreadWriter): Promise<void>;
  /**
   * Applies an incremental prefix-preserving patch to a thread's packed messages and compacted events.
   * When `baseVersion` doesn't match the stored version, makes no changes and returns `{applied: false}`.
   */
  writePatch?(
    id: string,
    patch: ThreadLogPatch,
    writer?: ThreadWriter,
  ): Promise<ThreadLogPatchResult>;
  /** Saves multiple threads in a single bulk transaction when supported by the backend: all of them, or none. */
  writeBatch?(
    entries: readonly {id: string; data: ThreadData; writer?: ThreadWriter}[],
  ): Promise<void>;
  /**
   * Replays any leftover running-turn journal into the saved thread on the backend itself, avoiding a full
   * round-trip of the thread over the network.
   */
  recover?(
    id: string,
    options?: {eventsOnly?: boolean; owner?: string},
  ): Promise<ThreadLogRecoverResult>;
  /** A running turn's steps so far, in order. */
  journal(id: string): Promise<JournalEntry[]>;
  /** Saves a running turn's step; it's kept before this resolves. */
  appendJournal(id: string, entry: JournalEntry): Promise<void>;
  clearJournal(id: string): Promise<void>;
  /** Whether another running copy of the app is writing this turn's journal right now. */
  writtenElsewhere(
    id: string,
    journal: JournalEntry[],
    excludeOwner?: string,
  ): Promise<boolean>;
  /** Changes whenever the saved thread does, to tell whether another copy of the app saved it. */
  version(id: string): Promise<number>;
  /** Changes whenever the saved thread or its journal does. */
  eventsVersion(id: string): Promise<string>;
  /** Roughly how many bytes the saved thread takes; 0 when it has none. */
  size(id: string): Promise<number>;
  remove(id: string): Promise<void>;
  /** Every thread with a saved conversation or journal, for copying everything out. */
  ids?(): Promise<string[]>;
  /** Every thread that currently has a non-empty running-turn journal, avoiding N+1 checks on startup. */
  journalIds?(): Promise<string[]>;
  /**
   * Reads a thread's saved events, running-turn journal, version and size together in a single round-trip / transaction
   * when supported by the backend.
   */
  readEventsWithMeta?(id: string): Promise<{
    events: CoreEvent[];
    /** The log's entries the events don't hold yet; absent from servers that keep no log. */
    entries?: LogEntry[];
    journal: JournalEntry[];
    version: number;
    size: number;
  }>;
  /** Batched `{id, version, events}` summary for every saved thread (`version > 0`), avoiding N+1 full reads. */
  manifestSummary?(): Promise<
    Array<{id: string; version: number; events: number}>
  >;
  /**
   * Acquires or renews an expiring write lease for `owner` on thread `id`. Returns `true` when `owner` holds the lease
   * until `now + ttlMs`, or `false` when another host holds an unexpired lease.
   */
  acquireLease?(
    id: string,
    owner: string,
    ttlMs: number,
    now?: number,
  ): Promise<boolean>;
  /** Releases `owner`'s lease on thread `id` (no-op if another host owns it). */
  releaseLease?(id: string, owner: string): Promise<void>;
  /** Current unexpired lease holder for `id`, or `null` when nobody holds an active lease. */
  leaseOwner?(id: string, now?: number): Promise<string | null>;
  /** Full-text search across saved thread messages (supported by Postgres and RemoteStorage). */
  search?(options: ThreadSearchOptions): Promise<ThreadSearchHit[]>;
  /** Backfills missing `search_text` values on existing `thread_messages` rows (idempotent). */
  backfillSearchText?(batchSize?: number): Promise<number>;
  /** Windowed read of a single 1-based user turn without loading the whole thread (Postgres). */
  readTurnWindow?(
    id: string,
    turn: number,
  ): Promise<{messages: History; totalTurns: number} | null>;
  /** Paged turn summary list directly from Postgres without loading full bodies. */
  listTurnSummaries?(
    id: string,
    offset?: number,
    limit?: number,
  ): Promise<{
    totalTurns: number;
    turns: {turn: number; preview: string; messages: number}[];
  } | null>;
}

/** Each thread's log as `<id>.json`, rewritten whole at the end of a turn, and `<id>.journal.jsonl` while one runs. */
export class FileThreadLog implements ThreadLog {
  private readonly lastJournalSync = new Map<string, number>();
  private readonly runStore: FileRunStore;
  readonly runs: LocalThreadRuns;

  constructor(readonly dir: string) {
    this.runStore = new FileRunStore(join(dir, 'runs'), this);
    this.runs = new LocalThreadRuns(this.runStore);
  }

  async read(id: string): Promise<ThreadData> {
    const path = this.threadFile(id);
    await waitForPath(path);
    let text: string;

    try {
      text = readFileSync(path, 'utf8');
    } catch (err) {
      if (!isMissing(err)) throw err;

      return {history: [], events: []};
    }

    try {
      const data = JSON.parse(text) as Partial<ThreadData>;

      return {
        history: unpackHistory(data.history ?? []),
        events: data.events ?? [],
      };
    } catch (err) {
      // Never overwrite what can't be read: move it aside, where it can still be rescued by hand.
      const aside = join(this.dir, `${id}.corrupt-${Date.now()}.json`);
      console.error(
        `Thread ${id} couldn't be read (${(err as Error).message}); moved it to ${aside}.`,
      );

      renameSync(path, aside);

      return {history: [], events: []};
    }
  }

  async write(
    id: string,
    data: ThreadData,
    writer?: ThreadWriter,
  ): Promise<void> {
    await this.runs.replace(id, writer, async () => {
      const [fileGen, runGen] = await Promise.all([
        this.generation(id),
        this.runStore.highestGeneration(id),
      ]);

      const nextGen = Math.max(fileGen, runGen) + 1;
      await this.replace(id, data, {gen: nextGen});
      await this.clearJournal(id);

      return nextGen;
    });
  }

  /** Takes log entries into the saved conversation. */
  async fold(id: string, entries: readonly LogEntry[]): Promise<void> {
    const saved = await this.read(id);
    const folded = foldForSave(saved, entries);
    if (folded === saved) return;
    const gen = await this.generation(id);
    await this.replace(id, folded, gen > 0 ? {gen} : undefined);
  }

  private async replace(
    id: string,
    data: ThreadData,
    options?: {gen?: number},
  ): Promise<void> {
    await writeFileAtomicAsync(
      this.threadFile(id),
      JSON.stringify({
        ...MARK,
        ...(options?.gen !== undefined && {gen: options.gen}),
        history: packHistory(data.history),
        events: compactEvents(data.events),
      }),
    );
  }

  /** Monotonic replacement generation recorded in the thread file (0 if missing or never explicitly replaced). */
  async generation(id: string): Promise<number> {
    const path = this.threadFile(id);
    await waitForPath(path);

    try {
      const data = JSON.parse(readFileSync(path, 'utf8')) as {
        gen?: unknown;
      };

      return typeof data.gen === 'number' && Number.isInteger(data.gen)
        ? data.gen
        : 0;
    } catch (err) {
      if (isMissing(err) || err instanceof SyntaxError) return 0;
      throw err;
    }
  }

  /** Marks the thread's file, so that an app from before logs saving it later can be told by the mark being gone. */
  async mark(id: string): Promise<void> {
    if (!(await this.savedWithoutLog(id))) return;
    await this.replace(id, await this.read(id));
  }

  async savedWithoutLog(id: string): Promise<boolean> {
    const path = this.threadFile(id);
    await waitForPath(path);

    return (
      existsSync(path) && !readFileSync(path, 'utf8').startsWith(MARK_TEXT)
    );
  }

  async journalIds(): Promise<string[]> {
    let entries: string[];

    try {
      entries = readdirSync(this.dir);
    } catch {
      return [];
    }

    const suffix = '.journal.jsonl';
    const ids: string[] = [];

    for (let i = 0; i < entries.length; i++) {
      const name = entries[i]!;
      if (name.endsWith(suffix)) ids.push(name.slice(0, -suffix.length));
    }

    return ids;
  }

  async journal(id: string): Promise<JournalEntry[]> {
    const path = this.journalFile(id);
    await waitForPath(path);
    if (!existsSync(path)) return [];

    return readLines<JournalEntry>(path);
  }

  async appendJournal(id: string, entry: JournalEntry): Promise<void> {
    const now = Date.now();
    const lastSync = this.lastJournalSync.get(id) ?? 0;
    const sync =
      entry.checkpoint !== undefined ||
      now - lastSync >= JOURNAL_SYNC_INTERVAL_MS;

    await appendLinesDurableAsync(
      this.journalFile(id),
      [JSON.stringify({...entry, pid: process.pid})],
      {sync},
    );

    if (sync) this.lastJournalSync.set(id, now);
  }

  async clearJournal(id: string): Promise<void> {
    this.lastJournalSync.delete(id);
    const path = this.journalFile(id);
    await waitForPath(path);
    rmSync(path, {force: true});
  }

  async writtenElsewhere(
    id: string,
    journal: JournalEntry[],
  ): Promise<boolean> {
    if (await isRunning(this.runs, id)) return true;
    const writer = journal.at(-1)?.pid;
    // A recent write is required too, as a process id may have been reused by now.
    const recent =
      Date.now() - fileVersion(this.journalFile(id)) < LIVE_JOURNAL_MS;

    return (
      writer !== undefined &&
      writer !== process.pid &&
      recent &&
      isAlive(writer)
    );
  }

  async version(id: string): Promise<number> {
    return fileVersion(this.threadFile(id));
  }

  async eventsVersion(id: string): Promise<string> {
    const run = await this.runs.run(id);

    return `${fileVersion(this.threadFile(id))}:${fileVersion(this.journalFile(id))}:${run?.nextSeq ?? 0}`;
  }

  async size(id: string): Promise<number> {
    try {
      return statSync(this.threadFile(id)).size;
    } catch {
      return 0;
    }
  }

  async ids(): Promise<string[]> {
    let names: string[];

    try {
      names = readdirSync(this.dir);
    } catch {
      return [];
    }

    const ids = names.flatMap(n => {
      if (n.includes('.corrupt-')) return [];
      const m = /^(.+?)(?:\.journal\.jsonl|\.json)$/.exec(n);

      return m ? [m[1]!] : [];
    });

    return [...new Set(ids)].sort();
  }

  async remove(id: string): Promise<void> {
    this.lastJournalSync.delete(id);
    const threadPath = this.threadFile(id);
    const journalPath = this.journalFile(id);
    await Promise.all([waitForPath(threadPath), waitForPath(journalPath)]);
    rmSync(threadPath, {force: true});
    rmSync(journalPath, {force: true});
    await this.runs.forget(id);
  }

  private threadFile(id: string): string {
    return join(this.dir, `${id}.json`);
  }

  /** A running turn's steps, one line each, until the turn finishes and the thread's file takes them in. */
  private journalFile(id: string): string {
    return join(this.dir, `${id}.journal.jsonl`);
  }
}

/** First in each thread file. Apps from before logs leave it out when they save. */
const MARK = {log: true};
const MARK_TEXT = '{"log":true';

/** `rev` counts what was saved, to tell which of the two files is the later one. `gen` tracks the replacement generation. */
interface SavedRun extends LocalRun {
  rev: number;
  gen?: number;
}

/** A step as one line of `<id>.log.jsonl`: its entries, and the run it made. */
interface LoggedStep {
  entries: readonly LogEntry[];
  kept: SavedRun;
}

const isMissing = (err: unknown): boolean =>
  (err as NodeJS.ErrnoException).code === 'ENOENT';

/** The entries of `steps` from number `from` on. Of a step saved again after it failed, the last one counts. */
function entriesFrom(
  steps: readonly LoggedStep[],
  from: number,
  until: number,
): LogEntry[] {
  const kept: {first: number; entries: readonly LogEntry[]}[] = [];

  for (const {entries, kept: after} of steps) {
    const first = after.run.nextSeq - entries.length;
    while (kept.length > 0 && kept.at(-1)!.first >= first) kept.pop();
    if (first >= from && after.run.nextSeq <= until)
      kept.push({first, entries});
  }

  return kept.flatMap(s => s.entries);
}

/**
 * Runs as `<id>.json` files, and the entries the thread's file doesn't hold yet as `<id>.log.jsonl`. A step is one line
 * there, with the run it made, so a crash between the files loses nothing: the last line says how things stand, and a
 * turn's end that the thread's file didn't take in yet is taken in again.
 */
class FileRunStore implements LocalRunStore {
  private readonly loaded = new Map<string, SavedRun>();
  /** Threads whose crash-recovery fold failed with a missing checkpoint; readable, but blocked from mutating until replaced. */
  private readonly blockedRecovery = new Set<string>();

  constructor(
    private readonly dir: string,
    private readonly log: FileThreadLog,
  ) {}

  /** Highest replacement generation recorded across the cached run, saved run file, and pending steps. */
  async highestGeneration(id: string): Promise<number> {
    let highest = this.loaded.get(id)?.gen ?? 0;

    try {
      const kept = JSON.parse(readFileSync(this.file(id), 'utf8')) as SavedRun;
      if (typeof kept.gen === 'number' && Number.isInteger(kept.gen))
        highest = Math.max(highest, kept.gen);
    } catch (err) {
      if (!isMissing(err) && !(err instanceof SyntaxError)) throw err;
    }

    for (const s of await this.steps(id)) {
      const g = s.kept.gen;
      if (typeof g === 'number' && Number.isInteger(g))
        highest = Math.max(highest, g);
    }

    return highest;
  }

  async load(id: string): Promise<SavedRun | undefined> {
    const known = this.loaded.get(id);
    if (known) return known;
    let kept: SavedRun | undefined;

    try {
      kept = JSON.parse(readFileSync(this.file(id), 'utf8')) as SavedRun;
    } catch (err) {
      // Never run, or unreadable, for which its steps say how things stand.
      if (!isMissing(err) && !(err instanceof SyntaxError)) throw err;
    }

    const foldedSeq = kept?.run.foldedSeq ?? 0;
    const last = (await this.steps(id)).at(-1)?.kept;
    // A step that couldn't be saved whole is behind whatever was saved after it.
    const ahead = last && (!kept || kept.rev < last.rev);
    if (ahead) kept = last;

    if (kept && (ahead || kept.run.state !== 'idle')) {
      const fileGen = await this.log.generation(id);
      const superseded =
        (await this.replacedByOlderApp(id)) || fileGen > (kept.gen ?? 0);

      if (superseded) {
        kept = {
          ...kept,
          run: onReplaced(kept.run),
          rev: kept.rev + 1,
          ...(fileGen > 0 && {gen: fileGen}),
        };

        await writeFileAtomicAsync(this.file(id), JSON.stringify(kept));
        this.blockedRecovery.delete(id);
        this.setAside(id);
      } else if (ahead && kept.run.foldedSeq === kept.run.nextSeq) {
        try {
          await this.fold(id, kept, foldedSeq);
          this.blockedRecovery.delete(id);
        } catch (err) {
          // Transient disk/IO errors propagate so the next load retries recovery.
          if (!(err instanceof MissingCheckpointError)) throw err;
          // Missing checkpoint: keep partial reads working with the unapplied step log intact,
          // and block mutating saves until the thread is explicitly replaced.
          console.error(`Couldn't finish folding thread ${id} on load:`, err);
          this.blockedRecovery.add(id);

          return {...kept, run: {...kept.run, foldedSeq}};
        }
      }
    }

    if (kept) this.loaded.set(id, kept);

    return kept;
  }

  async save(
    id: string,
    kept: LocalRun,
    step?: {entries: readonly LogEntry[]; fold: boolean},
    options?: {replaced?: true; gen?: number},
  ): Promise<void> {
    if (this.blockedRecovery.has(id) && !options?.replaced)
      throw new MissingCheckpointError();

    // Only this process writes here, and sends no step again once the next one is saved;
    // keep every seq of the latest step so retrying a multi-entry step stays idempotent.
    const keep = step ? Math.max(1, step.entries.length) : 1;
    const before = this.loaded.get(id);

    if (options?.replaced) {
      // The replacement conversation is already on disk. Evict the cached run before any I/O so
      // even if saving fails, the next load runs recovery instead of serving stale cached steps.
      this.loaded.delete(id);
    }

    const gen =
      options?.gen !== undefined
        ? options.gen
        : options?.replaced || before === undefined
          ? await this.log.generation(id)
          : (before.gen ?? 0);

    const next: SavedRun = {
      ...kept,
      log: kept.log.slice(-keep),
      rev: (before?.rev ?? 0) + 1,
      ...(gen > 0 && {gen}),
    };

    if (next.run.state !== 'idle' && this.isIdle(id)) await this.log.mark(id);

    if (step) {
      const line: LoggedStep = {entries: step.entries, kept: next};
      await appendLinesDurableAsync(this.stepsFile(id), [JSON.stringify(line)]);
    }

    if (step?.fold) {
      await this.fold(id, next, before?.run.foldedSeq ?? 0);
      this.loaded.set(id, next);

      return;
    }

    const finalNext =
      options?.replaced && this.blockedRecovery.has(id)
        ? {...next, rev: Math.max(next.rev, ((kept as SavedRun).rev ?? 0) + 1)}
        : next;

    await writeFileAtomicAsync(this.file(id), JSON.stringify(finalNext));

    if (options?.replaced) {
      this.blockedRecovery.delete(id);
      rmSync(this.stepsFile(id), {force: true});
    }

    this.loaded.set(id, finalNext);
  }

  private isIdle(id: string): boolean {
    return (this.loaded.get(id)?.run.state ?? 'idle') === 'idle';
  }

  /** An app from before logs saved the thread, or started a turn in it, since the turn left open here. */
  private async replacedByOlderApp(id: string): Promise<boolean> {
    return (
      (await this.log.savedWithoutLog(id)) ||
      (await this.log.journal(id)).length > 0
    );
  }

  /** Keeps the steps of a turn that was replaced, where they can still be rescued by hand. */
  private setAside(id: string): void {
    const steps = this.stepsFile(id);
    if (existsSync(steps))
      renameSync(steps, join(this.dir, `${id}.replaced-${Date.now()}.jsonl`));
  }

  /** The thread's file takes in all steps from `from` on, and `kept` says so. Doing it twice gives the same. */
  private async fold(id: string, kept: SavedRun, from: number): Promise<void> {
    await this.log.fold(
      id,
      entriesFrom(await this.steps(id), from, kept.run.nextSeq),
    );

    await writeFileAtomicAsync(this.file(id), JSON.stringify(kept));
    rmSync(this.stepsFile(id), {force: true});
  }

  async entries(id: string, {run}: LocalRun): Promise<LogEntry[]> {
    if (run.nextSeq === run.foldedSeq) return [];

    return entriesFrom(await this.steps(id), run.foldedSeq, run.nextSeq);
  }

  version(id: string): Promise<number> {
    return this.log.version(id);
  }

  async legacy(id: string) {
    return {
      saved: await this.log.read(id),
      journal: await this.log.journal(id),
    };
  }

  seeded(id: string): Promise<void> {
    return this.log.clearJournal(id);
  }

  async ids(): Promise<string[]> {
    try {
      return [
        ...new Set(
          readdirSync(this.dir).flatMap(n => {
            const m = /^(.+?)(?:\.log\.jsonl|\.json)$/.exec(n);

            return m ? [m[1]!] : [];
          }),
        ),
      ];
    } catch {
      return [];
    }
  }

  async remove(id: string): Promise<void> {
    this.loaded.delete(id);
    this.blockedRecovery.delete(id);
    rmSync(this.file(id), {force: true});
    rmSync(this.stepsFile(id), {force: true});
  }

  private async steps(id: string): Promise<LoggedStep[]> {
    const path = this.stepsFile(id);
    await waitForPath(path);

    if (!existsSync(path)) return [];
    // `readLines` takes a file it can't open for an empty one.
    accessSync(path, constants.R_OK);

    return readLines<LoggedStep>(path);
  }

  private stepsFile(id: string): string {
    return join(this.dir, `${id}.log.jsonl`);
  }

  private file(id: string): string {
    return join(this.dir, `${id}.json`);
  }
}

/** Whether a process is running, e.g. another copy of the app. */
function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);

    return true;
  } catch (err) {
    // EPERM: it exists but belongs to someone else.
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
}

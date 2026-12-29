import {existsSync, mkdirSync, readFileSync, rmSync} from 'node:fs';
import {cp} from 'node:fs/promises';
import {dirname, join, relative, sep} from 'node:path';
import {gunzipSync, gzipSync} from 'node:zlib';

import type {AgentRecord, AgentStore} from '@n8n-werk/core';
import type {CoreEvent} from '@n8n-werk/protocol';

import {
  type FoldedThread,
  foldThread,
  type LogEntry,
  seedEntries,
} from '../../data/runs/log-entry';
import {hostOf, isLive, type ThreadRun} from '../../data/runs/run-rules';
import type {ThreadWriter} from '../../data/runs/thread-runs';
import {isStaleJournal, type JournalEntry} from '../../threads/thread-recovery';
import {TurnHistory} from '../../threads/turn-history';
import {writeFileAtomic} from '../durable-file';
import {FileThreadLog, type ThreadLog} from './thread-log';
import type {History, ThreadData} from './types';

/**
 * How often a running subagent's record is written at most. It's saved after every tool result, whole, and a busy one
 * with a long record would otherwise rewrite and flush megabytes many times a second, blocking the main process.
 * The first save and the last (once it has finished) go straight to disk; a crash loses at most this much progress.
 */
const AGENT_SAVE_MS = 1000;

/** Where a thread's attached files are kept in a data folder; for main, which serves them without the host. */
export function threadAttachmentsDir(dataDir: string, id: string): string {
  return join(dataDir, 'threads', id);
}

/** Where a thread's things are kept, by kind. */
export interface ThreadDirs {
  attachments: string;
  agents: string;
  turns: string;
  imported: string;
}

/** A thread as loaded, with the run its log had just before; see `ThreadFiles.load`. */
export interface LoadedThread extends FoldedThread {
  run: ThreadRun | null;
  version: number;
  size: number;
}

const turnOpen = (events: readonly CoreEvent[]): boolean =>
  events.findLastIndex(e => e.type === 'turn.started') >
  events.findLastIndex(e => e.type === 'turn.finished');

/**
 * Each thread's own things: its conversation and a running turn's journal (in its ThreadLog), and in the threads
 * folder its attachments, subagent records, turn history and what an import brought. Knows nothing of which threads
 * exist; the caller checks.
 */
export class ThreadFiles {
  /** Subagent records waiting for their next write, by file: see AGENT_SAVE_MS. */
  private readonly agentSaves = new Map<
    string,
    {record: AgentRecord | null; timer: NodeJS.Timeout}
  >();

  constructor(
    readonly dir: string,
    /** Where conversations are kept; files in `dir` when absent. */
    readonly log: ThreadLog = new FileThreadLog(dir),
  ) {
    mkdirSync(dir, {recursive: true});
  }

  dirs(id: string): ThreadDirs {
    return {
      attachments: this.attachmentsDir(id),
      agents: this.agentsDir(id),
      turns: this.turnsDir(id),
      imported: this.importedDir(id),
    };
  }

  /** Where a thread's attached files are copied. */
  attachmentsDir(id: string): string {
    return join(this.dir, id);
  }

  /** What an imported thread brought with it: the exporter's manifest, settings and Context snapshot. */
  importedDir(id: string): string {
    return join(this.dir, `${id}.imported`);
  }

  /** Each of the thread's turns' changes to its files, to rebuild them elsewhere. */
  turnHistory(id: string): TurnHistory {
    return new TurnHistory(this.turnsDir(id), id);
  }

  /** Windowed read of a single 1-based turn when backed by Postgres. */
  async readTurnWindow(
    id: string,
    turn: number,
  ): Promise<{messages: History; totalTurns: number} | null> {
    if (!this.log.readTurnWindow) return null;

    return this.log.readTurnWindow(id, turn);
  }

  /** Paged turn summary list when backed by Postgres. */
  async listTurnSummaries(
    id: string,
    offset?: number,
    limit?: number,
  ): Promise<{
    totalTurns: number;
    turns: {turn: number; preview: string; messages: number}[];
  } | null> {
    if (!this.log.listTurnSummaries) return null;

    return this.log.listTurnSummaries(id, offset, limit);
  }

  /** Whether a turn was running when the app last stopped, in this copy of the app: its journal is still there. */
  async interrupted(id: string): Promise<boolean> {
    const journal = await this.log.journal(id);
    if (journal.length === 0 || (await this.log.writtenElsewhere(id, journal)))
      return false;

    const savedEvents = this.log.readEvents
      ? await this.log.readEvents(id)
      : (await this.log.read(id)).events;

    if (isStaleJournal(savedEvents, journal)) {
      await this.clearJournal(id);

      return false;
    }

    return true;
  }

  /** Whether the thread's last saved turn was cut off (unclosed or finished with status `interrupted`). */
  async lastTurnInterrupted(id: string): Promise<boolean> {
    const savedEvents = this.log.readEvents
      ? await this.log.readEvents(id)
      : (await this.log.read(id)).events;

    const lastStart = savedEvents.findLastIndex(e => e.type === 'turn.started');
    const lastFinish = savedEvents.findLastIndex(
      e => e.type === 'turn.finished',
    );

    if (lastStart > lastFinish) return true;
    const finish = lastFinish >= 0 ? savedEvents[lastFinish] : undefined;

    return finish?.type === 'turn.finished' && finish.status === 'interrupted';
  }

  /**
   * The thread as its log says: what's saved, and the steps of an open turn. Reading changes nothing. `run` is from
   * before the rest was read, so whoever takes the thread can tell by it whether this is still all there is.
   */
  async load(id: string): Promise<LoadedThread> {
    const readOnce = async () => {
      const run = await this.log.runs.run(id);
      // Before what's saved: when the turn ends meanwhile, its steps are in both rather than in neither.
      const steps = await this.steps(id);
      const [saved, version, size] = await Promise.all([
        this.log.read(id),
        this.log.version(id),
        this.log.size(id),
      ]);

      return {
        run,
        steps,
        saved,
        version,
        size,
        folded: foldThread(saved, steps),
      };
    };

    let attempt = await readOnce();

    // A turn that shrank history (compaction, rewind, or a withdrawn turn) may have finished folding
    // between reading steps and reading the saved file. Re-read once so both come from the same state.
    if (attempt.folded.incomplete && attempt.steps.length > 0) {
      attempt = await readOnce();
    }

    if (attempt.folded.incomplete) {
      console.warn(
        `Thread ${id} had an out-of-range checkpoint in its log (saved history length ${attempt.saved.history.length}); keeping the valid prefix.`,
      );
    }

    const {incomplete: _, ...folded} = attempt.folded;

    return {
      ...folded,
      run: attempt.run,
      version: attempt.version,
      size: attempt.size,
    };
  }

  /** As `load`, leaving out the history when that saves reading it, which is most of the time. */
  async loadEvents(
    id: string,
  ): Promise<Omit<LoadedThread, 'history'> & {history: History | null}> {
    if (!this.log.readEventsWithMeta) return this.load(id);
    const [run, {events, journal, entries, version, size}] = await Promise.all([
      this.log.runs.run(id),
      this.log.readEventsWithMeta(id),
    ]);

    const steps = entries ?? (await this.log.runs.entries(id));
    if (steps.length > 0 || journal.length > 0 || turnOpen(events))
      return this.load(id);

    return {events, history: null, run, version, size};
  }

  /** The steps the saved conversation doesn't hold yet, from the log or from an app from before logs. */
  private async steps(id: string): Promise<LogEntry[]> {
    const entries = await this.log.runs.entries(id);
    if (entries.length > 0) return entries;
    const journal = await this.log.journal(id);
    if (journal.length === 0) return [];

    return seedEntries(await this.log.read(id), journal).entries;
  }

  /**
   * Reads only the last `limit` saved events without loading the full log when the backend supports `readEventTail`
   * and the thread has no crash-recovery journal. Returns `null` when unsupported or when recovery is needed.
   */
  async loadEventTail(
    id: string,
    limit: number,
  ): Promise<{
    events: CoreEvent[];
    total: number;
    omittedFinishedTurns: number;
    version?: number;
    size?: number;
  } | null> {
    if (!this.log.readEventTail) return null;
    const res = await this.log.readEventTail(id, limit);
    if (!res || res.hasJournal) return null;

    return {
      events: res.events,
      total: res.total,
      omittedFinishedTurns: res.omittedFinishedTurns ?? 0,
      version: res.version,
      size: res.size,
    };
  }

  /** Reads up to `limit` saved events strictly before `beforeSeq` when backed by Postgres/remote storage. */
  async loadEventsBefore(
    id: string,
    beforeSeq: number,
    limit: number,
  ): Promise<{
    events: CoreEvent[];
    total: number;
    hasMore: boolean;
    omittedFinishedTurns: number;
  } | null> {
    if (!this.log.readEventsBefore) return null;
    const res = await this.log.readEventsBefore(id, beforeSeq, limit);
    if (!res) return null;

    return {
      events: res.events,
      total: res.total,
      hasMore: res.hasMore,
      omittedFinishedTurns: res.omittedFinishedTurns ?? 0,
    };
  }

  /** Reads specific saved events by their `seq` numbers for lazy tool-detail hydration. */
  async loadEventsBySeqs(
    id: string,
    seqs: readonly number[],
  ): Promise<CoreEvent[]> {
    if (seqs.length === 0) return [];
    if (this.log.readEventsBySeqs) return this.log.readEventsBySeqs(id, seqs);
    const want = new Set(seqs);
    const all = await this.peekEvents(id);

    return all.filter(e => want.has(e.seq));
  }

  /** The thread's events with an open turn's steps, read only. */
  async peekEvents(id: string): Promise<CoreEvent[]> {
    return (await this.loadEvents(id)).events;
  }

  /** The thread's history with an open turn's steps, read only. */
  async peekHistory(id: string): Promise<History> {
    const steps = await this.steps(id);

    if (steps.length > 0) {
      const saved = await this.log.read(id);
      const folded = foldThread(saved, steps);
      if (!folded.incomplete) return folded.history;

      const retrySteps = await this.steps(id);
      const retrySaved = await this.log.read(id);
      const retried = foldThread(retrySaved, retrySteps);

      if (retried.incomplete) {
        console.warn(
          `Thread ${id} had an out-of-range checkpoint in its log (saved history length ${retrySaved.history.length}); keeping the valid prefix.`,
        );
      }

      return retried.history;
    }

    return this.log.readHistory
      ? this.log.readHistory(id)
      : (await this.log.read(id)).history;
  }

  /** The version of the saved thread, to tell whether another copy of the app saved it. */
  async version(id: string): Promise<number> {
    return this.log.version(id);
  }

  /** The saved thread's size in bytes, 0 if there's none: roughly how much memory it takes loaded. */
  async size(id: string): Promise<number> {
    return this.log.size(id);
  }

  /** The version of the saved thread and its journal together: what peekEvents reads. */
  async eventsVersion(id: string): Promise<string> {
    return this.log.eventsVersion(id);
  }

  /** Saves the whole thread, atomically. */
  async write(
    id: string,
    data: ThreadData,
    writer?: ThreadWriter,
  ): Promise<void> {
    await this.log.write(id, data, writer);
  }

  /** Which host runs the thread now, or null. */
  async runningHost(id: string): Promise<string | null> {
    if (this.log.leaseOwner) return this.log.leaseOwner(id);
    const run = await this.log.runs.run(id);

    return run && isLive(run, Date.now()) ? hostOf(run.owner!) : null;
  }

  private async clearJournal(id: string): Promise<void> {
    await this.log.clearJournal(id);
  }

  /** Copies what a fork keeps of its source: attachments and subagents, and an import's files when it was one. */
  async copyForFork(
    sourceId: string,
    id: string,
    imported: boolean,
  ): Promise<void> {
    const copies: Promise<void>[] = [];
    const attachments = this.attachmentsDir(sourceId);

    if (existsSync(attachments)) {
      copies.push(
        cp(attachments, this.attachmentsDir(id), {
          recursive: true,
          filter: src => {
            const rel = relative(attachments, src).split(sep).join('/');
            if (!rel) return true;
            if (rel === 'browser' || rel.startsWith('browser/')) return false;
            if (/^previews\/[^/]+\.thumbs(?:\/|$)/.test(rel)) return false;

            return true;
          },
        }),
      );
    }

    // Subagent transcripts too, so the fork can show them and resume an interrupted one.
    const agents = this.agentsDir(sourceId);
    this.flushAgentSaves(agents);
    if (existsSync(agents))
      copies.push(cp(agents, this.agentsDir(id), {recursive: true}));
    const importedDir = this.importedDir(sourceId);
    if (imported && existsSync(importedDir))
      copies.push(cp(importedDir, this.importedDir(id), {recursive: true}));

    await Promise.all(copies);
  }

  /** Removes everything kept for the thread. */
  async remove(id: string): Promise<void> {
    this.turnHistory(id).remove();
    await this.log.remove(id);
    // Clean any legacy pre-database JSON files left beside the database as well as attachments, subagents, and imports.
    rmSync(join(this.dir, `${id}.json`), {force: true});
    rmSync(join(this.dir, `${id}.journal.jsonl`), {force: true});
    rmSync(this.attachmentsDir(id), {recursive: true, force: true});
    this.dropAgentSaves(this.agentsDir(id));
    rmSync(this.agentsDir(id), {recursive: true, force: true});
    rmSync(this.importedDir(id), {recursive: true, force: true});
  }

  /** Removes what a failed import left behind. */
  async removeImport(id: string): Promise<void> {
    const dirs = this.dirs(id);

    for (const dir of [
      dirs.attachments,
      dirs.agents,
      dirs.turns,
      dirs.imported,
    ])
      rmSync(dir, {recursive: true, force: true});
    await this.log.remove(id);
  }

  /**
   * Everything stored for a thread, for exporting it: its conversation, an open turn's steps included, and its folders.
   */
  async sources(
    id: string,
  ): Promise<ThreadDirs & {saved: ThreadData; journal: JournalEntry[]}> {
    this.flushAgentSaves(this.agentsDir(id));
    const {history, events} = await this.load(id);

    return {
      saved: {history, events},
      journal: [],
      ...this.dirs(id),
    };
  }

  /** Where a thread's subagents keep their records, one gzipped JSON file each (with legacy .json read fallback). */
  agentStore(threadId: string): AgentStore {
    const validate = (agentId: string) => {
      if (!/^[\w-]{1,100}$/.test(agentId))
        throw new Error(`Invalid subagent id "${agentId}".`);
    };

    const gzFile = (agentId: string) => {
      validate(agentId);

      return join(this.agentsDir(threadId), `${agentId}.json.gz`);
    };

    const legacyFile = (agentId: string) => {
      validate(agentId);

      return join(this.agentsDir(threadId), `${agentId}.json`);
    };

    const write = (path: string, record: AgentRecord) => {
      mkdirSync(this.agentsDir(threadId), {recursive: true});
      writeFileAtomic(path, gzipSync(Buffer.from(JSON.stringify(record))));

      if (path.endsWith('.json.gz')) {
        rmSync(path.slice(0, -3), {force: true});
      }
    };

    return {
      load: agentId => {
        const path = gzFile(agentId);
        this.flushAgentSave(path);

        try {
          const raw = readFileSync(path);
          const json =
            raw.length >= 2 && raw[0] === 0x1f && raw[1] === 0x8b
              ? gunzipSync(raw).toString('utf8')
              : raw.toString('utf8');

          return JSON.parse(json) as AgentRecord;
        } catch {
          try {
            return JSON.parse(
              readFileSync(legacyFile(agentId), 'utf8'),
            ) as AgentRecord;
          } catch {
            return undefined;
          }
        }
      },
      save: record => {
        const path = gzFile(record.id);
        const waiting = this.agentSaves.get(path);

        // Finished: written now, along with anything waiting.
        if (record.status !== 'running') {
          if (waiting) clearTimeout(waiting.timer);
          this.agentSaves.delete(path);
          write(path, record);

          return;
        }

        // Saved recently: the latest state goes when the wait is over. The caller goes on adding events to the record
        // and replaces its history at each checkpoint, so a shallow copy keeps the two matching.
        if (waiting) {
          waiting.record = {...record, events: [...record.events]};

          return;
        }

        write(path, record);
        const timer = setTimeout(
          () => this.flushAgentSave(path),
          AGENT_SAVE_MS,
        );

        timer.unref?.();
        this.agentSaves.set(path, {record: null, timer});
      },
    };
  }

  /** Writes the subagent records waiting for their turn, all of them (e.g. before the app quits) or those in `dir`. */
  flushAgentSaves(dir?: string): void {
    // Deleting entries while iterating a Map is safe.
    for (const path of this.agentSaves.keys())
      if (!dir || dirname(path) === dir) this.flushAgentSave(path);
  }

  /** Writes a subagent record waiting for its turn, if there is one. */
  private flushAgentSave(path: string): void {
    const waiting = this.agentSaves.get(path);
    if (!waiting) return;
    clearTimeout(waiting.timer);
    this.agentSaves.delete(path);
    if (!waiting.record) return;

    try {
      mkdirSync(dirname(path), {recursive: true});
      writeFileAtomic(
        path,
        gzipSync(Buffer.from(JSON.stringify(waiting.record))),
      );

      if (path.endsWith('.json.gz')) {
        rmSync(path.slice(0, -3), {force: true});
      }
    } catch (err) {
      console.error(`Couldn't save the subagent record ${path}:`, err);
    }
  }

  /** Forgets the subagent records waiting in `dir`, which is being removed. */
  private dropAgentSaves(dir: string): void {
    for (const [path, waiting] of this.agentSaves) {
      if (dirname(path) !== dir) continue;
      clearTimeout(waiting.timer);
      this.agentSaves.delete(path);
    }
  }

  private turnsDir(id: string): string {
    return join(this.dir, `${id}.turns`);
  }

  private agentsDir(id: string): string {
    return join(this.dir, `${id}.agents`);
  }
}

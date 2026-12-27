import {randomUUID} from 'node:crypto';

import {z} from 'zod';

import {documentStorage} from '../data/file-documents';
import {JsonDoc} from '../data/json-doc';
import type {DocumentStorage} from '../data/storage';
import {WATCH_LIMITS} from './limits';
import {normalize, overlap} from './text';
import type {WatchCandidate} from './types';

/**
 * Evidence: what the watch has noticed, apart from what it has saved. Memory used to be decided on first sight: a
 * candidate was saved or thrown away, and saying the same thing again in another conversation changed nothing. Here
 * every candidate that is safe to keep leaves a trace:
 *
 *   - a signal is a candidate not saved yet (a guess, a fact about where code lives, or one the budget held back),
 *     with the conversations it was seen in. Seen in enough of them, it is promoted to memory;
 *   - a tally per saved entry of the conversations that restated it and of what became of the turns it was recalled
 *     in, which is what its strength comes from: what keeps coming up and goes well is recalled first and kept up
 *     front; what the user corrects the agent after, or says had nothing to do with the work, falls back.
 *
 * It is the watch's own state, like the ledger: never shown to the agent, and losing it only forgets the counts.
 */

const Signal = z.preprocess(
  raw => {
    if (!raw || typeof raw !== 'object') return raw;
    const obj = raw as Record<string, unknown>;

    if (obj.workspaceId === undefined && typeof obj.projectId === 'string') {
      const {projectId, ...rest} = obj;

      return {...rest, workspaceId: projectId};
    }

    return raw;
  },
  z.object({
    id: z.string(),
    /** Whose memory it would go to, as its source named it; a system's signals are shared by every project. */
    scope: z.preprocess(
      v => (v === 'project' ? 'workspace' : v),
      z.enum(['user', 'workspace', 'system']),
    ),
    workspaceId: z.string(),
    system: z.string().optional(),
    /** As last worded. */
    text: z.string(),
    /** How many times each conversation showed it, by thread id. */
    threads: z.record(z.string(), z.number().int().min(1)),
    firstAt: z.number(),
    lastAt: z.number(),
    /** The proposal it became, while that waits for the user. */
    proposalId: z.string().optional(),
    /** What the classifier last called it, so seeing it again in the same conversation costs no model call. */
    kind: z.string().optional(),
    /** Why it was judged not worth keeping; seeing it again is dropped without asking the classifier again. */
    dead: z.string().optional(),
  }),
);

export type Signal = z.infer<typeof Signal>;

const Tally = z.object({
  /** Conversations that showed or restated the entry, newest last. */
  threads: z.array(z.string()),
  /** Times it was brought up in a thread because the work touched it. */
  recalled: z.number().int().min(0),
  /** Of those, the turns that then ran to their end without the user stepping in, and where the agent acted on it. */
  used: z.number().int().min(0).default(0),
  /** The turns that ran to their end with nothing in what the agent did or said that came from it. */
  ignored: z.number().int().min(0).default(0),
  /** And the turns the user interrupted or stopped: a hint, not proof, that it didn't help. */
  corrected: z.number().int().min(0).default(0),
  /** Times the user said it had nothing to do with the thread it was brought up in. */
  dismissed: z.number().int().min(0).default(0),
  lastAt: z.number(),
});

type Tally = z.infer<typeof Tally>;

const State = z.object({
  version: z.literal(1),
  signals: z.array(Signal),
  entries: z.record(z.string(), Tally),
});

type State = z.infer<typeof State>;

const DAY = 24 * 60 * 60_000;
/** A signal's id, told apart from an entry's when the classifier names what a candidate restates. */
const SIGNAL_PREFIX = 'sg_';

export const isSignalId = (id: string | undefined): id is string =>
  id?.startsWith(SIGNAL_PREFIX) === true;

/** What a turn the user stepped into, and their saying an entry didn't belong, weigh against a turn that went well. */
const CORRECTED = 0.5;
/** Brought up and not acted on: a weak sign it came up for the wrong reason, but one that adds up. */
const IGNORED = 0.2;
const DISMISSED = 3;

/**
 * How much an entry has earned its place, as a multiplier around 1: more for each conversation that showed it and
 * each turn it was recalled in that went well, less the longer ago that was, and less again when the turns it was
 * recalled in were corrected or the user said it didn't belong. Being recalled earns nothing by itself: that only
 * says its words matched. An entry nothing is known about counts as 1.
 */
export function strengthOf(
  t: z.input<typeof Tally> | undefined,
  now: number,
): number {
  if (!t) return 1;
  const used = t.used ?? 0;
  const earned =
    1 + 0.35 * Math.log1p(t.threads.length) + 0.15 * Math.log1p(used);

  const fresh =
    0.6 + 0.4 * 0.5 ** (Math.max(0, now - t.lastAt) / WATCH_LIMITS.fadeMs);

  // The share of its recalls that went well, starting from the benefit of the doubt.
  const trust =
    (1 + used) /
    (1 +
      used +
      CORRECTED * (t.corrected ?? 0) +
      IGNORED * (t.ignored ?? 0) +
      DISMISSED * (t.dismissed ?? 0));

  return earned * fresh * Math.max(0.2, trust);
}

export class Evidence {
  private readonly doc: JsonDoc<State>;
  private state: State;
  private pendingWrite: Promise<void> = Promise.resolve();

  private constructor(
    /** The data folder, or the storage to keep the evidence in. */
    where: string | DocumentStorage,
    private readonly now: () => number,
  ) {
    this.doc = new JsonDoc<State>(
      documentStorage(where).documents,
      'memory/evidence.json',
      () => ({version: 1, signals: [], entries: {}}),
      {
        parse: raw => State.parse(raw),
        // Only counts are lost; they build up again.
        onError: error =>
          console.warn(
            '[memory-watch] evidence unreadable, starting over:',
            error,
          ),
      },
    );

    this.state = {version: 1, signals: [], entries: {}};
  }

  static async open(
    where: string | DocumentStorage,
    now: () => number,
  ): Promise<Evidence> {
    const ev = new Evidence(where, now);
    ev.state = await ev.doc.read();

    return ev;
  }

  async flush(): Promise<void> {
    await this.pendingWrite;
  }

  private save(): void {
    const now = this.now();

    // Seen once and never again: it wasn't a pattern. The newest are kept when there are too many.
    this.state.signals = this.state.signals
      .filter(
        s =>
          (Object.keys(s.threads).length > 1 && !s.dead) ||
          now - s.lastAt < WATCH_LIMITS.signalDays * DAY,
      )
      .sort((a, b) => a.lastAt - b.lastAt)
      .slice(-WATCH_LIMITS.keepSignals);

    const snapshot = structuredClone(this.state);
    this.pendingWrite = this.pendingWrite
      .then(() => this.doc.write(snapshot))
      .catch(error => {
        console.warn('[memory-watch] evidence not saved:', error);
      });
  }

  /** Signals a candidate could be another sighting of: the same kind of memory, for the same project or system. */
  private peers(
    c: Pick<WatchCandidate, 'scope' | 'workspaceId' | 'system'>,
  ): Signal[] {
    return this.state.signals.filter(
      s =>
        s.scope === c.scope &&
        (c.scope === 'user' ||
          (c.scope === 'system'
            ? s.system === c.system
            : s.workspaceId === c.workspaceId)),
    );
  }

  private match(c: WatchCandidate, text: string): Signal | undefined {
    const key = normalize(text);
    let best: Signal | undefined;
    let score: number = WATCH_LIMITS.similar;

    for (const s of this.peers(c)) {
      if (normalize(s.text) === key) return s;
      const o = overlap(s.text, text);

      if (o >= score) {
        best = s;
        score = o;
      }
    }

    return best;
  }

  /** In how many conversations a candidate has been seen so far, before this sighting is counted. */
  peek(c: WatchCandidate, text: string): number {
    const s = this.match(c, text);

    return s ? Object.keys(s.threads).length : 0;
  }

  /** Counts a sighting of a candidate, as a new signal or one more for the signal it restates. */
  sight(c: WatchCandidate, text: string): Signal {
    const now = this.now();
    let s = this.match(c, text);

    if (!s) {
      s = {
        id: `${SIGNAL_PREFIX}${randomUUID()}`,
        scope: c.scope,
        workspaceId: c.workspaceId,
        ...(c.system && {system: c.system}),
        text,
        threads: {},
        firstAt: now,
        lastAt: now,
      };

      this.state.signals.push(s);
    }

    s.text = text;
    s.lastAt = now;
    s.threads[c.threadId] = (s.threads[c.threadId] ?? 0) + 1;
    this.save();

    return s;
  }

  /** Signals the classifier is shown next to memory, newest first, so a rewording is known for what it restates. */
  known(
    c: Pick<WatchCandidate, 'scope' | 'workspaceId' | 'system'>,
    skip: ReadonlySet<string>,
  ): {id: string; text: string}[] {
    const all = this.state.signals.filter(
      s =>
        !skip.has(s.id) &&
        !s.proposalId &&
        !s.dead &&
        (s.scope === 'user' ||
          s.workspaceId === c.workspaceId ||
          (s.scope === 'system' && s.system === c.system)),
    );

    return all
      .sort((a, b) => b.lastAt - a.lastAt)
      .slice(0, WATCH_LIMITS.signalsForModel)
      .map(s => ({id: s.id, text: s.text}));
  }

  /** In how many conversations a signal has been seen. */
  threads(signalId: string): number {
    const s = this.state.signals.find(x => x.id === signalId);

    return s ? Object.keys(s.threads).length : 0;
  }

  /**
   * A signal turned out to say what another already does: its sightings move there. Returns the signal that holds
   * them now, which is `signalId` itself when `intoId` is gone.
   */
  merge(signalId: string, intoId: string): string {
    const from = this.state.signals.find(s => s.id === signalId);
    const into = this.state.signals.find(s => s.id === intoId);
    if (!from || !into || from === into) return signalId;

    for (const [t, n] of Object.entries(from.threads))
      into.threads[t] = (into.threads[t] ?? 0) + n;
    into.text = from.text;
    delete into.dead;
    into.lastAt = Math.max(into.lastAt, from.lastAt);
    this.state.signals = this.state.signals.filter(s => s !== from);
    this.save();

    return into.id;
  }

  /** The classifier's kind for a signal that has to wait for more conversations. */
  judged(signalId: string, kind: string): void {
    const s = this.state.signals.find(x => x.id === signalId);
    if (!s || s.kind === kind) return;
    s.kind = kind;
    this.save();
  }

  /** A signal was judged not worth keeping (a one-run figure, a change note): remembered, so it isn't judged again. */
  dismiss(signalId: string, why: string): void {
    const s = this.state.signals.find(x => x.id === signalId);
    if (!s) return;
    s.dead = why;
    this.save();
  }

  /** A signal became a proposal the user has yet to answer; it isn't suggested again meanwhile. */
  waiting(signalId: string, proposalId: string): void {
    const s = this.state.signals.find(x => x.id === signalId);
    if (!s) return;
    s.proposalId = proposalId;
    this.save();
  }

  /** The user answered the proposal a signal became: its sightings go to the entry, or it is forgotten. */
  answered(proposalId: string, entryId: string | undefined): void {
    const s = this.state.signals.find(x => x.proposalId === proposalId);
    if (s) this.settle(s.id, entryId);
  }

  /**
   * A signal is done: it became the entry `entryId`, or restated it, and its sightings count for that entry from now
   * on; without an entry it is simply dropped (it turned out not to be worth keeping).
   */
  settle(signalId: string, entryId?: string): void {
    const s = this.state.signals.find(x => x.id === signalId);
    if (!s) return;
    this.state.signals = this.state.signals.filter(x => x !== s);

    if (entryId) {
      const t = this.tally(entryId);
      t.threads = [...new Set([...t.threads, ...Object.keys(s.threads)])].slice(
        -WATCH_LIMITS.keepThreads,
      );

      t.lastAt = Math.max(t.lastAt, s.lastAt);
    }

    this.save();
  }

  private tally(entryId: string): Tally {
    return (this.state.entries[entryId] ??= {
      threads: [],
      recalled: 0,
      used: 0,
      ignored: 0,
      corrected: 0,
      dismissed: 0,
      lastAt: this.now(),
    });
  }

  /** A conversation showed or restated an entry memory already has. */
  reinforce(entryId: string, threadId: string): void {
    const t = this.tally(entryId);
    t.threads = [...t.threads.filter(x => x !== threadId), threadId].slice(
      -WATCH_LIMITS.keepThreads,
    );

    t.lastAt = this.now();
    this.save();
  }

  /** Entries were brought up in a thread because its work touched them. What came of it is told to `outcome`. */
  recalled(entryIds: readonly string[]): void {
    if (!entryIds.length) return;
    for (const id of entryIds) this.tally(id).recalled++;
    this.save();
  }

  /**
   * The turn entries were recalled in ended: it ran to its end (`used`, which also keeps them fresh), or the user
   * interrupted or stopped it (`corrected`); or it ran to its end without the agent acting on them (`ignored`).
   */
  outcome(
    entryIds: readonly string[],
    what: 'used' | 'corrected' | 'ignored',
  ): void {
    if (!entryIds.length) return;

    for (const id of entryIds) {
      const t = this.tally(id);
      t[what] = (t[what] ?? 0) + 1;
      if (what === 'used') t.lastAt = this.now();
    }

    this.save();
  }

  /** The user said an entry had nothing to do with the thread it was brought up in. */
  notRelevant(entryId: string): void {
    this.tally(entryId).dismissed++;
    this.save();
  }

  /** What is counted for an entry; for tests and a later view of what is being learned. */
  tallyOf(entryId: string): Tally | undefined {
    return this.state.entries[entryId];
  }

  /** An entry is gone; so is what was counted for it. */
  forget(entryId: string): void {
    if (!(entryId in this.state.entries)) return;
    delete this.state.entries[entryId];
    this.save();
  }

  /** Every counted entry's strength, by id. */
  strengths(): Record<string, number> {
    const now = this.now();

    return Object.fromEntries(
      Object.entries(this.state.entries).map(([id, t]) => [
        id,
        strengthOf(t, now),
      ]),
    );
  }

  /** In how many conversations each counted entry was seen, by id. */
  seen(): Record<string, number> {
    return Object.fromEntries(
      Object.entries(this.state.entries).map(([id, t]) => [
        id,
        t.threads.length,
      ]),
    );
  }

  /** Signals not saved yet, newest first; for tests and a later view of what is being learned. */
  signals(): Signal[] {
    return [...this.state.signals].sort((a, b) => b.lastAt - a.lastAt);
  }
}

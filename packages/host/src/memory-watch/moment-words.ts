import {callsSubject, searchWords} from '@n8n-werk/core';
import type {CoreEvent} from '@n8n-werk/protocol';
import {z} from 'zod';

import {documentStorage} from '../data/file-documents';
import {JsonDoc} from '../data/json-doc';
import type {DocumentStorage} from '../data/storage';

/**
 * How many threads each word turned up in, in the user's messages (`turn`) and in what the agent's commands did
 * (`step`). Recall weighs a cue by this rather than by how many entries have it: "git" is in few entries but nearly
 * every thread's commands, so it says nothing about which entry a git command is about.
 */
const Kind = z.object({
  threads: z.number().int().min(0),
  words: z.record(z.string(), z.number().int().min(0)),
});

const State = z.object({
  version: z.literal(1),
  turn: Kind,
  step: Kind,
  /** Threads already counted, newest last, so a thread counts once for each word. */
  counted: z.array(z.string()),
  /** Earlier threads were read in to start the counts. */
  filled: z.boolean().default(false),
});

type State = z.infer<typeof State>;
type MomentKind = 'turn' | 'step';

/** A word is everyday once it's in this share of threads, after this many threads are counted. */
const EVERYDAY_THREAD_SHARE = 0.15;
const EVERYDAY_AFTER_THREADS = 20;
const KEEP_COUNTED = 2000;
/** Words in fewer threads than this are dropped when the file grows past `KEEP_WORDS`. */
const KEEP_WORDS = 5000;
const SAVE_AFTER_MS = 5000;

const empty = (): State => ({
  version: 1,
  turn: {threads: 0, words: {}},
  step: {threads: 0, words: {}},
  counted: [],
  filled: false,
});

export class MomentWordStats {
  private readonly doc: JsonDoc<State>;
  private state: State;
  /** Words seen in each open thread so far, by kind, so a thread counts once per word. */
  private readonly open = new Map<string, Record<MomentKind, Set<string>>>();
  private timer: ReturnType<typeof setTimeout> | undefined;
  private pendingWrite: Promise<void> = Promise.resolve();
  private dirty = false;

  private constructor(
    /** The data folder, or the storage to keep the counts in. */
    where: string | DocumentStorage,
  ) {
    this.doc = new JsonDoc<State>(
      documentStorage(where).documents,
      'memory/moment-words.json',
      empty,
      {parse: raw => State.parse(raw)},
    );

    this.state = empty();
  }

  static async open(where: string | DocumentStorage): Promise<MomentWordStats> {
    const stats = new MomentWordStats(where);
    stats.state = await stats.doc.read();

    return stats;
  }

  /** Counts the words of a thread's event: the user's own messages, and the commands the agent ran. */
  onEvent(threadId: string, event: CoreEvent): void {
    if (event.type === 'turn.started' && !event.intent)
      this.count(threadId, 'turn', event.text);
    else if (event.type === 'turn.steered')
      this.count(threadId, 'turn', event.text);
    else if (event.type === 'tool.started' && event.input !== undefined) {
      const {text} = callsSubject([{tool: event.tool, input: event.input}]);
      if (text) this.count(threadId, 'step', text);
    }
  }

  private count(threadId: string, kind: MomentKind, text: string): void {
    let seen = this.open.get(threadId);

    if (!seen) {
      seen = {turn: new Set(), step: new Set()};
      this.open.set(threadId, seen);
      // Only the newest open threads are kept apart; an old one coming back counts its words again.
      if (this.open.size > 200)
        this.open.delete(this.open.keys().next().value!);
    }

    const k = this.state[kind];
    const counted = this.state.counted.includes(`${kind}:${threadId}`);

    if (!counted) {
      k.threads++;
      this.state.counted.push(`${kind}:${threadId}`);
      this.state.counted = this.state.counted.slice(-KEEP_COUNTED);
    }

    for (const w of new Set(searchWords(text.slice(0, 1200)))) {
      if (seen[kind].has(w)) continue;
      seen[kind].add(w);
      k.words[w] = (k.words[w] ?? 0) + 1;
    }

    this.later();
  }

  /** The words found everyday so far, for recall. */
  everyday(): {turn: string[]; step: string[]} {
    const of = (k: State['turn']) =>
      k.threads < EVERYDAY_AFTER_THREADS
        ? []
        : Object.entries(k.words).flatMap(([w, n]) =>
            n / k.threads >= EVERYDAY_THREAD_SHARE ? [w] : [],
          );

    return {turn: of(this.state.turn), step: of(this.state.step)};
  }

  private later(): void {
    this.dirty = true;
    if (this.timer) return;
    this.timer = setTimeout(() => void this.flush(), SAVE_AFTER_MS);
    this.timer.unref?.();
  }

  async flush(): Promise<void> {
    clearTimeout(this.timer);
    this.timer = undefined;
    if (!this.dirty) return this.pendingWrite;
    this.dirty = false;

    for (const kind of ['turn', 'step'] as const) {
      const k = this.state[kind];
      const entries = Object.entries(k.words);
      if (entries.length > KEEP_WORDS)
        k.words = Object.fromEntries(
          entries.sort((a, b) => b[1] - a[1]).slice(0, KEEP_WORDS),
        );
    }

    const snapshot = structuredClone(this.state);
    this.pendingWrite = this.pendingWrite
      .then(() => this.doc.write(snapshot))
      .catch(error => {
        console.warn('[memory-watch] moment words not saved:', error);
      });

    await this.pendingWrite;
  }

  get filled(): boolean {
    return this.state.filled;
  }

  /** Earlier threads have been read in; the counts aren't started again. */
  markFilled(): void {
    this.state.filled = true;
    this.dirty = true;
    this.open.clear();
    void this.flush();
  }

  /** Counts a whole thread at once, from its saved events; for filling the counts from threads seen before. */
  countThread(threadId: string, events: readonly CoreEvent[]): void {
    if (
      this.state.counted.includes(`turn:${threadId}`) ||
      this.state.counted.includes(`step:${threadId}`)
    )
      return;
    for (const e of events) this.onEvent(threadId, e);
    this.open.delete(threadId);
  }
}

import {
  classifyCandidates,
  type DurableCandidate,
  type MemoryKind,
  type MemoryLabel,
  rankBM25,
  reviewThread,
} from '@n8n-werk/core';
import {
  type CoreEvent,
  type MemoryEntry,
  type MemoryProposalInput,
  type MemoryScope,
  isOutsideSource,
  memoryDetailsText,
  PROFILE_TOPIC,
} from '@n8n-werk/protocol';

import {DETECTORS} from './detectors';
import {Evidence, isSignalId} from './evidence';
import {POST_GUARDS, PRE_GUARDS} from './guards';
import {Ledger} from './ledger';
import {WATCH_LIMITS} from './limits';
import {MomentWordStats} from './moment-words';
import {plan, restates} from './policy';
import {actedOn, collapse, normalize} from './text';
import {toolSource} from './transcript';
import type {
  Guard,
  GuardContext,
  MemoryWatchDeps,
  ReviewRequest,
  WatchCandidate,
  WatchDecision,
} from './types';

export type * from './types';

/**
 * Memory watch: the one gate background memory writes go through.
 *
 *   agent's memory tool ──▶ ┐
 *   detectors ──candidates──▶ ┐
 *   detectors ──review──▶ review model ──▶ ├─▶ pre guards ─▶ classifier ─▶ pre + post guards ─▶ evidence ─▶ policy ─▶ store
 *   Observer ──candidates──▶ ┘                                                 │                              │
 *                                                          ledger (budgets, rejections, feedback, audit) ◀──────┘
 *
 * Detectors (./detectors) turn thread events into candidates or review requests. Guards (./guards) are independent
 * checks run in order; the first that fails drops the candidate. The classifier labels survivors in one model call
 * per thread; without it, nothing is saved without the user. Evidence (./evidence) is what makes the watch learn
 * over time rather than decide on first sight: every background candidate that is safe to keep counts as a sighting,
 * one that restates an entry strengthens it, and a guess (or a fact about where code lives) waits there until enough
 * conversations show it. The policy (./policy) holds the invariants no rule can lift. The ledger (./ledger) owns the
 * budgets, rejections and audit log. In `shadow` mode every step runs but nothing is written to memory or evidence.
 * The agent's memory tool goes through it too (see `fromAgent`); dreaming keeps its own path.
 */

/** What the watch did with one of the agent's writes, told back to the agent. */
export interface AgentWriteOutcome {
  action: Exclude<WatchDecision['action'], 'noted'>;
  why: string;
}

/** What a cleanup pass found and proposed. */
export interface CleanupReport {
  checked: number;
  proposed: number;
  /** Entries it couldn't judge, e.g. when no model could be called. */
  skipped: number;
}

interface ThreadState {
  transcript: string[];
  /** The transcript's length in characters, kept as lines come and go. */
  size: number;
  assistant: string;
  detectors: Map<string, unknown>;
  requests: ReviewRequest[];
  timer?: NodeJS.Timeout;
  /** The current turn, from 1. */
  turn?: number;
  /** Where each running tool call reads from, by call id. */
  calls?: Map<string, string>;
  /** Entries brought up for the agent in the current turn, to count what came of it when the turn ends. */
  recalled?: Map<string, string>;
  /** What the agent wrote and the inputs of the calls it made since something was recalled, to see what it used. */
  after?: string;
  /** The user interrupted the current turn. */
  steered?: boolean;
}

/** How many threads' watch state is held; the least recently active idle ones beyond it are dropped. */
const KEEP_THREADS = 30;
/** How much of what the agent did after a recall is kept to judge whether it used it. */
const AFTER_CHARS = 12_000;
const clip = (s: string) => s.slice(-AFTER_CHARS);

/** How strongly a candidate is known, for deciding which of a batch the budget lets through first. */
const weight = (c: WatchCandidate, seen: number) =>
  (c.source === 'agent' ? 8 : 0) +
  (c.from === 'user' ? 4 : 0) +
  (c.source === 'redirection' || c.source === 'fail-pass' ? 2 : 0) +
  Math.min(seen, 3);

/**
 * Whether a candidate the classifier called `kind` is known well enough to become memory now. The user's own words, a correction, a
 * command that failed then worked, a gotcha, and anything else seen or read rather than guessed are; a guess, and a
 * fact about where code lives (which the code itself answers), wait until another conversation shows them too.
 */
export function ready(
  c: Pick<WatchCandidate, 'source' | 'from' | 'confidence'>,
  kind: MemoryKind | undefined,
  threads: number,
): boolean {
  // Without a label nothing saves on its own anyway: it goes to the user, as it always did.
  if (!kind || threads >= WATCH_LIMITS.repeatThreads) return true;
  if (c.from === 'user' && c.confidence === 'observed') return true;
  if (c.source === 'redirection' || c.source === 'fail-pass') return true;
  if (kind === 'gotcha') return true;

  return c.confidence === 'observed' && kind !== 'structure';
}

export class MemoryWatch {
  private readonly ledger: Ledger;
  private readonly evidence: Evidence;
  private readonly words: MomentWordStats;
  private readonly threads = new Map<string, ThreadState>();
  private queue: Promise<unknown> = Promise.resolve();
  private stopped = false;

  private constructor(
    private readonly deps: MemoryWatchDeps,
    ledger: Ledger,
    evidence: Evidence,
    words: MomentWordStats,
  ) {
    this.ledger = ledger;
    this.evidence = evidence;
    this.words = words;
  }

  static async open(deps: MemoryWatchDeps): Promise<MemoryWatch> {
    const where = deps.storage ?? deps.dataDir;
    const now = () => deps.now?.() ?? Date.now();
    const [ledger, evidence, words] = await Promise.all([
      Ledger.open(where, now),
      Evidence.open(where, now),
      MomentWordStats.open(where),
    ]);

    return new MemoryWatch(deps, ledger, evidence, words);
  }

  /** Words so common in threads' messages and commands that recall doesn't take them as a reason on their own. */
  everyday(): {turn: string[]; step: string[]} {
    return this.words.everyday();
  }

  /** Whether earlier threads still need reading in to start the counts of everyday words. */
  needsWordCounts(): boolean {
    return !this.words.filled;
  }

  /** Counts the words of a thread seen before the counts were kept. */
  countThread(threadId: string, events: readonly CoreEvent[]): void {
    this.words.countThread(threadId, events);
  }

  /** Earlier threads are all read in. */
  countedWords(): void {
    this.words.markFilled();
  }

  private now(): number {
    return this.deps.now?.() ?? Date.now();
  }

  /** The audit log, oldest first. */
  decisions(): Promise<WatchDecision[]> {
    return this.ledger.decisions();
  }

  /** What the watch's model calls have used. */
  usage(): {inputTokens: number; outputTokens: number; calls: number} {
    return this.ledger.usage();
  }

  async stop(): Promise<void> {
    this.stopped = true;
    for (const t of this.threads.values()) clearTimeout(t.timer);
    this.threads.clear();
    await Promise.all([
      this.words.flush(),
      this.ledger.flush(),
      this.evidence.flush(),
    ]);
  }

  /** Waits for everything submitted so far; for tests and shutdown. */
  idle(): Promise<unknown> {
    return this.queue;
  }

  /**
   * The user answered a card: learn from it if it was the watch's. Rejected text is never suggested again; an
   * approved one's sightings count for the entry it became.
   */
  feedback(proposalId: string, approved: boolean, entryId?: string): void {
    this.ledger.answered(proposalId, approved);
    this.evidence.answered(proposalId, approved ? entryId : undefined);
  }

  /** The user removed an entry themselves: it isn't suggested again, and what was counted for it goes. */
  removedByUser(entry: Pick<MemoryEntry, 'id' | 'text'>): void {
    // One the watch saved without asking counts against its source, like a rejected card.
    this.ledger.removed(entry.id);
    this.ledger.reject([entry.text]);
    this.evidence.forget(entry.id);
  }

  /** Texts the user rejected in an earlier copy of the app's data, carried over so they aren't suggested here. */
  importRejections(texts: readonly string[]): void {
    this.ledger.reject(texts);
  }

  /**
   * The user said an entry brought up in a thread had nothing to do with it: the clearest sign recall got it wrong,
   * so it counts for much less from now on.
   */
  notRelevant(entryId: string): void {
    this.evidence.notRelevant(entryId);
  }

  /** What is counted for an entry: the conversations that showed it, and what became of its recalls. */
  tally(entryId: string) {
    return this.evidence.tallyOf(entryId);
  }

  /** How much each entry has earned its place, by id; see `strengthOf`. */
  strengths(): Record<string, number> {
    return this.evidence.strengths();
  }

  /** In how many conversations each entry was seen, by id. */
  seen(): Record<string, number> {
    return this.evidence.seen();
  }

  /** What was noticed but not saved yet, newest first. */
  signals() {
    return this.evidence.signals();
  }

  // Sources

  /**
   * The agent asked to remember or change an entry: the same checks as any other source, decided now so the agent
   * hears what happened. Undefined when the watch is off or in shadow mode, and the tool should write as it always did.
   */
  async fromAgent(
    c: Omit<WatchCandidate, 'source'>,
  ): Promise<AgentWriteOutcome | undefined> {
    const mode = this.deps.mode();
    if (mode === 'off' || this.stopped) return undefined;
    const [d] = await this.submit([{...c, source: 'agent'}]);
    if (mode === 'shadow') return undefined;
    if (!d) return {action: 'dropped', why: 'Memory watch could not check it.'};

    // The agent's writes are never held as evidence; to the agent, not saved is not saved.
    return {action: d.action === 'noted' ? 'dropped' : d.action, why: d.why};
  }

  /** The Observer's durable facts, found while it condensed a thread. */
  observed(
    workspaceId: string,
    threadId: string,
    candidates: readonly DurableCandidate[],
  ): void {
    void this.submit(
      candidates.map(c => ({
        ...fromDurable(c, 'Noticed while condensing the thread.'),
        source: 'observer',
        workspaceId,
        threadId,
      })),
    );
  }

  private thread(threadId: string): ThreadState {
    let t = this.threads.get(threadId);

    if (t) {
      // Map order is recency order: move it to the end.
      this.threads.delete(threadId);
      this.threads.set(threadId, t);
    } else {
      t = {
        transcript: [],
        size: 0,
        assistant: '',
        detectors: new Map(DETECTORS.map(d => [d.name, d.init()])),
        requests: [],
      };

      this.threads.set(threadId, t);
      this.evict();
    }

    return t;
  }

  /** Drops the least recently active threads beyond `KEEP_THREADS`, keeping any with a review still to run. */
  private evict(): void {
    let excess = this.threads.size - KEEP_THREADS;

    for (const [id, t] of this.threads) {
      if (excess <= 0) break;
      if (t.requests.length || t.calls?.size) continue;
      clearTimeout(t.timer);
      this.threads.delete(id);
      excess--;
    }
  }

  /** Every event of a thread: keeps its transcript, runs the detectors and schedules reviews. */
  onEvent(threadId: string, event: CoreEvent): void {
    if (this.stopped || this.deps.mode() === 'off') return;
    const t = this.thread(threadId);
    this.words.onEvent(threadId, event);
    this.record(t, event);
    this.follow(t, event);

    for (const d of DETECTORS) {
      const out = d.onEvent(event, t.detectors.get(d.name));
      if (!out) continue;

      if (out.kind === 'review') t.requests.push(out.request);
      else {
        const workspaceId = this.deps.projectOf(threadId);
        if (workspaceId)
          void this.submit(
            out.candidates.map(c => ({...c, workspaceId, threadId})),
          );
      }
    }

    // A review waits for the thread to go quiet: the user coming back cancels it until the turn ends.
    if (event.type === 'turn.started' || event.type === 'turn.steered')
      clearTimeout(t.timer);
    if (event.type === 'turn.finished') this.schedule(threadId, t);
  }

  private record(t: ThreadState, event: CoreEvent): void {
    switch (event.type) {
      case 'turn.started':
        t.turn = (t.turn ?? 0) + 1;
        // The app's own wording (commit, continue) is not the user's: a short line, so a review never learns from it.
        this.push(
          t,
          event.intent
            ? `[turn ${t.turn}] User (app): asked to ${event.intent.kind}.`
            : `[turn ${t.turn}] User: ${event.text.trim()}`,
        );

        break;
      case 'turn.steered':
        this.push(
          t,
          `[turn ${t.turn ?? 1}] User (redirected): ${event.text.trim()}`,
        );

        break;
      case 'assistant.delta':
        t.assistant = (t.assistant + event.text).slice(-2000);
        break;
      case 'tool.started':
        (t.calls ??= new Map()).set(
          event.callId,
          toolSource(event.tool, event.input) ?? event.tool,
        );

        break;

      case 'tool.finished': {
        const startedFrom = t.calls?.get(event.callId);
        t.calls?.delete(event.callId);
        const from =
          (startedFrom === 'run_script' && event.scriptSteps?.length
            ? toolSource('run_script', undefined, event.scriptSteps)
            : undefined) ?? startedFrom;

        const body = (event.output ?? event.summary).replace(/\s+/g, ' ');
        this.push(
          t,
          `Tool${from ? ` [from ${from}]` : ''}${event.ok ? '' : ' (failed)'}: ${body.slice(0, 600)}`,
        );

        break;
      }

      case 'turn.finished':
        if (t.assistant) this.push(t, `Agent: ${t.assistant}`);
        t.assistant = '';
        break;
    }
  }

  /**
   * Follows what becomes of the entries recalled in a turn. A turn that runs to its end counts for them; one the
   * user interrupts, or stops after the agent started work, counts against them, a little: the user stepping in is
   * a hint that what the agent was told didn't help, not proof. Turns that failed or ran out of room say nothing.
   */
  private follow(t: ThreadState, event: CoreEvent): void {
    switch (event.type) {
      case 'turn.started':
        t.recalled = undefined;
        t.after = undefined;
        t.steered = false;
        break;

      case 'memory.recalled': {
        const ids = event.entries.map(e => e.id);
        if (this.deps.mode() === 'on') this.evidence.recalled(ids);
        t.recalled ??= new Map();
        for (const e of event.entries) t.recalled.set(e.id, e.text);
        break;
      }

      case 'assistant.delta':
        if (t.recalled) t.after = clip((t.after ?? '') + event.text);
        break;

      case 'tool.started':
        if (t.recalled)
          t.after = clip(
            `${t.after ?? ''}\n${event.tool} ${JSON.stringify(event.input ?? '')}`,
          );

        break;

      case 'turn.steered':
        t.steered = true;
        break;

      case 'turn.finished': {
        const recalled = [...(t.recalled ?? [])];
        const ids = recalled.map(([id]) => id);
        const after = t.after ?? '';
        const steered = t.steered;
        t.recalled = undefined;
        t.after = undefined;
        t.steered = false;
        if (!ids.length || this.deps.mode() !== 'on') break;

        if (steered || (event.status === 'cancelled' && !event.withdrawn))
          this.evidence.outcome(ids, 'corrected');
        else if (event.status === 'completed') {
          const used = recalled.filter(([id, text]) =>
            actedOn({id, text}, after),
          );

          this.evidence.outcome(
            used.map(([id]) => id),
            'used',
          );

          this.evidence.outcome(
            ids.filter(id => !used.some(([u]) => u === id)),
            'ignored',
          );
        }

        break;
      }
    }
  }

  private push(t: ThreadState, line: string): void {
    t.transcript.push(line);
    t.size += line.length;
    while (t.size > WATCH_LIMITS.transcriptChars && t.transcript.length > 1)
      t.size -= t.transcript.shift()!.length;
  }

  private schedule(threadId: string, t: ThreadState): void {
    clearTimeout(t.timer);
    if (!t.requests.length) return;
    const delay = Math.min(...t.requests.map(r => r.delayMs));
    t.timer = setTimeout(() => void this.reviewThread(threadId), delay);
    t.timer.unref?.();
  }

  /** One model call over the thread, focused on any redirections; its suggestions go through the guardrails. */
  async reviewThread(threadId: string): Promise<void> {
    const t = this.threads.get(threadId);
    const workspaceId = this.deps.projectOf(threadId);
    if (
      !t ||
      !workspaceId ||
      this.stopped ||
      !t.transcript.length ||
      !t.requests.length
    )
      return;
    if (this.deps.mode() === 'off' || !this.deps.memoryOn(workspaceId)) return;
    const model = this.deps.model(workspaceId, threadId);
    if (!model) return;

    const requests = t.requests;
    t.requests = [];
    for (const d of DETECTORS) d.reviewed?.(t.detectors.get(d.name));
    const redirections = requests.flatMap(r =>
      r.source === 'redirection' && r.note ? [r.note] : [],
    );

    const source = redirections.length ? 'redirection' : 'idle-review';

    // A look back over a thread whose budget is spent could only be noted, never saved: not worth a model call. A
    // redirection is the user's own doing and isn't held back by the budget, so it is still reviewed.
    if (source === 'idle-review' && !this.canSave(threadId)) {
      this.ledger.audit({
        at: this.now(),
        threadId,
        source,
        text: '(review skipped)',
        action: 'dropped',
        guard: 'budget',
        stage: 'admission',
        why: 'Nothing found could be saved today; review skipped.',
      });

      return;
    }

    try {
      const existing = await this.memoryFor(workspaceId);
      const turn = t.turn;
      const result = await (this.deps.review ?? reviewThread)({
        model,
        memory: existing.map(e => `- ${e.text}`).join('\n') || '(empty)',
        transcript: t.transcript.join('\n'),
        redirections,
      });

      this.ledger.used(result.usage);

      await this.submit(
        result.candidates.map(c => {
          const base = fromDurable(
            c,
            source === 'redirection'
              ? 'The user redirected the agent.'
              : 'Found when looking back over the thread.',
          );

          return {
            ...base,
            source,
            workspaceId,
            threadId,
            ...(turn && {turn}),
            // A redirection is the user's doing, even when the fact wasn't read anywhere.
            ...(source === 'redirection' && !base.from && {from: 'user'}),
          };
        }),
      );
    } catch (error) {
      console.warn('[memory-watch] review failed:', error);
    }
  }

  /** Whether a background suggestion from this thread could still be let through today. */
  private canSave(threadId: string): boolean {
    return (
      this.ledger.threadCount(threadId) < WATCH_LIMITS.perThread &&
      this.ledger.dayCount() < WATCH_LIMITS.perDay
    );
  }

  private scopesFor(workspaceId: string): MemoryScope[] {
    const s = this.deps.scopes(workspaceId);

    return [{kind: 'user'}, s.project, ...s.alsoRead];
  }

  private projectName(workspaceId: string): string {
    const s = this.deps.scopes(workspaceId).project;

    return s.kind === 'repo' ? s.remote : `project ${workspaceId}`;
  }

  private memoryFor(workspaceId: string) {
    return this.deps.memory.find({
      scopes: this.scopesFor(workspaceId),
      limit: WATCH_LIMITS.memoryForModel,
    });
  }

  // The gate

  /** Runs candidates through the gate one batch at a time, so budgets and dedup see each other's results. */
  submit(candidates: readonly WatchCandidate[]): Promise<WatchDecision[]> {
    const run = this.queue.then(() => this.gate(candidates));
    this.queue = run.catch(() => undefined);

    return run;
  }

  private async context(
    c: WatchCandidate,
    label?: MemoryLabel,
    threads?: number,
  ): Promise<GuardContext> {
    // The system it's about too, so a fact already in its shared memory isn't saved again.
    const name = label?.about === 'system' ? label.system : c.system;
    const system: MemoryScope[] = name ? [{kind: 'system', name}] : [];
    const [entries, pending] = await Promise.all([
      this.deps.memory.find({
        scopes: [...this.scopesFor(c.workspaceId), ...system],
        all: true,
        limit: 500,
      }),
      // Only this project's: another project's queue, or the user's own memory waiting, shouldn't stop saves here.
      this.deps.memory.proposals([...this.scopesFor(c.workspaceId), ...system]),
    ]);

    // Too long to keep as it is: the classifier's shorter version, which keeps every value, is what's checked and saved.
    const raw = collapse(c.text);
    const text =
      raw.length > WATCH_LIMITS.maxChars && label?.short ? label.short : raw;

    return {
      candidate: c,
      text,
      mode: this.deps.mode(),
      memoryOn: this.deps.memoryOn(c.workspaceId),
      entries,
      pending,
      ledger: this.ledger,
      secrets: this.deps.secrets(),
      ...(label && {label}),
      ...(threads !== undefined && {threads}),
    };
  }

  /** Background candidates leave evidence; the agent's own writes are deliberate, and shadow mode writes nothing. */
  private learns(c: WatchCandidate): boolean {
    return c.source !== 'agent' && this.deps.mode() === 'on';
  }

  /**
   * A guard stopped a candidate. Mostly that's the end of it, but two guards don't say it's worthless: a copy of an
   * entry counts as that entry seen again, and what the budget or a full inbox holds back is kept as a signal, to be
   * promoted when it shows up again with room to spare.
   */
  private refuse(
    ctx: GuardContext,
    failed: {guard: Guard; why: string},
    signalId?: string,
  ): WatchDecision {
    const c = ctx.candidate;
    const name = failed.guard.name;

    if (this.learns(c) && (name === 'budget' || name === 'inbox')) {
      if (!signalId) this.evidence.sight(c, ctx.text);

      return this.decide(
        ctx,
        'noted',
        failed.guard,
        `${failed.why} Kept as evidence.`,
      );
    }

    if (this.learns(c) && name === 'exact') {
      const key = normalize(ctx.text);
      const entry = ctx.entries.find(
        e => e.status === 'active' && normalize(e.text) === key,
      );

      if (entry) this.evidence.reinforce(entry.id, c.threadId);
    }

    // A label-based verdict holds for the same words next time, so it's remembered rather than asked for again.
    if (signalId && failed.guard.phase === 'post')
      this.evidence.dismiss(signalId, failed.why);
    else if (signalId) this.evidence.settle(signalId);

    return this.decide(ctx, 'dropped', failed.guard, failed.why);
  }

  /** Once a run: forget proposals settled while the watch wasn't listening, so its tallies aren't left waiting. */
  private reconciled = false;

  private async reconcile(): Promise<void> {
    if (this.reconciled) return;
    this.reconciled = true;

    try {
      const pending = await this.deps.memory.proposals();
      this.ledger.reconcile(new Set(pending.map(p => p.id)));
    } catch (error) {
      console.warn('[memory-watch] could not reconcile proposals:', error);
    }
  }

  private async gate(
    candidates: readonly WatchCandidate[],
  ): Promise<WatchDecision[]> {
    await this.reconcile();
    const out = Array.from<WatchDecision | undefined>({
      length: candidates.length,
    });

    // The best known first (the user's words, corrections, what other conversations already showed), so what a
    // budget lets through is the strongest of the batch rather than whatever came first.
    const known = candidates.map(c =>
      weight(c, this.learns(c) ? this.evidence.peek(c, collapse(c.text)) : 0),
    );

    const order = candidates
      .map((_, i) => i)
      .sort((a, b) => known[b]! - known[a]! || a - b);

    // 1. Deterministic guards, so nothing they'd drop costs a model call. What passes is counted as a sighting.
    const survivors: number[] = [];
    const signals = new Map<number, string>();

    for (const i of order) {
      const c = candidates[i]!;

      try {
        const ctx = await this.context(c);
        const failed = runGuards(PRE_GUARDS, ctx);

        if (failed) {
          out[i] = this.refuse(ctx, failed);
          continue;
        }

        if (this.learns(c)) {
          const s = this.evidence.sight(c, ctx.text);
          const seen = Object.keys(s.threads).length;
          const evidence = {name: 'evidence', stage: 'quality'} as const;

          // Judged before in these words: the same answer, without paying the classifier again. The user's own
          // words always get a fresh look.
          if (c.from !== 'user' && s.dead) {
            out[i] = this.decide(ctx, 'dropped', evidence, s.dead);
            continue;
          }

          if (
            c.from !== 'user' &&
            s.kind &&
            !ready(c, s.kind as MemoryKind, seen)
          ) {
            out[i] = this.decide(ctx, 'noted', evidence, waitingFor(seen));
            continue;
          }

          signals.set(i, s.id);
        }

        survivors.push(i);
      } catch (error) {
        console.warn('[memory-watch] could not check a candidate:', error);
      }
    }

    // 2. Labels for what's left: one call per thread.
    const labels = await this.label(
      survivors.map(i => candidates[i]!),
      new Set(signals.values()),
    );

    // 3. Everything again on a fresh view, since earlier candidates in the batch may have changed it, then evidence
    // and policy.
    for (const [k, i] of survivors.entries()) {
      try {
        out[i] = await this.commit(candidates[i]!, labels[k], signals.get(i));
      } catch (error) {
        // Memory is a side effect: never let it break a thread.
        console.warn('[memory-watch] could not decide:', error);
      }
    }

    return out.filter((d): d is WatchDecision => d !== undefined);
  }

  /**
   * Labels per candidate, undefined where no model could label it. Never throws. The classifier sees signals next to
   * memory (all but the batch's own, in `own`), so a rewording of something seen before is known for what it restates.
   */
  private async label(
    cs: readonly WatchCandidate[],
    own: ReadonlySet<string>,
  ): Promise<(MemoryLabel | undefined)[]> {
    const labels = Array.from<MemoryLabel | undefined>({length: cs.length});
    const groups = new Map<string, number[]>();

    for (const [i, c] of cs.entries()) {
      const key = `${c.workspaceId}\0${c.threadId}`;
      groups.set(key, [...(groups.get(key) ?? []), i]);
    }

    for (const idx of groups.values()) {
      const {workspaceId, threadId} = cs[idx[0]!]!;
      const model = this.deps.model(workspaceId, threadId);
      if (!model) continue;

      try {
        const memory = nearestTo(
          idx.map(i => cs[i]!.text),
          await this.memoryFor(workspaceId),
        );

        const result = await (this.deps.classify ?? classifyCandidates)({
          model,
          items: idx.map(i => ({
            text: collapse(cs[i]!.text),
            scope: cs[i]!.scope,
            ...(cs[i]!.from && {from: cs[i]!.from}),
          })),
          memory: [
            ...memory.map(e => ({id: e.id, text: e.text})),
            ...(this.deps.mode() === 'on'
              ? this.evidence.known(cs[idx[0]!]!, own)
              : []),
          ],
          topics: memory.map(e => e.topic),
          project: this.projectName(workspaceId),
        });

        this.ledger.used(result.usage);
        for (const [k, i] of idx.entries()) labels[i] = result.labels[k];
      } catch (error) {
        console.warn('[memory-watch] could not label candidates:', error);
      }
    }

    return labels;
  }

  private async commit(
    c: WatchCandidate,
    labelled: MemoryLabel | undefined,
    signal: string | undefined,
  ): Promise<WatchDecision> {
    // The classifier knows it as something seen before, worded differently: one signal, with both sightings.
    let signalId = signal;
    let label = labelled;

    if (label && isSignalId(label.sameAs)) {
      const {sameAs, ...rest} = label;
      if (signalId) signalId = this.evidence.merge(signalId, sameAs);
      label = rest;
    }

    const threads = signalId ? this.evidence.threads(signalId) : undefined;
    const ctx = await this.context(c, label, threads);
    const failed = runGuards([...PRE_GUARDS, ...POST_GUARDS], ctx);
    if (failed) return this.refuse(ctx, failed, signalId);
    const evidence = {name: 'evidence'} as const;

    if (signalId) {
      const near = restates(ctx);

      // Memory has it already, by the classifier's reading: it counts for that entry instead of rewording it. The
      // user's own wording, and details the entry lacks, still update it.
      if (
        near &&
        label?.sameAs === near.id &&
        c.from !== 'user' &&
        !addsDetails(near, c)
      ) {
        this.evidence.settle(signalId, near.id);
        this.evidence.reinforce(near.id, c.threadId);

        return this.decide(
          ctx,
          'noted',
          {...evidence, stage: 'dedup'},
          'Memory has this already; counted as seen again.',
        );
      }

      if (label && !ready(c, label.kind, threads ?? 0)) {
        this.evidence.judged(signalId, label.kind);

        return this.decide(
          ctx,
          'noted',
          {...evidence, stage: 'quality'},
          waitingFor(threads ?? 0),
        );
      }
    }

    const p = plan({
      ctx,
      scopes: this.deps.scopes(c.workspaceId),
      rules: this.deps.rules(),
      agentSavesFreely: this.deps.agentSavesFreely?.() ?? false,
    });

    if (p.kind === 'drop') {
      // Mostly an entry it may not change (pinned, or with a change waiting): still a sighting of that entry.
      if (signalId) this.evidence.settle(signalId, restates(ctx)?.id);

      return this.decide(
        ctx,
        'dropped',
        {name: 'policy', stage: 'policy'},
        p.why,
      );
    }

    const action = p.autoSave ? 'saved' : 'inbox';
    const policy = {name: 'policy', stage: 'policy'} as const;
    if (ctx.mode === 'shadow') return this.decide(ctx, action, policy, p.why);

    const source = `thread:${c.threadId}` as const;
    const reason = `${c.reason} (memory watch: ${c.source})`;
    const proposal = await this.deps.memory
      .propose({
        scope: p.scope,
        change: p.change,
        source,
        origin: isOutsideSource(c.from) ? 'tool' : 'agent',
        reason,
      })
      .catch((error: unknown) => {
        console.warn('[memory-watch] the store refused a proposal:', error);

        return undefined;
      });

    if (!proposal) {
      if (signalId) this.evidence.settle(signalId);

      return this.decide(
        ctx,
        'dropped',
        {name: 'store', stage: 'safety'},
        'The store refused it.',
      );
    }

    const fromUser = c.from === 'user' && c.confidence === 'observed';

    if (p.autoSave) {
      const entry = await this.deps.memory.approve(proposal.id, source);
      // Judged later by whether the user keeps it; an update to an entry is judged the same way.
      this.ledger.admitted(
        c.threadId,
        entry ? {entryId: entry.id} : {proposalId: proposal.id},
        c.source,
        ctx.text,
        fromUser,
      );

      // What was seen of it so far counts for the entry it became.
      if (signalId) this.evidence.settle(signalId, entry?.id);
      if (entry) this.evidence.reinforce(entry.id, c.threadId);
    } else {
      this.ledger.admitted(
        c.threadId,
        {proposalId: proposal.id},
        c.source,
        ctx.text,
        fromUser,
      );

      if (signalId) this.evidence.waiting(signalId, proposal.id);
    }

    this.deps.onAdmitted?.({
      source: c.source,
      action:
        p.change.kind === 'add'
          ? 'remember'
          : p.change.kind === 'remove'
            ? 'forget'
            : 'update',
      scopeKind: p.scope.kind,
      autoSaved: p.autoSave,
    });

    return this.decide(ctx, action, policy, p.why, proposal.id);
  }

  // Cleanup

  /**
   * Looks over what's already in the project's and the user's memory with today's checks, and proposes removing or
   * moving what fails them. Only proposes: every change waits in the inbox for the user. Pinned entries, and ones
   * with a change waiting, are left alone.
   */
  async cleanup(workspaceId: string): Promise<CleanupReport> {
    const report: CleanupReport = {checked: 0, proposed: 0, skipped: 0};
    const s = this.deps.scopes(workspaceId);
    // And every outside system's shared memory: nothing else looks over those but dreaming.
    const systems = await Promise.resolve()
      .then(() => this.deps.memory.scopes())
      .then(all => all.map(a => a.scope).filter(sc => sc.kind === 'system'))
      .catch(() => [] as MemoryScope[]);

    const scopes = [{kind: 'user'} as MemoryScope, s.project, ...systems];
    const pending = await this.deps.memory.proposals();
    const busy = new Set(
      pending.flatMap(p => ('entryId' in p.change ? [p.change.entryId] : [])),
    );

    const entries = (
      await this.deps.memory.find({scopes, limit: WATCH_LIMITS.memoryForModel})
    )
      // The profile is dreaming's own summary, longer than a fact by design.
      .filter(e => !e.pinned && !busy.has(e.id) && e.topic !== PROFILE_TOPIC);

    report.checked = entries.length;
    if (!entries.length) return report;

    const model = this.deps.model(workspaceId, null);
    let labels: (MemoryLabel | undefined)[] = [];

    if (model)
      try {
        const result = await (this.deps.classify ?? classifyCandidates)({
          model,
          items: entries.map(e => ({
            text: e.text,
            scope:
              e.scope.kind === 'user'
                ? 'user'
                : e.scope.kind === 'system'
                  ? 'system'
                  : 'workspace',
            ...(e.evidence?.from && {from: e.evidence.from}),
          })),
          memory: entries.map(e => ({id: e.id, text: e.text})),
          topics: entries.map(e => e.topic),
          project: this.projectName(workspaceId),
        });

        this.ledger.used(result.usage);
        labels = result.labels;
      } catch (error) {
        console.warn('[memory-watch] cleanup could not label entries:', error);
      }

    // Oldest first, so of two that say the same thing the newer one goes.
    const order = entries
      .map((e, i) => ({e, label: labels[i]}))
      .sort((a, b) => a.e.createdAt - b.e.createdAt);

    const kept = new Set<string>();
    const source = 'memory-watch:cleanup';

    for (const {e, label} of order) {
      const verdict = judge(e, label, kept, s.project);
      if (!label && !verdict) report.skipped++;

      if (!verdict) {
        kept.add(e.id);
        continue;
      }

      for (const change of verdict.changes) {
        await this.deps.memory.propose({
          ...change,
          source,
          origin: 'agent',
          reason: `${verdict.why} (memory watch: cleanup)`,
        });

        report.proposed++;
      }
    }

    return report;
  }

  private decide(
    ctx: GuardContext,
    action: WatchDecision['action'],
    guard: Pick<Guard, 'name'> & {stage: WatchDecision['stage']},
    why: string,
    proposalId?: string,
  ): WatchDecision {
    const shadow = ctx.mode === 'shadow' && action !== 'dropped';
    const d: WatchDecision = {
      at: this.now(),
      source: ctx.candidate.source,
      threadId: ctx.candidate.threadId,
      text: ctx.text,
      action: shadow ? 'dropped' : action,
      stage: guard.stage,
      guard: guard.name,
      why: shadow ? `Shadow: would be ${action}. ${why}` : why,
      ...(ctx.label && {label: ctx.label}),
      ...(shadow && {shadow: true}),
      ...(proposalId && {proposalId}),
    };

    this.ledger.audit(d);

    return d;
  }
}

/** Why an existing entry should go or move, and the changes that would do it; undefined to keep it. */
export function judge(
  e: MemoryEntry,
  label: MemoryLabel | undefined,
  kept: ReadonlySet<string>,
  project: MemoryScope,
):
  | {why: string; changes: Pick<MemoryProposalInput, 'scope' | 'change'>[]}
  | undefined {
  const remove = [
    {scope: e.scope, change: {kind: 'remove', entryId: e.id} as const},
  ];

  if (e.text.length > WATCH_LIMITS.maxChars)
    return {
      why: `Longer than ${WATCH_LIMITS.maxChars} characters; worth rewriting or removing.`,
      changes: remove,
    };
  if (memoryDetailsText(e.details).length > WATCH_LIMITS.maxDetailChars)
    return {
      why: 'Its details read like notes, not a fact.',
      changes: remove,
    };
  if (!label) return undefined;
  if (label.sameAs && label.sameAs !== e.id && kept.has(label.sameAs))
    return {why: 'Says the same as an older entry.', changes: remove};
  // "Instruction" is there to catch text from tools and pages steering the agent; the user telling it how they
  // work is what memory is for.
  const fromUser = e.evidence?.from === 'user';

  if (
    label.kind === 'secret' ||
    label.kind === 'personal-data' ||
    (label.kind === 'instruction' && !fromUser) ||
    label.kind === 'measurement' ||
    label.kind === 'change-note' ||
    label.kind === 'agent-default'
  )
    return {
      why: `Labelled ${label.kind}: ${label.why}`,
      changes: remove,
    };
  if (label.mixed)
    return {
      why: `Covers more than one subject; worth splitting: ${label.why}`,
      changes: remove,
    };
  // A shared entry is looked at from one project, so "not about this project" says nothing about it.
  if (e.scope.kind === 'system' && !(label.about === 'system' && label.system))
    return undefined;
  if (label.about === 'elsewhere')
    return {
      why: `About something other than this project or the user: ${label.why}`,
      changes: remove,
    };

  const belongs: MemoryScope =
    label.about === 'user'
      ? {kind: 'user'}
      : label.about === 'system' && label.system
        ? {kind: 'system', name: label.system}
        : project;

  const where = (s: MemoryScope) =>
    s.kind === 'user'
      ? 'user'
      : s.kind === 'system'
        ? `system:${s.name}`
        : 'project';

  // Between the user's own memory, the project's and a system's: a fact in another of the project's repositories
  // stays where it is. Only a lasting preference goes into the user's own memory, read in every project; a goal
  // stays where it was set.
  if (
    where(belongs) !== where(e.scope) &&
    e.kind !== 'goal' &&
    (belongs.kind !== 'user' ||
      (label.kind === 'preference' && label.lasting === true))
  )
    return {
      why: `Belongs in ${belongs.kind === 'user' ? "the user's own" : belongs.kind === 'system' ? `${belongs.name}'s shared` : "the project's"} memory.`,
      changes: [
        {
          scope: belongs,
          change: {
            kind: 'add',
            fields: {
              text: e.text,
              topic: e.topic,
              confidence: e.confidence,
              ...(e.details && {details: e.details}),
              ...(e.evidence && {evidence: e.evidence}),
              ...(e.kind && {kind: e.kind}),
              ...(e.expires && {expires: e.expires}),
            },
          },
        },
        ...remove,
      ],
    };

  return undefined;
}

/**
 * What a suggested fact (from the Observer or a review) becomes as a candidate, the same for both. The user's own
 * words are what memory is for; a fact the agent read from a file or a command was seen, and can be read again;
 * anything else is a guess.
 */
export function fromDurable(
  c: DurableCandidate,
  /** Why the source suggested it, when it's a guess. */
  guess: string,
): Pick<
  WatchCandidate,
  'scope' | 'text' | 'from' | 'details' | 'confidence' | 'reason'
> {
  const read = c.from?.startsWith('file:') || c.from?.startsWith('command:');
  const from = c.userSaid ? 'user' : c.from;

  return {
    scope: c.scope,
    text: c.text,
    ...(from && {from}),
    ...(c.details?.length && {details: c.details}),
    confidence: c.userSaid || read ? 'observed' : 'inferred',
    reason: c.userSaid
      ? 'The user said it.'
      : read
        ? `Read from ${c.from!.slice(0, 150)}.`
        : guess,
  };
}

const waitingFor = (threads: number) =>
  `Seen in ${threads} conversation${threads === 1 ? '' : 's'}; kept as evidence until ${WATCH_LIMITS.repeatThreads} show it.`;

/** Whether a candidate brings exact values (or a saved file) the entry it restates doesn't have yet. */
function addsDetails(
  entry: MemoryEntry,
  c: Pick<WatchCandidate, 'details' | 'artifact'>,
): boolean {
  const had = new Map((entry.details ?? []).map(d => [d.key, d.value]));

  return (
    Boolean(c.artifact) ||
    (c.details ?? []).some(d => had.get(d.key) !== d.value)
  );
}

/**
 * The entries closest to any of the texts, `WATCH_LIMITS.nearest` for each, in memory's order: what the classifier
 * compares new facts against. The newest few come along too, so a fact worded nothing like its entry still has a
 * chance of meeting it.
 */
function nearestTo(
  texts: readonly string[],
  entries: readonly MemoryEntry[],
): MemoryEntry[] {
  if (entries.length <= WATCH_LIMITS.nearest) return [...entries];
  const keep = new Set<string>(
    entries.slice(0, WATCH_LIMITS.nearestNewest).map(e => e.id),
  );

  for (const text of texts)
    for (const e of rankBM25(text.slice(0, 500), entries, e => [
      {text: e.text, weight: 2},
      {text: (e.cues ?? []).join(' ')},
      {
        text: `${e.topic} ${(e.details ?? []).map(d => `${d.key} ${d.value}`).join(' ')}`,
      },
    ]).slice(0, WATCH_LIMITS.nearest))
      keep.add(e.id);

  return entries.filter(e => keep.has(e.id));
}

/** The first guard that fails, with its reason, or undefined when all pass. */
function runGuards(
  guards: readonly Guard[],
  ctx: GuardContext,
): {guard: Guard; why: string} | undefined {
  for (const guard of guards) {
    const v = guard.check(ctx);
    if (!v.pass) return {guard, why: v.why};
  }

  return undefined;
}

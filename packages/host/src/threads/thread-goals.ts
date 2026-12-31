import {randomUUID} from 'node:crypto';

import type {GoalVerdict} from '@n8n-werk/core';
import type {
  CoreEvent,
  GoalPause,
  GoalUpdate,
  ThreadGoal,
  TurnStatus,
} from '@n8n-werk/protocol';

/** Turns in a row without a tool call before a goal pauses: the agent is only talking. */
const MAX_IDLE_TURNS = 3;

/** How long to wait for a background command before looking in on it; after the last one the goal pauses. */
const CHECK_IN_MS = [30 * 60_000, 60 * 60_000, 120 * 60_000];

/** How long until a goal that can't go on yet, because a turn starts or stops just then, looks again. */
const RETRY_MS = 100;

/** How long the user's waiting message gets to start its turn before the goal looks what became of it. */
const HANDOVER_MS = 1_000;

const NOT_SENT = "Your waiting message couldn't be sent.";

const PAUSED_BY: Partial<Record<TurnStatus, GoalPause>> = {
  cancelled: 'user',
  failed: 'error',
  'step-limit': 'step-limit',
  'context-full': 'context-full',
  interrupted: 'restart',
};

/** What the loop needs from the host. */
export interface ThreadGoalDeps {
  goal(threadId: string): ThreadGoal | undefined;
  save(threadId: string, goal: ThreadGoal | undefined): void;
  /** The threads of this computer that have a goal, e.g. from before the app closed. */
  withGoal(): string[];
  /** Names this process in the goals it runs. */
  process: string;
  /** Whether the process of that name still runs, such as a second window of the app on the same data. */
  alive(process: string): Promise<boolean>;
  archived(threadId: string): boolean;
  /** Whether the thread runs a turn, or is about to. */
  busy(threadId: string): boolean;
  /** Whether a message of the user's waits to be sent, which goes before the goal's next one. */
  queued(threadId: string): boolean;
  /** Sends that message now, unless a git change goes first; the thread is idle. */
  sendQueued(threadId: string): void;
  /** Whether a git change waits to run in the thread's place, which its messages wait for. */
  held(threadId: string): boolean;
  /** Whether the running turn is being stopped to send a waiting message, rather than to stop the work. */
  interrupting(threadId: string): boolean;
  /** The commands running in the thread's background. */
  running(threadId: string): string[];
  events(threadId: string): readonly CoreEvent[];
  check(
    threadId: string,
    goal: ThreadGoal,
    running: string[],
    signal: AbortSignal,
  ): Promise<GoalVerdict>;
  /** Starts a turn with the goal's own message, unless `canStart` says no by the time it could. */
  send(
    threadId: string,
    goalId: string,
    text: string,
    canStart: () => boolean,
  ): Promise<void>;
  /** Puts what happened to the goal in the thread's transcript; resolves once it's saved. */
  record(threadId: string, update: GoalUpdate): Promise<void>;
  /** See `WorkEnd`: the thread carries on by itself, its work is over, was stopped, or the thread is gone. */
  hold(threadId: string): void;
  release(threadId: string): void;
  drop(threadId: string): void;
  forget(threadId: string): void;
  /** The goal or what it's doing changed. */
  changed(threadId: string): void;
  now?: () => number;
  checkInMs?: readonly number[];
  handoverMs?: number;
}

/**
 * Keeps a thread working until its goal is met. After each turn a small model checks the goal against what the
 * conversation shows, and when it isn't met yet the reason goes back to the agent as its next message. The user comes
 * first: stopping a turn pauses the goal, and a message of theirs that waits is sent before the goal's. Every step looks
 * again at whether the goal is still the same and active, since the user can change it while a check runs. An active goal
 * always has something coming: a turn that runs, a check, or a timer. Whatever can't go on yet tries again or pauses.
 */
export class ThreadGoals {
  private readonly checks = new Map<string, AbortController>();
  private readonly timers = new Map<string, NodeJS.Timeout>();
  /** How often each waiting goal was looked in on without its command ending. */
  private readonly checkIns = new Map<string, number>();
  /** Goals set while idle, put in the transcript once their first turn starts, so as not to race its message. */
  private readonly unrecorded = new Set<string>();
  /** Threads between the start and the end of a turn, as their events tell it. */
  private readonly turning = new Set<string>();
  /** Threads whose turn the user stopped, however that turn then ends. */
  private readonly stopping = new Set<string>();
  /** The last thing put in each thread's transcript, which a turn must not start before. */
  private readonly recording = new Map<string, Promise<void>>();
  /** Only the host that goes on with threads runs goals: another process would run them twice. */
  private started = false;

  constructor(private readonly deps: ThreadGoalDeps) {}

  start(): void {
    this.started = true;
  }

  /**
   * Pauses goals whose process is gone, so opening the app never spends. One that another process still runs is left
   * alone; it's looked at again later, in case that process closes first.
   */
  async pauseLeft(): Promise<void> {
    const {deps} = this;

    const left = (id: string) => {
      const goal = deps.goal(id);

      return goal && goal.state !== 'paused' && !this.mine(goal)
        ? goal
        : undefined;
    };

    for (const id of deps.withGoal()) {
      const goal = left(id);
      if (!goal || (goal.runBy && (await deps.alive(goal.runBy)))) continue;
      if (this.started && left(id)?.id === goal.id) this.pause(id, 'restart');
    }
  }

  private mine(goal: ThreadGoal): boolean {
    return goal.runBy === this.deps.process;
  }

  get available(): boolean {
    return this.started;
  }

  checking(threadId: string): boolean {
    return this.checks.has(threadId);
  }

  /** Gives the thread a goal, in place of one it had. The caller starts the turn that works on it. */
  set(threadId: string, condition: string): ThreadGoal {
    if (!this.started) throw new Error("Goals aren't available here.");
    this.quiet(threadId);
    const goal: ThreadGoal = {
      id: randomUUID(),
      condition,
      state: 'active',
      startedAt: this.now(),
      seenAt: this.now(),
      turns: 0,
      tokens: 0,
      idleTurns: 0,
      runBy: this.deps.process,
    };

    this.deps.save(threadId, goal);
    this.deps.hold(threadId);
    if (this.deps.busy(threadId)) this.record(threadId, goal, 'set');
    else this.unrecorded.add(threadId);
    this.deps.changed(threadId);

    return goal;
  }

  /**
   * The message that starts work on the goal waits in the queue for a git change. When it's taken out of there, or can't
   * start once the change is done, nothing else would tell the goal. `stalled` when the last look saw that too: a single
   * look can fall between the message leaving the queue and its turn.
   */
  awaitFirst(threadId: string, stalled = false): void {
    const goal = this.deps.goal(threadId);
    if (!goal || !this.current(threadId, goal.id)) return;

    this.later(threadId, this.deps.handoverMs ?? HANDOVER_MS, () => {
      const queued = this.deps.queued(threadId);
      const moving =
        this.deps.busy(threadId) || (queued && this.deps.held(threadId));

      if (moving || !stalled) this.awaitFirst(threadId, !moving);
      else if (queued) this.pause(threadId, 'error', NOT_SENT);
      else this.pause(threadId, 'user');
    });
  }

  /** Drops the goal; a running turn goes on to its end. `silent` when the thread itself is going away. */
  clear(threadId: string, opts: {silent?: boolean} = {}): void {
    const goal = this.deps.goal(threadId);
    const unseen = this.unrecorded.has(threadId);
    this.quiet(threadId);
    if (!goal) return;
    this.deps.save(threadId, undefined);
    if (!opts.silent && !unseen) this.record(threadId, goal, 'cleared');
    if (opts.silent) this.deps.forget(threadId);
    else this.letGo(threadId);
    this.deps.changed(threadId);
  }

  /** Pauses the goal; a running turn goes on to its end. `stopped` when the user cut the last turn off. */
  pause(
    threadId: string,
    by: GoalPause,
    reason?: string,
    stopped = false,
  ): void {
    const goal = this.deps.goal(threadId);
    const unseen = this.unrecorded.has(threadId);
    this.quiet(threadId);
    if (!goal || goal.state === 'paused') return;

    const paused: ThreadGoal = {
      ...goal,
      state: 'paused',
      pausedBy: by,
      pausedAt: by === 'restart' ? goal.seenAt : this.now(),
      ...(reason && {lastReason: reason}),
    };

    this.deps.save(threadId, paused);
    if (unseen) this.record(threadId, goal, 'set');
    this.record(threadId, paused, 'paused', reason);
    this.letGo(threadId, stopped);
    this.deps.changed(threadId);
  }

  /** Goes on with a paused goal, checking it first: the user may have met it themselves meanwhile. */
  resume(threadId: string): void {
    if (!this.started) throw new Error("Goals aren't available here.");
    const goal = this.deps.goal(threadId);
    if (goal?.state !== 'paused') return;
    const {pausedBy: _by, pausedAt, ...rest} = goal;

    const active: ThreadGoal = {
      ...rest,
      state: 'active',
      runBy: this.deps.process,
      idleTurns: 0,
      // Time spent paused doesn't count towards a time limit in the goal.
      startedAt: goal.startedAt + (this.now() - (pausedAt ?? this.now())),
    };

    this.deps.save(threadId, active);
    this.deps.hold(threadId);
    this.record(threadId, active, 'resumed');
    this.deps.changed(threadId);
    // A turn that runs is followed by a check of its own.
    if (!this.inTurn(threadId)) this.check(threadId);
  }

  /**
   * The user goes on with a turn that was cut off, and so with its goal. That turn doesn't start again, so nothing else
   * tells.
   */
  continued(threadId: string): void {
    if (!this.started) return;
    this.turning.add(threadId);
    this.resume(threadId);
  }

  /**
   * The user stopped the thread. A turn that runs may still end as completed when the stop comes late, and between turns
   * there's none whose end could tell, so the goal can't rely on how the turn ends.
   */
  stopped(threadId: string): void {
    const goal = this.deps.goal(threadId);
    if (!goal || goal.state === 'paused' || !this.mine(goal)) return;

    if (this.inTurn(threadId) || this.unrecorded.has(threadId))
      this.stopping.add(threadId);
    else this.pause(threadId, 'user');
  }

  private inTurn(threadId: string): boolean {
    return this.turning.has(threadId) && this.deps.busy(threadId);
  }

  onThreadEvent(threadId: string, event: CoreEvent): void {
    if (!this.started) return;
    if (event.type === 'turn.started') this.turning.add(threadId);
    if (event.type === 'turn.finished') this.turning.delete(threadId);

    // Continue on a stopped or interrupted turn goes on with all of the work, its goal included.
    if (event.type === 'turn.started' && event.intent?.kind === 'resume')
      this.resume(threadId);

    const goal = this.deps.goal(threadId);
    if (!goal || goal.state === 'paused' || !this.mine(goal)) return;

    if (event.type === 'turn.started') {
      this.stopWaiting(threadId);

      this.deps.save(threadId, {...goal, state: 'active', seenAt: this.now()});
      if (goal.state === 'waiting') this.deps.changed(threadId);
      if (this.unrecorded.delete(threadId)) this.record(threadId, goal, 'set');

      return;
    }

    if (event.type === 'job.updated' && event.state !== 'running') {
      if (goal.state !== 'waiting') return;
      this.checkIns.delete(threadId);
      // Several commands stopped together end one after the other: one turn hears about them all.
      this.stopWaiting(threadId);
      this.later(threadId, 0, () =>
        this.carryOn(threadId, goal.id, 'A background command ended.'),
      );

      return;
    }

    if (event.type === 'turn.finished')
      this.turnFinished(threadId, goal, event);
  }

  private turnFinished(
    threadId: string,
    goal: ThreadGoal,
    event: Extract<CoreEvent, {type: 'turn.finished'}>,
  ): void {
    const next: ThreadGoal = {
      ...goal,
      seenAt: this.now(),
      turns: goal.turns + 1,
      tokens: goal.tokens + event.usage.inputTokens + event.usage.outputTokens,
      idleTurns: this.usedTool(threadId) ? 0 : goal.idleTurns + 1,
    };

    this.deps.save(threadId, next);
    this.deps.changed(threadId);
    const stopped = this.stopping.delete(threadId);

    // Read now, before the queue sends the user's message; the goal is checked after its turn.
    if (
      !stopped &&
      (event.status === 'completed'
        ? this.deps.queued(threadId)
        : this.deps.interrupting(threadId))
    ) {
      this.afterMessage(threadId, () => this.check(threadId, true));

      return;
    }

    const by = stopped ? 'user' : PAUSED_BY[event.status];

    // The session says a turn ended just before it stops running, so what follows starts after.
    this.later(threadId, 0, () => {
      if (by)
        this.pause(threadId, by, event.error, event.status === 'cancelled');
      else this.check(threadId);
    });
  }

  private usedTool(threadId: string): boolean {
    const events = this.deps.events(threadId);
    const from = events.findLastIndex(e => e.type === 'turn.started');

    return events.slice(Math.max(from, 0)).some(e => e.type === 'tool.started');
  }

  /** The goal if it's still this one, and this process's to go on with. */
  private current(threadId: string, goalId: string): ThreadGoal | undefined {
    const goal = this.deps.goal(threadId);

    return goal?.id === goalId && goal.state !== 'paused' && this.mine(goal)
      ? goal
      : undefined;
  }

  /**
   * Whether the goal can take its next step now. If not, it takes care of what comes instead: `retry` once the thread is
   * free, the user's waiting message first, or a pause. `handedOver` when that message had its chance already.
   */
  private ready(
    threadId: string,
    goalId: string,
    handedOver: boolean,
    retry: (handedOver: boolean) => void,
  ): boolean {
    if (!this.current(threadId, goalId)) return false;

    // Its next turn would bring the thread back.
    if (this.deps.archived(threadId)) {
      this.clear(threadId, {silent: true});

      return false;
    }

    // What makes it busy may only be tidying up after a stop, with no turn whose end would tell. The goal's own message
    // never waits in the queue: that's saved, and would go out by itself after a restart.
    if (this.deps.busy(threadId) || this.deps.held(threadId)) {
      this.later(threadId, RETRY_MS, () => retry(handedOver));

      return false;
    }

    if (!this.deps.queued(threadId)) return true;

    if (handedOver) this.pause(threadId, 'error', NOT_SENT);
    else {
      this.deps.sendQueued(threadId);
      this.afterMessage(threadId, () => retry(true));
    }

    return false;
  }

  /** The user's message goes first, and the start of its turn cancels this: `then` is for when it never starts. */
  private afterMessage(threadId: string, then: () => void): void {
    this.later(threadId, this.deps.handoverMs ?? HANDOVER_MS, then);
  }

  private check(threadId: string, handedOver = false): void {
    const goal = this.deps.goal(threadId);
    if (goal?.state !== 'active') return;

    const ready = this.ready(threadId, goal.id, handedOver, again =>
      this.check(threadId, again),
    );

    if (!ready) return;
    this.checks.get(threadId)?.abort();
    const run = new AbortController();
    this.checks.set(threadId, run);
    this.deps.changed(threadId);
    const running = this.deps.running(threadId);

    const ask = () => this.deps.check(threadId, goal, running, run.signal);

    void ask()
      .catch(err => {
        if (run.signal.aborted) throw err;

        return ask();
      })
      .then(
        verdict => {
          if (this.checks.get(threadId) !== run) return;
          this.checks.delete(threadId);
          this.judged(threadId, goal.id, verdict, running);
        },
        err => {
          if (this.checks.get(threadId) !== run) return;
          this.checks.delete(threadId);
          // A check that didn't happen never counts as met.
          this.pause(
            threadId,
            'check-failed',
            err instanceof Error ? err.message : String(err),
          );
        },
      )
      .catch(err => console.error(`Goal check in ${threadId}:`, err));
  }

  private judged(
    threadId: string,
    goalId: string,
    {verdict, reason}: GoalVerdict,
    running: string[],
  ): void {
    const goal = this.deps.goal(threadId);
    if (goal?.id !== goalId || goal.state !== 'active') return;
    const next: ThreadGoal = {...goal, lastReason: reason};

    if (verdict === 'met' || verdict === 'impossible') {
      this.quiet(threadId);
      this.deps.save(threadId, undefined);
      this.record(threadId, next, verdict, reason);
      this.deps.release(threadId);
      this.deps.changed(threadId);

      return;
    }

    // A command that ended during the check won't end again: only wait when all of them still run.
    if (
      verdict === 'waiting' &&
      this.deps.running(threadId).length >= running.length
    ) {
      this.wait(threadId, next, reason);

      return;
    }

    this.deps.save(threadId, next);
    this.record(threadId, next, 'not-met', reason);
    this.deps.changed(threadId);

    if (next.idleTurns >= MAX_IDLE_TURNS)
      this.pause(threadId, 'no-progress', reason);
    else this.carryOn(threadId, goalId, `Not met yet: ${reason}`);
  }

  private wait(threadId: string, goal: ThreadGoal, reason: string): void {
    const delays = this.deps.checkInMs ?? CHECK_IN_MS;
    const checkIn = this.checkIns.get(threadId) ?? 0;
    const delay = delays[checkIn];

    if (delay === undefined) {
      this.pause(threadId, 'no-progress', reason);

      return;
    }

    this.deps.save(threadId, {...goal, state: 'waiting'});
    this.record(threadId, goal, 'waiting', reason);
    this.deps.changed(threadId);

    this.later(threadId, delay, () => {
      this.checkIns.set(threadId, checkIn + 1);
      this.carryOn(
        threadId,
        goal.id,
        'A background command is still running. See whether it is getting anywhere.',
      );
    });
  }

  private carryOn(
    threadId: string,
    goalId: string,
    news: string,
    handedOver = false,
  ): void {
    const again = (over: boolean) => this.carryOn(threadId, goalId, news, over);
    if (!this.ready(threadId, goalId, handedOver, again)) return;

    const canStart = () =>
      !!this.current(threadId, goalId) &&
      !this.deps.archived(threadId) &&
      !this.deps.held(threadId) &&
      !this.deps.queued(threadId);

    Promise.resolve(this.recording.get(threadId))
      .then(() => {
        const goal = this.current(threadId, goalId);
        if (!goal || !this.ready(threadId, goalId, false, again)) return;

        return this.deps.send(
          threadId,
          goalId,
          goalMessage(goal.condition, news),
          canStart,
        );
      })
      .catch(err => {
        // The user got there first, with a message or by changing the goal.
        if (!canStart() || this.deps.busy(threadId)) {
          // Never at once: with nothing in between, a start that keeps being refused would take up the whole app.
          if (this.current(threadId, goalId))
            this.later(threadId, RETRY_MS, () => again(false));

          return;
        }

        this.pause(
          threadId,
          'error',
          err instanceof Error ? err.message : String(err),
        );
      });
  }

  /** Says the work is over. While a turn runs its own end says so; after the user's stop there's nothing to say. */
  private letGo(threadId: string, stopped = false): void {
    if (stopped || this.inTurn(threadId)) this.deps.drop(threadId);
    else this.deps.release(threadId);
  }

  /** Ends whatever the goal was about to do. */
  private quiet(threadId: string): void {
    this.stopWaiting(threadId);
    this.checkIns.delete(threadId);
    this.unrecorded.delete(threadId);
    this.stopping.delete(threadId);
  }

  private stopWaiting(threadId: string): void {
    clearTimeout(this.timers.get(threadId));
    this.timers.delete(threadId);
    const run = this.checks.get(threadId);
    this.checks.delete(threadId);
    run?.abort();
  }

  private later(threadId: string, ms: number, then: () => void): void {
    clearTimeout(this.timers.get(threadId));

    const timer = setTimeout(() => {
      this.timers.delete(threadId);
      then();
    }, ms);

    timer.unref();
    this.timers.set(threadId, timer);
  }

  private record(
    threadId: string,
    goal: ThreadGoal,
    change: GoalUpdate['change'],
    reason?: string,
  ): void {
    const update: GoalUpdate = {
      goalId: goal.id,
      condition: goal.condition,
      change,
      turns: goal.turns,
      tokens: goal.tokens,
      elapsedMs: Math.max(0, (goal.pausedAt ?? this.now()) - goal.startedAt),
      ...(reason && {reason}),
      ...(change === 'paused' && goal.pausedBy && {pausedBy: goal.pausedBy}),
    };

    // One after the other, so each is saved on top of the last.
    const before = this.recording.get(threadId);
    const saved = before
      ? before.then(() => this.deps.record(threadId, update))
      : this.deps.record(threadId, update);

    this.recording.set(threadId, saved);
    void saved.finally(() => {
      if (this.recording.get(threadId) === saved)
        this.recording.delete(threadId);
    });
  }

  private now(): number {
    return this.deps.now?.() ?? Date.now();
  }

  /** Stops going on with goals. Returns what's left to put in transcripts, if anything, which closing must wait for. */
  dispose(): Promise<void> | undefined {
    this.started = false;
    for (const id of new Set([...this.timers.keys(), ...this.checks.keys()]))
      this.stopWaiting(id);
    if (this.recording.size === 0) return undefined;

    return Promise.allSettled(this.recording.values()).then(() => {});
  }
}

/** What the agent reads. It says who's speaking: the reason comes from a model that read tool output, not the user. */
function goalMessage(condition: string, news: string): string {
  return `[Automatic goal check, not a message from the user]\n${news}\n\nThe goal the user set for this thread:\n${condition}\n\nKeep working towards it, and show the evidence when it's met. If only the user can unblock it, say what you need.`;
}

import {randomUUID} from 'node:crypto';

import type {CoreEvent, MessageIntent} from '@n8n-werk/protocol';
import {
  type MoveBoardCardResult,
  workspaceBoardStages,
  type ThreadBoardState,
} from '@n8n-werk/protocol/host-api/board';
import type {
  ConfigureFlowInput,
  DecideFlowInput,
  FlowAction,
  FlowDecision,
  FlowComparisons,
  FlowDecisionResult,
  FlowEvidence,
  FlowItem,
  FlowItemView,
  MoveFlowItemInput,
  PauseFlowItemInput,
  RetryFlowItemInput,
} from '@n8n-werk/protocol/host-api/flows';

import type {AppContext} from '../app-context';
import {
  buildBoardStateSnapshot,
  checkInMessage,
  queueStagePrompt,
  resolveStage,
  stageBotsFor,
  stageTurnMessage,
} from '../board/stages';
import type {StoredWorkspace, ThreadMeta} from '../stores/workspace-store';
import {messageOf} from '../threads/inbox-items';
import {comparisonsOf, summarize} from './comparisons';
import {
  cancelItem,
  checkInReviewer,
  decideRequest,
  type EngineClock,
  type FlowChange,
  flowFromStages,
  FlowRefused,
  flowStage,
  isOpen,
  moveByHand,
  presentEvidence,
  refreshReview,
  reportOutcome,
  requestReview,
  startItem,
} from './engine';
import {captureEvidence, saidThen} from './evidence';
import {type Evaluate, Shadow} from './shadow';
import {type FlowRecord, FlowStore} from './store';

const GONE = "That card isn't on the board anymore.";

const clock: EngineClock = {id: randomUUID, now: () => Date.now()};

const boardFlow = (intent: MessageIntent | undefined) =>
  intent?.kind === 'board' ? intent.flow : undefined;

/** The attempt whose instructions the thread read last: what a turn running now is working on. */
function attemptInHand(
  events: readonly CoreEvent[],
  itemId: string,
): string | undefined {
  for (let i = events.length - 1; i >= 0; i--) {
    const e = events[i]!;
    if (e.type !== 'turn.started' && e.type !== 'turn.steered') continue;
    const flow = boardFlow(e.intent);
    if (flow?.itemId === itemId) return flow.attemptId;
  }
}

/** The attempts a bot's last turn was asked to review. Picking up an interrupted turn carries on with its question. */
function attemptsReviewed(events: readonly CoreEvent[]): readonly string[] {
  for (let i = events.length - 1; i >= 0; i--) {
    const e = events[i]!;
    if (e.type !== 'turn.started' || e.intent?.kind === 'resume') continue;

    return e.intent?.kind === 'trigger' ? (e.intent.attemptIds ?? []) : [];
  }

  return [];
}

/** What the board shows of an item. The item decides; this is only its picture on the thread. */
function cardState(
  item: FlowItem,
  before?: ThreadBoardState,
): ThreadBoardState {
  const {attempt, request} = item;
  const review = attempt.review;
  const sentBack = item.status === 'working' && attempt.cause === 'sent-back';
  const sameAttempt =
    before?.flow?.itemId === item.id &&
    before.stageId === item.stageId &&
    before.flow.attempt === attempt.number;

  const next = request?.choices.find(c => c.outcome === 'continue')?.to;

  return {
    stageId: item.stageId,
    status:
      item.status === 'waiting'
        ? 'waiting'
        : item.status === 'done'
          ? 'done'
          : sentBack
            ? 'sent-back'
            : 'working',
    ...(next && {pendingStageId: next}),
    ...(sentBack && attempt.reason && {sentBackReason: attempt.reason}),
    ...(sentBack && {sentBackFrom: attempt.fromStageId}),
    ...(sameAttempt &&
      before.lastBotFeedback && {lastBotFeedback: before.lastBotFeedback}),
    ...(review && {
      botReview: {
        phase: review.phase,
        pendingBotIds: review.reviewers
          .filter(r => r.status === 'pending')
          .map(r => r.botId),
        feedbackBotIds: review.reviewers
          .filter(r => r.feedback)
          .map(r => r.botId),
      },
    }),
    updatedAt: request?.openedAt ?? attempt.endedAt ?? attempt.startedAt,
    flow: {
      itemId: item.id,
      revision: item.revision,
      attempt: attempt.number,
      ...(request && {
        request: {
          id: request.id,
          kind: request.kind,
          choices: request.choices,
          ...(request.evidenceId && {evidenceId: request.evidenceId}),
        },
      }),
      ...(item.paused && {paused: true}),
      ...(item.problem && {problem: item.problem}),
    },
  };
}

/**
 * A review request, with the bots that have to be asked again in a request of their own: the others were asked by this
 * one, and are still waited for on it.
 */
function askAgain(action: FlowAction, botIds: string[]): FlowAction[] {
  if (botIds.length === 0) return [action];
  const asked = (action.botIds ?? []).filter(id => !botIds.includes(id));
  if (asked.length === 0) return [{...action, state: 'pending'}];

  return [
    {...action, botIds: asked},
    {...action, id: clock.id(), state: 'pending', tries: 0, botIds},
  ];
}

const resultOf = (itemId: string, d: FlowDecision): FlowDecisionResult => ({
  itemId,
  revision: d.revision + 1,
  stageId: d.to ?? d.from,
  status: d.status,
});

/**
 * Work going through a project's flow. Every change is decided by the engine and saved before anything happens because
 * of it; the board card, the bots' events and the thread's messages all follow from what was saved.
 */
export class Flows {
  private constructor(
    private readonly ctx: AppContext,
    private readonly store: FlowStore,
    private readonly shadow: Shadow,
    private readonly hostId: string,
  ) {}

  static async open(
    ctx: AppContext,
    hostId: string,
    /** Stands in for the evaluator's model in tests. */
    evaluate?: Evaluate,
  ): Promise<Flows> {
    const store = new FlowStore(ctx.storage.logs);
    await store.open();

    return new Flows(ctx, store, new Shadow(ctx, store, evaluate), hostId);
  }

  /** Whether a card sent to the board now is tracked by a flow. Cloud threads aren't yet: only this computer runs them. */
  tracks(project: StoredWorkspace, placement: string): boolean {
    return Boolean(project.board?.flow?.enabled) && placement === 'local';
  }

  record(itemId: string): FlowRecord | undefined {
    return this.store.get(itemId);
  }

  /** The item behind a thread's card. */
  itemOf(threadId: string): FlowItem | undefined {
    const id = this.ctx.store.thread(threadId)?.board?.flow?.itemId;

    return id ? this.store.get(id)?.item : undefined;
  }

  /** Puts a thread on the board as a tracked item and starts its first stage. */
  async begin(input: {
    thread: ThreadMeta;
    project: StoredWorkspace;
    stageId: string;
    /** The user's task, for a card made on the board. */
    objective?: string;
  }): Promise<FlowItem> {
    // One at a time per thread: two sends at once would both find it off the board.
    return this.store.exclusive(`thread:${input.thread.id}`, async () => {
      if (this.ctx.store.thread(input.thread.id)?.board)
        throw new Error('This thread is already on the board.');

      return this.beginItem(input);
    });
  }

  private beginItem({
    thread,
    project,
    stageId,
    objective,
  }: Parameters<Flows['begin']>[0]): Promise<FlowItem> {
    const change = startItem(
      {
        workspaceId: project.id,
        threadId: thread.id,
        hostId: this.hostId,
        title: thread.title,
        ...(objective !== undefined && {objective}),
        flow: flowFromStages(
          workspaceBoardStages(project.board),
          project.board?.flow?.version ?? 1,
        ),
        stageId,
      },
      clock,
    );

    return this.store.exclusive(change.item.id, async () => {
      const {item} = await this.store.commit(change);
      this.show(item);
      this.announce(item);
      await this.dispatch(item.id);

      return item;
    });
  }

  /** The agent working on a card says how its attempt went. */
  async report(input: {
    itemId: string;
    /** The thread the call came from, as the host knows it. */
    threadId: string;
    stage?: string;
    back: boolean;
    reason?: string;
  }): Promise<MoveBoardCardResult> {
    const {item} = this.need(input.itemId);
    const {stages} = item.flow;
    const at = stages.findIndex(s => s.id === item.stageId);
    const target = input.stage ? resolveStage(stages, input.stage) : undefined;
    const back = input.back || (target ? stages.indexOf(target) < at : false);

    if (target?.id === item.stageId && at < stages.length - 1)
      throw new Error(`Thread is already in stage "${target.name}".`);

    const {item: now} = await this.change(input.itemId, async record => {
      const events = await this.ctx.threads.events(record.item.threadId);

      return reportOutcome(
        record.item,
        {
          threadId: input.threadId,
          attemptId: attemptInHand(events, record.item.id),
          outcome: back ? 'send-back' : 'continue',
          ...(target && target.id !== item.stageId && {toStageId: target.id}),
          ...(input.reason && {reason: input.reason}),
        },
        {
          history: record.attempts,
          reviewers: this.reviewers(record.item).length,
          gatedNow: this.gatedNow(record.item),
        },
        clock,
      );
    });

    const card = cardState(now);

    return {
      threadId: now.threadId,
      stageId: now.stageId,
      status: card.status,
      ...(now.request && {
        pausedForGate: true,
        ...(card.pendingStageId && {pendingStageId: card.pendingStageId}),
      }),
    };
  }

  /** What a person sees of a card: its question, what there is to decide on, and what happened so far. */
  async view(itemId: string): Promise<FlowItemView> {
    const record = this.need(itemId);
    const {item, attempts, decisions} = record;
    const evidence = this.evidenceAsked(record);

    return {
      item: {
        id: item.id,
        threadId: item.threadId,
        title: item.title,
        ...(item.objective !== undefined && {objective: item.objective}),
        stageId: item.stageId,
        status: item.status,
        revision: item.revision,
        attempt: item.attempt,
        ...(item.request && {request: item.request}),
      },
      stages: item.flow.stages.map(({id, name}) => ({id, name})),
      ...(evidence && {
        evidence: {
          ...evidence,
          said: saidThen(
            await this.ctx.threads.events(item.threadId),
            evidence,
          ),
        },
      }),
      evaluated: this.shadow.watches(record),
      attempts,
      decisions,
      comparisons: comparisonsOf(record),
    };
  }

  comparisons(workspaceId: string): FlowComparisons {
    return summarize(
      this.store.all().filter(r => r.item.workspaceId === workspaceId),
    );
  }

  private evidenceAsked({item, evidence}: FlowRecord) {
    return evidence.find(e => e.id === item.request?.evidenceId);
  }

  /** A person answers a card's question. Sending the same command again gives the same answer. */
  decide(input: DecideFlowInput): Promise<FlowDecisionResult> {
    return this.command(input, async record => {
      const {item} = record;
      const choice = item.request?.choices.find(c => c.id === input.choiceId);

      // Moving on vouches for the work as it is now. Sending it back doesn't, so that never has to wait.
      if (
        item.request?.id === input.requestId &&
        item.request.kind === 'gate' &&
        choice?.outcome === 'continue'
      )
        await this.mustBeWhatTheySaw(record);

      return decideRequest(item, input, record.attempts, clock);
    });
  }

  private busy(threadId: string): boolean {
    return (
      this.ctx.threads.running(threadId) || this.ctx.isStartingTurn(threadId)
    );
  }

  private async mustBeWhatTheySaw(record: FlowRecord): Promise<void> {
    if (this.busy(record.item.threadId))
      throw new FlowRefused(
        'stale',
        'The agent is working on this again. Wait until it is done, then decide.',
      );

    const seen = this.evidenceAsked(record);
    const now = await this.refreeze(record);
    if (!now) return;
    const files = now.changed ?? [];
    const named = files.slice(0, 3).join(', ');

    throw new FlowRefused(
      'stale',
      !seen
        ? 'The evidence was still being collected. Look at it, then decide.'
        : files.length
          ? `The work changed since you looked at it: ${named}${files.length > 3 ? ` and ${files.length - 3} more` : ''}. Check it again before you decide.`
          : 'The work changed since you looked at it. Check it again before you decide.',
    );
  }

  /** Takes a gate's evidence again and shows it if it's different. Runs inside the item's lock. */
  private async refreeze(
    record: FlowRecord,
  ): Promise<FlowEvidence | undefined> {
    const {item, evidence, decisions} = record;
    const seen = this.evidenceAsked(record);
    const lastDecided = decisions.findLast(d => d.evidenceId)?.evidenceId;
    const now = await captureEvidence(
      this.ctx,
      item,
      seen ?? evidence.find(e => e.id === lastDecided),
    );

    if (now.fingerprint === seen?.fingerprint) return undefined;
    const saved = await this.store.commit(presentEvidence(item, now, clock));
    this.show(saved.item);
    await this.shadow.consider(saved);

    return now;
  }

  /** Freezes what there is to decide on, once the agent has stopped touching it. */
  private async present(itemId: string): Promise<void> {
    await this.store.exclusive(itemId, async () => {
      const record = this.need(itemId);
      const {request, threadId, hostId} = record.item;
      if (request?.kind !== 'gate' || hostId !== this.hostId) return;
      if (this.busy(threadId)) return;
      await this.refreeze(record);
    });
  }

  /** A person moves a card by hand. */
  move(input: MoveFlowItemInput): Promise<FlowDecisionResult> {
    return this.command(input, record =>
      moveByHand(record.item, input, record.attempts, clock),
    );
  }

  private async command(
    input: {itemId: string; commandId: string},
    run: (record: FlowRecord) => FlowChange | Promise<FlowChange>,
  ): Promise<FlowDecisionResult> {
    this.requireEnabled();

    const {decisions} = await this.change(input.itemId, record => {
      if (record.decisions.some(d => d.commandId === input.commandId))
        return {item: record.item};

      const thread = this.ctx.store.thread(record.item.threadId);
      if (thread?.archivedAt)
        throw new Error('Archived threads cannot be moved on the board.');

      if (thread?.board?.flow?.itemId !== record.item.id)
        throw new FlowRefused('closed', GONE);

      return run(record);
    });

    return resultOf(
      input.itemId,
      decisions.find(d => d.commandId === input.commandId)!,
    );
  }

  async pause({itemId, paused}: PauseFlowItemInput): Promise<void> {
    this.requireEnabled();
    await this.change(itemId, ({item: now}) => {
      if (Boolean(now.paused) === paused || !isOpen(now)) return {item: now};
      const {paused: _was, ...rest} = paused ? this.heldBack(now) : now;

      return {
        item: {
          ...rest,
          ...(paused && {paused: true}),
          revision: now.revision + 1,
          updatedAt: clock.now(),
        },
      };
    });
  }

  /** Takes an item's messages out of the queues they still wait in; they go out again once it's resumed. */
  private heldBack(item: FlowItem): FlowItem {
    const {queue, bots} = this.ctx;

    const took = (threadId: string, mine: (i: MessageIntent) => boolean) => {
      for (const m of queue.list(threadId)) {
        if (!m.intent || !mine(m.intent)) continue;
        queue.remove(threadId, m.id);
        if (!queue.list(threadId).some(x => x.id === m.id)) return true;
      }

      return false;
    };

    const actions = item.actions.flatMap((a): FlowAction | FlowAction[] => {
      if (a.state !== 'sent') return a;

      if (a.kind !== 'request-review')
        return took(item.threadId, i => boardFlow(i)?.actionId === a.id)
          ? {...a, state: 'pending'}
          : a;

      const botIds = (a.botIds ?? []).filter(id => {
        const bot = bots.all().find(b => b.id === id);

        return (
          bot &&
          took(
            bot.threadId,
            // One gathered with other cards' questions stays for those.
            i =>
              i.kind === 'trigger' &&
              i.attemptIds?.length === 1 &&
              i.attemptIds[0] === a.attemptId,
          )
        );
      });

      return askAgain(a, botIds);
    });

    return {...item, actions};
  }

  /** Tries again whatever didn't get through: a message that never reached the thread, a reviewer that failed. */
  async retry({itemId}: RetryFlowItemInput): Promise<void> {
    this.requireEnabled();
    // Before asking anyone again, so a question on its way isn't taken for one that got lost.
    await this.recover(itemId);
    await this.refresh(itemId, true);
    await this.reviewIfDone(itemId);
    // A message that couldn't start a turn went back to waiting, for someone to try again.
    this.ctx.queue.resume(this.need(itemId).item.threadId);
  }

  private async refresh(itemId: string, askFailed: boolean): Promise<void> {
    await this.change(itemId, ({item}) =>
      isOpen(item)
        ? refreshReview(
            item,
            new Set(this.reviewers(item).map(b => b.id)),
            {askFailed},
            clock,
          )
        : {item},
    );
  }

  /** Takes a card off the board. What happened to it stays on record. */
  async cancel(itemId: string): Promise<void> {
    await this.change(itemId, ({item}) =>
      isOpen(item) ? cancelItem(item, clock) : {item},
    );

    const {threadId} = this.need(itemId).item;
    const {store} = this.ctx;
    if (store.thread(threadId)?.board?.flow?.itemId !== itemId) return;
    store.setThreadBoard(threadId, undefined);
    this.ctx.broadcastWorkspace();
  }

  async cancelWorkspace(workspaceId: string): Promise<void> {
    for (const {item} of this.store.all())
      if (
        item.workspaceId === workspaceId &&
        item.hostId === this.hostId &&
        isOpen(item)
      )
        await this.cancel(item.id);
  }

  threadDeleted(threadId: string): void {
    for (const {item} of this.store.all())
      if (item.threadId === threadId && isOpen(item))
        void this.cancel(item.id).catch(err =>
          console.error('[flows] could not close a deleted thread:', err),
        );
  }

  /** Turns flows on or off for a project's new cards, or pauses the ones it has. */
  async configure(input: ConfigureFlowInput): Promise<void> {
    this.requireEnabled();
    const {store} = this.ctx;
    const board = store.workspace(input.workspaceId)?.board;
    if (!board) throw new Error('Set up the board first.');
    const {paused: was, ...flow} = board.flow ?? {enabled: false, version: 1};
    const paused = input.paused ?? was;
    const evaluator = input.evaluator ?? flow.evaluator;

    store.updateBoard(input.workspaceId, {
      ...board,
      flow: {
        ...flow,
        enabled: input.enabled ?? flow.enabled,
        ...(paused && {paused: true}),
        ...(evaluator && {evaluator}),
      },
    });

    if (!evaluator?.enabled) this.shadow.stopProject(input.workspaceId);
    this.ctx.broadcastWorkspace();
    if (Boolean(was) === Boolean(paused)) return;

    for (const {item} of this.store.all())
      if (
        item.workspaceId === input.workspaceId &&
        item.hostId === this.hostId &&
        isOpen(item)
      )
        await this.change(item.id, ({item: now}) => {
          const held = paused ? this.heldBack(now) : now;

          return held.actions.some((a, i) => a !== now.actions[i])
            ? {item: held}
            : {item: now};
        });
  }

  /** A turn ended, by itself or stopped by the user, in a card's thread or a stage bot's. */
  async onTurnFinished(threadId: string): Promise<void> {
    if (!this.ctx.settings.featureFlag('board')) return;
    const ok = this.ctx.threads.lastTurnStatus(threadId) === 'completed';
    const bot = this.ctx.bots.ofThread(threadId);
    if (bot) return this.reviewed(bot, threadId, ok);
    const item = this.itemOf(threadId);
    if (!item) return;
    // The session says a turn ended just before it stops running.
    await new Promise(resolve => setImmediate(resolve));
    await this.present(item.id);
    if (!ok) return;

    await this.reviewIfDone(item.id);
  }

  /** Asks the stage's bots for their review, if the agent finished a turn on the attempt and nobody was asked yet. */
  private async reviewIfDone(itemId: string): Promise<void> {
    await this.change(itemId, async record => {
      const {item} = record;
      const {threadId, attempt} = item;
      if (item.status !== 'working' || attempt.review) return {item};
      const events = await this.ctx.threads.events(threadId);

      // A turn that was already running when the card moved says nothing about the attempt that follows it.
      if (attemptInHand(events, item.id) !== attempt.id) return {item};
      const last = events.findLast(
        e => e.type === 'turn.started' || e.type === 'turn.finished',
      );

      if (
        last?.type !== 'turn.finished' ||
        last.status !== 'completed' ||
        this.ctx.threads.running(threadId) ||
        this.ctx.isStartingTurn(threadId) ||
        this.ctx.queue.list(threadId).some(m => !m.botQueue)
      )
        return {item};

      const bots = this.reviewers(item);

      return bots.length ? requestReview(item, bots, clock) : {item};
    });
  }

  private async reviewed(
    bot: {id: string; name: string},
    botThreadId: string,
    ok: boolean,
  ): Promise<void> {
    const attempts = attemptsReviewed(
      await this.ctx.threads.events(botThreadId),
    );

    for (const attemptId of attempts) {
      const found = this.store
        .all()
        .find(
          r =>
            r.item.attempt.id === attemptId ||
            r.attempts.some(a => a.id === attemptId),
        );

      if (!found) continue;
      const {threadId} = found.item;
      const messages = this.feedbackOn(threadId, attemptId, bot.id);
      const said = messages.map(m => m.text.trim()).join('\n\n');

      await this.change(found.item.id, ({item, attempts: past}) => {
        if (item.attempt.id === attemptId && isOpen(item)) {
          return checkInReviewer(
            item,
            {botId: bot.id, ok, ...(said && {feedback: said})},
            new Set(this.reviewers(item).map(b => b.id)),
            clock,
          );
        }

        // The work moved on while it was looking: worth keeping, but it says nothing about the attempt under way.
        const old =
          past.find(a => a.id === attemptId) ??
          (item.attempt.id === attemptId ? item.attempt : undefined);

        if (!ok || !old) return {item};

        return {
          item,
          ended: {
            ...old,
            lateReviews: [
              ...(old.lateReviews ?? []),
              {
                botId: bot.id,
                name: bot.name,
                at: clock.now(),
                ...(said && {feedback: said}),
              },
            ],
          },
        };
      });

      // Saved with the attempt it's about, so it no longer waits in the thread's queue, where a later attempt would
      // take it for its own.
      if (ok) for (const m of messages) this.ctx.queue.remove(threadId, m.id);
    }
  }

  /** Which attempt at a card a bot is reviewing in its turn, to go with what it tells the card's thread. */
  reviewing(botThreadId: string, threadId: string): {attemptId?: string} {
    const itemId = this.ctx.store.thread(threadId)?.board?.flow?.itemId;
    const record = itemId ? this.store.get(itemId) : undefined;
    if (!record) return {};
    const events = this.ctx.threads.cachedEvents(botThreadId);
    const asked = attemptsReviewed(events);
    // Asked about more than one attempt at once, what it says is for the one under way.
    const attemptId = [record.item.attempt, ...record.attempts].find(a =>
      asked.includes(a.id),
    )?.id;

    return attemptId ? {attemptId} : {};
  }

  private feedbackOn(threadId: string, attemptId: string, botId: string) {
    return this.ctx.queue
      .list(threadId)
      .filter(
        m =>
          m.botQueue &&
          m.intent?.kind === 'task' &&
          m.intent.fromId === botId &&
          m.intent.attemptId === attemptId,
      );
  }

  /** A card's message couldn't start a turn: the card says so and keeps the message to send again. */
  async undelivered(
    threadId: string,
    intent: MessageIntent | undefined,
    reason: string,
  ): Promise<void> {
    const flow = boardFlow(intent);
    const item = this.itemOf(threadId);
    if (!flow || item?.id !== flow.itemId) return;

    await this.change(item.id, ({item: now}) => {
      if (!isOpen(now) || now.attempt.id !== flow.attemptId) return {item: now};

      return {
        item: {
          ...now,
          revision: now.revision + 1,
          problem: `Couldn't start ${flowStage(now).name}: ${reason}`.slice(
            0,
            500,
          ),
          updatedAt: clock.now(),
        },
      };
    });
  }

  /** Picks up where the last run of the host stopped. */
  async start(): Promise<void> {
    for (const record of this.store.all()) {
      const {item} = record;
      if (item.hostId !== this.hostId) continue;

      try {
        await this.shadow.closeInterrupted(record);

        // Closed, but the app may have stopped before its card said so.
        if (!isOpen(item)) {
          this.takeDown(item);
          continue;
        }

        const thread = this.ctx.store.thread(item.threadId);
        const project = this.ctx.store.workspace(item.workspaceId);

        // The card's thread or board went away before the item could be closed.
        if (!project?.board || thread?.workspaceId !== item.workspaceId) {
          await this.cancel(item.id);
          continue;
        }

        this.show(item);
        await this.recover(item.id);
        await this.refresh(item.id, false);
        await this.reviewIfDone(item.id);
        if (item.request && !item.request.evidenceId)
          await this.present(item.id);
      } catch (err) {
        console.error(`[flows] could not pick up "${item.title}":`, err);
      }
    }
  }

  /**
   * Works out what still has to be sent. An action handed over before a stop may wait in the thread's queue or its
   * inbox, or be in its history. Only what is in none of them is sent again.
   */
  private async recover(itemId: string): Promise<void> {
    await this.store.exclusive(itemId, async () => {
      const {item} = this.need(itemId);
      this.mustOwn(item);
      if (!isOpen(item)) return;
      let actions: FlowAction[];

      try {
        actions = (
          await Promise.all(item.actions.map(a => this.arrived(item, a)))
        ).flat();
      } catch (err) {
        console.error('[flows] could not read what arrived:', err);
        this.show(
          (
            await this.store.commit({
              item: {
                ...item,
                revision: item.revision + 1,
                problem: `Couldn't tell whether ${flowStage(item).name} started. Check the thread, then retry.`,
              },
            })
          ).item,
        );

        return;
      }

      const {problem, ...rest} = item;
      const failed = item.attempt.review?.reviewers.some(
        r => r.status === 'failed',
      );

      if (actions.some((a, i) => a !== item.actions[i]) || (problem && !failed))
        this.show(
          (
            await this.store.commit({
              item: {
                ...rest,
                ...(problem && failed && {problem}),
                revision: item.revision + 1,
                actions,
              },
            })
          ).item,
        );

      await this.dispatch(itemId);
    });
  }

  /** The action as it should be now: `sent` when it's known to have arrived, `pending` when it has to go out again. */
  private async arrived(
    item: FlowItem,
    action: FlowAction,
  ): Promise<FlowAction | FlowAction[]> {
    if (action.state === 'pending') return action;
    const {threads, queue} = this.ctx;

    if (action.kind !== 'request-review') {
      if (this.ctx.isStartingTurn(item.threadId)) return action;

      const has = (intent: MessageIntent | undefined) =>
        boardFlow(intent)?.actionId === action.id;

      const events = await threads.events(item.threadId);
      const got =
        queue.list(item.threadId).some(m => has(m.intent)) ||
        (await this.unread(item.threadId)).some(has) ||
        events.some(
          e =>
            (e.type === 'turn.started' || e.type === 'turn.steered') &&
            has(e.intent),
        );

      return got ? action : {...action, state: 'pending'};
    }

    const waiting: string[] = [];

    for (const r of item.attempt.review?.reviewers ?? []) {
      // One that was asked again is waited for on its last request only.
      const last = item.actions.findLast(a => a.botIds?.includes(r.botId));
      if (r.status !== 'pending' || last?.id !== action.id) continue;
      if (!(await this.asked(r.botId, action))) waiting.push(r.botId);
    }

    return askAgain(action, waiting);
  }

  /** What the messages saved for a thread are about that it hasn't read yet, apart from the queued ones. */
  private async unread(
    threadId: string,
  ): Promise<(MessageIntent | undefined)[]> {
    const items = await this.ctx.store.runs.inbox(threadId);

    return items.flatMap(i => {
      const message = i.held ? undefined : messageOf(i);

      return message ? [message.intent] : [];
    });
  }

  /** Whether a reviewer still has the question: waiting in its queue, gathered by its trigger, or in a turn cut short. */
  private async asked(botId: string, {attemptId}: FlowAction) {
    const {bots, threads, queue} = this.ctx;
    const bot = bots.all().find(b => b.id === botId);
    // A bot that's gone can't be asked; the review says it's still missing until a person moves on.
    if (!bot) return true;

    const about = (intent: MessageIntent | undefined) =>
      intent?.kind === 'trigger' &&
      Boolean(intent.attemptIds?.includes(attemptId));

    if (this.ctx.isStartingTurn(bot.threadId)) return true;
    if (queue.list(bot.threadId).some(m => about(m.intent))) return true;
    if ((await this.unread(bot.threadId)).some(about)) return true;
    if (
      bot.triggers?.some(t =>
        t.gathered?.events.some(e => e.fields.attempt === attemptId),
      )
    )
      return true;

    const events = await threads.events(bot.threadId);
    if (!attemptsReviewed(events).includes(attemptId)) return false;
    const last = events.findLast(
      e => e.type === 'turn.started' || e.type === 'turn.finished',
    );

    // Only a turn that was cut off carries on by itself: it has no end yet. One that ended without its answer being
    // saved has to be made again: what it said to the thread may be lost.
    return (
      threads.running(bot.threadId) ||
      last?.type !== 'turn.finished' ||
      last.status === 'interrupted' ||
      last.status === 'context-full'
    );
  }

  private blocked(item: FlowItem): boolean {
    const {store, settings} = this.ctx;
    const thread = store.thread(item.threadId);

    return (
      !isOpen(item) ||
      Boolean(item.paused) ||
      Boolean(store.workspace(item.workspaceId)?.board?.flow?.paused) ||
      item.hostId !== this.hostId ||
      !thread ||
      Boolean(thread.archivedAt) ||
      !settings.featureFlag('board')
    );
  }

  /** Sends what's waiting to go out, marking each as sent first. Runs inside the item's lock. */
  private async dispatch(itemId: string): Promise<void> {
    for (;;) {
      const {item} = this.need(itemId);
      const action = item.actions.find(a => a.state === 'pending');
      if (!action || this.blocked(item)) return;

      const saved = await this.store.commit({
        item: {
          ...item,
          actions: item.actions.map(a =>
            a.id === action.id ? {...a, state: 'sent', tries: a.tries + 1} : a,
          ),
        },
      });

      await this.send(saved.item, action);
    }
  }

  private async send(item: FlowItem, action: FlowAction): Promise<void> {
    const {ctx} = this;
    const {threadId, attempt} = item;

    if (action.kind === 'request-review') {
      // The event tells the bots what the thread said last, which has to be loaded after a restart.
      await ctx.threads.events(threadId);
      ctx.loopEvents.boardStageFinished(threadId, {
        attemptId: attempt.id,
        botIds: action.botIds ?? [],
      });

      return;
    }

    const stage = flowStage(item);
    const checkIn = action.kind === 'check-in';
    const from = attempt.fromStageId
      ? flowStage(item, attempt.fromStageId).name
      : undefined;

    const sentBack = attempt.cause === 'sent-back';
    const userPrompt =
      !checkIn && (attempt.cause === 'created' || !(await this.knowsTask(item)))
        ? item.objective
        : undefined;

    const boardState = buildBoardStateSnapshot(
      ctx,
      item.workspaceId,
      item.flow.stages,
      stage.id,
      checkIn ? 'bots checked in' : sentBack ? 'sent-back' : 'working',
    );

    const next = stage.transitions.find(t => t.outcome === 'continue');
    const text = checkIn
      ? checkInMessage(stage, {
          ...(next?.to && {next: flowStage(item, next.to)}),
          gated: next?.decidedBy === 'person' || this.gatedNow(item),
          boardState,
          feedback: (attempt.review?.reviewers ?? []).flatMap(r =>
            r.feedback ? [{from: r.name, text: r.feedback}] : [],
          ),
        })
      : stageTurnMessage(stage, {
          userPrompt,
          ...(sentBack && {sentBackFrom: from}),
          moreEvidence: attempt.cause === 'more-evidence',
          reason: attempt.reason,
          hasStageBots: this.reviewers(item).length > 0,
          boardState,
        });

    queueStagePrompt(ctx, threadId, text, {
      kind: 'board',
      stageId: stage.id,
      stageName: stage.name,
      ...(checkIn && {checkIn: true}),
      ...(!checkIn && from && {fromStageName: from}),
      ...(!checkIn && sentBack && {sentBack: true}),
      ...(!checkIn && sentBack && attempt.reason && {reason: attempt.reason}),
      ...(userPrompt !== undefined && {userPrompt}),
      boardState,
      flow: {itemId: item.id, attemptId: attempt.id, actionId: action.id},
    });
  }

  /** Whether the agent was told what the task is: the first step says so, but the card can move on before it goes out. */
  private async knowsTask({id, threadId}: FlowItem): Promise<boolean> {
    const told = (intent: MessageIntent | undefined) =>
      intent?.kind === 'board' &&
      intent.flow?.itemId === id &&
      intent.userPrompt !== undefined;

    return (
      (await this.unread(threadId)).some(told) ||
      (await this.ctx.threads.events(threadId)).some(
        e =>
          (e.type === 'turn.started' || e.type === 'turn.steered') &&
          told(e.intent),
      )
    );
  }

  /** Changes an item: decided and saved one at a time, then shown, announced and acted on. */
  private change(
    itemId: string,
    run: (record: FlowRecord) => FlowChange | Promise<FlowChange>,
  ): Promise<FlowRecord> {
    return this.store.exclusive(itemId, async () => {
      const before = this.need(itemId);
      this.mustOwn(before.item);
      const change = await run(before);

      if (change.item === before.item && !change.ended) {
        await this.dispatch(itemId);

        return this.need(itemId);
      }

      const {item} = await this.store.commit(change);
      this.show(item);

      if (item.attempt.id !== before.item.attempt.id || !isOpen(item)) {
        this.dropStale(item);
        if (item.stageId !== before.item.stageId)
          this.announce(item, before.item);
      }

      await this.dispatch(itemId);

      return this.need(itemId);
    });
  }

  /** Takes back messages of an attempt that's over and that the thread hasn't read yet. */
  private dropStale(item: FlowItem): void {
    for (const m of this.ctx.queue.list(item.threadId)) {
      const flow = boardFlow(m.intent);

      if (
        flow?.itemId === item.id &&
        (flow.attemptId !== item.attempt.id || !isOpen(item))
      )
        this.ctx.queue.remove(item.threadId, m.id);
    }
  }

  private show(item: FlowItem): void {
    const {store} = this.ctx;
    const thread = store.thread(item.threadId);
    if (!thread || item.status === 'cancelled') return;

    // A review can still come in for a card that was taken off, or whose thread has a new one since.
    if (thread.board ? thread.board.flow?.itemId !== item.id : !isOpen(item))
      return;

    const next = cardState(item, thread.board);
    // Saving it touches the thread, which would move it up in lists on every start.
    if (JSON.stringify(next) === JSON.stringify(thread.board)) return;
    store.setThreadBoard(thread.id, next);
    this.ctx.broadcastWorkspace();
  }

  /** Brings the card of a closed item in line: off the board when it was cancelled, done when it's done. */
  private takeDown(item: FlowItem): void {
    const {store} = this.ctx;
    if (store.thread(item.threadId)?.board?.flow?.itemId !== item.id) return;
    if (item.status === 'done') return this.show(item);
    store.setThreadBoard(item.threadId, undefined);
    this.ctx.broadcastWorkspace();
  }

  /** Tells triggers where the card went. */
  private announce(item: FlowItem, before?: FlowItem): void {
    const {store, loopEvents} = this.ctx;
    const {threadId} = item;
    const worktreeId = store.thread(threadId)?.worktreeId;
    const worktree = store
      .workspace(item.workspaceId)
      ?.worktrees?.find(w => w.id === worktreeId);

    const branch = worktree?.repos[0]?.branch ?? worktree?.name ?? null;
    const {id: stageId, name: stageName} = flowStage(item);
    const from = before && flowStage(before);

    if (from)
      loopEvents.boardStageLeft({
        threadId,
        stageId: from.id,
        stageName: from.name,
        toStageName: stageName,
        branch,
      });

    if (from && item.attempt.cause === 'sent-back')
      loopEvents.boardSentBack({
        threadId,
        stageId,
        stageName,
        fromStageName: from.name,
        reason: item.attempt.reason,
        branch,
      });

    loopEvents.boardStageEntered({
      threadId,
      stageId,
      stageName,
      ...(from && {fromStageName: from.name}),
      branch,
    });
  }

  private reviewers(item: FlowItem) {
    return stageBotsFor(this.ctx, item.workspaceId, item.stageId);
  }

  /** Whether the board has a gate at the item's stage today, even if its own version of the flow doesn't. */
  private gatedNow(item: FlowItem): boolean {
    const board = this.ctx.store.workspace(item.workspaceId)?.board;

    return workspaceBoardStages(board).some(
      s => s.id === item.stageId && s.gate === 'you',
    );
  }

  /** Another computer on the account has its log's latest entries; writing from here would lose them. */
  private mustOwn(item: FlowItem): void {
    if (item.hostId !== this.hostId)
      throw new FlowRefused(
        'not-allowed',
        'This card runs on another computer. Use n8n Werk there to change it.',
      );
  }

  private need(itemId: string): FlowRecord {
    const record = this.store.get(itemId);
    if (!record) throw new FlowRefused('invalid', GONE);

    return record;
  }

  private requireEnabled(): void {
    if (!this.ctx.settings.featureFlag('board'))
      throw new Error(
        'Board is disabled. Turn on the Board feature flag in Settings → Feature flags.',
      );
  }
}

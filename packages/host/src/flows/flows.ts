import {randomUUID} from 'node:crypto';

import type {CoreEvent, MessageIntent, TurnStatus} from '@n8n-werk/protocol';
import {
  type BoardStage,
  type MoveBoardCardResult,
  workspaceBoardStages,
  type ThreadBoardState,
} from '@n8n-werk/protocol/host-api/board';
import type {
  ConfigureFlowInput,
  DecideFlowInput,
  FlowAction,
  FlowCheckResult,
  FlowDecision,
  FlowComparisons,
  FlowDecisionResult,
  FlowEvidence,
  FlowItem,
  FlowItemView,
  FlowOrigin,
  FlowReview,
  FlowReviewer,
  FlowRoute,
  FlowStanding,
  FlowVerdict,
  HandBackFlowItemInput,
  MoveFlowItemInput,
  PauseFlowItemInput,
  RetryFlowItemInput,
  SkipFlowReviewInput,
  TakeOverFlowItemInput,
} from '@n8n-werk/protocol/host-api/flows';
import {runDigest} from '@n8n-werk/protocol/host-api/run-digest';

import type {AppContext} from '../app-context';
import {
  buildBoardStateSnapshot,
  checkInMessage,
  checksFailedMessage,
  goOnMessage,
  queueStagePrompt,
  resolveStage,
  reviewAsk,
  stageBotsFor,
  stageTurnMessage,
} from '../board/stages';
import type {StoredWorkspace, ThreadMeta} from '../stores/workspace-store';
import {messageOf} from '../threads/inbox-items';
import {runCheck, type RunCheck} from './checks';
import {comparisonsOf, summarize} from './comparisons';
import {
  cancelItem,
  checkInReviewer,
  checksBroke,
  checksDone,
  checksProblem,
  finishMove,
  handBack,
  decideRequest,
  type EngineClock,
  type FlowChange,
  flowFromStages,
  FlowRefused,
  flowStage,
  isOpen,
  MAX_CHECK_ROUNDS,
  moveByHand,
  presentEvidence,
  nudge,
  notesOf,
  passedOn,
  refreshReview,
  remind,
  reportOutcome,
  requestReview,
  type ReviewAnswer,
  reviewProblem,
  skipReviewers,
  startChecks,
  startItem,
  takeOver,
  turnEnded,
} from './engine';
import {captureEvidence, filesNow, saidThen} from './evidence';
import {type Evaluate, Shadow} from './shadow';
import {type FlowRecord, FlowStore} from './store';

const GONE = "That card isn't on the board anymore.";

const clock: EngineClock = {id: randomUUID, now: () => Date.now()};

/** Why a stage bot that didn't finish its turn has no answer. */
const CUT_SHORT: Record<Exclude<TurnStatus, 'completed'>, string> = {
  failed: 'it ran into an error.',
  cancelled: 'it was stopped.',
  'step-limit': 'it ran out of steps.',
  interrupted: 'it was cut off.',
  'context-full': 'its conversation is full.',
};

/** Why a card stands still when its agent does. */
const CARD_STOPPED: Record<TurnStatus, string> = {
  completed:
    'Its agent stopped without finishing this step. It may be waiting for your reply.',
  failed: 'Its agent ran into an error.',
  cancelled: 'Its agent was stopped.',
  'step-limit': 'Its agent ran out of steps.',
  interrupted: 'Its agent was cut off when n8n Werk closed.',
  'context-full': "Its agent's conversation is full.",
};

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

/** Whether the user said something in a thread's last turn: how that one ends is between them and the agent. */
function userSpoke(events: readonly CoreEvent[]): boolean {
  const from = events.findLastIndex(
    e => e.type === 'turn.started' && e.intent?.kind !== 'resume',
  );

  return events
    .slice(Math.max(0, from))
    .some(
      e =>
        (e.type === 'turn.started' || e.type === 'turn.steered') && !e.intent,
    );
}

/** Where the item's stage leads on its own route, which stays what it was when the board is edited. */
function routeOf({flow, stageId}: FlowItem): FlowRoute {
  const at = flow.stages.findIndex(s => s.id === stageId);
  const on = flow.stages[at]?.transitions.find(t => t.outcome === 'continue');

  const named = (id: string | null | undefined) => {
    const stage = flow.stages.find(s => s.id === id);

    return stage && {id: stage.id, name: stage.name};
  };

  const next = named(on?.to);
  const back = named(flow.stages[at - 1]?.id);

  return {
    ...(next && {next}),
    ...(back && {back}),
    gated: on?.decidedBy === 'person',
  };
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
      ...(item.yours && {yours: true}),
      ...(item.problem && {problem: item.problem}),
      route: routeOf(item),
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
  /** Why a message the user typed in a card's thread couldn't start a turn, for as long as one waits there. */
  private readonly unsent = new Map<string, string>();
  /** The checks running now, by item. */
  private readonly checking = new Map<
    string,
    {actionId: string; stop: AbortController; command?: string}
  >();

  private constructor(
    private readonly ctx: AppContext,
    private readonly store: FlowStore,
    private readonly shadow: Shadow,
    private readonly hostId: string,
    private readonly runCheck: RunCheck,
  ) {}

  static async open(
    ctx: AppContext,
    hostId: string,
    /** Stands in for the evaluator's model in tests. */
    evaluate?: Evaluate,
    /** Stands in for running a stage's checks in tests. */
    check: RunCheck = runCheck,
  ): Promise<Flows> {
    const store = new FlowStore(ctx.storage.logs);
    await store.open();

    return new Flows(
      ctx,
      store,
      new Shadow(ctx, store, evaluate),
      hostId,
      check,
    );
  }

  /** The app is closing. Checks that were running start over the next time. */
  stop(): void {
    for (const {stop} of this.checking.values()) stop.abort();
  }

  /** Whether a card sent to the board now is tracked by a flow. Cloud threads aren't yet: only this computer runs them. */
  tracks(project: StoredWorkspace, placement: string): boolean {
    return Boolean(project.board?.flow?.enabled) && placement === 'local';
  }

  record(itemId: string): FlowRecord | undefined {
    return this.store.get(itemId);
  }

  /** Every piece of work there is or was. */
  items(): FlowItem[] {
    return this.store.all().map(r => r.item);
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
    /** The mod it came from, when the user didn't send it. */
    origin?: FlowOrigin;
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
    origin,
  }: Parameters<Flows['begin']>[0]): Promise<FlowItem> {
    const change = startItem(
      {
        workspaceId: project.id,
        threadId: thread.id,
        hostId: this.hostId,
        title: thread.title,
        ...(objective !== undefined && {objective}),
        ...(origin && {origin}),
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
    /** What a person would approve, for a stage that needs their OK. */
    handIn?: string;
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
          ...(input.handIn && {handIn: input.handIn}),
        },
        {
          ...this.movePolicy(record),
          reviewers: this.reviewers(record.item).length,
          checksDue: !back && (await this.checksDue(record.item)),
        },
        clock,
      );
    });

    const card = cardState(now);

    return {
      threadId: now.threadId,
      stageId: now.stageId,
      status: card.status,
      ...(now.attempt.moving && {checksFirst: this.checksAt(now)}),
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
        ...(item.origin && {origin: item.origin}),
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
    const {item, attempts, evidence, decisions} = record;
    const seen = this.evidenceAsked(record);
    const lastDecided = decisions.findLast(d => d.evidenceId)?.evidenceId;
    const now = await captureEvidence(
      this.ctx,
      item,
      attempts,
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

  /**
   * The user works on a card themselves, in its thread. Its agent stops and gets nothing more from the flow, so the
   * thread is theirs, as any other one is.
   */
  async takeOver({itemId}: TakeOverFlowItemInput): Promise<void> {
    this.requireEnabled();
    const {item} = await this.change(itemId, ({item: now}) => {
      this.mustBeOnBoard(now);
      const change = takeOver(now, clock);

      return now.yours ? change : {item: this.heldBack(change.item)};
    });

    // One that waits for an answer too: it would go on with the stage once it got one.
    if (item.yours && this.ctx.threads.busy(item.threadId))
      this.ctx.stop(item.threadId);
  }

  /**
   * Whether a message about to start a turn is still wanted. The card's own instructions aren't once the work moved on
   * or the user took it over, which can happen while the thread gets ready.
   */
  stillWanted(threadId: string, intent: MessageIntent | undefined): boolean {
    const flow = boardFlow(intent);
    if (!flow) return true;
    const item = this.itemOf(threadId);

    return Boolean(
      item &&
      item.id === flow.itemId &&
      isOpen(item) &&
      !item.yours &&
      item.attempt.id === flow.attemptId,
    );
  }

  /** The user is done with it: the agent goes on from what they left, at this stage or the one they say. */
  handBack(input: HandBackFlowItemInput): Promise<FlowDecisionResult> {
    return this.command(input, record =>
      handBack(record.item, input, record.attempts, clock),
    );
  }

  private mustBeOnBoard(item: FlowItem): void {
    const thread = this.ctx.store.thread(item.threadId);
    if (thread?.archivedAt)
      throw new Error('Archived threads cannot be moved on the board.');

    if (thread?.board?.flow?.itemId !== item.id)
      throw new FlowRefused('closed', GONE);
  }

  private async command(
    input: {itemId: string; commandId: string},
    run: (record: FlowRecord) => FlowChange | Promise<FlowChange>,
  ): Promise<FlowDecisionResult> {
    this.requireEnabled();

    const {decisions} = await this.change(input.itemId, record => {
      if (record.decisions.some(d => d.commandId === input.commandId))
        return {item: record.item};

      this.mustBeOnBoard(record.item);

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
    const {queue, threads} = this.ctx;
    const sent = ({actions}: FlowItem) =>
      actions.reduce((n, a) => n + a.tries, 0);

    const before = this.need(itemId).item;
    const {threadId} = before;
    // Before asking anyone again, so a question on its way isn't taken for one that got lost.
    await this.recover(itemId, true);
    await this.refresh(itemId, true);
    await this.advance(itemId);
    // The agent had all its goes at the checks: what was in their way may be gone now.
    await this.change(itemId, ({item: now}) =>
      isOpen(now) && checksProblem(now.attempt)
        ? startChecks(now, {afresh: true}, clock)
        : {item: now},
    );

    const {item} = this.need(itemId);
    this.wakeReviewers(item);
    if (this.checking.has(itemId)) return;

    // A message that couldn't start a turn, or waits behind one that was stopped, for someone to try again.
    if (queue.list(threadId).some(m => !m.botQueue))
      return queue.resume(threadId);

    // Nothing is on its way to an agent that stopped halfway: tell it to go on.
    if (
      item.status === 'working' &&
      item.attempt.review?.phase !== 'waiting' &&
      sent(item) === sent(before) &&
      !threads.busy(threadId) &&
      !this.ctx.isStartingTurn(threadId)
    )
      await this.change(itemId, ({item: now}) =>
        now.attempt.id === item.attempt.id && now.status === 'working'
          ? nudge(now, clock)
          : {item: now},
      );
  }

  /** Goes on without the reviewers that have no answer and aren't working on one. */
  async skipReview({
    itemId,
    expectedRevision,
  }: SkipFlowReviewInput): Promise<void> {
    this.requireEnabled();
    await this.change(itemId, ({item}) =>
      skipReviewers(
        item,
        expectedRevision,
        new Set(
          (item.attempt.review?.reviewers ?? [])
            .filter(
              r =>
                r.status === 'pending' &&
                this.reviewerStanding(item, r).state !== 'stopped',
            )
            .map(r => r.botId),
        ),
        clock,
      ),
    );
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
    const status = this.ctx.threads.lastTurnStatus(threadId) ?? 'interrupted';
    const bot = this.ctx.bots.ofThread(threadId);
    const item = bot ? undefined : this.itemOf(threadId);
    if (bot) await this.reviewed(bot, threadId, status);
    if (!item) return;
    // The session says a turn ended just before it stops running.
    await new Promise(resolve => setImmediate(resolve));
    await this.noteTurn(item.id, status);
    if (status === 'completed') await this.advance(item.id, {justEnded: true});
    await this.present(item.id);
  }

  /** A turn may have ended just before the app stopped, too late for the card to hear of it. Returns whether one did. */
  private async catchUpTurn({
    id,
    threadId,
    attempt,
  }: FlowItem): Promise<boolean> {
    if (attempt.lastTurn) return false;
    const events = await this.ctx.threads.events(threadId);
    const last = events.findLast(
      e => e.type === 'turn.started' || e.type === 'turn.finished',
    );

    if (last?.type !== 'turn.finished') return false;
    await this.noteTurn(id, last.status);

    return true;
  }

  /** Keeps how the agent's turn ended, so the card can say why nothing is happening, after a restart too. */
  private async noteTurn(itemId: string, status: TurnStatus): Promise<void> {
    await this.change(itemId, async ({item}) => {
      if (!isOpen(item)) return {item};
      const events = await this.ctx.threads.events(item.threadId);
      if (attemptInHand(events, item.id) !== item.attempt.id) return {item};
      const error = status === 'failed' ? runDigest(events).error : undefined;

      return turnEnded(item, {status, ...(error && {error})}, clock);
    });

    // Its card looks the same, but what it says it's doing doesn't.
    this.ctx.broadcastWorkspace();
  }

  /**
   * Does what comes next once the agent finished a turn on the attempt: the stage's checks, then its reviewers, or the
   * move it asked for. When it's up to the agent and it left the card where it was, it's told so once, and only if that
   * turn `justEnded`: a card that has been standing still for longer waits for the user, also when the app starts again.
   */
  private async advance(
    itemId: string,
    {justEnded = false}: {justEnded?: boolean} = {},
  ): Promise<void> {
    await this.change(itemId, async record => {
      const {item} = record;
      const {attempt} = item;
      if (
        item.status !== 'working' ||
        item.yours ||
        attempt.review?.phase === 'waiting'
      )
        return {item};
      const events = await this.ctx.threads.events(item.threadId);
      const turn = this.turnOver(item, events);
      if (turn === undefined) return {item};
      const bots = attempt.review ? [] : this.reviewers(item);

      if (bots.length || attempt.moving) {
        // The agent did nothing about it since they failed.
        if (attempt.checks?.state === 'failed' && attempt.checks.turn === turn)
          return {item};
        if (await this.checksDue(item, turn))
          return startChecks(item, {}, clock);

        return bots.length
          ? requestReview(item, bots, clock)
          : finishMove(item, this.movePolicy(record), clock);
      }

      return justEnded && (await this.leftAlone(item, events))
        ? remind(item, clock)
        : {item};
    });
  }

  /** The end of the agent's last turn, when that was a finished one on the attempt under way and nothing follows it. */
  private turnOver(
    item: FlowItem,
    events: readonly CoreEvent[],
  ): number | undefined {
    const {threadId, attempt} = item;
    // A turn that was already running when the card moved says nothing about the attempt that follows it.
    if (attemptInHand(events, item.id) !== attempt.id) return undefined;
    const last = events.findLast(
      e => e.type === 'turn.started' || e.type === 'turn.finished',
    );

    return last?.type === 'turn.finished' &&
      last.status === 'completed' &&
      !this.busy(threadId) &&
      !this.ctx.queue.list(threadId).some(m => !m.botQueue)
      ? last.seq
      : undefined;
  }

  /** Whether a card would stay where it is because its agent stopped without a word to anyone. */
  private async leftAlone(
    item: FlowItem,
    events: readonly CoreEvent[],
  ): Promise<boolean> {
    const {threadId, attempt} = item;

    return (
      !attempt.reminded &&
      !this.paused(item) &&
      !userSpoke(events) &&
      item.actions.every(a => a.state === 'sent') &&
      this.ctx.queue.list(threadId).length === 0 &&
      !this.wakesAt(threadId) &&
      !this.ctx.follows?.following(threadId) &&
      (await this.unread(threadId)).length === 0
    );
  }

  /** When a thread goes on by itself, as its own schedule says. */
  private wakesAt(threadId: string): number | null | undefined {
    return this.ctx.threadRoutines
      .list(threadId)
      .find(r => r.enabled && r.nextRunAt)?.nextRunAt;
  }

  /** The item's stage as the board has it today; undefined once it was taken off. */
  private stageToday(item: FlowItem): BoardStage | undefined {
    const board = this.ctx.store.workspace(item.workspaceId)?.board;

    return workspaceBoardStages(board).find(s => s.id === item.stageId);
  }

  private checksAt(item: FlowItem): string[] {
    return (this.stageToday(item) ?? flowStage(item)).checks ?? [];
  }

  /**
   * Whether the stage has checks that didn't pass yet on the work as it is now. `turn`: the one that just ended. Once
   * they passed on what it left they don't run again before another one, whatever else writes in the folder meanwhile.
   */
  private async checksDue(item: FlowItem, turn?: number): Promise<boolean> {
    const wanted = this.checksAt(item);
    if (wanted.length === 0) return false;
    const {checks} = item.attempt;
    if (checks?.state !== 'passed') return true;
    const ran = new Set(checks.results.map(c => c.command));

    return (
      wanted.some(c => !ran.has(c)) ||
      (checks.turn !== turn &&
        checks.files !== (await filesNow(this.ctx, item.threadId)))
    );
  }

  /** Runs a stage's checks once its agent is done, and goes on with what they say. */
  private async runChecks(item: FlowItem, actionId: string): Promise<void> {
    const {ctx} = this;
    const {id, threadId} = item;
    const run: {actionId: string; stop: AbortController; command?: string} = {
      actionId,
      stop: new AbortController(),
    };

    this.checking.get(id)?.stop.abort();
    this.checking.set(id, run);
    const {signal} = run.stop;

    const lastTurn = async (type: 'turn.started' | 'turn.finished') =>
      (await ctx.threads.events(threadId)).findLast(e => e.type === type)
        ?.seq ?? -1;

    try {
      const turn = await lastTurn('turn.finished');
      const started = await lastTurn('turn.started');

      const before = await filesNow(ctx, threadId);
      const results: FlowCheckResult[] = [];

      for (const command of this.checksAt(item)) {
        if (signal.aborted) return;
        run.command = command;
        ctx.broadcastWorkspace();
        results.push(
          await this.runCheck(ctx, item, command, {
            signal,
            stageRules: this.stageToday(item)?.rules ?? [],
          }),
        );
      }

      if (signal.aborted) return;
      // What a check wrote itself, a report say, is part of what passed. What the agent did meanwhile isn't.
      const files =
        this.busy(threadId) || (await lastTurn('turn.started')) !== started
          ? before
          : await filesNow(ctx, threadId);

      await this.change(id, ({item: now}) =>
        checksDone(now, {actionId, files, turn, results}, clock),
      );
    } catch (err) {
      if (signal.aborted) return;
      console.error('[flows] could not run checks:', err);
      const why = (err as Error).message.split('\n')[0]?.slice(0, 300);

      await this.change(id, ({item: now}) =>
        checksBroke(
          now,
          actionId,
          `Couldn't run the checks for ${flowStage(item).name}: ${why}`,
          clock,
        ),
      );

      // Not again by itself: it would fail the same way, over and over.
      return;
    } finally {
      if (this.checking.get(id) === run) this.checking.delete(id);
      ctx.broadcastWorkspace();
    }

    await this.advance(id);
    await this.present(id);
  }

  /** Stops checks nobody waits for anymore. */
  private stopChecks(itemId: string): void {
    this.checking.get(itemId)?.stop.abort();
    this.checking.delete(itemId);
  }

  /** A stage bot's turn ended. One it didn't finish, or finished without an answer, is never taken for a pass. */
  private async reviewed(
    bot: {id: string; name: string},
    botThreadId: string,
    status: TurnStatus,
  ): Promise<void> {
    const attempts = attemptsReviewed(
      await this.ctx.threads.events(botThreadId),
    );

    for (const attemptId of attempts) {
      const found = this.recordOf(attemptId);
      if (found)
        await this.answered(found.item.id, attemptId, bot, {
          ...(status !== 'completed' && {problem: CUT_SHORT[status]}),
        });
    }

    if (status === 'completed') return;
    // Other cards wait for this bot too, and one review that was stopped says nothing about theirs.
    await new Promise(resolve => setImmediate(resolve));
    this.wake(botThreadId);
  }

  /** A stage bot says what it found, while its turn runs. Returns what it's told back. */
  async review(input: {
    botThreadId: string;
    /** The card's thread, when the bot was asked about more than one. */
    threadId?: string;
    verdict: FlowVerdict;
    feedback?: string;
  }): Promise<string> {
    const bot = this.ctx.bots.ofThread(input.botThreadId);
    if (!bot)
      throw new Error('Only a bot that reviews this stage can do that.');
    const asked = attemptsReviewed(
      await this.ctx.threads.events(input.botThreadId),
    );

    const found = asked.flatMap(id => {
      const record = this.recordOf(id);

      return record &&
        (!input.threadId || record.item.threadId === input.threadId)
        ? [{id, item: record.item}]
        : [];
    });

    const cards = new Map(found.map(f => [f.item.id, f.item]));
    const [item] = cards.values();
    if (!item)
      throw new Error(
        input.threadId
          ? "You weren't asked to review that card in this turn."
          : 'No card is waiting for your review in this turn.',
      );

    if (cards.size > 1)
      throw new Error(
        `You were asked about more than one card. Answer for each, with its thread_id: ${[...cards.values()].map(i => `${i.threadId} (${i.title})`).join(', ')}.`,
      );

    const feedback = input.feedback?.trim();
    if (input.verdict !== 'pass' && !feedback)
      throw new Error(
        input.verdict === 'changes'
          ? 'Say in feedback what has to change: it is all the agent gets to see.'
          : "Say in feedback why you couldn't review it.",
      );

    // Asked about more than one attempt at once, what it says is for the one under way.
    const attemptId =
      found.find(f => f.id === f.item.attempt.id)?.id ?? found[0]!.id;

    await this.answered(item.id, attemptId, bot, {
      answer: {verdict: input.verdict, ...(feedback && {feedback})},
    });

    if (attemptId !== item.attempt.id || !isOpen(item))
      return 'Noted, but the card has moved on since, so this changes nothing.';

    return input.verdict === 'unable'
      ? 'Noted. The card waits until the user decides what to do about it.'
      : 'Noted. The agent gets this once every reviewer has answered.';
  }

  private recordOf(attemptId: string): FlowRecord | undefined {
    return this.store
      .all()
      .find(
        r =>
          r.item.attempt.id === attemptId ||
          r.attempts.some(a => a.id === attemptId),
      );
  }

  /** Saves a stage bot's answer on an attempt, with what it told the card's thread, or that it has none. */
  private async answered(
    itemId: string,
    attemptId: string,
    bot: {id: string; name: string},
    {answer, problem}: {answer?: ReviewAnswer; problem?: string},
  ): Promise<void> {
    const {threadId} = this.need(itemId).item;
    const messages = problem
      ? []
      : this.feedbackOn(threadId, attemptId, bot.id);

    const said = [...messages.map(m => m.text.trim()), answer?.feedback]
      .filter(Boolean)
      .join('\n\n');

    // Messaging the card says there's something to fix, also from a bot that gives no verdict of its own.
    const full: ReviewAnswer | undefined =
      messages.length > 0
        ? {
            verdict: answer?.verdict === 'unable' ? 'unable' : 'changes',
            feedback: said,
          }
        : answer;

    await this.change(itemId, ({item, attempts: past}) => {
      if (item.attempt.id === attemptId && isOpen(item))
        return checkInReviewer(
          item,
          {
            botId: bot.id,
            ...(full && {answer: full}),
            ...(problem && {problem}),
          },
          new Set(this.reviewers(item).map(b => b.id)),
          clock,
        );

      // The work moved on while it was looking: worth keeping, but it says nothing about the attempt under way.
      const old =
        past.find(a => a.id === attemptId) ??
        (item.attempt.id === attemptId ? item.attempt : undefined);

      if (!full || !old) return {item};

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
              verdict: full.verdict,
              ...(full.feedback && {feedback: full.feedback}),
            },
          ],
        },
      };
    });

    // Saved with the attempt it's about, so it no longer waits in the thread's queue, where a later attempt would
    // take it for its own.
    for (const m of messages) this.ctx.queue.remove(threadId, m.id);
  }

  /** Sends the next card's question to a stage bot that has nothing to do, after a turn that left its queue waiting. */
  private wake(botThreadId: string): void {
    const {queue, threads} = this.ctx;
    const next = queue.list(botThreadId).find(m => !m.steering)?.intent;

    if (
      next?.kind === 'trigger' &&
      next.attemptIds?.length &&
      threads.lastTurnStatus(botThreadId) !== 'context-full'
    )
      queue.resume(botThreadId);
  }

  private wakeReviewers(item: FlowItem): void {
    for (const r of item.attempt.review?.reviewers ?? []) {
      const bot = this.ctx.bots.all().find(b => b.id === r.botId);
      if (bot && r.status === 'pending') this.wake(bot.threadId);
    }
  }

  /**
   * Once cut-off turns have gone on: asks again for the reviews nobody is working on, such as one the user cut off by
   * quitting. A bot's conversation has nobody in it to say "Continue", and every card behind it would wait.
   */
  async pickUpReviews(): Promise<void> {
    for (const {item} of this.store.all()) {
      if (
        item.hostId !== this.hostId ||
        !isOpen(item) ||
        item.attempt.review?.phase !== 'waiting'
      )
        continue;

      try {
        await this.recover(item.id, true);
        this.wakeReviewers(this.need(item.id).item);
      } catch (err) {
        console.error(
          `[flows] could not go on reviewing "${item.title}":`,
          err,
        );
      }
    }
  }

  /** What a card is doing now, from what its agent, its reviewers and their queues are really doing. */
  standing(threadId: string): FlowStanding | undefined {
    const item = this.itemOf(threadId);
    if (!item || !isOpen(item) || item.hostId !== this.hostId) return undefined;
    const {threads, queue, store} = this.ctx;
    const agent = threads.status(threadId);
    if (item.status === 'waiting') return {state: 'needs-you'};
    if (agent === 'waiting')
      return {state: 'needs-you', text: 'Its agent has a question for you.'};
    if (item.yours) return {state: 'yours'};
    if (agent === 'running' || this.ctx.isStartingTurn(threadId))
      return {state: 'working'};
    const checks = this.checking.get(item.id);
    if (checks)
      return {
        state: 'checking',
        ...(checks.command && {text: `Running ${checks.command}`}),
      };
    if (this.paused(item)) return {state: 'paused'};
    const review = item.attempt.review;
    if (review?.phase === 'waiting') return this.reviewStanding(item, review);
    const problem = item.problem ?? checksProblem(item.attempt);
    if (problem) return {state: 'stopped', text: problem};
    if (store.thread(threadId)?.interrupted)
      return {state: 'stopped', text: CARD_STOPPED.interrupted};
    const {lastTurn} = item.attempt;

    if (queue.list(threadId).some(m => !m.botQueue)) {
      if (this.ctx.gitQueue?.holds(threadId))
        return {
          state: 'waiting',
          text: 'Its next instructions go out once the git change is done.',
        };
      const reason = this.unsent.get(threadId);

      return {
        state: 'stopped',
        text: reason
          ? `A message in its thread couldn't be sent: ${reason}`
          : 'Its agent was stopped, so its next instructions are waiting.',
      };
    }

    const wakes = this.wakesAt(threadId);

    if (wakes)
      return {
        state: 'waiting',
        text: 'Its agent checks back later.',
        at: wakes,
      };
    const following = this.ctx.follows?.following(threadId);
    if (following)
      return {state: 'waiting', text: `Waiting for news from ${following}.`};
    // Handed to the thread, which is about to start.
    if (!lastTurn) return {state: 'working'};
    if (lastTurn.status === 'failed' && lastTurn.error)
      return {
        state: 'stopped',
        text: `Its agent ran into an error: ${lastTurn.error}`,
      };

    return {state: 'stopped', text: CARD_STOPPED[lastTurn.status]};
  }

  /** What a review is held up by: whoever needs the user first, then whoever is at it, then whoever isn't. */
  private reviewStanding(item: FlowItem, review: FlowReview): FlowStanding {
    const each = review.reviewers.flatMap(r =>
      r.status === 'pending' || r.status === 'failed'
        ? [this.reviewerStanding(item, r)]
        : [],
    );

    for (const state of ['needs-you', 'reviewing', 'waiting'] as const) {
      const found = each.find(s => s.state === state);
      if (found) return found;
    }

    return {
      state: 'stopped',
      text: each.map(s => s.text).join(' '),
      canSkipReview: true,
      ...(each.length === 1 && each[0]!.threadId
        ? {threadId: each[0]!.threadId}
        : {}),
    };
  }

  private reviewerStanding(item: FlowItem, r: FlowReviewer): FlowStanding {
    const {bots, threads, queue} = this.ctx;
    const bot = bots.all().find(b => b.id === r.botId);
    if (!bot)
      return {
        state: 'stopped',
        text: `${r.name} is gone, so it can't review this.`,
      };

    const {threadId} = bot;
    if (r.status === 'failed')
      return {state: 'stopped', text: reviewProblem([r]), threadId};
    const attemptId = item.attempt.id;
    const status = threads.status(threadId);
    const mine = attemptsReviewed(threads.cachedEvents(threadId)).includes(
      attemptId,
    );

    if (status === 'waiting')
      return {
        state: 'needs-you',
        text: mine
          ? `${r.name} has a question about this.`
          : `${r.name} has a question about another task, and this one is next in line.`,
        threadId,
      };

    if (status === 'running' || this.ctx.isStartingTurn(threadId))
      return mine
        ? {state: 'reviewing', text: `${r.name} is reviewing this.`, threadId}
        : {
            state: 'waiting',
            text: `${r.name} is busy with something else first.`,
            threadId,
          };

    if (
      bot.triggers?.some(t =>
        t.gathered?.events.some(e => e.fields.attempt === attemptId),
      )
    )
      return {
        state: 'waiting',
        text: `${r.name} collects tasks, and looks at them together.`,
        threadId,
      };

    // Its question goes out by itself after a turn that ended well.
    if (
      threads.lastTurnStatus(threadId) === 'completed' &&
      queue.list(threadId).length > 0
    )
      return {state: 'waiting', text: `${r.name} is next.`, threadId};

    return {
      state: 'stopped',
      text: `${r.name} stopped before it reviewed this.`,
      threadId,
    };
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

  /** A stage bot's turn couldn't start, so it has no answer on any card it was asked about. */
  private async cantReview(
    botThreadId: string,
    attemptIds: readonly string[],
    reason: string,
  ): Promise<void> {
    const bot = this.ctx.bots.ofThread(botThreadId);
    if (!bot) return;

    for (const attemptId of attemptIds) {
      const found = this.recordOf(attemptId);
      if (found)
        await this.answered(found.item.id, attemptId, bot, {
          problem: `it couldn't start: ${reason}`.slice(0, 500),
        });
    }

    // The question went back to the bot's queue. Asking again sends a new one, and the next card's turn comes now.
    await new Promise(resolve => setImmediate(resolve));
    const {queue} = this.ctx;
    const stuck = queue
      .list(botThreadId)
      .find(
        m =>
          m.intent?.kind === 'trigger' &&
          m.intent.attemptIds?.join() === attemptIds.join(),
      );

    if (!stuck) return;
    queue.remove(botThreadId, stuck.id);
    this.wake(botThreadId);
  }

  /** A card's message couldn't start a turn: the card says so and keeps the message to send again. */
  async undelivered(
    threadId: string,
    intent: MessageIntent | undefined,
    reason: string,
  ): Promise<void> {
    if (intent?.kind === 'trigger' && intent.attemptIds?.length)
      return this.cantReview(threadId, intent.attemptIds, reason);
    const flow = boardFlow(intent);
    const item = this.itemOf(threadId);

    // One the user typed. The card's own instructions wait behind it.
    if (item && !flow) {
      this.unsent.set(threadId, reason.slice(0, 500));
      // Once the message is back in the queue.
      setImmediate(() => this.ctx.broadcastWorkspace());
    }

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
        const justEnded = await this.catchUpTurn(item);
        await this.advance(item.id, {justEnded});
        if (item.request && !item.request.evidenceId)
          await this.present(item.id);
      } catch (err) {
        console.error(`[flows] could not pick up "${item.title}":`, err);
      }
    }
  }

  /**
   * Works out what still has to be sent. An action handed over before a stop may wait in the thread's queue or its
   * inbox, or be in its history. Only what is in none of them is sent again. `settled`: turns that go on by themselves
   * after a start have, so a reviewer that isn't working isn't going to.
   */
  private async recover(itemId: string, settled = false): Promise<void> {
    await this.store.exclusive(itemId, async () => {
      const {item} = this.need(itemId);
      this.mustOwn(item);
      if (!isOpen(item)) return;
      let actions: FlowAction[];

      try {
        actions = (
          await Promise.all(
            item.actions.map(a => this.arrived(item, a, settled)),
          )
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
    settled: boolean,
  ): Promise<FlowAction | FlowAction[]> {
    if (action.state === 'pending') return action;
    const {threads, queue} = this.ctx;

    // They end with the app, and have no outcome yet.
    if (action.kind === 'run-checks')
      return this.checking.get(item.id)?.actionId === action.id
        ? action
        : {...action, state: 'pending'};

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
      if (!(await this.asked(r.botId, action, settled))) waiting.push(r.botId);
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
  private async asked(
    botId: string,
    {attemptId}: FlowAction,
    settled: boolean,
  ): Promise<boolean> {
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
    // At work, or stopped at a question of its own.
    if (threads.busy(bot.threadId)) return true;
    if (settled) return false;
    const last = events.findLast(
      e => e.type === 'turn.started' || e.type === 'turn.finished',
    );

    // Only a turn that was cut off carries on by itself: it has no end yet. One that ended without its answer being
    // saved has to be made again: what it said to the thread may be lost.
    return (
      last?.type !== 'turn.finished' ||
      last.status === 'interrupted' ||
      last.status === 'context-full'
    );
  }

  private paused(item: FlowItem): boolean {
    return (
      Boolean(item.paused) ||
      Boolean(this.ctx.store.workspace(item.workspaceId)?.board?.flow?.paused)
    );
  }

  private blocked(item: FlowItem): boolean {
    const {store, settings} = this.ctx;
    const thread = store.thread(item.threadId);

    return (
      !isOpen(item) ||
      Boolean(item.yours) ||
      this.paused(item) ||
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

    if (action.kind === 'run-checks') {
      // Not waited for: they can take minutes, and the item has to stay open to changes meanwhile.
      void this.runChecks(item, action.id).catch(err =>
        console.error('[flows] could not go on after checks:', err),
      );

      return;
    }

    if (action.kind === 'request-review') {
      // The event tells the bots what the thread said last, which has to be loaded after a restart.
      await ctx.threads.events(threadId);
      const record = this.need(item.id);
      const checks = [...record.attempts, attempt].some(a => a.checks)
        ? passedOn(await filesNow(ctx, threadId), [...record.attempts, attempt])
        : [];

      // One that was cut off by quitting may have old questions waiting, and the new one would wait behind them.
      for (const id of action.botIds ?? []) {
        const bot = ctx.bots.all().find(b => b.id === id);
        if (bot) this.wake(bot.threadId);
      }

      ctx.loopEvents.boardStageFinished(threadId, {
        attemptId: attempt.id,
        botIds: action.botIds ?? [],
        ask: reviewAsk(threadId, {
          again: Boolean(action.again),
          folders: this.foldersOf(item),
          checks,
          notes: notesOf(record),
        }),
      });

      return;
    }

    const stage = flowStage(item);
    const checkIn = action.kind === 'check-in';
    const starts = action.kind === 'stage-prompt';
    const from = attempt.fromStageId
      ? flowStage(item, attempt.fromStageId).name
      : undefined;

    const sentBack = attempt.cause === 'sent-back';
    const userPrompt =
      starts && (attempt.cause === 'created' || !(await this.knowsTask(item)))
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
    const reviewers = attempt.review?.reviewers ?? [];
    const hasStageBots = this.reviewers(item).length > 0;
    const after = {
      ...(next?.to && {next: flowStage(item, next.to)}),
      gated: next?.decidedBy === 'person' || this.gatedNow(item),
      handsIn: true,
      boardState,
    };

    const words = async () => {
      if (action.kind === 'checks-failed' && attempt.checks)
        return checksFailedMessage(stage, {
          boardState,
          results: attempt.checks.results,
          left: MAX_CHECK_ROUNDS - attempt.checks.round,
          moving: Boolean(attempt.moving),
          handsIn: after.gated,
        });

      if (checkIn)
        return checkInMessage(stage, {
          ...after,
          feedback: reviewers.flatMap(r =>
            r.status === 'checked' && r.feedback
              ? [{from: r.name, text: r.feedback}]
              : [],
          ),
          unanswered: reviewers.flatMap(r =>
            r.status === 'checked' ? [] : [r.name],
          ),
        });

      if (!starts)
        return goOnMessage(stage, {
          ...after,
          toReview: hasStageBots && !attempt.review,
          unmoved: action.kind === 'remind',
        });

      return stageTurnMessage(stage, {
        userPrompt,
        sentBy: item.origin?.name,
        ...(sentBack && {sentBackFrom: from}),
        moreEvidence: attempt.cause === 'more-evidence',
        approved: attempt.approved,
        note: attempt.note,
        ...(attempt.cause === 'handed-back' && {handedBack: true}),
        ...(await this.byUser(item)),
        tools: this.toolsAt(item),
        checks: this.checksAt(item),
        handsIn: after.gated,
        after,
        reason: attempt.reason,
        hasStageBots,
        boardState,
      });
    };

    queueStagePrompt(ctx, threadId, await words(), {
      kind: 'board',
      stageId: stage.id,
      stageName: stage.name,
      ...(checkIn && {checkIn: true}),
      ...(starts && from && from !== stage.name && {fromStageName: from}),
      ...(starts && sentBack && {sentBack: true}),
      ...(starts &&
        (sentBack || attempt.cause === 'handed-back') &&
        attempt.reason && {reason: attempt.reason}),
      ...(starts && attempt.note && {note: attempt.note}),
      ...(userPrompt !== undefined && {
        userPrompt,
        ...(item.origin && {sentBy: item.origin.name}),
      }),
      boardState,
      flow: {itemId: item.id, attemptId: attempt.id, actionId: action.id},
    });
  }

  /** The stage the user did themselves, when that's the one the card just left. */
  private async byUser(item: FlowItem): Promise<{byUser?: string}> {
    const {attempt} = item;
    if (attempt.cause !== 'moved') return {};
    const before = this.need(item.id).attempts.at(-1);

    return before?.yours && before.stageId === attempt.fromStageId
      ? {byUser: flowStage(item, before.stageId).name}
      : {};
  }

  /** What the agent may use at the item's stage: what the board says today, or what it said when the work started. */
  private toolsAt(item: FlowItem) {
    return (this.stageToday(item) ?? flowStage(item)).tools;
  }

  private foldersOf(item: FlowItem): string[] {
    return this.ctx.store
      .mounts(item.workspaceId, item.threadId)
      .map(m => m.path);
  }

  /**
   * The folders of the cards a bot is reviewing in its turn. Being asked to review something is all it takes to read it,
   * for as long as the question is open; it isn't enough to change it.
   */
  foldersInReview(botThreadId: string): string[] {
    const {bots, threads} = this.ctx;
    if (!bots.ofThread(botThreadId)) return [];

    const items = attemptsReviewed(threads.cachedEvents(botThreadId)).flatMap(
      id => this.recordOf(id)?.item ?? [],
    );

    return [
      ...new Set(
        items
          .filter(i => isOpen(i) && i.hostId === this.hostId)
          .flatMap(i => this.foldersOf(i)),
      ),
    ];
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
      const moved = item.attempt.id !== before.item.attempt.id;
      if (moved || !isOpen(item) || item.yours) this.stopChecks(itemId);
      this.show(item);

      if (moved || !isOpen(item)) {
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
    return this.stageToday(item)?.gate === 'you';
  }

  private movePolicy({item, attempts}: FlowRecord) {
    return {history: attempts, gatedNow: this.gatedNow(item)};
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

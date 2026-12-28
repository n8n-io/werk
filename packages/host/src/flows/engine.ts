import type {BoardStage} from '@n8n-werk/protocol/host-api/board';
import type {
  FlowAction,
  FlowActor,
  FlowAttempt,
  FlowChoice,
  FlowDecision,
  FlowDefinition,
  FlowEvidence,
  FlowItem,
  FlowOutcome,
  FlowReview,
  FlowReviewer,
  FlowStage,
  FlowTransition,
} from '@n8n-werk/protocol/host-api/flows';

/** Attempts at a stage agents may start by themselves before they have to ask. */
export const MAX_AGENT_ATTEMPTS = 5;

/** Why a command was refused. Nothing changed, and the caller can say what to do about it. */
export class FlowRefused extends Error {
  constructor(
    readonly code:
      | 'closed'
      | 'stale'
      | 'not-allowed'
      | 'review-pending'
      | 'invalid',
    message: string,
  ) {
    super(message);
  }
}

/** Where new ids and the time come from, so the same command always gives the same result in a test. */
export interface EngineClock {
  id(): string;
  now(): number;
}

/** What a command changed: the item as it is now, with what to add to its history. */
export interface FlowChange {
  item: FlowItem;
  /** The attempt the command ended, as it ended. */
  ended?: FlowAttempt;
  decision?: FlowDecision;
  evidence?: FlowEvidence;
}

/** The board's ordered stages as a flow: on to the next, back to any earlier one, and a person's OK at each gate. */
export function flowFromStages(
  stages: readonly BoardStage[],
  version: number,
): FlowDefinition {
  const flow: FlowDefinition = {
    version,
    stages: stages.map((stage, i) => ({
      id: stage.id,
      name: stage.name,
      prompt: stage.prompt,
      maxAttempts: MAX_AGENT_ATTEMPTS,
      transitions: [
        {
          outcome: 'continue',
          to: stages[i + 1]?.id ?? null,
          decidedBy: stage.gate === 'you' ? 'person' : 'worker',
        },
        // The stage just before comes first: it's where work usually goes back to.
        ...stages
          .slice(0, i)
          .reverse()
          .map((s): FlowTransition => ({
            outcome: 'send-back',
            to: s.id,
            decidedBy: 'worker',
          })),
        ...(stage.gate === 'you'
          ? [
              {
                outcome: 'more-evidence' as const,
                to: stage.id,
                decidedBy: 'person' as const,
              },
            ]
          : []),
      ],
    })),
  };

  checkFlow(flow);

  return flow;
}

/** Throws when a flow leads nowhere, or an item could go round in it without ever being able to finish. */
export function checkFlow(flow: FlowDefinition): void {
  const ids = new Set(flow.stages.map(s => s.id));
  if (ids.size === 0) throw new Error('A flow needs at least one stage.');
  if (ids.size !== flow.stages.length)
    throw new Error('Flow stage IDs must be unique.');

  for (const s of flow.stages) {
    if (!Number.isInteger(s.maxAttempts) || s.maxAttempts < 1)
      throw new Error(`Stage "${s.name}" needs a limit on its attempts.`);

    for (const t of s.transitions)
      if (t.to !== null && !ids.has(t.to))
        throw new Error(`Stage "${s.name}" leads to a stage that isn't there.`);
  }

  // Walk back from the end: a stage nothing leads out of would trap the work in it.
  const finishing = new Set<string>();

  for (let grew = true; grew;) {
    grew = false;

    for (const s of flow.stages) {
      if (finishing.has(s.id)) continue;

      if (s.transitions.some(t => t.to === null || finishing.has(t.to))) {
        finishing.add(s.id);
        grew = true;
      }
    }
  }

  const stuck = flow.stages.find(s => !finishing.has(s.id));
  if (stuck) throw new Error(`Stage "${stuck.name}" can never finish.`);
}

export function flowStage(item: FlowItem, stageId = item.stageId): FlowStage {
  const stage = item.flow.stages.find(s => s.id === stageId);
  if (!stage)
    throw new FlowRefused(
      'invalid',
      `Unknown stage "${stageId}". Stages are: ${item.flow.stages.map(s => s.name).join(', ')}.`,
    );

  return stage;
}

export const isOpen = (item: FlowItem): boolean =>
  item.status === 'working' || item.status === 'waiting';

function mustBeOpen(item: FlowItem): void {
  if (!isOpen(item))
    throw new FlowRefused(
      'closed',
      'This work is finished. The user can send it back from the Board.',
    );
}

const action = (
  clock: EngineClock,
  kind: FlowAction['kind'],
  attemptId: string,
  botIds?: string[],
): FlowAction => ({
  id: clock.id(),
  kind,
  attemptId,
  state: 'pending',
  tries: 0,
  ...(botIds && {botIds}),
});

export function startItem(
  input: Pick<
    FlowItem,
    'workspaceId' | 'threadId' | 'hostId' | 'title' | 'objective' | 'flow'
  > & {stageId: string},
  clock: EngineClock,
): FlowChange {
  const now = clock.now();
  const attempt: FlowAttempt = {
    id: clock.id(),
    stageId: input.stageId,
    number: 1,
    cause: input.objective === undefined ? 'entered' : 'created',
    startedAt: now,
  };

  const item: FlowItem = {
    ...input,
    id: clock.id(),
    status: 'working',
    revision: 1,
    attempt,
    actions: [action(clock, 'stage-prompt', attempt.id)],
    createdAt: now,
    updatedAt: now,
  };

  flowStage(item);

  return {item};
}

interface Leave {
  transition: FlowTransition;
  actor: FlowActor;
  reason?: string;
  requestId?: string;
  evidenceId?: string;
  commandId?: string;
  override?: true;
}

/** Ends the current attempt with a decision and starts the next one, or finishes the item. */
function leave(
  item: FlowItem,
  {
    transition,
    actor,
    reason,
    requestId,
    evidenceId,
    commandId,
    override,
  }: Leave,
  history: readonly FlowAttempt[],
  clock: EngineClock,
): FlowChange {
  const now = clock.now();
  const {to, outcome} = transition;
  const target = to === null ? undefined : flowStage(item, to);
  // A last stage with nothing to do is only a place to end up in.
  const over =
    !target ||
    (!target.prompt.trim() &&
      target.transitions.some(t => t.outcome === 'continue' && t.to === null));

  const decision: FlowDecision = {
    id: clock.id(),
    ...(commandId && {commandId}),
    revision: item.revision,
    flowVersion: item.flow.version,
    attemptId: item.attempt.id,
    ...(requestId && {requestId}),
    ...(evidenceId && {evidenceId}),
    outcome,
    from: item.stageId,
    to,
    status: over ? 'done' : 'working',
    actor,
    ...(override && {override}),
    ...(reason && {reason}),
    at: now,
  };

  // Sent back once it was done: the last attempt is over already, and stays as it ended.
  const ended: FlowAttempt = {
    ...item.attempt,
    endedAt: item.attempt.endedAt ?? now,
  };

  const {request: _asked, problem: _was, ...rest} = item;
  const next = {...rest, revision: item.revision + 1, updatedAt: now};

  if (to === null)
    return {
      item: {...next, status: 'done', attempt: ended, actions: []},
      ended,
      decision,
    };

  const attempt: FlowAttempt = {
    id: clock.id(),
    stageId: to,
    number: attemptsAt(item, to, history) + 1,
    cause:
      outcome === 'send-back'
        ? 'sent-back'
        : outcome === 'more-evidence'
          ? 'more-evidence'
          : override
            ? 'moved'
            : 'entered',
    fromStageId: item.stageId,
    ...(reason && {reason}),
    startedAt: now,
  };

  if (over)
    return {
      item: {...next, stageId: to, status: 'done', attempt, actions: []},
      ended,
      decision,
    };

  return {
    item: {
      ...next,
      stageId: to,
      status: 'working',
      attempt,
      // Whatever the last attempt still had to do died with it.
      actions: [action(clock, 'stage-prompt', attempt.id)],
    },
    ended,
    decision,
  };
}

function attemptsAt(
  item: FlowItem,
  stageId: string,
  history: readonly FlowAttempt[],
): number {
  const ids = new Set(
    [...history, item.attempt]
      .filter(a => a.stageId === stageId)
      .map(a => a.id),
  );

  return ids.size;
}

function ask(
  item: FlowItem,
  kind: 'gate' | 'limit',
  choices: FlowChoice[],
  reason: string | undefined,
  clock: EngineClock,
): FlowChange {
  const now = clock.now();
  const {problem: _was, ...rest} = item;

  return {
    item: {
      ...rest,
      status: 'waiting',
      revision: item.revision + 1,
      request: {
        id: clock.id(),
        attemptId: item.attempt.id,
        stageId: item.stageId,
        kind,
        choices,
        ...(reason && {reason}),
        openedAt: now,
      },
      updatedAt: now,
    },
  };
}

export const choiceOf = ({
  outcome,
  to,
}: Pick<FlowTransition, 'outcome' | 'to'>): FlowChoice => ({
  id: `${outcome}:${to ?? 'done'}`,
  outcome,
  to,
});

export interface WorkerReport {
  /** The thread that made the call, from its session: never something the agent says about itself. */
  threadId: string;
  /** The attempt the thread's running turn belongs to. */
  attemptId: string | undefined;
  outcome: 'continue' | 'send-back';
  /** Where to; the next stage, or the one before, when left out. */
  toStageId?: string;
  reason?: string;
}

/**
 * The agent says how its attempt went. It names an outcome of its own attempt; the flow decides where that leads, and
 * whether a person has to agree first.
 */
export function reportOutcome(
  item: FlowItem,
  report: WorkerReport,
  policy: {
    history: readonly FlowAttempt[];
    /** Bots that review this stage now. */
    reviewers: number;
    /** The board as it is today gates this stage: a stricter rule applies to work in progress too. */
    gatedNow: boolean;
  },
  clock: EngineClock,
): FlowChange {
  mustBeOpen(item);
  if (report.threadId !== item.threadId)
    throw new FlowRefused(
      'not-allowed',
      'Only the thread doing this work can report on it. The user can move the card from the Board.',
    );

  const stage = flowStage(item);

  if (report.attemptId !== item.attempt.id)
    throw new FlowRefused(
      'stale',
      `This turn belongs to an earlier attempt: the card is now in ${stage.name}, attempt ${item.attempt.number}. End your turn; its instructions are on their way.`,
    );

  const wanted = stage.transitions.filter(t => t.outcome === report.outcome);
  const transition = report.toStageId
    ? wanted.find(t => t.to === report.toStageId)
    : wanted[0];

  if (!transition) {
    const open = wanted.map(t => (t.to ? flowStage(item, t.to).name : 'Done'));

    throw new FlowRefused(
      'not-allowed',
      open.length
        ? `From ${stage.name} this card can only ${report.outcome === 'continue' ? 'move on' : 'go back'} to ${open.join(' or ')}.`
        : `Thread is already on the first stage ("${stage.name}").`,
    );
  }

  if (report.outcome === 'continue') {
    if (item.request) return {item};

    const review = item.attempt.review;
    if (policy.reviewers > 0 && !review)
      throw new FlowRefused(
        'review-pending',
        `Stage bots have not checked in for "${stage.name}" yet. End your turn first so they can review your work before moving on.`,
      );

    if (review?.phase === 'waiting')
      throw new FlowRefused(
        'review-pending',
        `Stage bots are still checking in for "${stage.name}". Wait for them to finish before moving on.`,
      );

    if (transition.decidedBy === 'person' || policy.gatedNow)
      return ask(
        item,
        'gate',
        stage.transitions.map(choiceOf),
        undefined,
        clock,
      );
  } else {
    const target = flowStage(item, transition.to!);

    if (attemptsAt(item, target.id, policy.history) >= target.maxAttempts) {
      if (item.request?.kind === 'limit') return {item};

      return ask(
        item,
        'limit',
        [
          choiceOf(transition),
          ...stage.transitions
            .filter(t => t.outcome === 'continue')
            .map(choiceOf),
        ],
        report.reason,
        clock,
      );
    }
  }

  return leave(
    item,
    {
      transition,
      actor: {kind: 'worker', threadId: report.threadId},
      reason: report.reason,
    },
    policy.history,
    clock,
  );
}

interface PersonCommand {
  expectedRevision: number;
  reason?: string;
  commandId: string;
}

function mustBeCurrent(item: FlowItem, expected: number): void {
  if (item.revision !== expected)
    throw new FlowRefused(
      'stale',
      'This card changed since you looked at it. Check it again before you decide.',
    );
}

/** Puts what there is to decide on in front of the person: when the question is new, and again when the work changed. */
export function presentEvidence(
  item: FlowItem,
  evidence: FlowEvidence,
  clock: EngineClock,
): FlowChange {
  if (!item.request) return {item};

  return {
    item: {
      ...item,
      revision: item.revision + 1,
      request: {...item.request, evidenceId: evidence.id},
      updatedAt: clock.now(),
    },
    evidence,
  };
}

/** A person answers the item's open question. */
export function decideRequest(
  item: FlowItem,
  input: PersonCommand & {requestId: string; choiceId: string},
  history: readonly FlowAttempt[],
  clock: EngineClock,
): FlowChange {
  mustBeOpen(item);
  if (item.request?.id !== input.requestId)
    throw new FlowRefused(
      'stale',
      'That question was already answered, or the work has moved on.',
    );

  mustBeCurrent(item, input.expectedRevision);
  const choice = item.request.choices.find(c => c.id === input.choiceId);
  if (!choice)
    throw new FlowRefused('not-allowed', "That isn't one of the choices.");

  return leave(
    item,
    {
      transition: {...choice, decidedBy: 'person'},
      actor: {kind: 'person'},
      reason: input.reason,
      requestId: input.requestId,
      evidenceId: item.request.evidenceId,
      commandId: input.commandId,
    },
    history,
    clock,
  );
}

/** A person moves the card by hand, a finished one too. Any stage will do, and the record says it was an override. */
export function moveByHand(
  item: FlowItem,
  input: PersonCommand & {toStageId: string},
  history: readonly FlowAttempt[],
  clock: EngineClock,
): FlowChange {
  if (item.status === 'cancelled') mustBeOpen(item);
  mustBeCurrent(item, input.expectedRevision);
  const target = flowStage(item, input.toStageId);
  if (target.id === item.stageId)
    throw new FlowRefused(
      'invalid',
      `Thread is already in stage "${target.name}".`,
    );

  const order = item.flow.stages.map(s => s.id);
  const outcome: FlowOutcome =
    order.indexOf(target.id) < order.indexOf(item.stageId)
      ? 'send-back'
      : 'continue';

  return leave(
    item,
    {
      transition: {outcome, to: target.id, decidedBy: 'person'},
      actor: {kind: 'person'},
      reason: input.reason,
      commandId: input.commandId,
      override: true,
    },
    history,
    clock,
  );
}

export function cancelItem(item: FlowItem, clock: EngineClock): FlowChange {
  mustBeOpen(item);
  const now = clock.now();
  const ended: FlowAttempt = {...item.attempt, endedAt: now};
  const {request: _asked, problem: _was, ...rest} = item;

  return {
    item: {
      ...rest,
      status: 'cancelled',
      revision: item.revision + 1,
      attempt: ended,
      actions: [],
      updatedAt: now,
    },
    ended,
  };
}

/** Asks the stage's bots to look at the attempt once the agent's turn is over. */
export function requestReview(
  item: FlowItem,
  bots: readonly {id: string; name: string}[],
  clock: EngineClock,
): FlowChange {
  return withReview(
    item,
    {
      phase: 'waiting',
      reviewers: bots.map(b => ({
        botId: b.id,
        name: b.name,
        status: 'pending',
      })),
    },
    [
      ...item.actions,
      action(
        clock,
        'request-review',
        item.attempt.id,
        bots.map(b => b.id),
      ),
    ],
    clock,
  );
}

function withReview(
  item: FlowItem,
  review: FlowReview,
  actions: FlowAction[],
  clock: EngineClock,
): FlowChange {
  const failed = review.reviewers.filter(r => r.status === 'failed');
  const {problem: _was, ...rest} = item;

  return {
    item: {
      ...rest,
      revision: item.revision + 1,
      attempt: {...item.attempt, review},
      actions:
        review.phase === 'checked'
          ? [...actions, action(clock, 'check-in', item.attempt.id)]
          : actions,
      ...(failed.length > 0 && {
        problem: `${failed.map(r => r.name).join(' and ')} couldn't finish reviewing.`,
      }),
      updatedAt: clock.now(),
    },
  };
}

/**
 * A stage bot is done with the attempt. Only its answer on this attempt counts, one that failed leaves its review
 * open, and one that no longer reviews the stage is marked as such rather than as having agreed.
 */
export function checkInReviewer(
  item: FlowItem,
  answer: {botId: string; ok: boolean; feedback?: string},
  activeBotIds: ReadonlySet<string>,
  clock: EngineClock,
): FlowChange {
  const review = item.attempt.review;
  if (review?.phase !== 'waiting') return {item};
  if (!review.reviewers.some(r => r.botId === answer.botId)) return {item};

  const at = clock.now();
  const reviewers = review.reviewers.map((r): FlowReviewer => {
    if (r.botId === answer.botId)
      return {
        ...r,
        status: answer.ok ? 'checked' : 'failed',
        ...(answer.feedback && {feedback: answer.feedback}),
        at,
      };

    return r.status !== 'checked' && !activeBotIds.has(r.botId)
      ? {...r, status: 'removed', at}
      : r;
  });

  return withReview(item, settle(reviewers), item.actions, clock);
}

/** A review is over once every reviewer has checked the work or stopped reviewing. One that failed keeps it open. */
function settle(reviewers: FlowReviewer[]): FlowReview {
  const over = reviewers.every(
    r => r.status === 'checked' || r.status === 'removed',
  );

  return {phase: over ? 'checked' : 'waiting', reviewers};
}

/**
 * Brings a review that's stuck up to date: a bot that stopped reviewing the stage isn't waited for anymore, and with
 * `askFailed` the ones that failed are asked again.
 */
export function refreshReview(
  item: FlowItem,
  activeBotIds: ReadonlySet<string>,
  {askFailed}: {askFailed: boolean},
  clock: EngineClock,
): FlowChange {
  const review = item.attempt.review;
  if (review?.phase !== 'waiting') return {item};
  const again: string[] = [];

  const reviewers = review.reviewers.map((r): FlowReviewer => {
    if (r.status === 'checked' || r.status === 'removed') return r;
    if (!activeBotIds.has(r.botId))
      return {...r, status: 'removed', at: clock.now()};
    if (r.status !== 'failed' || !askFailed) return r;
    again.push(r.botId);

    return {botId: r.botId, name: r.name, status: 'pending'};
  });

  if (reviewers.every((r, i) => r === review.reviewers[i])) return {item};

  return withReview(
    item,
    settle(reviewers),
    [
      ...item.actions,
      ...(again.length
        ? [action(clock, 'request-review', item.attempt.id, again)]
        : []),
    ],
    clock,
  );
}

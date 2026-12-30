import type {TurnStatus} from '@n8n-werk/protocol';
import type {BoardStage} from '@n8n-werk/protocol/host-api/board';
import type {
  FlowAction,
  FlowActor,
  FlowAttempt,
  FlowCheckResult,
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
  FlowVerdict,
} from '@n8n-werk/protocol/host-api/flows';

/** Attempts at a stage agents may start by themselves before they have to ask. */
export const MAX_AGENT_ATTEMPTS = 5;

/** Goes an agent gets at making a stage's checks pass before it's up to a person. */
export const MAX_CHECK_ROUNDS = 5;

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
      ...(stage.tools && {tools: stage.tools}),
      ...(stage.checks?.length && {checks: stage.checks}),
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
  ask: Pick<FlowAction, 'botIds' | 'again'> = {},
): FlowAction => ({
  id: clock.id(),
  kind,
  attemptId,
  state: 'pending',
  tries: 0,
  ...ask,
});

export function startItem(
  input: Pick<
    FlowItem,
    | 'workspaceId'
    | 'threadId'
    | 'hostId'
    | 'title'
    | 'objective'
    | 'origin'
    | 'flow'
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

/** Why an attempt starts, for every way but on. */
const CAUSE: Record<Exclude<FlowOutcome, 'continue'>, FlowAttempt['cause']> = {
  'send-back': 'sent-back',
  'more-evidence': 'more-evidence',
  'go-on': 'handed-back',
};

interface Leave {
  transition: FlowTransition;
  actor: FlowActor;
  reason?: string;
  requestId?: string;
  evidenceId?: string;
  commandId?: string;
  override?: true;
  /** What the person said yes to, for the next attempt to act on. */
  approved?: string;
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
    approved,
  }: Leave,
  history: readonly FlowAttempt[],
  clock: EngineClock,
): FlowChange {
  const now = clock.now();
  const {to, outcome} = transition;
  const target = to === null ? undefined : flowStage(item, to);
  // A last stage with nothing to do is only a place to end up in, unless a person has to agree there.
  const over =
    !target ||
    (!target.prompt.trim() &&
      target.transitions.some(
        t =>
          t.outcome === 'continue' && t.to === null && t.decidedBy === 'worker',
      ));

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
  const {moving: _wanted, ...last} = item.attempt;
  const ended: FlowAttempt = {...last, endedAt: last.endedAt ?? now};

  // Wherever it goes, it's no longer in the user's hands.
  const {request: _asked, problem: _was, yours: _yours, ...rest} = item;
  const next = {...rest, revision: item.revision + 1, updatedAt: now};

  if (to === null)
    return {
      item: {...next, status: 'done', attempt: ended, actions: []},
      ended,
      decision,
    };

  // Another go at the same stage acts on the same OK, and on what came with it.
  const same = to === item.stageId ? item.attempt : undefined;
  const onward = outcome === 'continue' && actor.kind === 'person';
  const note = onward ? reason : same?.note;

  const attempt: FlowAttempt = {
    id: clock.id(),
    stageId: to,
    number: attemptsAt(item, to, history) + 1,
    cause:
      outcome === 'continue'
        ? override
          ? 'moved'
          : 'entered'
        : CAUSE[outcome],
    fromStageId: item.stageId,
    ...(reason && !onward && {reason}),
    ...((approved ?? same?.approved) && {approved: approved ?? same?.approved}),
    ...(note && {note}),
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
  const {moving: _wanted, ...attempt} = item.attempt;

  return {
    item: {
      ...rest,
      attempt,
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
  /** What a person would approve, in full. */
  handIn?: string;
}

interface MovePolicy {
  history: readonly FlowAttempt[];
  /** The board as it is today gates this stage: a stricter rule applies to work in progress too. */
  gatedNow: boolean;
}

/** Takes the work on from its stage as its agent asked, or asks a person first when they have to agree. */
function moveOn(
  item: FlowItem,
  transition: FlowTransition,
  reason: string | undefined,
  {history, gatedNow}: MovePolicy,
  clock: EngineClock,
): FlowChange {
  if (transition.decidedBy === 'person' || gatedNow)
    return ask(
      item,
      'gate',
      flowStage(item).transitions.map(choiceOf),
      undefined,
      clock,
    );

  return leave(
    item,
    {
      transition,
      actor: {kind: 'worker', threadId: item.threadId},
      reason,
    },
    history,
    clock,
  );
}

/** Makes the move the agent asked for before the stage's checks ran, now that they passed. */
export function finishMove(
  item: FlowItem,
  policy: MovePolicy,
  clock: EngineClock,
): FlowChange {
  const {moving} = item.attempt;
  if (item.status !== 'working' || !moving) return {item};
  const transition = flowStage(item).transitions.find(
    t => t.outcome === 'continue' && t.to === moving.to,
  );

  return transition
    ? moveOn(item, transition, moving.reason, policy, clock)
    : {item};
}

/**
 * The agent says how its attempt went. It names an outcome of its own attempt; the flow decides where that leads, and
 * whether a person has to agree first.
 */
export function reportOutcome(
  item: FlowItem,
  report: WorkerReport,
  policy: MovePolicy & {
    /** Bots that review this stage now. */
    reviewers: number;
    /** The stage has checks that haven't passed on the work as it is now. */
    checksDue: boolean;
  },
  clock: EngineClock,
): FlowChange {
  mustBeOpen(item);
  if (report.threadId !== item.threadId)
    throw new FlowRefused(
      'not-allowed',
      'Only the thread doing this work can report on it. The user can move the card from the Board.',
    );

  if (item.yours)
    throw new FlowRefused(
      'not-allowed',
      "The user is working on this themselves, so leave the card where it is. They hand it back when they're done.",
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
    const handIn = report.handIn?.trim();

    if (item.request) {
      if (item.request.kind !== 'gate' || !handIn) return {item};
      if (handIn === item.attempt.handIn) return {item};

      // It changed what it's asking for: the person decides on this, not on what was there before.
      return {
        item: {
          ...item,
          revision: item.revision + 1,
          attempt: {...item.attempt, handIn},
          updatedAt: clock.now(),
        },
      };
    }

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

    const gated = transition.decidedBy === 'person' || policy.gatedNow;
    if (gated && !handIn)
      throw new FlowRefused(
        'invalid',
        `Moving on from ${stage.name} needs the user's approval, and they see only what you hand in, not this conversation. Call move again with for_approval set to exactly what they would approve, in full: the whole email, message, post or plan, or for code what changed and how you checked it.`,
      );

    const ready = gated ? {...item, attempt: {...item.attempt, handIn}} : item;

    if (policy.checksDue)
      return {
        item: {
          ...ready,
          revision: item.revision + 1,
          attempt: {
            ...ready.attempt,
            moving: {
              to: transition.to,
              ...(report.reason && {reason: report.reason}),
            },
          },
          updatedAt: clock.now(),
        },
      };

    return moveOn(ready, transition, report.reason, policy, clock);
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
      ...(item.request.kind === 'gate' &&
        choice.outcome === 'continue' && {approved: item.attempt.handIn}),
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

/** The user takes the work over. A question that was open goes: they aren't deciding on it anymore, they're doing it. */
export function takeOver(item: FlowItem, clock: EngineClock): FlowChange {
  mustBeOpen(item);
  if (item.yours) return {item};
  const {request: _asked, problem: _was, ...rest} = item;

  return {
    item: {
      ...rest,
      status: 'working',
      yours: true,
      revision: item.revision + 1,
      attempt: {...item.attempt, yours: true},
      updatedAt: clock.now(),
    },
  };
}

/** The user hands the work back: for the agent to finish this stage, to go on to another one, or because it's done. */
export function handBack(
  item: FlowItem,
  input: PersonCommand & {toStageId: string | null},
  history: readonly FlowAttempt[],
  clock: EngineClock,
): FlowChange {
  mustBeOpen(item);
  if (!item.yours)
    throw new FlowRefused('stale', "You aren't working on this one anymore.");

  mustBeCurrent(item, input.expectedRevision);
  if (input.toStageId !== null && input.toStageId !== item.stageId)
    return moveByHand(
      item,
      {...input, toStageId: input.toStageId},
      history,
      clock,
    );

  return leave(
    item,
    {
      transition: {
        outcome: input.toStageId === null ? 'continue' : 'go-on',
        to: input.toStageId,
        decidedBy: 'person',
      },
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
      action(clock, 'request-review', item.attempt.id, {
        botIds: bots.map(b => b.id),
      }),
    ],
    clock,
  );
}

/** The agent's turn on the current attempt ended. The card's question, if there is one, stays what it was. */
export function turnEnded(
  item: FlowItem,
  ended: {status: TurnStatus; error?: string},
  clock: EngineClock,
): FlowChange {
  const {problem: _was, ...rest} = item;
  const failed = item.attempt.review?.reviewers.some(
    r => r.status === 'failed',
  );

  return {
    item: {
      ...(failed ? item : rest),
      attempt: {...item.attempt, lastTurn: {...ended, at: clock.now()}},
    },
  };
}

/** Tells an agent that stopped halfway to go on with the stage. */
export function nudge(item: FlowItem, clock: EngineClock): FlowChange {
  return {
    item: {
      ...item,
      revision: item.revision + 1,
      actions: [
        ...item.actions.filter(a => a.kind !== 'nudge'),
        action(clock, 'nudge', item.attempt.id),
      ],
      updatedAt: clock.now(),
    },
  };
}

/** Tells an agent that stopped without moving its card that nobody else will. Once: after that it's up to the user. */
export function remind(item: FlowItem, clock: EngineClock): FlowChange {
  return {
    item: {
      ...item,
      revision: item.revision + 1,
      attempt: {...item.attempt, reminded: true},
      actions: [...item.actions, action(clock, 'remind', item.attempt.id)],
      updatedAt: clock.now(),
    },
  };
}

const isChecking = (item: FlowItem): boolean =>
  item.actions.some(a => a.kind === 'run-checks');

/** Runs the stage's checks on what the attempt left. `afresh`: a person asked, so the agent gets its goes again. */
export function startChecks(
  item: FlowItem,
  {afresh = false}: {afresh?: boolean},
  clock: EngineClock,
): FlowChange {
  if (isChecking(item)) return {item};
  const {checks} = item.attempt;

  return {
    item: {
      ...item,
      revision: item.revision + 1,
      ...(afresh &&
        checks && {
          attempt: {...item.attempt, checks: {...checks, round: 0}},
        }),
      actions: [...item.actions, action(clock, 'run-checks', item.attempt.id)],
      updatedAt: clock.now(),
    },
  };
}

/** The checks have run. What failed goes to the agent, a few times; after that a person has to look. */
export function checksDone(
  item: FlowItem,
  ran: {
    actionId: string;
    files: string;
    turn: number;
    results: FlowCheckResult[];
  },
  clock: EngineClock,
): FlowChange {
  if (!item.actions.some(a => a.id === ran.actionId)) return {item};
  const before = item.attempt.checks;
  const state = ran.results.every(x => x.ok) ? 'passed' : 'failed';
  const round = (before?.state === 'failed' ? before.round : 0) + 1;
  const {actionId, ...outcome} = ran;
  const actions = item.actions.filter(a => a.id !== actionId);
  const {problem: _was, ...rest} = item;

  return {
    item: {
      ...rest,
      revision: item.revision + 1,
      attempt: {
        ...item.attempt,
        checks: {state, round, at: clock.now(), ...outcome},
      },
      actions:
        state === 'failed' && round < MAX_CHECK_ROUNDS
          ? [...actions, action(clock, 'checks-failed', item.attempt.id)]
          : actions,
      updatedAt: clock.now(),
    },
  };
}

/** The checks couldn't be run at all, which says nothing about the work: the card stops until someone tries again. */
export function checksBroke(
  item: FlowItem,
  actionId: string,
  problem: string,
  clock: EngineClock,
): FlowChange {
  if (!item.actions.some(a => a.id === actionId)) return {item};

  return {
    item: {
      ...item,
      revision: item.revision + 1,
      actions: item.actions.filter(a => a.id !== actionId),
      problem,
      updatedAt: clock.now(),
    },
  };
}

/** The commands that passed on these very files, in whichever step they ran. */
export const passedOn = (
  files: string,
  attempts: readonly FlowAttempt[],
): string[] => [
  ...new Set(
    attempts.flatMap(({checks}) =>
      checks?.state === 'passed' && checks.files === files
        ? checks.results.map(c => c.command)
        : [],
    ),
  ),
];

/** Why a stage's checks hold a card up, once its agent had all its goes at them. */
export function checksProblem({checks}: FlowAttempt): string | undefined {
  if (checks?.state !== 'failed' || checks.round < MAX_CHECK_ROUNDS)
    return undefined;
  const failing = checks.results.filter(x => !x.ok).map(x => x.command);

  return `Still failing after ${checks.round} tries: ${failing.join(', ')}.`;
}

/** Why a review is held up, in a sentence for the card. */
export function reviewProblem(
  reviewers: readonly FlowReviewer[],
): string | undefined {
  const failed = reviewers.filter(r => r.status === 'failed');
  if (failed.length === 0) return undefined;

  return failed
    .map(r =>
      r.problem
        ? `${r.name} has no answer: ${r.problem}`
        : `${r.name} couldn't finish reviewing.`,
    )
    .join(' ');
}

function withReview(
  item: FlowItem,
  review: FlowReview,
  actions: FlowAction[],
  clock: EngineClock,
): FlowChange {
  const problem = reviewProblem(review.reviewers);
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
      ...(problem && {problem}),
      updatedAt: clock.now(),
    },
  };
}

/** What a stage bot said about the attempt, by giving its verdict or by messaging the card's thread. */
export interface ReviewAnswer {
  verdict: FlowVerdict;
  feedback?: string;
}

/**
 * A stage bot gave its answer on the attempt, or its turn ended without one (`answer` left out, `problem` when it was
 * cut short). Silence is never a pass: a bot that says nothing is asked once more, and then its review has failed. One
 * that no longer reviews the stage is marked as such rather than as having agreed.
 */
export function checkInReviewer(
  item: FlowItem,
  {
    botId,
    answer,
    problem,
  }: {botId: string; answer?: ReviewAnswer; problem?: string},
  activeBotIds: ReadonlySet<string>,
  clock: EngineClock,
): FlowChange {
  const review = item.attempt.review;
  if (review?.phase !== 'waiting') return {item};
  const asked = review.reviewers.find(r => r.botId === botId);
  // Once it has answered, how its turn ends doesn't matter anymore.
  if (!asked || (!answer && asked.status !== 'pending')) return {item};

  const at = clock.now();
  const remind = !answer && !problem && !asked.reminded;

  const answered = (): FlowReviewer => {
    const {problem: _was, verdict: _said, feedback: _told, ...rest} = asked;
    if (remind) return {...rest, reminded: true};
    if (!answer || answer.verdict === 'unable')
      return {
        ...rest,
        status: 'failed',
        problem: answer
          ? (answer.feedback ?? "it couldn't look at the work.")
          : (problem ?? 'it ended without saying what it found.'),
        at,
      };

    return {
      ...rest,
      status: 'checked',
      verdict: answer.verdict,
      ...(answer.feedback && {feedback: answer.feedback}),
      at,
    };
  };

  const reviewers = review.reviewers.map((r): FlowReviewer => {
    if (r.botId === botId) return answered();

    return (r.status === 'pending' || r.status === 'failed') &&
      !activeBotIds.has(r.botId)
      ? {...r, status: 'removed', at}
      : r;
  });

  return withReview(
    item,
    settle(reviewers),
    remind
      ? [
          ...item.actions,
          action(clock, 'request-review', item.attempt.id, {
            botIds: [botId],
            again: true,
          }),
        ]
      : item.actions,
    clock,
  );
}

/**
 * A person goes on without the reviewers that have no answer, bar the ones still `atWork`. It's on record that they
 * never agreed.
 */
export function skipReviewers(
  item: FlowItem,
  expectedRevision: number,
  atWork: ReadonlySet<string>,
  clock: EngineClock,
): FlowChange {
  mustBeOpen(item);
  mustBeCurrent(item, expectedRevision);
  const review = item.attempt.review;
  if (review?.phase !== 'waiting')
    throw new FlowRefused('stale', 'This work has been reviewed already.');

  return withReview(
    item,
    settle(
      review.reviewers.map(r =>
        (r.status === 'pending' || r.status === 'failed') &&
        !atWork.has(r.botId)
          ? {...r, status: 'skipped', at: clock.now()}
          : r,
      ),
    ),
    item.actions,
    clock,
  );
}

/** A review is over once every reviewer has checked the work or stopped reviewing. One that failed keeps it open. */
function settle(reviewers: FlowReviewer[]): FlowReview {
  const over = reviewers.every(
    r => r.status !== 'pending' && r.status !== 'failed',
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
    if (r.status !== 'pending' && r.status !== 'failed') return r;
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
        ? [action(clock, 'request-review', item.attempt.id, {botIds: again})]
        : []),
    ],
    clock,
  );
}

/** What the user said on the way, with the stage they said it in, for those who judge the work by it. */
export const notesOf = ({
  item,
  decisions,
}: {
  item: Pick<FlowItem, 'flow'>;
  decisions: readonly FlowDecision[];
}): string[] =>
  decisions
    .filter(d => d.actor.kind === 'person' && d.reason)
    .slice(-10)
    .map(d => {
      const stage = item.flow.stages.find(s => s.id === d.from);

      return `At ${stage?.name ?? d.from}: ${d.reason}`;
    });

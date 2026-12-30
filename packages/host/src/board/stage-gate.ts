import {isSafe, type Middleware} from '@n8n-werk/core';
import type {MessageIntent, PendingAction, RuleScope} from '@n8n-werk/protocol';
import {
  type BoardStage,
  type StageTools,
  workspaceBoardStages,
} from '@n8n-werk/protocol/host-api/board';
import {BROWSER_APP, MAX_BOT_RULES} from '@n8n-werk/protocol/host-api/bots';

import type {AppContext} from '../app-context';
import {isOpen} from '../flows/engine';

type Gate = NonNullable<Parameters<NonNullable<Middleware['gate']>>[1]>;

/** The app's own tools (panes, mods): they change nothing outside it, so a stage has no say in them. */
const OWN_APP = 'werk';

type Step = Pick<BoardStage, 'id' | 'name' | 'tools' | 'rules'>;

type StageCtx = Pick<AppContext, 'store'> & {
  threads: Pick<AppContext['threads'], 'cachedEvents' | 'running'>;
  flows?: Pick<AppContext['flows'], 'itemOf'>;
};

/** The stages a thread's running turn was given work for. Usually one; more when it was steered from one to the next. */
function stagesOfTurn(ctx: StageCtx, threadId: string): string[] {
  if (!ctx.threads.running(threadId)) return [];
  const events = ctx.threads.cachedEvents(threadId);
  // Picking up a turn that was cut off carries on with its work.
  const from = events.findLastIndex(
    e => e.type === 'turn.started' && e.intent?.kind !== 'resume',
  );

  const stageOf = (intent: MessageIntent | undefined) =>
    intent?.kind === 'board' ? [intent.stageId] : [];

  return events
    .slice(Math.max(0, from))
    .flatMap(e =>
      e.type === 'turn.started' || e.type === 'turn.steered'
        ? stageOf(e.intent)
        : [],
    );
}

/** The stage a thread's card is in, until the card is done: what's said there after that is an ordinary conversation. */
function openStage(ctx: StageCtx, threadId: string): string | undefined {
  const board = ctx.store.thread(threadId)?.board;
  if (!board) return undefined;
  const item = ctx.flows?.itemOf(threadId);
  const open = item ? isOpen(item) : board.status !== 'done';

  return open ? (item?.stageId ?? board.stageId) : undefined;
}

/**
 * The stages whose limits hold for what a thread's agent does now: the one its card is in, and the one its turn was
 * started for. A card can move on while the turn runs, and an agent that was told to draft mustn't get to send because
 * of it. Settings are today's; a stage the board no longer has keeps the ones the work started with.
 */
function stagesInForce(ctx: StageCtx, threadId: string): Step[] {
  const thread = ctx.store.thread(threadId);
  if (!thread?.board) return [];
  const today = workspaceBoardStages(
    ctx.store.workspace(thread.workspaceId)?.board,
  );

  const item = ctx.flows?.itemOf(threadId);
  const current = openStage(ctx, threadId);
  const ids = new Set([
    ...(current ? [current] : []),
    ...stagesOfTurn(ctx, threadId),
  ]);

  return [...ids].flatMap(
    id =>
      today.find(s => s.id === id) ??
      item?.flow.stages.find(s => s.id === id) ??
      [],
  );
}

/** Whether a change to n8n Werk's own setup hands work to a thread or bot, which has none of the stage's limits. */
const handsWorkOn = (action: PendingAction): boolean =>
  action.kind === 'app' &&
  (action.proposal.domain === 'bot' ||
    (action.proposal.domain === 'thread' &&
      ['start', 'message'].includes(action.proposal.action ?? 'start')));

/** What a stage's limits make of a call, and why it's refused when it is. */
function limit(
  gate: Gate,
  {name, tools}: Step & {tools: StageTools},
  yours: boolean,
): Gate {
  const {action} = gate;

  // The user is at the wheel: what the stage doesn't allow is up to them, every single time.
  const refuse = (what: string): Gate =>
    yours
      ? {...gate, decision: 'ask', noRemember: true}
      : {
          ...gate,
          decision: 'deny',
          refusal: `${what} in ${name}. The user decides what each stage may use. Don't look for another way to do it: finish what you can here and say what is left for a later stage, or tell the user what you need.`,
        };

  if (action.kind === 'mcp' && action.server !== OWN_APP) {
    const {server, tool} = action;
    const app = server === BROWSER_APP ? 'the browser' : server;
    const may = Object.hasOwn(tools.apps, server)
      ? tools.apps[server]
      : undefined;

    if (!may) return refuse(`You can't use ${app}`);
    if (gate.readOnly) return gate;
    if (may.access === 'read')
      return refuse(`You can only read in ${app}, not use ${tool},`);
    if (may.only && !may.only.includes(tool))
      return refuse(`You can't use ${tool} in ${app}`);

    // Asked here means asked every time: an "Always allow" from elsewhere was about something else.
    return may.access === 'ask'
      ? {...gate, decision: 'ask', noRemember: true}
      : {...gate, decision: 'allow'};
  }

  // Up to the user every time, also under Full access: the work would go on without the limits.
  if (handsWorkOn(action)) return {...gate, decision: 'ask', noRemember: true};

  if (!tools.files) return gate;
  if (action.kind === 'write')
    return refuse('You can only read files, not change them,');
  if (action.kind !== 'exec') return gate;
  if (!isSafe(action.command))
    return refuse('You can only run commands that read');

  // Reading needs nothing outside the sandbox, so Full access and saved rules don't take it there.
  const {outsideSandbox: _outside, ...inside} = action;

  return {...gate, action: inside, sandboxed: true};
}

const STRICTNESS = {allow: 0, ask: 1, deny: 2} as const;

/**
 * A board stage's own limits, over everything else: the approval policy, Full access, and what was always allowed. An
 * approval step only means something if the step before it can't do what is up for approval.
 */
export function stageGate(ctx: StageCtx, threadId: string): Middleware {
  return {
    name: 'board-stage',
    gate(_call, gate) {
      if (!gate || gate.decision === 'deny') return gate;
      const yours = Boolean(ctx.flows?.itemOf(threadId)?.yours);

      const each = stagesInForce(ctx, threadId).map(s =>
        s.tools ? limit(gate, {...s, tools: s.tools}, yours) : gate,
      );

      if (each.length === 0) return gate;

      const strictest = each.reduce((worst, g) =>
        STRICTNESS[g.decision] > STRICTNESS[worst.decision] ? g : worst,
      );

      // One stage that keeps the command in the sandbox is enough.
      const inside = each.find(g => g.sandboxed);

      return inside && strictest.decision !== 'deny'
        ? {...strictest, action: inside.action, sandboxed: true}
        : strictest;
    },
  };
}

/**
 * Where "Always allow" goes for a thread on the board: it's about the stage the agent works for, so it doesn't let an
 * earlier one do the same. It ends with the card, like the stage's limits. Folders outside the workspace are the
 * workspace's, as everywhere.
 */
export function stageRules(ctx: StageCtx, threadId: string) {
  const {store} = ctx;
  if (!store.thread(threadId)?.board) return null;

  const stages = () => {
    const thread = store.thread(threadId);

    return (thread && store.workspace(thread.workspaceId)?.board?.stages) ?? [];
  };

  const current = () => {
    const id = stagesOfTurn(ctx, threadId).at(-1) ?? openStage(ctx, threadId);

    return stages().find(s => s.id === id);
  };

  return {
    rules: () => current()?.rules ?? [],
    /** Named when the user is asked, so the card says where the rule will hold, and it goes there. */
    scope: (action: PendingAction): RuleScope | undefined => {
      const stage = action.kind === 'external' ? undefined : current();

      return stage && {id: stage.id, name: stage.name};
    },
    /** Saves the rules with the stage they were offered for; false for ones that aren't a stage's to keep. */
    remember: (
      rules: NonNullable<BoardStage['rules']>,
      scope?: RuleScope,
    ): boolean => {
      if (!scope) return false;
      const thread = store.thread(threadId);
      const board = thread && store.workspace(thread.workspaceId)?.board;
      // The stage was removed since: there is nothing left to allow it for.
      if (!board?.stages.some(s => s.id === scope.id)) return true;
      const fresh = new Set(rules.map(x => JSON.stringify(x.match)));

      store.updateBoard(thread!.workspaceId, {
        ...board,
        stages: board.stages.map(s =>
          s.id === scope.id
            ? {
                ...s,
                rules: [
                  ...rules,
                  ...(s.rules ?? []).filter(
                    x => !fresh.has(JSON.stringify(x.match)),
                  ),
                ].slice(0, MAX_BOT_RULES),
              }
            : s,
        ),
      });

      return true;
    },
  };
}

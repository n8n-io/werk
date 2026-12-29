import type {MessageIntent} from '@n8n-werk/protocol';
import type {BoardStage, StageTools} from '@n8n-werk/protocol/host-api/board';
import {BROWSER_APP} from '@n8n-werk/protocol/host-api/bots';
import {
  type TriggerEvent,
  triggerMatches,
} from '@n8n-werk/protocol/host-api/triggers';

import type {AppContext} from '../app-context';

/** Finds a stage by id or case-insensitive name. */
export function resolveStage<S extends Pick<BoardStage, 'id' | 'name'>>(
  stages: readonly S[],
  query?: string,
): S {
  if (!query) return stages[0]!;
  const q = query.trim().toLowerCase();
  const exact = stages.find(
    s => s.id.toLowerCase() === q || s.name.toLowerCase() === q,
  );

  if (exact) return exact;
  throw new Error(
    `Unknown board stage "${query}". Stages are: ${stages.map(s => s.name).join(', ')}.`,
  );
}

type BoardMessageIntent = Extract<MessageIntent, {kind: 'board'}>;
type BoardStateSnapshot = NonNullable<BoardMessageIntent['boardState']>;

export function buildBoardStateSnapshot(
  ctx: AppContext,
  workspaceId: string,
  stages: readonly Pick<BoardStage, 'id' | 'name'>[],
  currentStageId: string,
  status: string,
): BoardStateSnapshot {
  return {
    currentStageId,
    status,
    stages: stages.map(s => ({
      id: s.id,
      name: s.name,
      bots: stageBotsFor(ctx, workspaceId, s.id).map(b => b.name),
    })),
  };
}

function formatBoardStateBlock(snapshot: BoardStateSnapshot): string {
  const currentStage = snapshot.stages.find(
    s => s.id === snapshot.currentStageId,
  );

  return [
    '[Board state]',
    `Current: ${currentStage?.name ?? snapshot.currentStageId} (${snapshot.status})`,
    'Stages:',
    ...snapshot.stages.map(s => {
      const marker = s.id === snapshot.currentStageId ? ' [current]' : '';
      const bots = s.bots.length > 0 ? s.bots.join(', ') : 'none';

      return `- ${s.name}${marker} (bots: ${bots})`;
    }),
    '[/Board state]',
  ].join('\n');
}

/** What an agent may use in a stage, told up front so it doesn't plan on something it will be refused. */
function describeTools({apps, files}: StageTools): string {
  const each = Object.entries(apps).map(([app, {access, only}]) => {
    const name = app === BROWSER_APP ? 'the browser' : app;
    if (access === 'read' || only?.length === 0) return `${name} (only read)`;
    const changes = only ? `read, and ${only.join(', ')}` : 'read and change';

    return `${name} (${changes}${access === 'ask' ? '; the user is asked before every change' : ''})`;
  });

  return [
    `In this stage you may use ${each.length ? `these apps: ${each.join('; ')}` : 'no connected apps and no browser'}. Anything else is refused.`,
    ...(files
      ? ['You may read files and run commands that only read, nothing else.']
      : []),
    'If the work needs more than that, say so instead of looking for a way around it.',
  ].join(' ');
}

/** The message that starts a stage: the user's task or how the card got here, the board, and the stage's prompt. */
export function stageTurnMessage(
  stage: Pick<BoardStage, 'name' | 'prompt'>,
  opts: {
    userPrompt?: string;
    sentBackFrom?: string;
    reason?: string;
    /** The person at the gate wants more to go on before they decide. */
    moreEvidence?: boolean;
    /** The user worked on this stage themselves, and hands it back for the agent to finish. */
    handedBack?: boolean;
    /** The stage before, when the user did it themselves. */
    byUser?: string;
    /** What the agent may use here; everything when left out. */
    tools?: StageTools;
    /** What the user approved at the stage before, word for word. */
    approved?: string;
    /** Moving on needs the user's OK, on what the agent hands in. */
    handsIn?: boolean;
    hasStageBots?: boolean;
    boardState?: BoardStateSnapshot;
  } = {},
): string | null {
  const parts: string[] = [];

  if (opts.userPrompt?.trim()) {
    parts.push(opts.userPrompt.trim());
  }

  if (opts.sentBackFrom) {
    parts.push(
      `[Board: sent back from ${opts.sentBackFrom} to ${stage.name}]${opts.reason ? `\nReason: ${opts.reason}` : ''}`,
    );
  } else if (opts.moreEvidence) {
    parts.push(
      `[Board: more evidence needed in ${stage.name}]\n${opts.reason ? `What's missing: ${opts.reason}` : 'The evidence so far was not enough to decide on.'}`,
    );
  } else if (opts.handedBack) {
    parts.push(
      `[Board: handed back in ${stage.name}]${opts.reason ? `\nReason: ${opts.reason}` : ''}\nThe user worked on this themselves and wants you to finish ${stage.name}. Look at what they changed in the files and said here before you go on. Keep what they did, and only do what is left.`,
    );
  } else if (!opts.userPrompt) {
    parts.push(`[Board: moved to ${stage.name}]`);
  }

  if (opts.byUser) {
    parts.push(
      `The user did ${opts.byUser} themselves.${opts.reason ? ` They say: ${opts.reason}` : ''} Go on from what they left, and don't undo it.`,
    );
  }

  if (opts.boardState) {
    parts.push(formatBoardStateBlock(opts.boardState));
  }

  if (opts.approved) {
    parts.push(
      `[Approved by the user]\n${opts.approved}\n[/Approved]\nThis is what the user said yes to, as it is. What you send, publish or merge must match it. If it has to change, send the card back so they can approve it again.`,
    );
  }

  if (stage.prompt.trim()) {
    parts.push(stage.prompt.trim());
  }

  if (opts.tools) {
    parts.push(describeTools(opts.tools));
  }

  if (opts.handsIn) {
    parts.push(
      `Moving on from ${stage.name} needs the user's approval, and they read what you hand in rather than this conversation. When you call werk_board move, put exactly what they would approve in for_approval, in full.`,
    );
  }

  if (opts.hasStageBots) {
    parts.push(
      `When you finish your work for ${stage.name}, end your turn without calling werk_board move yet so the stage bots can review it. After all stage bots check in, you will receive their feedback (if any) and can move to the next stage.`,
    );
  }

  const text = parts.join('\n\n').trim();

  return text || null;
}

interface AfterStage {
  /** The stage after this one; none on the last. */
  next?: Pick<BoardStage, 'name'>;
  /** Moving on needs the user's OK. */
  gated: boolean;
  /** The user approves what the agent hands in with its move, as on a tracked card. */
  handsIn?: boolean;
}

/** How the agent moves its card on from a stage, as the end of a sentence. */
const movingOn = (
  stage: Pick<BoardStage, 'name'>,
  {next, gated, handsIn}: AfterStage,
) =>
  gated
    ? `call werk_board (action: "move"${handsIn ? ', for_approval: exactly what the user would approve, in full' : ''}) to request approval to ${next ? `advance to ${next.name}` : `finish ${stage.name}`} and end your turn immediately`
    : next
      ? `call werk_board (action: "move") to advance to ${next.name} and end your turn immediately so the ${next.name} turn can start`
      : `call werk_board (action: "move") to mark ${stage.name} done`;

/** The message that hands a card back to its agent once every stage bot has checked in. */
export function checkInMessage(
  stage: Pick<BoardStage, 'name'>,
  opts: AfterStage & {
    boardState: BoardStateSnapshot;
    feedback: readonly {from: string; text: string}[];
    /** Reviewers that never said what they found: the user went on without them, or they left the stage. */
    unanswered?: readonly string[];
    /** Bots' messages already reached the thread by themselves. */
    feedbackAbove?: boolean;
  },
): string {
  const nextStep = movingOn(stage, opts);
  const parts = [
    `[Board: all stage bots have checked in for ${stage.name}]`,
    formatBoardStateBlock(opts.boardState),
    ...opts.feedback.map(f => `[Feedback from ${f.from}]\n${f.text.trim()}`),
    ...(opts.unanswered?.length
      ? [
          `${opts.unanswered.join(' and ')} did not review this work, and the card goes on without it. Don't say it was reviewed or approved by ${opts.unanswered.length === 1 ? 'it' : 'them'}.`,
        ]
      : []),
  ];

  if (opts.feedback.length > 0) {
    parts.push(
      `Stay within the scope of ${stage.name} while addressing relevant feedback (or skipping what is not), then ${nextStep}.`,
    );
  } else if (opts.feedbackAbove) {
    parts.push(
      `Review the bot feedback above, stay within the scope of ${stage.name} while addressing what is relevant (or skipping what is not), and then ${nextStep}.`,
    );
  } else if (opts.unanswered?.length) {
    parts.push(`${nextStep.charAt(0).toUpperCase() + nextStep.slice(1)}.`);
  } else {
    parts.push(
      `No stage bots raised any gaps for ${stage.name}. ${nextStep.charAt(0).toUpperCase() + nextStep.slice(1)}.`,
    );
  }

  return parts.join('\n\n');
}

/** The message that gets an agent going again when it stopped before the stage was finished. */
export function goOnMessage(
  stage: Pick<BoardStage, 'name'>,
  opts: AfterStage & {
    boardState: BoardStateSnapshot;
    /** Stage bots have yet to look at this attempt. */
    toReview: boolean;
  },
): string {
  return [
    `[Board: still in ${stage.name}]`,
    formatBoardStateBlock(opts.boardState),
    `Your last turn ended before ${stage.name} was finished, and the user wants you to go on. Look at what is already done first, so nothing is sent or created twice, and finish what is left. Then ${opts.toReview ? 'end your turn without calling werk_board move yet, so the stage bots can review it' : movingOn(stage, opts)}.`,
    'If only the user can settle something, ask them with ask_user instead of ending your turn.',
  ].join('\n\n');
}

/** How a stage bot gives its answer on a tracked card. A review only counts once it does. */
export const reviewAsk = (threadId: string, again: boolean): string =>
  [
    ...(again
      ? [
          'Your last turn about this card ended without your answer, so the card is still waiting for it.',
        ]
      : []),
    `Before you end this turn, call werk_board with action "review", thread_id "${threadId}" and your verdict: "pass" when you checked the work and it is good, "changes" with feedback saying what to fix, or "unable" with feedback saying why you could not check it. The card waits for this call, and the agent gets your feedback from it, so don't message the thread as well. Never answer "pass" for work you couldn't look at.`,
  ].join(' ');

/** Enabled bots configured to review completed work in a project's stage. */
export function stageBotsFor(
  ctx: AppContext,
  workspaceId: string,
  stageId: string,
): {id: string; name: string}[] {
  if (!ctx.bots) return [];

  const probe: TriggerEvent = {
    source: 'loop',
    type: 'board.stage.finished',
    at: 0,
    fields: {stage: stageId, workspace: workspaceId},
    summary: '',
    details: [],
  };

  return ctx.bots
    .all()
    .filter(bot =>
      (bot.triggers ?? []).some(
        t => t.enabled && triggerMatches(t.when, probe),
      ),
    )
    .map(b => ({id: b.id, name: b.name}));
}

export function queueStagePrompt(
  ctx: AppContext,
  threadId: string,
  text: string | null,
  intent?: MessageIntent,
  isNewThread = false,
): void {
  if (!text) return;
  const explicitSource = intent ? undefined : ('board' as const);
  const queuedId = ctx.queue.add(
    threadId,
    {
      text,
      attachments: [],
      ...(intent && {intent}),
      ...(explicitSource && {telemetrySource: explicitSource}),
      ...(isNewThread && {telemetryIsNewThread: true}),
    },
    {hold: ctx.threads.lastTurnStatus(threadId) === 'context-full'},
  );

  if (queuedId) {
    ctx.trackMessageSent?.(threadId, {
      delivery: 'queue',
      intent,
      explicitSource,
      isNewThread,
    });
  }
}

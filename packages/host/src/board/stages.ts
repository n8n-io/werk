import type {MessageIntent} from '@n8n-werk/protocol';
import type {BoardStage} from '@n8n-werk/protocol/host-api/board';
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

/** The message that starts a stage: the user's task or how the card got here, the board, and the stage's prompt. */
export function stageTurnMessage(
  stage: Pick<BoardStage, 'name' | 'prompt'>,
  opts: {
    userPrompt?: string;
    sentBackFrom?: string;
    reason?: string;
    /** The person at the gate wants more to go on before they decide. */
    moreEvidence?: boolean;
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
  } else if (!opts.userPrompt) {
    parts.push(`[Board: moved to ${stage.name}]`);
  }

  if (opts.boardState) {
    parts.push(formatBoardStateBlock(opts.boardState));
  }

  if (stage.prompt.trim()) {
    parts.push(stage.prompt.trim());
  }

  if (opts.hasStageBots) {
    parts.push(
      `When you finish your work for ${stage.name}, end your turn without calling werk_board move yet so the stage bots can review it. After all stage bots check in, you will receive their feedback (if any) and can move to the next stage.`,
    );
  }

  const text = parts.join('\n\n').trim();

  return text || null;
}

/** The message that hands a card back to its agent once every stage bot has checked in. */
export function checkInMessage(
  stage: Pick<BoardStage, 'name'>,
  opts: {
    /** The stage after this one; none on the last. */
    next?: Pick<BoardStage, 'name'>;
    /** Moving on needs the user's OK. */
    gated: boolean;
    boardState: BoardStateSnapshot;
    feedback: readonly {from: string; text: string}[];
    /** Bots' messages already reached the thread by themselves. */
    feedbackAbove?: boolean;
  },
): string {
  const nextStep = opts.next
    ? opts.gated
      ? `call werk_board (action: "move") to request approval to advance to ${opts.next.name} and end your turn immediately`
      : `call werk_board (action: "move") to advance to ${opts.next.name} and end your turn immediately so the ${opts.next.name} turn can start`
    : `call werk_board (action: "move") to mark ${stage.name} done`;

  const parts = [
    `[Board: all stage bots have checked in for ${stage.name}]`,
    formatBoardStateBlock(opts.boardState),
    ...opts.feedback.map(f => `[Feedback from ${f.from}]\n${f.text.trim()}`),
  ];

  if (opts.feedback.length > 0) {
    parts.push(
      `Stay within the scope of ${stage.name} while addressing relevant feedback (or skipping what is not), then ${nextStep}.`,
    );
  } else if (opts.feedbackAbove) {
    parts.push(
      `Review the bot feedback above, stay within the scope of ${stage.name} while addressing what is relevant (or skipping what is not), and then ${nextStep}.`,
    );
  } else {
    parts.push(
      `No stage bots raised any gaps for ${stage.name}. ${nextStep.charAt(0).toUpperCase() + nextStep.slice(1)}.`,
    );
  }

  return parts.join('\n\n');
}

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

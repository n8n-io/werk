import type {Item} from '../transcript/transcript-reducer';

type ApprovalItem = Extract<Item, {kind: 'approval'}>;

/** What the agent needs from the user right now, judged from the thread's transcript. */
export type AgentAsk =
  | {kind: 'question'; questions: ApprovalItem[]}
  | {kind: 'approval'; count: number; hasRelayed?: boolean}
  | {kind: 'done'; id: string};

/**
 * What a browser tab should put in front of the user: questions the agent is stopped on, other approvals it waits
 * for (answered in the chat), or that its turn finished. Null while it works or has nothing to report.
 */
export function agentAsk(
  items: readonly Item[],
  running: boolean,
): AgentAsk | null {
  const pending = items.filter(
    (i): i is ApprovalItem => i.kind === 'approval' && i.status === 'pending',
  );

  const questions = pending.filter(i => i.action.kind === 'question');
  if (questions.length > 0) return {kind: 'question', questions};
  if (pending.length > 0) return {kind: 'approval', count: pending.length};

  if (running) return null;
  // The latest turn: everything after the last non-steered message the user sent.
  const start = items.findLastIndex(i => i.kind === 'user' && !i.steered);
  const turnStart = start >= 0 ? items[start] : undefined;
  const turn = start < 0 ? [] : items.slice(start + 1);
  const end = turn.findLast(i => i.kind === 'turn-end');
  const doneId =
    turnStart?.kind === 'user' && turnStart.seq !== undefined
      ? String(turnStart.seq)
      : end?.id;

  return end && doneId && turn.some(usedBrowser)
    ? {kind: 'done', id: doneId}
    : null;
}

/**
 * Decides what (if anything) to show in a browser tab's AgentPanel.
 * When chat is already visible side-by-side in a split pane, returns null so we never duplicate
 * QuestionCards or show redundant "Open chat" banners. When chat is covered, also surfaces relayed
 * approvals waiting in a bot chat.
 */
export function resolveBrowserAsk(
  ask: AgentAsk | null,
  {
    chatCovered,
    relayedAskCount = 0,
    hiddenAskIds,
  }: {
    chatCovered: boolean;
    relayedAskCount?: number;
    hiddenAskIds?: ReadonlySet<string>;
  },
): AgentAsk | null {
  if (!chatCovered) return null;
  if (ask?.kind === 'question') return ask;

  if (ask?.kind === 'approval') {
    return relayedAskCount > 0
      ? {
          kind: 'approval',
          count: ask.count + relayedAskCount,
          hasRelayed: true,
        }
      : ask;
  }

  if (relayedAskCount > 0) {
    return {kind: 'approval', count: relayedAskCount, hasRelayed: true};
  }

  if (ask?.kind === 'done' && !hiddenAskIds?.has(ask.id)) return ask;

  return null;
}

/**
 * Counts relayed approvals/questions waiting in other threads or descendant bots without double-counting
 * descendant bots that are already represented by a direct `needs-you` bot request.
 */
export function countRelayedAsks(
  needsYouToIds: readonly string[],
  delegatedWaiting: readonly {kind: string; botId?: string}[] = [],
): number {
  const requestedBotIds = new Set(needsYouToIds);
  let delegated = 0;

  for (const source of delegatedWaiting) {
    if (
      source.kind !== 'descendant-bot' ||
      !source.botId ||
      !requestedBotIds.has(source.botId)
    ) {
      delegated += 1;
    }
  }

  return needsYouToIds.length + delegated;
}

/**
 * The current turn's id while the agent is working and has used the browser in this turn, or null otherwise.
 */
export function browsingTurnId(
  items: readonly Item[],
  running: boolean,
): string | null {
  if (!running) return null;
  const start = items.findLastIndex(i => i.kind === 'user' && !i.steered);
  if (start < 0 || !items.slice(start + 1).some(usedBrowser)) return null;
  const turnStart = items[start];
  if (!turnStart || turnStart.kind !== 'user') return null;

  return turnStart.seq !== undefined ? String(turnStart.seq) : turnStart.id;
}

/** A browser tool call, made directly or through call_tool from the deferred browser namespace. */
function usedBrowser(item: Item): boolean {
  if (item.kind !== 'tool') return false;
  if (item.tool.startsWith('browser_')) return true;
  const input = item.input as {namespace?: unknown} | null;

  return item.tool === 'call_tool' && input?.namespace === 'browser';
}

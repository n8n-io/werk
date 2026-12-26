import type {Item} from '../transcript/transcript-reducer';

type ApprovalItem = Extract<Item, {kind: 'approval'}>;

/** What the agent needs from the user right now, judged from the thread's transcript. */
export type AgentAsk =
  | {kind: 'question'; questions: ApprovalItem[]}
  | {kind: 'approval'; count: number}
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
  // The latest turn: everything after the last message the user sent.
  const start = items.findLastIndex(i => i.kind === 'user');
  const turn = start < 0 ? [] : items.slice(start + 1);
  const end = turn.findLast(i => i.kind === 'turn-end');

  return end && turn.some(usedBrowser) ? {kind: 'done', id: end.id} : null;
}

/**
 * The agent waits on the user's answer to an approval or a question, asked by cards in the chat. Nothing should sit
 * over the chat then, or it could hide the buttons that answer them.
 */
export function waitsOnUser(ask: AgentAsk | null): boolean {
  return ask?.kind === 'approval' || ask?.kind === 'question';
}

/**
 * The current turn's id while the agent is working and has used the browser in this turn, or null otherwise. Keying
 * transient peek UI state by this id resets it automatically on a new browsing turn without resetting other threads.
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

/** The agent is working and has used the browser in this turn, so the chat offers a way into its page. */
export function browsingNow(items: readonly Item[], running: boolean): boolean {
  return browsingTurnId(items, running) !== null;
}

/** Whether the floating browser peek should render over the bottom-right of the chat. */
export function showBrowserPeek(state: {
  hasPeek: boolean;
  chatCovered: boolean;
  peekInView: boolean;
  ask: AgentAsk | null;
  relayedAskWaiting?: boolean;
  showingProjectPage: boolean;
  hasProject: boolean;
  hasItems: boolean;
}): boolean {
  return (
    state.hasPeek &&
    !state.chatCovered &&
    !state.peekInView &&
    !waitsOnUser(state.ask) &&
    !state.relayedAskWaiting &&
    !state.showingProjectPage &&
    state.hasProject &&
    state.hasItems
  );
}

/** Whether this thread's peek was minimized during its current browsing turn. */
export function isPeekMinimized(
  minimizedByThread: ReadonlyMap<string, string>,
  threadId: string | null,
  browsingTurn: string | null,
): boolean {
  return Boolean(
    threadId &&
    browsingTurn &&
    minimizedByThread.get(threadId) === browsingTurn,
  );
}

/** Toggles minimized state for a thread's active browsing turn without affecting other threads. */
export function togglePeekMinimizedTurn(
  prev: ReadonlyMap<string, string>,
  threadId: string | null,
  browsingTurn: string | null,
): ReadonlyMap<string, string> {
  if (!threadId || !browsingTurn) return prev;
  const next = new Map(prev);
  if (next.get(threadId) === browsingTurn) next.delete(threadId);
  else next.set(threadId, browsingTurn);

  return next;
}

/** A browser tool call, made directly or through call_tool from the deferred browser namespace. */
function usedBrowser(item: Item): boolean {
  if (item.kind !== 'tool') return false;
  if (item.tool.startsWith('browser_')) return true;
  const input = item.input as {namespace?: unknown} | null;

  return item.tool === 'call_tool' && input?.namespace === 'browser';
}

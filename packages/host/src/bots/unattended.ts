import type {CoreEvent, MessageIntent} from '@n8n-werk/protocol';
import {answerSummary, runDigest} from '@n8n-werk/protocol/host-api/run-digest';

import type {DesktopShell} from '../env';
import {cardAsks} from './bot-handoff';
import type {StoredBot} from './bots';

/**
 * How long a card (an approval or a question) in a run nobody is watching, a bot's routine, waits for the user before
 * its call is skipped, so the bot can finish and say what needs the user rather than wait for ever.
 */
export const UNANSWERED_AFTER_MS = 30 * 60 * 1000;

/** `UNANSWERED_AFTER_MS`, or `LOOP_UNANSWERED_AFTER_MS` when set, e.g. a few seconds to try it out. */
export function unansweredAfterMs(
  env: Record<string, string | undefined> = process.env,
): number {
  const set = Number(
    env.WERK_UNANSWERED_AFTER_MS ?? env.LOOP_UNANSWERED_AFTER_MS,
  );

  return Number.isFinite(set) && set > 0 ? set : UNANSWERED_AFTER_MS;
}

/** Messages that carry on work something else started, rather than starting work of their own. */
const CARRIES_ON: ReadonlySet<MessageIntent['kind']> = new Set([
  'resume',
  'goal',
  'bot-reply',
  'task-reply',
]);

export interface RunSource {
  events(threadId: string): readonly CoreEvent[];
  bots(): readonly StoredBot[];
}

/**
 * Whether the work a conversation is doing was started by a bot's routine rather than by someone in the app: its
 * message was a routine's, or it carries on work one started (another bot's answer, a resumed turn), or another bot
 * handed it the work while doing a routine's. `intent` is the running turn's; without one, the user typed it.
 */
export function startedByRoutine(
  threadId: string,
  intent: MessageIntent | undefined,
  src: RunSource,
  seen = new Set<string>(),
): boolean {
  if (seen.has(threadId)) return false;
  seen.add(threadId);
  let start = intent;

  if (start && CARRIES_ON.has(start.kind)) {
    const events = src.events(threadId);
    start = undefined;

    for (let i = events.length - 1; i >= 0; i--) {
      const e = events[i];
      if (e?.type !== 'turn.started') continue;
      if (e.intent && CARRIES_ON.has(e.intent.kind)) continue;
      start = e.intent;
      break;
    }
  }

  // A trigger fires when something happens, not when someone is watching: as unattended as a routine.
  if (start?.kind === 'routine' || start?.kind === 'trigger') return true;
  if (start?.kind !== 'bot' && start?.kind !== 'task') return false;
  const fromId = start.fromId;
  const sender = src.bots().find(b => b.id === fromId);

  // What the sender is doing now: the latest work in its conversation.
  return sender
    ? startedByRoutine(sender.threadId, {kind: 'resume'}, src, seen)
    : false;
}

export interface BotNoticeDeps extends RunSource {
  /** Whether the user is looking at the conversation: it's open, nothing covers it, and the window is focused. */
  watching(threadId: string): boolean;
  /** Requests the bot handed others, still open, so a turn that ends on one isn't the routine's end. */
  waitingOnOthers(bot: StoredBot): boolean | Promise<boolean>;
  notify?: DesktopShell['notify'];
}

/**
 * Tells the user, with a notification, what a bot needs or did while they weren't looking: a card waiting on their OK,
 * and a routine's run ending. Clicking one opens the bot's conversation.
 */
export class BotNotices {
  constructor(private readonly deps: BotNoticeDeps) {}

  private botOf(threadId: string): StoredBot | undefined {
    return this.deps.bots().find(b => b.threadId === threadId);
  }

  onThreadEvent(threadId: string, event: CoreEvent): void {
    if (event.type !== 'approval.request' || !this.deps.notify) return;
    const bot = this.botOf(threadId);
    if (!bot || bot.muted || this.deps.watching(threadId)) return;
    this.deps.notify({
      title:
        event.action.kind === 'question'
          ? `${bot.name} has a question`
          : `${bot.name} needs your OK`,
      body: sentence(cardAsks(event.action)),
      threadId,
    });
  }

  /** A turn ended: when it ended a routine's run and the user wasn't looking, say how it went. */
  async onTurnFinished(threadId: string): Promise<void> {
    if (!this.deps.notify) return;
    const bot = this.botOf(threadId);
    if (!bot || bot.muted || this.deps.watching(threadId)) return;
    const events = this.deps.events(threadId);
    const turn = events.slice(
      events.findLastIndex(e => e.type === 'turn.started'),
    );

    const started = turn[0];
    if (started?.type !== 'turn.started') return;
    if (!startedByRoutine(threadId, started.intent, this.deps)) return;
    // It handed work to another bot and will carry on with the answer: the run isn't over yet.
    if (await this.deps.waitingOnOthers(bot)) return;
    const skipped = skippedIn(turn);
    const answer = answerSummary(runDigest(events).answer, 160);

    this.deps.notify({
      title: skipped.length
        ? `${bot.name} finished, but skipped something`
        : `${bot.name} finished`,
      body: skipped.length
        ? `Nobody answered: ${skipped.join('; ')}.`
        : (answer ?? 'Its routine is done.'),
      threadId,
    });
  }
}

/** What each card of a turn that expired unanswered asked. */
function skippedIn(turn: readonly CoreEvent[]): string[] {
  const expired = new Set(
    turn.flatMap(e =>
      e.type === 'approval.resolved' && e.expired ? [e.requestId] : [],
    ),
  );

  return turn.flatMap(e =>
    e.type === 'approval.request' && expired.has(e.requestId)
      ? [cardAsks(e.action).replace(/\?$/, '')]
      : [],
  );
}

/** A card's few words as a line of their own: "Run `ls`". */
function sentence(text: string): string {
  const line = text.replace(/\?$/, '');

  return line.charAt(0).toUpperCase() + line.slice(1);
}

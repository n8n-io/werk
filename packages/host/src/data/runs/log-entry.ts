import type {
  AskedQuestion,
  Checkpoint,
  OpenTurn,
  TurnOptions,
} from '@n8n-werk/core';
import {applyCheckpoint, lastCalls} from '@n8n-werk/core/history';
import type {CoreEvent, Usage} from '@n8n-werk/protocol';

import {normalizeCallId} from '../../stores/workspace/event-compaction';
import type {ThreadData} from '../../stores/workspace/types';
import {isStaleJournal, type JournalEntry} from '../../threads/thread-recovery';

/**
 * What an entry of a thread's log says:
 * - `seed`: the thread as it was before it had a log is what the log goes on from.
 * - `message`, `answer`, `stop`: something a person sent, taken from the inbox.
 * - `reply`, `tool_result`: a finished step of the agent.
 * - `question`: the agent asked about a call that hasn't run.
 * - `summary`, `rewind`: a change to the conversation itself.
 * - `notice`: something to see that isn't part of the conversation, such as a background command ending.
 * - `end`: the turn is over.
 */
export type EntryKind =
  | 'seed'
  | 'message'
  | 'reply'
  | 'tool_result'
  | 'question'
  | 'answer'
  | 'stop'
  | 'summary'
  | 'rewind'
  | 'notice'
  | 'end';

export interface LogEntry {
  kind: EntryKind;
  /** The inbox item this entry took in; one id is only ever taken in once. */
  messageId?: string;
  /** How the conversation the model sees moved on. */
  checkpoint?: Checkpoint;
  /** What people see of it. */
  events?: CoreEvent[];
  /** What the message's turn runs with, for whoever goes on with it. */
  options?: TurnOptions;
  /** For a rewind, or a turn that was taken back: the last event that still counts. */
  toSeq?: number;
}

export interface FoldedThread extends ThreadData {
  /** The turn the log stops in the middle of. */
  open?: OpenTurn;
  /** What that turn runs with. */
  options?: TurnOptions;
  /** Set when a log entry's checkpoint could not follow on from the history so folding stopped before it. */
  incomplete?: boolean;
}

/** The conversation: what the tables search and sync read hold, and the log's entries since, in order. */
export function foldThread(
  saved: ThreadData,
  entries: readonly LogEntry[],
): FoldedThread {
  const history = [...saved.history];
  let events = [...saved.events];
  let pending: Checkpoint['pending'] = [];
  const asked = new Set<string>();
  let options: TurnOptions | undefined;
  let incomplete = false;

  for (const entry of entries) {
    // A checkpoint that doesn't follow on can't be applied, nor anything after it; keep what came before.
    if (
      entry.checkpoint &&
      (!Number.isInteger(entry.checkpoint.at) ||
        entry.checkpoint.at < 0 ||
        entry.checkpoint.at > history.length)
    ) {
      incomplete = true;
      break;
    }

    const {toSeq} = entry;
    if (entry.options) options = entry.options;
    else if (entry.kind === 'end') options = undefined;
    if (toSeq !== undefined) events = events.filter(e => e.seq <= toSeq);

    if (entry.checkpoint) {
      applyCheckpoint(history, entry.checkpoint);
      pending = entry.checkpoint.pending;
    }

    const last = events.at(-1)?.seq ?? -1;

    for (const e of entry.events ?? []) {
      if (e.seq <= last) continue;
      events.push(e);
      if (entry.kind === 'question' && e.type === 'approval.request')
        asked.add(e.requestId);
    }
  }

  const open = openTurn({history, events}, pending, asked);

  return {
    history,
    events,
    ...(open && {open, ...(options && {options})}),
    ...(incomplete && {incomplete: true}),
  };
}

/**
 * Whether `saved` already holds every event carried by `entries` (for example, after a crash between
 * writing the folded thread file and updating the run state).
 */
export function alreadyFolded(
  saved: ThreadData,
  entries: readonly LogEntry[],
): boolean {
  const seqs = entries.flatMap(e => (e.events ?? []).map(x => x.seq));
  if (seqs.length === 0) return false;
  const lastSaved = saved.events.at(-1)?.seq ?? -1;

  return seqs.every(s => s <= lastSaved);
}

/** Thrown when a durable fold encounters a checkpoint that cannot follow on from the saved history. */
export class MissingCheckpointError extends Error {
  constructor() {
    super("A checkpoint is missing; the history can't be rebuilt.");
    this.name = 'MissingCheckpointError';
  }
}

/**
 * Folds `entries` onto `saved` for a durable write. Allows an incomplete replay only when `saved`
 * already holds every event in `entries` (crash recovery after the thread file was written);
 * otherwise throws `MissingCheckpointError` so the caller refuses to advance the run or discard unapplied log entries.
 */
export function foldForSave(
  saved: ThreadData,
  entries: readonly LogEntry[],
): FoldedThread {
  const folded = foldThread(saved, entries);
  if (!folded.incomplete) return folded;
  if (alreadyFolded(saved, entries)) return saved;

  throw new MissingCheckpointError();
}

function openTurn(
  {history, events}: ThreadData,
  pending: Checkpoint['pending'],
  questions: ReadonlySet<string>,
): OpenTurn | undefined {
  const at = events.findLastIndex(e => e.type === 'turn.started');
  const start = events[at];
  if (start?.type !== 'turn.started') return undefined;
  const turn = events.slice(at);
  if (turn.some(e => e.type === 'turn.finished')) return undefined;
  const {calls, answered} = lastCalls(history);
  // Events show a very long call id shortened; the conversation has it whole.
  const current = new Map(
    calls.flatMap(({toolCallId: id}) => [
      [id, id],
      [normalizeCallId(id), id],
    ]),
  );

  const usage: Usage = {inputTokens: 0, outputTokens: 0};
  const started: string[] = [];
  let asked: AskedQuestion[] = [];
  const lost = new Set<string>();
  let steps = 0;

  for (const e of turn) {
    if (e.type === 'context.updated') steps++;
    const step =
      e.type === 'context.updated' || e.type === 'agent.step'
        ? e.step
        : undefined;

    if (step) {
      usage.inputTokens += step.inputTokens;
      usage.outputTokens += step.outputTokens;
    }

    if (e.type === 'tool.started') {
      const callId = current.get(e.callId);
      if (callId) started.push(callId);
    }

    if (e.type === 'approval.request') {
      const callId = e.callId && current.get(e.callId);
      // A refused call asks no more: one that did had its earlier question replaced, not refused. A folder it needs is a
      // question of its own, which it asks again wherever the folder isn't open yet.
      if (e.action.kind !== 'external')
        asked = asked.filter(
          a =>
            a.callId !== callId ||
            a.action.kind === 'external' ||
            a.resolved?.approved !== false,
        );

      if (callId && questions.has(e.requestId))
        asked.push({
          requestId: e.requestId,
          callId,
          action: e.action,
          ...(e.scope && {scope: e.scope}),
        });
      else lost.add(e.requestId);
    }

    if (e.type === 'approval.resolved') {
      lost.delete(e.requestId);
      const question = asked.find(a => a.requestId === e.requestId);
      if (question)
        question.resolved = {
          approved: e.approved,
          ...(e.action && {action: e.action}),
        };
    }
  }

  return {
    startedAt: start.at ?? Date.now(),
    ...(start.intent && {intent: start.intent}),
    usage,
    steps,
    pending: pending.filter(p => !answered.has(p.toolCallId)),
    started,
    asked,
    ...(lost.size > 0 && {lost: [...lost]}),
  };
}

/** What the log starts with in a thread from before logs: a mark, and the steps of a turn that was cut off. */
export function seedEntries(
  saved: ThreadData,
  journal: readonly JournalEntry[],
): {entries: LogEntry[]; open: boolean} {
  const entries: LogEntry[] = [{kind: 'seed'}];
  let open = false;
  // The app stopped between saving the whole turn and removing its journal.
  if (isStaleJournal(saved.events, journal)) return {entries, open};

  for (const {checkpoint, events} of journal) {
    const next: LogEntry[] = [...entries, {kind: 'reply', checkpoint, events}];
    const folded = foldThread(saved, next);
    // A step that doesn't follow on, nor anything after it, can't be kept.
    if (folded.incomplete) break;
    open = folded.open !== undefined;
    entries.push(next.at(-1)!);
  }

  return {entries, open};
}

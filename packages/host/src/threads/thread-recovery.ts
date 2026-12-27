import type {Checkpoint} from '@n8n-werk/core';
import {
  applyCheckpoint,
  closeUnansweredCalls,
  lastCalls,
} from '@n8n-werk/core/history';
import type {CoreEvent, Usage} from '@n8n-werk/protocol';

import type {ThreadData} from '../stores/workspace-store';
import {normalizeCallId} from '../stores/workspace/event-compaction';

/**
 * One line of a thread's journal: how its conversation moved on (a session checkpoint) and the events since the line
 * before. A running turn is saved this way, a step at a time, and folded into the thread's file when it finishes.
 */
export interface JournalEntry {
  checkpoint?: Checkpoint;
  events: CoreEvent[];
  /** The process that wrote it, so another running copy of the app doesn't take over a turn that's still going. */
  pid?: number;
  /** The run's step this is, for storage that can't save the two together. */
  step?: {seq: number; owner: string; took?: string[]};
}

/** Whether a journal's events are already folded into a saved, finished turn (e.g. the app stopped before removing it). */
export function isStaleJournal(
  savedEvents: readonly CoreEvent[],
  journal: readonly JournalEntry[],
): boolean {
  if (journal.length === 0) return false;
  const lastStart = savedEvents.findLastIndex(e => e.type === 'turn.started');
  const lastFinish = savedEvents.findLastIndex(e => e.type === 'turn.finished');
  if (lastFinish < 0 || lastStart > lastFinish) return false;
  const lastSaved = savedEvents.at(-1)?.seq ?? -1;
  const journalSeqs = journal.flatMap(e => e.events.map(x => x.seq));

  return journalSeqs.every(s => s <= lastSaved);
}

/**
 * The thread as its last saved step left it: its saved file with the journal of the turn that was running replayed on
 * top. Calls cut off mid-run are answered so the model knows (a call still waiting for approval never ran; any other may
 * or may not have taken effect), and the turn is marked interrupted. `recovered` says whether the journal added anything.
 */
export function recoverThread(
  saved: ThreadData,
  journal: readonly JournalEntry[],
): ThreadData & {recovered: boolean} {
  const lastSaved = saved.events.at(-1)?.seq ?? -1;

  if (journal.length === 0 || isStaleJournal(saved.events, journal)) {
    return {
      history: saved.history,
      events: closeInterruptedTurn(saved.events),
      recovered: false,
    };
  }

  const history = structuredClone(saved.history);
  const events = [...saved.events];
  let last = lastSaved;
  let pending: Checkpoint['pending'] = [];

  for (const entry of journal) {
    if (entry.checkpoint) {
      // A checkpoint that doesn't follow on can't be applied, nor anything after it; keep what came before.
      if (entry.checkpoint.at > history.length) break;
      applyCheckpoint(history, entry.checkpoint);
      pending = entry.checkpoint.pending;
    }

    for (const e of entry.events) {
      if (e.seq <= last) continue;
      events.push(e);
      last = e.seq;
    }
  }

  return {...closeTurn({history, events}, pending), recovered: true};
}

/** Ends the turn a thread stopped in the middle of, for reading it or because nobody will go on with it. */
export function closeTurn(
  data: ThreadData,
  pending: Checkpoint['pending'],
): ThreadData {
  const history = [...data.history];
  // Results that came in for the reply being worked through are kept; the model needn't redo those calls.
  const {answered} = lastCalls(history);
  const kept = pending.filter(p => !answered.has(p.toolCallId));
  if (kept.length) history.push({role: 'tool', content: kept});
  const awaiting = awaitingApproval(data.events);
  closeUnansweredCalls(history, c =>
    awaiting.has(c.toolCallId) || awaiting.has(normalizeCallId(c.toolCallId))
      ? 'not-run'
      : 'interrupted',
  );

  return {history, events: closeInterruptedTurn(data.events)};
}

/** A turn that was running when the app quit or crashed never finished; mark it interrupted, with what it used. */
function closeInterruptedTurn(events: CoreEvent[]): CoreEvent[] {
  const lastStart = events.findLastIndex(e => e.type === 'turn.started');
  const lastFinish = events.findLastIndex(e => e.type === 'turn.finished');
  if (lastStart <= lastFinish) return events;
  const usage: Usage = {inputTokens: 0, outputTokens: 0};

  for (const e of events.slice(lastStart)) {
    const step =
      e.type === 'context.updated' || e.type === 'agent.step'
        ? e.step
        : undefined;

    if (!step) continue;
    usage.inputTokens += step.inputTokens;
    usage.outputTokens += step.outputTokens;
  }

  const last = events.at(-1)!;

  // No duration: events don't say when the app stopped.
  return [
    ...events,
    {
      type: 'turn.finished',
      sessionId: last.sessionId,
      seq: last.seq + 1,
      status: 'interrupted',
      usage,
    },
  ];
}

/**
 * Calls whose approval was asked and never answered, with no prior approved step or output: they can't have run.
 * A multi-step call (e.g. `run_script`) that already had an earlier approval granted or emitted output before
 * asking again has already executed part of its work, so a crash leaves it `interrupted` rather than `not-run`.
 */
function awaitingApproval(events: readonly CoreEvent[]): Set<string> {
  const resolved = new Set<string>();
  const approvedCalls = new Set<string>();
  const requestCallId = new Map<string, string>();
  const producedOutput = new Set<string>();

  for (const e of events) {
    if (e.type === 'approval.request' && e.callId) {
      requestCallId.set(e.requestId, e.callId);
    } else if (e.type === 'approval.resolved') {
      resolved.add(e.requestId);

      if (e.approved) {
        const callId = requestCallId.get(e.requestId);
        if (callId) approvedCalls.add(callId);
      }
    } else if (e.type === 'tool.output' && e.callId) {
      producedOutput.add(e.callId);
    }
  }

  return new Set(
    events.flatMap(e =>
      e.type === 'approval.request' &&
      e.callId &&
      !resolved.has(e.requestId) &&
      !approvedCalls.has(e.callId) &&
      !producedOutput.has(e.callId)
        ? [e.callId]
        : [],
    ),
  );
}

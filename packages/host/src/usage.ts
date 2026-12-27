import type {CoreEvent, StepUsage} from '@n8n-werk/protocol';

import type {ThreadMeta} from './stores/workspace-store';

/** A local calendar day as YYYY-MM-DD. */
export function dayKey(ms: number): string {
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, '0');

  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** A thread's model calls on one day, read from its log: how usage was known before the ledger recorded each call. */
export interface LoggedUsage {
  day: string;
  /** When the first of the calls' turns started, or the best guess at it. */
  at: number;
  threadId: string;
  workspaceId: string;
  usage: StepUsage;
  calls: number;
  /** Observational memory's calls, which may run on a model other than the thread's. */
  memory?: boolean;
  /** The model memory's calls ran on, when the log says. */
  model?: string;
  /** Some turns had no recorded start time, so their calls are dated from the thread. */
  approximate: boolean;
}

/**
 * A thread's model calls summed per day, each dated by the turn it belongs to, for importing into the usage ledger.
 * Turns from before start times were recorded take the last known time, starting from the thread's creation;
 * the thread's last turn is the one its `updatedAt` marks.
 * A fork's copied turns are left out, as the thread they came from already counts them.
 */
export function threadUsage(
  meta: Pick<
    ThreadMeta,
    'id' | 'workspaceId' | 'createdAt' | 'updatedAt' | 'inheritedTurns'
  >,
  events: readonly CoreEvent[],
): LoggedUsage[] {
  const lastStart = events.findLastIndex(e => e.type === 'turn.started');
  const byDay = new Map<string, LoggedUsage>();
  let when = meta.createdAt;
  let approximate = false;
  let turn = -1;
  events.forEach((e, i) => {
    if (e.type === 'turn.started') {
      turn++;
      approximate = e.at === undefined;
      when = e.at ?? (i === lastStart ? meta.updatedAt : when);

      return;
    }

    // Subagents' model calls are the thread's too, and so are observational memory's.
    const memory = e.type === 'memory.updated';
    if (
      (e.type !== 'context.updated' && e.type !== 'agent.step' && !memory) ||
      !e.step
    )
      return;
    if (turn < (meta.inheritedTurns ?? 0)) return;
    const day = dayKey(when);
    const model = memory ? e.model : undefined;
    const key = memory ? `${day} memory ${model ?? ''}` : day;
    let entry = byDay.get(key);

    if (!entry) {
      entry = {
        day,
        at: when,
        threadId: meta.id,
        workspaceId: meta.workspaceId,
        usage: emptyUsage(),
        calls: 0,
        approximate: false,
        ...(memory && {memory: true}),
        ...(model && {model}),
      };

      byDay.set(key, entry);
    }

    addUsage(entry.usage, e.step);
    entry.calls++;
    entry.approximate ||= approximate;
  });

  return [...byDay.values()];
}

export function emptyUsage(): StepUsage {
  return {
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
  };
}

function finite(n: number | undefined): number {
  return typeof n === 'number' && Number.isFinite(n) ? n : 0;
}

export function addUsage(into: StepUsage, u: StepUsage): void {
  into.inputTokens += finite(u.inputTokens);
  into.outputTokens += finite(u.outputTokens);
  into.cacheReadTokens += finite(u.cacheReadTokens);
  into.cacheWriteTokens += finite(u.cacheWriteTokens);
  const reasoning = finite(into.reasoningTokens) + finite(u.reasoningTokens);
  if (reasoning) into.reasoningTokens = reasoning;
}

import type {MemoryLearned} from '@n8n-werk/protocol';

/**
 * Which turn each learned entry belongs to, by the turn's key. What the agent saved itself was saved during a turn,
 * so it goes with the first turn to finish after it; what was noticed in the background came from the turn that had
 * just finished. Turns still running, or saved before finish times were recorded, get none until one finishes.
 */
export function learnedByTurn(
  learned: readonly MemoryLearned[],
  turns: readonly {key: string; at?: number}[],
): Map<string, MemoryLearned[]> {
  const finished = turns.filter(
    (t): t is {key: string; at: number} => t.at !== undefined,
  );

  const out = new Map<string, MemoryLearned[]>();
  if (!finished.length) return out;

  for (const l of learned) {
    const owner = l.background
      ? (finished.findLast(t => t.at <= l.at) ?? finished[0]!)
      : (finished.find(t => t.at >= l.at) ?? finished.at(-1)!);

    out.set(owner.key, [...(out.get(owner.key) ?? []), l]);
  }

  return out;
}

import type {
  MemoryChange,
  MemoryEntry,
  MemoryWriteContext,
  MemorySourceTurn,
} from '@n8n-loop/protocol';

/** Check the revision that the user saw. Preserve the source on bookkeeping changes. */
export function reviseMemory(
  before: MemoryEntry,
  change: Exclude<MemoryChange, {kind: 'add'}>,
  source: string,
  {origin, confirmed, version}: MemoryWriteContext,
): MemoryEntry | null {
  if (version !== undefined && before.version !== version)
    throw new Error('The memory changed. Read it again before you edit it.');

  if (before.pinned && !confirmed) {
    // A source check may record its time. It cannot change a pinned claim or its status.
    if (
      change.kind !== 'update' ||
      change.status ||
      !change.fields.checkedAt ||
      !Object.keys(change.fields).every(
        key => key === 'checkedAt' || key === 'evidence',
      )
    )
      throw new Error('Only the user can change a pinned memory.');
  }

  if (change.kind === 'remove') return null;

  const {fields} = change;
  const content =
    fields.text !== undefined ||
    fields.details !== undefined ||
    fields.artifact !== undefined;

  return {
    ...before,
    ...fields,
    evidence: content ? fields.evidence : before.evidence,
    ...(content && {origin, source, confirmed}),
    topic: fields.topic ?? before.topic,
    status: change.status ?? before.status,
    updatedAt: Date.now(),
    version: before.version + 1,
  };
}

/** Send only the location of a correction. Never copy the withdrawn claim into the index. */
export class MemoryUpdates {
  private readonly listeners = new Set<
    (threads: readonly MemorySourceTurn[]) => void
  >();
  private readonly revised: MemorySourceTurn[] = [];

  watch = (
    listener: (threads: readonly MemorySourceTurn[]) => void,
  ): (() => void) => {
    this.listeners.add(listener);

    return () => this.listeners.delete(listener);
  };

  record(before: MemoryEntry | null, after: MemoryEntry | null): void {
    if (!before?.source.startsWith('thread:')) return;
    if (
      !after ||
      before.text !== after.text ||
      before.details !== after.details ||
      before.artifact !== after.artifact
    )
      this.revised.push({
        threadId: before.source.slice('thread:'.length),
        turn: before.evidence?.turn,
      });
  }

  notify(): void {
    const threads = this.revised.splice(0);

    for (const listener of this.listeners) {
      try {
        listener(threads);
      } catch (err) {
        console.error('Memory listener failed:', err);
      }
    }
  }
}

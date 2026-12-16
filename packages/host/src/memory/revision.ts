import type {
  MemoryChange,
  MemoryEntry,
  MemoryWriteContext,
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
  if (before.pinned && !confirmed)
    throw new Error('Only the user can change a pinned memory.');
  if (change.kind === 'remove') return null;

  const {fields} = change;
  const content =
    fields.text !== undefined ||
    fields.details ||
    fields.artifact ||
    fields.when;

  return {
    ...before,
    ...fields,
    ...(content && {origin, source, confirmed, evidence: fields.evidence}),
    topic: fields.topic ?? before.topic,
    status: change.status ?? before.status,
    updatedAt: Date.now(),
    version: before.version + 1,
  };
}

/** Send only thread IDs to the host. Never copy the withdrawn claim into the index. */
export class MemoryUpdates {
  private readonly listeners = new Set<(threads: readonly string[]) => void>();
  private readonly revised = new Set<string>();

  watch = (listener: (threads: readonly string[]) => void): (() => void) => {
    this.listeners.add(listener);

    return () => this.listeners.delete(listener);
  };

  record(before: MemoryEntry | null, after: MemoryEntry | null): void {
    if (!before?.source.startsWith('thread:')) return;
    if (
      !after ||
      before.text !== after.text ||
      before.status !== after.status ||
      before.details !== after.details ||
      before.artifact !== after.artifact ||
      before.when !== after.when
    )
      this.revised.add(before.source.slice('thread:'.length));
  }

  notify(): void {
    const threads = [...this.revised];
    this.revised.clear();

    for (const listener of this.listeners) {
      try {
        listener(threads);
      } catch (err) {
        console.error('Memory listener failed:', err);
      }
    }
  }
}

import type {Checkout} from '@n8n-werk/protocol/host-api/inputs';
import type {FileDiff} from '@n8n-werk/protocol/host-api/types';

/** How many diff tabs' diffs are kept across every thread, and how much of their text. */
const MAX_TAB_DIFFS = 40;
const MAX_TAB_DIFF_BYTES = 16 * 1024 * 1024;

/** Which diff tab a diff belongs to: the same tab (path and stage) in another thread or checkout is another tab. */
export function tabDiffKey(at: Checkout, tabId: string): string {
  const place =
    typeof at === 'string' ? at : `${at.workspaceId}:${at.worktreeId}`;

  return `${place}\n${tabId}`;
}

export interface TabDiffCache {
  get(key: string): FileDiff | undefined;
  /** Keeps the tab's diff, or with null forgets it. A diff bigger than the whole budget isn't kept. */
  set(key: string, diff: FileDiff | null): void;
}

const textBytes = (d: FileDiff) => (d.original.length + d.modified.length) * 2;

/**
 * Diff tabs' last loaded diffs, the least recently used dropped first, by count and by the bytes of their text. A tab
 * mounted again (its thread shown again after another project) shows its diff at once while it reads it again,
 * instead of an empty pane until git answers.
 */
export function tabDiffCache(
  maxDiffs = MAX_TAB_DIFFS,
  maxBytes = MAX_TAB_DIFF_BYTES,
): TabDiffCache {
  const entries = new Map<string, {diff: FileDiff; bytes: number}>();
  let bytes = 0;

  const remove = (key: string) => {
    const hit = entries.get(key);
    if (!hit) return;
    entries.delete(key);
    bytes -= hit.bytes;
  };

  return {
    get(key: string): FileDiff | undefined {
      const hit = entries.get(key);
      if (!hit) return undefined;
      entries.delete(key);
      entries.set(key, hit);

      return hit.diff;
    },

    set(key: string, diff: FileDiff | null): void {
      remove(key);
      if (!diff) return;
      const size = textBytes(diff);
      if (size > maxBytes) return;
      entries.set(key, {diff, bytes: size});
      bytes += size;

      for (const oldest of entries.keys()) {
        if (entries.size <= maxDiffs && bytes <= maxBytes) break;
        remove(oldest);
      }
    },
  };
}

export const tabDiffs = tabDiffCache();

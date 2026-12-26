import {useCallback, useSyncExternalStore} from 'react';

import {viewState} from '../../lib/view-state';

/**
 * Worktrees the user hid from each project's sidebar, kept in the host's view state so every window and device sees
 * the same list. Hidden worktrees stay on disk and keep their threads; they can be restored anytime from Manage
 * worktrees.
 */

const KEY = 'hiddenWorktrees';

const listeners = new Set<() => void>();
const emit = () => listeners.forEach(l => l());

const subscribe = (l: () => void) => {
  listeners.add(l);

  return () => {
    listeners.delete(l);
  };
};

const EMPTY_SET: ReadonlySet<string> = new Set();

let cache: Record<string, ReadonlySet<string>> | null = null;

function parseStore(value: unknown): Record<string, ReadonlySet<string>> {
  if (typeof value !== 'object' || value === null || Array.isArray(value))
    return {};

  const out: Record<string, ReadonlySet<string>> = {};

  for (const [projectId, raw] of Object.entries(
    value as Record<string, unknown>,
  )) {
    if (!projectId || !Array.isArray(raw)) continue;
    const ids = new Set<string>();

    for (const item of raw) {
      if (typeof item === 'string' && item.length > 0) ids.add(item);
    }

    if (ids.size > 0) out[projectId] = ids;
  }

  return out;
}

function readAll(): Record<string, ReadonlySet<string>> {
  if (cache) return cache;
  cache = parseStore(viewState.get(KEY));

  return cache;
}

function persist(next: Record<string, ReadonlySet<string>>): void {
  cache = next;
  const serialized: Record<string, string[]> = {};

  for (const [projectId, ids] of Object.entries(next)) {
    if (ids.size > 0) serialized[projectId] = [...ids];
  }

  viewState.set(
    KEY,
    Object.keys(serialized).length > 0 ? serialized : undefined,
  );

  emit();
}

viewState.subscribe(KEY, () => {
  cache = null;
  emit();
});

export function getHiddenWorktrees(projectId: string): ReadonlySet<string> {
  return readAll()[projectId] ?? EMPTY_SET;
}

export function hideWorktrees(
  projectId: string,
  ids: readonly string[],
): string[] {
  if (!ids.length) return [];
  const all = readAll();
  const prev = all[projectId] ?? EMPTY_SET;
  const added: string[] = [];

  for (const id of ids) {
    if (id && !prev.has(id) && !added.includes(id)) added.push(id);
  }

  if (!added.length) return [];
  const nextSet = new Set(prev);
  for (const id of added) nextSet.add(id);
  persist({...all, [projectId]: nextSet});

  return added;
}

export function unhideWorktrees(
  projectId: string,
  ids: readonly string[],
): string[] {
  if (!ids.length) return [];
  const all = readAll();
  const prev = all[projectId];
  if (!prev || prev.size === 0) return [];
  const removed: string[] = [];

  for (const id of ids) {
    if (prev.has(id) && !removed.includes(id)) removed.push(id);
  }

  if (!removed.length) return [];
  const nextSet = new Set(prev);
  for (const id of removed) nextSet.delete(id);
  const {[projectId]: _, ...rest} = all;
  persist(nextSet.size > 0 ? {...rest, [projectId]: nextSet} : rest);

  return removed;
}

export function useHiddenWorktrees(projectId: string): {
  hiddenIds: ReadonlySet<string>;
  hide: (ids: readonly string[]) => string[];
  unhide: (ids: readonly string[]) => string[];
} {
  const hiddenIds = useSyncExternalStore(subscribe, () =>
    getHiddenWorktrees(projectId),
  );

  const hide = useCallback(
    (ids: readonly string[]) => hideWorktrees(projectId, ids),
    [projectId],
  );

  const unhide = useCallback(
    (ids: readonly string[]) => unhideWorktrees(projectId, ids),
    [projectId],
  );

  return {hiddenIds, hide, unhide};
}

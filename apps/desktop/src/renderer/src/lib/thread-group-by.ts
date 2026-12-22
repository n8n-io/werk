import {useSyncExternalStore} from 'react';

/** How a project's Threads list is grouped: by worktree/place (or flat threads on non-git), by issue status, or by PR status. */
export type ThreadGroupBy = 'place' | 'status' | 'pr';

/**
 * The grouping mode actually used for a workspace/placement:
 * - Non-git workspaces only offer Threads ('place', default) and Issue status ('status', when connected);
 *   PR status ('pr') falls back to 'place'.
 * - Issue status falls back to 'place' when no issue tracker is connected.
 */
export function effectiveThreadGroupBy(
  value: ThreadGroupBy,
  {isGit, issuesConnected}: {isGit: boolean; issuesConnected: boolean},
): ThreadGroupBy {
  if (value === 'pr') return isGit ? 'pr' : 'place';
  if (value === 'status') return issuesConnected ? 'status' : 'place';

  return 'place';
}

const STORAGE_KEY = 'rokura:thread-group-by';
const listeners = new Set<() => void>();
let fallback: ThreadGroupBy = 'place';

function read(): ThreadGroupBy {
  try {
    const v = localStorage.getItem(STORAGE_KEY);

    return v === 'status' || v === 'pr' ? v : 'place';
  } catch {
    return fallback;
  }
}

export function setThreadGroupBy(value: ThreadGroupBy): void {
  fallback = value;

  try {
    localStorage.setItem(STORAGE_KEY, value);
  } catch {
    // Keep the choice for this session when storage is unavailable.
  }

  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);

  // Another window changing it.
  const onStorage = (event: StorageEvent) => {
    if (event.key === STORAGE_KEY || !event.key) listener();
  };

  window.addEventListener('storage', onStorage);

  return () => {
    listeners.delete(listener);
    window.removeEventListener('storage', onStorage);
  };
}

/** The user's choice, the same in every project and window. */
export function useThreadGroupBy(): ThreadGroupBy {
  return useSyncExternalStore(subscribe, read);
}

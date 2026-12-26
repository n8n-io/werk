import {useSyncExternalStore} from 'react';

import {viewState} from './view-state';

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

/** Each workspace's grouping choice, kept in the host's view state so every window and device stays in sync. */
const VIEW_STATE_KEY = 'threadGroupBy';

/** Global choice saved by earlier builds; used as the fallback for workspaces without their own choice yet. */
const LEGACY_STORAGE_KEY = 'rokura:thread-group-by';

const UNSET = Symbol('unset');

function isThreadGroupBy(value: unknown): value is ThreadGroupBy {
  return value === 'place' || value === 'status' || value === 'pr';
}

function parseStore(value: unknown): Record<string, ThreadGroupBy> {
  if (typeof value !== 'object' || value === null || Array.isArray(value))
    return {};

  const out: Record<string, ThreadGroupBy> = {};

  for (const [projectId, raw] of Object.entries(
    value as Record<string, unknown>,
  )) {
    if (projectId && isThreadGroupBy(raw)) out[projectId] = raw;
  }

  return out;
}

let cachedRaw: unknown = UNSET;
let cache: Record<string, ThreadGroupBy> = {};

function readAll(): Record<string, ThreadGroupBy> {
  const raw = viewState.get(VIEW_STATE_KEY);
  if (raw === cachedRaw) return cache;
  cachedRaw = raw;
  cache = parseStore(raw);

  return cache;
}

function readLegacy(): ThreadGroupBy {
  try {
    const v = globalThis.localStorage?.getItem(LEGACY_STORAGE_KEY);

    return v === 'status' || v === 'pr' ? v : 'place';
  } catch {
    return 'place';
  }
}

// Listeners per workspace, so changing one workspace doesn't re-render others.
const listeners = new Map<string, Set<() => void>>();
const subscribers = new Map<string, (l: () => void) => () => void>();

function emit(projectId: string) {
  listeners.get(projectId)?.forEach(l => l());
}

/** A stable subscribe function per workspace, as useSyncExternalStore resubscribes when it changes. */
function subscribeTo(projectId: string) {
  let subscribe = subscribers.get(projectId);

  if (!subscribe) {
    subscribe = (l: () => void) => {
      let set = listeners.get(projectId);
      if (!set) listeners.set(projectId, (set = new Set()));
      set.add(l);

      return () => {
        set.delete(l);

        if (set.size === 0) {
          listeners.delete(projectId);
          subscribers.delete(projectId);
        }
      };
    };

    subscribers.set(projectId, subscribe);
  }

  return subscribe;
}

// Another window or device changed a workspace's grouping: re-read and notify active subscribers.
viewState.subscribe(VIEW_STATE_KEY, () => {
  cachedRaw = UNSET;
  for (const id of listeners.keys()) emit(id);
});

export function getThreadGroupBy(projectId: string): ThreadGroupBy {
  if (!projectId) return 'place';

  return readAll()[projectId] ?? readLegacy();
}

export function setThreadGroupBy(
  projectId: string,
  value: ThreadGroupBy,
): void {
  if (!projectId) return;
  const all = readAll();
  if (all[projectId] === value) return;
  const next = {...all, [projectId]: value};
  cachedRaw = next;
  cache = next;
  viewState.set(VIEW_STATE_KEY, next);
  emit(projectId);
}

/** The user's grouping choice for a workspace, synced across windows and devices. */
export function useThreadGroupBy(projectId: string): ThreadGroupBy {
  return useSyncExternalStore(subscribeTo(projectId), () =>
    getThreadGroupBy(projectId),
  );
}

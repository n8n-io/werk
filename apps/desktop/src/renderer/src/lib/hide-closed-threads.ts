import {useSyncExternalStore} from 'react';

import {viewState} from './view-state';

/**
 * The workspaces whose project folders move closed worktrees to one shared Closed section instead of listing them
 * inline, kept in the host's view state so every window and device stays in sync.
 */
const VIEW_STATE_KEY = 'hideClosedThreads';

function read(): string[] {
  const value = viewState.get(VIEW_STATE_KEY);

  return Array.isArray(value)
    ? value.filter((id): id is string => typeof id === 'string')
    : [];
}

const listeners = new Set<() => void>();

function emit() {
  listeners.forEach(l => l());
}

function subscribe(listener: () => void) {
  listeners.add(listener);

  return () => {
    listeners.delete(listener);
  };
}

// Another window or device changed it.
viewState.subscribe(VIEW_STATE_KEY, emit);

export const hidesClosedThreads = (workspaceId: string): boolean =>
  read().includes(workspaceId);

export function setHideClosedThreads(workspaceId: string, hide: boolean): void {
  if (!workspaceId || hidesClosedThreads(workspaceId) === hide) return;
  const others = read().filter(id => id !== workspaceId);
  viewState.set(VIEW_STATE_KEY, hide ? [...others, workspaceId] : others);
  emit();
}

export function useHideClosedThreads(workspaceId: string): boolean {
  return useSyncExternalStore(subscribe, () => hidesClosedThreads(workspaceId));
}

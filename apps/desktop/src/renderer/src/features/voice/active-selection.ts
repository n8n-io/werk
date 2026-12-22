import {useSyncExternalStore} from 'react';

export interface ActiveEditorSelection {
  path: string;
  startLine: number;
  endLine: number;
  text: string;
  diff?: boolean;
  updatedAt: number;
}

let current: ActiveEditorSelection | null = null;
const listeners = new Set<() => void>();

export function getActiveEditorSelection(): ActiveEditorSelection | null {
  return current;
}

export function setActiveEditorSelection(
  next: Omit<ActiveEditorSelection, 'updatedAt'> | null,
): void {
  if (!next || !next.text.trim()) {
    if (current === null) return;
    current = null;
  } else {
    const clipped =
      next.text.length > 600 ? `${next.text.slice(0, 600)}...` : next.text;

    if (
      current &&
      current.path === next.path &&
      current.startLine === next.startLine &&
      current.endLine === next.endLine &&
      current.text === clipped &&
      current.diff === next.diff
    ) {
      return;
    }

    current = {
      ...next,
      text: clipped,
      updatedAt: Date.now(),
    };
  }

  for (const listener of listeners) listener();
}

export function subscribeActiveEditorSelection(
  listener: () => void,
): () => void {
  listeners.add(listener);

  return () => {
    listeners.delete(listener);
  };
}

export function useActiveEditorSelection(): ActiveEditorSelection | null {
  return useSyncExternalStore(
    subscribeActiveEditorSelection,
    getActiveEditorSelection,
  );
}

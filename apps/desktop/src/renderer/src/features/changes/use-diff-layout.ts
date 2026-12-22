import {useCallback, useSyncExternalStore} from 'react';

import {readMigratedStorage} from '../../app/use-stored-state';

export type DiffLayout = 'inline' | 'split';

const KEY = 'n8n-werk:diff-layout';
const listeners = new Set<() => void>();

function read(): DiffLayout {
  try {
    return readMigratedStorage(KEY) === 'split' ? 'split' : 'inline';
  } catch {
    return 'inline';
  }
}

function write(next: DiffLayout): void {
  try {
    if (next === 'inline') localStorage.removeItem(KEY);
    else localStorage.setItem(KEY, next);
  } catch {
    // Ignore storage errors (e.g. private/restricted contexts).
  }

  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);

  const onStorage = (e: StorageEvent) => {
    if (e.key === KEY || e.key === null) listener();
  };

  window.addEventListener('storage', onStorage);

  return () => {
    listeners.delete(listener);
    window.removeEventListener('storage', onStorage);
  };
}

/** Shared inline vs side-by-side diff preference, synced across Changes and file diff tabs. */
export function useDiffLayout(): [DiffLayout, (next: DiffLayout) => void] {
  const layout = useSyncExternalStore<DiffLayout>(
    subscribe,
    read,
    () => 'inline',
  );

  const setLayout = useCallback((next: DiffLayout) => write(next), []);

  return [layout, setLayout];
}

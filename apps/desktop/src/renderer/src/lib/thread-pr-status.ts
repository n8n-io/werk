import {useSyncExternalStore} from 'react';

const STORAGE_KEY = 'rokura:thread-pr-status';
const listeners = new Set<() => void>();
// Keep the preference for this session if storage is unavailable.
let fallback: boolean | undefined;

function getThreadPrStatus(): boolean {
  if (fallback !== undefined) return fallback;

  try {
    return localStorage.getItem(STORAGE_KEY) === '1';
  } catch {
    return false;
  }
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);

  const onStorage = (event: StorageEvent) => {
    if (event.key === STORAGE_KEY || event.key === null) {
      fallback = undefined;
      listener();
    }
  };

  window.addEventListener('storage', onStorage);

  return () => {
    listeners.delete(listener);
    window.removeEventListener('storage', onStorage);
  };
}

export function setThreadPrStatus(value: boolean): void {
  try {
    localStorage.setItem(STORAGE_KEY, value ? '1' : '0');
    fallback = undefined;
  } catch {
    fallback = value;
  }

  for (const listener of listeners) listener();
}

export function useThreadPrStatus(): boolean {
  return useSyncExternalStore(subscribe, getThreadPrStatus);
}

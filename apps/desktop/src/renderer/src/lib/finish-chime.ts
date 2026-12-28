import {useSyncExternalStore} from 'react';

const STORAGE_KEY = 'rokura:finish-chime';
const DEFAULT_FINISH_CHIME = true;
const listeners = new Set<() => void>();
// Holds the choice for the session when localStorage is unavailable.
let fallback = DEFAULT_FINISH_CHIME;

function read(): string | null {
  try {
    return localStorage.getItem(STORAGE_KEY);
  } catch {
    return fallback ? '1' : '0';
  }
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);

  const onStorage = (event: StorageEvent) => {
    // A cleared storage fires with a null key.
    if (event.key === STORAGE_KEY || !event.key) listener();
  };

  window.addEventListener('storage', onStorage);

  return () => {
    listeners.delete(listener);
    window.removeEventListener('storage', onStorage);
  };
}

export function getFinishChime(): boolean {
  const value = read();

  if (value === '1') return true;
  if (value === '0') return false;

  return DEFAULT_FINISH_CHIME;
}

export function setFinishChime(value: boolean): void {
  fallback = value;

  try {
    localStorage.setItem(STORAGE_KEY, value ? '1' : '0');
  } catch {
    return;
  } finally {
    for (const listener of listeners) listener();
  }
}

export function useFinishChime(): boolean {
  return useSyncExternalStore(subscribe, getFinishChime);
}

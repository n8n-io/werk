import {useSyncExternalStore} from 'react';

/** Whether voice keeps what was said and done on this computer, to find out later why a request went wrong. Off by default. */
const STORAGE_KEY = 'rokura:voice-recordings';
const listeners = new Set<() => void>();
// Holds the choice for the session when localStorage is unavailable.
let fallback = false;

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

export function getVoiceRecordings(): boolean {
  try {
    return localStorage.getItem(STORAGE_KEY) === '1';
  } catch {
    return fallback;
  }
}

export function setVoiceRecordings(value: boolean): void {
  fallback = value;

  try {
    localStorage.setItem(STORAGE_KEY, value ? '1' : '0');
  } catch {
    // Keep the choice for this session when storage is unavailable.
  }

  for (const listener of listeners) listener();
}

export function useVoiceRecordings(): boolean {
  return useSyncExternalStore(subscribe, getVoiceRecordings);
}

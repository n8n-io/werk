import {useSyncExternalStore} from 'react';

const STORAGE_KEY = 'rokura:finish-chime';
const DEFAULT_FINISH_CHIME = true;
const listeners = new Set<() => void>();
// Holds the session choice when localStorage is unavailable or a write fails (e.g. quota exceeded).
let sessionOverride: boolean | null = null;

function read(): string | null {
  try {
    return localStorage.getItem(STORAGE_KEY);
  } catch {
    return null;
  }
}

export function subscribeFinishChime(listener: () => void): () => void {
  listeners.add(listener);

  const onStorage = (event: StorageEvent) => {
    // A cleared storage fires with a null key.
    if (event.key === STORAGE_KEY || !event.key) {
      sessionOverride = null;
      listener();
    }
  };

  window.addEventListener('storage', onStorage);

  return () => {
    listeners.delete(listener);
    window.removeEventListener('storage', onStorage);
  };
}

export function getFinishChime(): boolean {
  if (sessionOverride !== null) return sessionOverride;

  const value = read();

  if (value === '1') return true;
  if (value === '0') return false;

  return DEFAULT_FINISH_CHIME;
}

export function setFinishChime(value: boolean): void {
  try {
    localStorage.setItem(STORAGE_KEY, value ? '1' : '0');
    sessionOverride = null;
  } catch {
    sessionOverride = value;
  } finally {
    for (const listener of listeners) listener();
  }
}

export function useFinishChime(): boolean {
  return useSyncExternalStore(subscribeFinishChime, getFinishChime);
}

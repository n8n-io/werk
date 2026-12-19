import {useSyncExternalStore} from 'react';

const STORAGE_KEY = 'rokura:rail-bots';
const DEFAULT_RAIL_BOTS = false;
const listeners = new Set<() => void>();
// Holds the choice for the session when localStorage is unavailable.
let fallback = DEFAULT_RAIL_BOTS;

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

export function getRailBots(): boolean {
  const value = read();

  if (value === '1') return true;
  if (value === '0') return false;

  return DEFAULT_RAIL_BOTS;
}

export function setRailBots(value: boolean): void {
  fallback = value;

  try {
    localStorage.setItem(STORAGE_KEY, value ? '1' : '0');
  } catch {
    return;
  } finally {
    for (const listener of listeners) listener();
  }
}

export function useRailBots(): boolean {
  return useSyncExternalStore(subscribe, getRailBots);
}

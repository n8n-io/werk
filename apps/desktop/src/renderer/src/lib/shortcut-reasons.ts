import {useSyncExternalStore} from 'react';

/** Whether a shortcut that can't do anything now shows why. Vim keys always do. Off by default. */
const STORAGE_KEY = 'rokura:shortcut-reasons';
const listeners = new Set<() => void>();
// The choice for this session when it couldn't be stored; what's stored is older then.
let unsaved: boolean | null = null;

function subscribe(listener: () => void): () => void {
  listeners.add(listener);

  // Another window changing it; a cleared storage fires with a null key.
  const onStorage = (event: StorageEvent) => {
    if (event.key !== STORAGE_KEY && event.key) return;
    unsaved = null;
    listener();
  };

  window.addEventListener('storage', onStorage);

  return () => {
    listeners.delete(listener);
    window.removeEventListener('storage', onStorage);
  };
}

function getShortcutReasons(): boolean {
  if (unsaved !== null) return unsaved;

  try {
    return localStorage.getItem(STORAGE_KEY) === '1';
  } catch {
    return false;
  }
}

export function setShortcutReasons(value: boolean): void {
  try {
    localStorage.setItem(STORAGE_KEY, value ? '1' : '0');
    unsaved = null;
  } catch {
    unsaved = value;
  }

  for (const listener of listeners) listener();
}

export function useShortcutReasons(): boolean {
  return useSyncExternalStore(subscribe, getShortcutReasons);
}

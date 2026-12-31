import {useSyncExternalStore} from 'react';

export interface LocalSwitch {
  get: () => boolean;
  set: (value: boolean) => void;
  use: () => boolean;
}

/** A choice for this computer that is off until the user turns it on. */
function localSwitch(key: string): LocalSwitch {
  const listeners = new Set<() => void>();
  // Holds the choice for the session when localStorage is unavailable.
  let fallback = false;

  const subscribe = (listener: () => void): (() => void) => {
    listeners.add(listener);

    const onStorage = (event: StorageEvent) => {
      // A cleared storage fires with a null key.
      if (event.key === key || !event.key) listener();
    };

    window.addEventListener('storage', onStorage);

    return () => {
      listeners.delete(listener);
      window.removeEventListener('storage', onStorage);
    };
  };

  const get = (): boolean => {
    try {
      return localStorage.getItem(key) === '1';
    } catch {
      return fallback;
    }
  };

  const set = (value: boolean): void => {
    fallback = value;

    try {
      localStorage.setItem(key, value ? '1' : '0');
    } catch {
      // Keep the choice for this session when storage is unavailable.
    }

    for (const listener of listeners) listener();
  };

  return {get, set, use: () => useSyncExternalStore(subscribe, get)};
}

/** Whether voice keeps what was said and done on this computer, to find out later why a request went wrong. */
export const voiceRecordings = localSwitch('rokura:voice-recordings');

/** Whether voice may read what n8n Werk shows, which goes to the models that plan its steps, and use the controls. */
export const voiceScreenAccess = localSwitch('rokura:voice-screen');

/** The same for the windows of other Mac apps, which is a choice of its own. */
export const voiceMacAccess = localSwitch('rokura:voice-mac');

import {useSyncExternalStore} from 'react';

import type {SendKey} from '../../../shared/shortcuts';
import {IS_MAC} from './platform';
import {shortcutLabel} from './shortcut-labels';

export type {SendKey} from '../../../shared/shortcuts';

const STORAGE_KEY = 'rokura:send-key';
const DEFAULT_SEND_KEY: SendKey = 'enter';
const listeners = new Set<() => void>();
let fallback: SendKey = DEFAULT_SEND_KEY;

export function isSendKey(value: unknown): value is SendKey {
  return value === 'enter' || value === 'mod-enter';
}

function read(): string | null {
  try {
    return localStorage.getItem(STORAGE_KEY);
  } catch {
    return fallback;
  }
}

function write(value: SendKey): void {
  fallback = value;

  try {
    localStorage.setItem(STORAGE_KEY, value);
  } catch {
    // Keep the choice for this session when storage is unavailable.
  }

  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);

  // Another window changing it.
  const onStorage = (event: StorageEvent) => {
    if (event.key === STORAGE_KEY || !event.key) listener();
  };

  window.addEventListener('storage', onStorage);

  return () => {
    listeners.delete(listener);
    window.removeEventListener('storage', onStorage);
  };
}

export function getSendKey(): SendKey {
  const value = read();

  return isSendKey(value) ? value : DEFAULT_SEND_KEY;
}

export function setSendKey(value: SendKey): void {
  write(value);
}

export function useSendKey(): SendKey {
  return useSyncExternalStore(subscribe, getSendKey);
}

/** The key that sends a message with this setting, for tooltips and settings copy: `'Enter'`, `'⌘Enter'` or `'Ctrl+Enter'`. */
export function sendKeyLabel(key: SendKey): string {
  return shortcutLabel('send-message', {mac: IS_MAC, sendKey: key}) ?? 'Enter';
}

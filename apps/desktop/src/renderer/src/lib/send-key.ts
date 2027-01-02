import {useSyncExternalStore} from 'react';

import type {SendKey} from '../../../shared/shortcuts';
import {IS_MAC} from './platform';
import {shortcutLabel} from './shortcut-labels';

export type {SendKey} from '../../../shared/shortcuts';

const STORAGE_KEY = 'rokura:send-key';
/** A finger is the main pointer: a phone or tablet, whose on-screen keyboard has no Shift+Enter. */
const TOUCH_QUERY = '(pointer: coarse)';
const listeners = new Set<() => void>();
let fallback: SendKey | null = null;

function touchMedia(): MediaQueryList | null {
  return typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function'
    ? window.matchMedia(TOUCH_QUERY)
    : null;
}

function isTouch(): boolean {
  return touchMedia()?.matches ?? false;
}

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

  // A tablet gaining or losing a trackpad.
  const media = touchMedia();
  media?.addEventListener('change', listener);

  return () => {
    listeners.delete(listener);
    media?.removeEventListener('change', listener);
    window.removeEventListener('storage', onStorage);
  };
}

/** The chosen key; until one is chosen, Enter sends, except on touch, where it starts a new line. */
export function getSendKey(): SendKey {
  const value = read();
  if (isSendKey(value)) return value;

  return isTouch() ? 'mod-enter' : 'enter';
}

export function setSendKey(value: SendKey): void {
  write(value);
}

export function useSendKey(): SendKey {
  return useSyncExternalStore(subscribe, getSendKey);
}

export function useIsTouch(): boolean {
  return useSyncExternalStore(subscribe, isTouch);
}

/** Whether plain Enter submits the small text boxes (comments, edits, tasks): always, except on touch when it doesn't send. */
function enterSubmits(): boolean {
  return !isTouch() || getSendKey() === 'enter';
}

export function useEnterSubmits(): boolean {
  return useSyncExternalStore(subscribe, enterSubmits);
}

/** Whether a key press in a small text box submits it, rather than starting a new line. */
export function isSubmitEnter(e: {
  key: string;
  shiftKey: boolean;
  metaKey: boolean;
  ctrlKey: boolean;
  nativeEvent: {isComposing: boolean};
}): boolean {
  if (e.key !== 'Enter' || e.shiftKey || e.nativeEvent.isComposing)
    return false;

  return e.metaKey || e.ctrlKey || enterSubmits();
}

/** The key that sends a message with this setting, for tooltips and settings copy: `'Enter'`, `'⌘Enter'` or `'Ctrl+Enter'`. */
export function sendKeyLabel(key: SendKey): string {
  return shortcutLabel('send-message', {mac: IS_MAC, sendKey: key}) ?? 'Enter';
}

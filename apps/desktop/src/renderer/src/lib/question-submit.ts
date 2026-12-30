import type {Question} from '@n8n-werk/protocol';
import {useSyncExternalStore} from 'react';

import type {SettingsTabId} from '../features/settings/shown-tabs.ts';

const STORAGE_KEY = 'rokura:confirm-before-submit';
const DEFAULT_CONFIRM_BEFORE_SUBMIT = true;
const listeners = new Set<() => void>();
let fallback = DEFAULT_CONFIRM_BEFORE_SUBMIT;

export interface OpenSettingTarget {
  tab: SettingsTabId;
  section: string;
  title?: string;
}

export const OPEN_SETTING_EVENT = 'rokura:open-setting';

export const QUESTION_SUBMIT_SETTING = {
  tab: 'editor',
  section: 'Transcript',
  title: 'Confirm before submitting answers',
} as const satisfies OpenSettingTarget;

function read(): string | null {
  try {
    return localStorage.getItem(STORAGE_KEY);
  } catch {
    return fallback ? 'true' : 'false';
  }
}

function write(value: boolean): void {
  fallback = value;

  try {
    localStorage.setItem(STORAGE_KEY, value ? 'true' : 'false');
  } catch {
    // Keep the choice for this session when storage is unavailable.
  }

  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);

  const onStorage = (event: StorageEvent) => {
    if (event.key === STORAGE_KEY || !event.key) listener();
  };

  window.addEventListener('storage', onStorage);

  return () => {
    listeners.delete(listener);
    window.removeEventListener('storage', onStorage);
  };
}

/** Whether single-choice and confirm question cards wait for an explicit Answer/Send click on the final step. */
export function getConfirmBeforeSubmit(): boolean {
  const value = read();
  if (value === 'true') return true;
  if (value === 'false') return false;

  return DEFAULT_CONFIRM_BEFORE_SUBMIT;
}

export function setConfirmBeforeSubmit(value: boolean): void {
  write(value);
}

export function useConfirmBeforeSubmit(): boolean {
  return useSyncExternalStore(subscribe, getConfirmBeforeSubmit);
}

/** Ask the app shell to open Settings, scroll to the section, and highlight the target row if given. */
export function requestOpenSetting(target: OpenSettingTarget): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(
    new CustomEvent<OpenSettingTarget>(OPEN_SETTING_EVENT, {detail: target}),
  );
}

/**
 * Whether picking a row should only select it and wait for explicit submit, rather than auto-advancing or
 * auto-submitting after a short beat. Multi-question cards still auto-advance until the final step.
 */
export function shouldWaitForSubmit({
  type,
  multiple,
  last,
  confirmBeforeSubmit,
}: {
  type: Question['type'];
  multiple: boolean;
  last: boolean;
  confirmBeforeSubmit: boolean;
}): boolean {
  const singleSelect = type !== 'text' && !multiple;

  return singleSelect && last && confirmBeforeSubmit;
}

/**
 * Whether the primary footer button (`Answer`, `Next >`, or `Send`) should be rendered.
 * Suppresses `Next >` during the 500ms auto-advance beat on non-last single-select steps to prevent flicker,
 * while still showing it if the user navigated back to an already-answered step.
 */
export function shouldShowNextButton({
  type,
  multiple,
  last,
  multi,
  confirmBeforeSubmit,
  hasStepAnswer,
  advancing,
}: {
  type: Question['type'];
  multiple: boolean;
  last: boolean;
  multi: boolean;
  confirmBeforeSubmit: boolean;
  hasStepAnswer: boolean;
  advancing: boolean;
}): boolean {
  if (multiple || type === 'text') return true;
  if (last) return multi || confirmBeforeSubmit;

  return hasStepAnswer && !advancing;
}

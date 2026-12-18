import type {FeedbackCategory} from '@n8n-loop/protocol/host-api/feedback';
import {useSyncExternalStore} from 'react';

interface FeedbackState {
  open: boolean;
  category: FeedbackCategory;
  /** Increments on each open so the dialog starts fresh while keeping its mount clean. */
  nonce: number;
}

let state: FeedbackState = {open: false, category: 'bug', nonce: 0};
const listeners = new Set<() => void>();

function set(patch: Partial<FeedbackState>): void {
  state = {...state, ...patch};
  for (const listener of listeners) listener();
}

export function useFeedbackDialog(): FeedbackState {
  return useSyncExternalStore(
    listener => {
      listeners.add(listener);

      return () => listeners.delete(listener);
    },
    () => state,
  );
}

export function openFeedback(category: FeedbackCategory = 'bug'): void {
  set({open: true, category, nonce: state.nonce + 1});
}

export function closeFeedback(expectedNonce?: number): void {
  if (expectedNonce !== undefined && state.nonce !== expectedNonce) return;
  set({open: false});
}

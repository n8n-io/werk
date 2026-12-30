import type {
  AccountStatus,
  AccountSyncProgress,
} from '@n8n-werk/protocol/host-api/types';
import {useSyncExternalStore} from 'react';

import {local} from '@/lib/host';
import {ipcErrorMessage} from '@/lib/ipc-error';

/**
 * Shared desktop cloud account status across the window (the rail popover, Settings → Account & Cloud, and the
 * settings tab list). Returns `null` on web (where `local()` is absent) and before the first IPC read resolves.
 */
let status: AccountStatus | null = null;
const listeners = new Set<() => void>();
let stop: (() => void) | undefined;

function apply(next: AccountStatus) {
  status = next;
  listeners.forEach(l => l());
}

function subscribe(listener: () => void) {
  listeners.add(listener);

  if (!stop) {
    const api = local();

    if (api) {
      stop = api.onAccountChanged(apply);
      void api
        .accountStatus()
        .then(apply)
        .catch(() => {});
    }
  }

  return () => {
    listeners.delete(listener);

    if (!listeners.size) {
      stop?.();
      stop = undefined;
    }
  };
}

const snapshot = () => status;

/** Current desktop account status, kept live via `accountChanged`. Null on web or before initial load. */
export function useAccountStatus(): AccountStatus | null {
  return useSyncExternalStore(subscribe, snapshot);
}

/** True while `threadId` is currently queued or actively syncing with Cloud. Re-renders only when this boolean flips. */
export function useIsThreadSyncing(threadId: string): boolean {
  return useSyncExternalStore(subscribe, () =>
    Boolean(status?.syncProgress?.syncingThreadIds?.includes(threadId)),
  );
}

/** Update the cached status after a direct IPC call (signIn, signOut, setServerUrl). */
export function setAccountStatus(next: AccountStatus): void {
  apply(next);
}

/** Single-letter initial for the avatar chip when signed in. */
export function accountInitial(
  account: AccountStatus['account'] | undefined,
): string {
  const source = (account?.name || account?.email || '').trim();

  return source ? source.charAt(0).toUpperCase() : '?';
}

/** Human-readable byte count for sync progress (B, KB, MB, GB). */
export function formatSyncBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;

  if (bytes < 1024 * 1024 * 1024) {
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  }

  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

/** Progress percentage (0–100) for a sync progress event, or null when indeterminate. */
export function syncProgressPercent(
  progress: AccountSyncProgress,
): number | null {
  if (progress.total > 0) {
    return Math.min(100, Math.round((progress.done / progress.total) * 100));
  }

  if (progress.stage === 'meta') return 95;

  return null;
}

/**
 * Strips Electron's IPC wrapper and unwraps raw JSON `{error: "..."}` server payloads so sync errors read like
 * plain sentences instead of stack/transport noise.
 */
export function formatAccountError(err: unknown): string {
  const raw = ipcErrorMessage(err).trim();

  // Turn `Sync upload /api/sync/threads failed (413): {"error":"Request too large."}.` into `Sync upload failed (413): Request too large.`
  const jsonMatch = /^(.*?):\s*(\{.*\})\.?$/.exec(raw);

  if (jsonMatch?.[1] !== undefined && jsonMatch[2] !== undefined) {
    const prefix = jsonMatch[1];
    const json = jsonMatch[2];

    try {
      const parsed = JSON.parse(json) as {error?: unknown; message?: unknown};
      const detail =
        typeof parsed.error === 'string'
          ? parsed.error
          : typeof parsed.message === 'string'
            ? parsed.message
            : null;

      if (detail) {
        const cleanPrefix = prefix.replace(/\s+\/api\/\S+/, '').trim();

        return cleanPrefix ? `${cleanPrefix}: ${detail}` : detail;
      }
    } catch {
      // Fall through to the raw message.
    }
  }

  return raw;
}

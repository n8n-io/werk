import type {AccountSyncProgress} from '@n8n-werk/protocol/host-api/types';
import {AlertCircleIcon} from 'lucide-react';

import {
  formatAccountError,
  formatSyncBytes,
  syncProgressPercent,
} from '@/lib/account';
import {cn} from '@/lib/utils';

/**
 * Quiet neutral progress bar for desktop ↔ cloud sync (sign-in upload / sign-out download).
 * Matches the app's restrained neutral progress bars (`bg-hairline` track + `bg-ink/70` fill).
 */
export function SyncProgressBar({
  progress,
  compact = false,
  className,
}: {
  progress: AccountSyncProgress;
  /** Compact variant for the rail popover (omits the skipped-threads footnote). */
  compact?: boolean;
  className?: string;
}) {
  const pct = syncProgressPercent(progress);
  const metric =
    progress.bytesTotal > 0
      ? `${formatSyncBytes(progress.bytesDone)} / ${formatSyncBytes(progress.bytesTotal)}`
      : pct !== null
        ? `${pct}%`
        : null;

  return (
    <div className={cn('space-y-1.5', className)}>
      <div className="flex items-center justify-between gap-3 type-caption text-muted-soft">
        <span className="truncate">{progress.label}</span>
        {metric && <span className="shrink-0 tabular-nums">{metric}</span>}
      </div>
      <div className="h-1 w-full overflow-hidden rounded-full bg-hairline">
        {pct !== null ? (
          <div
            className="h-full rounded-full bg-ink/70 transition-[width] duration-200"
            style={{width: `${pct}%`}}
          />
        ) : (
          <div className="h-full w-1/3 animate-pulse rounded-full bg-ink/45" />
        )}
      </div>
      {!compact && progress.alreadySynced ? (
        <div className="type-caption text-muted-soft">
          Skipped {progress.alreadySynced.toLocaleString()} already-synced{' '}
          {progress.alreadySynced === 1 ? 'thread' : 'threads'}.
        </div>
      ) : null}
    </div>
  );
}

/** Framed error callout for account sign-in / sync failures, with IPC and JSON noise stripped. */
export function AccountErrorBanner({
  error,
  className,
}: {
  error: unknown;
  className?: string;
}) {
  const message = formatAccountError(error);
  if (!message) return null;

  return (
    <div
      role="alert"
      className={cn(
        'flex items-start gap-2 rounded-(--radius-control) border border-error-ink/15 bg-error-soft px-3 py-2 type-caption leading-relaxed text-error-ink',
        className,
      )}
    >
      <AlertCircleIcon size={13} className="mt-0.5 shrink-0" />
      <span className="min-w-0 break-words">{message}</span>
    </div>
  );
}

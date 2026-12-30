import {HistoryIcon, LoaderIcon} from 'lucide-react';
import {useState} from 'react';

import {
  ComposerTab,
  TAB_ACTION,
  TAB_ACTION_OUTLINE,
} from '@/components/composer-tab';
import {host} from '@/lib/host';
import {ipcErrorMessage} from '@/lib/ipc-error';
import {notify} from '@/lib/notify';
import {cn} from '@/lib/utils';

/**
 * Shown above the composer when a thread skipped an out-of-range checkpoint on load.
 * Reads keep showing the valid prefix; writes stay blocked until the user restores from that prefix.
 */
export function ThreadRecoveryBar({threadId}: {threadId: string}) {
  const [busy, setBusy] = useState(false);

  async function restore() {
    if (busy) return;
    setBusy(true);

    try {
      await host.repairThreadHistory(threadId);
      notify('Thread history restored. Unapplied log entries were archived.');
    } catch (err) {
      notify(ipcErrorMessage(err), 'error');
    } finally {
      setBusy(false);
    }
  }

  return (
    <ComposerTab data-thread-recovery={threadId}>
      <div className="flex min-h-8 flex-wrap items-center gap-x-1.5 gap-y-1 py-1 pr-2 pl-4">
        <div className="flex min-w-0 flex-1 basis-[220px] items-center gap-1.5">
          <HistoryIcon
            size={12}
            aria-hidden="true"
            className="shrink-0 text-muted-ink"
          />
          <span
            role="status"
            title="A history checkpoint was incomplete, so this thread is read-only until restored. Unapplied log entries will be archived on disk."
            className="min-w-0 truncate text-muted-ink"
          >
            <span className="font-medium text-ink">
              History checkpoint incomplete
            </span>
            {' · '}Read-only until restored
          </span>
        </div>
        <div className="ml-auto flex max-w-full min-w-0 items-center gap-1.5">
          <button
            type="button"
            disabled={busy}
            aria-busy={busy || undefined}
            onClick={() => void restore()}
            className={cn(
              TAB_ACTION,
              TAB_ACTION_OUTLINE,
              'shrink-0',
              busy && 'cursor-default opacity-60',
            )}
          >
            {busy && (
              <LoaderIcon
                size={12}
                aria-hidden="true"
                className="motion-safe:animate-spin"
              />
            )}
            {busy ? 'Restoring…' : 'Restore valid history'}
          </button>
        </div>
      </div>
    </ComposerTab>
  );
}

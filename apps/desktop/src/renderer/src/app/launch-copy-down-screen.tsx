import type {
  AccountStatus,
  AccountSyncProgress,
} from '@n8n-loop/protocol/host-api/types';
import {type ReactNode, useEffect, useState} from 'react';

import {SyncProgressBar} from '@/components/account-sync-status';
import type {local} from '@/lib/host';

const DEFAULT_COPY_DOWN_PROGRESS: AccountSyncProgress = {
  direction: 'download',
  stage: 'preparing',
  label: 'Copying cloud data to this computer…',
  done: 0,
  total: 0,
  bytesDone: 0,
  bytesTotal: 0,
};

/** Full-window progress screen shown while a signed-in cloud account copies its threads down on launch. */
export function LaunchCopyDownScreen({
  initial,
  api,
  onDone,
}: {
  initial: AccountStatus;
  api: NonNullable<ReturnType<typeof local>>;
  onDone: () => void;
}): ReactNode {
  const [status, setStatus] = useState<AccountStatus>(initial);

  useEffect(() => {
    let active = true;

    const handle = (next: AccountStatus) => {
      if (!active) return;
      setStatus(next);
      if (next.busy !== 'signing-out') onDone();
    };

    const stop = api.onAccountChanged(handle);
    void api
      .accountStatus()
      .then(handle)
      .catch(() => {
        if (active) onDone();
      });

    return () => {
      active = false;
      stop();
    };
  }, [api, onDone]);

  return (
    <div className="flex min-h-screen items-center justify-center bg-canvas p-6 text-ink">
      <div className="w-full max-w-sm space-y-3">
        <div className="space-y-1">
          <div className="type-body font-medium text-ink">
            Copying cloud threads to this computer
          </div>
          <div className="type-caption text-muted-soft">
            Cloud mode has been turned off on desktop. Your threads are being
            copied to local storage before the app opens.
          </div>
        </div>
        <SyncProgressBar
          progress={status.syncProgress ?? DEFAULT_COPY_DOWN_PROGRESS}
        />
      </div>
    </div>
  );
}

import type {ThreadSummary} from '@n8n-werk/protocol/host-api/types';
import type {ReactNode} from 'react';

import {ShownThreadContext, ThreadsContext} from './threads-context';

/** The workspace's threads and the one shown, for the transcript's cards that follow other threads. */
export function ThreadsProvider({
  threads,
  shown,
  children,
}: {
  threads: readonly ThreadSummary[];
  shown: string | null;
  children: ReactNode;
}) {
  return (
    <ThreadsContext.Provider value={threads}>
      <ShownThreadContext.Provider value={shown}>
        {children}
      </ShownThreadContext.Provider>
    </ThreadsContext.Provider>
  );
}

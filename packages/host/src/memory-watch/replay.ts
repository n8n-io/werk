import type {CoreEvent} from '@n8n-werk/protocol';

import type {MemoryWatch} from './index';

export interface ReplayThread {
  id: string;
  events: readonly CoreEvent[];
}

/**
 * Feeds saved threads through a watch as if they were happening now, then reviews each without waiting for it to go
 * quiet. Run it on a watch in `shadow` mode over a scratch store to see what a change to the guards, classifier or
 * policy would have saved; the watch's audit log records every decision.
 */
export async function replayThreads(
  watch: Pick<MemoryWatch, 'onEvent' | 'reviewThread' | 'idle'>,
  threads: readonly ReplayThread[],
): Promise<void> {
  for (const t of threads) {
    for (const event of t.events) watch.onEvent(t.id, event);
    await watch.reviewThread(t.id);
    await watch.idle();
  }
}

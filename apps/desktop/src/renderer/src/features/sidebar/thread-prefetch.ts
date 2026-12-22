import {host} from '@/lib/host';

const HOVER_DELAY_MS = 45;

let timer: ReturnType<typeof setTimeout> | undefined;
let pendingId: string | null = null;

/** Schedules a host-side warm of `id` if the pointer lingers on its row; sweeping past cancels it. */
export function scheduleThreadPrefetch(id: string): void {
  if (pendingId === id) return;
  clearTimeout(timer);
  pendingId = id;
  timer = setTimeout(() => {
    timer = undefined;
    pendingId = null;
    void host.prefetchThread?.(id)?.catch(() => {});
  }, HOVER_DELAY_MS);
}

/** Immediately warms `id` (e.g. on pointerdown or keyboard focus) without waiting for hover delay. */
export function prefetchThreadNow(id: string): void {
  cancelThreadPrefetch();
  void host.prefetchThread?.(id)?.catch(() => {});
}

/** Cancels a pending prefetch when the pointer leaves `id` or the row is clicked. */
export function cancelThreadPrefetch(id?: string): void {
  if (id !== undefined && pendingId !== id) return;
  clearTimeout(timer);
  timer = undefined;
  pendingId = null;
}

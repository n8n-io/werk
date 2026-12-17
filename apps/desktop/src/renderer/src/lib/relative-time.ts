import {useSyncExternalStore} from 'react';

export function relativeTime(ms: number): string {
  const minutes = Math.floor((Date.now() - ms) / 60_000);
  if (minutes < 1) return 'now';
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h`;
  const days = Math.floor(hours / 24);
  if (days < 7) return `${days}d`;

  return new Date(ms).toLocaleDateString(undefined, {
    month: 'short',
    day: 'numeric',
  });
}

/** How often ages redraw with nothing else happening: they read in minutes. */
const TICK_MS = 30_000;
const redraws = new Set<() => void>();
let ticks = 0;
let timer: ReturnType<typeof setInterval> | undefined;

function subscribe(redraw: () => void): () => void {
  redraws.add(redraw);
  timer ??= setInterval(() => {
    ticks++;
    for (const each of redraws) each();
  }, TICK_MS);

  return () => {
    redraws.delete(redraw);
    if (redraws.size) return;
    clearInterval(timer);
    timer = undefined;
  };
}

/**
 * Redraws its component every half minute, so the ages it shows with `relativeTime` stay right in a memoized component
 * that nothing else re-renders. One timer serves every component that asks.
 */
export function useRelativeTimeTick(): void {
  useSyncExternalStore(subscribe, () => ticks);
}

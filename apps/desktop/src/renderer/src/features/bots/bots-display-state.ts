export type BotsLoadStatus = 'loading' | 'ready' | 'error';

export type BotsDisplayState = 'list' | 'loading' | 'error' | 'empty';

/** Resolves whether a bots surface should render rows, loading, a retryable error, or the empty state. */
export function botsDisplayState(
  count: number,
  status: BotsLoadStatus,
): BotsDisplayState {
  if (count > 0) return 'list';
  if (status === 'error') return 'error';
  if (status === 'loading') return 'loading';

  return 'empty';
}

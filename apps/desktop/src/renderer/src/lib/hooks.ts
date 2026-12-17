import {type RefObject, useCallback, useLayoutEffect, useRef} from 'react';

/**
 * A ref that always holds this render's value, for listeners and timers set up once that must call the newest
 * callback or read the newest state without re-subscribing.
 */
export function useLatest<T>(value: T): RefObject<T> {
  const ref = useRef(value);
  useLayoutEffect(() => {
    ref.current = value;
  });

  return ref;
}

/**
 * A function that keeps its identity and calls the newest `fn`, for a handler handed to a memoized component: a new
 * closure on each render would re-render it every time.
 */
export function useStableCallback<A extends unknown[], R>(
  fn: ((...args: A) => R) | undefined,
): (...args: A) => R | undefined {
  const latest = useLatest(fn);

  return useCallback((...args: A) => latest.current?.(...args), [latest]);
}

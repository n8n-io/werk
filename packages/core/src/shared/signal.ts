/**
 * A signal that aborts when the caller's does or after `ms`, whichever comes first. A caller's signal is for cancelling,
 * not a replacement for the deadline, so a background call handed one still can't hang forever.
 */
export function withTimeout(
  signal: AbortSignal | undefined,
  ms: number,
): AbortSignal {
  const timeout = AbortSignal.timeout(ms);

  return signal ? AbortSignal.any([signal, timeout]) : timeout;
}

/** Waits for `work`, or until `signal` aborts. */
export async function untilAborted(
  work: Promise<unknown> | undefined,
  signal: AbortSignal | undefined,
): Promise<void> {
  if (!work || !signal) return void (await work);
  if (signal.aborted) return;

  let stop = () => {};

  const stopped = new Promise<void>(resolve => {
    stop = resolve;
    signal.addEventListener('abort', stop, {once: true});
  });

  try {
    await Promise.race([work, stopped]);
  } finally {
    signal.removeEventListener('abort', stop);
  }
}

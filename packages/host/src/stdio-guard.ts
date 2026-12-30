/**
 * Guards `process.stdout` and `process.stderr` against `EPIPE` errors when the
 * parent terminal, desktop launcher, or AppImage wrapper closes its pipe.
 *
 * Without this guard, an asynchronous `EPIPE` emitted on `process.stdout` or
 * `process.stderr` (for example after `console.log` / `console.error`) becomes
 * an uncaught exception in Node/Electron, crashing the process or triggering
 * Electron's fatal error dialog.
 */

export interface StdioStreamLike {
  emit(event: string | symbol, ...args: unknown[]): boolean;
  write?: (...args: unknown[]) => boolean;
}

const guardedStreams = new WeakSet<object>();

const BROKEN_PIPE_FOLLOWUP_CODES = new Set([
  'ERR_STREAM_DESTROYED',
  'ERR_STREAM_WRITE_AFTER_END',
]);

export function isEpipeError(err: unknown): boolean {
  return (
    typeof err === 'object' &&
    err !== null &&
    (err as NodeJS.ErrnoException).code === 'EPIPE'
  );
}

function isBrokenPipeFollowupError(err: unknown): boolean {
  if (typeof err !== 'object' || err === null) return false;
  const code = (err as NodeJS.ErrnoException).code;

  return typeof code === 'string' && BROKEN_PIPE_FOLLOWUP_CODES.has(code);
}

function extractWriteCallback(
  args: readonly unknown[],
): ((err?: Error | null) => void) | undefined {
  if (typeof args[1] === 'function') {
    return args[1] as (err?: Error | null) => void;
  }

  if (typeof args[2] === 'function') {
    return args[2] as (err?: Error | null) => void;
  }

  return undefined;
}

/**
 * Installs an `EPIPE` guard on a single stdio-like stream.
 *
 * - Intercepts `EPIPE` at `stream.emit` (rather than attaching an `'error'`
 *   listener) so `stream.listenerCount('error')` remains 0 and Node's `Console`
 *   preserves its normal `ignoreErrors` handling for non-`EPIPE` console write
 *   failures.
 * - Suppresses `EPIPE` `'error'` events, synchronous `EPIPE` throws from
 *   `write()`, and follow-up `ERR_STREAM_DESTROYED` / `ERR_STREAM_WRITE_AFTER_END`
 *   events after `EPIPE`, then short-circuits subsequent writes to that broken
 *   stream so logging does not repeatedly hit a dead pipe.
 * - Delegates all non-`EPIPE` events straight to the original `emit` so
 *   unhandled non-`EPIPE` stream errors still surface normally.
 * - Idempotent per stream; returns a disposer that restores the stream.
 */
export function guardStdioStream(
  stream: StdioStreamLike | null | undefined,
): () => void {
  if (!stream || typeof stream.emit !== 'function') return () => {};

  if (guardedStreams.has(stream)) return () => {};

  guardedStreams.add(stream);
  let broken = false;

  const originalEmit = stream.emit;
  let wrappedEmit:
    | ((event: string | symbol, ...args: unknown[]) => boolean)
    | undefined;

  wrappedEmit = function (
    this: unknown,
    event: string | symbol,
    ...args: unknown[]
  ): boolean {
    if (event === 'error') {
      const err = args[0];

      if (isEpipeError(err)) {
        broken = true;

        return true;
      }

      if (broken && isBrokenPipeFollowupError(err)) {
        return true;
      }
    }

    return originalEmit.apply(this, [event, ...args]);
  };

  try {
    stream.emit = wrappedEmit;
  } catch {
    wrappedEmit = undefined;
  }

  const originalWrite =
    typeof stream.write === 'function' ? stream.write : undefined;

  let wrappedWrite: ((...args: unknown[]) => boolean) | undefined;

  if (originalWrite) {
    wrappedWrite = function (this: unknown, ...args: unknown[]): boolean {
      const callback = extractWriteCallback(args);

      if (broken) {
        if (callback) queueMicrotask(() => callback(null));

        return true;
      }

      try {
        return originalWrite.apply(this, args);
      } catch (err) {
        if (isEpipeError(err)) {
          broken = true;
          if (callback) queueMicrotask(() => callback(null));

          return true;
        }

        throw err;
      }
    };

    try {
      stream.write = wrappedWrite;
    } catch {
      // Non-writable property on exotic streams; wrapped emit still guards async EPIPE.
      wrappedWrite = undefined;
    }
  }

  let disposed = false;

  return () => {
    if (disposed) return;
    disposed = true;
    guardedStreams.delete(stream);

    if (wrappedEmit && stream.emit === wrappedEmit) {
      try {
        stream.emit = originalEmit;
      } catch {
        // Ignore if property became non-writable.
      }
    }

    if (wrappedWrite && stream.write === wrappedWrite) {
      try {
        stream.write = originalWrite;
      } catch {
        // Ignore if property became non-writable.
      }
    }
  };
}

function getDefaultStdioStreams(): (StdioStreamLike | undefined)[] {
  const targets: (StdioStreamLike | undefined)[] = [];

  try {
    targets.push(process.stdout as unknown as StdioStreamLike);
  } catch {
    // stdout may be unavailable in restricted environments (e.g. GUI-only Windows processes).
  }

  try {
    targets.push(process.stderr as unknown as StdioStreamLike);
  } catch {
    // stderr may be unavailable in restricted environments.
  }

  return targets;
}

/**
 * Guards `process.stdout` and `process.stderr` (or the provided streams)
 * independently against `EPIPE` broken-pipe crashes.
 */
export function installStdioEpipeGuard(
  streams?: readonly (StdioStreamLike | null | undefined)[],
): () => void {
  const targets = streams ?? getDefaultStdioStreams();
  const disposers = targets.map(stream => guardStdioStream(stream));

  return () => {
    for (const dispose of disposers) dispose();
  };
}

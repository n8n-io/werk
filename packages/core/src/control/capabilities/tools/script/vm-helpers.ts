import {safeSlice} from '../../../../shared/text.ts';

export interface PausableTimeoutSnapshot {
  remaining: number;
  startedAt: number;
  status: 'running' | 'paused' | 'stopped';
}

export interface PausableTimeout {
  pause(): void;
  resume(): void;
  timeRemainingMs(): number;
  snapshot(): PausableTimeoutSnapshot;
  onStateChange(
    listener: (snapshot: PausableTimeoutSnapshot) => void,
  ): () => void;
  stop(): void;
}

export function createPausableTimeout(
  timeoutMs: number,
  onTimeout: () => void,
): PausableTimeout {
  let remaining = Math.max(0, timeoutMs);
  let startedAt = Date.now();
  let pauseDepth = 0;
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const listeners = new Set<(snapshot: PausableTimeoutSnapshot) => void>();

  const currentSnapshot = (): PausableTimeoutSnapshot => {
    let status: PausableTimeoutSnapshot['status'] = 'running';

    if (stopped) {
      status = 'stopped';
    } else if (pauseDepth > 0) {
      status = 'paused';
    }

    return {
      remaining: stopped ? 0 : remaining,
      startedAt,
      status,
    };
  };

  const notify = () => {
    if (listeners.size === 0) return;
    const snap = currentSnapshot();

    for (const listener of listeners) {
      listener(snap);
    }
  };

  const fire = () => {
    if (stopped) return;
    stopped = true;
    remaining = 0;
    timer = undefined;
    notify();
    onTimeout();
  };

  const arm = () => {
    if (stopped || pauseDepth > 0) return;
    startedAt = Date.now();
    timer = setTimeout(fire, remaining);
    timer.unref?.();
    notify();
  };

  arm();

  return {
    pause() {
      if (stopped) return;

      if (pauseDepth === 0) {
        if (timer) {
          clearTimeout(timer);
          timer = undefined;
        }

        remaining = Math.max(0, remaining - (Date.now() - startedAt));
      }

      pauseDepth++;
      if (pauseDepth === 1) notify();
    },
    resume() {
      if (stopped || pauseDepth === 0) return;
      pauseDepth--;

      if (pauseDepth === 0) {
        if (remaining <= 0) fire();
        else arm();
      }
    },
    timeRemainingMs() {
      if (stopped) return 0;
      if (pauseDepth > 0) return remaining;

      return Math.max(0, remaining - (Date.now() - startedAt));
    },
    snapshot: currentSnapshot,
    onStateChange(listener) {
      listeners.add(listener);

      return () => {
        listeners.delete(listener);
      };
    },
    stop() {
      if (stopped) return;
      stopped = true;

      if (timer) {
        clearTimeout(timer);
        timer = undefined;
      }

      notify();
    },
  };
}

export function clip(value: string, limit: number): string {
  if (limit <= 0) return '';

  return value.length > limit
    ? `${safeSlice(value, 0, Math.max(0, limit - 1))}…`
    : value;
}

function tryParseJson(value: unknown): unknown {
  if (typeof value !== 'string') return value;
  const trimmed = value.trim();
  if (!trimmed.startsWith('{') && !trimmed.startsWith('[')) return value;

  try {
    return JSON.parse(trimmed);
  } catch {
    return value;
  }
}

export function unwrapToolReturn(raw: unknown): unknown {
  if (
    raw &&
    typeof raw === 'object' &&
    'output' in raw &&
    typeof (raw as {output?: unknown}).output === 'string'
  ) {
    const res = raw as {ok?: boolean; output: string};
    if (res.ok === false) throw new Error(res.output);

    return tryParseJson(res.output);
  }

  return tryParseJson(raw);
}

/** Extracts the user-script line(:col) from a VM stack trace (subtracting 1 for the async wrapper line). */
export function scriptErrorLocation(err: unknown): string {
  const stack =
    typeof err === 'object' &&
    err !== null &&
    'stack' in err &&
    typeof err.stack === 'string'
      ? err.stack
      : '';

  if (!stack) return '';
  const m = /run_script\.js:(\d+)(?::(\d+))?/.exec(stack);
  if (!m) return '';
  const line = Math.max(1, Number(m[1]) - 1);

  return m[2] ? ` (at line ${line}:${m[2]})` : ` (at line ${line})`;
}

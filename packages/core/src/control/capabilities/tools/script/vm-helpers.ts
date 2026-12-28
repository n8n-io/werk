import {stripTypeScriptTypes} from 'node:module';
import {Script} from 'node:vm';

import {safeSlice} from '../../../../shared/text.ts';

export interface PausableTimeout {
  pause(): void;
  resume(): void;
  timeRemainingMs(): number;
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

  const fire = () => {
    if (stopped) return;
    stopped = true;
    remaining = 0;
    timer = undefined;
    onTimeout();
  };

  const arm = () => {
    if (stopped || pauseDepth > 0) return;
    startedAt = Date.now();
    timer = setTimeout(fire, remaining);
    timer.unref?.();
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
    stop() {
      stopped = true;

      if (timer) {
        clearTimeout(timer);
        timer = undefined;
      }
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

/** Compiles a wrapped script as JS, falling back to stripping TypeScript type annotations on SyntaxError. */
export function compileScript(wrapped: string): Script {
  try {
    return new Script(wrapped, {filename: 'run_script.js'});
  } catch (err) {
    if (!(err instanceof SyntaxError)) throw err;

    try {
      const stripped = stripTypeScriptTypes(wrapped, {mode: 'strip'});

      return new Script(stripped, {filename: 'run_script.js'});
    } catch {
      throw err;
    }
  }
}

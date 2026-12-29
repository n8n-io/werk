import {createRequire} from 'node:module';

import {lookup, type Reads, type ReplMetrics} from './repl-reads.ts';

// Only trust snapshots produced here. Never put interpreter bytes in JS-visible state.
const snapshots = new WeakMap<object, Uint8Array>();

function resolveRuntime() {
  const load = createRequire(
    typeof __filename === 'string' ? __filename : import.meta.url,
  );

  const monty = load(
    '@pydantic/monty',
  ) as typeof import('@pydantic/monty/node');

  // Never run an executable from PATH or a MONTY_BIN override.
  const fromPackage = createRequire(load.resolve('@pydantic/monty'));
  let suffix = '';
  if (process.platform === 'win32') suffix = '-msvc';

  if (process.platform === 'linux') {
    const report = process.report.getReport() as {
      header: {glibcVersionRuntime?: string};
    };

    suffix = report.header.glibcVersionRuntime ? '-gnu' : '-musl';
  }

  const exe = process.platform === 'win32' ? 'monty.exe' : 'monty';
  const binaryPath = fromPackage.resolve(
    `@pydantic/monty-${process.platform}-${process.arch}${suffix}/${exe}`,
  );

  // The native pool spawns the worker outside Electron’s virtual filesystem.
  return {
    monty,
    binaryPath: binaryPath.replace(/app\.asar(?=[\\/])/, 'app.asar.unpacked'),
  };
}

let resolvedRuntime: ReturnType<typeof resolveRuntime> | undefined;

function runtime() {
  return (resolvedRuntime ??= resolveRuntime());
}

export function pythonAvailable(): boolean {
  try {
    return Boolean(runtime().monty.Monty);
  } catch {
    return false;
  }
}

// Share workers, never sessions. Avoid paying process startup and teardown on every model step.
let poolPromise: Promise<import('@pydantic/monty/node').Monty> | undefined;
const maxProcesses = 2;
const waiting: (() => void)[] = [];
let active = 0;
let idle: NodeJS.Timeout | undefined;

// Approvals can outlast Monty's checkout timeout. Wait here under the caller's
// abort signal instead of entering native checkout while both workers are busy.
async function acquireWorker(signal: AbortSignal) {
  signal.throwIfAborted();

  if (active < maxProcesses) {
    clearTimeout(idle);
    active++;

    return;
  }

  return new Promise<void>((resolve, reject) => {
    const grant = () => {
      signal.removeEventListener('abort', cancel);
      resolve();
    };

    const cancel = () => {
      waiting.splice(waiting.indexOf(grant), 1);
      reject(signal.reason);
    };

    waiting.push(grant);
    signal.addEventListener('abort', cancel, {once: true});
  });
}

function releaseWorker() {
  const next = waiting.shift();
  if (next) return next();
  if (--active !== 0) return;
  idle = setTimeout(() => {
    const closing = poolPromise;
    poolPromise = undefined;
    void closing?.then(pool => pool.close()).catch(() => {});
  }, 10_000);

  idle.unref();
}

export async function runPython(
  code: string,
  state: object,
  fs: Reads,
  signal: AbortSignal,
  log: (text: string) => void,
  metrics: ReplMetrics = {},
): Promise<unknown> {
  const initStart = performance.now();
  await acquireWorker(signal);

  try {
    signal.throwIfAborted();
    // Cold means creating the shared pool, not an individual worker process.
    metrics.coldStart = !poolPromise;
    const {
      monty: {Monty, FunctionSnapshot, MontyComplete, MontyRuntimeError},
      binaryPath,
    } = runtime();

    poolPromise ??= Monty.create({
      maxProcesses,
      binaryPath,
      checkoutTimeout: 5,
    }).catch(error => {
      poolPromise = undefined;
      throw error;
    });

    const pool = await poolPromise;
    signal.throwIfAborted();
    const session = await pool.checkout({
      limits: {
        maxMemory: 16 * 1024 * 1024,
        maxFeedDurationSecs: 3,
        maxSuspensions: 256,
        maxTotalSleepSecs: 0,
      },
    });

    try {
      const previous = snapshots.get(state);
      if (previous) await session.loadSession(previous);
      metrics.stateRestored = previous !== undefined;
      metrics.initMs = Math.round(performance.now() - initStart);
      signal.throwIfAborted();
      let remaining = 16_384;
      let step = await session.feedStart(code, {
        printCallback: (_, text) => {
          if (remaining > 0) log(text.slice(0, remaining));
          remaining -= text.length;
        },
      });

      // Pause Python while Werk authorizes and performs each read. No OS mounts or shell.
      while (!(step instanceof MontyComplete)) {
        signal.throwIfAborted();

        if (
          !(step instanceof FunctionSnapshot) ||
          step.isOsFunction ||
          Object.keys(step.kwargs).length
        ) {
          throw new Error(
            'Unsupported Python operation. Use positional read, ls or grep, or JavaScript instead.',
          );
        }

        const value = await lookup(fs, step.functionName, step.args);
        signal.throwIfAborted();
        step = await step.resume(value);
      }

      const snapshot = await session.dump();
      signal.throwIfAborted();
      if (snapshot.byteLength > 2 * 1024 * 1024)
        throw new Error('Python state exceeds 2 MiB. Keep smaller variables.');
      snapshots.set(state, snapshot);
      metrics.stateBytes = snapshot.byteLength;

      return step.output;
    } catch (error) {
      if (
        error instanceof MontyRuntimeError &&
        error.exception.typeName === 'TimeoutError' &&
        error.exception.message.startsWith('feed time limit exceeded:')
      ) {
        metrics.deadlineExceeded = true;
      }

      throw error;
    } finally {
      await session.close();
    }
  } finally {
    releaseWorker();
  }
}

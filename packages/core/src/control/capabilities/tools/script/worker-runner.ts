import {serialize as v8Serialize} from 'node:v8';
import {Worker} from 'node:worker_threads';

import type {
  ScriptWorkerExitReason,
  ScriptWorkerMetrics,
} from '@n8n-werk/protocol';

import type {PausableTimeout, PausableTimeoutSnapshot} from './vm-helpers.ts';

interface SerializedError {
  name: string;
  message: string;
  stack?: string;
  code?: string | number;
}

interface WorkerHeapSnapshot {
  heapUsedMb: number;
  heapTotalMb: number;
}

type WorkerToHostMessage =
  | {type: 'started'}
  | {
      type: 'rpc';
      id: number;
      target: 'fs' | 'sh' | 'bg' | 'history' | 'call';
      method?: string;
      args: unknown[];
    }
  | {type: 'log'; line: string}
  | {
      type: 'done';
      result: unknown;
      state: Record<string, unknown>;
      deletedKeys: string[];
      heap?: WorkerHeapSnapshot;
    }
  | {
      type: 'error';
      error: SerializedError;
      state?: Record<string, unknown>;
      deletedKeys?: string[];
      heap?: WorkerHeapSnapshot;
      uncaughtAsync?: boolean;
    };

interface WorkerStartPayload {
  code: string;
  timeoutMs: number;
  cwd: string;
  initialState: Record<string, unknown>;
  hasHistory: boolean;
  namespaces: string[];
  clockSab: SharedArrayBuffer | null;
  clockEpoch: number;
  deadlineMarginMs: number;
}

type HostToWorkerMessage =
  | {type: 'start'; payload: WorkerStartPayload}
  | {type: 'rpc-ok'; id: number; value: unknown}
  | {type: 'rpc-err'; id: number; error: SerializedError};

interface WorkerScriptHandlers {
  fs: Record<string, (...args: never[]) => Promise<unknown>>;
  sh: (...args: never[]) => Promise<unknown>;
  bg: Record<string, (...args: never[]) => Promise<unknown>>;
  history?: Record<string, (...args: never[]) => Promise<unknown>>;
  call: (
    namespace: string,
    tool: string,
    args?: Record<string, unknown>,
  ) => Promise<unknown>;
}

/**
 * V8 heap ceilings per script worker.
 * These are caps, not pre-allocated memory: normal scripts stay at ~15 MB RSS,
 * heavy legitimate workloads (large JSON/log/MCP pages in state) have generous headroom,
 * and runaway allocations terminate only the worker instead of OOM-killing the host.
 */
const DEFAULT_MAX_OLD_GENERATION_MB = 512;
const DEFAULT_MAX_YOUNG_GENERATION_MB = 64;

interface RunInIsolatedWorkerOptions {
  code: string;
  timeoutMs: number;
  cwd: string;
  state: Record<string, unknown>;
  namespaces: readonly string[];
  handlers: WorkerScriptHandlers;
  onLog: (line: string) => void;
  signal: AbortSignal;
  timeoutControl?: PausableTimeout;
  /** Unref the worker so background scripts do not keep the host process alive on shutdown. */
  unref?: boolean;
  /** Override V8 old-generation heap cap in MB (defaults to 512 MB). */
  maxOldGenerationSizeMb?: number;
  /** Reserve subtracted from `remainingMs()` so callers match `sh()`'s deadline margin. */
  deadlineMarginMs?: number;
  /** Returns true when `signal` aborted specifically because `timeout_ms` elapsed. */
  isTimedOut?: () => boolean;
  /** Receives worker heap, startup latency, warm-spare hit, and exit reason once settled. */
  onMetrics?: (metrics: ScriptWorkerMetrics) => void;
}

/**
 * Pure-JS worker bootstrap executed via `new Worker(code, { eval: true, execArgv: [] })`.
 * Runs the user script inside a `node:vm` context on its own V8 isolate and OS thread so
 * uncaught timer exceptions or post-`await` infinite loops can never crash or freeze the host.
 */
const IDLE_SPARE_TTL_MS = 60_000;

let spareWorker: Worker | undefined;
let spareIdleTimer: ReturnType<typeof setTimeout> | undefined;

const WORKER_BOOTSTRAP = `'use strict';
const { parentPort } = require('node:worker_threads');
const { Script, createContext } = require('node:vm');
const { stripTypeScriptTypes } = require('node:module');
const v8 = require('node:v8');

let started = false;
let settled = false;
let VmErrorCtor = Error;
let initialStateKeys = new Set();
const initialKeyBytes = new Map();
const accessedStateKeys = new Set();
const deletedStateKeys = new Set();
let rawState = Object.create(null);
let logCount = 0;

function safeToString(val) {
  try {
    return String(val);
  } catch {
    return '[Unprintable value]';
  }
}

function serializeError(err) {
  if (err && typeof err === 'object') {
    let name = 'Error';
    let message;
    let stack;
    let code;
    try { if (typeof err.name === 'string' && err.name) name = err.name; } catch {}
    try { message = typeof err.message === 'string' ? err.message : safeToString(err); } catch { message = '[Unprintable error]'; }
    try { if (typeof err.stack === 'string') stack = err.stack; } catch {}
    try { if (typeof err.code === 'string' || typeof err.code === 'number') code = err.code; } catch {}
    return { name, message, stack, code };
  }
  return { name: 'Error', message: safeToString(err) };
}

function deserializeError(info) {
  const message = info && typeof info.message === 'string' ? info.message : safeToString(info);
  const err = new VmErrorCtor(message);
  if (info && typeof info.name === 'string' && info.name) err.name = info.name;
  if (info && (typeof info.code === 'string' || typeof info.code === 'number')) err.code = info.code;
  if (info && typeof info.stack === 'string') err.stack = info.stack;
  return err;
}

function snapshotState(stateObj) {
  const out = {};
  for (const key of Object.keys(stateObj)) {
    const isInitial = initialStateKeys.has(key);
    if (isInitial && !accessedStateKeys.has(key)) continue;
    const val = stateObj[key];
    if (isInitial) {
      const prev = initialKeyBytes.get(key);
      if (prev) {
        try {
          if (prev.equals(v8.serialize(val))) continue;
        } catch {
          // Value is no longer serializable; fall through to clone check.
        }
      }
    }
    try {
      out[key] = structuredClone(val);
    } catch {
      // Skip non-cloneable entries (e.g. functions, promises, symbols).
    }
  }
  const deletedKeys = [];
  for (const key of deletedStateKeys) {
    if (!(key in stateObj)) deletedKeys.push(key);
  }
  return { state: out, deletedKeys };
}

function sanitizeForClone(value, seen) {
  if (value === null || value === undefined) return value;
  const t = typeof value;
  if (t === 'boolean' || t === 'number' || t === 'string' || t === 'bigint') return value;
  if (t === 'function' || t === 'symbol') return undefined;
  try {
    return structuredClone(value);
  } catch {
    // Fall through to recursive sanitization.
  }
  if (!seen) seen = new WeakSet();
  if (seen.has(value)) return '[Circular]';
  seen.add(value);
  if (Array.isArray(value)) {
    return value.map(item => sanitizeForClone(item, seen));
  }
  const out = {};
  for (const key of Object.keys(value)) {
    const v = sanitizeForClone(value[key], seen);
    if (v !== undefined) out[key] = v;
  }
  return out;
}

function createStateProxy(targetObj) {
  return new Proxy(targetObj, {
    get(target, prop, receiver) {
      if (typeof prop === 'string') accessedStateKeys.add(prop);
      return Reflect.get(target, prop, receiver);
    },
    set(target, prop, value, receiver) {
      if (typeof prop === 'string') {
        accessedStateKeys.add(prop);
        deletedStateKeys.delete(prop);
      }
      return Reflect.set(target, prop, value, receiver);
    },
    deleteProperty(target, prop) {
      if (typeof prop === 'string' && initialStateKeys.has(prop)) {
        deletedStateKeys.add(prop);
      }
      return Reflect.deleteProperty(target, prop);
    },
    defineProperty(target, prop, descriptor) {
      if (typeof prop === 'string') {
        accessedStateKeys.add(prop);
        deletedStateKeys.delete(prop);
      }
      return Reflect.defineProperty(target, prop, descriptor);
    },
  });
}

function readHeapSnapshot() {
  try {
    const stats = v8.getHeapStatistics();
    return {
      heapUsedMb: Math.round((stats.used_heap_size / (1024 * 1024)) * 10) / 10,
      heapTotalMb: Math.round((stats.total_heap_size / (1024 * 1024)) * 10) / 10,
    };
  } catch {
    return undefined;
  }
}

function sendDone(result) {
  if (settled) return;
  settled = true;
  try {
    const snap = snapshotState(rawState);
    const heap = readHeapSnapshot();
    try {
      parentPort.postMessage({
        type: 'done',
        result,
        state: snap.state,
        deletedKeys: snap.deletedKeys,
        heap,
      });
    } catch {
      parentPort.postMessage({
        type: 'done',
        result: sanitizeForClone(result),
        state: snap.state,
        deletedKeys: snap.deletedKeys,
        heap,
      });
    }
    parentPort.close();
  } catch (err) {
    settled = false;
    sendError(err, false);
  }
}

function sendError(err, uncaughtAsync) {
  if (settled) return;
  settled = true;
  const heap = readHeapSnapshot();
  let snap;
  try {
    snap = snapshotState(rawState);
  } catch {
    snap = undefined;
  }
  try {
    parentPort.postMessage({
      type: 'error',
      error: serializeError(err),
      state: snap ? snap.state : undefined,
      deletedKeys: snap ? snap.deletedKeys : undefined,
      heap,
      uncaughtAsync: Boolean(uncaughtAsync),
    });
  } catch {
    try {
      parentPort.postMessage({
        type: 'error',
        error: { name: 'Error', message: safeToString(err) },
        heap,
        uncaughtAsync: Boolean(uncaughtAsync),
      });
    } catch {
      parentPort.postMessage({
        type: 'error',
        error: { name: 'Error', message: 'Script failed' },
        uncaughtAsync: Boolean(uncaughtAsync),
      });
    }
  }
  parentPort.close();
}

process.on('uncaughtException', err => sendError(err, true));
process.on('unhandledRejection', err => sendError(err, true));

let nextRpcId = 1;
const pending = new Map();

function rpc(target, method, args) {
  const p = new Promise((resolve, reject) => {
    const id = nextRpcId++;
    pending.set(id, { resolve, reject });
    try {
      parentPort.postMessage({ type: 'rpc', id, target, method, args });
    } catch (err) {
      pending.delete(id);
      reject(deserializeError(serializeError(err)));
    }
  });
  return p;
}

function makeRpcApi(target, methods) {
  const api = Object.create(null);
  for (const m of methods) {
    api[m] = (...args) => rpc(target, m, args);
  }
  return Object.freeze(api);
}

function logFn(...args) {
  if (logCount >= 200) return;
  logCount++;
  const line = args
    .map(a => {
      if (typeof a === 'string') return a;
      try {
        return JSON.stringify(a);
      } catch {
        return safeToString(a);
      }
    })
    .join(' ');
  parentPort.postMessage({ type: 'log', line });
}

const fsApi = makeRpcApi('fs', [
  'list',
  'read',
  'readRanges',
  'readImage',
  'search',
  'edit',
  'multiEdit',
  'batchEdit',
  'write',
]);

const bgApi = makeRpcApi('bg', ['list', 'status', 'wait', 'stop']);
const historyApiBase = makeRpcApi('history', ['list', 'search', 'read']);
const callFn = (namespace, tool, args) => rpc('call', undefined, [namespace, tool, args]);
const shFn = (...args) => rpc('sh', undefined, args);

function compileScript(wrapped) {
  try {
    return new Script(wrapped, { filename: 'run_script.js' });
  } catch (err) {
    if (!(err instanceof SyntaxError)) throw err;
    try {
      const stripped = stripTypeScriptTypes(wrapped, { mode: 'strip' });
      return new Script(stripped, { filename: 'run_script.js' });
    } catch {
      throw err;
    }
  }
}

function runScript(payload) {
  rawState = Object.assign(Object.create(null), payload.initialState || {});
  initialStateKeys = new Set(Object.keys(rawState));
  initialKeyBytes.clear();
  for (const key of initialStateKeys) {
    try {
      initialKeyBytes.set(key, v8.serialize(rawState[key]));
    } catch {
      // Ignore if baseline cannot be serialized.
    }
  }
  const state = createStateProxy(rawState);

  const clockView = payload.clockSab ? new Int32Array(payload.clockSab) : null;
  const clockEpoch = payload.clockEpoch;
  const deadlineMarginMs = payload.deadlineMarginMs || 0;

  function remainingMs() {
    if (!clockView) return Infinity;
    let seq1, rem, baseOff, status, seq2;
    do {
      seq1 = Atomics.load(clockView, 0);
      if ((seq1 & 1) !== 0) {
        seq2 = -1;
        continue;
      }
      rem = Atomics.load(clockView, 1);
      baseOff = Atomics.load(clockView, 2);
      status = Atomics.load(clockView, 3);
      seq2 = Atomics.load(clockView, 0);
    } while (seq1 !== seq2);
    if (rem < 0) return Infinity;
    if (status === 2) return 0;
    if (status === 1) return Math.max(0, Math.floor(rem - deadlineMarginMs));
    const elapsed = (Date.now() - clockEpoch) - baseOff;
    return Math.max(0, Math.floor(rem - elapsed - deadlineMarginMs));
  }

  const globals = Object.assign(Object.create(null), {
    call: callFn,
    fs: fsApi,
    sh: shFn,
    bg: bgApi,
    ...(payload.hasHistory ? { history: historyApiBase } : {}),
    state,
    cwd: payload.cwd,
    log: logFn,
    remainingMs,
    setTimeout,
    clearTimeout,
    Buffer,
    atob,
    btoa,
    TextEncoder,
    TextDecoder,
    URL,
    URLSearchParams,
    structuredClone,
    console: Object.freeze(
      Object.assign(Object.create(null), {
        log: logFn,
        warn: logFn,
        error: logFn,
      }),
    ),
  });

  for (const name of payload.namespaces || []) {
    if (/^[a-zA-Z_$][a-zA-Z0-9_$]*$/.test(name) && !(name in globals)) {
      globals[name] = new Proxy(Object.create(null), {
        get(_target, prop) {
          if (typeof prop !== 'string') return undefined;
          return args => callFn(name, prop, args ?? {});
        },
      });
    }
  }

  try {
    parentPort.postMessage({ type: 'started' });
    const vmContext = createContext(globals);
    VmErrorCtor = new Script('Error').runInContext(vmContext);
    const wrapped = '(async () => {\\n' + payload.code + '\\n})()';
    const script = compileScript(wrapped);
    const promise = script.runInContext(vmContext, {
      timeout: Math.min(payload.timeoutMs, 5_000),
    });
    Promise.resolve(promise).then(sendDone, err => sendError(err, false));
  } catch (err) {
    sendError(err, false);
  }
}

parentPort.on('message', msg => {
  if (!msg || typeof msg !== 'object') return;
  if (msg.type === 'start') {
    if (started) return;
    started = true;
    runScript(msg.payload);
    return;
  }
  const entry = pending.get(msg.id);
  if (!entry) return;
  pending.delete(msg.id);
  if (msg.type === 'rpc-ok') {
    entry.resolve(msg.value);
  } else {
    entry.reject(deserializeError(msg.error));
  }
});
`;

function safeHostString(value: unknown): string {
  try {
    return String(value);
  } catch {
    return '[Unprintable value]';
  }
}

function serializeHostError(err: unknown): SerializedError {
  if (err && typeof err === 'object') {
    const e = err as {
      name?: unknown;
      message?: unknown;
      stack?: unknown;
      code?: unknown;
    };

    let name = 'Error';
    let message = '[Unprintable error]';
    let stack: string | undefined;
    let code: string | number | undefined;

    try {
      if (typeof e.name === 'string' && e.name) name = e.name;
    } catch {
      // Ignore throwing getter.
    }

    try {
      message = typeof e.message === 'string' ? e.message : safeHostString(err);
    } catch {
      // Ignore throwing getter.
    }

    try {
      if (typeof e.stack === 'string') stack = e.stack;
    } catch {
      // Ignore throwing getter.
    }

    try {
      if (typeof e.code === 'string' || typeof e.code === 'number') {
        code = e.code;
      }
    } catch {
      // Ignore throwing getter.
    }

    return {
      name,
      message,
      ...(stack !== undefined ? {stack} : {}),
      ...(code !== undefined ? {code} : {}),
    };
  }

  return {name: 'Error', message: safeHostString(err)};
}

function reconstructError(info: SerializedError): Error {
  const err = new Error(info.message);
  if (info.name) err.name = info.name;
  if (info.stack) err.stack = info.stack;

  if (info.code !== undefined) {
    (err as Error & {code?: string | number}).code = info.code;
  }

  return err;
}

/**
 * Clones cloneable own enumerable keys of `state` within `maxBytes` so deserialization
 * inside the worker can never exceed its V8 heap cap and abort the host process.
 */
function cloneInitialState(
  state: Record<string, unknown>,
  maxBytes: number,
): Record<string, unknown> {
  const cloned: Record<string, unknown> = {};
  let totalBytes = 0;

  for (const key of Object.keys(state)) {
    try {
      const val = state[key];
      const size = v8Serialize(val).byteLength;
      if (totalBytes + size > maxBytes) continue;
      cloned[key] = structuredClone(val);
      totalBytes += size;
    } catch {
      // Skip non-cloneable entries.
    }
  }

  return cloned;
}

/** Applies only the worker's touched/added/deleted state keys back onto `sessionState` in place. */
function applyStateSnapshot(
  target: Record<string, unknown>,
  snapshot: Record<string, unknown>,
  deletedKeys: readonly string[] = [],
): void {
  for (const key of deletedKeys) {
    delete target[key];
  }

  for (const key of Object.keys(snapshot)) {
    target[key] = snapshot[key];
  }
}

function sanitizeHostValue(value: unknown, seen?: WeakSet<object>): unknown {
  if (value === null || value === undefined) return value;
  const t = typeof value;

  if (t === 'boolean' || t === 'number' || t === 'string' || t === 'bigint') {
    return value;
  }

  if (t === 'function' || t === 'symbol') return undefined;

  try {
    return structuredClone(value);
  } catch {
    // Fall through to recursive sanitization.
  }

  const visited = seen ?? new WeakSet<object>();
  const obj = value as object;
  if (visited.has(obj)) return '[Circular]';
  visited.add(obj);

  if (Array.isArray(value)) {
    return value.map(item => sanitizeHostValue(item, visited));
  }

  const out: Record<string, unknown> = {};

  for (const key of Object.keys(obj)) {
    const v = sanitizeHostValue((obj as Record<string, unknown>)[key], visited);
    if (v !== undefined) out[key] = v;
  }

  return out;
}

function clearSpareTimer(): void {
  if (spareIdleTimer) {
    clearTimeout(spareIdleTimer);
    spareIdleTimer = undefined;
  }
}

function spawnVirginWorker(
  maxOldGenerationSizeMb = DEFAULT_MAX_OLD_GENERATION_MB,
): Worker {
  return new Worker(WORKER_BOOTSTRAP, {
    eval: true,
    execArgv: [],
    resourceLimits: {
      maxOldGenerationSizeMb,
      maxYoungGenerationSizeMb: Math.min(
        DEFAULT_MAX_YOUNG_GENERATION_MB,
        maxOldGenerationSizeMb,
      ),
    },
  });
}

function warmSpare(): void {
  if (spareWorker) return;

  let w: Worker;

  try {
    w = spawnVirginWorker();
  } catch {
    return;
  }

  // Never keep the host process alive for an idle spare worker.
  w.unref();

  const drop = () => {
    if (spareWorker === w) {
      spareWorker = undefined;
      clearSpareTimer();
    }
  };

  w.on('error', drop);
  w.on('exit', drop);

  spareWorker = w;
  clearSpareTimer();
  spareIdleTimer = setTimeout(() => {
    if (spareWorker === w) {
      spareWorker = undefined;
      spareIdleTimer = undefined;
      void w.terminate();
    }
  }, IDLE_SPARE_TTL_MS);

  spareIdleTimer.unref();
}

function scheduleWarmSpare(): void {
  if (spareWorker) return;
  const t = setTimeout(warmSpare, 0);
  t.unref();
}

function acquireWorker(
  unref: boolean,
  maxOldGenerationSizeMb?: number,
): {worker: Worker; warm: boolean} {
  const customLimit =
    maxOldGenerationSizeMb !== undefined &&
    maxOldGenerationSizeMb !== DEFAULT_MAX_OLD_GENERATION_MB;

  if (!customLimit && spareWorker) {
    const w = spareWorker;
    spareWorker = undefined;
    clearSpareTimer();
    w.removeAllListeners('error');
    w.removeAllListeners('exit');

    if (!unref) {
      w.ref();
    }

    return {worker: w, warm: true};
  }

  const w = spawnVirginWorker(maxOldGenerationSizeMb);

  if (unref) {
    w.unref();
  }

  return {worker: w, warm: false};
}

export function runInIsolatedWorker(
  opts: RunInIsolatedWorkerOptions,
): Promise<unknown> {
  if (opts.signal.aborted) {
    return Promise.reject(new Error('run_script aborted'));
  }

  const heapLimitMb =
    opts.maxOldGenerationSizeMb ?? DEFAULT_MAX_OLD_GENERATION_MB;

  // Keep serialized payloads well below the worker's V8 heap ceiling to prevent fatal deserialization OOM.
  const maxMessageBytes =
    Math.max(8, Math.floor(heapLimitMb * 0.25)) * 1024 * 1024;

  const initialState = cloneInitialState(opts.state, maxMessageBytes);

  const clockEpoch = Date.now();
  const clockSab = opts.timeoutControl ? new SharedArrayBuffer(16) : null;
  const clockView = clockSab ? new Int32Array(clockSab) : null;

  const writeClock = (snap: PausableTimeoutSnapshot) => {
    if (!clockView) return;
    const seq = Atomics.load(clockView, 0);
    Atomics.store(clockView, 0, seq + 1);
    Atomics.store(
      clockView,
      1,
      Number.isFinite(snap.remaining)
        ? Math.max(0, Math.min(0x7fffffff, Math.floor(snap.remaining)))
        : -1,
    );

    Atomics.store(
      clockView,
      2,
      Math.max(
        -0x7fffffff,
        Math.min(0x7fffffff, Math.floor(snap.startedAt - clockEpoch)),
      ),
    );

    const statusCode =
      snap.status === 'stopped' ? 2 : Number(snap.status === 'paused');

    Atomics.store(clockView, 3, statusCode);

    Atomics.store(clockView, 0, seq + 2);
  };

  let unsubscribeClock: (() => void) | undefined;

  if (opts.timeoutControl) {
    writeClock(opts.timeoutControl.snapshot());
    unsubscribeClock = opts.timeoutControl.onStateChange(writeClock);
  }

  return new Promise<unknown>((resolve, reject) => {
    let settled = false;
    let terminated = false;

    const acquireStartedAt = performance.now();
    let startMs: number | undefined;
    let metricsEmitted = false;

    const {worker, warm} = acquireWorker(
      Boolean(opts.unref),
      opts.maxOldGenerationSizeMb,
    );

    const emitMetrics = (
      exitReason: ScriptWorkerExitReason,
      heap?: WorkerHeapSnapshot,
    ) => {
      if (metricsEmitted || !opts.onMetrics) return;
      metricsEmitted = true;
      const measuredStartMs =
        startMs ??
        Math.max(
          0,
          Math.round((performance.now() - acquireStartedAt) * 10) / 10,
        );

      opts.onMetrics({
        ...(heap
          ? {heapUsedMb: heap.heapUsedMb, heapTotalMb: heap.heapTotalMb}
          : {}),
        warm,
        startMs: measuredStartMs,
        exitReason,
      });
    };

    const cleanup = () => {
      unsubscribeClock?.();
      unsubscribeClock = undefined;
      opts.signal.removeEventListener('abort', onAbort);

      if (!terminated) {
        terminated = true;
        void worker.terminate();
      }

      scheduleWarmSpare();
    };

    const finishResolve = (value: unknown, heap?: WorkerHeapSnapshot) => {
      if (settled) return;
      settled = true;
      emitMetrics('ok', heap);
      cleanup();
      resolve(value);
    };

    const finishReject = (
      err: Error,
      exitReason: ScriptWorkerExitReason,
      heap?: WorkerHeapSnapshot,
    ) => {
      if (settled) return;
      settled = true;
      emitMetrics(exitReason, heap);
      cleanup();
      reject(err);
    };

    const onAbort = () => {
      if (terminated) return;
      terminated = true;
      unsubscribeClock?.();
      unsubscribeClock = undefined;
      emitMetrics(opts.isTimedOut?.() ? 'timeout' : 'aborted');
      // Terminate the worker asynchronously so timeoutRace (which resolves right after runAbort.abort())
      // can win Promise.race on timeout, while immediately interrupting any synchronous loop in the worker.
      void worker.terminate().finally(() => {
        if (!settled) {
          settled = true;
          reject(new Error('run_script aborted'));
        }
      });
    };

    opts.signal.addEventListener('abort', onAbort, {once: true});

    const postToWorker = (msg: HostToWorkerMessage) => {
      if (settled || terminated) return;

      if (msg.type === 'rpc-ok') {
        try {
          const bytes = v8Serialize(msg.value).byteLength;

          if (bytes > maxMessageBytes) {
            worker.postMessage({
              type: 'rpc-err',
              id: msg.id,
              error: {
                name: 'RangeError',
                message: `RPC result (${Math.round(bytes / (1024 * 1024))} MB) exceeds script worker memory limit`,
              },
            });

            return;
          }
        } catch {
          // Non-cloneable value; fall through to postMessage + sanitizeHostValue fallback.
        }
      }

      try {
        worker.postMessage(msg);
      } catch (err) {
        if (settled || terminated) return;

        if (msg.type === 'rpc-ok') {
          try {
            const sanitized = sanitizeHostValue(msg.value);

            if (v8Serialize(sanitized).byteLength > maxMessageBytes) {
              worker.postMessage({
                type: 'rpc-err',
                id: msg.id,
                error: {
                  name: 'RangeError',
                  message: 'RPC result exceeds script worker memory limit',
                },
              });

              return;
            }

            worker.postMessage({
              type: 'rpc-ok',
              id: msg.id,
              value: sanitized,
            });
          } catch {
            try {
              worker.postMessage({
                type: 'rpc-err',
                id: msg.id,
                error: serializeHostError(err),
              });
            } catch {
              // Worker already terminated.
            }
          }
        }
      }
    };

    const dispatchRpc = async (
      target: 'fs' | 'sh' | 'bg' | 'history' | 'call',
      method: string | undefined,
      args: unknown[],
    ): Promise<unknown> => {
      if (target === 'sh') {
        return opts.handlers.sh(...(args as never[]));
      }

      if (target === 'call') {
        const [ns, tool, toolArgs] = args as [
          string,
          string,
          Record<string, unknown> | undefined,
        ];

        return opts.handlers.call(ns, tool, toolArgs);
      }

      let group:
        | Record<string, (...args: never[]) => Promise<unknown>>
        | undefined;

      if (target === 'fs') {
        group = opts.handlers.fs;
      } else if (target === 'bg') {
        group = opts.handlers.bg;
      } else {
        group = opts.handlers.history;
      }

      const fn = method && group ? group[method] : undefined;

      if (typeof fn !== 'function') {
        throw new Error(`Unknown RPC method ${target}.${String(method)}`);
      }

      return fn(...(args as never[]));
    };

    worker.on('message', (msg: WorkerToHostMessage) => {
      if (settled || terminated) return;

      if (msg.type === 'started') {
        if (startMs === undefined) {
          startMs = Math.max(
            0,
            Math.round((performance.now() - acquireStartedAt) * 10) / 10,
          );
        }

        return;
      }

      if (msg.type === 'log') {
        opts.onLog(msg.line);

        return;
      }

      if (msg.type === 'done') {
        applyStateSnapshot(opts.state, msg.state, msg.deletedKeys);
        finishResolve(msg.result, msg.heap);

        return;
      }

      if (msg.type === 'error') {
        if (msg.state) {
          applyStateSnapshot(opts.state, msg.state, msg.deletedKeys);
        }

        const isSyncTimeout =
          msg.error.code === 'ERR_SCRIPT_EXECUTION_TIMEOUT' ||
          /Script execution timed out/i.test(msg.error.message);

        let reason: ScriptWorkerExitReason = 'error';

        if (isSyncTimeout) {
          reason = 'timeout';
        } else if (msg.uncaughtAsync) {
          reason = 'uncaught_async';
        }

        finishReject(reconstructError(msg.error), reason, msg.heap);

        return;
      }

      if (msg.type === 'rpc') {
        void dispatchRpc(msg.target, msg.method, msg.args).then(
          value => postToWorker({type: 'rpc-ok', id: msg.id, value}),
          err =>
            postToWorker({
              type: 'rpc-err',
              id: msg.id,
              error: serializeHostError(err),
            }),
        );
      }
    });

    worker.on('error', err => {
      const error = err instanceof Error ? err : new Error(String(err));
      const code = (err as {code?: unknown})?.code;
      const isOom =
        code === 'ERR_WORKER_OUT_OF_MEMORY' ||
        /heap limit|out of memory/i.test(error.message);

      finishReject(error, isOom ? 'oom' : 'error');
    });

    worker.on('exit', code => {
      if (!settled) {
        let exitReason: ScriptWorkerExitReason = 'error';

        if (opts.signal.aborted) {
          exitReason = opts.isTimedOut?.() ? 'timeout' : 'aborted';
        }

        finishReject(
          opts.signal.aborted
            ? new Error('run_script aborted')
            : new Error(`Script worker exited unexpectedly (code ${code})`),
          exitReason,
        );
      }
    });

    // Unref after attaching listeners (adding a 'message' listener re-refs the port).
    if (opts.unref) {
      worker.unref();
    }

    postToWorker({
      type: 'start',
      payload: {
        code: opts.code,
        timeoutMs: opts.timeoutMs,
        cwd: opts.cwd,
        initialState,
        hasHistory: Boolean(opts.handlers.history),
        namespaces: [...opts.namespaces],
        clockSab,
        clockEpoch,
        deadlineMarginMs: opts.deadlineMarginMs ?? 0,
      },
    });
  });
}

import {LruMap} from '../lib/lru-map';

/**
 * A file the agent mentioned, once resolved in the open project checkout.
 */
export interface FoundFile {
  target: string;
  folder: string;
  relative: string;
  dir?: boolean;
}

export type FindFileHit = Omit<FoundFile, 'target'> | null;
export type FindFilesBatchResult =
  | FindFileHit[]
  | {hits: FindFileHit[]; cacheable: boolean};
export type FindFilesBatchFn = (
  paths: string[],
  scope: string,
) => Promise<FindFilesBatchResult>;

interface CacheEntry {
  found: FoundFile | null;
  at: number;
}

export interface PeekFileResult {
  /** Best cached match to render immediately (even if stale, to avoid flashing back to raw text). */
  found: FoundFile | null;
  /** True when every candidate needed to decide is cached and fresh, so no host lookup is needed. */
  fresh: boolean;
}

export interface ResolveFileOptions {
  signal?: AbortSignal;
  now?: () => number;
}

interface LookupOutcome {
  hit: FindFileHit;
  cacheable: boolean;
}

interface PendingResolver {
  resolve: (outcome: LookupOutcome) => void;
  reject: (err: unknown) => void;
}

interface PendingBatch {
  paths: string[];
  resolvers: Map<string, PendingResolver[]>;
  findFiles: FindFilesBatchFn;
}

const MAX_CACHED_LOOKUPS = 4000;
/** Matches the protocol cap on `findFiles` so large transcripts still flush cleanly. */
export const MAX_FIND_FILES_BATCH = 256;
/** Existing project files rarely vanish mid-session; revalidating after a minute keeps chips flash-free. */
export const POSITIVE_TTL_MS = 60_000;
/** Shorter TTL for misses so a file created mid-session becomes clickable promptly. */
export const NEGATIVE_TTL_MS = 10_000;

const cache = new LruMap<string, CacheEntry>(MAX_CACHED_LOOKUPS);
const inflight = new Map<string, Promise<FoundFile | null>>();
const pendingBatches = new Map<string, PendingBatch>();
let activeScope: string | null | undefined;

/** Tracks the active checkout scope so stale lookups never write into another checkout's cache. */
export function setActiveFileScope(scope: string | null): void {
  activeScope = scope;
}

/** Whether `scope` still matches the active checkout (true when no scope tracker is installed). */
export function isActiveFileScope(scope: string): boolean {
  return activeScope === undefined || activeScope === scope;
}

const keyOf = (scope: string, candidate: string) => `${scope}\0${candidate}`;

function isFresh(entry: CacheEntry, now: number): boolean {
  const ttl = entry.found ? POSITIVE_TTL_MS : NEGATIVE_TTL_MS;

  return now - entry.at < ttl;
}

export function sameFoundFile(
  a: FoundFile | null,
  b: FoundFile | null,
): boolean {
  if (a === b) return true;
  if (!a || !b) return false;

  return (
    a.target === b.target &&
    a.folder === b.folder &&
    a.relative === b.relative &&
    Boolean(a.dir) === Boolean(b.dir)
  );
}

/**
 * Synchronously checks cached results for `candidates` in order.
 * Returns the first cached hit immediately (even if stale) so switching threads never flashes raw paths,
 * along with `fresh: false` whenever any earlier or matched candidate needs a background re-check.
 */
export function peekFileCandidates(
  scope: string,
  candidates: readonly string[],
  now = Date.now(),
): PeekFileResult {
  let priorFresh = true;

  for (const candidate of candidates) {
    const entry = cache.get(keyOf(scope, candidate));
    if (!entry) return {found: null, fresh: false};

    const entryFresh = isFresh(entry, now);

    if (entry.found !== null) {
      return {found: entry.found, fresh: priorFresh && entryFresh};
    }

    priorFresh = priorFresh && entryFresh;
  }

  return {found: null, fresh: priorFresh};
}

function flushBatch(scope: string): void {
  const batch = pendingBatches.get(scope);
  if (!batch) return;
  pendingBatches.delete(scope);

  const {paths, resolvers, findFiles} = batch;

  if (!isActiveFileScope(scope)) {
    const err = new Error(
      'File lookup scope no longer matches the active checkout.',
    );

    for (const path of paths) {
      for (const {reject} of resolvers.get(path) ?? []) reject(err);
    }

    return;
  }

  for (let i = 0; i < paths.length; i += MAX_FIND_FILES_BATCH) {
    const chunk = paths.slice(i, i + MAX_FIND_FILES_BATCH);

    void Promise.resolve()
      .then(() => findFiles(chunk, scope))
      .then(
        raw => {
          const hits = Array.isArray(raw) ? raw : raw.hits;
          const cacheable = Array.isArray(raw) ? true : raw.cacheable;

          for (const [j, path] of chunk.entries()) {
            const hit = hits[j] ?? null;

            for (const {resolve} of resolvers.get(path) ?? []) {
              resolve({hit, cacheable});
            }
          }
        },
        err => {
          for (const path of chunk) {
            for (const {reject} of resolvers.get(path) ?? []) reject(err);
          }
        },
      );
  }
}

function enqueueLookup(
  scope: string,
  candidate: string,
  findFiles: FindFilesBatchFn,
): Promise<LookupOutcome> {
  return new Promise<LookupOutcome>((resolve, reject) => {
    let batch = pendingBatches.get(scope);

    if (!batch) {
      batch = {
        paths: [],
        resolvers: new Map(),
        findFiles,
      };

      pendingBatches.set(scope, batch);
      queueMicrotask(() => flushBatch(scope));
    }

    let list = batch.resolvers.get(candidate);

    if (!list) {
      list = [];
      batch.resolvers.set(candidate, list);
      batch.paths.push(candidate);
    }

    list.push({resolve, reject});
  });
}

/**
 * Resolves `candidates` in order against the host, reusing fresh cache entries, deduplicating
 * concurrent in-flight requests, and coalescing uncached lookups from the same microtask into
 * a single batched `findFiles` call bound to `scope`.
 *
 * Aborted lookups stop before issuing subsequent fallback candidates, and rejected batches
 * (e.g. when the host switched checkouts) are never cached.
 */
export async function resolveFileCandidates(
  scope: string,
  candidates: readonly string[],
  findFiles: FindFilesBatchFn,
  options: ResolveFileOptions = {},
): Promise<FoundFile | null> {
  const {signal, now = Date.now} = options;

  for (const candidate of candidates) {
    if (signal?.aborted) return null;

    const key = keyOf(scope, candidate);
    const cached = cache.get(key);

    if (cached && isFresh(cached, now())) {
      if (cached.found !== null) return cached.found;
      continue;
    }

    let pending = inflight.get(key);

    if (!pending) {
      pending = enqueueLookup(scope, candidate, findFiles)
        .then(({hit, cacheable}) => {
          if (!isActiveFileScope(scope)) {
            throw new Error(
              'File lookup scope no longer matches the active checkout.',
            );
          }

          const found = hit ? {...hit, target: candidate} : null;

          if (cacheable) {
            cache.set(key, {found, at: now()});
          }

          return found;
        })
        .finally(() => {
          if (inflight.get(key) === pending) inflight.delete(key);
        });

      inflight.set(key, pending);
    }

    let found: FoundFile | null;

    try {
      found = await pending;
    } catch {
      // Stale checkout or host error: do not cache or advance to fallback candidates.
      return null;
    }

    if (found !== null) return found;
  }

  return null;
}

/** Clears cached, in-flight, and pending batched file lookups (for tests). */
export function clearFileLinkCache(): void {
  cache.clear();
  inflight.clear();
  pendingBatches.clear();
  activeScope = undefined;
}

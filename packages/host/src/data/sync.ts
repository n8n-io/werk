import {createHash} from 'node:crypto';
import {mkdir, readFile, stat, writeFile} from 'node:fs/promises';
import {dirname, join} from 'node:path';

import type {SecretCipher} from '../env';
import {unwrapPlain} from '../key-cipher';
import type {ThreadData} from '../stores/workspace/types';
import {WORKSPACE_COLLECTIONS} from '../stores/workspace/workspace-records';
import {recoverThread} from '../threads/thread-recovery';
import type {BlobStore} from './blob-store';
import {
  DEFAULT_BLOB_PREFIXES,
  isLegacyThreadBlobKey,
  isSafeBlobKey,
  walkBlobFiles,
} from './blob-sync';
import {DOCUMENT_NAMES, LOG_PREFIXES} from './copy-storage';
import {
  dedupeProjectSources,
  mergeProjectRecord,
  preserveProjectPaths,
} from './host-bindings';
import {ThreadMovedError, type ThreadWriter} from './runs/thread-runs';
import type {Storage} from './storage';

/** Target raw JSON size per chunked thread batch (keeps gzipped payloads well under Cloud Run's 32 MiB cap). */
export const SYNC_THREAD_BATCH_BYTES = 2 * 1024 * 1024;
/** Max single thread batch payload accepted by the server (20 MiB uncompressed). */
export const SYNC_MAX_THREAD_BATCH_BYTES = 20 * 1024 * 1024;
/** Max single blob size accepted by `/api/sync/blobs` (25 MiB). */
export const SYNC_MAX_BLOB_BYTES = 25 * 1024 * 1024;
/** Files smaller than this (256 KiB) are packed into gzipped batches via `/api/sync/blobs-batch`. */
export const SYNC_SMALL_BLOB_BYTES = 256 * 1024;
/** Target raw byte size per `/api/sync/blobs-batch` request (~2 MiB before base64 + gzip). */
export const SYNC_BLOB_BATCH_BYTES = 2 * 1024 * 1024;
/** Max total decoded bytes accepted by `/api/sync/blobs-batch` (25 MiB). */
export const SYNC_MAX_BLOB_BATCH_BYTES = 25 * 1024 * 1024;

/** Size and content digest(s) for one blob in a `SyncManifest`. */
export interface SyncBlobMeta {
  size: number;
  sha256?: string;
  md5?: string;
}

/** Compact inventory of one storage + blob directory, used to diff local vs cloud without transferring unchanged data. */
export interface SyncManifest {
  version: 1;
  /** Thread id → `{version, events, updatedAt?}` for every thread in `threadLog`. */
  threads: Record<
    string,
    {version: number; events: number; updatedAt?: number}
  >;
  /** Safe POSIX blob key → `{size, sha256?, md5?}` for every file under `threads/`, `themes/`, `skills/`, `bots/`. */
  blobs: Record<string, SyncBlobMeta>;
  /** Workspace record counts per collection (informational, for progress UI). */
  recordCounts: Record<string, number>;
  /** Deleted record tombstones (`kind -> id -> deletedAt`) so merges never resurrect purged threads/projects. */
  tombstones?: Record<string, Record<string, number>>;
}

/** Portable workspace metadata (records, documents, logs - no thread histories or blobs). */
export interface SyncMeta {
  version: 1;
  collections: Record<string, unknown[]>;
  documents: Record<string, string>;
  logs: Record<string, unknown[]>;
}

/** One chunk of thread histories transferred via `/api/sync/threads`. */
export interface SyncThreadBatch {
  version: 1;
  mode: 'merge' | 'replace';
  /** When true in `merge` mode, equal-length edits (e.g. in-place event patches) overwrite, and shorter revised histories overwrite when `baseEventCounts[id]` matches the destination's current length. */
  preferIncoming?: boolean;
  /** Event count each thread edit started from (threadId -> count), allowing intentional history rewrites without erasing concurrent newer events. */
  baseEventCounts?: Record<string, number>;
  /** `turnsMark` of each thread at `baseEventCounts`: another edit can leave as many events. */
  baseTurns?: Record<string, string>;
  /** The app waits for the turn to end when a thread comes back in `busyIds`. */
  knowsBusy?: boolean;
  threads: Record<string, ThreadData>;
}

/** One chunk of small blobs transferred via `POST /api/sync/blobs-batch` (base64-encoded values). */
export interface SyncBlobBatch {
  version: 1;
  /** Safe POSIX blob key → base64-encoded bytes. */
  blobs: Record<string, string>;
}

/** Summary returned by `POST /api/sync/blobs-batch`. */
export interface SyncBlobBatchResult {
  written: number;
  bytes: number;
}

/** Summary returned by `/api/sync/meta` and `/api/sync/threads`. */
export interface SyncMetaResult {
  records: number;
  documents: number;
  logEntries: number;
  /** The logs whose entries were replaced, e.g. `usage/2026-12.jsonl`; absent from older servers. */
  logStreams?: string[];
}

export interface SyncThreadBatchResult {
  written: number;
  skipped: number;
  writtenIds?: string[];
  skippedIds?: string[];
  unchangedIds?: string[];
  conflictedIds?: string[];
  /** Left alone because a turn is open there. In `conflictedIds` too. */
  busyIds?: string[];
  /** The version there of each thread that is now the same on both sides. */
  versions?: Record<string, number>;
}

/** Threads as `/api/sync/threads/fetch` returns them; an older server sends no versions. */
export interface SyncFetchedThreads {
  version: 1;
  threads: Record<string, ThreadData>;
  versions?: Record<string, number>;
}

/** What tells whether both sides have the same of a thread, without sending it. */
interface SyncThreadMark {
  events: number;
  turns: string;
  version: number;
}

export interface SyncThreadMarks {
  version: 1;
  marks: Record<string, SyncThreadMark>;
}

export const isSafeSyncBlobKey = isSafeBlobKey;

const sha256Hex = (bytes: Uint8Array): string =>
  createHash('sha256').update(bytes).digest('hex');

const md5Hex = (bytes: Uint8Array): string =>
  createHash('md5').update(bytes).digest('hex');

export type BlobStatCache = Map<
  string,
  {mtimeMs: number; size: number; sha256: string}
>;

export function blobsMatch(a: SyncBlobMeta, b: SyncBlobMeta): boolean {
  if (a.size !== b.size) return false;
  if (a.sha256 && b.sha256) return a.sha256 === b.sha256;
  if (a.md5 && b.md5) return a.md5 === b.md5;

  return false;
}

interface Listing {
  documents: {names?(): Promise<string[]>};
  threadLog: {ids?(): Promise<string[]>};
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Merges an incoming (already encrypted for target) `auth.json` into an existing target `auth.json`,
 * filling missing or empty keys without overwriting non-empty target secrets.
 * Returns `null` when nothing changed.
 */
function parseChatGptOAuthBlob(
  raw: string,
  decrypt?: (value: string) => string | undefined,
): {accountId: string; expires: number} | undefined {
  const decoded = unwrapPlain(decrypt?.(raw) ?? raw);
  if (!decoded.startsWith('{')) return undefined;

  try {
    const parsed = JSON.parse(decoded) as Record<string, unknown>;

    if (
      parsed.type === 'chatgpt_oauth' &&
      typeof parsed.access === 'string' &&
      typeof parsed.refresh === 'string' &&
      typeof parsed.accountId === 'string' &&
      typeof parsed.expires === 'number' &&
      Number.isFinite(parsed.expires)
    ) {
      return {accountId: parsed.accountId, expires: parsed.expires};
    }
  } catch {
    // Plain API key or encrypted string.
  }

  return undefined;
}

function isNewerChatGptOAuth(
  existingRaw: string,
  incomingRaw: string,
  decrypt?: (value: string) => string | undefined,
): boolean {
  const existing = parseChatGptOAuthBlob(existingRaw, decrypt);
  const incoming = parseChatGptOAuthBlob(incomingRaw, decrypt);

  return Boolean(
    existing &&
    incoming &&
    existing.accountId === incoming.accountId &&
    incoming.expires > existing.expires,
  );
}

export function mergeAuthJson(
  existingText: string,
  incomingText: string,
  preferIncoming = false,
  decrypt?: (value: string) => string | undefined,
): string | null {
  let existing: unknown;
  let incoming: unknown;

  try {
    existing = JSON.parse(existingText);
  } catch {
    return incomingText;
  }

  try {
    incoming = JSON.parse(incomingText);
  } catch {
    return null;
  }

  if (!isPlainObject(existing)) return incomingText;
  if (!isPlainObject(incoming)) return null;

  const merged: Record<string, unknown> = {...existing};
  let changed = false;

  const mergeStringMap = (field: 'credentials' | 'mcpSecrets' | 'mcpAuth') => {
    const incomingMap = incoming[field];
    if (!isPlainObject(incomingMap)) return;

    const existingMap = isPlainObject(existing[field])
      ? {...existing[field]}
      : {};

    let fieldChanged = false;

    for (const [k, v] of Object.entries(incomingMap)) {
      if (typeof v !== 'string' || v.length === 0) continue;
      const prev = existingMap[k];

      const prevIsNewerChatGpt =
        field === 'credentials' &&
        typeof prev === 'string' &&
        isNewerChatGptOAuth(v, prev, decrypt);

      if (
        !prevIsNewerChatGpt &&
        (typeof prev !== 'string' ||
          prev.length === 0 ||
          (preferIncoming && prev !== v) ||
          (field === 'credentials' && isNewerChatGptOAuth(prev, v, decrypt)))
      ) {
        existingMap[k] = v;
        fieldChanged = true;
      }
    }

    if (fieldChanged) {
      merged[field] = existingMap;
      changed = true;
    }
  };

  mergeStringMap('credentials');
  mergeStringMap('mcpSecrets');
  mergeStringMap('mcpAuth');

  if (isPlainObject(incoming.daytona)) {
    const existingDaytona = isPlainObject(existing.daytona)
      ? {...existing.daytona}
      : {};

    let daytonaChanged = false;

    for (const field of ['apiKey', 'gitToken'] as const) {
      const incomingVal = incoming.daytona[field];
      if (typeof incomingVal !== 'string' || incomingVal.length === 0) continue;
      const prev = existingDaytona[field];

      if (
        typeof prev !== 'string' ||
        prev.length === 0 ||
        (preferIncoming && prev !== incomingVal)
      ) {
        existingDaytona[field] = incomingVal;
        daytonaChanged = true;
      }
    }

    if (daytonaChanged) {
      merged.daytona = existingDaytona;
      changed = true;
    }
  }

  for (const [k, v] of Object.entries(incoming)) {
    if (
      k === 'credentials' ||
      k === 'mcpSecrets' ||
      k === 'mcpAuth' ||
      k === 'daytona'
    ) {
      continue;
    }

    if (
      (merged[k] === undefined || (preferIncoming && merged[k] !== v)) &&
      v !== undefined
    ) {
      merged[k] = v;
      changed = true;
    }
  }

  return changed ? JSON.stringify(merged, null, 2) : null;
}

/**
 * Merges an incoming `settings.json` into an existing target `settings.json`,
 * adding missing credentials/models by id and filling unset model defaults without overwriting target settings.
 * When `preferIncoming` is true (incremental live sync), changed scalar/object fields update existing values.
 * Returns `null` when nothing changed.
 */
function mergeSettingsJson(
  existingText: string,
  incomingText: string,
  preferIncoming = false,
): string | null {
  let existing: unknown;
  let incoming: unknown;

  try {
    existing = JSON.parse(existingText);
  } catch {
    return incomingText;
  }

  try {
    incoming = JSON.parse(incomingText);
  } catch {
    return null;
  }

  if (!isPlainObject(existing)) return incomingText;
  if (!isPlainObject(incoming)) return null;

  const merged: Record<string, unknown> = {...existing};
  let changed = false;

  const mergeById = (field: 'credentials' | 'models') => {
    const incomingList = incoming[field];
    if (!Array.isArray(incomingList)) return;

    const existingList = Array.isArray(existing[field])
      ? [...existing[field]]
      : [];

    const seenIds = new Set(
      existingList
        .map(item =>
          isPlainObject(item) && typeof item.id === 'string' ? item.id : null,
        )
        .filter((id): id is string => id !== null),
    );

    let listChanged = false;

    for (const item of incomingList) {
      if (!isPlainObject(item) || typeof item.id !== 'string') continue;

      if (seenIds.has(item.id)) {
        if (preferIncoming) {
          const idx = existingList.findIndex(
            e => isPlainObject(e) && e.id === item.id,
          );

          if (
            idx >= 0 &&
            JSON.stringify(existingList[idx]) !== JSON.stringify(item)
          ) {
            existingList[idx] = item;
            listChanged = true;
          }
        }

        continue;
      }

      existingList.push(item);
      seenIds.add(item.id);
      listChanged = true;
    }

    if (listChanged || existing[field] === undefined) {
      merged[field] = existingList;
      changed = true;
    }
  };

  mergeById('credentials');
  mergeById('models');

  for (const field of [
    'defaultModelId',
    'smallModelId',
    'subagentModelId',
    'observerModelId',
    'decisionModelId',
    'voiceModelId',
    'voiceName',
  ] as const) {
    const prev = merged[field];
    const next = incoming[field];

    if (
      (prev === undefined ||
        prev === null ||
        prev === '' ||
        (preferIncoming && prev !== next)) &&
      typeof next === 'string' &&
      next.length > 0
    ) {
      merged[field] = next;
      changed = true;
    }
  }

  if (isPlainObject(incoming.featureFlags)) {
    const existingFlags = isPlainObject(existing.featureFlags)
      ? {...existing.featureFlags}
      : {};

    let flagsChanged = false;

    for (const [flag, val] of Object.entries(incoming.featureFlags)) {
      if (typeof val !== 'boolean') continue;

      if (
        existingFlags[flag] === undefined ||
        (preferIncoming && existingFlags[flag] !== val) ||
        (flag === 'cloud' && val && !existingFlags[flag])
      ) {
        existingFlags[flag] = val;
        flagsChanged = true;
      }
    }

    if (flagsChanged || existing.featureFlags === undefined) {
      merged.featureFlags = existingFlags;
      changed = true;
    }
  }

  for (const [k, v] of Object.entries(incoming)) {
    if (
      k === 'credentials' ||
      k === 'models' ||
      k === 'defaultModelId' ||
      k === 'smallModelId' ||
      k === 'subagentModelId' ||
      k === 'observerModelId' ||
      k === 'decisionModelId' ||
      k === 'voiceModelId' ||
      k === 'voiceName' ||
      k === 'featureFlags'
    ) {
      continue;
    }

    if (
      v !== undefined &&
      (merged[k] === undefined ||
        (preferIncoming && JSON.stringify(merged[k]) !== JSON.stringify(v)))
    ) {
      merged[k] = v;
      changed = true;
    }
  }

  return changed ? JSON.stringify(merged, null, 2) : null;
}

const MERGEABLE_COLLECTION_DOCS = new Set([
  'bots.json',
  'todos.json',
  'mcp/servers.json',
  'mods.json',
  'thread-routines.json',
  'memory/memory.json',
]);

/**
 * Merges item-based JSON documents (`bots.json`, `todos.json`, `mcp/servers.json`, `mods.json`,
 * `thread-routines.json`, `memory/memory.json`) by item `id` (keeping newer `updatedAt`) or map key
 * instead of silently dropping incoming items when the target document already exists.
 */
function mergeCollectionDocJson(
  name: string,
  existingText: string,
  incomingText: string,
): string | null {
  if (!MERGEABLE_COLLECTION_DOCS.has(name)) return null;

  let existing: unknown;
  let incoming: unknown;

  try {
    existing = JSON.parse(existingText);
  } catch {
    return incomingText;
  }

  try {
    incoming = JSON.parse(incomingText);
  } catch {
    return null;
  }

  const mergeIdArray = (
    base: readonly unknown[],
    inc: readonly unknown[],
  ): {list: unknown[]; changed: boolean} => {
    const out = [...base];
    const indexById = new Map<string, number>();

    for (let i = 0; i < out.length; i++) {
      const item = out[i];

      if (isPlainObject(item) && typeof item.id === 'string') {
        indexById.set(item.id, i);
      }
    }

    let changed = false;

    for (const item of inc) {
      if (!isPlainObject(item) || typeof item.id !== 'string') continue;
      const idx = indexById.get(item.id);

      if (idx === undefined) {
        indexById.set(item.id, out.length);
        out.push(item);
        changed = true;
      } else {
        const prev = out[idx];

        if (
          isPlainObject(prev) &&
          typeof item.updatedAt === 'number' &&
          (typeof prev.updatedAt !== 'number' ||
            item.updatedAt > prev.updatedAt)
        ) {
          out[idx] = item;
          changed = true;
        }
      }
    }

    return {list: out, changed};
  };

  if (Array.isArray(existing) && Array.isArray(incoming)) {
    const {list, changed} = mergeIdArray(existing, incoming);

    return changed ? JSON.stringify(list, null, 2) : null;
  }

  if (!isPlainObject(existing) || !isPlainObject(incoming)) return null;

  const merged: Record<string, unknown> = {...existing};
  let changed = false;

  for (const [k, v] of Object.entries(incoming)) {
    const prev = merged[k];

    if (Array.isArray(prev) && Array.isArray(v)) {
      const {list, changed: arrChanged} = mergeIdArray(prev, v);

      if (arrChanged) {
        merged[k] = list;
        changed = true;
      }
    } else if (isPlainObject(prev) && isPlainObject(v)) {
      const nextMap: Record<string, unknown> = {...prev};
      let mapChanged = false;

      for (const [mk, mv] of Object.entries(v)) {
        if (nextMap[mk] === undefined && mv !== undefined) {
          nextMap[mk] = mv;
          mapChanged = true;
        } else if (
          isPlainObject(nextMap[mk]) &&
          isPlainObject(mv) &&
          typeof mv.updatedAt === 'number' &&
          (typeof (nextMap[mk] as Record<string, unknown>).updatedAt !==
            'number' ||
            mv.updatedAt >
              ((nextMap[mk] as Record<string, unknown>).updatedAt as number))
        ) {
          nextMap[mk] = mv;
          mapChanged = true;
        }
      }

      if (mapChanged) {
        merged[k] = nextMap;
        changed = true;
      }
    } else if (prev === undefined && v !== undefined) {
      merged[k] = v;
      changed = true;
    }
  }

  return changed ? JSON.stringify(merged, null, 2) : null;
}

export function transformAuthJson(
  text: string,
  transform: (value: string) => string,
): string {
  try {
    const parsed = JSON.parse(text) as {
      credentials?: Record<string, string>;
      daytona?: {apiKey?: string; gitToken?: string};
      mcpSecrets?: Record<string, string>;
      mcpAuth?: Record<string, string>;
    };

    const mapRecord = (rec?: Record<string, string>) => {
      if (!rec) return rec;
      const out: Record<string, string> = {};
      for (const [k, v] of Object.entries(rec)) out[k] = transform(v);

      return out;
    };

    const next = {
      ...parsed,
      ...(parsed.credentials && {credentials: mapRecord(parsed.credentials)}),
      ...(parsed.daytona && {
        daytona: {
          ...parsed.daytona,
          ...(parsed.daytona.apiKey !== undefined && {
            apiKey: transform(parsed.daytona.apiKey),
          }),
          ...(parsed.daytona.gitToken !== undefined && {
            gitToken: transform(parsed.daytona.gitToken),
          }),
        },
      }),
      ...(parsed.mcpSecrets && {mcpSecrets: mapRecord(parsed.mcpSecrets)}),
      ...(parsed.mcpAuth && {mcpAuth: mapRecord(parsed.mcpAuth)}),
    };

    return JSON.stringify(next, null, 2) + '\n';
  } catch {
    return text;
  }
}

function isNewerRecord(
  incoming: {id: string; updatedAt?: unknown},
  existing: {id: string; updatedAt?: unknown},
): boolean {
  return (
    typeof incoming.updatedAt === 'number' &&
    typeof existing.updatedAt === 'number' &&
    incoming.updatedAt > existing.updatedAt
  );
}

/** Walks `dataDir` under `DEFAULT_BLOB_PREFIXES` and returns `{size, sha256, md5}` per blob key. */
export async function listDataDirBlobManifest(
  dataDir: string,
  prefixes: readonly string[] = DEFAULT_BLOB_PREFIXES,
  statCache?: BlobStatCache,
): Promise<Record<string, SyncBlobMeta>> {
  const out: Record<string, SyncBlobMeta> = {};
  const files = await walkBlobFiles(dataDir, prefixes);

  for (const {key, full} of files) {
    let stBefore;

    try {
      stBefore = await stat(full);
    } catch {
      continue;
    }

    if (stBefore.size > SYNC_MAX_BLOB_BYTES) continue;

    let bytes;

    try {
      bytes = await readFile(full);
    } catch {
      continue;
    }

    if (bytes.byteLength > SYNC_MAX_BLOB_BYTES) continue;
    const sha256 = sha256Hex(bytes);

    out[key] = {
      size: bytes.byteLength,
      sha256,
      md5: md5Hex(bytes),
    };

    if (statCache) {
      try {
        const stAfter = await stat(full);

        if (
          stAfter.mtimeMs === stBefore.mtimeMs &&
          stAfter.size === stBefore.size
        ) {
          statCache.set(key, {
            mtimeMs: stBefore.mtimeMs,
            size: stBefore.size,
            sha256,
          });
        }
      } catch {
        // Ignore files removed concurrently.
      }
    }
  }

  return out;
}

/**
 * Finds local blobs that are new or whose `(mtimeMs, size)` changed since last sync,
 * skipping files above `SYNC_MAX_BLOB_BYTES` and reading/hashing only changed files.
 */
export async function findDirtyLocalBlobs(
  dataDir: string,
  syncedBlobHashes: ReadonlyMap<string, string>,
  statCache: BlobStatCache,
): Promise<Record<string, SyncBlobMeta>> {
  const files = await walkBlobFiles(dataDir);
  const dirty: Record<string, SyncBlobMeta> = {};

  for (const {key, full} of files) {
    let stBefore;

    try {
      stBefore = await stat(full);
    } catch {
      continue;
    }

    if (stBefore.size > SYNC_MAX_BLOB_BYTES) continue;

    const cached = statCache.get(key);

    if (
      cached &&
      cached.mtimeMs === stBefore.mtimeMs &&
      cached.size === stBefore.size &&
      syncedBlobHashes.get(key) === cached.sha256
    ) {
      continue;
    }

    let bytes;

    try {
      bytes = await readFile(full);
    } catch {
      continue;
    }

    if (bytes.byteLength > SYNC_MAX_BLOB_BYTES) continue;
    const sha256 = sha256Hex(bytes);

    try {
      const stAfter = await stat(full);

      if (
        stAfter.mtimeMs === stBefore.mtimeMs &&
        stAfter.size === stBefore.size
      ) {
        statCache.set(key, {
          mtimeMs: stBefore.mtimeMs,
          size: stBefore.size,
          sha256,
        });
      }
    } catch {
      // Ignore files removed concurrently.
    }

    if (syncedBlobHashes.get(key) !== sha256) {
      dirty[key] = {size: bytes.byteLength, sha256};
    }
  }

  return dirty;
}

/** Lists blobs from either a `BlobStore` or `dataDir` (merging both when both exist). */
export async function listBlobManifest(options: {
  dataDir?: string;
  blobs?: BlobStore;
  blobStatCache?: BlobStatCache;
}): Promise<Record<string, SyncBlobMeta>> {
  const out: Record<string, SyncBlobMeta> = {};

  if (options.dataDir) {
    Object.assign(
      out,
      await listDataDirBlobManifest(
        options.dataDir,
        DEFAULT_BLOB_PREFIXES,
        options.blobStatCache,
      ),
    );
  }

  if (options.blobs) {
    if (options.blobs.listMeta) {
      const listMeta = options.blobs.listMeta.bind(options.blobs);
      const lists = await Promise.all(
        DEFAULT_BLOB_PREFIXES.map(prefix => listMeta(`${prefix}/`)),
      );

      for (const items of lists) {
        for (const item of items) {
          if (
            !isSafeSyncBlobKey(item.key) ||
            isLegacyThreadBlobKey(item.key) ||
            out[item.key]
          ) {
            continue;
          }

          if (item.size > SYNC_MAX_BLOB_BYTES) continue;

          if (item.sha256 || item.md5) {
            out[item.key] = {
              size: item.size,
              ...(item.sha256 && {sha256: item.sha256}),
              ...(item.md5 && {md5: item.md5}),
            };
          } else {
            const bytes = await options.blobs.get(item.key);
            if (!bytes || bytes.byteLength > SYNC_MAX_BLOB_BYTES) continue;
            out[item.key] = {
              size: bytes.byteLength,
              sha256: sha256Hex(bytes),
              md5: md5Hex(bytes),
            };
          }
        }
      }
    } else {
      for (const prefix of DEFAULT_BLOB_PREFIXES) {
        const keys = await options.blobs.list(`${prefix}/`);

        for (const key of keys) {
          if (!isSafeSyncBlobKey(key) || isLegacyThreadBlobKey(key) || out[key])
            continue;
          const bytes = await options.blobs.get(key);
          if (!bytes || bytes.byteLength > SYNC_MAX_BLOB_BYTES) continue;
          out[key] = {
            size: bytes.byteLength,
            sha256: sha256Hex(bytes),
            md5: md5Hex(bytes),
          };
        }
      }
    }
  }

  return out;
}

/** Returns true if a safe blob key already exists on disk under `dataDir` (including files larger than `SYNC_MAX_BLOB_BYTES`). */
export async function blobExistsOnDisk(
  key: string,
  dataDir: string,
): Promise<boolean> {
  if (!isSafeSyncBlobKey(key)) return false;

  try {
    await stat(join(dataDir, ...key.split('/')));

    return true;
  } catch {
    return false;
  }
}

/** Reads one blob by safe key from `dataDir` (or falls back to `blobs` store). */
export async function readSyncBlob(
  key: string,
  options: {dataDir?: string; blobs?: BlobStore},
): Promise<Uint8Array | undefined> {
  if (!isSafeSyncBlobKey(key)) return undefined;

  if (options.dataDir) {
    try {
      const full = join(options.dataDir, ...key.split('/'));
      const bytes = await readFile(full);

      return new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
    }
  }

  if (options.blobs) {
    return options.blobs.get(key);
  }

  return undefined;
}

/** Writes one blob by safe key to `dataDir` and/or `blobs` store. */
export async function writeSyncBlob(
  key: string,
  bytes: Uint8Array,
  options: {dataDir?: string; blobs?: BlobStore},
): Promise<void> {
  if (!isSafeSyncBlobKey(key)) {
    throw new Error(`Unsafe blob key "${key}".`);
  }

  if (bytes.byteLength > SYNC_MAX_BLOB_BYTES) {
    throw new Error(`Blob "${key}" exceeds ${SYNC_MAX_BLOB_BYTES} bytes.`);
  }

  if (options.dataDir) {
    const full = join(options.dataDir, ...key.split('/'));
    await mkdir(dirname(full), {recursive: true});
    await writeFile(full, bytes);
  }

  if (options.blobs) {
    await options.blobs.put(key, bytes);
  }
}

async function buildThreadManifestEntries(
  source: Storage,
  listing: Listing,
  threadUpdatedAt: Map<string, number>,
  summary: {id: string; version: number; events: number}[] | undefined,
): Promise<SyncManifest['threads']> {
  const threads: SyncManifest['threads'] = {};

  const setEntry = (id: string, version: number, events: number) => {
    if (version === 0) return;
    const updatedAt = threadUpdatedAt.get(id);
    threads[id] =
      updatedAt !== undefined
        ? {version, events, updatedAt}
        : {version, events};
  };

  if (summary !== undefined) {
    for (const {id, version, events} of summary) setEntry(id, version, events);

    return threads;
  }

  const threadIds = new Set<string>(
    listing.threadLog.ids
      ? await listing.threadLog.ids()
      : threadUpdatedAt.keys(),
  );

  for (const id of threadIds) {
    const version = await source.threadLog.version(id);
    if (version === 0) continue;
    const events = (await source.threadLog.read(id)).events?.length ?? 0;
    setEntry(id, version, events);
  }

  return threads;
}

/** Builds a lightweight manifest of thread versions and blob hashes for diffing before a chunked sync. */
export async function buildSyncManifest(
  source: Storage,
  options: {
    dataDir?: string;
    blobs?: BlobStore;
    blobStatCache?: BlobStatCache;
  } = {},
): Promise<SyncManifest> {
  const listing = source as unknown as Listing;
  const recordCounts: Record<string, number> = {};
  const threadUpdatedAt = new Map<string, number>();

  for (const {kind} of WORKSPACE_COLLECTIONS) {
    if (kind === 'selection') continue;
    const rows = (await source.workspace.load(kind)) as {
      id?: string;
      updatedAt?: unknown;
    }[];

    recordCounts[kind] = rows.length;

    if (kind === 'threads') {
      for (const row of rows) {
        if (row.id && typeof row.updatedAt === 'number') {
          threadUpdatedAt.set(row.id, row.updatedAt);
        }
      }
    }
  }

  const [threadSummary, blobs, rawTombstones] = await Promise.all([
    source.threadLog.manifestSummary
      ? source.threadLog.manifestSummary()
      : undefined,
    listBlobManifest(options),
    source.tombstones ? source.tombstones() : Promise.resolve(undefined),
  ]);

  const threads = await buildThreadManifestEntries(
    source,
    listing,
    threadUpdatedAt,
    threadSummary,
  );

  let tombstones: SyncManifest['tombstones'];

  if (rawTombstones && rawTombstones.length > 0) {
    tombstones = {};

    for (const row of rawTombstones) {
      const byKind = (tombstones[row.kind] ??= {});
      byKind[row.id] = row.deletedAt;
    }
  }

  return tombstones
    ? {version: 1, threads, blobs, recordCounts, tombstones}
    : {version: 1, threads, blobs, recordCounts};
}

/** Transforms every encrypted secret value in `mod-secrets.json` (`{[modId]: {[key]: value}}`). */
export function transformModSecretsJson(
  text: string,
  fn: (value: string) => string,
): string {
  try {
    const parsed = JSON.parse(text) as unknown;

    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return text;
    }

    const next: Record<string, Record<string, string>> = {};

    for (const [modId, entries] of Object.entries(
      parsed as Record<string, unknown>,
    )) {
      if (!entries || typeof entries !== 'object' || Array.isArray(entries)) {
        continue;
      }

      const mapped: Record<string, string> = {};

      for (const [k, v] of Object.entries(entries as Record<string, unknown>)) {
        if (typeof v === 'string') mapped[k] = fn(v);
      }

      next[modId] = mapped;
    }

    return JSON.stringify(next, null, 2);
  } catch {
    return text;
  }
}

/** Exports workspace collections, documents, and logs without thread histories or blobs. */
export async function exportSyncMeta(
  source: Storage,
  decrypt?: Pick<SecretCipher, 'decrypt'>,
): Promise<SyncMeta> {
  const listing = source as unknown as Listing;
  const collections: Record<string, unknown[]> = {};

  for (const {kind} of WORKSPACE_COLLECTIONS) {
    if (kind === 'selection') continue;
    collections[kind] = await source.workspace.load(kind);
  }

  const docNames = new Set<string>([
    ...DOCUMENT_NAMES,
    ...((await listing.documents.names?.()) ?? []),
  ]);

  const documents: Record<string, string> = {};

  for (const name of docNames) {
    if (
      name === 'storage-gc.json' ||
      name === 'sync-pending-conflicts.json' ||
      name === 'sync-synced-threads.json' ||
      name.startsWith('linear-cache/')
    )
      continue;
    const text = await source.documents.read(name);
    if (text === undefined) continue;
    documents[name] =
      name === 'auth.json' && decrypt
        ? transformAuthJson(text, v => unwrapPlain(decrypt.decrypt(v) ?? v))
        : name === 'mod-secrets.json' && decrypt
          ? transformModSecretsJson(text, v =>
              unwrapPlain(decrypt.decrypt(v) ?? v),
            )
          : text;
  }

  const logStreams = new Set<string>();

  for (const prefix of LOG_PREFIXES) {
    for (const stream of await source.logs.streams(prefix))
      logStreams.add(stream);
  }

  const logs: Record<string, unknown[]> = {};

  for (const stream of logStreams) {
    const entries = await source.logs.read(stream);
    if (entries.length > 0) logs[stream] = entries;
  }

  return {version: 1, collections, documents, logs};
}

/** Imports workspace collections, documents, and logs into `target`. */
export async function importSyncMeta(
  target: Storage,
  meta: SyncMeta,
  mode: 'merge' | 'replace',
  encrypt?: Pick<SecretCipher, 'encrypt'> &
    Partial<Pick<SecretCipher, 'decrypt'>>,
  options?: {
    preferIncoming?: boolean;
    /**
     * `meta` is the whole state of the computer `target` is joined with: its folder and worktree paths replace the
     * saved ones, and the folders and worktrees it removed are dropped. For the server importing a computer's upload.
     */
    ownPaths?: boolean;
  },
): Promise<SyncMetaResult> {
  const logStreams: string[] = [];
  const result: SyncMetaResult = {
    records: 0,
    documents: 0,
    logEntries: 0,
    logStreams,
  };

  for (const {kind} of WORKSPACE_COLLECTIONS) {
    if (kind === 'selection') continue;
    const incoming = (meta.collections[kind] ?? []) as {
      id: string;
      updatedAt?: unknown;
    }[];

    if (mode === 'replace') {
      const existing = (await target.workspace.load(kind)) as {id: string}[];
      const existingById = new Map(existing.map(r => [r.id, r]));
      const incomingIds = new Set(incoming.map(r => r.id));
      const toDelete = existing
        .map(r => r.id)
        .filter(id => !incomingIds.has(id));

      const toPut =
        kind === 'projects'
          ? incoming.map(r =>
              preserveProjectPaths(r as never, existingById.get(r.id) as never),
            )
          : incoming;

      await target.workspace.write({
        [kind]: {
          put: toPut,
          delete: toDelete,
          order: incoming.map(r => r.id),
        },
      });

      result.records += incoming.length;
    } else {
      const existing = (await target.workspace.load(kind)) as {
        id: string;
        updatedAt?: unknown;
      }[];

      const existingById = new Map(existing.map(r => [r.id, r]));
      const tombstonesById = new Map(
        ((await target.tombstones?.(kind)) ?? []).map(t => [t.id, t.deletedAt]),
      );

      const toPut: {id: string; updatedAt?: unknown}[] = [];
      const addedIds: string[] = [];

      for (const rec of incoming) {
        const prev = existingById.get(rec.id);

        if (!prev) {
          const deletedAt = tombstonesById.get(rec.id);

          if (
            deletedAt !== undefined &&
            (typeof rec.updatedAt !== 'number' || deletedAt >= rec.updatedAt)
          ) {
            continue;
          }

          toPut.push(
            kind === 'projects'
              ? dedupeProjectSources(rec as never).project
              : rec,
          );

          addedIds.push(rec.id);
        } else if (kind === 'projects') {
          const merged = mergeProjectRecord(rec as never, prev as never, {
            ownPaths: options?.ownPaths,
          });

          if (merged) toPut.push(merged);
        } else if (isNewerRecord(rec, prev)) {
          toPut.push(rec);
        }
      }

      if (toPut.length > 0) {
        await target.workspace.write({
          [kind]: {
            put: toPut,
            delete: [],
            order: [...existing.map(r => r.id), ...addedIds],
          },
        });

        result.records += toPut.length;
      }
    }
  }

  for (const [name, rawText] of Object.entries(meta.documents)) {
    if (
      name === 'sync-pending-conflicts.json' ||
      name === 'sync-synced-threads.json' ||
      name.startsWith('linear-cache/')
    )
      continue;
    const text =
      name === 'auth.json' && encrypt
        ? transformAuthJson(rawText, v => encrypt.encrypt(unwrapPlain(v)))
        : name === 'mod-secrets.json' && encrypt
          ? transformModSecretsJson(rawText, v =>
              encrypt.encrypt(unwrapPlain(v)),
            )
          : rawText;

    if (mode === 'merge') {
      const existing = await target.documents.read(name);

      if (existing !== undefined) {
        const preferIncoming = Boolean(options?.preferIncoming);
        const decryptFn = encrypt?.decrypt
          ? (v: string) => encrypt.decrypt?.(v) ?? v
          : undefined;

        const merged =
          name === 'auth.json'
            ? mergeAuthJson(existing, text, preferIncoming, decryptFn)
            : name === 'settings.json'
              ? mergeSettingsJson(existing, text, preferIncoming)
              : mergeCollectionDocJson(name, existing, text);

        if (merged === null) continue;
        await target.documents.write(name, merged);
        result.documents++;
        continue;
      }
    }

    await target.documents.write(name, text);
    result.documents++;
  }

  for (const [stream, entries] of Object.entries(meta.logs)) {
    if (entries.length === 0) continue;

    if (mode === 'merge') {
      const existing = await target.logs.read(stream);
      if (existing.length >= entries.length) continue;
    }

    await target.logs.replace(stream, entries);
    result.logEntries += entries.length;
    logStreams.push(stream);
  }

  return result;
}

/**
 * Puts a turn that an app from before logs left cut off into the conversation, which is all that syncs; false while that
 * app may still be running it.
 */
export async function foldOlderTurn(
  log: Storage['threadLog'],
  id: string,
): Promise<boolean> {
  const journal = await log.journal(id);
  if (journal.length === 0) return true;
  if (await log.writtenElsewhere(id, journal)) return false;
  const version = await log.version(id);
  const {recovered, ...data} = recoverThread(await log.read(id), journal);

  if (!recovered) {
    await log.clearJournal(id);

    return true;
  }

  try {
    await log.write(id, data, {version, betweenTurns: true});

    return true;
  } catch (err) {
    if (err instanceof ThreadMovedError) return false;
    throw err;
  }
}

const turnStarts = ({events}: ThreadData): string[] =>
  (events ?? []).flatMap(e =>
    e.type === 'turn.started' ? [`${e.at ?? ''} ${e.text}`] : [],
  );

/** Whether `copy` goes on from all of `other`'s turns. Two devices never start the same turn. */
export function hasTurnsOf(copy: ThreadData, other: ThreadData): boolean {
  const mine = turnStarts(copy);

  return turnStarts(other).every((turn, i) => turn === mine[i]);
}

/** Tells copies of a thread with different turns apart. */
export const turnsMark = (thread: ThreadData): string =>
  sha256Hex(Buffer.from(JSON.stringify(turnStarts(thread))));

/** Threads to send to the other side. The version is read first: a write in between makes it look changed, never unchanged. */
export async function exportSyncThreads(
  {threadLog}: Storage,
  ids: readonly string[],
): Promise<Required<SyncFetchedThreads>> {
  const threads: Record<string, ThreadData> = {};
  const versions: Record<string, number> = {};

  for (const id of ids) {
    const version = await threadLog.version(id);
    if (version === 0) continue;
    versions[id] = version;
    threads[id] = await threadLog.read(id);
  }

  return {version: 1, threads, versions};
}

/** What `exportSyncThreads` would send of each thread, in short. */
export async function syncThreadMarks(
  {threadLog}: Storage,
  ids: readonly string[],
): Promise<SyncThreadMarks> {
  const marks: Record<string, SyncThreadMark> = {};

  for (const id of ids) {
    const version = await threadLog.version(id);
    if (version === 0) continue;
    const thread = await threadLog.read(id);
    marks[id] = {
      events: thread.events?.length ?? 0,
      turns: turnsMark(thread),
      version,
    };
  }

  return {version: 1, marks};
}

/** Imports one batch of threads into `target`, using bulk `writeBatch` when supported. */
export async function importSyncThreadBatch(
  target: Storage,
  batch: SyncThreadBatch,
): Promise<Required<SyncThreadBatchResult>> {
  const toWrite: {id: string; data: ThreadData; writer: ThreadWriter}[] = [];
  const unchangedIds: string[] = [];
  const conflictedIds: string[] = [];

  const busyIds: string[] = [];

  for (const [id, data] of Object.entries(batch.threads)) {
    if (!(await foldOlderTurn(target.threadLog, id))) {
      busyIds.push(id);
      continue;
    }

    const version = await target.threadLog.version(id);

    if (batch.mode === 'merge' && version !== 0) {
      const existing = await target.threadLog.read(id);
      const existingLen = existing.events?.length ?? 0;
      const incomingLen = data.events?.length ?? 0;

      const base = batch.preferIncoming
        ? batch.baseEventCounts?.[id]
        : undefined;

      const baseTurns = batch.baseTurns?.[id];
      const matchesBase =
        base === existingLen &&
        (baseTurns === undefined || baseTurns === turnsMark(existing));

      if (
        !matchesBase &&
        (incomingLen < existingLen || !hasTurnsOf(data, existing))
      ) {
        conflictedIds.push(id);
        continue;
      }

      if (!batch.preferIncoming && incomingLen === existingLen) {
        unchangedIds.push(id);
        continue;
      }
    }

    toWrite.push({id, data, writer: {version, betweenTurns: true}});
  }

  const writtenIds: string[] = [];

  const writeAll = async (): Promise<boolean> => {
    if (!target.threadLog.writeBatch) return false;

    try {
      await target.threadLog.writeBatch(toWrite);

      return true;
    } catch (err) {
      if (err instanceof ThreadMovedError) return false;
      throw err;
    }
  };

  if (toWrite.length > 0 && (await writeAll())) {
    writtenIds.push(...toWrite.map(t => t.id));
  } else {
    for (const {id, data, writer} of toWrite) {
      try {
        await target.threadLog.write(id, data, writer);
        writtenIds.push(id);
      } catch (err) {
        if (!(err instanceof ThreadMovedError)) throw err;
        busyIds.push(id);
      }
    }
  }

  // For an app that doesn't know of `busyIds`: it keeps both copies.
  conflictedIds.push(...busyIds);
  const skippedIds = [...unchangedIds, ...conflictedIds];
  const versions: Record<string, number> = {};
  for (const id of [...writtenIds, ...unchangedIds])
    versions[id] = await target.threadLog.version(id);

  return {
    written: writtenIds.length,
    skipped: skippedIds.length,
    writtenIds,
    skippedIds,
    unchangedIds,
    conflictedIds,
    busyIds,
    versions,
  };
}

/** Computes which threads and blobs need to be transferred from `source` to `target`. */
export function diffSyncManifests(
  source: SyncManifest,
  target: SyncManifest,
  mode: 'merge' | 'replace',
): {
  threadIds: string[];
  alreadySyncedThreads: number;
  blobKeys: string[];
  alreadySyncedBlobs: number;
  blobBytes: number;
} {
  const threadIds: string[] = [];
  let alreadySyncedThreads = 0;
  const targetThreadTombstones = target.tombstones?.threads;
  const tombstonedThreads = new Set<string>();

  for (const [id, info] of Object.entries(source.threads)) {
    const dest = target.threads[id];

    if (mode === 'merge') {
      const deletedAt = targetThreadTombstones?.[id];

      if (
        !dest &&
        deletedAt !== undefined &&
        (info.updatedAt === undefined || deletedAt >= info.updatedAt)
      ) {
        tombstonedThreads.add(id);
        alreadySyncedThreads++;
        continue;
      }

      if (dest && dest.events >= info.events) {
        alreadySyncedThreads++;
        continue;
      }
    } else if (
      dest &&
      dest.events === info.events &&
      dest.version === info.version
    ) {
      alreadySyncedThreads++;
      continue;
    }

    threadIds.push(id);
  }

  const blobKeys: string[] = [];
  let alreadySyncedBlobs = 0;
  let blobBytes = 0;

  for (const [key, info] of Object.entries(source.blobs)) {
    if (
      mode === 'merge' &&
      targetThreadTombstones &&
      key.startsWith('threads/')
    ) {
      const segment = key.slice('threads/'.length).split('/')[0] ?? '';
      const threadId = segment.replace(/\.(?:turns|agents|imported)$/, '');

      if (
        tombstonedThreads.has(threadId) ||
        (targetThreadTombstones[threadId] !== undefined &&
          !target.threads[threadId] &&
          !source.threads[threadId])
      ) {
        alreadySyncedBlobs++;
        continue;
      }
    }

    const dest = target.blobs[key];

    if (dest && blobsMatch(dest, info)) {
      alreadySyncedBlobs++;
      continue;
    }

    blobKeys.push(key);
    blobBytes += info.size;
  }

  return {
    threadIds,
    alreadySyncedThreads,
    blobKeys,
    alreadySyncedBlobs,
    blobBytes,
  };
}

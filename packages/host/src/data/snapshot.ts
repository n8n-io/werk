import {mkdir, readFile, writeFile} from 'node:fs/promises';
import {dirname, join} from 'node:path';

import type {SecretCipher} from '../env';
import type {ThreadData} from '../stores/workspace/types';
import {DEFAULT_BLOB_PREFIXES, isSafeBlobKey, walkBlobFiles} from './blob-sync';
import type {Storage} from './storage';
import {exportSyncMeta, importSyncMeta, importSyncThreadBatch} from './sync';

/** A full portable snapshot of a Storage instance, transferred between desktop and cloud account on sign-in / sign-out. */
export interface StorageSnapshot {
  version: 1;
  collections: Record<string, unknown[]>;
  documents: Record<string, string>;
  logs: Record<string, unknown[]>;
  threads: Record<string, ThreadData>;
  /** Binary/text files under `threads/`, `themes/`, `skills/`, `bots/` (relative POSIX key → base64 bytes). */
  blobs?: Record<string, string>;
}

/** Summary of what a snapshot import added or updated. */
export interface SnapshotImportCount {
  records: number;
  documents: number;
  logEntries: number;
  threads: number;
  blobs: number;
}

/** Max individual file size included inline in a snapshot (10 MB). */
const MAX_SNAPSHOT_BLOB_BYTES = 10 * 1024 * 1024;
/** Max total raw blob bytes included inline in a snapshot (32 MB, leaves room for JSON/base64 under 50 MB). */
const MAX_SNAPSHOT_TOTAL_BLOB_BYTES = 32 * 1024 * 1024;

/**
 * Collects files under `DEFAULT_BLOB_PREFIXES` (`threads/`, `themes/`, `skills/`, `bots/`) from `dataDir` as
 * base64-encoded entries. Skips missing directories and stops adding files if the total budget would be exceeded.
 */
async function exportDataDirBlobs(
  dataDir: string,
  prefixes: readonly string[] = DEFAULT_BLOB_PREFIXES,
): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  let totalBytes = 0;

  for (const {key, full} of await walkBlobFiles(dataDir, prefixes)) {
    const bytes = await readFile(full);
    if (bytes.byteLength > MAX_SNAPSHOT_BLOB_BYTES) continue;

    if (totalBytes + bytes.byteLength > MAX_SNAPSHOT_TOTAL_BLOB_BYTES) {
      continue;
    }

    totalBytes += bytes.byteLength;
    out[key] = bytes.toString('base64');
  }

  return out;
}

/**
 * Writes snapshot blobs back into `dataDir`.
 * - `mode: 'merge'`: writes only files that do not already exist on disk.
 * - `mode: 'replace'`: overwrites existing files so local matches the account.
 */
async function importDataDirBlobs(
  dataDir: string,
  blobs: Record<string, string> | undefined,
  mode: 'merge' | 'replace',
): Promise<number> {
  if (!blobs) return 0;
  let count = 0;

  for (const [key, b64] of Object.entries(blobs)) {
    if (!isSafeBlobKey(key) || typeof b64 !== 'string') continue;
    const full = join(dataDir, ...key.split('/'));

    if (mode === 'merge') {
      try {
        await readFile(full);
        continue;
      } catch {
        // File does not exist yet - write it below.
      }
    }

    await mkdir(dirname(full), {recursive: true});
    await writeFile(full, Buffer.from(b64, 'base64'));
    count++;
  }

  return count;
}

interface ThreadListing {
  threadLog: {ids?(): Promise<string[]>};
}

/**
 * Exports everything in `storage` into a JSON-serialisable snapshot by composing `exportSyncMeta` with thread logs
 * and optional inline blobs.
 */
export async function exportStorageSnapshot(
  storage: Storage,
  decrypt?: Pick<SecretCipher, 'decrypt'>,
  dataDir?: string,
): Promise<StorageSnapshot> {
  const meta = await exportSyncMeta(storage, decrypt);
  const listing = storage as Storage & ThreadListing;

  const threadIds = new Set<string>([
    ...((meta.collections.threads as {id: string}[] | undefined) ?? []).map(
      t => t.id,
    ),
    ...((await listing.threadLog.ids?.()) ?? []),
  ]);

  const threads: Record<string, ThreadData> = {};

  for (const id of threadIds) {
    if ((await storage.threadLog.version(id)) === 0) continue;
    threads[id] = await storage.threadLog.read(id);
  }

  const blobs = dataDir ? await exportDataDirBlobs(dataDir) : undefined;

  return {
    version: 1,
    collections: meta.collections,
    documents: meta.documents,
    logs: meta.logs,
    threads,
    ...(blobs && Object.keys(blobs).length > 0 && {blobs}),
  };
}

/**
 * Imports a `StorageSnapshot` into `target` using the unified sync engine (`importSyncMeta` + `importSyncThreadBatch`),
 * ensuring identical tombstone, project-path, auth-cipher, and merge/replace semantics.
 */
export async function importStorageSnapshot(
  target: Storage,
  snapshot: StorageSnapshot,
  mode: 'merge' | 'replace',
  encrypt?: Pick<SecretCipher, 'encrypt'>,
  dataDir?: string,
): Promise<SnapshotImportCount> {
  const metaResult = await importSyncMeta(
    target,
    {
      version: 1,
      collections: snapshot.collections,
      documents: snapshot.documents,
      logs: snapshot.logs,
    },
    mode,
    encrypt,
  );

  const threadResult = await importSyncThreadBatch(target, {
    version: 1,
    mode,
    threads: snapshot.threads,
  });

  const blobs =
    dataDir && snapshot.blobs
      ? await importDataDirBlobs(dataDir, snapshot.blobs, mode)
      : 0;

  return {
    records: metaResult.records,
    documents: metaResult.documents,
    logEntries: metaResult.logEntries,
    threads: threadResult.written,
    blobs,
  };
}

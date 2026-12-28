import {createHash, randomUUID} from 'node:crypto';
import {promisify} from 'node:util';
import {gzip} from 'node:zlib';

import {API_ROUTES} from '@n8n-werk/protocol/constants';
import type {AccountSyncProgress} from '@n8n-werk/protocol/host-api/types';
import {
  API_VERSION_HEADER,
  HOST_API_VERSION,
  refuseHostVersion,
} from '@n8n-werk/protocol/host-api/wire';

import {plainCipher} from '../key-cipher';
import type {ThreadData} from '../stores/workspace/types';
import {EAGER_BLOB_PREFIXES} from './blob-sync';
import {
  DOC_SYNC_META,
  filterDocSyncMeta,
  parseDocSyncMeta,
  serializeDocSyncMeta,
} from './doc-sync-meta';
import {RemoteSyncWatcher, type RemoteSyncScope} from './remote-sync-watcher';
import type {Storage} from './storage';
import {
  blobExistsOnDisk,
  blobsMatch,
  type BlobStatCache,
  buildSyncManifest,
  diffSyncManifests,
  exportSyncMeta,
  findDirtyLocalBlobs,
  importSyncMeta,
  importSyncThreadBatch,
  readSyncBlob,
  SYNC_BLOB_BATCH_BYTES,
  SYNC_SMALL_BLOB_BYTES,
  SYNC_THREAD_BATCH_BYTES,
  type SyncBlobBatch,
  type SyncManifest,
  type SyncMeta,
  writeSyncBlob,
} from './sync';

const gzipAsync = promisify(gzip);

/** Debounce window for coalescing bursty local writes before pushing incremental deltas to Cloud. */
const FLUSH_DEBOUNCE_MS = 2_500;
/** Number of threads fetched per `POST /api/sync/threads/fetch` batch. */
const THREAD_FETCH_BATCH_SIZE = 25;
/** Concurrent thread upload batches (matches server's 3-slot semaphore). */
const THREAD_UPLOAD_CONCURRENCY = 3;
/** Concurrent small-blob batch uploads. */
const SMALL_BLOB_BATCH_CONCURRENCY = 2;
/** Concurrent large-blob uploads/downloads. */
const LARGE_BLOB_CONCURRENCY = 4;
/** Initial retry delay (ms) when offline or encountering transient server errors. */
const PENDING_CONFLICTS_DOC = 'sync-pending-conflicts.json';
const RETRY_BASE_MS = 15_000;
/** Max retry delay (ms) when offline. */
const RETRY_MAX_MS = 60_000;

export type CloudSyncState = 'idle' | 'syncing' | 'offline' | 'error';

export type LocalStorageChange =
  | {kind: 'meta'; doc?: string}
  | {kind: 'thread'; threadId: string};

interface CloudSyncAccount {
  serverUrl: string;
  token: string;
  onUnauthorized?: () => void;
}

export interface CloudSyncEngineOptions {
  storage: Storage;
  dataDir: string;
  hostId: string;
  account: CloudSyncAccount;
  onProgress: (progress: AccountSyncProgress | undefined) => void;
  onState: (state: CloudSyncState, error?: string) => void;
  onRemoteApplied: (scope: RemoteSyncScope) => Promise<void>;
  /** Logs that sync replaced with the server's longer copy, e.g. a month of usage; called before `onRemoteApplied`. */
  onLogsApplied?: (streams: string[]) => Promise<void>;
  fetch?: typeof fetch;
}

class HttpStatusError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

function isAbortError(err: unknown): boolean {
  return (
    err instanceof Error &&
    (err.name === 'AbortError' || err.message.includes('aborted'))
  );
}

function isLikelyOfflineError(err: unknown): boolean {
  if (err instanceof HttpStatusError) return false;
  if (!(err instanceof Error)) return false;
  const msg = err.message.toLowerCase();

  return (
    err.name === 'TypeError' ||
    msg.includes('fetch failed') ||
    msg.includes('econnrefused') ||
    msg.includes('enotfound') ||
    msg.includes('enetunreach') ||
    msg.includes('etimedout') ||
    msg.includes('network')
  );
}

async function runWithConcurrency<T>(
  items: readonly T[],
  limit: number,
  worker: (item: T) => Promise<void>,
  signal?: AbortSignal,
): Promise<void> {
  let next = 0;

  const runners = Array.from(
    {length: Math.min(limit, items.length)},
    async () => {
      while (next < items.length) {
        if (signal?.aborted) return;
        const item = items[next++]!;
        await worker(item);
      }
    },
  );

  await Promise.all(runners);
}

/**
 * Wraps a local `Storage` with a zero-overhead read pass-through and a write listener so `CloudSyncEngine`
 * knows which metadata or thread IDs changed locally without polling or scanning manifests.
 */
export function observeStorage(
  storage: Storage,
  getListener: () => ((change: LocalStorageChange) => void) | undefined,
): Storage {
  const notify = (change: LocalStorageChange) => {
    try {
      getListener()?.(change);
    } catch {
      // Never let sync bookkeeping disrupt a local write.
    }
  };

  return {
    ...storage,
    workspace: {
      ...storage.workspace,
      load: kind => storage.workspace.load(kind),
      flush: () => storage.workspace.flush(),
      ...(storage.workspace.collectionVersion && {
        collectionVersion: kind => storage.workspace.collectionVersion!(kind),
      }),
      ...(storage.workspace.nextEpoch && {
        nextEpoch: () => storage.workspace.nextEpoch!(),
      }),
      ...(storage.workspace.close && {
        close: () => storage.workspace.close!(),
      }),
      async write(batch) {
        await storage.workspace.write(batch);

        for (const kind of Object.keys(batch)) {
          if (kind !== 'selection') {
            notify({kind: 'meta'});
            break;
          }
        }
      },
    },
    documents: new Proxy(storage.documents, {
      get(target, prop) {
        if (prop === 'write') {
          return async (name: string, text: string) => {
            await target.write(name, text);

            if (
              name !== DOC_SYNC_META &&
              name !== 'storage-gc.json' &&
              !name.startsWith('linear-cache/')
            ) {
              notify({kind: 'meta', doc: name});
            }
          };
        }

        const value = Reflect.get(target, prop, target);

        return typeof value === 'function' ? value.bind(target) : value;
      },
    }),
    threadLog: new Proxy(storage.threadLog, {
      get(target, prop, receiver) {
        if (prop === 'write') {
          return async (
            id: string,
            data: Parameters<Storage['threadLog']['write']>[1],
          ) => {
            await target.write(id, data);
            notify({kind: 'thread', threadId: id});
          };
        }

        if (prop === 'writePatch' && target.writePatch) {
          return async (
            id: string,
            patch: Parameters<
              NonNullable<Storage['threadLog']['writePatch']>
            >[1],
          ) => {
            const res = await target.writePatch!(id, patch);
            if (res.applied) notify({kind: 'thread', threadId: id});

            return res;
          };
        }

        if (prop === 'writeBatch' && target.writeBatch) {
          return async (
            entries: Parameters<
              NonNullable<Storage['threadLog']['writeBatch']>
            >[0],
          ) => {
            await target.writeBatch!(entries);

            for (const entry of entries) {
              notify({kind: 'thread', threadId: entry.id});
            }
          };
        }

        if (prop === 'recover' && target.recover) {
          return async (
            id: string,
            opts?: Parameters<NonNullable<Storage['threadLog']['recover']>>[1],
          ) => {
            const res = await target.recover!(id, opts);
            if (res.recovered) notify({kind: 'thread', threadId: id});

            return res;
          };
        }

        if (prop === 'remove') {
          return async (id: string) => {
            await target.remove(id);
            notify({kind: 'meta'});
          };
        }

        const value = Reflect.get(target, prop, receiver);

        return typeof value === 'function' ? value.bind(target) : value;
      },
    }),
  };
}

/**
 * Local-first background cloud sync engine.
 *
 * Keeps the desktop's local Postgres/file storage as the live source of truth while continuously
 * reconciling with the user's cloud account:
 * - Immediate (<1s) non-blocking sync of workspaces, settings, bots, API keys, and recent threads on sign-in.
 * - Background, newest-first chunked upload/download of remaining thread history and blobs with per-thread
 *   `syncingThreadIds` reporting so the UI can show minimal sync indicators on importing threads.
 * - Debounced incremental delta pushes on local writes and live SSE pulls (`/api/sync/events`) for remote writes.
 * - Instant, clean cancellation on sign-out with zero host restarts or local data loss.
 */
export class CloudSyncEngine {
  private readonly base: string;
  private readonly origin = randomUUID();
  private readonly fetchImpl: typeof fetch;
  private readonly ac = new AbortController();
  private watcher: RemoteSyncWatcher | undefined;
  private stopped = false;
  private initialSyncDone = false;
  private initialSyncRunning = false;
  private blobBatchSupported = true;
  private dirtyMeta = false;
  /** Exact document paths modified locally since last flush, so unrelated workspace edits never overwrite newer remote settings/credentials. */
  private readonly dirtyDocs = new Set<string>();
  private readonly dirtyThreads = new Set<string>();
  /** Documents and threads currently being uploaded so concurrent remote updates never overwrite in-flight local edits. */
  private readonly inflightDocs = new Set<string>();
  private readonly inflightThreads = new Set<string>();
  /** Threads whose shorter local revision was rejected by Cloud because another device changed the thread; protected from remote overwrite without retry-looping. */
  private readonly conflictedThreads = new Set<string>();
  /** Durable map of threadId -> Cloud base event count for conflicts whose Cloud copy was forked locally and whose local revision is awaiting upload. */
  private readonly pendingConflictBases = new Map<string, number>();
  /** Monotonic per-thread upload generation so a stale remote fetch started before an upload completed is discarded. */
  private readonly threadUploadGen = new Map<string, number>();
  /** In-flight remote-change promises so flushDirty waits for any active re-fetch before uploading. */
  private readonly activeRemoteChanges = new Set<Promise<void>>();
  /** Specific thread IDs whose single-thread remote fetch was deferred while local edits were active (drains even when event counts match). */
  private readonly pendingRefetchThreads = new Set<string>();
  private pendingRemoteResync = false;
  private remoteChangeErrored = false;
  /** Last synced event count per thread ID, so intentional earlier-message rewrites sync without erasing concurrent newer events. */
  private readonly syncedThreadCounts = new Map<string, number>();
  /** Tracks local SHA-256 hashes of blobs known to match Cloud so unchanged local files are never treated as conflicts. */
  private readonly syncedBlobHashes = new Map<string, string>();
  /** Stat cache (`mtimeMs` + `size`) populated during hashing so incremental sync never re-reads unchanged attachments. */
  private readonly blobStatCache: BlobStatCache = new Map();
  private flushTimer: ReturnType<typeof setTimeout> | undefined;
  private flushRunning = false;
  private retryTimer: ReturnType<typeof setTimeout> | undefined;
  private remoteRetryTimer: ReturnType<typeof setTimeout> | undefined;
  private watcherRetryTimer: ReturnType<typeof setTimeout> | undefined;
  private retryDelayMs = RETRY_BASE_MS;
  private remoteRetryDelayMs = RETRY_BASE_MS;

  constructor(private readonly opts: CloudSyncEngineOptions) {
    this.base = opts.account.serverUrl.replace(/\/+$/, '');
    this.fetchImpl = opts.fetch ?? globalThis.fetch;
  }

  start(): void {
    if (this.stopped) return;
    void this.runInitialSync();
  }

  stop(): void {
    if (this.stopped) return;
    this.stopped = true;
    this.ac.abort();
    this.watcher?.stop();
    this.watcher = undefined;

    if (this.flushTimer) {
      clearTimeout(this.flushTimer);
      this.flushTimer = undefined;
    }

    if (this.retryTimer) {
      clearTimeout(this.retryTimer);
      this.retryTimer = undefined;
    }

    if (this.remoteRetryTimer) {
      clearTimeout(this.remoteRetryTimer);
      this.remoteRetryTimer = undefined;
    }

    if (this.watcherRetryTimer) {
      clearTimeout(this.watcherRetryTimer);
      this.watcherRetryTimer = undefined;
    }

    this.opts.onProgress(undefined);
  }

  /**
   * Called by `observeStorage` whenever local storage mutates.
   * Remote imports write directly to the underlying unobserved storage, so every
   * notification arriving here is a genuine local write (even during a concurrent import).
   */
  notifyLocalWrite(change: LocalStorageChange): void {
    if (this.stopped) return;

    if (change.kind === 'meta') {
      this.dirtyMeta = true;
      if (change.doc) this.dirtyDocs.add(change.doc);
    } else {
      this.dirtyThreads.add(change.threadId);
    }

    if (this.initialSyncDone) {
      this.scheduleFlush();
    }
  }

  private scheduleFlush(): void {
    if (this.stopped || this.flushTimer) return;

    this.flushTimer = setTimeout(() => {
      this.flushTimer = undefined;
      void this.flushDirty();
    }, FLUSH_DEBOUNCE_MS);

    this.flushTimer.unref?.();
  }

  private scheduleRetry(): void {
    if (this.stopped || this.retryTimer) return;
    const delay = this.retryDelayMs;
    this.retryDelayMs = Math.min(this.retryDelayMs * 2, RETRY_MAX_MS);

    this.retryTimer = setTimeout(() => {
      this.retryTimer = undefined;
      if (this.stopped) return;

      void (async () => {
        if (!this.initialSyncDone) {
          await this.runInitialSync();

          return;
        }

        if (this.dirtyMeta || this.dirtyThreads.size > 0) {
          await this.flushDirty();
        }

        if (this.pendingRemoteResync && !this.stopped) {
          this.pendingRemoteResync = false;
          await this.handleRemoteChange('all');
        }
      })();
    }, delay);

    this.retryTimer.unref?.();
  }

  private resetRetry(): void {
    this.retryDelayMs = RETRY_BASE_MS;

    if (this.retryTimer) {
      clearTimeout(this.retryTimer);
      this.retryTimer = undefined;
    }
  }

  private scheduleRemoteRetry(): void {
    if (this.stopped || this.remoteRetryTimer) return;
    const delay = this.remoteRetryDelayMs;
    this.remoteRetryDelayMs = Math.min(
      this.remoteRetryDelayMs * 2,
      RETRY_MAX_MS,
    );

    this.remoteRetryTimer = setTimeout(() => {
      this.remoteRetryTimer = undefined;
      if (this.stopped) return;

      if (this.pendingRemoteResync) {
        this.pendingRemoteResync = false;
        void this.handleRemoteChange('all');
      }
    }, delay);

    this.remoteRetryTimer.unref?.();
  }

  private resetRemoteRetry(): void {
    this.remoteRetryDelayMs = RETRY_BASE_MS;

    if (this.remoteRetryTimer) {
      clearTimeout(this.remoteRetryTimer);
      this.remoteRetryTimer = undefined;
    }
  }

  private scheduleWatcherRetry(): void {
    if (this.stopped || this.watcherRetryTimer) return;

    this.watcherRetryTimer = setTimeout(() => {
      this.watcherRetryTimer = undefined;
      if (this.stopped) return;
      this.startWatcher();

      if (!this.initialSyncDone && !this.initialSyncRunning) {
        void this.runInitialSync();
      } else if (this.initialSyncDone) {
        // Start the catch-up pull before flushing local edits so `flushDirty()` awaits it via
        // `waitForActiveRemoteChanges()`, ensuring missed remote changes are fetched and
        // `remoteChangeErrored` clears without racing a freshly uploaded setting.
        void this.handleRemoteChange('all');

        if (this.dirtyMeta || this.dirtyThreads.size > 0) {
          void this.flushDirty();
        }
      }
    }, RETRY_BASE_MS);

    this.watcherRetryTimer.unref?.();
  }

  private startWatcher(): void {
    if (this.stopped || this.watcher) return;

    this.watcher = new RemoteSyncWatcher({
      serverUrl: this.base,
      token: this.opts.account.token,
      origin: this.origin,
      fetch: this.fetchImpl,
      onUnauthorized: () => {
        // RemoteSyncWatcher stops itself on 401; clear the handle and retry the watcher on its own
        // timer so it cannot start a duplicate initial sync or be cancelled by initialSync finishing.
        this.watcher?.stop();
        this.watcher = undefined;
        this.remoteChangeErrored = true;
        this.opts.onState('error', 'Verifying cloud session…');
        this.opts.account.onUnauthorized?.();
        this.scheduleWatcherRetry();
      },
      onVersionMismatch: message => {
        // RemoteSyncWatcher stops itself on 426 / version skew; surface the error and retry on a timer
        // so live sync recovers automatically once a rolling server deploy completes.
        this.watcher?.stop();
        this.watcher = undefined;
        this.remoteChangeErrored = true;
        this.opts.onState('error', message);
        this.scheduleWatcherRetry();
      },
      onChange: scope => {
        void this.handleRemoteChange(scope);
      },
    });

    this.watcher.start();
  }

  private async runInitialSync(): Promise<void> {
    if (this.stopped || this.initialSyncRunning) return;
    this.initialSyncRunning = true;
    this.opts.onState('syncing');

    try {
      // Restore any conflict recoveries that did not finish uploading before the previous app exit.
      await this.loadPendingConflicts();

      // Phase 1 (<1s): Sync workspaces, settings, bots, API keys, MCP servers immediately in both directions.
      const remoteMeta = await this.fetchJson<SyncMeta>(API_ROUTES.syncMeta);
      if (this.stopped) return;

      const remoteDocMeta = remoteMeta.documents[DOC_SYNC_META];
      const cleanInitialDocs: Record<string, string> = {};
      const dirtyInitialDocs: Record<string, string> = {};

      for (const [name, text] of Object.entries(remoteMeta.documents)) {
        if (name === DOC_SYNC_META) continue;

        if (this.dirtyDocs.has(name) || this.inflightDocs.has(name)) {
          dirtyInitialDocs[name] = text;
        } else {
          cleanInitialDocs[name] = text;
        }
      }

      const cleanInitialNames = new Set(Object.keys(cleanInitialDocs));
      const dirtyInitialNames = new Set(Object.keys(dirtyInitialDocs));

      if (remoteDocMeta !== undefined) {
        const parsedRemoteDocMeta = parseDocSyncMeta(remoteDocMeta);
        cleanInitialDocs[DOC_SYNC_META] = serializeDocSyncMeta(
          filterDocSyncMeta(parsedRemoteDocMeta, cleanInitialNames),
        );

        if (dirtyInitialNames.size > 0) {
          dirtyInitialDocs[DOC_SYNC_META] = serializeDocSyncMeta(
            filterDocSyncMeta(parsedRemoteDocMeta, dirtyInitialNames),
          );
        }
      }

      const imported = await importSyncMeta(
        this.opts.storage,
        {...remoteMeta, documents: cleanInitialDocs},
        'merge',
        plainCipher,
      );

      await this.logsApplied(imported.logStreams);

      let dirtyImportedDocuments = 0;

      if (dirtyInitialNames.size > 0 && !this.stopped) {
        const dirtyImported = await importSyncMeta(
          this.opts.storage,
          {version: 1, collections: {}, documents: dirtyInitialDocs, logs: {}},
          'merge',
          plainCipher,
          {preferIncoming: false},
        );

        dirtyImportedDocuments = dirtyImported.documents;
      }

      if (
        imported.records > 0 ||
        imported.documents > 0 ||
        imported.logEntries > 0 ||
        dirtyImportedDocuments > 0
      ) {
        await this.opts.onRemoteApplied('all');
      }

      if (this.stopped) return;

      const localMeta = await exportSyncMeta(this.opts.storage, plainCipher);
      await this.postGzipJson(API_ROUTES.syncMeta, {
        ...localMeta,
        mode: 'merge',
        hostId: this.opts.hostId,
      });

      if (this.stopped) return;

      // Start live SSE listener immediately once metadata is in sync.
      this.startWatcher();

      // Phase 2: Diff manifests to find threads & blobs needing transfer in either direction.
      const [localManifest, remoteManifest] = await Promise.all([
        buildSyncManifest(this.opts.storage, {
          dataDir: this.opts.dataDir,
          blobStatCache: this.blobStatCache,
        }),
        this.fetchJson<SyncManifest>(API_ROUTES.syncManifest),
      ]);

      if (this.stopped) return;

      const toUpload = diffSyncManifests(
        localManifest,
        remoteManifest,
        'merge',
      );

      const toDownload = diffSyncManifests(
        remoteManifest,
        localManifest,
        'merge',
      );

      // Record synced thread event counts for revision-checked incremental updates,
      // preserving saved base revisions for pending conflicts so newer Cloud events are not overwritten.
      for (const [id, info] of Object.entries(localManifest.threads)) {
        if (this.pendingConflictBases.has(id)) continue;
        const remote = remoteManifest.threads[id];
        this.syncedThreadCounts.set(
          id,
          Math.max(info.events, remote?.events ?? 0),
        );
      }

      for (const [id, info] of Object.entries(remoteManifest.threads)) {
        if (!this.syncedThreadCounts.has(id)) {
          this.syncedThreadCounts.set(id, info.events);
        }
      }

      // Record local SHA-256 hashes for blobs already matching Cloud (using blobsMatch so SHA-256 vs MD5 compares cleanly).
      for (const [key, localMeta] of Object.entries(localManifest.blobs)) {
        const remoteMeta = remoteManifest.blobs[key];

        if (
          remoteMeta &&
          blobsMatch(localMeta, remoteMeta) &&
          localMeta.sha256
        ) {
          this.syncedBlobHashes.set(key, localMeta.sha256);
        }
      }

      // Detect blob conflicts (same path modified on both local and Cloud).
      // Preserve both versions: save the Cloud copy as a `.cloud-conflict` sibling instead of
      // overwriting the local file before upload.
      const uploadBlobSet = new Set(toUpload.blobKeys);
      const conflictBlobKeys = new Set(
        toDownload.blobKeys.filter(k => uploadBlobSet.has(k)),
      );

      const sortNewest = (
        ids: readonly string[],
        manifest: SyncManifest,
      ): string[] =>
        [...ids].sort(
          (a, b) =>
            (manifest.threads[b]?.updatedAt ?? 0) -
            (manifest.threads[a]?.updatedAt ?? 0),
        );

      const downloadThreadIds = sortNewest(
        toDownload.threadIds.filter(id => !this.pendingConflictBases.has(id)),
        remoteManifest,
      );

      const pendingConflictUploadIds = [
        ...this.pendingConflictBases.keys(),
      ].filter(id => !toUpload.threadIds.includes(id));

      const uploadThreadIds = sortNewest(
        [...toUpload.threadIds, ...pendingConflictUploadIds],
        localManifest,
      );

      const syncingThreadIds = new Set<string>([
        ...downloadThreadIds,
        ...uploadThreadIds,
      ]);

      const totalThreads = downloadThreadIds.length + uploadThreadIds.length;
      let doneThreads = 0;

      const emitThreadProgress = (
        label: string,
        direction: 'upload' | 'download' | 'sync',
      ) => {
        if (this.stopped) return;
        this.opts.onProgress({
          direction,
          stage: 'threads',
          label,
          done: doneThreads,
          total: totalThreads,
          bytesDone: 0,
          bytesTotal: 0,
          alreadySynced: toUpload.alreadySyncedThreads,
          syncingThreadIds: [...syncingThreadIds],
        });
      };

      // Phase 3: Eager config blobs (themes, skills, bots) first so UI assets appear right away.
      const eagerPrefixes = EAGER_BLOB_PREFIXES.map(p => `${p}/`);
      const isEager = (k: string) => eagerPrefixes.some(p => k.startsWith(p));

      const eagerUploadBlobs = toUpload.blobKeys.filter(isEager);
      const bgUploadBlobs = toUpload.blobKeys.filter(k => !isEager(k));
      const eagerDownloadBlobs = toDownload.blobKeys.filter(isEager);
      const bgDownloadBlobs = toDownload.blobKeys.filter(k => !isEager(k));

      if (eagerDownloadBlobs.length > 0) {
        await this.downloadBlobs(
          eagerDownloadBlobs,
          conflictBlobKeys,
          new Set(Object.keys(localManifest.blobs)),
        );
      }

      if (eagerUploadBlobs.length > 0 && !this.stopped) {
        await this.uploadBlobsBatched(eagerUploadBlobs, localManifest);
      }

      // Phase 4: Sync threads newest-first (downloads first so cloud/other-device threads open immediately).
      if (totalThreads > 0 && !this.stopped) {
        emitThreadProgress(
          totalThreads === 1
            ? 'Syncing 1 thread…'
            : `Syncing 0 of ${totalThreads} threads…`,
          downloadThreadIds.length > 0 ? 'download' : 'upload',
        );
      }

      if (downloadThreadIds.length > 0 && !this.stopped) {
        for (
          let i = 0;
          i < downloadThreadIds.length;
          i += THREAD_FETCH_BATCH_SIZE
        ) {
          if (this.stopped) return;
          const batchIds = downloadThreadIds.slice(
            i,
            i + THREAD_FETCH_BATCH_SIZE,
          );

          const res = await this.postJson<{
            version: 1;
            threads: Record<string, ThreadData>;
          }>(API_ROUTES.syncThreadsFetch, {ids: batchIds});

          if (this.stopped) return;

          await importSyncThreadBatch(this.opts.storage, {
            version: 1,
            mode: 'merge',
            threads: res.threads ?? {},
          });

          for (const id of batchIds) {
            syncingThreadIds.delete(id);
            await this.opts.onRemoteApplied({threadId: id});
          }

          doneThreads += batchIds.length;
          emitThreadProgress(
            `Syncing ${doneThreads} of ${totalThreads} threads…`,
            'download',
          );
        }
      }

      if (uploadThreadIds.length > 0 && !this.stopped) {
        const conflictUploads = uploadThreadIds.filter(id =>
          this.pendingConflictBases.has(id),
        );

        const regularUploads = uploadThreadIds.filter(
          id => !this.pendingConflictBases.has(id),
        );

        const onUploaded = (sentIds: string[]) => {
          for (const id of sentIds) syncingThreadIds.delete(id);
          doneThreads += sentIds.length;
          emitThreadProgress(
            `Syncing ${doneThreads} of ${totalThreads} threads…`,
            'upload',
          );
        };

        if (conflictUploads.length > 0 && !this.stopped) {
          await this.uploadThreadIds(
            conflictUploads,
            'merge',
            onUploaded,
            true,
          );
        }

        if (regularUploads.length > 0 && !this.stopped) {
          await this.uploadThreadIds(regularUploads, 'merge', onUploaded);
        }
      }

      // Phase 5: Background blobs (attachments, previews, subagent logs).
      const totalBgBlobs = bgDownloadBlobs.length + bgUploadBlobs.length;

      if (totalBgBlobs > 0 && !this.stopped) {
        this.opts.onProgress({
          direction: bgDownloadBlobs.length > 0 ? 'download' : 'upload',
          stage: 'blobs',
          label:
            totalBgBlobs === 1
              ? 'Syncing 1 attachment…'
              : `Syncing ${totalBgBlobs} attachments…`,
          done: 0,
          total: totalBgBlobs,
          bytesDone: 0,
          bytesTotal: 0,
          syncingThreadIds: [],
        });
      }

      if (bgDownloadBlobs.length > 0 && !this.stopped) {
        await this.downloadBlobs(
          bgDownloadBlobs,
          conflictBlobKeys,
          new Set(Object.keys(localManifest.blobs)),
        );
      }

      if (bgUploadBlobs.length > 0 && !this.stopped) {
        await this.uploadBlobsBatched(bgUploadBlobs, localManifest);
      }

      if (this.stopped) return;

      this.initialSyncDone = true;
      if (!this.watcher) this.startWatcher();
      this.resetRetry();
      this.opts.onProgress(undefined);
      this.opts.onState('idle');

      // Wait for any in-flight live fetches started during initial sync, then drain deferred remote updates once
      // before scheduling any follow-up local flush.
      await this.waitForActiveRemoteChanges();
      await this.drainDeferredRemoteUpdates();

      // Flush any local writes that happened while initial sync was running.
      if (this.dirtyMeta || this.dirtyThreads.size > 0) {
        this.scheduleFlush();
      }
    } catch (err) {
      if (this.stopped || isAbortError(err)) return;

      if (err instanceof HttpStatusError && err.status === 401) {
        this.opts.onProgress(undefined);
        this.opts.onState('error', 'Verifying cloud session…');
        this.opts.account.onUnauthorized?.();
        this.scheduleRetry();

        return;
      }

      this.opts.onProgress(undefined);

      if (isLikelyOfflineError(err)) {
        this.opts.onState('offline');
        this.scheduleRetry();
      } else {
        this.opts.onState(
          'error',
          err instanceof Error ? err.message : String(err),
        );

        this.scheduleRetry();
      }
    } finally {
      this.initialSyncRunning = false;
    }
  }

  private async flushDirty(): Promise<void> {
    if (this.stopped || this.flushRunning) return;
    if (!this.dirtyMeta && this.dirtyThreads.size === 0) return;

    this.flushRunning = true;
    let pushMeta = false;
    let docNames: string[] = [];
    let threadIds: string[] = [];
    let succeeded = false;

    try {
      // Wait for any in-flight remote re-fetch to finish before taking the local edit snapshot.
      await this.waitForActiveRemoteChanges();
      if (this.stopped) return;

      pushMeta = this.dirtyMeta;
      docNames = [...this.dirtyDocs];
      threadIds = [...this.dirtyThreads];
      this.dirtyMeta = false;
      this.dirtyDocs.clear();
      this.dirtyThreads.clear();
      for (const doc of docNames) this.inflightDocs.add(doc);
      for (const id of threadIds) this.inflightThreads.add(id);

      // Upload any newly added or edited local attachments/blobs (stat-cached so unchanged files are never read).
      if (this.opts.dataDir && !this.stopped) {
        const dirtyBlobs = await findDirtyLocalBlobs(
          this.opts.dataDir,
          this.syncedBlobHashes,
          this.blobStatCache,
        );

        const newBlobKeys = Object.keys(dirtyBlobs);

        if (newBlobKeys.length > 0 && !this.stopped) {
          await this.uploadBlobsBatched(newBlobKeys, {
            version: 1,
            threads: {},
            blobs: dirtyBlobs,
            recordCounts: {},
          });
        }
      }

      if (threadIds.length > 0 && !this.stopped) {
        // Merge with preferIncoming: equal-length edits propagate while shorter histories never erase newer events.
        await this.uploadThreadIds(threadIds, 'merge', () => {}, true);
      }

      if (pushMeta && !this.stopped) {
        const localMeta = await exportSyncMeta(this.opts.storage, plainCipher);
        // Only send documents that were actually modified locally so unrelated workspace edits
        // (e.g. renaming a project) cannot roll back newer remote credentials or settings.
        const dirtyDocSet = new Set(docNames);
        const scopedDocs: Record<string, string> = {};

        for (const [name, text] of Object.entries(localMeta.documents)) {
          if (dirtyDocSet.has(name)) {
            scopedDocs[name] = text;
          }
        }

        const rawDocMeta = localMeta.documents[DOC_SYNC_META];

        if (rawDocMeta !== undefined && dirtyDocSet.size > 0) {
          const filtered = filterDocSyncMeta(
            parseDocSyncMeta(rawDocMeta),
            dirtyDocSet,
          );

          if (Object.keys(filtered.docs).length > 0) {
            scopedDocs[DOC_SYNC_META] = serializeDocSyncMeta(filtered);
          }
        }

        await this.postGzipJson(API_ROUTES.syncMeta, {
          ...localMeta,
          documents: scopedDocs,
          mode: 'merge',
          preferIncoming: true,
          hostId: this.opts.hostId,
        });
      }

      if (!this.stopped) {
        if (!this.watcher) this.startWatcher();
        this.resetRetry();

        if (
          !this.remoteRetryTimer &&
          !this.watcherRetryTimer &&
          !this.remoteChangeErrored
        ) {
          this.opts.onState('idle');
        }

        succeeded = true;
      }
    } catch (err) {
      if (this.stopped || isAbortError(err)) return;

      // Put dirty markers back so the retry pushes them once reconnected/verified.
      if (pushMeta) this.dirtyMeta = true;
      for (const doc of docNames) this.dirtyDocs.add(doc);
      for (const id of threadIds) this.dirtyThreads.add(id);

      if (err instanceof HttpStatusError && err.status === 401) {
        this.opts.onState('error', 'Verifying cloud session…');
        this.opts.account.onUnauthorized?.();
        this.scheduleRetry();

        return;
      }

      if (isLikelyOfflineError(err)) {
        this.opts.onState('offline');
      } else {
        this.opts.onState(
          'error',
          err instanceof Error ? err.message : String(err),
        );
      }

      this.scheduleRetry();
    } finally {
      this.inflightDocs.clear();
      this.inflightThreads.clear();
      this.flushRunning = false;

      // Release upload markers first, then drain any deferred remote updates once before scheduling the next flush.
      if (succeeded && !this.stopped) {
        void this.drainDeferredRemoteUpdates().finally(() => {
          if (
            !this.stopped &&
            (this.dirtyMeta || this.dirtyThreads.size > 0) &&
            !this.retryTimer
          ) {
            this.scheduleFlush();
          }
        });
      } else if (
        !this.stopped &&
        (this.dirtyMeta || this.dirtyThreads.size > 0) &&
        !this.retryTimer
      ) {
        this.scheduleFlush();
      }
    }
  }

  private async waitForActiveRemoteChanges(): Promise<void> {
    while (this.activeRemoteChanges.size > 0 && !this.stopped) {
      await Promise.allSettled(this.activeRemoteChanges);
    }
  }

  /** Processes deferred single-thread refetches (for clean threads) and one deferred full resync. */
  private async drainDeferredRemoteUpdates(): Promise<void> {
    if (this.stopped) return;

    const cleanThreadIds = [...this.pendingRefetchThreads].filter(
      id =>
        !this.conflictedThreads.has(id) &&
        !this.dirtyThreads.has(id) &&
        !this.inflightThreads.has(id) &&
        !this.pendingConflictBases.has(id),
    );

    for (const id of cleanThreadIds) {
      this.pendingRefetchThreads.delete(id);

      if (!this.stopped) {
        await this.handleRemoteChange({threadId: id});
      }
    }

    if (this.pendingRemoteResync && !this.stopped) {
      this.pendingRemoteResync = false;
      await this.handleRemoteChange('all');
    }
  }

  private async logsApplied(streams: string[] | undefined): Promise<void> {
    if (!streams?.length || !this.opts.onLogsApplied) return;
    await this.opts.onLogsApplied(streams).catch(() => {});
  }

  private async handleRemoteChange(scope: RemoteSyncScope): Promise<void> {
    if (this.stopped) return;

    const run = this.runRemoteChange(scope);
    this.activeRemoteChanges.add(run);

    try {
      await run;
    } finally {
      this.activeRemoteChanges.delete(run);
    }
  }

  private async runRemoteChange(scope: RemoteSyncScope): Promise<void> {
    if (this.stopped) return;

    try {
      if (typeof scope === 'object' && 'threadId' in scope) {
        if (this.conflictedThreads.has(scope.threadId)) {
          return;
        }

        if (
          this.dirtyThreads.has(scope.threadId) ||
          this.inflightThreads.has(scope.threadId) ||
          this.pendingConflictBases.has(scope.threadId)
        ) {
          this.pendingRefetchThreads.add(scope.threadId);

          return;
        }

        const uploadGenBefore = this.threadUploadGen.get(scope.threadId) ?? 0;

        const res = await this.postJson<{
          version: 1;
          threads: Record<string, ThreadData>;
        }>(API_ROUTES.syncThreadsFetch, {ids: [scope.threadId]});

        if (this.stopped) return;

        // If an upload or conflict recovery completed during the fetch, or a new local edit arrived,
        // discard this potentially stale response so it cannot overwrite the newer local state.
        if (this.conflictedThreads.has(scope.threadId)) {
          return;
        }

        const uploadCompletedDuringFetch =
          (this.threadUploadGen.get(scope.threadId) ?? 0) !== uploadGenBefore;

        const hasLocalEdit =
          this.dirtyThreads.has(scope.threadId) ||
          this.inflightThreads.has(scope.threadId) ||
          this.pendingConflictBases.has(scope.threadId);

        if (hasLocalEdit) {
          this.pendingRefetchThreads.add(scope.threadId);

          return;
        }

        if (uploadCompletedDuringFetch) {
          // Thread is now clean; await re-fetch immediately so any newer Cloud edit that landed after our upload is applied before a future local write.
          await this.runRemoteChange(scope);

          return;
        }

        const incomingThreads = res.threads ?? {};

        await importSyncThreadBatch(this.opts.storage, {
          version: 1,
          mode: 'replace',
          threads: incomingThreads,
        });

        const updated = incomingThreads[scope.threadId];

        if (updated) {
          this.syncedThreadCounts.set(
            scope.threadId,
            updated.events?.length ?? 0,
          );
        }

        await this.opts.onRemoteApplied(scope);

        return;
      }

      const remoteMeta = await this.fetchJson<SyncMeta>(API_ROUTES.syncMeta);
      if (this.stopped) return;

      // Protect any document with unsent local edits from being overwritten before flush.
      const remoteDocMeta = remoteMeta.documents[DOC_SYNC_META];
      const cleanRemoteDocs: Record<string, string> = {};
      const dirtyRemoteDocs: Record<string, string> = {};

      for (const [name, text] of Object.entries(remoteMeta.documents)) {
        if (name === DOC_SYNC_META) continue;

        if (this.dirtyDocs.has(name) || this.inflightDocs.has(name)) {
          dirtyRemoteDocs[name] = text;
        } else {
          cleanRemoteDocs[name] = text;
        }
      }

      const cleanRemoteNames = new Set(Object.keys(cleanRemoteDocs));
      const dirtyRemoteNames = new Set(Object.keys(dirtyRemoteDocs));

      if (remoteDocMeta !== undefined) {
        const parsedRemoteDocMeta = parseDocSyncMeta(remoteDocMeta);
        cleanRemoteDocs[DOC_SYNC_META] = serializeDocSyncMeta(
          filterDocSyncMeta(parsedRemoteDocMeta, cleanRemoteNames),
        );

        if (dirtyRemoteNames.size > 0) {
          dirtyRemoteDocs[DOC_SYNC_META] = serializeDocSyncMeta(
            filterDocSyncMeta(parsedRemoteDocMeta, dirtyRemoteNames),
          );
        }
      }

      const imported = await importSyncMeta(
        this.opts.storage,
        {...remoteMeta, documents: cleanRemoteDocs},
        'merge',
        plainCipher,
        {preferIncoming: true},
      );

      await this.logsApplied(imported.logStreams);

      if (dirtyRemoteNames.size > 0 && !this.stopped) {
        await importSyncMeta(
          this.opts.storage,
          {version: 1, collections: {}, documents: dirtyRemoteDocs, logs: {}},
          'merge',
          plainCipher,
          {preferIncoming: false},
        );
      }

      // Multi-thread updates and SSE reconnects emit `all`: diff manifests and pull any changed threads & blobs.
      if (!this.stopped) {
        const [localManifest, remoteManifest] = await Promise.all([
          buildSyncManifest(this.opts.storage, {dataDir: this.opts.dataDir}),
          this.fetchJson<SyncManifest>(API_ROUTES.syncManifest),
        ]);

        if (!this.stopped) {
          const toPull = diffSyncManifests(
            remoteManifest,
            localManifest,
            'merge',
          );

          const pullableThreadIds: string[] = [];

          for (const id of toPull.threadIds) {
            if (this.conflictedThreads.has(id)) continue;

            if (
              this.dirtyThreads.has(id) ||
              this.inflightThreads.has(id) ||
              this.pendingConflictBases.has(id)
            ) {
              this.pendingRemoteResync = true;
              continue;
            }

            pullableThreadIds.push(id);
          }

          for (
            let i = 0;
            i < pullableThreadIds.length;
            i += THREAD_FETCH_BATCH_SIZE
          ) {
            if (this.stopped) break;
            const batchIds = pullableThreadIds.slice(
              i,
              i + THREAD_FETCH_BATCH_SIZE,
            );

            const gensBefore = new Map(
              batchIds.map(id => [id, this.threadUploadGen.get(id) ?? 0]),
            );

            const res = await this.postJson<{
              version: 1;
              threads: Record<string, ThreadData>;
            }>(API_ROUTES.syncThreadsFetch, {ids: batchIds});

            if (this.stopped) break;

            // Re-check dirty/in-flight/conflicted and upload generation after the async fetch so stale responses never overwrite newer local state.
            const fetched: Record<string, ThreadData> = {};

            const refetchCleanIds: string[] = [];

            for (const [id, data] of Object.entries(res.threads ?? {})) {
              if (this.conflictedThreads.has(id)) continue;

              const hasLocalEdit =
                this.dirtyThreads.has(id) ||
                this.inflightThreads.has(id) ||
                this.pendingConflictBases.has(id);

              if (hasLocalEdit) {
                this.pendingRemoteResync = true;
                continue;
              }

              if (
                (this.threadUploadGen.get(id) ?? 0) !==
                (gensBefore.get(id) ?? 0)
              ) {
                refetchCleanIds.push(id);
                continue;
              }

              fetched[id] = data;
            }

            // Import clean threads in this batch FIRST before awaiting any individual re-fetches
            // so a local edit arriving during a re-fetch cannot be overwritten by an older batch entry.
            if (Object.keys(fetched).length > 0) {
              await importSyncThreadBatch(this.opts.storage, {
                version: 1,
                mode: 'merge',
                threads: fetched,
              });

              for (const id of Object.keys(fetched)) {
                const incomingLen = fetched[id]?.events?.length;

                if (
                  incomingLen !== undefined &&
                  incomingLen >= (this.syncedThreadCounts.get(id) ?? 0)
                ) {
                  this.syncedThreadCounts.set(id, incomingLen);
                }

                await this.opts.onRemoteApplied({threadId: id});
              }
            }

            for (const id of refetchCleanIds) {
              await this.runRemoteChange({threadId: id});
            }
          }

          if (toPull.blobKeys.length > 0 && !this.stopped) {
            // Preserve any local file modified since its last synced hash by saving the Cloud copy as a conflict sibling.
            const blobConflicts = new Set<string>();

            for (const key of toPull.blobKeys) {
              const localMeta = localManifest.blobs[key];
              if (!localMeta) continue;
              const syncedHash = this.syncedBlobHashes.get(key);

              if (
                localMeta.sha256 &&
                syncedHash !== undefined &&
                syncedHash !== localMeta.sha256
              ) {
                blobConflicts.add(key);
              } else if (syncedHash === undefined) {
                blobConflicts.add(key);
              }
            }

            await this.downloadBlobs(
              toPull.blobKeys,
              blobConflicts,
              new Set(Object.keys(localManifest.blobs)),
            );
          }
        }
      }

      await this.opts.onRemoteApplied(scope);

      if (this.remoteChangeErrored && !this.stopped) {
        this.remoteChangeErrored = false;
        this.resetRemoteRetry();
        if (!this.watcher) this.startWatcher();

        if (
          !this.flushRunning &&
          !this.initialSyncRunning &&
          !this.retryTimer &&
          !this.watcherRetryTimer
        ) {
          this.opts.onState('idle');
        }
      }
    } catch (err) {
      if (this.stopped || isAbortError(err)) return;

      if (err instanceof HttpStatusError && err.status === 401) {
        this.pendingRemoteResync = true;
        this.remoteChangeErrored = true;
        this.opts.onState('error', 'Verifying cloud session…');
        this.opts.account.onUnauthorized?.();
        this.scheduleRemoteRetry();
      } else if (err instanceof HttpStatusError && err.status === 426) {
        this.pendingRemoteResync = true;
        this.remoteChangeErrored = true;
        this.opts.onState('error', err.message);
        this.scheduleRemoteRetry();
      }
    }
  }

  private async uploadThreadIds(
    threadIds: readonly string[],
    mode: 'merge' | 'replace',
    onBatchDone: (sentIds: string[]) => void,
    preferIncoming = false,
  ): Promise<void> {
    interface Chunk {
      ids: string[];
      threads: Record<string, ThreadData>;
    }

    const active = new Set<Promise<void>>();
    const allPromises: Promise<void>[] = [];
    let firstError: unknown;

    const enqueue = async (chunk: Chunk) => {
      const p: Promise<void> = (async () => {
        if (this.stopped) return;
        const baseEventCounts: Record<string, number> = {};

        if (preferIncoming) {
          for (const id of chunk.ids) {
            const base = this.syncedThreadCounts.get(id);
            if (base !== undefined) baseEventCounts[id] = base;
          }
        }

        const result = await this.postGzipJson<{
          written?: number;
          skipped?: number;
          writtenIds?: string[];
          skippedIds?: string[];
          unchangedIds?: string[];
          conflictedIds?: string[];
        }>(API_ROUTES.syncThreads, {
          version: 1 as const,
          mode,
          ...(preferIncoming && {preferIncoming: true}),
          ...(Object.keys(baseEventCounts).length > 0 && {baseEventCounts}),
          threads: chunk.threads,
        });

        const acceptedIds =
          result?.writtenIds ?? ((result?.skipped ?? 0) === 0 ? chunk.ids : []);

        const unchangedIds = result?.unchangedIds ?? [];

        let clearedPendingConflict = false;

        for (const id of [...acceptedIds, ...unchangedIds]) {
          this.conflictedThreads.delete(id);
          this.threadUploadGen.set(id, (this.threadUploadGen.get(id) ?? 0) + 1);

          if (this.pendingConflictBases.delete(id)) {
            clearedPendingConflict = true;
          }

          this.syncedThreadCounts.set(
            id,
            chunk.threads[id]?.events?.length ?? 0,
          );
        }

        if (clearedPendingConflict) {
          await this.savePendingConflicts();
        }

        // If Cloud rejected a shorter local revision because another device changed the thread concurrently,
        // durably preserve the local revised copy as its own thread so neither copy is lost across restarts,
        // then fetch the Cloud copy into the original thread id.
        const conflictedIds =
          result?.conflictedIds ??
          (result?.unchangedIds ? [] : (result?.skippedIds ?? []));

        if (conflictedIds.length > 0 && !this.stopped) {
          await this.preserveConflictedThreads(conflictedIds, chunk.threads);
        }

        if (!this.stopped) onBatchDone(chunk.ids);
      })()
        .catch(err => {
          firstError ??= err;
        })
        .finally(() => {
          active.delete(p);
        });

      active.add(p);
      allPromises.push(p);

      if (active.size >= THREAD_UPLOAD_CONCURRENCY) {
        await Promise.race(active);
      }
    };

    let currentIds: string[] = [];
    let currentThreads: Record<string, ThreadData> = {};
    let currentBytes = 0;

    try {
      for (const id of threadIds) {
        if (this.stopped || firstError) break;
        if ((await this.opts.storage.threadLog.version(id)) === 0) continue;
        const data = await this.opts.storage.threadLog.read(id);
        const est = Buffer.byteLength(JSON.stringify(data), 'utf8');

        if (
          currentIds.length > 0 &&
          currentBytes + est > SYNC_THREAD_BATCH_BYTES
        ) {
          await enqueue({ids: currentIds, threads: currentThreads});
          currentIds = [];
          currentThreads = {};
          currentBytes = 0;
        }

        currentIds.push(id);
        currentThreads[id] = data;
        currentBytes += est;

        if (currentBytes >= SYNC_THREAD_BATCH_BYTES) {
          await enqueue({ids: currentIds, threads: currentThreads});
          currentIds = [];
          currentThreads = {};
          currentBytes = 0;
        }
      }

      if (currentIds.length > 0 && !this.stopped && !firstError) {
        await enqueue({ids: currentIds, threads: currentThreads});
      }
    } finally {
      await Promise.all(allPromises);
    }

    if (firstError) throw firstError;
  }

  private async uploadBlobsBatched(
    keys: readonly string[],
    manifest: SyncManifest,
  ): Promise<void> {
    const smallKeys: string[] = [];
    const largeKeys: string[] = [];

    for (const key of keys) {
      const sz = manifest.blobs[key]?.size ?? 0;
      if (sz < SYNC_SMALL_BLOB_BYTES) smallKeys.push(key);
      else largeKeys.push(key);
    }

    const uploadSingle = async (key: string, bytes: Uint8Array) => {
      await this.withRetry(async () => {
        const res = await this.fetchImpl(
          `${this.base}${API_ROUTES.syncBlob}?key=${encodeURIComponent(key)}`,
          {
            method: 'PUT',
            headers: {
              authorization: `Bearer ${this.opts.account.token}`,
              'content-type': 'application/octet-stream',
              'x-werk-origin': this.origin,
              [API_VERSION_HEADER]: String(HOST_API_VERSION),
            },
            body: Buffer.from(bytes),
            signal: this.ac.signal,
          },
        );

        const hostRefusal = refuseHostVersion(
          res.headers?.get?.(API_VERSION_HEADER),
        );

        if (hostRefusal) throw new HttpStatusError(426, hostRefusal);

        if (!res.ok) {
          const text = await res.text().catch(() => '');
          throw new HttpStatusError(
            res.status,
            `Upload blob ${key} failed (${res.status})${text ? `: ${text}` : ''}.`,
          );
        }
      });
    };

    const smallBatches: string[][] = [];
    let batch: string[] = [];
    let batchBytes = 0;

    for (const key of smallKeys) {
      const sz = Math.max(manifest.blobs[key]?.size ?? 1024, 1);

      if (batch.length > 0 && batchBytes + sz > SYNC_BLOB_BATCH_BYTES) {
        smallBatches.push(batch);
        batch = [];
        batchBytes = 0;
      }

      batch.push(key);
      batchBytes += sz;
    }

    if (batch.length > 0) smallBatches.push(batch);

    await runWithConcurrency(
      smallBatches,
      SMALL_BLOB_BATCH_CONCURRENCY,
      async batchKeys => {
        const loaded: {key: string; bytes: Uint8Array}[] = [];

        for (const key of batchKeys) {
          const bytes = await readSyncBlob(key, {dataDir: this.opts.dataDir});
          if (bytes) loaded.push({key, bytes});
        }

        if (loaded.length === 0) return;

        if (this.blobBatchSupported) {
          const blobs: Record<string, string> = {};

          for (const {key, bytes} of loaded) {
            blobs[key] = Buffer.from(
              bytes.buffer,
              bytes.byteOffset,
              bytes.byteLength,
            ).toString('base64');
          }

          try {
            const payload: SyncBlobBatch = {version: 1, blobs};
            await this.postGzipJson(API_ROUTES.syncBlobsBatch, payload);

            for (const {key} of loaded) {
              const meta = manifest.blobs[key];
              const hash = meta?.sha256 ?? meta?.md5 ?? String(meta?.size ?? 0);
              this.syncedBlobHashes.set(key, hash);
            }

            return;
          } catch (err) {
            if (err instanceof HttpStatusError && err.status === 404) {
              this.blobBatchSupported = false;
            } else {
              throw err;
            }
          }
        }

        for (const {key, bytes} of loaded) {
          if (this.stopped) return;
          await uploadSingle(key, bytes);
          const meta = manifest.blobs[key];
          const hash = meta?.sha256 ?? meta?.md5 ?? String(meta?.size ?? 0);
          this.syncedBlobHashes.set(key, hash);
        }
      },
      this.ac.signal,
    );

    await runWithConcurrency(
      largeKeys,
      LARGE_BLOB_CONCURRENCY,
      async key => {
        const bytes = await readSyncBlob(key, {dataDir: this.opts.dataDir});

        if (bytes) {
          await uploadSingle(key, bytes);
          const meta = manifest.blobs[key];
          const hash = meta?.sha256 ?? meta?.md5 ?? String(meta?.size ?? 0);
          this.syncedBlobHashes.set(key, hash);
        }
      },
      this.ac.signal,
    );
  }

  /**
   * Durably preserves a competing Cloud revision when Cloud rejects a shorter local edit:
   * saves Cloud's copy under a deterministic fork id (`<id>-cloud-<hash>`) without ever
   * overwriting the local thread (so concurrent local replies cannot be lost and retries never duplicate forks),
   * then advances `syncedThreadCounts` to Cloud's event count so the next upload reconciles cleanly.
   */
  private async preserveConflictedThreads(
    ids: readonly string[],
    localCopies: Record<string, ThreadData>,
  ): Promise<void> {
    const res = await this.postJson<{
      version: 1;
      threads: Record<string, ThreadData>;
    }>(API_ROUTES.syncThreadsFetch, {ids: [...ids]});

    if (this.stopped) return;

    const remoteThreads = res.threads ?? {};
    const existingRecords = (await this.opts.storage.workspace.load(
      'threads',
    )) as ({id: string; title?: string; updatedAt?: string} & Record<
      string,
      unknown
    >)[];

    const recordById = new Map(existingRecords.map(r => [r.id, r]));
    const threadOrder = existingRecords.map(r => r.id);
    const nowIso = new Date().toISOString();
    let createdFork = false;

    for (const id of ids) {
      if (this.stopped) break;

      const remoteData = remoteThreads[id];

      if (!remoteData) {
        this.conflictedThreads.add(id);
        continue;
      }

      const localVersion = await this.opts.storage.threadLog.version(id);
      const latestLocal =
        localVersion !== 0
          ? await this.opts.storage.threadLog.read(id)
          : localCopies[id];

      const remoteEventsJson = JSON.stringify(remoteData.events ?? []);
      const localEventsJson = JSON.stringify(latestLocal?.events ?? []);
      const remoteLen = remoteData.events?.length ?? 0;

      // Exact same history: mark synced without creating a conflict fork.
      if (localEventsJson === remoteEventsJson) {
        this.conflictedThreads.delete(id);
        this.syncedThreadCounts.set(id, remoteLen);
        continue;
      }

      // Deterministic fork id keyed on Cloud's content hash so retries reuse the same fork instead of duplicating it.
      const remoteHash = createHash('sha256')
        .update(remoteEventsJson)
        .digest('hex')
        .slice(0, 12);

      const forkId = `${id}-cloud-${remoteHash}`;

      if (!recordById.has(forkId)) {
        await this.opts.storage.threadLog.write(forkId, remoteData);

        const origRecord = recordById.get(id);

        if (origRecord) {
          const forkRecord = {
            ...origRecord,
            id: forkId,
            title: `${origRecord.title ?? 'Thread'} (cloud conflict)`,
            updatedAt: nowIso,
          };

          recordById.set(forkId, forkRecord);
          threadOrder.push(forkId);

          await this.opts.storage.workspace.write({
            threads: {
              put: [forkRecord],
              delete: [],
              order: [...threadOrder],
            },
          });
        }

        this.dirtyMeta = true;
        this.dirtyThreads.add(forkId);
        createdFork = true;
      }

      // Local thread stays untouched; durably persist Cloud's current length as the base so even across a restart,
      // startup sync will not overwrite the local revision and the next upload of `id` succeeds.
      this.conflictedThreads.delete(id);
      this.syncedThreadCounts.set(id, remoteLen);
      this.pendingConflictBases.set(id, remoteLen);
      this.dirtyThreads.add(id);
    }

    await this.savePendingConflicts();

    if (createdFork) {
      await this.opts.onRemoteApplied('all');
    }
  }

  private async loadPendingConflicts(): Promise<void> {
    const raw = await this.opts.storage.documents.read(PENDING_CONFLICTS_DOC);
    if (!raw) return;

    try {
      const parsed = JSON.parse(raw) as Record<string, unknown>;

      for (const [id, base] of Object.entries(parsed)) {
        if (typeof base === 'number' && Number.isFinite(base)) {
          this.pendingConflictBases.set(id, base);
          this.syncedThreadCounts.set(id, base);
        }
      }
    } catch {
      // Ignore corrupt local checkpoint.
    }
  }

  private async savePendingConflicts(): Promise<void> {
    if (this.pendingConflictBases.size === 0) {
      await this.opts.storage.documents.write(PENDING_CONFLICTS_DOC, '{}');

      return;
    }

    await this.opts.storage.documents.write(
      PENDING_CONFLICTS_DOC,
      JSON.stringify(Object.fromEntries(this.pendingConflictBases)),
    );
  }

  private async downloadBlobs(
    keys: readonly string[],
    conflictKeys: ReadonlySet<string>,
    localManifestKeys: ReadonlySet<string> = new Set(),
  ): Promise<void> {
    await runWithConcurrency(
      keys,
      LARGE_BLOB_CONCURRENCY,
      async key => {
        const bytes = await this.withRetry(async () => {
          const res = await this.fetchImpl(
            `${this.base}${API_ROUTES.syncBlob}?key=${encodeURIComponent(key)}`,
            {
              headers: {
                authorization: `Bearer ${this.opts.account.token}`,
                [API_VERSION_HEADER]: String(HOST_API_VERSION),
              },
              signal: this.ac.signal,
            },
          );

          const hostRefusal = refuseHostVersion(
            res.headers?.get?.(API_VERSION_HEADER),
          );

          if (hostRefusal) throw new HttpStatusError(426, hostRefusal);

          if (res.status === 404) return undefined;

          if (!res.ok) {
            const text = await res.text().catch(() => '');
            throw new HttpStatusError(
              res.status,
              `Download blob ${key} failed (${res.status})${text ? `: ${text}` : ''}.`,
            );
          }

          return new Uint8Array(await res.arrayBuffer());
        });

        if (bytes && !this.stopped) {
          // Also preserve any existing on-disk file excluded from the local manifest (e.g. local file grown past 25 MiB, even in the same session).
          const existsUnmanifested =
            !conflictKeys.has(key) &&
            !localManifestKeys.has(key) &&
            Boolean(this.opts.dataDir) &&
            (await blobExistsOnDisk(key, this.opts.dataDir));

          if (conflictKeys.has(key) || existsUnmanifested) {
            // Preserve both versions when the same blob path was edited locally and on Cloud.
            const dot = key.lastIndexOf('.');
            const slash = key.lastIndexOf('/');
            const conflictKey =
              dot > slash
                ? `${key.slice(0, dot)}.cloud-conflict${key.slice(dot)}`
                : `${key}.cloud-conflict`;

            await writeSyncBlob(conflictKey, bytes, {
              dataDir: this.opts.dataDir,
            });
          } else {
            await writeSyncBlob(key, bytes, {dataDir: this.opts.dataDir});
            const sha256 = createHash('sha256').update(bytes).digest('hex');
            this.syncedBlobHashes.set(key, sha256);
          }
        }
      },
      this.ac.signal,
    );
  }

  private async fetchJson<T>(path: string): Promise<T> {
    return this.withRetry(async () => {
      const res = await this.fetchImpl(`${this.base}${path}`, {
        headers: {
          authorization: `Bearer ${this.opts.account.token}`,
          [API_VERSION_HEADER]: String(HOST_API_VERSION),
          // Lets the server answer with this computer's own folder and worktree paths.
          'x-werk-host-id': this.opts.hostId,
        },
        signal: this.ac.signal,
      });

      const hostRefusal = refuseHostVersion(
        res.headers?.get?.(API_VERSION_HEADER),
      );

      if (hostRefusal) throw new HttpStatusError(426, hostRefusal);

      if (!res.ok) {
        const text = await res.text().catch(() => '');
        throw new HttpStatusError(
          res.status,
          `GET ${path} failed (${res.status})${text ? `: ${text}` : ''}.`,
        );
      }

      return (await res.json()) as T;
    });
  }

  private async postJson<T>(path: string, body: unknown): Promise<T> {
    return this.withRetry(async () => {
      const res = await this.fetchImpl(`${this.base}${path}`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${this.opts.account.token}`,
          'content-type': 'application/json',
          'x-werk-origin': this.origin,
          [API_VERSION_HEADER]: String(HOST_API_VERSION),
        },
        body: JSON.stringify(body),
        signal: this.ac.signal,
      });

      const hostRefusal = refuseHostVersion(
        res.headers?.get?.(API_VERSION_HEADER),
      );

      if (hostRefusal) throw new HttpStatusError(426, hostRefusal);

      if (!res.ok) {
        const text = await res.text().catch(() => '');
        throw new HttpStatusError(
          res.status,
          `POST ${path} failed (${res.status})${text ? `: ${text}` : ''}.`,
        );
      }

      return (await res.json()) as T;
    });
  }

  private async postGzipJson<T = unknown>(
    path: string,
    body: unknown,
  ): Promise<T | undefined> {
    const gz = await gzipAsync(Buffer.from(JSON.stringify(body), 'utf8'));

    return this.withRetry(async () => {
      const res = await this.fetchImpl(`${this.base}${path}`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${this.opts.account.token}`,
          'content-type': 'application/json',
          'content-encoding': 'gzip',
          'x-werk-origin': this.origin,
          [API_VERSION_HEADER]: String(HOST_API_VERSION),
        },
        body: gz,
        signal: this.ac.signal,
      });

      const hostRefusal = refuseHostVersion(
        res.headers?.get?.(API_VERSION_HEADER),
      );

      if (hostRefusal) throw new HttpStatusError(426, hostRefusal);

      if (!res.ok) {
        const text = await res.text().catch(() => '');
        throw new HttpStatusError(
          res.status,
          `POST ${path} failed (${res.status})${text ? `: ${text}` : ''}.`,
        );
      }

      return (await res.json().catch(() => undefined)) as T | undefined;
    });
  }

  private async withRetry<T>(fn: () => Promise<T>, attempts = 3): Promise<T> {
    let lastErr: unknown;

    for (let i = 0; i < attempts; i++) {
      if (this.stopped) throw new Error('Sync stopped.');

      try {
        return await fn();
      } catch (err) {
        lastErr = err;
        if (this.stopped || isAbortError(err)) throw err;

        // Never retry HTTP 4xx (401 auth errors, 400 validation errors, 404 unsupported endpoint).
        if (
          err instanceof HttpStatusError &&
          err.status >= 400 &&
          err.status < 500
        ) {
          throw err;
        }

        if (i + 1 < attempts) {
          await new Promise(resolve => setTimeout(resolve, 400 * (i + 1)));
        }
      }
    }

    throw lastErr;
  }
}

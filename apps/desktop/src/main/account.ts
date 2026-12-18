import {createHash, randomBytes} from 'node:crypto';

import {
  measureStorage as measureLocalStorage,
  openStorage,
  optimizeStorage as optimizeLocalStorage,
} from '@n8n-loop/host/desktop';
import {API_ROUTES} from '@n8n-loop/protocol/constants';
import {callRemoteHost} from '@n8n-loop/protocol/host-api/http-transport';
import type {
  AccountStatus,
  AccountSyncProgress,
  GhTokenSyncResult,
  StorageOptimizeResult,
  StorageUsage,
} from '@n8n-loop/protocol/host-api/types';

import {
  base64url,
  readGhToken,
  runLoopbackAuth,
  sha256Hex,
  SignInCancelledError,
} from './account/oauth';
import {
  clearPendingSync as clearPendingSyncFile,
  DEFAULT_SERVER_URL,
  loadAccountState,
  normalizeServerUrl,
  type PendingBackgroundSync,
  readPendingSync as readPendingSyncFile,
  saveAccountState,
  type StoredAccountSession,
  writePendingSync as writePendingSyncFile,
} from './account/session-store';
import {AccountSyncTransfer} from './account/sync-transfer';
import {serverFlag} from './server-flag';

export type {StoredAccountSession};

/** Optional host-lifecycle hooks used when initial sync transitions the desktop between local and cloud hosts. */
export interface AccountSyncHooks {
  /** Pause/close the local host before reading or writing local storage so there is no concurrent writer. */
  beforeExportLocal?: () => Promise<void>;
  /** Restart the local host if sync is cancelled, fails, or stays on local storage. */
  rollbackLocal?: () => Promise<void>;
  /** Switch the app to the cloud host once initial sync completes. */
  onSignedIn?: (session: StoredAccountSession) => Promise<void>;
}

/**
 * Single source of truth for whether a stored account session has completed initial sync and may use the remote
 * cloud host. Legacy sessions without an explicit `synced: true` stay on the local host until synced.
 */
function isSessionSynced(session: StoredAccountSession | null): boolean {
  return session?.synced === true;
}

/**
 * Manages the optional cloud account on desktop: stores the session token in OS keychain (`safeStorage`), drives
 * loopback PKCE sign-in in the system browser, uploads local storage on sign-in, copies account storage down to local
 * Postgres on sign-out, and keeps the user's `gh auth token` synced to the account.
 *
 * When signed out (the default for all existing users), nothing here runs except reading the absent file.
 */
export class AccountManager {
  private session: StoredAccountSession | null = null;
  private serverUrl: string = DEFAULT_SERVER_URL;
  private autoSync = false;
  private loaded = false;
  private hasUnreadableSession = false;
  private unexpectedSignOut: {reason: string; email?: string} | undefined;
  private unauthorizedCheck: Promise<void> | null = null;
  private busy: AccountStatus['busy'] | undefined;
  private syncProgress: AccountSyncProgress | undefined;
  private error: string | undefined;
  private activeSignIn: {cancel: (byUser?: boolean) => void} | undefined;
  private authSyncAbort: AbortController | null = null;
  private bgSyncAbort: AbortController | null = null;
  private bgSyncPromise: Promise<void> | null = null;
  private bgSyncRetryTimer: ReturnType<typeof setTimeout> | null = null;
  private bgSyncRetryCount = 0;
  private readonly transfer: AccountSyncTransfer;
  private readonly dataDir: () => string;
  private readonly onChanged: (status: AccountStatus) => void;

  constructor(
    dataDir: () => string,
    onChanged: (status: AccountStatus) => void,
    options?: {deferLoad?: boolean},
  ) {
    this.dataDir = dataDir;
    this.onChanged = onChanged;
    this.transfer = new AccountSyncTransfer({
      dataDir,
      setSyncProgress: progress => this.setSyncProgress(progress),
      writePendingSync: state => this.writePendingSync(state),
      clearPendingSync: () => this.clearPendingSync(),
    });

    if (!options?.deferLoad) this.init();
  }

  /** Loads the persisted session from disk/keychain once Electron is ready (`app.whenReady()`). */
  init(): void {
    if (this.loaded) return;
    this.loaded = true;
    this.load();
  }

  /** Current session if signed in; null when signed out. */
  get current(): StoredAccountSession | null {
    return this.session;
  }

  /** Whether the desktop should connect to the remote cloud host (only after initial sync completes). */
  get usesRemoteHost(): boolean {
    return isSessionSynced(this.session);
  }

  status(): AccountStatus {
    const cloudActive = this.usesRemoteHost;

    return {
      signedIn: Boolean(this.session),
      cloudActive,
      serverUrl: this.serverUrl,
      autoSync: this.autoSync,
      ...(this.session && !cloudActive && {pendingInitialSync: true}),
      ...(this.session && {
        account: {
          id: this.session.accountId,
          email: this.session.email,
          name: this.session.name ?? this.session.email,
        },
      }),
      ...(this.busy && {busy: this.busy}),
      ...(this.syncProgress && {syncProgress: this.syncProgress}),
      ...(this.error && {error: this.error}),
      ...(this.unexpectedSignOut && {
        unexpectedSignOut: this.unexpectedSignOut,
      }),
    };
  }

  /** Clears the unexpected sign-out notice once the user has dismissed it. */
  dismissUnexpectedSignOut(): AccountStatus {
    if (!this.unexpectedSignOut) return this.status();
    this.unexpectedSignOut = undefined;
    this.emit();

    return this.status();
  }

  /**
   * Called when a cloud RPC returns 401. Confirms against `GET /api/me` so transient proxy/DB blips never log the
   * user out; only a confirmed 401 clears the local session and surfaces the unexpected sign-out popup.
   */
  handleUnauthorized(hooks: {onSignedOut: () => Promise<void>}): Promise<void> {
    if (this.unauthorizedCheck) return this.unauthorizedCheck;
    const active = this.session;
    if (!active || this.busy === 'signing-out') return Promise.resolve();

    const check = (async () => {
      let confirmed = false;

      try {
        const res = await fetch(`${active.serverUrl}${API_ROUTES.me}`, {
          headers: {authorization: `Bearer ${active.token}`},
        });

        confirmed = res.status === 401;
      } catch {
        // Network or server outage: keep the session intact.
        return;
      }

      if (!confirmed) return;
      if (this.session?.token !== active.token) return;
      if (this.busy === 'signing-out') return;

      const wasRemote = this.usesRemoteHost;
      await this.stopBackgroundSync();
      this.clearPendingSync();

      this.session = null;
      this.hasUnreadableSession = false;
      this.busy = undefined;
      this.syncProgress = undefined;
      this.error = undefined;
      this.unexpectedSignOut = {
        reason:
          'Your cloud session is no longer active. It may have been ended from another device or reset on the server.',
        email: active.email,
      };

      this.save();
      this.emit();

      if (wasRemote) {
        await hooks.onSignedOut();
      }
    })().finally(() => {
      this.unauthorizedCheck = null;
    });

    this.unauthorizedCheck = check;

    return check;
  }

  private setSyncProgress(progress: AccountSyncProgress | undefined): void {
    this.syncProgress = progress;
    this.emit();
  }

  private emit(): void {
    this.onChanged(this.status());
  }

  private load(): void {
    const state = loadAccountState(this.dataDir());
    this.session = state.session;
    this.serverUrl = state.serverUrl;
    this.autoSync = state.autoSync;
    this.hasUnreadableSession = Boolean(state.hasUnreadableSession);

    if (state.loadError) {
      this.unexpectedSignOut = {reason: state.loadError};
    }
  }

  private save(): void {
    // Never overwrite a session file we couldn't decrypt (e.g. locked keychain); wait for explicit sign-in or sign-out.
    if (!this.session && this.hasUnreadableSession) return;

    saveAccountState(this.dataDir(), {
      session: this.session,
      serverUrl: this.serverUrl,
      autoSync: this.autoSync,
    });
  }

  private readPendingSync(): PendingBackgroundSync | null {
    return readPendingSyncFile(this.dataDir());
  }

  private writePendingSync(state: PendingBackgroundSync): void {
    writePendingSyncFile(this.dataDir(), state);
  }

  private clearPendingSync(): void {
    clearPendingSyncFile(this.dataDir());
  }

  /** Resumes any unfinished background upload from an earlier fast sign-in (safe to call on startup). */
  resumeBackgroundSyncIfNeeded(): void {
    if (!this.session || !this.usesRemoteHost) return;
    const pending = this.readPendingSync();
    if (!pending) return;

    if (pending.accountId !== this.session.accountId) {
      this.clearPendingSync();

      return;
    }

    void this.runBackgroundSync(this.session);
  }

  private clearBgSyncRetry(): void {
    if (this.bgSyncRetryTimer) {
      clearTimeout(this.bgSyncRetryTimer);
      this.bgSyncRetryTimer = null;
    }
  }

  /** Cleanly stops an in-flight background upload (called on sign-out and app quit). */
  async stopBackgroundSync(): Promise<void> {
    this.clearBgSyncRetry();
    this.bgSyncRetryCount = 0;

    if (this.bgSyncAbort) {
      this.bgSyncAbort.abort();
      this.bgSyncAbort = null;
    }

    if (this.bgSyncPromise) {
      await this.bgSyncPromise.catch(() => {});
    }
  }

  setServerUrl(raw: string): AccountStatus {
    this.serverUrl = normalizeServerUrl(raw);
    this.save();
    this.emit();

    return this.status();
  }

  setAutoSync(enabled: boolean): AccountStatus {
    this.autoSync = Boolean(enabled);
    this.save();
    this.emit();

    return this.status();
  }

  /** Starts an explicit background upload of local data into the signed-in cloud account. */
  startSyncUpload(hooks?: AccountSyncHooks): AccountStatus {
    const active = this.session;

    if (!active) {
      throw new Error('Sign in before syncing local data to the cloud.');
    }

    if (this.busy || this.bgSyncAbort) {
      return this.status();
    }

    this.error = undefined;
    void this.runManualUpload(active, hooks);

    return this.status();
  }

  /** Starts an explicit background download of cloud account data into local storage. */
  startSyncDownload(hooks?: AccountSyncHooks): AccountStatus {
    const active = this.session;

    if (!active) {
      throw new Error(
        'Sign in before downloading cloud data to this computer.',
      );
    }

    if (this.busy || this.bgSyncAbort) {
      return this.status();
    }

    this.error = undefined;
    void this.runManualDownload(active, hooks);

    return this.status();
  }

  /** Skips an active sign-in/sign-out sync or cancels an in-flight background sync. */
  cancelSync(): AccountStatus {
    if (this.authSyncAbort) {
      this.authSyncAbort.abort();
      this.syncProgress = undefined;
      this.emit();

      return this.status();
    }

    this.clearBgSyncRetry();
    this.bgSyncRetryCount = 0;

    if (this.bgSyncAbort) {
      this.bgSyncAbort.abort();
      this.bgSyncAbort = null;
      this.clearPendingSync();
      this.syncProgress = undefined;
      this.emit();
    }

    return this.status();
  }

  /** Cancels a sign-in that is waiting for the browser; does nothing when none is waiting. */
  cancelSignIn(): AccountStatus {
    const active = this.activeSignIn;
    if (!active) return this.status();

    this.busy = undefined;
    this.error = undefined;
    this.emit();
    active.cancel(true);

    return this.status();
  }

  /** Measures the current size of local synced blob storage on disk. */
  async storageUsage(): Promise<StorageUsage> {
    return measureLocalStorage(this.dataDir());
  }

  /** Optimizes local synced blob storage (legacy preview CAS migration, gzipping logs/patches, GC). */
  async optimizeStorage(): Promise<StorageOptimizeResult> {
    if (this.busy || this.syncProgress) {
      throw new Error('Wait for sync to finish before optimizing storage.');
    }

    return optimizeLocalStorage(this.dataDir());
  }

  /**
   * Starts a loopback PKCE sign-in in the system browser against `serverUrl`, exchanges the code for a session token,
   * uploads the user's local storage into the account (merge mode, never clobbering existing account data),
   * syncs `gh auth token`, and calls `onSignedIn` so main can switch the window to the cloud host.
   */
  async signIn(
    requestedServerUrl: string | undefined,
    hooks: {
      /** Pause/close the local host before reading local storage so there is no concurrent writer. */
      beforeExportLocal: () => Promise<void>;
      /** Restart the local host if upload fails after `beforeExportLocal` stopped it. */
      rollbackLocal?: () => Promise<void>;
      /** Switch the app to the newly signed-in account. */
      onSignedIn: (session: StoredAccountSession) => Promise<void>;
    },
  ): Promise<AccountStatus> {
    this.activeSignIn?.cancel();

    if (requestedServerUrl?.trim()) {
      this.serverUrl = normalizeServerUrl(requestedServerUrl);
    }

    const base = this.serverUrl;
    const verifier = base64url(randomBytes(32));
    const challenge = base64url(createHash('sha256').update(verifier).digest());

    this.busy = 'signing-in';
    this.error = undefined;
    this.emit();

    try {
      const code = await this.runLoopbackAuth(base, challenge);

      const res = await fetch(`${base}/auth/token`, {
        method: 'POST',
        headers: {'content-type': 'application/json'},
        body: JSON.stringify({code, verifier}),
      });

      if (!res.ok) {
        const text = await res.text().catch(() => '');
        throw new Error(
          `Sign-in failed (${res.status})${text ? `: ${text}` : ''}.`,
        );
      }

      const payload = (await res.json()) as {
        token: string;
        account: {id: string; email: string; name?: string};
        session: {id: string};
      };

      const nextSession: StoredAccountSession = {
        serverUrl: base,
        token: payload.token,
        email: payload.account.email,
        ...(payload.account.name && {name: payload.account.name}),
        accountId: payload.account.id,
        sessionId: payload.session.id,
        synced: false,
      };

      let hasPendingBackground = false;

      if (this.autoSync) {
        this.busy = 'uploading';
        this.error = undefined;
        this.emit();

        const controller = new AbortController();
        this.authSyncAbort = controller;

        try {
          const result = await this.runInitialCutover(
            nextSession,
            controller.signal,
            hooks,
            {
              persistSession: () => {
                this.session = nextSession;
                this.hasUnreadableSession = false;
                this.unexpectedSignOut = undefined;
                this.busy = undefined;
                this.syncProgress = undefined;
                this.error = undefined;
                this.save();
              },
              revertOnSwitchFailure: () => {
                this.session = null;
                this.save();
              },
            },
          );

          hasPendingBackground = result.hasPendingBackground;

          if (!result.switched) {
            this.session = nextSession;
            this.hasUnreadableSession = false;
            this.unexpectedSignOut = undefined;
            this.busy = undefined;
            this.syncProgress = undefined;
            this.error = undefined;
            this.save();
          }
        } finally {
          if (this.authSyncAbort === controller) this.authSyncAbort = null;
        }
      } else {
        this.clearPendingSync();
        this.session = nextSession;
        this.hasUnreadableSession = false;
        this.unexpectedSignOut = undefined;
        this.busy = undefined;
        this.syncProgress = undefined;
        this.error = undefined;
        this.save();
      }

      this.emit();

      if (hasPendingBackground && this.usesRemoteHost) {
        void this.runBackgroundSync(nextSession);
      }

      return this.status();
    } catch (err) {
      this.busy = undefined;
      this.syncProgress = undefined;

      if (err instanceof SignInCancelledError && err.byUser) {
        this.error = undefined;
        this.emit();

        return this.status();
      }

      this.error = err instanceof Error ? err.message : String(err);
      this.emit();
      throw err;
    }
  }

  /**
   * Signs out of the cloud account: copies the account's storage snapshot down into the local Postgres database
   * (so the user keeps all threads, projects, settings, and keys locally), revokes the session on the server,
   * clears the stored token, and calls `onSignedOut` so main boots the local host again.
   */
  async signOut(hooks: {
    onSignedOut: () => Promise<void>;
    /** Override `autoSync` to force copying cloud data down before signing out (e.g. disabling cloud mode on launch). */
    copyDown?: boolean;
    /** Runs before emitting the failed status so callers (e.g. launch copy-down) can boot local storage first. */
    onCopyDownError?: (err: unknown) => Promise<void>;
  }): Promise<AccountStatus> {
    const active = this.session;

    if (!active) {
      this.busy = undefined;
      this.error = undefined;
      this.emit();

      return this.status();
    }

    const wasRemote = this.usesRemoteHost;
    const shouldCopyDown = wasRemote && (hooks.copyDown ?? this.autoSync);

    // Mark busy synchronously before the first `await` so a window opened right after sees the copy-down immediately.
    this.busy = 'signing-out';
    this.error = undefined;

    if (shouldCopyDown) {
      this.syncProgress = {
        direction: 'download',
        stage: 'preparing',
        label: 'Checking cloud data to copy down…',
        done: 0,
        total: 0,
        bytesDone: 0,
        bytesTotal: 0,
      };
    }

    this.emit();

    // Stop any background upload before copying down cloud state so local Postgres has no concurrent reader.
    await this.stopBackgroundSync();
    this.clearPendingSync();

    if (shouldCopyDown) {
      const controller = new AbortController();
      this.authSyncAbort = controller;

      try {
        await this.assertNoRunningCloudTurn(active, controller.signal);

        if (!controller.signal.aborted) {
          await this.transfer.copyAccountToLocal(active, controller.signal);
        }
      } catch (err) {
        if (!controller.signal.aborted) {
          this.busy = undefined;
          this.syncProgress = undefined;
          this.error =
            err instanceof Error
              ? err.message
              : `Couldn't copy account data down: ${String(err)}`;

          try {
            await hooks.onCopyDownError?.(err);
          } finally {
            this.emit();
          }

          throw err;
        }
      } finally {
        if (this.authSyncAbort === controller) this.authSyncAbort = null;
      }
    }

    // Revoke on the server (best effort — bounded so an unresponsive server never stalls sign-out or startup).
    await fetch(`${active.serverUrl}${API_ROUTES.signOut}`, {
      method: 'POST',
      headers: {authorization: `Bearer ${active.token}`},
      signal: AbortSignal.timeout(5_000),
    }).catch(() => {});

    this.session = null;
    this.hasUnreadableSession = false;
    this.unexpectedSignOut = undefined;
    this.busy = undefined;
    this.syncProgress = undefined;
    this.error = undefined;
    this.save();

    try {
      if (wasRemote) {
        await hooks.onSignedOut();
      }
    } finally {
      this.emit();
    }

    return this.status();
  }

  /**
   * Reads `gh auth token` from the local machine and uploads it to the signed-in account's `updateSettings({gitToken})`
   * when it has changed (or when `force` is true).
   */
  async syncGhToken(force = false): Promise<GhTokenSyncResult> {
    const active = this.session;
    if (!active) return {status: 'missing'};
    // Avoid pre-creating cloud settings.json/auth.json via token sync before initial upload completes.
    if (!isSessionSynced(active)) return {status: 'missing'};

    const token = await readGhToken();

    if (!token) {
      return {status: 'missing'};
    }

    const hash = sha256Hex(token);

    if (!force && active.ghTokenHash === hash) {
      return {status: 'unchanged'};
    }

    await callRemoteHost(
      {base: active.serverUrl, token: active.token},
      'updateSettings',
      [{gitToken: token}],
    );

    active.ghTokenHash = hash;
    this.save();

    return {status: 'synced'};
  }

  /** Checks whether any cloud thread is currently mid-turn so sign-out doesn't copy a half-finished turn. */
  private async assertNoRunningCloudTurn(
    session: StoredAccountSession,
    signal?: AbortSignal,
  ): Promise<void> {
    try {
      const ws = await callRemoteHost<{
        threads?: {id: string; title?: string; busy?: boolean}[];
      }>({base: session.serverUrl, token: session.token}, 'getWorkspace', [], {
        signal,
      });

      const running = (ws?.threads ?? []).filter(t => t.busy);

      if (running.length > 0) {
        throw new Error(
          `Stop the running thread (${running[0]!.title || running[0]!.id}) before signing out so no work is lost.`,
        );
      }
    } catch (err) {
      if (err instanceof Error && err.message.startsWith('Stop the running')) {
        throw err;
      }
      // Best-effort check: if workspace lookup fails, let copyAccountToLocal surface any server error.
    }
  }

  /**
   * Fast foreground sign-in sync (~5–10s):
   * 1. Diff local vs remote `/api/sync/manifest` so retries skip already-synced threads & blobs.
   * 2. Upload tiny eager config blobs (`themes/`, `skills/`, `bots/`).

   * 1. Local host is paused (`beforeExportLocal`) before reading local storage.
   * 2. Local data is uploaded via `uploadLocalToAccount`.
   * 3. `session.synced` only flips to `true` (and `onSignedIn` only runs) if upload completes without abort.
   * 4. On abort or failure, `session.synced` stays `false`, pending sync is cleared on abort, and `rollbackLocal`
   *    restarts the local host so the user is never stranded.
   * 5. Best-effort `syncGhToken()` runs only after the cutover succeeds.
   */
  private async runInitialCutover(
    session: StoredAccountSession,
    signal: AbortSignal,
    hooks?: AccountSyncHooks,
    opts?: {
      persistSession: () => void;
      revertOnSwitchFailure: () => void;
    },
  ): Promise<{switched: boolean; hasPendingBackground: boolean}> {
    let stoppedLocal = false;
    let switched = false;

    try {
      if (signal.aborted) {
        this.clearPendingSync();

        return {switched: false, hasPendingBackground: false};
      }

      await hooks?.beforeExportLocal?.();
      stoppedLocal = true;

      if (signal.aborted) {
        this.clearPendingSync();

        return {switched: false, hasPendingBackground: false};
      }

      const hasPendingBackground = await this.transfer.uploadLocalToAccount(
        session,
        signal,
      );

      if (signal.aborted) {
        this.clearPendingSync();

        return {switched: false, hasPendingBackground: false};
      }

      session.synced = true;
      opts?.persistSession();

      try {
        await hooks?.onSignedIn?.(session);
        switched = true;
      } catch (switchErr) {
        session.synced = false;
        opts?.revertOnSwitchFailure();
        throw switchErr;
      }

      // Best-effort sync of local `gh auth token` into the account after initial sync completes so cloud sandboxes
      // can clone immediately without pre-creating empty cloud settings/auth before the first upload.
      await this.syncGhToken().catch(() => {});

      return {switched: true, hasPendingBackground};
    } catch (err) {
      if (signal.aborted) {
        this.clearPendingSync();

        return {switched: false, hasPendingBackground: false};
      }

      throw err;
    } finally {
      if (stoppedLocal && !switched) {
        await hooks?.rollbackLocal?.().catch(() => {});
      }
    }
  }

  /**
   * Runs a manual upload of local data into the cloud account.
   * When the session has not yet completed initial sync (`!isSessionSynced(session)`), delegates to
   * `runInitialCutover` so pausing local storage, switching to the cloud host, and rolling back on cancel/failure
   * go through the exact same gate as `signIn()`.
   */
  private runManualUpload(
    session: StoredAccountSession,
    hooks?: AccountSyncHooks,
  ): Promise<void> {
    if (this.bgSyncAbort && this.bgSyncPromise) return this.bgSyncPromise;
    this.clearBgSyncRetry();

    const prev = this.bgSyncPromise;
    const controller = new AbortController();
    this.bgSyncAbort = controller;

    this.setSyncProgress({
      direction: 'upload',
      stage: 'preparing',
      label: 'Checking what needs to sync…',
      done: 0,
      total: 0,
      bytesDone: 0,
      bytesTotal: 0,
    });

    let task: Promise<void> | null = null;
    task = (async () => {
      const needsInitialCutover = !isSessionSynced(session);
      let hasPending = false;

      try {
        if (prev) await prev.catch(() => {});
        if (controller.signal.aborted) return;

        if (needsInitialCutover) {
          const result = await this.runInitialCutover(
            session,
            controller.signal,
            hooks,
            {
              persistSession: () => this.save(),
              revertOnSwitchFailure: () => this.save(),
            },
          );

          hasPending = result.hasPendingBackground;
        } else {
          hasPending = await this.transfer.uploadLocalToAccount(
            session,
            controller.signal,
          );
        }

        if (!controller.signal.aborted && !hasPending) {
          this.setSyncProgress(undefined);
        }
      } catch (err) {
        if (!controller.signal.aborted) {
          this.error =
            err instanceof Error
              ? err.message
              : `Couldn't upload local data: ${String(err)}`;

          this.setSyncProgress(undefined);
        }
      } finally {
        if (this.bgSyncAbort === controller) this.bgSyncAbort = null;
        if (this.bgSyncPromise === task) this.bgSyncPromise = null;
      }

      if (hasPending && !controller.signal.aborted && this.usesRemoteHost) {
        await this.runBackgroundSync(session);
      }
    })();

    this.bgSyncPromise = task;

    return task;
  }

  /**
   * Runs a manual download of cloud account data into local storage.
   * When the desktop is still running on the local host (`!isSessionSynced(session)`), pauses the local host around
   * the write so local Postgres has no concurrent writer, then restarts it.
   */
  private runManualDownload(
    session: StoredAccountSession,
    hooks?: AccountSyncHooks,
  ): Promise<void> {
    if (this.bgSyncAbort && this.bgSyncPromise) return this.bgSyncPromise;
    this.clearBgSyncRetry();

    const prev = this.bgSyncPromise;
    const controller = new AbortController();
    this.bgSyncAbort = controller;

    this.setSyncProgress({
      direction: 'download',
      stage: 'preparing',
      label: 'Checking cloud data to copy down…',
      done: 0,
      total: 0,
      bytesDone: 0,
      bytesTotal: 0,
    });

    let task: Promise<void> | null = null;
    task = (async () => {
      const pauseLocal = !isSessionSynced(session);
      let stoppedLocal = false;

      try {
        if (prev) await prev.catch(() => {});
        if (controller.signal.aborted) return;

        if (pauseLocal) {
          await hooks?.beforeExportLocal?.();
          stoppedLocal = true;
          if (controller.signal.aborted) return;
        }

        await this.transfer.copyAccountToLocal(session, controller.signal);

        if (!controller.signal.aborted) {
          this.setSyncProgress(undefined);
        }
      } catch (err) {
        if (!controller.signal.aborted) {
          this.error =
            err instanceof Error
              ? err.message
              : `Couldn't download cloud data: ${String(err)}`;

          this.setSyncProgress(undefined);
        }
      } finally {
        if (stoppedLocal) {
          await hooks?.rollbackLocal?.().catch(() => {});
        }

        if (this.bgSyncAbort === controller) this.bgSyncAbort = null;
        if (this.bgSyncPromise === task) this.bgSyncPromise = null;
      }
    })();

    this.bgSyncPromise = task;

    return task;
  }

  /**
   * Streams any remaining older threads and blobs silently in the background after sign-in,
   * checkpointing `pending-cloud-sync.json` after each batch so restarts resume seamlessly.
   */
  private runBackgroundSync(session: StoredAccountSession): Promise<void> {
    if (this.bgSyncPromise) return this.bgSyncPromise;
    this.clearBgSyncRetry();

    const controller = new AbortController();
    this.bgSyncAbort = controller;

    let task: Promise<void> | null = null;
    task = (async () => {
      const pending = this.readPendingSync();
      if (!pending || pending.accountId !== session.accountId) return;

      const dir = this.dataDir();
      const opened = await openStorage(dir, serverFlag(dir));

      try {
        const remainingThreads = new Set(pending.threadIds);
        const remainingBlobs = new Set(pending.blobKeys);
        let syncedThreads = pending.alreadySyncedThreads;

        const saveCheckpoint = () => {
          const nextSizes: Record<string, number> = {};

          for (const k of remainingBlobs) {
            nextSizes[k] = pending.blobSizes[k] ?? 0;
          }

          this.writePendingSync({
            ...pending,
            threadIds: [...remainingThreads],
            blobKeys: [...remainingBlobs],
            alreadySyncedThreads: syncedThreads,
            blobSizes: nextSizes,
          });
        };

        // Phase A: older threads in parallel batches.
        if (remainingThreads.size > 0 && !controller.signal.aborted) {
          const initialThreadCount = remainingThreads.size;
          let threadsDone = 0;

          this.setSyncProgress({
            direction: 'upload',
            stage: 'threads',
            label: `Syncing older threads (${syncedThreads} / ${pending.totalThreads})…`,
            done: 0,
            total: initialThreadCount,
            bytesDone: 0,
            bytesTotal: 0,
          });

          await this.transfer.uploadThreadIdsInParallel(
            session,
            opened.storage.threadLog,
            [...remainingThreads],
            controller.signal,
            sentIds => {
              for (const id of sentIds) remainingThreads.delete(id);
              threadsDone += sentIds.length;
              syncedThreads += sentIds.length;
              saveCheckpoint();

              this.setSyncProgress({
                direction: 'upload',
                stage: 'threads',
                label: `Syncing older threads (${syncedThreads} / ${pending.totalThreads})…`,
                done: threadsDone,
                total: initialThreadCount,
                bytesDone: 0,
                bytesTotal: 0,
              });
            },
          );
        }

        // Phase B: attachments & previews (batched small files + concurrent large files).
        if (remainingBlobs.size > 0 && !controller.signal.aborted) {
          const initialBlobList = [...remainingBlobs];
          const bytesTotal = initialBlobList.reduce(
            (sum, k) => sum + (pending.blobSizes[k] ?? 0),
            0,
          );

          let blobsDone = 0;
          let bytesDone = 0;

          this.setSyncProgress({
            direction: 'upload',
            stage: 'blobs',
            label: `Syncing files in background (0 / ${initialBlobList.length})…`,
            done: 0,
            total: initialBlobList.length,
            bytesDone: 0,
            bytesTotal,
          });

          await this.transfer.uploadBlobsBatched(
            session,
            dir,
            initialBlobList,
            pending.blobSizes,
            controller.signal,
            (count, bytes, uploadedKeys) => {
              for (const k of uploadedKeys) remainingBlobs.delete(k);
              blobsDone += count;
              bytesDone += bytes;
              saveCheckpoint();

              this.setSyncProgress({
                direction: 'upload',
                stage: 'blobs',
                label: `Syncing files in background (${blobsDone} / ${initialBlobList.length})…`,
                done: blobsDone,
                total: initialBlobList.length,
                bytesDone,
                bytesTotal,
              });
            },
          );
        }

        if (!controller.signal.aborted) {
          this.bgSyncRetryCount = 0;
          this.clearPendingSync();
          this.setSyncProgress(undefined);
        }
      } catch (err) {
        if (!controller.signal.aborted) {
          const msg = err instanceof Error ? err.message : String(err);
          this.setSyncProgress(undefined);

          if (
            this.bgSyncRetryCount < 3 &&
            this.session?.accountId === session.accountId
          ) {
            const delayMs = 15_000 * 2 ** this.bgSyncRetryCount;
            this.bgSyncRetryCount += 1;
            console.warn(
              `Background cloud sync paused (${msg}); retrying in ${delayMs / 1000}s.`,
            );

            this.clearBgSyncRetry();
            this.bgSyncRetryTimer = setTimeout(() => {
              this.bgSyncRetryTimer = null;

              if (this.session?.accountId === session.accountId) {
                void this.runBackgroundSync(this.session);
              }
            }, delayMs);

            this.bgSyncRetryTimer.unref?.();
          } else {
            console.warn(
              `Background cloud sync paused (will resume on next launch): ${msg}`,
            );
          }
        }
      } finally {
        await opened.storage.close?.();
        if (this.bgSyncAbort === controller) this.bgSyncAbort = null;
        if (this.bgSyncPromise === task) this.bgSyncPromise = null;
      }
    })();

    this.bgSyncPromise = task;

    return task;
  }

  /** Spins up a one-shot loopback HTTP server on 127.0.0.1, opens `/auth/start` in the system browser, and awaits `?code=`. */
  private runLoopbackAuth(base: string, challenge: string): Promise<string> {
    return runLoopbackAuth(base, challenge, handle => {
      this.activeSignIn = handle;
    });
  }
}

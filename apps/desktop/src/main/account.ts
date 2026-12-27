import {createHash, randomBytes} from 'node:crypto';

import {
  type CloudSyncState,
  measureStorage as measureLocalStorage,
  optimizeStorage as optimizeLocalStorage,
} from '@n8n-werk/host/desktop';
import {API_ROUTES} from '@n8n-werk/protocol/constants';
import {callRemoteHost} from '@n8n-werk/protocol/host-api/http-transport';
import type {
  AccountStatus,
  AccountSyncProgress,
  GhTokenSyncResult,
  StorageOptimizeResult,
  StorageUsage,
} from '@n8n-werk/protocol/host-api/types';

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
  saveAccountState,
  type StoredAccountSession,
} from './account/session-store';

export type {StoredAccountSession};

/**
 * Manages the optional cloud account on desktop: stores the session token in OS keychain (`safeStorage`),
 * drives loopback PKCE Google sign-in in the system browser, keeps `gh auth token` synced, and surfaces
 * live background sync state/progress reported by the host's local-first `CloudSyncEngine`.
 *
 * Local Postgres/file storage always remains the live source of truth on desktop. Signing in attaches Cloud
 * features and background sync live; signing out detaches them immediately without touching local data.
 */
export class AccountManager {
  private session: StoredAccountSession | null = null;
  private serverUrl: string = DEFAULT_SERVER_URL;
  private loaded = false;
  private hasUnreadableSession = false;
  private unexpectedSignOut: {reason: string; email?: string} | undefined;
  private unauthorizedCheck: Promise<void> | null = null;
  private busy: AccountStatus['busy'] | undefined;
  private syncState: CloudSyncState | undefined;
  private syncProgress: AccountSyncProgress | undefined;
  private error: string | undefined;
  private activeSignIn: {cancel: (byUser?: boolean) => void} | undefined;
  private readonly dataDir: () => string;
  private readonly onChanged: (status: AccountStatus) => void;

  constructor(
    dataDir: () => string,
    onChanged: (status: AccountStatus) => void,
    options?: {deferLoad?: boolean},
  ) {
    this.dataDir = dataDir;
    this.onChanged = onChanged;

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

  /** True whenever signed in (desktop attaches cloud features & background sync immediately). */
  get usesRemoteHost(): boolean {
    return Boolean(this.session);
  }

  status(): AccountStatus {
    const signedIn = Boolean(this.session);

    return {
      signedIn,
      cloudActive: signedIn,
      serverUrl: this.serverUrl,
      ...(this.session && {
        account: {
          id: this.session.accountId,
          email: this.session.email,
          name: this.session.name ?? this.session.email,
        },
      }),
      ...(signedIn && this.syncState && {syncState: this.syncState}),
      ...(this.busy && {busy: this.busy}),
      ...(this.syncProgress && {syncProgress: this.syncProgress}),
      ...(this.error && {error: this.error}),
      ...(this.unexpectedSignOut && {
        unexpectedSignOut: this.unexpectedSignOut,
      }),
    };
  }

  /** Updates live background sync progress reported by the host's `CloudSyncEngine`. */
  setExternalSyncProgress(progress: AccountSyncProgress | undefined): void {
    if (!this.session && progress) return;
    this.syncProgress = progress;
    this.emit();
  }

  /** Updates live background sync state reported by the host's `CloudSyncEngine`. */
  setExternalSyncState(state: CloudSyncState, error?: string): void {
    if (!this.session) return;
    this.syncState = state;
    if (state === 'error' && error) this.error = error;
    else if (state === 'idle' || state === 'syncing') this.error = undefined;
    this.emit();
  }

  /** Clears the unexpected sign-out notice once the user has dismissed it. */
  dismissUnexpectedSignOut(): AccountStatus {
    if (!this.unexpectedSignOut) return this.status();
    this.unexpectedSignOut = undefined;
    this.emit();

    return this.status();
  }

  /**
   * Called when an authenticated cloud request receives HTTP 401. Confirms with the server that the session is
   * genuinely invalid before signing out locally, so transient network/proxy hiccups never drop the user's session.
   */
  handleUnauthorized(hooks: {onSignedOut: () => Promise<void>}): Promise<void> {
    if (this.unauthorizedCheck) return this.unauthorizedCheck;
    const active = this.session;
    if (!active) return Promise.resolve();

    const task = (async () => {
      try {
        const res = await fetch(`${active.serverUrl}${API_ROUTES.me}`, {
          headers: {authorization: `Bearer ${active.token}`},
        });

        // Only clear the session if the server explicitly confirms it's rejected (401/403).
        if (res.status !== 401 && res.status !== 403) return;
      } catch {
        // Network error / server unreachable: keep the session so the user can retry when back online.
        return;
      }

      if (this.session?.token !== active.token) return;

      const email = active.email;
      this.session = null;
      this.hasUnreadableSession = false;
      this.busy = undefined;
      this.syncState = undefined;
      this.syncProgress = undefined;
      this.error = undefined;
      this.unexpectedSignOut = {
        reason:
          'Your cloud session expired or was signed out on another device. Your local work is still on this computer — sign in again to reconnect Cloud.',
        email,
      };

      this.save();
      this.emit();
      await hooks.onSignedOut().catch(() => {});
    })().finally(() => {
      this.unauthorizedCheck = null;
    });

    this.unauthorizedCheck = task;

    return task;
  }

  setServerUrl(url: string): AccountStatus {
    const normalized = normalizeServerUrl(url);

    if (normalized !== this.serverUrl) {
      this.serverUrl = normalized;
      this.save();
      this.emit();
    }

    return this.status();
  }

  /** Deprecated no-op kept for IPC compatibility; sync is always automatic while signed in. */
  setAutoSync(enabled: boolean): AccountStatus {
    void enabled;

    return this.status();
  }

  /** Cancels an in-progress browser sign-in flow and clears the waiting state. */
  cancelSignIn(): AccountStatus {
    if (this.activeSignIn) {
      const pending = this.activeSignIn;
      this.activeSignIn = undefined;
      if (this.busy === 'signing-in') this.busy = undefined;
      this.error = undefined;
      pending.cancel(true);
      this.emit();
    } else if (this.busy === 'signing-in') {
      this.busy = undefined;
      this.error = undefined;
      this.emit();
    }

    return this.status();
  }

  /** Deprecated no-op kept for IPC compatibility. */
  cancelSync(): AccountStatus {
    return this.status();
  }

  /** Deprecated no-op kept for IPC compatibility. */
  startSyncUpload(): AccountStatus {
    return this.status();
  }

  /** Deprecated no-op kept for IPC compatibility. */
  startSyncDownload(): AccountStatus {
    return this.status();
  }

  /** Measures local synced blob storage on disk. */
  async storageUsage(): Promise<StorageUsage> {
    return await measureLocalStorage(this.dataDir());
  }

  /** Optimizes local synced blob storage on disk. */
  async optimizeStorage(): Promise<StorageOptimizeResult> {
    return optimizeLocalStorage(this.dataDir());
  }

  /**
   * Starts loopback PKCE Google sign-in in the system browser against `serverUrl`, exchanges the code for a
   * session token, persists it, and calls `onSignedIn` so the live local host immediately attaches Cloud features
   * and background sync (zero host restart, zero blocking).
   */
  async signIn(
    requestedServerUrl: string | undefined,
    hooks: {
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
        synced: true,
      };

      // Clean up any legacy pending-cloud-sync checkpoint file from older versions.
      clearPendingSyncFile(this.dataDir());

      this.session = nextSession;
      this.hasUnreadableSession = false;
      this.unexpectedSignOut = undefined;
      this.busy = undefined;
      this.syncState = 'syncing';
      this.syncProgress = undefined;
      this.error = undefined;
      this.save();
      this.emit();

      await hooks.onSignedIn(nextSession);

      // Best-effort sync of local `gh auth token` in the background.
      void this.syncGhToken().catch(() => {});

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
   * Signs out of the cloud account instantly: detaches Cloud features and stops background sync on the live
   * local host (keeping all local work untouched), best-effort revokes the server session, and clears stored tokens.
   */
  async signOut(hooks: {
    onSignedOut: () => Promise<void>;
  }): Promise<AccountStatus> {
    const active = this.session;

    if (!active) {
      this.busy = undefined;
      this.syncState = undefined;
      this.syncProgress = undefined;
      this.error = undefined;
      this.emit();

      return this.status();
    }

    this.session = null;
    this.hasUnreadableSession = false;
    this.unexpectedSignOut = undefined;
    this.busy = undefined;
    this.syncState = undefined;
    this.syncProgress = undefined;
    this.error = undefined;
    clearPendingSyncFile(this.dataDir());
    this.save();
    this.emit();

    await hooks.onSignedOut().catch(() => {});

    // Best-effort server-side session revocation; never blocks sign-out when offline.
    void fetch(`${active.serverUrl}${API_ROUTES.signOut}`, {
      method: 'POST',
      headers: {authorization: `Bearer ${active.token}`},
    }).catch(() => {});

    return this.status();
  }

  /**
   * Reads the user's local `gh auth token` and saves it to the signed-in account's cloud git token when it
   * changed (or when `force` is true).
   */
  async syncGhToken(force = false): Promise<GhTokenSyncResult> {
    const active = this.session;
    if (!active) return {status: 'missing'};

    const token = await readGhToken();
    if (!token) return {status: 'missing'};

    const hash = sha256Hex(token);
    if (!force && active.ghTokenHash === hash) return {status: 'unchanged'};

    await callRemoteHost(
      {base: active.serverUrl, token: active.token},
      'updateSettings',
      [{gitToken: token}],
    );

    if (this.session?.token === active.token) {
      this.session = {...this.session, ghTokenHash: hash};
      this.save();
    }

    return {status: 'synced'};
  }

  private runLoopbackAuth(base: string, challenge: string): Promise<string> {
    return runLoopbackAuth(base, challenge, handle => {
      this.activeSignIn = handle;
    });
  }

  private load(): void {
    const loaded = loadAccountState(this.dataDir());
    this.serverUrl = loaded.serverUrl;
    this.hasUnreadableSession = Boolean(loaded.hasUnreadableSession);

    // Do not auto-start background uploads for legacy sessions that never recorded
    // explicit sync consent (missing or false `synced` marker).
    if (loaded.session && loaded.session.synced !== true) {
      this.session = null;
      this.save();
    } else {
      this.session = loaded.session;
    }

    if (loaded.hasUnreadableSession && loaded.loadError) {
      this.unexpectedSignOut = {
        reason: loaded.loadError,
      };
    }

    if (this.session) {
      this.syncState = 'syncing';
    }
  }

  private save(): void {
    if (this.hasUnreadableSession && !this.session) return;

    saveAccountState(this.dataDir(), {
      serverUrl: this.serverUrl,
      session: this.session,
      autoSync: false,
    });
  }

  private emit(): void {
    this.onChanged(this.status());
  }
}

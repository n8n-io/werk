import assert from 'node:assert/strict';
import {chmodSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {
  createServer,
  type IncomingMessage,
  type ServerResponse,
} from 'node:http';
import {tmpdir} from 'node:os';
import {delimiter, join} from 'node:path';
import {after, afterEach, beforeEach, mock, test} from 'node:test';

import type {AccountStatus} from '@n8n-werk/protocol/host-api/types';

interface RecordedImport {
  kind: 'meta' | 'threads';
  mode: string;
}

const syncCalls: {
  openCount: number;
  closeCount: number;
  imports: RecordedImport[];
  onOpen?: () => Promise<void> | void;
  onClose?: () => Promise<void> | void;
  onOpenExternal?: (url: string) => void;
} = {
  openCount: 0,
  closeCount: 0,
  imports: [],
};

mock.module('electron', {
  namedExports: {
    safeStorage: {
      isEncryptionAvailable: () => false,
      encryptString: (s: string) => Buffer.from(s, 'utf8'),
      decryptString: (b: Buffer) => b.toString('utf8'),
    },
    shell: {
      openExternal: async (url: string) => {
        syncCalls.onOpenExternal?.(url);
      },
    },
  },
});

mock.module('@n8n-werk/host/desktop', {
  namedExports: {
    EAGER_BLOB_PREFIXES: ['themes', 'skills', 'bots'],
    SYNC_BLOB_BATCH_BYTES: 2 * 1024 * 1024,
    SYNC_SMALL_BLOB_BYTES: 256 * 1024,
    SYNC_THREAD_BATCH_BYTES: 2 * 1024 * 1024,
    hostId: () => 'test-host-id',
    plainCipher: {encrypt: (s: string) => s, decrypt: (s: string) => s},
    measureStorage: async () => ({bytes: 0}),
    optimizeStorage: async () => {},
    openStorage: async () => {
      syncCalls.openCount += 1;
      await syncCalls.onOpen?.();

      return {
        storage: {
          threadLog: {
            read: async (id: string) => ({id, events: []}),
          },
          close: async () => {
            syncCalls.closeCount += 1;
            await syncCalls.onClose?.();
          },
        },
      };
    },
    buildSyncManifest: async () => ({
      version: 1,
      threads: {},
      blobs: {},
    }),
    diffSyncManifests: (source: {
      threads: Record<string, {events: number; version: number}>;
    }) => ({
      threadIds: Object.keys(source.threads ?? {}),
      alreadySyncedThreads: 0,
      blobKeys: [],
      alreadySyncedBlobs: 0,
      blobBytes: 0,
    }),
    exportSyncMeta: async () => ({
      version: 1,
      collections: {},
      documents: {},
      logs: {},
    }),
    importSyncMeta: async (
      _storage: unknown,
      _meta: unknown,
      mode: 'merge' | 'replace',
    ) => {
      syncCalls.imports.push({kind: 'meta', mode});

      return {records: 0, documents: 0, logEntries: 0};
    },
    importSyncThreadBatch: async (
      _storage: unknown,
      batch: {mode: 'merge' | 'replace'},
    ) => {
      syncCalls.imports.push({kind: 'threads', mode: batch.mode});

      return {written: 0, skipped: 0};
    },
    readSyncBlob: async () => null,
    writeSyncBlob: async () => {},
  },
});

// Signing in asks `gh` for its token. The machine's own can wait seconds for a keyring, as on CI, so these tests have
// one that answers at once.
const ghDir = mkdtempSync(join(tmpdir(), 'loop-account-gh-'));
writeFileSync(join(ghDir, 'gh'), '#!/bin/sh\necho gho_test\n');
chmodSync(join(ghDir, 'gh'), 0o755);
process.env.PATH = `${ghDir}${delimiter}${process.env.PATH ?? ''}`;
after(() => rmSync(ghDir, {recursive: true, force: true}));

const loadAccount = () => import('../src/main/account.ts');

/** Spins up a tiny local HTTP server to handle `/api/*` sync & sign-out routes. */
async function startFakeServer(
  handler: (req: IncomingMessage, res: ServerResponse) => void | Promise<void>,
): Promise<{url: string; close: () => Promise<void>}> {
  const server = createServer((req, res) => {
    void Promise.resolve(handler(req, res)).catch(err => {
      if (!res.headersSent) {
        res.writeHead(500);
        res.end(String(err));
      }
    });
  });

  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  assert(addr && typeof addr !== 'string');

  return {
    url: `http://127.0.0.1:${addr.port}`,
    close: () =>
      new Promise<void>(resolve => {
        server.closeAllConnections?.();
        server.close(() => resolve());
      }),
  };
}

function seedSignedInSession(
  dir: string,
  serverUrl: string,
  opts: {autoSync?: boolean; synced?: boolean | 'omit'} = {},
) {
  const synced = opts.synced === 'omit' ? undefined : (opts.synced ?? true);

  writeFileSync(
    join(dir, 'account-session.json'),
    JSON.stringify({
      serverUrl,
      ...(opts.autoSync !== undefined && {autoSync: opts.autoSync}),
      plain: {
        serverUrl,
        token: 'tok-test',
        email: 'user@example.com',
        name: 'Test User',
        accountId: 'acc-1',
        sessionId: 'sess-1',
        ...(synced !== undefined && {synced}),
      },
    }),
  );
}

async function waitFor(
  predicate: () => boolean,
  timeoutMs = 10_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;

  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise(resolve => setTimeout(resolve, 10));
  }

  throw new Error('Timed out waiting for condition.');
}

let tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'loop-account-test-'));
  tempDirs.push(dir);

  return dir;
}

beforeEach(() => {
  syncCalls.openCount = 0;
  syncCalls.closeCount = 0;
  syncCalls.imports = [];
  syncCalls.onOpen = undefined;
  syncCalls.onClose = undefined;
  syncCalls.onOpenExternal = undefined;
});

afterEach(() => {
  for (const dir of tempDirs) {
    rmSync(dir, {recursive: true, force: true});
  }

  tempDirs = [];
});

test('signIn activates cloud immediately without blocking on foreground upload', async () => {
  const {AccountManager} = await loadAccount();
  const dir = makeTempDir();
  const events: AccountStatus[] = [];

  const srv = await startFakeServer((req, res) => {
    if (req.url === '/auth/token') {
      res.writeHead(200, {'content-type': 'application/json'});
      res.end(
        JSON.stringify({
          token: 'tok-live',
          session: {id: 'sess-live'},
          account: {id: 'acc-1', email: 'ada@example.com', name: 'Ada'},
        }),
      );

      return;
    }

    res.writeHead(200, {'content-type': 'application/json'});
    res.end(JSON.stringify({ok: true}));
  });

  syncCalls.onOpenExternal = rawUrl => {
    const redirect = new URL(rawUrl).searchParams.get('redirect')!;
    void fetch(`${redirect}?code=test-code`).catch(() => {});
  };

  try {
    const manager = new AccountManager(
      () => dir,
      s => events.push(s),
    );

    let signedInCount = 0;

    const status = await manager.signIn(srv.url, {
      onSignedIn: async () => {
        signedInCount += 1;
      },
    });

    assert.equal(status.signedIn, true);
    assert.equal(status.cloudActive, true);
    assert.equal(status.syncState, 'syncing');
    assert.equal(status.account?.email, 'ada@example.com');
    assert.equal(signedInCount, 1);
    assert.equal(syncCalls.openCount, 0);
  } finally {
    await srv.close();
  }
});

test('signOut clears session immediately without downloading cloud data', async () => {
  const {AccountManager} = await loadAccount();
  const dir = makeTempDir();
  let logoutHits = 0;

  const srv = await startFakeServer((req, res) => {
    if (req.url === '/api/sign-out') logoutHits += 1;
    res.writeHead(200, {'content-type': 'application/json'});
    res.end(JSON.stringify({ok: true}));
  });

  writeFileSync(
    join(dir, 'account-session.json'),
    JSON.stringify({
      serverUrl: srv.url,
      plain: {
        serverUrl: srv.url,
        token: 'tok-1',
        email: 'ada@example.com',
        name: 'Ada',
        accountId: 'acc-1',
        sessionId: 'sess-1',
        synced: true,
      },
    }),
  );

  try {
    const manager = new AccountManager(
      () => dir,
      () => {},
    );

    assert.equal(manager.status().signedIn, true);
    assert.equal(manager.status().cloudActive, true);

    let signedOutCalls = 0;
    const after = await manager.signOut({
      onSignedOut: async () => {
        signedOutCalls += 1;
      },
    });

    assert.equal(after.signedIn, false);
    assert.equal(after.cloudActive, false);
    assert.equal(after.syncProgress, undefined);
    assert.equal(signedOutCalls, 1);
    await waitFor(() => logoutHits === 1);
  } finally {
    await srv.close();
  }
});

test('setExternalSyncProgress and setExternalSyncState propagate syncingThreadIds and clear on sign-out', async () => {
  const {AccountManager} = await loadAccount();
  const dir = makeTempDir();
  const events: AccountStatus[] = [];

  writeFileSync(
    join(dir, 'account-session.json'),
    JSON.stringify({
      serverUrl: 'https://cloud.example.com',
      plain: {
        serverUrl: 'https://cloud.example.com',
        token: 'tok-1',
        email: 'ada@example.com',
        name: 'Ada',
        accountId: 'acc-1',
        sessionId: 'sess-1',
        synced: true,
      },
    }),
  );

  const manager = new AccountManager(
    () => dir,
    s => events.push(s),
  );

  manager.setExternalSyncProgress({
    direction: 'sync',
    stage: 'threads',
    label: 'Syncing threads (2/5)…',
    done: 2,
    total: 5,
    bytesDone: 0,
    bytesTotal: 0,
    syncingThreadIds: ['thread-a', 'thread-b'],
  });

  assert.deepEqual(manager.status().syncProgress?.syncingThreadIds, [
    'thread-a',
    'thread-b',
  ]);

  assert.equal(manager.status().syncState, 'syncing');

  manager.setExternalSyncProgress(undefined);
  manager.setExternalSyncState('idle');
  assert.equal(manager.status().syncProgress, undefined);
  assert.equal(manager.status().syncState, 'idle');

  manager.setExternalSyncState('offline');
  assert.equal(manager.status().syncState, 'offline');
});

test('deferLoad waits for init(), and unreadable encrypted session preserves file and surfaces unexpectedSignOut', async () => {
  const {AccountManager} = await loadAccount();
  const dir = makeTempDir();
  const sessionPath = join(dir, 'account-session.json');
  const rawPayload = JSON.stringify({
    encrypted: Buffer.from('opaque-ciphertext').toString('base64'),
    serverUrl: 'https://loop.example.com',
    autoSync: false,
  });

  writeFileSync(sessionPath, rawPayload);

  const manager = new AccountManager(
    () => dir,
    () => {},
    {deferLoad: true},
  );

  // Before init(), nothing has been loaded or flagged.
  assert.equal(manager.status().signedIn, false);
  assert.equal(manager.status().unexpectedSignOut, undefined);

  // After init(), safeStorage.isEncryptionAvailable() is false in this test harness, so decryption cannot run.
  manager.init();
  const st = manager.status();
  assert.equal(st.signedIn, false);
  assert.ok(st.unexpectedSignOut?.reason);

  // Calling setServerUrl must NOT overwrite the unreadable session file on disk.
  manager.setServerUrl('https://other.example.com');
  const {readFileSync} = await import('node:fs');
  assert.equal(readFileSync(sessionPath, 'utf8'), rawPayload);

  // Dismissing clears unexpectedSignOut.
  const afterDismiss = manager.dismissUnexpectedSignOut();
  assert.equal(afterDismiss.unexpectedSignOut, undefined);
});

test('handleUnauthorized ignores 500s and only signs out + sets unexpectedSignOut on confirmed 401', async () => {
  const {AccountManager} = await loadAccount();
  const dir = makeTempDir();
  let meStatus = 500;

  const srv = await startFakeServer((req, res) => {
    if (req.url === '/api/me') {
      res.writeHead(meStatus, {'content-type': 'application/json'});
      res.end(
        JSON.stringify({
          error: meStatus === 401 ? 'Sign in first.' : 'DB down',
        }),
      );

      return;
    }

    res.writeHead(200, {'content-type': 'application/json'});
    res.end(JSON.stringify({ok: true}));
  });

  try {
    seedSignedInSession(dir, srv.url, {synced: true});
    const events: AccountStatus[] = [];
    const manager = new AccountManager(
      () => dir,
      s => events.push(s),
    );

    let signedOutCalls = 0;

    // Transient 500 on /api/me must NOT log the user out.
    await manager.handleUnauthorized({
      onSignedOut: async () => {
        signedOutCalls += 1;
      },
    });

    assert.equal(signedOutCalls, 0);
    assert.equal(manager.status().signedIn, true);
    assert.equal(manager.status().unexpectedSignOut, undefined);

    // Confirmed 401 on /api/me clears the session, sets unexpectedSignOut, and triggers onSignedOut.
    meStatus = 401;
    await manager.handleUnauthorized({
      onSignedOut: async () => {
        signedOutCalls += 1;
      },
    });

    assert.equal(signedOutCalls, 1);
    assert.equal(manager.status().signedIn, false);
    assert.equal(manager.status().unexpectedSignOut?.email, 'user@example.com');
    assert.ok(manager.status().unexpectedSignOut?.reason);

    // Dismissing clears the notice.
    const dismissed = manager.dismissUnexpectedSignOut();
    assert.equal(dismissed.unexpectedSignOut, undefined);
  } finally {
    await srv.close();
  }
});

test('cancelSignIn while waiting for the browser resolves signIn signed out with no busy or error', async () => {
  const {AccountManager} = await loadAccount();
  const dir = makeTempDir();
  const events: AccountStatus[] = [];
  let opened = false;
  let tokenCalls = 0;

  const srv = await startFakeServer((req, res) => {
    if (req.url === '/auth/token') tokenCalls += 1;
    res.writeHead(200, {'content-type': 'application/json'});
    res.end(JSON.stringify({ok: true}));
  });

  syncCalls.onOpenExternal = () => {
    opened = true;
  };

  try {
    const manager = new AccountManager(
      () => dir,
      s => events.push(s),
    );

    let onSignedInCalls = 0;
    const signInPromise = manager.signIn(srv.url, {
      onSignedIn: async () => {
        onSignedInCalls += 1;
      },
    });

    await waitFor(() => opened);
    assert.equal(manager.status().busy, 'signing-in');

    const cancelled = manager.cancelSignIn();
    assert.equal(cancelled.busy, undefined);
    assert.equal(cancelled.error, undefined);
    assert.equal(cancelled.signedIn, false);

    const result = await signInPromise;
    assert.equal(result.signedIn, false);
    assert.equal(result.busy, undefined);
    assert.equal(result.error, undefined);
    assert.equal(manager.status().busy, undefined);
    assert.equal(manager.status().error, undefined);
    assert.equal(events.at(-1)?.busy, undefined);
    assert.equal(events.at(-1)?.error, undefined);
    assert.equal(onSignedInCalls, 0);
    assert.equal(tokenCalls, 0);
  } finally {
    await srv.close();
  }
});

test('cancelSignIn when no sign-in is active changes nothing', async () => {
  const {AccountManager} = await loadAccount();
  const dir = makeTempDir();
  const events: AccountStatus[] = [];

  const manager = new AccountManager(
    () => dir,
    s => events.push(s),
  );

  const before = manager.status();
  const result = manager.cancelSignIn();

  assert.deepEqual(result, before);
  assert.equal(events.length, 0);
});

test('signing in again after a cancel completes', async () => {
  const {AccountManager} = await loadAccount();
  const dir = makeTempDir();
  let attempt = 0;

  const srv = await startFakeServer((req, res) => {
    res.writeHead(200, {'content-type': 'application/json'});

    if (req.url === '/auth/token') {
      res.end(
        JSON.stringify({
          token: 'tok-new',
          account: {id: 'acc-2', email: 'new@example.com'},
          session: {id: 'sess-2'},
        }),
      );

      return;
    }

    res.end(JSON.stringify({ok: true}));
  });

  syncCalls.onOpenExternal = startUrl => {
    attempt += 1;
    if (attempt === 1) return;
    const redirect = new URL(startUrl).searchParams.get('redirect');
    assert.ok(redirect);
    void fetch(`${redirect}?code=auth-code-123`).catch(() => {});
  };

  try {
    const manager = new AccountManager(
      () => dir,
      () => {},
    );

    const hooks = {
      onSignedIn: async () => {},
    };

    const first = manager.signIn(srv.url, hooks);
    await waitFor(() => attempt === 1);
    manager.cancelSignIn();
    assert.equal((await first).signedIn, false);

    const second = await manager.signIn(srv.url, hooks);
    assert.equal(second.signedIn, true);
    assert.equal(second.account?.email, 'new@example.com');
    assert.equal(second.error, undefined);
  } finally {
    await srv.close();
  }
});

test('a newer signIn replacing a waiting one still rejects the older attempt', async () => {
  const {AccountManager} = await loadAccount();
  const dir = makeTempDir();
  let attempt = 0;

  const srv = await startFakeServer((req, res) => {
    res.writeHead(200, {'content-type': 'application/json'});
    res.end(
      JSON.stringify({
        token: 'tok-new',
        account: {id: 'acc-2', email: 'new@example.com'},
        session: {id: 'sess-2'},
      }),
    );
  });

  syncCalls.onOpenExternal = startUrl => {
    attempt += 1;
    if (attempt === 1) return;
    const redirect = new URL(startUrl).searchParams.get('redirect');
    assert.ok(redirect);
    void fetch(`${redirect}?code=auth-code-123`).catch(() => {});
  };

  try {
    const manager = new AccountManager(
      () => dir,
      () => {},
    );

    const hooks = {
      onSignedIn: async () => {},
    };

    const first = manager.signIn(srv.url, hooks);
    const firstOutcome = first.then(
      () => 'resolved',
      (err: Error) => err.message,
    );

    await waitFor(() => attempt === 1);

    const second = await manager.signIn(srv.url, hooks);
    assert.equal(second.signedIn, true);
    assert.equal(await firstOutcome, 'Sign-in cancelled.');
  } finally {
    await srv.close();
  }
});

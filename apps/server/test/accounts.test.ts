import assert from 'node:assert/strict';
import {createHash, randomBytes} from 'node:crypto';
import {mkdtempSync, rmSync} from 'node:fs';
import type {AddressInfo} from 'node:net';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {after, before, test} from 'node:test';

import {MemoryBlobStore, ServerSql, STORAGE_RPC_PATH} from '@n8n-werk/host';
import {
  API_VERSION_HEADER,
  HOST_API_VERSION,
} from '@n8n-werk/protocol/host-api/wire';
import {localBoxes} from '@n8n-werk/sandbox';

import {AccountHosts} from '../src/account-hosts';
import {type CloudServer, createCloudServer} from '../src/server';
import {allowedRedirect, SignIn, SignInError} from '../src/sign-in';

/** Needs a real Postgres: `LOOP_TEST_PG_URL=postgres://loop:loop@127.0.0.1:55432/loop` (see docker-compose.yml). */
const url = process.env.LOOP_TEST_PG_URL;

let dir: string;
let server: CloudServer;
let base: string;

before(async () => {
  if (!url) return;
  // A database of its own per run, so the directory's tables start empty.
  const db = `loop_test_${randomBytes(4).toString('hex')}`;
  const admin = new ServerSql(url);
  await admin.exec(`create database ${db}`);
  await admin.close();
  dir = mkdtempSync(join(tmpdir(), 'loop-accounts-'));
  server = await createCloudServer(
    {
      dataDir: join(dir, 'data'),
      secretKey: randomBytes(32).toString('base64'),
      databaseUrl: url.replace(/\/[^/]*$/, `/${db}`),
      publicUrl: 'http://localhost:1',
    },
    {cloudProvider: localBoxes(join(dir, 'boxes')), loadCatalog: false},
  );

  await new Promise<void>(resolve =>
    server.http.listen(0, '127.0.0.1', resolve),
  );

  base = `http://127.0.0.1:${(server.http.address() as AddressInfo).port}`;
});

after(async () => {
  if (!url) return;
  await server.close();
  rmSync(dir, {recursive: true, force: true});
});

const version = {[API_VERSION_HEADER]: String(HOST_API_VERSION)};

/** Signs in the way a client does: PKCE challenge, the provider's page, a code back, traded for a session. */
async function signIn(email: string, device = 'Test') {
  const verifier = randomBytes(32).toString('base64url');
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  const start = await fetch(
    `${base}/auth/start?${new URLSearchParams({redirect: '/', challenge, device})}`,
  );

  const state = /name="state" value="([^"]+)"/.exec(await start.text())![1]!;
  const back = await fetch(`${base}/auth/local`, {
    method: 'POST',
    body: new URLSearchParams({state, email, name: ''}),
    redirect: 'manual',
  });

  assert.equal(back.status, 302);
  const code = new URL(back.headers.get('location')!, base).searchParams.get(
    'code',
  )!;

  const res = await fetch(`${base}/auth/token`, {
    method: 'POST',
    body: JSON.stringify({code, verifier}),
  });

  assert.equal(res.status, 200);

  return (await res.json()) as {
    token: string;
    account: {id: string; email: string};
    session: {id: string};
  };
}

const call = async (token: string, name: string, args: unknown[] = []) =>
  (await (
    await fetch(`${base}/api/call`, {
      method: 'POST',
      headers: {...version, authorization: `Bearer ${token}`},
      body: JSON.stringify({name, args}),
    })
  ).json()) as {ok: boolean; value?: unknown; error?: string};

test('only loopback or same-site redirects', () => {
  assert.ok(allowedRedirect('/'));
  assert.ok(allowedRedirect('http://127.0.0.1:5555/done'));
  assert.ok(allowedRedirect('http://localhost:5555/done'));
  assert.ok(!allowedRedirect('//evil.example/'));
  assert.ok(!allowedRedirect('https://evil.example/'));
  assert.ok(!allowedRedirect('http://127.0.0.1.evil.example/'));
});

test(
  'first sign-in makes the account; the next one finds it',
  {skip: !url},
  async () => {
    const a = await signIn('Ada@Example.com');
    const again = await signIn('ada@example.com', 'Phone');
    assert.equal(a.account.email, 'ada@example.com');
    assert.equal(again.account.id, a.account.id);
    assert.notEqual(again.token, a.token);

    const sessions = (await (
      await fetch(`${base}/api/sessions`, {
        headers: {authorization: `Bearer ${a.token}`},
      })
    ).json()) as {device: string}[];

    assert.deepEqual(sessions.map(s => s.device).sort(), ['Phone', 'Test']);
  },
);

test(
  'a code works once, and only with its verifier',
  {skip: !url},
  async () => {
    const verifier = randomBytes(32).toString('base64url');
    const challenge = createHash('sha256').update(verifier).digest('base64url');
    const page = await (
      await fetch(
        `${base}/auth/start?${new URLSearchParams({redirect: '/', challenge})}`,
      )
    ).text();

    const state = /name="state" value="([^"]+)"/.exec(page)![1]!;
    const back = await fetch(`${base}/auth/local`, {
      method: 'POST',
      body: new URLSearchParams({state, email: 'x@example.com'}),
      redirect: 'manual',
    });

    const code = new URL(back.headers.get('location')!, base).searchParams.get(
      'code',
    )!;

    const trade = (v: string) =>
      fetch(`${base}/auth/token`, {
        method: 'POST',
        body: JSON.stringify({code, verifier: v}),
      });

    assert.equal((await trade('wrong'.padEnd(43, 'x'))).status, 400);
    // The wrong verifier spent it: a stolen code is useless even to its owner afterwards.
    assert.equal((await trade(verifier)).status, 400);
  },
);

test(
  'each account reaches only its own data, kept in Postgres',
  {skip: !url},
  async () => {
    const ada = await signIn('ada@example.com');
    const bob = await signIn('bob@example.com');

    // Ada's GitHub token is hers: Bob's account still has none, so his host won't take a project.
    await call(ada.token, 'updateSettings', [{gitToken: 'ghp_ada'}]);
    const refused = await call(bob.token, 'createProject', [
      {
        name: 'Bob repo',
        sources: [{kind: 'repo', url: 'https://github.com/b/r'}],
      },
    ]);

    assert.equal(refused.ok, false);
    assert.match(refused.error!, /need a GitHub token/);

    const made = await call(ada.token, 'createProject', [
      {
        name: 'Ada repo',
        sources: [{kind: 'repo', url: 'https://github.com/a/r'}],
      },
    ]);

    assert.equal(made.ok, true, made.error);
    const names = async (token: string) =>
      (
        (await call(token, 'getWorkspace')).value as {
          projects: {name: string}[];
        }
      ).projects.map(p => p.name);

    assert.ok((await names(ada.token)).includes('Ada repo'));
    assert.ok(!(await names(bob.token)).includes('Ada repo'));
  },
);

test(
  'file reads are for the thread a client shows, not the open one',
  {skip: !url},
  async () => {
    const {token} = await signIn('eve@example.com');
    const res = await fetch(`${base}/api/call`, {
      method: 'POST',
      headers: {...version, authorization: `Bearer ${token}`},
      body: JSON.stringify({
        name: 'findFile',
        args: ['a.txt'],
        viewing: {projectId: null, threadId: 'gone'},
      }),
    });

    const {error} = (await res.json()) as {error?: string};
    assert.equal(error, 'That thread is gone.');
  },
);

test('signing out ends that device only', {skip: !url}, async () => {
  const laptop = await signIn('cy@example.com', 'Laptop');
  const phone = await signIn('cy@example.com', 'Phone');
  const out = await fetch(`${base}/api/sign-out`, {
    method: 'POST',
    headers: {authorization: `Bearer ${phone.token}`},
  });

  assert.equal(out.status, 200);
  assert.equal(
    (
      await fetch(`${base}/api/call`, {
        method: 'POST',
        headers: {...version, authorization: `Bearer ${phone.token}`},
        body: JSON.stringify({name: 'getWorkspace', args: []}),
      })
    ).status,
    401,
  );

  assert.equal((await call(laptop.token, 'getWorkspace')).ok, true);
});

test(
  'snapshot upload merges local data into an account and snapshot download returns it',
  {skip: !url},
  async () => {
    const user = await signIn('snap@example.com', 'Desktop');

    const snapshot = {
      version: 1,
      collections: {
        projects: [
          {
            id: 'proj-local-1',
            name: 'Local Upload',
            dirs: [],
            sources: [{kind: 'repo', url: 'https://github.com/org/local-repo'}],
            createdAt: 1000,
          },
        ],
        threads: [
          {
            id: 'thread-local-1',
            projectId: 'proj-local-1',
            title: 'Uploaded thread',
            createdAt: 1001,
            updatedAt: 1002,
            worktreeId: null,
            placement: 'cloud',
          },
        ],
      },
      documents: {
        'auth.json': JSON.stringify({
          daytona: {gitToken: 'ghp_uploaded'},
        }),
      },
      logs: {},
      threads: {
        'thread-local-1': {events: [], history: []},
      },
    };

    const up = await fetch(`${base}/api/snapshot`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${user.token}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify(snapshot),
    });

    const upText = await up.text();
    assert.equal(up.status, 200, upText);
    const upBody = JSON.parse(upText) as {
      records: number;
      documents: number;
      logEntries: number;
      threads: number;
    };

    assert.ok(upBody.records >= 2);
    assert.equal(upBody.threads, 1);

    // Host reloads and sees the uploaded project and git token.
    const ws = (await call(user.token, 'getWorkspace')).value as {
      projects: {id: string; name: string}[];
    };

    assert.ok(ws.projects.some(p => p.id === 'proj-local-1'));

    const settings = (await call(user.token, 'getSettings')).value as {
      daytona: {hasGitToken: boolean};
    };

    assert.equal(settings.daytona.hasGitToken, true);

    // Downloading the snapshot (sign-out copy-down) returns the project, thread, and decrypted git token.
    const down = await fetch(`${base}/api/snapshot`, {
      headers: {authorization: `Bearer ${user.token}`},
    });

    assert.equal(down.status, 200);
    const downloaded = (await down.json()) as {
      version: number;
      collections: {projects: {id: string}[]};
      documents: Record<string, string>;
      threads: Record<string, string>;
    };

    assert.equal(downloaded.version, 1);
    assert.ok(
      downloaded.collections.projects.some(p => p.id === 'proj-local-1'),
    );

    assert.ok(downloaded.threads['thread-local-1']);
    assert.match(downloaded.documents['auth.json'] ?? '', /ghp_uploaded/);

    // Desktop remote storage RPC uses plainCipher: reads must return `plain:`-prefixed secrets and writes must strip
    // `plain:` before encrypting with KeyCipher so both desktop and cloud-web hosts can read the same credentials.
    const rpcRead1 = await fetch(`${base}${STORAGE_RPC_PATH}`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${user.token}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({op: 'documents.read', args: ['auth.json']}),
    });

    assert.equal(rpcRead1.status, 200);
    const read1Body = (await rpcRead1.json()) as {value?: string};
    const parsed1 = JSON.parse(read1Body.value ?? '{}') as {
      daytona?: {gitToken?: string};
    };

    assert.equal(parsed1.daytona?.gitToken, 'plain:ghp_uploaded');

    const rpcWrite = await fetch(`${base}${STORAGE_RPC_PATH}`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${user.token}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        op: 'documents.write',
        args: [
          'auth.json',
          JSON.stringify({
            credentials: {anthropic: 'plain:sk-ant-desktop'},
            daytona: {gitToken: 'plain:ghp_desktop_updated'},
          }),
        ],
      }),
    });

    assert.equal(rpcWrite.status, 200);

    const rpcRead2 = await fetch(`${base}${STORAGE_RPC_PATH}`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${user.token}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({op: 'documents.read', args: ['auth.json']}),
    });

    assert.equal(rpcRead2.status, 200);
    const read2Body = (await rpcRead2.json()) as {value?: string};
    const parsed2 = JSON.parse(read2Body.value ?? '{}') as {
      credentials?: Record<string, string>;
      daytona?: {gitToken?: string};
    };

    assert.equal(parsed2.credentials?.anthropic, 'plain:sk-ant-desktop');
    assert.equal(parsed2.daytona?.gitToken, 'plain:ghp_desktop_updated');

    // Cloud-web host (which uses KeyCipher directly) also sees the desktop-written git token cleanly.
    const settingsAfter = (await call(user.token, 'getSettings')).value as {
      daytona: {hasGitToken: boolean};
    };

    assert.equal(settingsAfter.daytona.hasGitToken, true);
  },
);

test('SignIn enforces allowedDomains and allowedEmails', () => {
  const gate = new SignIn({
    publicUrl: 'https://loop.example.com',
    allowedDomains: ['n8n.io'],
    allowedEmails: ['guest@partner.com'],
  });

  assert.equal(gate.isEmailAllowed('alice@n8n.io'), true);
  assert.equal(gate.isEmailAllowed('ALICE@N8N.IO'), true);
  assert.equal(gate.isEmailAllowed('guest@partner.com'), true);
  assert.equal(gate.isEmailAllowed('stranger@gmail.com'), false);

  const verifier = randomBytes(32).toString('base64url');
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  const started = gate.start({redirect: '/', challenge, device: 'Browser'});
  assert.ok('page' in started);
  const state = /name="state" value="([^"]+)"/.exec(started.page)![1]!;
  assert.throws(
    () => gate.local(state, 'stranger@gmail.com', 'Stranger'),
    SignInError,
  );
});

test(
  'GET /healthz reports 200 when Postgres is reachable',
  {skip: !url},
  async () => {
    const res = await fetch(`${base}/healthz`);
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), {ok: true});
  },
);

test(
  'AccountHosts evicts idle hosts with no subscribers and flushes/hydrates blobs',
  {skip: !url},
  async () => {
    const db = `loop_idle_${randomBytes(4).toString('hex')}`;
    const admin = new ServerSql(url!);
    await admin.exec(`create database ${db}`);
    await admin.close();

    const idleDir = mkdtempSync(join(tmpdir(), 'loop-idle-'));
    const blobs = new MemoryBlobStore();
    let clock = 1_000_000;

    const hosts = new AccountHosts(
      {
        dataDir: idleDir,
        secretKey: randomBytes(32).toString('base64'),
        databaseUrl: url!.replace(/\/[^/]*$/, `/${db}`),
        hostIdleMs: 10_000,
      },
      {
        cloudProvider: localBoxes(join(idleDir, 'boxes')),
        loadCatalog: false,
        blobs,
        now: () => clock,
      },
    );

    try {
      const accountId = '0123456789abcdef';
      const entry = await hosts.get(accountId);
      assert.equal(hosts.has(accountId), true);

      // Write a file into the account's thread folder; eviction should flush it to BlobStore.
      const {
        mkdirSync,
        writeFileSync,
        rmSync: rm,
        existsSync,
      } = await import('node:fs');

      const threadId = '11111111-2222-4333-8444-555555555555';
      mkdirSync(join(entry.dataDir, 'themes'), {recursive: true});
      writeFileSync(
        join(entry.dataDir, 'themes', 'custom.json'),
        '{"name":"custom"}',
      );

      mkdirSync(
        join(
          entry.dataDir,
          'threads',
          threadId,
          'previews',
          '0123456789abcdef',
        ),
        {recursive: true},
      );

      writeFileSync(
        join(
          entry.dataDir,
          'threads',
          threadId,
          'previews',
          '0123456789abcdef',
          'index.html',
        ),
        '<h1>persisted-in-blob</h1>',
      );

      // While a subscriber is attached, eviction skips the account even past idleMs.
      const unsub = entry.host.events.subscribe(() => {});
      clock += 20_000;
      assert.deepEqual(await hosts.evictIdle(), []);
      assert.equal(hosts.has(accountId), true);

      // Once the subscriber disconnects and idleMs passes, the host is evicted and flushed.
      unsub();
      clock += 20_000;
      assert.deepEqual(await hosts.evictIdle(), [accountId]);
      assert.equal(hosts.has(accountId), false);

      // BlobStore now has both the theme and thread preview.
      assert.equal(
        (
          await blobs.get(
            `accounts/${accountId}/threads/${threadId}/previews/0123456789abcdef/index.html`,
          )
        )?.toString('utf8'),
        '<h1>persisted-in-blob</h1>',
      );

      // Wipe the local scratch folder to simulate a cold Cloud Run container, then reopen.
      // Themes hydrate eagerly; thread blobs stay lazy until requested via preview/sync.
      rm(entry.dataDir, {recursive: true, force: true});
      const reopened = await hosts.get(accountId);
      assert.equal(
        existsSync(join(reopened.dataDir, 'themes', 'custom.json')),
        true,
      );

      assert.equal(
        existsSync(
          join(
            reopened.dataDir,
            'threads',
            threadId,
            'previews',
            '0123456789abcdef',
            'index.html',
          ),
        ),
        false,
      );

      // Requesting the thread's preview lazily hydrates `threads/<threadId>/`.
      const previewRes = await reopened.preview(
        new Request(
          `http://preview.local/_preview/${threadId}.0123456789abcdef/index.html`,
        ),
      );

      assert.equal(previewRes.status, 200);
      assert.match(await previewRes.text(), /persisted-in-blob/);
      assert.equal(
        existsSync(
          join(
            reopened.dataDir,
            'threads',
            threadId,
            'previews',
            '0123456789abcdef',
            'index.html',
          ),
        ),
        true,
      );
    } finally {
      await hosts.close();
      rmSync(idleDir, {recursive: true, force: true});
    }
  },
);

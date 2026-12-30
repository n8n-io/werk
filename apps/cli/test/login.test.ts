import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {existsSync, mkdtempSync, readFileSync, statSync} from 'node:fs';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';

import {login, logout} from '../src/commands/login.ts';
import {signedInAccount} from '../src/host/data-dir.ts';

const base64url = (buf: Buffer) =>
  buf
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');

/** The account server's sign-in, as `account-gate.ts` serves it: /auth/start sends the browser back with a code. */
async function accountServer() {
  let challenge = '';
  const calls: string[] = [];

  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://x');
    calls.push(`${req.method} ${url.pathname}`);

    if (url.pathname === '/auth/start') {
      challenge = url.searchParams.get('challenge') ?? '';
      assert.match(url.searchParams.get('device') ?? '', /^CLI \(/);
      const back = new URL(url.searchParams.get('redirect')!);
      assert.equal(back.hostname, '127.0.0.1');
      back.searchParams.set('code', 'the-code');
      res.writeHead(302, {location: back.toString()}).end();

      return;
    }

    if (url.pathname === '/auth/token') {
      let body = '';
      for await (const chunk of req) body += chunk;
      const {code, verifier} = JSON.parse(body);
      const ok =
        code === 'the-code' &&
        base64url(createHash('sha256').update(verifier).digest()) === challenge;

      res.writeHead(ok ? 200 : 400, {'content-type': 'application/json'});
      res.end(
        JSON.stringify({
          token: 'tok',
          account: {id: 'acc', email: 'me@example.com'},
          session: {id: 'sess'},
        }),
      );

      return;
    }

    res.writeHead(200).end();
  });

  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert.ok(address && typeof address !== 'string');

  return {url: `http://127.0.0.1:${address.port}`, server, calls};
}

test('loop login signs in through the browser and saves cli-session.json; logout ends it', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'loop-login-'));
  const account = await accountServer();
  let out = '';

  const code = await login(dataDir, account.url, {
    write: text => (out += text),
    env: {},
    // The browser: follows /auth/start back to loop's page on 127.0.0.1.
    open: url => void fetch(url),
  });

  assert.equal(code, 0);
  assert.match(out, /Signed in as me@example.com/);
  const file = join(dataDir, 'cli-session.json');

  if (process.platform !== 'win32') {
    assert.equal(statSync(file).mode & 0o777, 0o600);
  }

  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), {
    serverUrl: account.url,
    token: 'tok',
    email: 'me@example.com',
    accountId: 'acc',
    sessionId: 'sess',
  });

  assert.deepEqual(signedInAccount(dataDir), {
    serverUrl: account.url,
    token: 'tok',
  });

  await logout(dataDir, {write: () => {}});
  assert.equal(existsSync(file), false);
  assert.ok(account.calls.includes('POST /api/sign-out'));
  account.server.close();
});

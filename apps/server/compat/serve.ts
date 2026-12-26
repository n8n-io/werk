import {createHash, randomBytes} from 'node:crypto';
import {existsSync, mkdirSync, readFileSync, writeFileSync} from 'node:fs';
import type {AddressInfo} from 'node:net';
import {join} from 'node:path';

/** The server from the checkout at `root`, until it's killed: serve.ts <root> <folder> <database url> */
const [root, dir, databaseUrl] = process.argv.slice(2) as [
  string,
  string,
  string,
];

const {createCloudServer} = await import(`${root}/apps/server/src/server.ts`);
const {localBoxes} = await import(`${root}/packages/sandbox/src/index.ts`);

mkdirSync(dir, {recursive: true});
const key = join(dir, 'key');
if (!existsSync(key))
  writeFileSync(key, randomBytes(32).toString('base64'), {mode: 0o600});

const server = await createCloudServer(
  {
    dataDir: join(dir, 'server'),
    secretKey: readFileSync(key, 'utf8'),
    databaseUrl,
    publicUrl: 'http://localhost:1',
  },
  {cloudProvider: localBoxes(join(dir, 'boxes')), loadCatalog: false},
);

await new Promise<void>(resolve => server.http.listen(0, '127.0.0.1', resolve));
const base = `http://127.0.0.1:${(server.http.address() as AddressInfo).port}`;
const verifier = randomBytes(32).toString('base64url');
const challenge = createHash('sha256').update(verifier).digest('base64url');
const page = await fetch(
  `${base}/auth/start?${new URLSearchParams({redirect: '/', challenge, device: 'Test'})}`,
);

const state = /name="state" value="([^"]+)"/.exec(await page.text())![1]!;
const back = await fetch(`${base}/auth/local`, {
  method: 'POST',
  body: new URLSearchParams({state, email: 'ada@example.com', name: ''}),
  redirect: 'manual',
});

const code = new URL(back.headers.get('location')!, base).searchParams.get(
  'code',
);

const res = await fetch(`${base}/auth/token`, {
  method: 'POST',
  body: JSON.stringify({code, verifier}),
});

const {token} = (await res.json()) as {token: string};
console.log(`SERVING ${base}#${token}`);

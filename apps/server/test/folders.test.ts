import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import type {AddressInfo} from 'node:net';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {after, before, test} from 'node:test';

import {
  API_VERSION_HEADER,
  HOST_API_VERSION,
} from '@n8n-werk/protocol/host-api/wire';
import {localBoxes} from '@n8n-werk/sandbox';

import {type CloudServer, createCloudServer} from '../src/server';

let dir: string;
let folders: string;
let server: CloudServer;
let base: string;

before(async () => {
  dir = mkdtempSync(join(tmpdir(), 'loop-folders-'));
  folders = join(dir, 'workspaces');
  mkdirSync(join(folders, 'notes'), {recursive: true});
  writeFileSync(join(folders, 'notes', 'hello.md'), '# hi\n');
  mkdirSync(join(dir, 'outside'));
  server = await createCloudServer(
    {
      dataDir: join(dir, 'data'),
      secretKey: randomBytes(32).toString('base64'),
      foldersRoot: folders,
    },
    {cloudProvider: localBoxes(join(dir, 'boxes')), loadCatalog: false},
  );

  await new Promise<void>(resolve =>
    server.http.listen(0, '127.0.0.1', resolve),
  );

  base = `http://127.0.0.1:${(server.http.address() as AddressInfo).port}`;
});

after(async () => {
  await server.close();
  rmSync(dir, {recursive: true, force: true});
});

const post = (path: string, body: unknown, token?: string) =>
  fetch(base + path, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      [API_VERSION_HEADER]: String(HOST_API_VERSION),
      ...(token ? {authorization: `Bearer ${token}`} : {}),
    },
    body: JSON.stringify(body),
  });

async function pair(): Promise<string> {
  assert.ok(server.devices);
  const {code} = server.devices.newPairingCode();
  const res = await post('/api/pair', {code, name: 'Phone'});

  return ((await res.json()) as {token: string}).token;
}

const call = async (token: string, name: string, args: unknown[] = []) =>
  (await (await post('/api/call', {name, args}, token)).json()) as {
    ok: boolean;
    value?: unknown;
    error?: string;
  };

test('capabilities name the folder root', async () => {
  const caps = (await (await fetch(`${base}/api/capabilities`)).json()) as {
    local: boolean;
    serverFolders?: string;
  };

  assert.equal(caps.local, false);
  assert.equal(caps.serverFolders, folders);
});

test('workspaces can be folders under the root, as in the desktop app', async () => {
  const token = await pair();

  const outside = await call(token, 'createProject', [
    {name: 'Out', sources: [{kind: 'folder', path: join(dir, 'outside')}]},
  ]);

  assert.equal(outside.ok, false);
  assert.match(outside.error ?? '', /must be inside/);

  const escape = await call(token, 'createProject', [
    {
      name: 'Esc',
      sources: [{kind: 'folder', path: join(folders, '..', 'outside')}],
    },
  ]);

  assert.equal(escape.ok, false);

  // A new name makes the folder, as the Mac's folder dialog would.
  const fresh = await call(token, 'createProject', [
    {name: 'Fresh', sources: [{kind: 'folder', path: join(folders, 'fresh')}]},
  ]);

  assert.equal(fresh.ok, true, fresh.error);
  assert.ok(existsSync(join(folders, 'fresh')));

  const made = await call(token, 'createProject', [
    {name: 'Notes', sources: [{kind: 'folder', path: join(folders, 'notes')}]},
  ]);

  assert.equal(made.ok, true, made.error);

  const ws = (await call(token, 'getWorkspace')).value as {
    local: boolean;
    placements: string[];
    activePlacement: string;
    projects: {
      name: string;
      sources: {path?: string; problem: string | null}[];
    }[];
  };

  assert.equal(ws.local, true);
  assert.deepEqual(ws.placements, ['local']);
  assert.equal(ws.activePlacement, 'local');
  const notes = ws.projects.find(p => p.name === 'Notes');
  assert.ok(notes);
  assert.equal(notes.sources[0]?.problem, null);

  const list = await call(token, 'listDir', ['notes']);
  assert.equal(list.ok, true, list.error);
  assert.match(JSON.stringify(list.value), /hello\.md/);
});

test('a repository workspace still runs its threads in the cloud checkout', async () => {
  const token = await pair();
  await call(token, 'updateSettings', [{gitToken: 'ghp_test'}]);
  const made = await call(token, 'createProject', [
    {name: 'Repo', sources: [{kind: 'repo', url: 'https://github.com/o/r'}]},
  ]);

  assert.equal(made.ok, true, made.error);

  const ws = (await call(token, 'getWorkspace')).value as {
    placements: string[];
    activePlacement: string;
  };

  assert.deepEqual(ws.placements, ['local', 'cloud']);
  assert.equal(ws.activePlacement, 'cloud');
});

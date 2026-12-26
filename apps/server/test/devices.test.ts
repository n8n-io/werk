import assert from 'node:assert/strict';
import {createHash, randomBytes} from 'node:crypto';
import {existsSync, mkdirSync, mkdtempSync, rmSync} from 'node:fs';
import type {AddressInfo} from 'node:net';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {after, before, test} from 'node:test';
import {setTimeout as wait} from 'node:timers/promises';

import {
  bootHost,
  type Host,
  passthroughImages,
  plainCipher,
  ServerSql,
} from '@n8n-werk/host';
import {
  API_VERSION_HEADER,
  HOST_API_VERSION,
} from '@n8n-werk/protocol/host-api/wire';
import {LocalSandbox, localBoxes, localSandboxes} from '@n8n-werk/sandbox';

import {type CloudServer, createCloudServer} from '../src/server';

/** A computer and a phone on one account, over the real server: the phone only ever calls the web API. */
const url = process.env.LOOP_TEST_PG_URL;
/** Sooner than anything looks by itself: a run is renewed every 10 seconds, and work looked for every 30. */
const AT_ONCE = 5_000;

let dir: string;
let server: CloudServer;
let base: string;
let token: string;
let laptop: Host;
let release = () => {};

const usage = {
  inputTokens: {total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0},
  outputTokens: {total: 1, text: 1, reasoning: 0},
};

/** Runs the command in a `run <command>!` message, waits for `release` after `wait`, and else says what it was told. */
const model = {
  specificationVersion: 'v4',
  provider: 'fake',
  modelId: 'fake',
  supportedUrls: {},
  doStream: async ({prompt}: {prompt: {role: string; content: unknown}[]}) => {
    const last = prompt.at(-1)!;
    const text = JSON.stringify(last.content);
    const command = last.role === 'user' && /run ([\w ]+)!/.exec(text)?.[1];
    if (last.role === 'user' && /please wait/.test(text))
      await new Promise<void>(resolve => {
        release = resolve;
      });

    return {
      stream: new ReadableStream({
        start(c) {
          if (command)
            c.enqueue({
              type: 'tool-call',
              toolCallId: randomBytes(4).toString('hex'),
              toolName: 'run_command',
              input: JSON.stringify({command}),
            });
          else {
            c.enqueue({type: 'text-start', id: 't'});
            c.enqueue({type: 'text-delta', id: 't', delta: 'done'});
            c.enqueue({type: 'text-end', id: 't'});
          }

          c.enqueue({
            type: 'finish',
            usage,
            finishReason: {unified: command ? 'tool-calls' : 'stop', raw: 'x'},
          });

          c.close();
        },
      }),
    };
  },
};

async function signIn(email: string): Promise<string> {
  const verifier = randomBytes(32).toString('base64url');
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  const page = await fetch(
    `${base}/auth/start?${new URLSearchParams({redirect: '/', challenge, device: 'Test'})}`,
  );

  const state = /name="state" value="([^"]+)"/.exec(await page.text())![1]!;
  const back = await fetch(`${base}/auth/local`, {
    method: 'POST',
    body: new URLSearchParams({state, email, name: ''}),
    redirect: 'manual',
  });

  const code = new URL(back.headers.get('location')!, base).searchParams.get(
    'code',
  );

  const res = await fetch(`${base}/auth/token`, {
    method: 'POST',
    body: JSON.stringify({code, verifier}),
  });

  return ((await res.json()) as {token: string}).token;
}

const phone = async (name: string, ...args: unknown[]) => {
  const res = await fetch(`${base}/api/call`, {
    method: 'POST',
    headers: {
      [API_VERSION_HEADER]: String(HOST_API_VERSION),
      authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({name, args}),
  });

  const body = (await res.json()) as {
    ok: boolean;
    value?: unknown;
    error?: string;
  };

  assert.ok(body.ok, `${name}: ${body.error}`);

  return body.value;
};

async function until(
  check: () => unknown,
  what: string,
  ms = AT_ONCE,
): Promise<void> {
  const deadline = Date.now() + ms;

  while (!(await check())) {
    assert.ok(Date.now() < deadline, `Timed out: ${what}`);
    await wait(20);
  }
}

before(async () => {
  if (!url) return;
  const db = `loop_test_${randomBytes(4).toString('hex')}`;
  const admin = new ServerSql(url);
  await admin.exec(`create database ${db}`);
  await admin.close();
  dir = mkdtempSync(join(tmpdir(), 'werk-devices-'));
  server = await createCloudServer(
    {
      dataDir: join(dir, 'server'),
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
  token = await signIn('ada@example.com');
  mkdirSync(join(dir, 'work'));
  laptop = await bootHost({
    account: {serverUrl: base, token},
    env: {
      dataDir: join(dir, 'laptop'),
      homeDir: join(dir, 'home'),
      cipher: plainCipher,
      sandboxes: localSandboxes('none'),
      images: passthroughImages,
      mcp: 'disabled',
      globalSkills: false,
      featureFlags: {scriptMode: false},
    },
    loadCatalog: false,
  });

  laptop.context.runtime = () =>
    ({
      model,
      sandbox: new LocalSandbox({root: join(dir, 'work'), isolation: 'none'}),
      inputs: {image: true, pdf: false},
      label: 'fake',
    }) as never;
});

after(async () => {
  if (!url) return;
  await laptop.dispose(500);
  await server.close();
  rmSync(dir, {recursive: true, force: true});
});

/** A thread on the computer, which the phone sees. */
async function newThread(policy: 'ask' | 'yolo'): Promise<string> {
  const {store} = laptop.context;
  const project = store.createProject({
    name: 'p',
    sources: [{kind: 'folder', path: join(dir, 'work')}],
  });

  const {id} = store.createThread(
    project.id,
    't',
    undefined,
    undefined,
    'local',
    {policy} as never,
  );

  await store.flush();
  await phone('openThread', id);

  return id;
}

const events = (id: string) => laptop.context.threads.cachedEvents(id);
const status = (id: string) => laptop.context.threads.status(id);

test(
  'an answer from the phone runs the call on the computer at once',
  {skip: !url},
  async () => {
    const id = await newThread('ask');
    await laptop.context.startTurn(id, {
      text: 'run touch answered!',
      attachments: [],
    });

    await until(() => status(id) === 'waiting', 'the question is asked');
    const request = events(id).find(e => e.type === 'approval.request');
    assert.ok(request);
    await phone('sendToThread', id, {
      type: 'approval.respond',
      requestId: request.requestId,
      decision: 'approve',
    });

    await until(() => existsSync(join(dir, 'work/answered')), 'the call ran');
    await until(() => status(id) === 'idle', 'the turn ended');
    const {place} = (await laptop.context.store.runs.run(id))!;
    assert.equal(place, laptop.context.store.hostId, 'it stayed there');
  },
);

test(
  'a message and a stop from the phone reach the turn running on the computer',
  {skip: !url},
  async () => {
    const id = await newThread('yolo');
    await laptop.context.startTurn(id, {text: 'please wait', attachments: []});
    await until(() => status(id) === 'running', 'the turn runs');
    await phone('queueMessage', {
      threadId: id,
      text: 'run sleep 30!',
      attachments: [],
      mode: 'steer',
    });

    release();
    await until(
      () => events(id).some(e => e.type === 'turn.steered'),
      'the message joined the turn',
    );

    await until(
      () => events(id).some(e => e.type === 'tool.started'),
      'the command runs',
    );

    await phone('sendToThread', id, {type: 'session.cancel'});
    await until(() => status(id) === 'idle', 'the turn stopped');
    assert.equal(await laptop.context.threads.lastEnded(id), 'cancelled');
  },
);

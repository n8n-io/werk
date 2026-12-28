import assert from 'node:assert/strict';
import {existsSync, mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test, type TestContext} from 'node:test';
import {setTimeout as wait} from 'node:timers/promises';

import {AppContext, SharedPgPool} from '@n8n-werk/host';
import {LocalSandbox} from '@n8n-werk/sandbox';

import {AccountHosts} from '../src/account-hosts.ts';

const PG_URL = process.env.LOOP_TEST_PG_URL;
const ACCOUNT = 'a'.repeat(16);
const ROUNDS = 8;

const usage = {
  inputTokens: {total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0},
  outputTokens: {total: 1, text: 1, reasoning: 0},
};

let schemas = 0;

async function until(check: () => unknown, what: string) {
  const deadline = Date.now() + 15_000;

  while (!(await check())) {
    assert.ok(Date.now() < deadline, `Timed out: ${what}`);
    await wait(20);
  }
}

/** A cloud thread whose model always runs a script with a command that needs the user's yes, once it has asked. */
async function asking(t: TestContext) {
  const dataDir = mkdtempSync(join(tmpdir(), 'werk-idle-'));
  const pool = new SharedPgPool(PG_URL!, {max: 6});
  const dataSchema = `idle_${process.pid}_${++schemas}`;
  let calls = 0;
  let idle = 0;

  const model = {
    specificationVersion: 'v4',
    provider: 'fake',
    modelId: 'fake',
    supportedUrls: {},
    doStream: async () => {
      const toolCallId = `call-${++calls}`;

      return {
        stream: new ReadableStream({
          start(c) {
            c.enqueue({
              type: 'tool-call',
              toolCallId,
              toolName: 'run_script',
              input: JSON.stringify({
                title: 'A command',
                code: "await sh('touch here');",
              }),
            });

            c.enqueue({
              type: 'finish',
              usage,
              finishReason: {unified: 'tool-calls', raw: 'x'},
            });

            c.close();
          },
        }),
      };
    },
  };

  const {runtime} = AppContext.prototype;
  AppContext.prototype.runtime = () =>
    ({
      model,
      sandbox: new LocalSandbox({root: dataDir, isolation: 'none'}),
      inputs: {image: true, pdf: false},
      label: 'fake',
    }) as never;

  const server = () =>
    new AccountHosts(
      {
        dataDir,
        secretKey: Buffer.alloc(32, 7).toString('base64'),
        databaseUrl: PG_URL!,
        dataSchema,
      },
      {pool, loadCatalog: false, now: () => Date.now() + idle},
    );

  let hosts = server();

  t.after(async () => {
    AppContext.prototype.runtime = runtime;
    await hosts.close();
    await pool.close();
    rmSync(dataDir, {recursive: true, force: true});
  });

  const {context} = (await hosts.get(ACCOUNT)).host;
  const project = context.store.createWorkspace({
    name: 'p',
    sources: [{kind: 'folder', path: dataDir}],
  });

  const {id} = context.store.createThread(
    project.id,
    't',
    undefined,
    undefined,
    'cloud',
    {policy: 'ask'} as never,
  );

  await context.store.flush();
  await context.startTurn(id, {text: 'go', attachments: []});
  await until(() => context.threads.status(id) === 'waiting', 'it asks');

  return {
    id,
    context,
    calls: () => calls,
    ran: () => existsSync(join(dataDir, 'here')),
    /** Half an hour with nobody connected, then the search for cut-off threads. */
    async leave() {
      idle += 31 * 60_000;
      await hosts.evictIdle();
      await hosts.wakeCutOff();
    },
    /** Another server takes over, and looks for cut-off threads. */
    async replace() {
      await hosts.close();
      hosts = server();
      await hosts.wakeCutOff();
    },
    async asks() {
      const {threads} = (await hosts.get(ACCOUNT)).host.context;

      return threads.status(id) === 'waiting';
    },
  };
}

test(
  'a script that waits for an answer goes on from there, however long nobody is connected',
  {skip: !PG_URL},
  async t => {
    const {id, context, calls, ran, leave} = await asking(t);

    for (let round = 0; round < ROUNDS; round++) {
      await leave();
      await wait(100);
    }

    assert.equal(calls(), 1);
    assert.equal(ran(), false);
    const request = (await context.threads.events(id)).findLast(
      e => e.type === 'approval.request',
    );

    assert.ok(request?.type === 'approval.request');
    await context.tell(id, {
      type: 'approval.respond',
      requestId: request.requestId,
      decision: 'approve',
    });

    await until(ran, 'the command ran');
  },
);

test(
  'a script that waits for an answer is not started again by every new server',
  {skip: !PG_URL},
  async t => {
    const {asks, calls, replace} = await asking(t);

    // Once per try (`MAX_TRIES`).
    for (let tries = 2; tries <= 5; tries++) {
      await replace();
      await until(asks, `it asks again, try ${tries}`);
      assert.equal(calls(), tries);
    }

    for (let round = 0; round < 3; round++) {
      await replace();
      await wait(500);
    }

    assert.equal(calls(), 5);
  },
);

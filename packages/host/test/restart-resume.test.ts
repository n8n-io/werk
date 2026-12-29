import assert from 'node:assert/strict';
import {mkdirSync, mkdtempSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';

import {RESUME_MESSAGE} from '@n8n-werk/protocol/constants';
import {LocalSandbox} from '@n8n-werk/sandbox';

import {connectInMemory, createHost} from '../src/index.ts';
import {runningWork} from '../src/threads/running-work.ts';
import {testEnv} from './host-env.ts';

const usage = {
  inputTokens: {total: 10, noCache: 10, cacheRead: 0, cacheWrite: 0},
  outputTokens: {total: 5, text: 5, reasoning: 0},
};

/** A model whose reply holds until `release`, or until its turn is stopped, so the agent is working meanwhile. */
function heldModel() {
  let release!: () => void;
  const released = new Promise<void>(resolve => (release = resolve));

  const model = {
    specificationVersion: 'v4',
    provider: 'fake',
    modelId: 'fake',
    supportedUrls: {},
    async doGenerate() {
      throw new Error('unused');
    },
    async doStream({abortSignal}: {abortSignal?: AbortSignal}) {
      return {
        stream: new ReadableStream({
          async start(c) {
            await Promise.race([
              released,
              new Promise(resolve =>
                abortSignal?.addEventListener('abort', resolve),
              ),
            ]);

            if (abortSignal?.aborted) {
              c.error(abortSignal.reason);

              return;
            }

            c.enqueue({type: 'text-start', id: 't'});
            c.enqueue({type: 'text-delta', id: 't', delta: 'done'});
            c.enqueue({type: 'text-end', id: 't'});
            c.enqueue({
              type: 'finish',
              usage,
              finishReason: {unified: 'stop', raw: 'stop'},
            });

            c.close();
          },
        }),
      };
    },
  };

  return {model, release};
}

async function until(done: () => boolean): Promise<void> {
  for (let i = 0; i < 400 && !done(); i++)
    await new Promise(resolve => setTimeout(resolve, 5));
  assert.ok(done(), 'timed out');
}

/** A host on `dataDir`, as each launch of the app makes one. */
async function launch(dataDir: string) {
  const host = await createHost({
    env: testEnv(dataDir),
    loadCatalog: false,
    picksUpThreads: true,
  });

  const {model, release} = heldModel();
  host.context.runtime = () =>
    ({
      model,
      sandbox: new LocalSandbox({
        root: join(dataDir, 'project'),
        isolation: 'none',
      }),
      inputs: {image: true, pdf: false},
      label: 'fake',
    }) as never;

  const client = connectInMemory(
    host.dispatcher(() => ({}) as never),
    host.events,
  );

  return {host, client, release};
}

/** A first launch with one turn going. */
async function working() {
  const dataDir = mkdtempSync(join(tmpdir(), 'loop-restart-resume-'));
  mkdirSync(join(dataDir, 'project'));
  const first = await launch(dataDir);
  await first.client.invoke('createWorkspace', {
    name: 'demo',
    sources: [{kind: 'folder', path: join(dataDir, 'project')}],
  });

  await first.client.invoke('sendMessage', {text: 'hello', attachments: []});
  const {context} = first.host;
  await until(() =>
    context.store.threads.some(t => context.threads.status(t.id) === 'running'),
  );

  const [agent] = runningWork(context).agents;
  assert.ok(agent);

  return {dataDir, ...first, threadId: agent.threadId};
}

const turns = async (
  {context}: Awaited<ReturnType<typeof launch>>['host'],
  id: string,
) => (await context.threads.events(id)).filter(e => e.type === 'turn.started');

test('a turn a restart cut off goes on by itself at the next launch', async () => {
  const {dataDir, host, threadId} = await working();
  host.context.threads.goOnAfterRestart();
  await host.dispose(1000);

  const next = await launch(dataDir);
  await until(() => next.host.context.threads.status(threadId) === 'running');
  next.release();
  await until(() => next.host.context.threads.status(threadId) === 'idle');
  assert.equal((await turns(next.host, threadId)).length, 1);
  assert.equal(
    await next.host.context.threads.lastEnded(threadId),
    'completed',
  );

  await next.host.dispose(1000);
});

test('a turn the user quit waits for them, however often the app starts, and Continue goes on with it', async () => {
  const {dataDir, host, threadId} = await working();
  await host.dispose(1000);

  for (let i = 0; i < 2; i++) {
    const looked = await launch(dataDir);
    const {context} = looked.host;
    await until(() => context.store.thread(threadId)?.interrupted === true);
    await context.pickUp();
    assert.equal(context.threads.status(threadId), 'idle');
    assert.equal(await context.threads.lastEnded(threadId), 'interrupted');
    await looked.host.dispose(1000);
  }

  const next = await launch(dataDir);
  await until(
    () => next.host.context.store.thread(threadId)?.interrupted === true,
  );

  await next.host.context.startTurn(threadId, {
    text: RESUME_MESSAGE,
    attachments: [],
    intent: {kind: 'resume'},
  });

  await until(() => next.host.context.threads.status(threadId) === 'running');
  next.release();
  await until(() => next.host.context.threads.status(threadId) === 'idle');
  assert.equal((await turns(next.host, threadId)).length, 1);
  assert.equal(
    await next.host.context.threads.lastEnded(threadId),
    'completed',
  );

  await next.host.dispose(1000);
});

import assert from 'node:assert/strict';
import {mkdirSync, mkdtempSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';

import {LocalSandbox} from '@n8n-werk/sandbox';

import type {DesktopShell} from '../src/env.ts';
import {connectInMemory, createHost} from '../src/index.ts';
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

/** A host whose desktop records what it's told about agents working, with one turn started and held. */
async function workingHost() {
  const dataDir = mkdtempSync(join(tmpdir(), 'loop-agents-working-'));
  const work = join(dataDir, 'project');
  mkdirSync(work);

  const reports: boolean[] = [];

  const desktop: DesktopShell = {
    openPath: async () => '',
    showItemInFolder: () => {},
    openExternal: async () => {},
    pickFolders: async () => [],
    openInBrowser: async () => {},
    agentsWorking: working => reports.push(working),
  };

  const host = await createHost({
    env: {...testEnv(dataDir), desktop},
    loadCatalog: false,
  });

  const {model, release} = heldModel();
  host.context.runtime = () =>
    ({
      model,
      sandbox: new LocalSandbox({root: work, isolation: 'none'}),
      inputs: {image: true, pdf: false},
      label: 'fake',
    }) as never;

  const client = connectInMemory(
    host.dispatcher(() => ({}) as never),
    host.events,
  );

  let threadId = '';

  let finish = () => {};

  const finished = new Promise<void>(resolve => (finish = resolve));

  client.on('event', e => {
    threadId ||= e.sessionId;
    if (e.type === 'turn.finished') finish();
  });

  await client.invoke('createWorkspace', {
    name: 'demo',
    sources: [{kind: 'folder', path: work}],
  });

  await client.invoke('sendMessage', {text: 'hello', attachments: []});
  await until(() => reports.length > 0);

  return {host, client, reports, release, finished, threadId: () => threadId};
}

/** Waits for what the host does after a turn's events, in the batch that follows them. */
async function until(done: () => boolean): Promise<void> {
  for (let i = 0; i < 200 && !done(); i++)
    await new Promise(resolve => setTimeout(resolve, 5));
}

test('the desktop hears once that agents are working, and once that they stopped', async () => {
  const {host, reports, release, finished} = await workingHost();
  assert.deepEqual(reports, [true]);

  release();
  await finished;
  await until(() => reports.length > 1);
  assert.deepEqual(reports, [true, false]);

  await host.dispose(1000);
  assert.deepEqual(reports, [true, false], 'nothing more as the host stops');
});

test('a turn stopped by the host stopping still lets the computer sleep', async () => {
  const {host, reports} = await workingHost();

  await host.dispose(1000);
  assert.deepEqual(reports, [true, false]);
});

test('deleting a thread while its agent works lets the computer sleep', async () => {
  const {host, client, reports, threadId} = await workingHost();

  await client.invoke('deleteThread', threadId());
  await until(() => reports.length > 1);
  assert.deepEqual(reports, [true, false]);

  await host.dispose(1000);
});

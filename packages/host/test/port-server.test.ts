import assert from 'node:assert/strict';
import {mkdirSync, mkdtempSync, realpathSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {MessageChannel, type MessagePort} from 'node:worker_threads';

import type {CoreEvent} from '@n8n-werk/protocol';
import {RpcPeer} from '@n8n-werk/protocol/host-api/port-rpc';
import type {SessionInfo} from '@n8n-werk/protocol/host-api/types';
import {LocalSandbox} from '@n8n-werk/sandbox';

import {createHost, servePort} from '../src/index.ts';
import {testEnv} from './host-env.ts';

/** A model that streams "ok" in three pieces, so a turn has deltas to batch and ends on its own. */
function fakeRuntime(work: string) {
  return () =>
    ({
      model: {
        specificationVersion: 'v4',
        provider: 'fake',
        modelId: 'fake',
        supportedUrls: {},
        doGenerate: async () => {
          throw new Error('unused');
        },
        doStream: async () => ({
          stream: new ReadableStream({
            start(c) {
              c.enqueue({type: 'text-start', id: 't'});
              for (const delta of ['o', 'k', '!'])
                c.enqueue({type: 'text-delta', id: 't', delta});
              c.enqueue({type: 'text-end', id: 't'});
              c.enqueue({
                type: 'finish',
                usage: {
                  inputTokens: {
                    total: 1,
                    noCache: 1,
                    cacheRead: 0,
                    cacheWrite: 0,
                  },
                  outputTokens: {total: 1, text: 1, reasoning: 0},
                },
                finishReason: {unified: 'stop', raw: 'stop'},
              });

              c.close();
            },
          }),
        }),
      },
      sandbox: new LocalSandbox({root: work, isolation: 'none'}),
      inputs: {image: true, pdf: false},
      label: 'fake',
    }) as never;
}

/** The window's side of a port, as the preload makes it: calls out, pushes in. */
function windowSide(port: MessagePort) {
  const pushes: Array<{name: string; payload: unknown}> = [];
  const peer = new RpcPeer(
    {post: m => port.postMessage(m)},
    undefined,
    (name, payload) => pushes.push({name, payload}),
  );

  port.on('message', data => peer.receive(data));

  return {peer, pushes};
}

// The local server serves a window over a MessagePort: structured clone, no JSON, the same contract as Electron IPC.
test('a window served over a port runs a turn, with bytes intact and streamed events batched', async () => {
  const dataDir = realpathSync(mkdtempSync(join(tmpdir(), 'loop-port-')));
  const host = await createHost({env: testEnv(dataDir), loadCatalog: false});
  const work = join(dataDir, 'project');
  mkdirSync(work);
  host.context.runtime = fakeRuntime(work);

  const {port1, port2} = new MessageChannel();
  const server = servePort(
    {post: m => port1.postMessage(m)},
    host.dispatcher(() => ({}) as never),
    host.events,
    () => host.context.store.activeThreadId,
  );

  port1.on('message', data => server.receive(data));
  const win = windowSide(port2);

  await win.peer.call('createWorkspace', [
    {name: 'demo', sources: [{kind: 'folder', path: work}]},
  ]);

  const text = 'line one\nline two, with ünïcödé\n';
  const finished = new Promise<void>(resolve => {
    const check = setInterval(() => {
      const done = win.pushes.some(
        p =>
          p.name === 'event' &&
          (p.payload as CoreEvent[]).some(e => e.type === 'turn.finished'),
      );

      if (done) {
        clearInterval(check);
        resolve();
      }
    }, 10);
  });

  await win.peer.call('sendMessage', [
    {
      text: 'read this',
      attachments: [
        {
          name: 'notes.txt',
          mediaType: 'text/plain',
          data: new TextEncoder().encode(text),
        },
      ],
    },
  ]);

  await finished;

  const batches = win.pushes.filter(p => p.name === 'event');
  assert.ok(
    batches.every(b => Array.isArray(b.payload)),
    'session events arrive as batches',
  );

  const deltas = batches
    .flatMap(b => b.payload as CoreEvent[])
    .filter(e => e.type === 'assistant.delta');

  assert.ok(deltas.length > 0, 'streamed text reaches the window');
  assert.ok(
    batches.length < batches.flatMap(b => b.payload as unknown[]).length,
    'more than one event per message',
  );

  const session = (await win.peer.call('getSession')) as SessionInfo;
  const attachment = session.events
    .flatMap(e => (e.type === 'turn.started' ? (e.attachments ?? []) : []))
    .find(a => a.name === 'notes.txt');

  assert.ok(attachment, 'the message keeps its attachment');
  assert.equal(
    await win.peer.call('attachmentText', [session.threadId, attachment.id]),
    text,
  );

  // A call the contract refuses comes back as an error with the host's message.
  await assert.rejects(win.peer.call('noSuchCall'), /Unknown call: noSuchCall/);

  // Once the port is closed nothing more is pushed to it.
  server.close();
  const before = win.pushes.length;
  host.events.push('workspaceChanged', undefined as never);
  await new Promise(resolve => setTimeout(resolve, 30));
  assert.equal(win.pushes.length, before);

  port1.close();
  await host.dispose(1000);
});

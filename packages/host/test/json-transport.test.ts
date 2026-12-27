import assert from 'node:assert/strict';
import {mkdirSync, mkdtempSync, realpathSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';

import type {SessionInfo} from '@n8n-werk/protocol/host-api/types';
import {LocalSandbox} from '@n8n-werk/sandbox';

import {connectInMemory, createHost} from '../src/index.ts';
import {testEnv} from './host-env.ts';

// The web build and the cloud carry calls as JSON, which has no bytes. A pasted file has to arrive whole all the same.
test('a pasted file sent over a JSON transport arrives with its bytes intact', async () => {
  const dataDir = realpathSync(mkdtempSync(join(tmpdir(), 'loop-json-')));
  const host = await createHost({env: testEnv(dataDir), loadCatalog: false});
  const work = join(dataDir, 'project');
  mkdirSync(work);
  // A model that answers "ok", so the turn ends on its own.
  host.context.runtime = () =>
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
              c.enqueue({type: 'text-delta', id: 't', delta: 'ok'});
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

  const client = connectInMemory(
    host.dispatcher(() => ({}) as never),
    host.events,
    {remote: true, json: true},
  );

  await client.invoke('createWorkspace', {
    name: 'demo',
    sources: [{kind: 'folder', path: work}],
  });

  const text = 'line one\nline two, with ünïcödé\n';

  const finished = new Promise<void>(resolve =>
    client.on('event', e => {
      if (e.type === 'turn.finished') resolve();
    }),
  );

  await client.invoke('sendMessage', {
    text: 'read this',
    attachments: [
      {
        name: 'notes.txt',
        mediaType: 'text/plain',
        data: new TextEncoder().encode(text),
      },
    ],
  });

  await finished;
  const session = (await client.invoke('getSession')) as SessionInfo;
  const attachment = session.events
    .flatMap(e => (e.type === 'turn.started' ? (e.attachments ?? []) : []))
    .find(a => a.name === 'notes.txt');

  assert.ok(attachment, 'the message keeps its attachment');
  assert.equal(
    await client.invoke('attachmentText', session.threadId, attachment.id),
    text,
  );

  client.close();
  await host.dispose(1000);
});

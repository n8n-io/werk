import assert from 'node:assert/strict';
import {mkdirSync, mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';

import {listProviders, Session} from '@n8n-loop/core';
import {
  ClientMsg,
  type CoreEvent,
  type FusionRequest,
} from '@n8n-loop/protocol';

import {createHost, subscribeBatched} from '../src/index.ts';
import {testEnv} from './host-env.ts';

test('Fusion travels with the first message, not the thread; progress is pushed and replayed', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'loop-fusion-'));
  const work = join(dir, 'work');
  mkdirSync(work);
  const host = await createHost({
    env: testEnv(join(dir, 'data')),
    loadCatalog: false,
  });

  t.after(async () => {
    await host.dispose();
    rmSync(dir, {recursive: true, force: true});
  });

  const {handlers, context: ctx} = host;
  await handlers.createProject({
    name: 'App',
    sources: [{kind: 'folder', path: work}],
  });

  const credentialId = ctx.settings.addCredential(
    {
      name: 'Anthropic',
      providerId: 'anthropic',
      adapter: 'anthropic',
      apiKey: 'test',
    },
    listProviders(ctx.catalog),
  );

  const modelIds = ctx.settings.addModels(
    ['one', 'two'].map(modelId => ({
      kind: 'custom' as const,
      name: modelId,
      modelId,
      contextWindow: 200_000,
      reasoning: [],
      credentialId,
    })),
    ctx.catalog,
  );

  const fusion: FusionRequest = {mode: 'fast', modelIds};
  const input = {
    text: '',
    attachments: [
      {name: 'task.txt', mediaType: 'text/plain', data: new Uint8Array([65])},
    ],
  };

  await assert.rejects(
    async () =>
      handlers.sendMessage({
        ...input,
        fusion: {...fusion, modelIds: ['missing', 'another']},
      }),
    /no longer enabled/,
  );

  assert.equal(ctx.store.activeThreadId, null);

  // Stop at the session boundary: no model calls (including title generation on a text prompt).
  const messages: ClientMsg[] = [];
  t.mock.method(Session.prototype, 'handle', async (raw: unknown) => {
    messages.push(ClientMsg.parse(raw));
  });

  await handlers.sendMessage({...input, fusion});
  const threadId = ctx.store.activeThreadId;
  assert.ok(threadId);
  const session = await ctx.threads.session(threadId);
  const resolve = session['opts'].resolveFusionModel;
  assert.ok(resolve);
  assert.equal(resolve('missing'), undefined);
  assert.ok(modelIds[1]);
  assert.ok(resolve(modelIds[1]));
  await handlers.messageThread(threadId, {text: 'ordinary', attachments: []});
  assert.deepEqual(
    messages.map(msg => msg.type === 'session.message' && msg.fusion),
    [fusion, undefined],
  );

  const events: CoreEvent[] = [];
  t.after(
    subscribeBatched(host.events, {
      events: batch => events.push(...batch),
      push: () => {},
    }),
  );

  const progress = {
    phase: 'panel' as const,
    completed: 1,
    total: 2,
    failed: 0,
    inputTokens: 5,
    outputTokens: 7,
  };

  session['emit']({type: 'fusion.progress', progress});
  assert.deepEqual(events, [
    {type: 'fusion.progress', progress, sessionId: threadId, seq: 0},
  ]);

  assert.deepEqual(await handlers.threadEventsSince(threadId, -1), {
    resumed: true,
    events,
  });
});

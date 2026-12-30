import assert from 'node:assert/strict';
import {mkdirSync, mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test, type TestContext} from 'node:test';
import {setTimeout as wait} from 'node:timers/promises';

import {LocalSandbox} from '@n8n-werk/sandbox';
import {MockLanguageModelV4} from 'ai/test';

import {createHost} from '../src/index.ts';
import {testEnv} from './host-env.ts';

async function until(check: () => boolean) {
  const deadline = Date.now() + 7000;

  while (!check()) {
    assert.ok(Date.now() < deadline, 'Timed out: ' + check);
    await wait(15);
  }
}

/** A real host with a thread in the background, and what was told about it when its work ended. */
async function setup(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'work-end-'));
  const repo = join(dir, 'repo');
  mkdirSync(repo);
  const model = new MockLanguageModelV4({
    doStream: async () => ({
      stream: new ReadableStream({
        start(c) {
          c.enqueue({type: 'text-start', id: 't'});
          c.enqueue({type: 'text-delta', id: 't', delta: 'Done'});
          c.enqueue({type: 'text-end', id: 't'});
          c.enqueue({
            type: 'finish',
            usage: {
              inputTokens: {total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0},
              outputTokens: {total: 1, text: 1, reasoning: 0},
            },
            finishReason: {unified: 'stop', raw: 'test'},
          });

          c.close();
        },
      }),
    }),
  });

  const host = await createHost({
    env: testEnv(join(dir, 'data')),
    loadCatalog: false,
  });

  t.after(async () => {
    await host.dispose();
    rmSync(dir, {recursive: true, force: true});
  });

  const ctx = host.context;
  ctx.runtime = () =>
    ({
      model,
      sandbox: new LocalSandbox({root: repo, isolation: 'none'}),
      inputs: {image: true, pdf: false},
      label: 'fake',
    }) as never;

  const project = ctx.store.createWorkspace({
    name: 'repo',
    sources: [{kind: 'folder', path: repo}],
  });

  const thread = ctx.store.createThread(project.id, 'Fix the tests');
  const hooks: string[] = [];

  ctx.scripts.runHooksForTrigger = async (_place, trigger) => {
    if (trigger === 'agent:finished') hooks.push(trigger);

    return undefined as never;
  };

  const turn = async () => {
    const ended = () =>
      ctx.threads
        .cachedEvents(thread.id)
        .filter(e => e.type === 'turn.finished').length;

    const before = ended();
    await ctx.startTurn(thread.id, {text: 'go', attachments: []});
    await until(
      () => ended() > before && ctx.threads.status(thread.id) === 'idle',
    );
  };

  return {
    ctx,
    id: thread.id,
    hooks,
    turn,
    unread: () => !!ctx.store.thread(thread.id)?.unread,
  };
}

test('a turn that ends in the background turns the thread unread and runs its hooks', async t => {
  const s = await setup(t);
  await s.turn();

  assert.equal(s.unread(), true);
  assert.equal(s.hooks.length, 1);
});

test('a thread that carries on by itself is only told about when its work is over', async t => {
  const s = await setup(t);
  s.ctx.workEnd.hold(s.id);
  await s.turn();
  await s.turn();
  assert.equal(s.unread(), false);
  assert.equal(s.hooks.length, 0);

  s.ctx.workEnd.release(s.id);
  assert.equal(s.unread(), true);
  assert.equal(s.hooks.length, 1);
});

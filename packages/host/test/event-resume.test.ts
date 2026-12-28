import assert from 'node:assert/strict';
import {mkdirSync, mkdtempSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';

import type {CoreEvent} from '@n8n-werk/protocol';
import {LocalSandbox} from '@n8n-werk/sandbox';

import {connectInMemory, createHost} from '../src/index.ts';
import {testEnv} from './host-env.ts';

const usage = {
  inputTokens: {total: 10, noCache: 10, cacheRead: 0, cacheWrite: 0},
  outputTokens: {total: 5, text: 5, reasoning: 0},
};

/** A model that streams a reply in many small deltas, so a client can drop off in the middle of it. */
function fakeModel(words: string[]) {
  return {
    specificationVersion: 'v4',
    provider: 'fake',
    modelId: 'fake',
    supportedUrls: {},
    async doGenerate() {
      throw new Error('unused');
    },
    async doStream() {
      return {
        stream: new ReadableStream({
          async start(c) {
            c.enqueue({type: 'text-start', id: 't'});

            for (const w of words) {
              c.enqueue({type: 'text-delta', id: 't', delta: `${w} `});
              await new Promise(r => setTimeout(r, 1));
            }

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
}

test('a client that drops mid-turn catches up from its last seq to the same events', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'loop-resume-'));
  const work = join(dataDir, 'project');
  mkdirSync(work);

  const host = await createHost({env: testEnv(dataDir), loadCatalog: false});
  const model = fakeModel(Array.from({length: 40}, (_, i) => `w${i}`));
  host.context.runtime = () =>
    ({
      model,
      sandbox: new LocalSandbox({root: work, isolation: 'none'}),
      inputs: {image: true, pdf: false},
      label: 'fake',
    }) as never;

  const dispatcher = host.dispatcher(() => ({}) as never);

  // Sees everything: what the resumed client must end up with.
  const watcher = connectInMemory(dispatcher, host.events);
  const all: CoreEvent[] = [];
  const finished = new Promise<void>(resolve =>
    watcher.on('event', e => {
      all.push(e);
      if (e.type === 'turn.finished') resolve();
    }),
  );

  // Drops off after a few events.
  const flaky = connectInMemory(dispatcher, host.events, {remote: true});
  const seen: CoreEvent[] = [];
  flaky.on('event', e => {
    seen.push(e);
    if (seen.length === 5) flaky.close();
  });

  await watcher.invoke('createWorkspace', {
    name: 'demo',
    sources: [{kind: 'folder', path: work}],
  });

  await watcher.invoke('sendMessage', {text: 'hello', attachments: []});
  await finished;

  assert.equal(seen.length, 5);
  assert.ok(all.length > 10, 'the turn streamed past where the client dropped');

  // Reconnects and asks for what it missed.
  const back = connectInMemory(dispatcher, host.events, {remote: true});
  const threadId = all[0]!.sessionId;
  const missed = await back.invoke(
    'threadEventsSince',
    threadId,
    seen.at(-1)!.seq,
  );

  assert.equal(missed.resumed, true);
  assert.deepEqual([...seen, ...missed.events], all);
  // And from scratch, everything.
  assert.deepEqual(
    (await back.invoke('threadEventsSince', threadId, -1)).events,
    all,
  );

  // Once the thread is only on disk, its deltas are merged: resuming inside the run gives the whole log instead,
  // which holds the same text.
  await host.dispose(1000);
  const again = await createHost({env: testEnv(dataDir), loadCatalog: false});
  const fresh = connectInMemory(
    again.dispatcher(() => ({}) as never),
    again.events,
    {remote: true},
  );

  const saved = await fresh.invoke(
    'threadEventsSince',
    threadId,
    seen.at(-1)!.seq,
  );

  assert.equal(saved.resumed, false);
  const text = (events: CoreEvent[]) =>
    events
      .flatMap(e => (e.type === 'assistant.delta' ? [e.text] : []))
      .join('');

  assert.equal(text(saved.events), text(all));
  assert.equal(saved.events.at(-1)!.seq, all.at(-1)!.seq);
  const upToDate = await fresh.invoke(
    'threadEventsSince',
    threadId,
    all.at(-1)!.seq,
  );

  assert.deepEqual(upToDate, {resumed: true, events: []});
  fresh.close();
  await again.dispose(1000);

  back.close();
  watcher.close();
});

import assert from 'node:assert/strict';
import {test} from 'node:test';

import type {FusionProgress} from '@n8n-loop/protocol';
import {APICallError, simulateReadableStream} from 'ai';
import {MockLanguageModelV4} from 'ai/test';

import {Session} from '../../src/index.ts';
import {baseModelHarness} from '../../src/intelligence/models/harness/registry.ts';
import {tempSandbox, textChunks, textStep, usage} from '../helpers.ts';

function setup({
  overflows = 0,
  history = false,
  draft = 'draft',
  input = 10,
} = {}) {
  const progress: FusionProgress[] = [];
  const panel = new MockLanguageModelV4({
    doGenerate: {
      content: [{type: 'text', text: draft}],
      finishReason: {unified: 'stop', raw: 'stop'},
      usage,
      warnings: [],
    },
  });

  const model = new MockLanguageModelV4({
    doStream: async ({prompt}) => {
      if (
        JSON.stringify(prompt).includes('<fusion_evidence>') &&
        overflows-- > 0
      ) {
        throw new APICallError({
          message: 'prompt is too long: 110000 tokens > 100000 maximum',
          url: 'https://api.example.com/v1/messages',
          requestBodyValues: {},
          statusCode: 400,
          isRetryable: false,
        });
      }

      const chunks = textChunks('answer');

      for (const part of chunks) {
        if (part.type === 'finish') {
          part.usage = {
            ...usage,
            inputTokens: {...usage.inputTokens, total: input},
          };
        }
      }

      return {stream: simulateReadableStream({chunks})};
    },
  });

  const observer = new MockLanguageModelV4({
    doStream: async () =>
      textStep('<observations>\n* 🔴 Earlier question\n</observations>'),
  });

  const session = new Session({
    ...tempSandbox(),
    model,
    contextWindow: 100_000,
    history: history
      ? [
          {role: 'user', content: 'earlier question'},
          {role: 'assistant', content: 'old answer'},
        ]
      : [],
    memory: {
      model: {model: observer},
      observeAtShare: 1,
      waitAtShare: 1,
    },
    resolveFusionModel: label => ({
      model: panel,
      modelHarness: baseModelHarness,
      label,
      contextWindow: 100_000,
    }),
    onEvent: event => {
      if (event.type === 'fusion.progress') progress.push(event.progress);
    },
  });

  const send = () =>
    session.handle({
      type: 'session.message',
      text: 'question',
      fusion: {mode: 'fast', modelIds: ['a', 'b']},
    });

  const requests = () =>
    model.doStreamCalls.map(call =>
      JSON.stringify(call.prompt).includes('<fusion_evidence>'),
    );

  return {session, send, requests, progress, panel, observer};
}

for (const history of [false, true]) {
  test(`provider overflow falls back with panel results intact ${history ? 'after a second rejection' : 'without prior history'}`, async () => {
    const {send, requests, progress, panel, observer} = setup({
      history,
      overflows: history ? 2 : 1,
    });

    await send();
    assert.deepEqual(requests(), history ? [true, true, false] : [true, false]);
    assert.equal(observer.doStreamCalls.length, history ? 1 : 0);
    assert.equal(panel.doGenerateCalls.length, 2);
    assert.equal(progress.at(-2)?.phase, 'complete');
    assert.deepEqual(progress.at(-1), {...progress.at(-2), phase: 'fallback'});
  });
}

test('recovery rechecks the full estimate before sending evidence again', async () => {
  // A tiny measured warm-up makes 91k of evidence appear to fit, until recovery
  // invalidates the measurement and counts the system prompt and tools again.
  const {session, send, requests, progress, observer} = setup({
    draft: 'a'.repeat(160_000),
    overflows: 1,
  });

  await session.run('warm up');
  await send();
  assert.deepEqual(requests(), [false, true, false]);
  assert.equal(observer.doStreamCalls.length, 1);
  assert.equal(progress.at(-1)?.phase, 'fallback');
});

test('fusion leaves room for output even when evidence alone would fit', async () => {
  // Two 47k-token drafts fit a fresh 100k measured window but leave only 6k for output.
  const {session, send, requests, progress} = setup({
    draft: 'a'.repeat(164_500),
  });

  await session.run('warm up');
  await send();
  assert.deepEqual(requests(), [false, false]);
  assert.equal(progress.at(-1)?.phase, 'fallback');
});

test('the next turn does not inherit the measured size of transient evidence', async () => {
  const {session, send, requests, observer} = setup({input: 99_990});
  await send();
  const next = await session.run('another question'.repeat(100));
  assert.equal(next.status, 'completed');
  assert.deepEqual(requests(), [true, false]);
  assert.equal(observer.doStreamCalls.length, 0);
});

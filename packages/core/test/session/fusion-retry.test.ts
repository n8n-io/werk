import assert from 'node:assert/strict';
import {test} from 'node:test';

import {APICallError} from 'ai';
import {MockLanguageModelV4} from 'ai/test';

import {Session} from '../../src/index.ts';
import {baseModelHarness} from '../../src/intelligence/models/harness/registry.ts';
import {
  callsStep,
  tempSandbox,
  textChunks,
  textStep,
  thinkingStep,
  usage,
} from '../helpers.ts';

test('fusion evidence survives empty and stale-thinking retries but not the next tool step or turn', async () => {
  const panel = new MockLanguageModelV4({
    doGenerate: async () => ({
      content: [{type: 'text', text: 'private-draft'}],
      finishReason: {unified: 'stop', raw: 'stop'},
      usage,
      warnings: [],
    }),
  });

  const model = new MockLanguageModelV4({
    doStream: async () => {
      switch (model.doStreamCalls.length) {
        case 1:
          return thinkingStep('old', ...textChunks('hello'));
        case 2:
          return textStep('');
        case 3:
          throw new APICallError({
            message: 'Invalid signature in thinking block',
            url: 'https://provider.test',
            requestBodyValues: {},
            statusCode: 400,
            isRetryable: false,
          });
        case 4:
          return callsStep(['list_files', {}, 'c1']);
        default:
          return textStep('done');
      }
    },
  });

  const checkpoints: string[] = [];
  const session = new Session({
    ...tempSandbox(),
    model,
    memory: false,
    resolveFusionModel: id => ({
      model: panel,
      label: id,
      modelHarness: baseModelHarness,
      contextWindow: 100_000,
    }),
    onEvent: () => {},
    onCheckpoint: checkpoint => checkpoints.push(JSON.stringify(checkpoint)),
  });

  await session.run('hello');
  await session.handle({
    type: 'session.message',
    text: 'What files are here?',
    fusion: {mode: 'fast', modelIds: ['a', 'b']},
  });

  assert.equal(model.doStreamCalls.length, 5);
  await session.run('follow up');
  assert.equal(panel.doGenerateCalls.length, 2);
  const prompts = model.doStreamCalls.map(call => JSON.stringify(call.prompt));
  assert.equal(prompts.length, 6);
  assert.match(prompts[1] ?? '', /private-draft/);

  for (const prompt of prompts.slice(2, 4)) {
    assert.match(
      prompt,
      /private-draft.*<\/fusion_evidence>.*no text and no tool calls/i,
    );
  }

  assert.doesNotMatch(
    JSON.stringify([prompts.slice(4), session.history, checkpoints]),
    /fusion_evidence|private-draft|no text and no tool calls/i,
  );
});

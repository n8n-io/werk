import assert from 'node:assert/strict';
import {test} from 'node:test';

import type {DictationModel} from '@n8n-werk/protocol';

import type {AppContext} from '../src/app-context.ts';
import {dictationHandlers} from '../src/handlers/dictation-handlers.ts';

function fakeCtx(models: DictationModel[], flag = true) {
  const events: {type: string; id: string}[] = [];
  const ctx = {
    settings: {
      featureFlag: (id: string) => id === 'dictation' && flag,
      dictationModels: () => models,
    },
    events: {
      push: (_: string, event: {type: string; id: string}) =>
        events.push(event),
    },
  } as unknown as AppContext;

  return {ctx, events};
}

const recorded: DictationModel = {
  id: 'some/audio-model',
  name: 'Audio',
  live: false,
};

test('dictationStart rejects when the dictation flag is off', async () => {
  const {ctx} = fakeCtx([recorded], false);
  await assert.rejects(
    async () => dictationHandlers(ctx).dictationStart(null),
    /Dictation is off/,
  );
});

test('dictationStart rejects when no connected model can dictate', async () => {
  const {ctx} = fakeCtx([]);
  await assert.rejects(
    async () => dictationHandlers(ctx).dictationStart(null),
    /No connected model can dictate/,
  );
});

test('a cancelled recording ends at once and sends nothing to a model', async () => {
  const {ctx, events} = fakeCtx([recorded]);
  const handlers = dictationHandlers(ctx);
  const {id} = await handlers.dictationStart(null);
  handlers.dictationAudio(id, Buffer.alloc(480).toString('base64'));
  handlers.dictationStop(id, true);
  assert.deepEqual(events, [{type: 'end', id}]);
});

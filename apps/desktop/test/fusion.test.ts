import assert from 'node:assert/strict';
import {test} from 'node:test';

import type {CoreEvent} from '@n8n-loop/protocol';

import {
  fusionModelName,
  fusionModels,
  fusionPreset,
  fusionReady,
} from '../src/renderer/src/features/composer/fusion.ts';
import {
  sentDraft,
  withdrawnDraft,
} from '../src/renderer/src/features/composer/restored.ts';
import {
  emptyTranscript,
  reduce,
} from '../src/renderer/src/features/transcript/transcript-reducer.ts';

const model = (id: string) => ({
  id,
  name: id,
  modelId: id,
  providerId: 'p',
  providerName: 'P',
  keySource: 'env' as const,
});

const models = fusionModels(
  [
    model('one'),
    {...model('missing'), keySource: 'missing'},
    model('one'),
    model('two'),
    model('primary'),
  ],
  'primary',
);

test('a refused send gives back the exact custom panel with the prompt and files', () => {
  const fusion = {mode: 'custom' as const, modelIds: ['two', 'one']};
  const files = [{key: 'a', file: new File(['hello'], 'note.txt')}];
  const sent = sentDraft('compare', files, fusion);
  assert.deepEqual(sent, {text: 'compare', files, fusion});

  for (const remaining of [0, 1]) {
    const {message, waitForBlank} = withdrawnDraft(sent, sent, remaining);
    assert.deepEqual(message, sent);
    assert.equal(waitForBlank, remaining === 0);
  }
});

test('a withdrawn queued turn restores its own panel, even without a matching send', () => {
  const fusion = fusionPreset('balanced', models);
  const start = {text: 'queued', fusion};
  assert.deepEqual(withdrawnDraft(start, null, 1).message, {
    ...start,
    files: [],
  });

  // Repeated text alone must not resurrect a previous panel.
  const sent = sentDraft(start.text, [], fusion);
  assert.equal(
    withdrawnDraft({text: start.text}, sent, 0).message.fusion,
    undefined,
  );
});

test('Fusion presets use distinct available models, preferring the primary', () => {
  assert.deepEqual(fusionPreset('fast', models).modelIds, ['primary', 'one']);
  assert.deepEqual(fusionPreset('balanced', models).modelIds, [
    'primary',
    'one',
    'two',
  ]);

  const two = models.slice(0, 2);
  assert.equal(fusionReady(fusionPreset('balanced', two), two, 0), false);
});

test('pending comments block an already selected panel until the tray is empty', () => {
  for (const mode of ['fast', 'balanced', 'custom'] as const) {
    const panel = fusionPreset(mode, models);
    assert.ok(fusionReady(panel, models, 0));
    assert.ok(!fusionReady(panel, models, 1));
    assert.ok(fusionReady(panel, models, 0));
    assert.deepEqual(panel, fusionPreset(mode, models));
  }
});

test('same-name Bifrost models display their underlying routes, not opaque IDs', () => {
  const routes = ['google/gemini', 'openrouter/google/gemini'].map(modelId => ({
    ...model(`bifrost/${modelId}`),
    modelId,
    providerId: 'bifrost',
    providerName: 'Bifrost',
    name: 'Gemini',
  }));
  assert.deepEqual(routes.map(fusionModelName), [
    'Gemini · google/gemini',
    'Gemini · openrouter/google/gemini',
  ]);
  assert.equal(
    fusionModelName({...model('google/gemini'), name: 'Gemini'}),
    'Gemini',
  );
});

test('presets prefer free routes on the primary gateway over unrelated connections', () => {
  const pool = fusionModels(
    [
      {...model('local'), providerName: 'Custom'},
      model('paid'),
      model('second:free'),
      model('first:free'),
    ],
    'first:free',
  );
  assert.deepEqual(fusionPreset('fast', pool).modelIds, [
    'first:free',
    'second:free',
  ]);
});

test('a custom panel needs 2 or 3 distinct models that are still available', () => {
  const ready = (...modelIds: string[]) =>
    fusionReady({mode: 'custom', modelIds}, models, 0);

  assert.ok(ready('one', 'two'));
  assert.ok(ready('one', 'two', 'primary'));
  assert.ok(!ready('one'));
  assert.ok(!ready('one', 'one'));
  assert.ok(!ready('one', 'missing'));
});

test('live and replayed Fusion progress belongs to its turn, not a steer or the next message', () => {
  const fusion = fusionPreset('fast', models);
  const progress = {
    phase: 'fallback',
    completed: 2,
    total: 2,
    failed: 1,
    inputTokens: 120,
    outputTokens: 20,
  };

  const events = [
    {type: 'turn.started', text: 'compare', fusion},
    {
      type: 'fusion.progress',
      progress: {...progress, phase: 'panel', completed: 1},
    },
    {type: 'turn.steered', text: 'be brief'},
    {type: 'fusion.progress', progress},
    {
      type: 'turn.finished',
      status: 'completed',
      usage: {inputTokens: 200, outputTokens: 30},
    },
    {type: 'turn.started', text: 'ordinary'},
  ].map((e, seq) => ({...e, sessionId: 't1', seq}) as CoreEvent);

  const live = events.reduce(
    (state, event) => reduce(state, {type: 'event', event}),
    emptyTranscript,
  );

  for (const t of [live, reduce(emptyTranscript, {type: 'load', events})]) {
    const users = t.items.filter(i => i.kind === 'user');
    assert.deepEqual(
      users.map(i => i.fusion),
      [fusion, undefined, undefined],
    );

    assert.deepEqual(
      users.map(i => i.fusionProgress),
      [progress, undefined, undefined],
    );
  }
});

import assert from 'node:assert/strict';
import {test} from 'node:test';

import {
  configFromBifrostModel,
  configFromCatalog,
  DEFAULT_SMALL_MODELS,
  snapshotCatalog,
} from '@n8n-werk/core';

import {resolveMemoryModel} from '../src/runtime.ts';

const catalog = snapshotCatalog();

test('resolveMemoryModel picks an enabled small model on the same gateway for Bifrost threads', () => {
  const flagship = {
    ...configFromBifrostModel('vertex/gemini-4-neon', catalog),
    baseURL: 'https://bifrost.test',
  };

  const bifrostSmall = {
    ...configFromBifrostModel(`vertex/${DEFAULT_SMALL_MODELS.google}`, catalog),
    baseURL: 'https://bifrost.test',
  };

  const anthropicSmall = configFromCatalog(
    catalog,
    'anthropic',
    DEFAULT_SMALL_MODELS.anthropic!,
  )!;

  const resolved = resolveMemoryModel(
    {
      observerModel: undefined,
      smallModel: undefined,
      models: [anthropicSmall, flagship, bifrostSmall],
      connection: id => {
        if (id === bifrostSmall.id)
          return {config: bifrostSmall, keys: {model: 'bifrost-key'}, env: {}};
        if (id === anthropicSmall.id)
          return {config: anthropicSmall, keys: {model: 'anth-key'}, env: {}};

        return undefined;
      },
    },
    catalog,
    {config: flagship, keys: {model: 'bifrost-key'}},
    {feature: 'memory.observer'},
  );

  assert.equal(resolved?.id, bifrostSmall.id);
});

test('resolveMemoryModel falls back to another enabled small model when the gateway has none', () => {
  const flagship = {
    ...configFromBifrostModel('vertex/gemini-4-neon', catalog),
    baseURL: 'https://bifrost.test',
  };

  const anthropicSmall = configFromCatalog(
    catalog,
    'anthropic',
    DEFAULT_SMALL_MODELS.anthropic!,
  )!;

  const resolved = resolveMemoryModel(
    {
      observerModel: undefined,
      smallModel: undefined,
      models: [flagship, anthropicSmall],
      connection: id =>
        id === anthropicSmall.id
          ? {config: anthropicSmall, keys: {model: 'anth-key'}, env: {}}
          : undefined,
    },
    catalog,
    {config: flagship, keys: {model: 'bifrost-key'}},
    {feature: 'memory.observer'},
  );

  assert.equal(resolved?.id, anthropicSmall.id);
});

test('resolveMemoryModel falls back to the thread model when no small model is enabled or connected', () => {
  const flagship = {
    ...configFromBifrostModel('vertex/gemini-4-neon', catalog),
    baseURL: 'https://bifrost.test',
  };

  const resolved = resolveMemoryModel(
    {
      observerModel: undefined,
      smallModel: undefined,
      models: [flagship],
      connection: () => undefined,
    },
    catalog,
    {config: flagship, keys: {model: 'bifrost-key'}},
    {feature: 'memory.observer'},
  );

  assert.equal(resolved?.id, flagship.id);
});

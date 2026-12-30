import assert from 'node:assert/strict';
import {test} from 'node:test';

import {
  bifrostRoute,
  contextLimitOptions,
  formatContextOption,
  formatTokens,
} from '../src/renderer/src/lib/model-format.ts';

test('contextLimitOptions scales cleanly for tiny and low context windows', () => {
  assert.deepEqual(contextLimitOptions(0), []);
  // Below 10K, only the full window is offered so users aren't shown limits too small for a first request.
  assert.deepEqual(contextLimitOptions(1_000), [1_000]);
  assert.deepEqual(contextLimitOptions(4_096), [4_096]);
  assert.deepEqual(contextLimitOptions(8_192), [8_192]);
  assert.deepEqual(contextLimitOptions(16_384), [10_000, 16_384]);
  assert.deepEqual(contextLimitOptions(32_768), [10_000, 20_000, 32_768]);
  assert.deepEqual(contextLimitOptions(65_536), [20_000, 40_000, 65_536]);
  assert.deepEqual(contextLimitOptions(12_288), [10_000, 12_288]);
  assert.deepEqual(contextLimitOptions(124_000), [50_000, 100_000, 124_000]);
  assert.deepEqual(contextLimitOptions(128_000), [50_000, 100_000, 128_000]);
  assert.deepEqual(
    contextLimitOptions(200_000),
    [50_000, 100_000, 150_000, 200_000],
  );
});

test('contextLimitOptions scales cleanly from standard to multi-million windows', () => {
  assert.deepEqual(
    contextLimitOptions(262_144),
    [50_000, 100_000, 150_000, 200_000, 262_144],
  );

  assert.deepEqual(
    contextLimitOptions(400_000),
    [100_000, 200_000, 300_000, 400_000],
  );

  assert.deepEqual(
    contextLimitOptions(524_288),
    [100_000, 200_000, 300_000, 400_000, 524_288],
  );

  assert.deepEqual(
    contextLimitOptions(1_000_000),
    [200_000, 400_000, 600_000, 800_000, 1_000_000],
  );

  assert.deepEqual(
    contextLimitOptions(1_240_000),
    [500_000, 1_000_000, 1_240_000],
  );

  assert.deepEqual(
    contextLimitOptions(1_310_720),
    [500_000, 1_000_000, 1_310_720],
  );

  assert.deepEqual(
    contextLimitOptions(2_000_000),
    [500_000, 1_000_000, 1_500_000, 2_000_000],
  );

  assert.deepEqual(
    contextLimitOptions(4_194_304),
    [1_000_000, 2_000_000, 3_000_000, 4_194_304],
  );

  assert.deepEqual(
    contextLimitOptions(10_000_000),
    [2_000_000, 4_000_000, 6_000_000, 8_000_000, 10_000_000],
  );
});

test('contextLimitOptions skips a trailing step close to the full window and never duplicates formatted labels', () => {
  assert.deepEqual(contextLimitOptions(1_050_000).map(formatTokens), [
    '200K',
    '400K',
    '600K',
    '800K',
    '1.05M',
  ]);

  assert.deepEqual(contextLimitOptions(1_048_576).map(formatTokens), [
    '200K',
    '400K',
    '600K',
    '800K',
    '1.05M',
  ]);

  for (const w of [
    1_000, 1_400, 1_500, 2_000, 4_096, 8_192, 16_384, 32_768, 36_864, 40_960,
    65_536, 100_000, 128_000, 131_072, 163_840, 200_000, 262_144, 400_000,
    524_288, 1_000_000, 1_048_576, 1_050_000, 1_310_720, 2_000_000, 4_194_304,
    10_000_000,
  ]) {
    const opts = contextLimitOptions(w);
    const labels = opts.map(formatTokens);
    assert.equal(
      new Set(labels).size,
      labels.length,
      `duplicate label for ${w}: ${labels.join(', ')}`,
    );

    assert.equal(opts.at(-1), w, `full window missing for ${w}`);
    assert.ok(opts.length <= 6, `too many options for ${w}: ${opts.length}`);
  }
});

test('contextLimitOptions keeps a custom current limit below the model window', () => {
  assert.deepEqual(
    contextLimitOptions(1_050_000, 1_000_000),
    [200_000, 400_000, 600_000, 800_000, 1_000_000, 1_050_000],
  );

  assert.deepEqual(
    contextLimitOptions(1_000_000, 350_000),
    [200_000, 350_000, 400_000, 600_000, 800_000, 1_000_000],
  );

  assert.deepEqual(
    contextLimitOptions(32_768, 12_000),
    [10_000, 12_000, 20_000, 32_768],
  );

  // A custom current limit that rounds to a generated step's label replaces that step rather than duplicating it.
  assert.deepEqual(
    contextLimitOptions(200_000, 100_200),
    [50_000, 100_200, 150_000, 200_000],
  );

  // A saved current limit close to the full window stays selectable, with exact labels to disambiguate.
  const opts = contextLimitOptions(1_050_000, 1_048_576);
  assert.deepEqual(
    opts,
    [200_000, 400_000, 600_000, 800_000, 1_048_576, 1_050_000],
  );

  assert.deepEqual(
    opts.map(n => formatContextOption(n, opts)),
    ['200K', '400K', '600K', '800K', '1,048,576', '1,050,000'],
  );
});

test('bifrostRoute names the upstream provider of a Bifrost model', () => {
  const route = (modelId: string, providerId = 'bifrost') =>
    bifrostRoute({providerId, modelId});

  assert.equal(route('anthropic/claude-opus-5-6'), 'Anthropic');
  assert.equal(route('openrouter/anthropic/claude-opus-5-6'), 'OpenRouter');
  assert.equal(route('vertex/claude-opus-5-6'), 'Vertex');
  assert.equal(route('gemini/gemini-3-pro'), 'Gemini');
  assert.equal(route('acme/some-model'), 'Acme');
  assert.equal(route('claude-opus-5-6'), null);
  assert.equal(route('anthropic/claude-opus-5-6', 'openrouter'), null);
});

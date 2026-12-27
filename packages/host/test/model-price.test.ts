import assert from 'node:assert/strict';
import {mkdtempSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {test} from 'node:test';

import {
  configFromCatalog,
  configFromCustom,
  listProviders,
  meteringMiddleware,
  type ModelConfig,
  setUsageMeter,
  snapshotCatalog,
} from '@n8n-werk/core';
import {simulateReadableStream, streamText, wrapLanguageModel} from 'ai';
import {MockLanguageModelV4} from 'ai/test';

import {livePrice} from '../src/composition/usage.ts';
import {modelPrice} from '../src/model-price.ts';
import {SettingsStore} from '../src/stores/settings-store.ts';
import {UsageLedger} from '../src/usage-ledger.ts';
import {modelPricing, threadPricing} from '../src/views/workspace.ts';
import {testEnv} from './host-env.ts';

const catalog = snapshotCatalog();
// Whichever priced models the bundled snapshot lists, so the test outlives model releases.
const [first, second] = catalog.anthropic!.models.filter(m => m.cost);
const sonnet = configFromCatalog(catalog, 'anthropic', first!.id)!;

const custom = (price?: ModelConfig['price']) =>
  configFromCustom('custom/neon', {
    name: 'Neon',
    modelId: 'neon-1',
    adapter: 'openai-compatible',
    contextWindow: 1_000_000,
    reasoning: [],
    price,
  });

test('a custom model is priced at what the user entered, a catalog one from models.dev', () => {
  assert.deepEqual(modelPrice(catalog, custom({input: 3, output: 15})), {
    input: 3,
    output: 15,
  });

  // Without one it stays unpriced, as before: tokens count, spend doesn't.
  assert.equal(modelPrice(catalog, custom()), null);

  assert.deepEqual(modelPrice(catalog, sonnet), first!.cost);

  // A custom model never borrows a catalog price, even with a catalog model's id.
  assert.equal(modelPrice(catalog, {...custom(), modelId: first!.id}), null);
});

test('a model an endpoint discovered is priced at the rates it listed, a catalog price winning', () => {
  const rates = {input: 2.5, output: 10};
  const discovered: ModelConfig = {
    ...custom(),
    source: 'catalog',
    providerId: 'custom',
    modelId: 'qwen3.8-flash-next',
    price: rates,
  };

  assert.deepEqual(modelPrice(catalog, discovered), rates);
  assert.equal(modelPrice(catalog, {...discovered, price: undefined}), null);

  // A model the catalog lists keeps its catalog price.
  assert.deepEqual(modelPrice(catalog, {...sonnet, price: rates}), first!.cost);
});

test("a hand-edited price that doesn't parse counts as none", () => {
  for (const bad of [
    {input: 'three', output: 15},
    {input: -1, output: 15},
    {input: 3},
    {input: 3, output: 15, extra: 1},
  ])
    assert.equal(
      modelPrice(catalog, {
        ...custom(),
        price: bad as unknown as ModelConfig['price'],
      }),
      null,
    );
});

async function storeWithNeon(price?: {input: number; output: number}) {
  const env = testEnv(mkdtempSync(path.join(tmpdir(), 'loop-price-')));
  const store = await SettingsStore.open(env);
  const credentialId = store.addCredential(
    {
      name: 'Neon',
      providerId: 'custom',
      adapter: 'openai-compatible',
      baseURL: 'https://neon.example/v1',
      apiKey: 'k',
    },
    listProviders(catalog),
  );

  const [id] = store.addModels(
    [
      {
        kind: 'custom',
        name: 'Neon',
        modelId: 'neon-1',
        credentialId,
        contextWindow: 1_000_000,
        reasoning: [],
        ...(price && {price}),
      },
    ],
    catalog,
  );

  return {env, store, id: id!};
}

test("the context page and memory calls see a custom model's price", async () => {
  const {store, id} = await storeWithNeon({input: 2, output: 8});
  const ctx = {
    settings: store,
    catalog,
    store: {thread: () => ({modelId: id})},
  } as unknown as Parameters<typeof threadPricing>[0];

  assert.deepEqual(threadPricing(ctx, 't1'), {
    modelName: 'Neon',
    input: 2,
    output: 8,
  });

  assert.deepEqual(modelPricing(ctx, id), {
    modelName: 'Neon',
    input: 2,
    output: 8,
  });

  // Catalog ids that aren't added are still found, for memory's small models.
  assert.equal(
    modelPricing(ctx, `anthropic/${second!.id}`)?.input,
    second!.cost!.input,
  );

  store.updateModel(id, {price: null});
  assert.equal(threadPricing(ctx, 't1'), null);
});

test('calls on a custom model land in the ledger at its price then, and a price set mid-thread applies from the next call', async t => {
  t.after(() => setUsageMeter(undefined));
  const {env, store, id} = await storeWithNeon();
  const ledger = new UsageLedger(env.dataDir);
  setUsageMeter(ledger.meter(livePrice(() => catalog, store)));

  // The config a running thread holds: taken before any price was set.
  const held = store.model(id)!;

  const call = async () => {
    const model = wrapLanguageModel({
      model: new MockLanguageModelV4({
        doStream: {
          stream: simulateReadableStream({
            chunks: [
              {type: 'text-start', id: '1'},
              {type: 'text-delta', id: '1', delta: 'hi'},
              {type: 'text-end', id: '1'},
              {
                type: 'finish',
                finishReason: {unified: 'stop', raw: 'stop'},
                usage: {
                  inputTokens: {
                    total: 1_000_000,
                    noCache: 1_000_000,
                    cacheRead: 0,
                    cacheWrite: 0,
                  },
                  outputTokens: {total: 100_000, text: 100_000, reasoning: 0},
                },
              },
            ],
          }),
        },
      }),
      middleware: meteringMiddleware(held, {feature: 'agent', threadId: 't1'}),
    });

    await streamText({model, prompt: 'hi'}).consumeStream();
  };

  await call();
  assert.equal((await ledger.spend('t1'))!.unpriced, 1);
  assert.equal((await ledger.spend('t1'))!.cost, 0);

  store.updateModel(id, {price: {input: 2, output: 8}});
  await call();

  const spend = (await ledger.spend('t1'))!;
  assert.equal(spend.calls, 2);
  // The first call stays unpriced: the ledger keeps what each call cost when it ran.
  assert.equal(spend.unpriced, 1);
  // 1M input at $2 plus 100k output at $8.
  assert.equal(spend.cost, 2 + 0.8);
});

test('livePrice reads the refreshed catalog after launch rather than the initial snapshot', async () => {
  const {store} = await storeWithNeon();
  let current: typeof catalog = {};
  const priceOf = livePrice(() => current, store);

  assert.equal(priceOf(sonnet), null);

  current = catalog;
  assert.deepEqual(priceOf(sonnet), first!.cost);
});

test('modelPrice uses fastMode cost from models.dev when fast is enabled', () => {
  const fastEntry = catalog.openai?.models.find(m => m.fastMode?.cost);
  assert.ok(fastEntry, 'snapshot has an OpenAI model with fastMode cost');
  const cfg = configFromCatalog(catalog, 'openai', fastEntry.id)!;
  assert.deepEqual(modelPrice(catalog, {...cfg, fast: false}), fastEntry.cost);
  assert.deepEqual(
    modelPrice(catalog, {...cfg, fast: true}),
    fastEntry.fastMode!.cost,
  );
});

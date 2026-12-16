import assert from 'node:assert/strict';
import {afterEach, test} from 'node:test';

import type {ModelMessage} from 'ai';

import {
  configFromBifrostModel,
  configFromCatalog,
  resolveModel,
  Session,
  snapshotCatalog,
} from '../../src/index.ts';
import {tempSandbox} from '../helpers.ts';

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

async function captureOpenAIRequest(
  resolved: ReturnType<typeof resolveModel>,
  history: ModelMessage[],
) {
  let body: Record<string, unknown> | undefined;
  globalThis.fetch = (async (_url: string, init: RequestInit) => {
    body ??= JSON.parse(String(init.body));

    return new Response(JSON.stringify({error: {message: 'stop here'}}), {
      status: 401,
      headers: {'content-type': 'application/json'},
    });
  }) as typeof fetch;

  const session = new Session({
    model: resolved.model,
    modelHarness: resolved.modelHarness,
    providerOptions: resolved.providerOptions,
    sandbox: tempSandbox().sandbox,
    history,
    memory: false,
    onEvent: () => {},
  });

  await session.handle({type: 'session.message', text: 'continue'});
  assert.ok(body, 'the adapter made no request');

  return body;
}

const historyWithEphemeralIds: ModelMessage[] = [
  {role: 'user', content: 'check the repo'},
  {
    role: 'assistant',
    content: [
      {
        type: 'reasoning',
        text: 'Let me inspect the files first.',
        providerOptions: {
          openai: {
            itemId: 'rs_tmp_123',
            reasoningEncryptedContent: 'enc_abc',
          },
        },
      },
      {
        type: 'text',
        text: 'Checking the repo.',
        providerOptions: {openai: {itemId: 'msg_tmp_ug4rit7b1fb'}},
      },
      {
        type: 'tool-call',
        toolCallId: 'call_1',
        toolName: 'list_files',
        input: {},
        providerOptions: {openai: {itemId: 'fc_tmp_456'}},
      },
    ],
  },
  {
    role: 'tool',
    content: [
      {
        type: 'tool-result',
        toolCallId: 'call_1',
        toolName: 'list_files',
        output: {type: 'text', value: 'README.md'},
      },
    ],
  },
  {
    role: 'assistant',
    content: [
      {
        type: 'text',
        text: 'Found README.md.',
        providerOptions: {openai: {itemId: 'msg_tmp_999'}},
      },
    ],
  },
];

test('openai sends store: false and inlines prior items instead of item_reference', async () => {
  const catalog = snapshotCatalog();
  const config = configFromCatalog(catalog, 'openai', 'gpt-5.5');
  assert.ok(config);
  const resolved = resolveModel(config, {providers: {openai: 'k'}}, {});
  const body = await captureOpenAIRequest(resolved, historyWithEphemeralIds);

  assert.equal(body.store, false);
  assert.ok(
    Array.isArray(body.include) &&
      body.include.includes('reasoning.encrypted_content'),
    `expected reasoning.encrypted_content in include, got ${JSON.stringify(body.include)}`,
  );

  const input = body.input as Array<Record<string, unknown>>;
  assert.ok(Array.isArray(input));
  assert.equal(
    input.some(item => item.type === 'item_reference'),
    false,
    `unexpected item_reference in input: ${JSON.stringify(input)}`,
  );

  // Assistant text and reasoning are sent inline rather than referenced by ephemeral id.
  assert.ok(
    input.some(
      item =>
        item.role === 'assistant' && item.content === 'Checking the repo.',
    ),
  );

  assert.ok(
    input.some(
      item => item.role === 'assistant' && item.content === 'Found README.md.',
    ),
  );

  assert.ok(
    input.some(
      item => item.type === 'reasoning' && item.encrypted_content === 'enc_abc',
    ),
  );
});

test('bifrost-prefixed OpenAI reasoning models also send store: false and request encrypted reasoning', async () => {
  const catalog = snapshotCatalog();
  const config = configFromBifrostModel('openai/gpt-5.5', catalog);
  const resolved = resolveModel(
    config,
    {providers: {bifrost: 'vk'}, baseURL: 'https://bifrost.example.com'},
    {},
  );

  const body = await captureOpenAIRequest(resolved, historyWithEphemeralIds);

  assert.equal(body.store, false);
  assert.ok(
    Array.isArray(body.include) &&
      body.include.includes('reasoning.encrypted_content'),
    `expected reasoning.encrypted_content in include for prefixed Bifrost ID, got ${JSON.stringify(body.include)}`,
  );

  const input = body.input as Array<Record<string, unknown>>;
  assert.equal(
    input.some(item => item.type === 'item_reference'),
    false,
  );
});

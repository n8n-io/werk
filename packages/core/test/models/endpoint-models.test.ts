import assert from 'node:assert/strict';
import {createServer, type IncomingMessage, type Server} from 'node:http';
import type {AddressInfo} from 'node:net';
import {after, before, describe, it} from 'node:test';

import {
  canListEndpointModels,
  configFromEndpointModel,
  discoverBifrostModels,
  discoverEndpointModels,
  EndpointListError,
  isEndpointChatModel,
  snapshotCatalog,
} from '../../src/index.js';

const catalog = snapshotCatalog();
const KEY = 'sk-endpoint-secret-0123456789';

/** A fake OpenAI-compatible server: each path prefix behaves like a different kind of endpoint. */
let server: Server;
let base: string;
const seen: IncomingMessage[] = [];

before(async () => {
  server = createServer((req, res) => {
    seen.push(req);
    const url = req.url ?? '';
    res.setHeader('content-type', 'application/json');

    if (url === '/lists/v1/models' || url === '/open/v1/models') {
      if (
        url.startsWith('/lists') &&
        req.headers.authorization !== `Bearer ${KEY}`
      ) {
        res.statusCode = 401;
        res.end(JSON.stringify({error: {message: `bad key ${KEY}`}}));

        return;
      }

      res.end(
        JSON.stringify({
          object: 'list',
          data: [
            {id: 'gpt-6.3-astra', object: 'model'},
            {id: 'proxy/local-llama', object: 'model'},
            {id: 'text-embedding-3-small', object: 'model'},
            {id: 'mxbai-embed-large', object: 'model'},
            {id: 'gpt-6.3-astra', object: 'model'},
          ],
        }),
      );

      return;
    }

    if (url === '/rejects/v1/models') {
      res.statusCode = 401;
      res.end(JSON.stringify({error: {message: `Invalid key ${KEY}`}}));

      return;
    }

    if (url === '/huge/v1/models') {
      res.end(
        JSON.stringify({
          object: 'list',
          data: [
            {id: 'constructor'},
            {id: '__proto__'},
            {id: 'x'.repeat(100_000)},
            {id: 'a\nb'},
            ...Array.from({length: 3_000}, (_, i) => ({id: `m-${i}`})),
          ],
        }),
      );

      return;
    }

    if (url === '/odd/v1/models') {
      res.end(JSON.stringify({models: ['a']}));

      return;
    }

    res.statusCode = 404;
    res.end(JSON.stringify({error: {message: 'Not found'}}));
  });

  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

after(() => {
  server.close();
});

describe('discoverEndpointModels', () => {
  it('lists the chat models at {baseURL}/models with the key, skipping embeddings and repeats', async () => {
    const models = await discoverEndpointModels(
      `${base}/lists/v1/`,
      KEY,
      catalog,
    );

    assert.deepEqual(models.map(m => m.id).sort(), [
      'gpt-6.3-astra',
      'proxy/local-llama',
    ]);

    const known = models.find(m => m.id === 'gpt-6.3-astra')!;
    assert.equal(known.providerId, 'custom');
    assert.equal(known.lab, 'openai');
    assert.notEqual(known.name, 'gpt-6.3-astra');
    assert.equal(
      models.find(m => m.id === 'proxy/local-llama')!.name,
      'local-llama',
    );
  });

  it('says the endpoint does not list models when /models is 404', async () => {
    await assert.rejects(
      discoverEndpointModels(`${base}/nolist/v1`, KEY, catalog),
      {
        message:
          "This endpoint doesn't list its models. Add a model by its ID.",
        keyRejected: false,
      },
    );
  });

  it('says the key was rejected, without echoing the key', async () => {
    await assert.rejects(
      discoverEndpointModels(`${base}/rejects/v1`, KEY, catalog),
      (err: Error) => {
        assert.equal(err.message, "The endpoint didn't accept this API key.");
        assert.ok(err instanceof EndpointListError && err.keyRejected);
        assert.ok(!err.message.includes(KEY));

        return true;
      },
    );
  });

  it('works against an endpoint that needs no key, sending none when there is none', async () => {
    seen.length = 0;
    const models = await discoverEndpointModels(
      `${base}/open/v1`,
      undefined,
      catalog,
    );

    assert.equal(models.length, 2);
    assert.equal(seen[0]?.headers.authorization, undefined);
  });

  it('caps the list, drops odd ids, and gives no id a lab from the prototype', async () => {
    const models = await discoverEndpointModels(
      `${base}/huge/v1`,
      KEY,
      catalog,
    );

    assert.equal(models.length, 2_000);
    assert.ok(models.every(m => m.id.length <= 200 && !m.id.includes('\n')));
    for (const id of ['constructor', '__proto__']) {
      const model = models.find(m => m.id === id);
      assert.ok(model, id);
      assert.equal(model.lab, undefined);
    }
    structuredClone(models);
  });

  it('rejects a list that is not in the OpenAI format', async () => {
    await assert.rejects(
      discoverEndpointModels(`${base}/odd/v1`, KEY, catalog),
      /isn't in the OpenAI format/,
    );
  });

  it('names an unreachable endpoint without the key', async () => {
    await assert.rejects(
      discoverEndpointModels('http://127.0.0.1:1/v1', KEY, catalog),
      (err: Error) =>
        err.message.startsWith('Could not reach the endpoint') &&
        !err.message.includes(KEY),
    );
  });

  it('keeps a key with a line break out of the error fetch throws for it', async () => {
    const key = `${KEY}\nwrapped`;

    for (const run of [
      () => discoverEndpointModels(`${base}/lists/v1`, key, catalog),
      () => discoverBifrostModels(base, key, catalog),
    ]) {
      await assert.rejects(run(), (err: Error) => {
        assert.match(err.message, /^Could not reach/);
        assert.ok(!err.message.includes(KEY), err.message);

        return true;
      });
    }
  });
});

describe('isEndpointChatModel', () => {
  it('drops embedding, audio, image and video models', () => {
    for (const id of [
      'text-embedding-3-small',
      'mxbai-embed-large',
      'whisper-1',
      'dall-e-3',
      'gpt-image-1',
      'openai/gpt-image-1-mini',
      'gemini-2.5-flash-image',
      'imagen-4.0-generate-001',
      'sora-2',
      'veo-3.0-generate-001',
      'FLUX.1-dev',
      'stable-diffusion-xl',
      'seedance-1-0-pro',
      'wan2.2-t2v-plus',
      'minimax/video-01',
    ])
      assert.ok(!isEndpointChatModel(id), id);
  });

  it('keeps chat models, including ones that read images', () => {
    for (const id of [
      'gpt-6.3-astra',
      'proxy/local-llama',
      'llama-3.2-11b-vision-instruct',
      'qwen2.5-vl-72b',
      'claude-sonnet-4-5',
      'deepseek-v3',
    ])
      assert.ok(isEndpointChatModel(id), id);
  });
});

describe('endpoint model configs', () => {
  it('only lists OpenAI-speaking custom endpoints with a base URL', () => {
    const baseURL = 'https://proxy.example.com/v1';
    assert.ok(
      canListEndpointModels({
        providerId: 'custom',
        adapter: 'openai-compatible',
        baseURL,
      }),
    );

    assert.ok(
      canListEndpointModels({providerId: 'custom', adapter: 'openai', baseURL}),
    );

    assert.ok(
      !canListEndpointModels({
        providerId: 'custom',
        adapter: 'anthropic',
        baseURL,
      }),
    );

    assert.ok(
      !canListEndpointModels({
        providerId: 'bifrost',
        adapter: 'openai-compatible',
        baseURL,
      }),
    );

    assert.ok(
      !canListEndpointModels({providerId: 'custom', adapter: 'openai'}),
    );
  });

  it('builds a config on the endpoint, keyed by its credential', () => {
    const config = configFromEndpointModel(
      'cred-1',
      'openai-compatible',
      'proxy/local-llama',
      catalog,
    );

    assert.equal(config.id, 'custom/cred-1/proxy/local-llama');
    assert.equal(config.modelId, 'proxy/local-llama');
    assert.equal(config.providerId, 'custom');
    assert.equal(config.adapter, 'openai-compatible');
    assert.equal(config.credentialId, 'cred-1');
    assert.equal(config.contextWindow, 128_000);
  });
});

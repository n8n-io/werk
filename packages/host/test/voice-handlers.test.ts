import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import type {AddressInfo} from 'node:net';
import {test} from 'node:test';

import type {AppContext} from '../src/app-context.ts';
import {voiceHandlers} from '../src/handlers/voice-handlers.ts';

function fakeCtx(
  conn: {apiKey: string; baseURL?: string} | null,
  voiceControlEnabled = true,
  extra?: {
    google?: {apiKey: string; baseURL?: string} | null;
    xai?: {apiKey: string; baseURL?: string} | null;
  },
): AppContext {
  return {
    settings: {
      openaiConnection: () => conn,
      googleConnection: () => extra?.google ?? null,
      xaiConnection: () => extra?.xai ?? null,
      featureFlag: (id: string) =>
        id === 'voiceControl' ? voiceControlEnabled : false,
    },
  } as unknown as AppContext;
}

test('voiceRealtimeConnect rejects when voiceControl feature flag is off', async () => {
  const handlers = voiceHandlers(fakeCtx({apiKey: 'sk-test-key'}, false));
  await assert.rejects(
    () => handlers.voiceRealtimeConnect({sdp: 'v=0\r\n'}),
    /Voice control is disabled/,
  );
});

test('voiceRealtimeConnect throws clear error when no OpenAI key is configured', async () => {
  const handlers = voiceHandlers(fakeCtx(null));
  await assert.rejects(
    () => handlers.voiceRealtimeConnect({sdp: 'v=0\r\n'}),
    /No OpenAI API key found/,
  );
});

test('voiceRealtimeConnect exchanges SDP and falls back when primary model is unavailable', async t => {
  const seenModels: string[] = [];
  const server = createServer(async (req, res) => {
    assert.equal(req.url, '/v1/realtime/calls');
    assert.equal(req.headers.authorization, 'Bearer sk-test-key');
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const body = Buffer.concat(chunks).toString('utf8');
    const modelMatch = body.match(/"model":"([^"]+)"/);
    const model = modelMatch?.[1] ?? '';
    seenModels.push(model);

    if (seenModels.length === 1) {
      res.writeHead(404, {'Content-Type': 'application/json'});
      res.end(JSON.stringify({error: {message: 'Model not found'}}));

      return;
    }

    res.writeHead(201, {'Content-Type': 'application/sdp'});
    res.end('v=0\r\no=answer\r\n');
  });

  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const {port} = server.address() as AddressInfo;

  const handlers = voiceHandlers(
    fakeCtx({apiKey: 'sk-test-key', baseURL: `http://127.0.0.1:${port}/v1`}),
  );

  const result = await handlers.voiceRealtimeConnect({
    sdp: 'v=0\r\no=offer\r\n',
    outputModalities: ['text'],
  });

  assert.equal(seenModels.length, 2);
  assert.equal(seenModels[0], 'gpt-realtime-2.1');
  assert.equal(seenModels[1], 'gpt-realtime');
  assert.equal(result.model, 'gpt-realtime');
  assert.equal(result.sdp, 'v=0\r\no=answer\r\n');
});

test('voiceRealtimeSession mints ephemeral token for Gemini Live without exposing API key', async t => {
  const server = createServer((req, res) => {
    assert.equal(req.url, '/v1alpha/auth_tokens');
    assert.equal(req.headers['x-goog-api-key'], 'AIza-test-key');
    res.writeHead(200, {'Content-Type': 'application/json'});
    res.end(JSON.stringify({name: 'auth_tokens/ephemeral-gemini-tok'}));
  });

  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const {port} = server.address() as AddressInfo;

  const handlers = voiceHandlers(
    fakeCtx(null, true, {
      google: {
        apiKey: 'AIza-test-key',
        baseURL: `http://127.0.0.1:${port}/v1beta`,
      },
    }),
  );

  const res = await handlers.voiceRealtimeSession({
    provider: 'google',
    model: 'gemini-live-1',
  });

  assert.equal(res.provider, 'google');
  assert.equal(res.model, 'gemini-live-1');
  assert.equal(
    res.wsUrl,
    `ws://127.0.0.1:${port}/ws/google.ai.generativelanguage.v1alpha.GenerativeService.BidiGenerateContentConstrained?access_token=auth_tokens%2Fephemeral-gemini-tok`,
  );

  assert.equal(res.wsUrl.includes('AIza-test-key'), false);
});

test('voiceRealtimeSession throws clear error when Google or xAI key is missing', async () => {
  const handlers = voiceHandlers(fakeCtx(null, true));
  await assert.rejects(
    () => handlers.voiceRealtimeSession({provider: 'google'}),
    /No Google API key found/,
  );

  await assert.rejects(
    () => handlers.voiceRealtimeSession({provider: 'xai'}),
    /No xAI API key found/,
  );
});

test('voiceRealtimeSession mints ephemeral secret for xAI Grok Voice', async t => {
  const server = createServer((req, res) => {
    assert.equal(req.url, '/v1/realtime/client_secrets');
    assert.equal(req.headers.authorization, 'Bearer xai-test-key');
    res.writeHead(200, {'Content-Type': 'application/json'});
    res.end(JSON.stringify({value: 'ephemeral-secret-123'}));
  });

  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const {port} = server.address() as AddressInfo;

  const handlers = voiceHandlers(
    fakeCtx(null, true, {
      xai: {
        apiKey: 'xai-test-key',
        baseURL: 'http://127.0.0.1:' + port + '/v1',
      },
    }),
  );

  const res = await handlers.voiceRealtimeSession({
    provider: 'xai',
    model: 'grok-voice-2.0',
  });

  assert.equal(res.provider, 'xai');
  assert.equal(res.model, 'grok-voice-2.0');
  assert.equal(
    res.wsUrl,
    `ws://127.0.0.1:${port}/v1/realtime?model=grok-voice-2.0`,
  );

  assert.deepEqual(res.protocols, ['xai-client-secret.ephemeral-secret-123']);
});

test('voiceHandlers aborts stalled upstream requests when timeout expires', async t => {
  const sockets = new Set<import('node:net').Socket>();
  const server = createServer(() => {
    // Intentionally never respond so the fetch timeout triggers.
  });

  server.on('connection', socket => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
  });

  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => {
    for (const s of sockets) s.destroy();
    server.close();
  });

  const {port} = server.address() as AddressInfo;
  const handlers = voiceHandlers(
    fakeCtx(
      {apiKey: 'sk-test-key', baseURL: `http://127.0.0.1:${port}/v1`},
      true,
      {
        google: {
          apiKey: 'AIza-test-key',
          baseURL: `http://127.0.0.1:${port}/v1beta`,
        },
        xai: {
          apiKey: 'xai-test-key',
          baseURL: `http://127.0.0.1:${port}/v1`,
        },
      },
    ),
    {fetchTimeoutMs: 50},
  );

  await assert.rejects(
    () =>
      handlers.voiceRealtimeConnect({
        sdp: 'v=0\r\n',
        model: 'gpt-realtime-2.1',
      }),
    (err: unknown) => err instanceof Error && err.name === 'TimeoutError',
  );

  await assert.rejects(
    () => handlers.voiceRealtimeSession({provider: 'google'}),
    (err: unknown) => err instanceof Error && err.name === 'TimeoutError',
  );

  await assert.rejects(
    () => handlers.voiceRealtimeSession({provider: 'xai'}),
    (err: unknown) => err instanceof Error && err.name === 'TimeoutError',
  );
});

test('voice work needs the feature flag and a model', async () => {
  const work = {
    surface: 'werk' as const,
    outcome: 'use vim keys',
    screen: '',
    history: [],
    places: [],
    threadId: null,
    careful: false,
  };

  await assert.rejects(
    () => voiceHandlers(fakeCtx(null, false)).voiceWorkPlan(work),
    /Voice control is disabled/,
  );

  const ctx = fakeCtx(null);
  Object.assign(ctx.settings, {
    smallModel: undefined,
    modelFor: () => undefined,
  });

  Object.assign(ctx, {store: {thread: () => undefined}});

  await assert.rejects(
    () => voiceHandlers(ctx).voiceWorkPlan(work),
    /There is no model to use/,
  );
});

test('voiceRealtimeSession gives the page a short-lived secret and the names to listen for', async t => {
  const bodies: Record<string, any>[] = [];
  const server = createServer(async (req, res) => {
    assert.equal(req.url, '/v1/realtime/client_secrets');
    assert.equal(req.headers.authorization, 'Bearer sk-test-key');
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    bodies.push(JSON.parse(Buffer.concat(chunks).toString('utf8')));

    if (bodies.length === 1) {
      res.writeHead(404, {'Content-Type': 'application/json'});
      res.end(JSON.stringify({error: {message: 'Model not found'}}));

      return;
    }

    res.writeHead(200, {'Content-Type': 'application/json'});
    res.end(JSON.stringify({value: 'ek_test'}));
  });

  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const {port} = server.address() as AddressInfo;

  const handlers = voiceHandlers(
    fakeCtx({apiKey: 'sk-test-key', baseURL: `http://127.0.0.1:${port}/v1`}),
  );

  const session = await handlers.voiceRealtimeSession({
    provider: 'openai',
    vocabulary: ['Nod', 'home-base'],
    languages: ['en'],
    detectTurns: false,
  });

  const [first, second] = bodies.map(b => b.session.audio.input);
  assert.deepEqual(first.transcription.keywords, ['Nod', 'home-base']);
  assert.equal(first.turn_detection, null);
  assert.match(second.transcription.prompt, /Nod, home-base/);
  assert.equal(session.model, 'gpt-4o-transcribe');
  assert.deepEqual(session.protocols, [
    'realtime',
    'openai-insecure-api-key.ek_test',
  ]);

  assert.ok(!JSON.stringify(session).includes('sk-test-key'));
});

test('voiceThink and voiceSpeak need the feature flag and an OpenAI key', async () => {
  const think = {
    model: 'gpt-6-sol',
    instructions: '',
    messages: [{role: 'user' as const, text: 'hi'}],
    tools: [],
    threadId: null,
  };

  const off = voiceHandlers(fakeCtx({apiKey: 'sk-test-key'}, false));
  await assert.rejects(
    () => off.voiceThink(think),
    /Voice control is disabled/,
  );

  await assert.rejects(() => off.voiceSpeak({text: 'hi'}), /is disabled/);

  const noKey = voiceHandlers(fakeCtx(null));
  await assert.rejects(() => noKey.voiceThink(think), /No OpenAI API key/);
  await assert.rejects(
    () => noKey.voiceSpeak({text: 'hi'}),
    /No OpenAI API key/,
  );
});

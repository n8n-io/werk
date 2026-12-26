import assert from 'node:assert/strict';
import {createServer, type Server} from 'node:http';
import {afterEach, describe, it} from 'node:test';

import {
  baseURLProblem,
  detectLocalProviders,
  discoverOpenAICompatibleModels,
  isKeylessOpenAICompatible,
  isLocalBaseURL,
  isLocalProvider,
  listProviders,
  normalizeLocalBaseURL,
} from '../src/index.js';

function startServer(
  handler: (req: {method?: string; url?: string; body: string}) => {
    status?: number;
    json?: unknown;
  },
): Promise<{server: Server; url: string}> {
  return new Promise((resolve, reject) => {
    const server = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', c => chunks.push(c));
      req.on('end', () => {
        const out = handler({
          method: req.method,
          url: req.url,
          body: Buffer.concat(chunks).toString('utf8'),
        });

        res.statusCode = out.status ?? 200;
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify(out.json ?? {}));
      });
    });

    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();

      if (!addr || typeof addr === 'string') {
        reject(new Error('No address'));

        return;
      }

      resolve({server, url: `http://127.0.0.1:${addr.port}`});
    });
  });
}

const servers: Server[] = [];

afterEach(async () => {
  while (servers.length) {
    const s = servers.pop()!;
    await new Promise<void>(r => s.close(() => r()));
  }
});

describe('local-providers helpers', () => {
  it('identifies local and private LAN/Tailscale URLs accurately', () => {
    assert.equal(isLocalBaseURL('http://localhost:11434/v1'), true);
    assert.equal(isLocalBaseURL('http://127.0.0.1:1234/v1'), true);
    assert.equal(isLocalBaseURL('http://[::1]:8000/v1'), true);
    assert.equal(isLocalBaseURL('http://192.168.1.42:11434/v1'), true);
    assert.equal(isLocalBaseURL('http://10.0.0.5:8000/v1'), true);
    assert.equal(isLocalBaseURL('http://172.16.4.2:11434/v1'), true);
    assert.equal(isLocalBaseURL('http://172.31.255.1:11434/v1'), true);
    assert.equal(isLocalBaseURL('http://100.64.12.3:11434/v1'), true);
    assert.equal(isLocalBaseURL('http://mac-studio.local:11434/v1'), true);
    assert.equal(isLocalBaseURL('http://[fd12:3456::1]:11434/v1'), true);

    assert.equal(isLocalBaseURL('https://api.openai.com/v1'), false);
    assert.equal(isLocalBaseURL('http://172.32.0.1:11434/v1'), false);
    assert.equal(isLocalBaseURL('http://100.128.0.1:11434/v1'), false);
    assert.equal(isLocalBaseURL('http://8.8.8.8:8000/v1'), false);
    assert.equal(isLocalBaseURL('not-a-url'), false);
  });

  it('normalizes local provider base URLs by appending /v1 when omitted', () => {
    assert.equal(
      normalizeLocalBaseURL('ollama', 'http://localhost:11434'),
      'http://localhost:11434/v1',
    );

    assert.equal(
      normalizeLocalBaseURL('ollama', 'http://localhost:11434/'),
      'http://localhost:11434/v1',
    );

    assert.equal(
      normalizeLocalBaseURL('ollama', 'http://localhost:11434/v1/'),
      'http://localhost:11434/v1',
    );

    assert.equal(
      normalizeLocalBaseURL('lmstudio', 'http://192.168.1.5:1234'),
      'http://192.168.1.5:1234/v1',
    );

    assert.equal(
      normalizeLocalBaseURL('ollama', 'http://localhost:8000/custom/v1'),
      'http://localhost:8000/custom/v1',
    );
  });

  it('allows http:// for local and private hosts in baseURLProblem, but rejects public http://', () => {
    assert.equal(baseURLProblem('http://localhost:11434/v1'), null);
    assert.equal(baseURLProblem('http://192.168.1.10:11434/v1'), null);
    assert.equal(baseURLProblem('http://100.70.1.2:1234/v1'), null);
    assert.equal(baseURLProblem('http://mac-studio.local:11434/v1'), null);
    assert.equal(baseURLProblem('https://api.example.com/v1'), null);
    assert.match(baseURLProblem('http://api.example.com/v1') ?? '', /https:/);
  });

  it('recognizes Ollama and LM Studio as built-in keyless local providers', () => {
    assert.equal(isLocalProvider('ollama'), true);
    assert.equal(isLocalProvider('lmstudio'), true);
    assert.equal(isLocalProvider('openai'), false);
    assert.equal(
      isKeylessOpenAICompatible('ollama', 'openai-compatible'),
      true,
    );

    assert.equal(
      isKeylessOpenAICompatible('lmstudio', 'openai-compatible'),
      true,
    );

    assert.equal(
      isKeylessOpenAICompatible('custom', 'openai-compatible'),
      true,
    );

    assert.equal(
      isKeylessOpenAICompatible('openrouter', 'openai-compatible'),
      false,
    );

    const providers = listProviders({});
    const ollama = providers.find(p => p.id === 'ollama');
    const lmstudio = providers.find(p => p.id === 'lmstudio');
    assert.equal(ollama?.baseURL, 'http://localhost:11434/v1');
    assert.equal(lmstudio?.baseURL, 'http://localhost:1234/v1');
  });
});

describe('local provider discovery & capability detection', () => {
  it('discovers Ollama models via /api/tags + /api/show with capabilities and context window', async () => {
    const {server, url} = await startServer(({url: reqUrl, body}) => {
      if (reqUrl === '/api/tags') {
        return {
          json: {
            models: [
              {
                name: 'qwen3:8b',
                details: {family: 'qwen3', parameter_size: '8.2B'},
              },
              {
                name: 'llama3.2:1b',
                details: {family: 'llama', parameter_size: '1.2B'},
              },
              {
                name: 'nomic-embed-text:latest',
                details: {family: 'nomic-bert'},
              },
            ],
          },
        };
      }

      if (reqUrl === '/api/show') {
        const parsed = JSON.parse(body || '{}') as {
          model?: string;
          name?: string;
        };

        const modelName = parsed.model ?? parsed.name;

        if (modelName === 'qwen3:8b') {
          return {
            json: {
              capabilities: ['completion', 'tools', 'vision', 'thinking'],
              model_info: {'qwen3.context_length': 131072},
            },
          };
        }

        if (modelName === 'llama3.2:1b') {
          return {
            json: {
              capabilities: ['completion'],
              model_info: {'llama.context_length': 65536},
            },
          };
        }

        return {
          json: {
            capabilities: ['embedding'],
            model_info: {'nomic-bert.context_length': 8192},
          },
        };
      }

      return {status: 404, json: {error: 'not found'}};
    });

    servers.push(server);

    const models = await discoverOpenAICompatibleModels(
      `${url}/v1`,
      undefined,
      'ollama',
      {},
    );

    assert.ok(models);
    assert.deepEqual(
      models.map(m => m.id),
      ['llama3.2:1b', 'qwen3:8b'],
    );

    const qwen = models.find(m => m.id === 'qwen3:8b')!;
    assert.equal(qwen.contextWindow, 131072);
    assert.deepEqual(qwen.capabilities, {
      tools: true,
      vision: true,
      pdf: false,
      reasoning: true,
      structuredOutput: true,
      streaming: true,
    });

    // Toggle-only reasoning is not sent by the openai-compatible harness, so no dead toggle control is exposed.
    assert.equal(qwen.reasoning, null);

    const llama = models.find(m => m.id === 'llama3.2:1b')!;
    assert.equal(llama.contextWindow, 65536);
    assert.equal(llama.capabilities?.tools, false);
    assert.equal(llama.capabilities?.vision, false);
    assert.equal(llama.reasoning, null);
  });

  it('discovers LM Studio models via /api/v0/models with VLM vision and tool_use capabilities', async () => {
    const {server, url} = await startServer(({url: reqUrl}) => {
      if (reqUrl === '/api/v0/models') {
        return {
          json: {
            data: [
              {
                id: 'qwen/qwen2.5-vl-7b',
                type: 'vlm',
                max_context_length: 65536,
                capabilities: ['tool_use'],
              },
              {
                id: 'text-embedding-nomic',
                type: 'embeddings',
                max_context_length: 8192,
              },
            ],
          },
        };
      }

      return {status: 404, json: {error: 'not found'}};
    });

    servers.push(server);

    const models = await discoverOpenAICompatibleModels(
      `${url}/v1`,
      undefined,
      'lmstudio',
      {},
    );

    assert.ok(models);
    assert.equal(models.length, 1);
    assert.equal(models[0]?.id, 'qwen/qwen2.5-vl-7b');
    assert.equal(models[0]?.contextWindow, 65536);
    assert.deepEqual(models[0]?.capabilities, {
      tools: true,
      vision: true,
      pdf: false,
      reasoning: false,
      structuredOutput: true,
      streaming: true,
    });
  });

  it('discovers generic vLLM / OpenAI-compatible models with max_model_len and reasoning inference', async () => {
    const {server, url} = await startServer(({url: reqUrl}) => {
      if (reqUrl === '/v1/models') {
        return {
          json: {
            data: [
              {
                id: 'deepseek-r1-distill-qwen-32b',
                max_model_len: 40960,
              },
            ],
          },
        };
      }

      return {status: 404, json: {error: 'not found'}};
    });

    servers.push(server);

    const models = await discoverOpenAICompatibleModels(
      `${url}/v1`,
      undefined,
      'custom',
      {},
    );

    assert.ok(models);
    assert.equal(models.length, 1);
    assert.equal(models[0]?.contextWindow, 40960);
    assert.equal(models[0]?.capabilities?.reasoning, true);
    assert.equal(models[0]?.reasoning, null);
  });

  it('does not fall back to /v1/models when Ollama has only embedding models', async () => {
    const {server, url} = await startServer(({url: reqUrl}) => {
      if (reqUrl === '/api/tags') {
        return {
          json: {
            models: [
              {
                name: 'nomic-embed-text:latest',
                details: {family: 'nomic-bert'},
              },
            ],
          },
        };
      }

      if (reqUrl === '/api/show') {
        return {
          json: {
            capabilities: ['embedding'],
            model_info: {'nomic-bert.context_length': 8192},
          },
        };
      }

      if (reqUrl === '/v1/models') {
        return {
          json: {data: [{id: 'nomic-embed-text:latest'}]},
        };
      }

      return {status: 404, json: {error: 'not found'}};
    });

    servers.push(server);

    const models = await discoverOpenAICompatibleModels(
      `${url}/v1`,
      undefined,
      'ollama',
      {},
    );

    assert.deepEqual(models, []);
  });

  it('falls back to /v1/models when native discovery returns HTTP 200 without a valid model list', async () => {
    const {server, url} = await startServer(({url: reqUrl}) => {
      if (reqUrl === '/api/v0/models' || reqUrl === '/api/tags') {
        return {json: {error: 'not supported'}};
      }

      if (reqUrl === '/v1/models') {
        return {json: {data: [{id: 'qwen2.5-7b-instruct'}]}};
      }

      return {status: 404, json: {error: 'not found'}};
    });

    servers.push(server);

    const lms = await discoverOpenAICompatibleModels(
      `${url}/v1`,
      undefined,
      'lmstudio',
      {},
    );

    const ollama = await discoverOpenAICompatibleModels(
      `${url}/v1`,
      undefined,
      'ollama',
      {},
    );

    assert.deepEqual(
      lms?.map(m => m.id),
      ['qwen2.5-7b-instruct'],
    );

    assert.deepEqual(
      ollama?.map(m => m.id),
      ['qwen2.5-7b-instruct'],
    );
  });

  it('detectLocalProviders reports running vs stopped servers accurately', async () => {
    const mockFetch = (async (input: string | URL) => {
      const url = String(input);

      if (url.endsWith(':11434/api/tags')) {
        return new Response(
          JSON.stringify({models: [{name: 'qwen3:8b'}, {name: 'gemma3:12b'}]}),
          {status: 200, headers: {'content-type': 'application/json'}},
        );
      }

      if (url.endsWith(':11434/api/show')) {
        return new Response(
          JSON.stringify({capabilities: ['completion', 'tools']}),
          {status: 200, headers: {'content-type': 'application/json'}},
        );
      }

      throw new Error('ECONNREFUSED');
    }) as typeof fetch;

    const found = await detectLocalProviders(
      {},
      {
        fetch: mockFetch,
        timeoutMs: 1000,
      },
    );

    const ollama = found.find(s => s.providerId === 'ollama');
    const lmstudio = found.find(s => s.providerId === 'lmstudio');
    assert.equal(ollama?.running, true);
    assert.equal(ollama?.modelCount, 2);
    assert.equal(lmstudio?.running, false);
    assert.equal(lmstudio?.modelCount, 0);
  });
});

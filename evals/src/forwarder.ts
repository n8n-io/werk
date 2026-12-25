import {randomBytes} from 'node:crypto';
import {createServer, type IncomingMessage, type Server} from 'node:http';
import {Readable} from 'node:stream';

/** One request the forwarder handled, for the attempt's record. */
export interface ForwardedCall {
  /** When the request came in, ms since the epoch. */
  startedAt: number;
  method: string;
  path: string;
  model: string | null;
  status: number;
  /** Until the provider's response headers arrived. */
  headersMs: number | null;
  /** Until the first byte of the body arrived: the wait before anything streams. */
  firstByteMs: number | null;
  /** Until the response finished: the whole time Loop waited on this call. */
  ms: number;
}

export interface ForwarderOptions {
  /** Bifrost's root URL, e.g. https://bifrost.n8n.cloud. */
  upstream: string;
  /** The Bifrost virtual key. Never leaves the host. */
  key: string;
  /** Bifrost routes requests may name (`anthropic/claude-sonnet-5-5`…). */
  models: string[];
  host?: string;
  port?: number;
  upstreamFetch?: typeof fetch;
}

export interface Forwarder {
  port: number;
  /** Refuses every later request for `model`, e.g. once its share of the budget is spent. */
  stopModel(model: string, reason: string): void;
  /** A fresh token for one attempt; calls made with it are recorded under that attempt. */
  register(attempt: string, token?: string): string;
  /** Revokes the attempt's token and returns its calls. */
  release(attempt: string): ForwardedCall[];
  close(): Promise<void>;
}

// Headers Loop's providers can carry the key in. The token is swapped for the real key in whichever came in.
const KEY_HEADERS = ['x-bf-vk', 'x-api-key', 'authorization'] as const;
const DROP_REQUEST = new Set([
  'host',
  'connection',
  'content-length',
  'accept-encoding',
  'keep-alive',
  'transfer-encoding',
]);

const DROP_RESPONSE = new Set([
  'content-encoding',
  'content-length',
  'transfer-encoding',
  'connection',
  'keep-alive',
]);

function presented(req: IncomingMessage): string | undefined {
  for (const name of KEY_HEADERS) {
    const value = req.headers[name];
    if (typeof value === 'string' && value)
      return value.replace(/^Bearer\s+/i, '');
  }

  return undefined;
}

async function readBody(req: IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);

  return Buffer.concat(chunks);
}

/** The route a request names. Gemini puts it in the path; the others in the body's `model`. */
export function requestedModel(path: string, body: Buffer): string | null {
  const inPath = /\/models\/(.+?):(?:stream)?[gG]enerateContent/.exec(
    path,
  )?.[1];

  if (inPath) return decodeURIComponent(inPath);
  if (body.length === 0) return null;

  try {
    const model = (JSON.parse(body.toString('utf8')) as {model?: unknown})
      .model;

    return typeof model === 'string' ? model : null;
  } catch {
    return null;
  }
}

/**
 * Forwards Loop's model calls from the eval containers to Bifrost. Containers never see the virtual key, only a
 * token that is worthless outside this run, and can reach only the models under test.
 */
export async function startForwarder(
  opts: ForwarderOptions,
): Promise<Forwarder> {
  const doFetch = opts.upstreamFetch ?? fetch;
  const upstream = opts.upstream.replace(/\/+$/, '');
  const allowed = new Set(opts.models);
  const stopped = new Map<string, string>();
  const tokens = new Map<string, string>();
  const calls = new Map<string, ForwardedCall[]>();

  const server: Server = createServer(async (req, res) => {
    const started = Date.now();
    const path = req.url ?? '/';
    let model: string | null = null;
    const attempt = tokens.get(presented(req) ?? '');
    let headersMs: number | null = null;
    let firstByteMs: number | null = null;
    const record = (status: number) =>
      attempt &&
      calls.get(attempt)?.push({
        startedAt: started,
        method: req.method ?? '',
        path,
        model,
        status,
        headersMs,
        firstByteMs,
        ms: Date.now() - started,
      });

    const reply = (status: number, error: string) => {
      res.writeHead(status, {'content-type': 'application/json'});
      res.end(JSON.stringify({error: {message: error}}));
      record(status);
    };

    try {
      if (!attempt) return reply(401, 'Unknown eval token.');
      const body = await readBody(req);
      model = requestedModel(path, body);
      const listing =
        req.method === 'GET' && /\/models\/?$/.test(path.split('?')[0]!);

      if (!listing) {
        if (req.method !== 'POST')
          return reply(405, 'Only model calls are forwarded.');
        if (!model || !allowed.has(model))
          return reply(403, `Model "${model}" isn't under test in this run.`);
        if (stopped.has(model)) return reply(429, stopped.get(model)!);
      }

      const headers = new Headers();

      for (const [name, value] of Object.entries(req.headers)) {
        if (value === undefined || DROP_REQUEST.has(name)) continue;
        headers.set(name, Array.isArray(value) ? value.join(', ') : value);
      }

      for (const name of KEY_HEADERS)
        if (headers.has(name))
          headers.set(
            name,
            name === 'authorization' ? `Bearer ${opts.key}` : opts.key,
          );
      headers.set('x-bf-vk', opts.key);

      const response = await doFetch(upstream + path, {
        method: req.method,
        headers,
        ...(req.method === 'POST' && {body}),
        redirect: 'error',
      });

      headersMs = Date.now() - started;

      const out: Record<string, string> = {};
      response.headers.forEach((value, name) => {
        if (!DROP_RESPONSE.has(name)) out[name] = value;
      });

      res.writeHead(response.status, out);

      if (response.body)
        for await (const chunk of Readable.fromWeb(
          response.body as Parameters<typeof Readable.fromWeb>[0],
        )) {
          if (res.destroyed) break;
          firstByteMs ??= Date.now() - started;
          res.write(chunk);
        }

      res.end();
      record(response.status);
    } catch (error) {
      if (!res.headersSent)
        reply(502, error instanceof Error ? error.message : String(error));
      else res.destroy();
    }
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(opts.port ?? 0, opts.host ?? '127.0.0.1', () => resolve());
  });

  const address = server.address();
  if (!address || typeof address === 'string')
    throw new Error('The forwarder has no port.');

  return {
    port: address.port,
    stopModel: (model, reason) => {
      stopped.set(model, reason);
    },
    register: (attempt, token = randomBytes(24).toString('hex')) => {
      tokens.set(token, attempt);
      calls.set(attempt, []);

      return token;
    },
    release: attempt => {
      for (const [token, a] of tokens) if (a === attempt) tokens.delete(token);
      const done = calls.get(attempt) ?? [];
      calls.delete(attempt);

      return done;
    },
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.closeAllConnections();
        server.close(err => (err ? reject(err) : resolve()));
      }),
  };
}

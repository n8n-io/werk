import {
  createHash,
  createPublicKey,
  type JsonWebKey,
  randomBytes,
  randomUUID,
  verify as verifySignature,
} from 'node:crypto';
import {createServer} from 'node:http';
import type {AddressInfo} from 'node:net';

import {z} from 'zod';

const ISSUER = 'https://auth.openai.com';
const RESOURCE = 'https://api.openai.com/v1';
const REGISTRATION_CLIENT_ID = 'dynamic_agent_client';
const PLAN_SCOPE = 'chatgpt.tokens.use.direct';

const randomToken = () => randomBytes(32).toString('base64url');
const emailSchema = z
  .string()
  .trim()
  .max(320)
  .email()
  .optional()
  .catch(undefined);

export const chatGptOAuthSchema = z.object({
  type: z.literal('chatgpt_oauth'),
  access: z.string().min(1).max(32000),
  refresh: z.string().min(1).max(32000),
  expires: z.number().positive().finite(),
  accountId: z.string().min(1).max(1000),
  clientId: z.string().min(1).max(1000),
  idToken: z.string().min(1).max(32000),
  email: emailSchema,
});

export type ChatGptOAuth = z.infer<typeof chatGptOAuthSchema>;

export function parseChatGptOAuth(value: unknown): ChatGptOAuth {
  const parsed = chatGptOAuthSchema.safeParse(value);

  if (!parsed.success) {
    throw new Error(
      'Reconnect your ChatGPT subscription in Settings → Models.',
    );
  }

  return parsed.data;
}

const tokenSchema = z.object({
  access_token: z.string().min(1).max(32000),
  refresh_token: z.string().min(1).max(32000),
  id_token: z.string().min(1).max(32000).optional(),
  expires_in: z.number().positive().max(31536000),
  scope: z.string().max(2000),
});

class TokenRejected extends Error {
  constructor(
    readonly statusCode: number,
    readonly code?: string,
  ) {
    super('The ChatGPT token request was rejected.');
  }
}

interface JwkEntry extends JsonWebKey {
  kid?: string;
  alg?: string;
  kty?: string;
  use?: string;
}

let cachedJwks: {keys: JwkEntry[]; fetchedAt: number} | undefined;

async function fetchJwks(force = false): Promise<JwkEntry[]> {
  if (
    !force &&
    cachedJwks &&
    Date.now() - cachedJwks.fetchedAt < 10 * 60 * 1000
  ) {
    return cachedJwks.keys;
  }

  const response = await fetch(`${ISSUER}/.well-known/jwks.json`, {
    signal: AbortSignal.timeout(15_000),
    redirect: 'error',
  });

  if (!response.ok) {
    throw new Error('Could not fetch OpenAI signing keys.');
  }

  const body = (await response.json()) as {keys?: unknown};

  if (!Array.isArray(body.keys)) {
    throw new Error('Invalid OpenAI JWKS response.');
  }

  cachedJwks = {keys: body.keys as JwkEntry[], fetchedAt: Date.now()};

  return cachedJwks.keys;
}

function decodeBase64UrlJson(segment: string): Record<string, unknown> {
  return JSON.parse(
    Buffer.from(segment, 'base64url').toString('utf8'),
  ) as Record<string, unknown>;
}

async function verifyIdToken(
  idToken: string,
  expectedAudience: string,
  expectedNonce: string,
): Promise<{sub: string; email?: string}> {
  const parts = idToken.split('.');
  if (parts.length !== 3) throw new Error('Invalid ID token.');
  const [headerB64, payloadB64, signatureB64] = parts as [
    string,
    string,
    string,
  ];

  const header = decodeBase64UrlJson(headerB64);
  if (header.alg !== 'RS256') throw new Error('Invalid ID token algorithm.');

  const kid = typeof header.kid === 'string' ? header.kid : undefined;
  let jwks = await fetchJwks(false);
  let jwk = jwks.find(k => (!kid || k.kid === kid) && k.kty === 'RSA');

  if (!jwk) {
    jwks = await fetchJwks(true);
    jwk = jwks.find(k => (!kid || k.kid === kid) && k.kty === 'RSA');
  }

  if (!jwk) throw new Error('Unknown ID token signing key.');

  const publicKey = createPublicKey({key: jwk, format: 'jwk'});
  const verified = verifySignature(
    'RSA-SHA256',
    Buffer.from(`${headerB64}.${payloadB64}`),
    publicKey,
    Buffer.from(signatureB64, 'base64url'),
  );

  if (!verified) throw new Error('Invalid ID token signature.');

  const payload = decodeBase64UrlJson(payloadB64);
  if (payload.iss !== ISSUER) throw new Error('Invalid ID token issuer.');

  const aud = payload.aud;
  const audienceMatches =
    aud === expectedAudience ||
    (Array.isArray(aud) && aud.includes(expectedAudience));

  if (!audienceMatches) throw new Error('Invalid ID token audience.');

  const now = Math.floor(Date.now() / 1000);

  if (typeof payload.exp !== 'number' || payload.exp + 60 < now) {
    throw new Error('Expired ID token.');
  }

  if (
    payload.nonce !== expectedNonce ||
    typeof payload.sub !== 'string' ||
    !payload.sub
  ) {
    throw new Error('Invalid ID token.');
  }

  return {
    sub: payload.sub,
    email: emailSchema.parse(payload.email),
  };
}

async function exchangeTokens(
  body: Record<string, string>,
  signal: AbortSignal,
) {
  const response = await fetch(`${ISSUER}/api/accounts/oauth/token`, {
    method: 'POST',
    headers: {
      Accept: 'application/json',
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: new URLSearchParams({...body, resource: RESOURCE}),
    redirect: 'error',
    signal,
  });

  if (!response.ok) {
    const code = z
      .object({error: z.string().regex(/^[a-z_]{1,64}$/)})
      .safeParse(await response.json().catch(() => undefined)).data?.error;

    throw new TokenRejected(response.status, code);
  }

  const token = tokenSchema.parse(await response.json());

  if (!token.scope.split(/\s+/).includes(PLAN_SCOPE)) {
    throw new Error('Allow n8n Loop to use your ChatGPT plan, then try again.');
  }

  return token;
}

function callbackHtml(ok: boolean): {
  headers: Record<string, string>;
  html: string;
} {
  const title = ok ? 'Connected to ChatGPT' : 'ChatGPT sign-in failed';
  const detail = ok
    ? 'You can close this tab and return to n8n Loop.'
    : 'Close this tab and try again from n8n Loop.';

  return {
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
      'Content-Security-Policy':
        "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'",
    },
    html: `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>${title} — n8n Loop</title>
<style>
  body { margin: 0; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; background: #0f1115; color: #f3f4f6; display: grid; place-items: center; min-height: 100vh; }
  .card { max-width: 400px; padding: 28px 32px; border-radius: 12px; background: #181b21; border: 1px solid #2a2f3a; text-align: center; }
  h1 { margin: 0 0 8px; font-size: 18px; font-weight: 600; }
  p { margin: 0; font-size: 14px; color: #9ca3af; line-height: 1.5; }
</style>
</head>
<body>
  <div class="card">
    <h1>${title}</h1>
    <p>${detail}</p>
  </div>
</body>
</html>`,
  };
}

function normalizeHostUuid(hostId?: string): string {
  const stripped = hostId?.replace(/^host_/, '') ?? '';

  if (
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
      stripped,
    )
  ) {
    return stripped;
  }

  return randomUUID();
}

export async function chatgptSignIn(input: {
  signal: AbortSignal;
  hostId?: string;
  previous?: ChatGptOAuth;
  openUrl: (url: string) => Promise<void>;
}): Promise<ChatGptOAuth> {
  const controller = new AbortController();
  const signal = AbortSignal.any([input.signal, controller.signal]);
  if (signal.aborted) throw new Error('ChatGPT sign-in was canceled.');

  const saved = input.previous;
  const state = randomToken();
  const nonce = randomToken();
  const verifier = randomToken();
  let settled = false;
  let claimed = false;

  let grant!: (value: {code: string; clientId: string}) => void;
  let refuse!: (error: Error) => void;
  const granted = new Promise<{code: string; clientId: string}>(
    (resolve, reject) => {
      grant = resolve;
      refuse = reject;
    },
  );

  granted.catch(() => {});

  const onAbort = () => refuse(new Error('ChatGPT sign-in was canceled.'));
  signal.addEventListener('abort', onAbort, {once: true});

  const expected = new URL('http://127.0.0.1:1455/auth/callback');

  const complete = (callback: URL) => {
    if (settled || claimed || signal.aborted) {
      throw new Error(
        'This sign-in request has expired. Start a new connection.',
      );
    }

    if (
      callback.origin !== expected.origin ||
      callback.pathname !== expected.pathname ||
      callback.username ||
      callback.password ||
      callback.hash ||
      callback.searchParams.getAll('state').length !== 1 ||
      callback.searchParams.get('state') !== state
    ) {
      throw new Error('This sign-in callback is invalid or was declined.');
    }

    if (callback.searchParams.has('error')) {
      if (
        callback.searchParams.getAll('error').length !== 1 ||
        !callback.searchParams.get('error') ||
        callback.searchParams.has('code')
      ) {
        throw new Error('This sign-in callback is invalid.');
      }

      const declined = new Error('ChatGPT sign-in was canceled.');
      claimed = true;
      refuse(declined);
      throw declined;
    }

    const codes = callback.searchParams.getAll('code');
    const issued = callback.searchParams.getAll('client_id');
    const clientId = saved
      ? issued.length === 0 ||
        (issued.length === 1 && issued[0] === saved.clientId)
        ? saved.clientId
        : undefined
      : issued.length === 1 && issued[0] && issued[0] !== REGISTRATION_CLIENT_ID
        ? issued[0]
        : undefined;

    if (codes.length !== 1 || !codes[0] || !clientId) {
      throw new Error('This sign-in callback is invalid.');
    }

    claimed = true;
    grant({code: codes[0], clientId});
  };

  const exchangeRef: {current?: Promise<ChatGptOAuth>} = {};
  const server = createServer((req, res) => {
    const send = (status: number) => {
      const page = callbackHtml(status === 200);
      res.writeHead(status, {...page.headers, Connection: 'close'});
      res.end(page.html);
    };

    try {
      const callback = new URL(req.url ?? '/', expected);

      if (req.method !== 'GET' || callback.pathname !== expected.pathname) {
        send(404);

        return;
      }

      complete(callback);
      void exchangeRef.current?.then(
        () => send(200),
        () => send(400),
      );
    } catch {
      send(400);
    }
  });

  let closing: Promise<void> | undefined;
  const close = () =>
    (closing ??= new Promise<void>(resolve => {
      const timeout = setTimeout(() => server.closeAllConnections(), 1000);
      timeout.unref();
      server.close(() => {
        clearTimeout(timeout);
        resolve();
      });

      server.closeIdleConnections();
    }));

  const listen = (port: number) =>
    new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(port, expected.hostname, () => {
        server.off('error', reject);
        resolve();
      });
    });

  try {
    await listen(Number(expected.port)).catch(() => listen(0));
    server.on('error', () => controller.abort());
    if (signal.aborted) throw new Error('ChatGPT sign-in was canceled.');
  } catch (error) {
    signal.removeEventListener('abort', onAbort);
    await close();

    if (error instanceof Error && error.message.includes('canceled')) {
      throw error;
    }

    throw new Error('ChatGPT sign-in couldn’t start. Try again.');
  }

  expected.port = String((server.address() as AddressInfo).port);
  const url = new URL(`${ISSUER}/api/accounts/authorize`);
  url.search = new URLSearchParams({
    client_id: saved?.clientId ?? REGISTRATION_CLIENT_ID,
    ...(saved
      ? {
          id_token_hint: saved.idToken,
          ...(saved.email ? {login_hint: saved.email} : {}),
        }
      : {agent_name_hint: 'n8n Loop'}),
    ext_agent_host_id: `urn:uuid:${normalizeHostUuid(input.hostId)}`,
    response_type: 'code',
    redirect_uri: expected.href,
    scope: `openid profile email offline_access resource.invoke ${PLAN_SCOPE}`,
    resource: RESOURCE,
    state,
    nonce,
    code_challenge: createHash('sha256').update(verifier).digest('base64url'),
    code_challenge_method: 'S256',
  }).toString();

  const exchange = (async (): Promise<ChatGptOAuth> => {
    try {
      const {code, clientId} = await granted;
      const token = await exchangeTokens(
        {
          grant_type: 'authorization_code',
          client_id: clientId,
          code,
          code_verifier: verifier,
          redirect_uri: expected.href,
        },
        signal,
      );

      if (!token.id_token) throw new Error('Missing ID token.');
      const verified = await verifyIdToken(token.id_token, clientId, nonce);

      if (saved && verified.sub !== saved.accountId) {
        throw new Error(
          'That’s a different ChatGPT account. Add it as a new connection instead.',
        );
      }

      return {
        type: 'chatgpt_oauth',
        access: token.access_token,
        refresh: token.refresh_token,
        expires: Date.now() + token.expires_in * 1000,
        accountId: verified.sub,
        clientId,
        idToken: token.id_token,
        ...(verified.email ? {email: verified.email} : {}),
      };
    } catch (error) {
      if (signal.aborted) {
        throw new Error('ChatGPT sign-in was canceled.');
      }

      if (error instanceof TokenRejected && error.code === 'invalid_grant') {
        throw new Error(
          'OpenAI didn’t approve this connection. Use a ChatGPT Plus or Pro plan, or add an API key.',
        );
      }

      if (error instanceof Error) throw error;
      throw new Error('ChatGPT sign-in didn’t finish. Try again.');
    }
  })();

  exchangeRef.current = exchange;
  exchange.catch(() => {});

  try {
    await input.openUrl(url.href);
  } catch (error) {
    controller.abort();
    settled = true;
    signal.removeEventListener('abort', onAbort);
    await close();
    throw new Error(
      `Could not open browser for ChatGPT sign-in: ${error instanceof Error ? error.message : String(error)}`,
    );
  }

  try {
    return await exchange;
  } finally {
    settled = true;
    signal.removeEventListener('abort', onAbort);
    await close();
  }
}

export async function chatgptRefresh(
  current: ChatGptOAuth,
): Promise<ChatGptOAuth> {
  try {
    const token = await exchangeTokens(
      {
        grant_type: 'refresh_token',
        client_id: current.clientId,
        refresh_token: current.refresh,
      },
      AbortSignal.timeout(15_000),
    );

    return {
      ...current,
      access: token.access_token,
      refresh: token.refresh_token,
      expires: Date.now() + token.expires_in * 1000,
    };
  } catch (error) {
    if (
      error instanceof TokenRejected &&
      [400, 401, 403].includes(error.statusCode)
    ) {
      throw new Error(
        'Reconnect your ChatGPT subscription in Settings → Models.',
      );
    }

    if (error instanceof Error) throw error;
    throw new Error('ChatGPT is temporarily unavailable. Try again.');
  }
}

/** Collects an OpenAI Responses SSE stream into the final `response` JSON object for non-streaming (`generateText`) callers. */
async function collectResponsesSseToJson(
  response: Response,
): Promise<Response> {
  if (!response.body) return response;
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let pending = '';
  let completed: unknown;

  const processLine = (line: string) => {
    if (!line.startsWith('data:')) return;
    const raw = line.slice(5).trim();
    if (!raw || raw === '[DONE]') return;

    try {
      const event = JSON.parse(raw) as {type?: string; response?: unknown};

      if (
        (event.type === 'response.completed' ||
          event.type === 'response.incomplete' ||
          event.type === 'response.failed') &&
        event.response
      ) {
        completed = event.response;
      }
    } catch {}
  };

  for (;;) {
    const {value, done} = await reader.read();
    if (done) break;
    pending += decoder.decode(value, {stream: true});
    let index: number;

    while ((index = pending.indexOf('\n')) >= 0) {
      processLine(pending.slice(0, index));
      pending = pending.slice(index + 1);
    }
  }

  pending += decoder.decode();
  if (pending) processLine(pending);

  if (!completed) {
    return new Response(
      JSON.stringify({
        error: {message: 'ChatGPT stream ended without a completed response.'},
      }),
      {status: 502, headers: {'content-type': 'application/json'}},
    );
  }

  return new Response(JSON.stringify(completed), {
    status: 200,
    headers: {'content-type': 'application/json'},
  });
}

export function createChatGptFetch(options: {
  getAccessToken: (forceRefresh?: boolean) => Promise<string>;
  extraBody?: Record<string, unknown>;
  baseFetch?: typeof fetch;
}): typeof fetch {
  const baseFetch = options.baseFetch ?? fetch;

  return async (input, init) => {
    let wantsStream = true;
    let body = init?.body;

    if (typeof body === 'string') {
      try {
        const parsed = JSON.parse(body) as Record<string, unknown>;
        wantsStream = parsed.stream === true;
        delete parsed.max_output_tokens;
        delete parsed.temperature;
        delete parsed.prompt_cache_retention;
        delete parsed.prompt_cache_options;
        parsed.store = false;
        parsed.stream = true;

        if (parsed.reasoning) {
          const existing = Array.isArray(parsed.include)
            ? parsed.include.filter((x): x is string => typeof x === 'string')
            : [];

          if (!existing.includes('reasoning.encrypted_content')) {
            parsed.include = [...existing, 'reasoning.encrypted_content'];
          }
        }

        body = JSON.stringify(
          options.extraBody ? {...options.extraBody, ...parsed} : parsed,
        );
      } catch {
        // Non-JSON body; forward unchanged.
      }
    }

    const send = async (token: string) => {
      const headers = new Headers(init?.headers);
      headers.set('Authorization', `Bearer ${token}`);

      return baseFetch(input, {...init, headers, body});
    };

    const token = await options.getAccessToken(false);
    let response = await send(token);

    if (response.status === 401) {
      try {
        const refreshed = await options.getAccessToken(true);

        if (refreshed && refreshed !== token) {
          response = await send(refreshed);
        }
      } catch {
        // Return the original 401 response if refresh fails.
      }
    }

    if (
      !wantsStream &&
      response.ok &&
      response.headers.get('content-type')?.includes('text/event-stream')
    ) {
      return collectResponsesSseToJson(response);
    }

    return response;
  };
}

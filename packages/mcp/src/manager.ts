import {
  type OAuthClientProvider,
  UnauthorizedError,
} from '@modelcontextprotocol/sdk/client/auth.js';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {SSEClientTransport} from '@modelcontextprotocol/sdk/client/sse.js';
import {StdioClientTransport} from '@modelcontextprotocol/sdk/client/stdio.js';
import {
  StreamableHTTPClientTransport,
  StreamableHTTPError,
} from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type {Transport} from '@modelcontextprotocol/sdk/shared/transport.js';
import type {
  CallToolResult,
  Tool as McpToolInfo,
} from '@modelcontextprotocol/sdk/types.js';
import {
  decideMcp,
  fail,
  ok,
  type RemoteSkillContext,
  type Tool,
  type ToolImage,
  type ToolResult,
  type Tools,
} from '@n8n-loop/core';
import {
  APP_TOOLS,
  type McpServerConfig,
  type McpServerState,
} from '@n8n-loop/protocol';
import {type JSONSchema7, jsonSchema} from 'ai';

import {
  OAuthProvider,
  singleFlightRefreshFetch,
  tokenProxyFetch,
} from './oauth.ts';
import {
  checkToolResponse,
  TemporaryToolError,
  withReadRetries,
} from './read-retry.ts';
import {
  listAllSkills,
  type McpSkillEntry,
  SKILLS_EXTENSION_ID,
  supportsSkillsExtension,
} from './skills.ts';

const CONNECT_TIMEOUT_MS = 60_000;
const CALL_TIMEOUT_MS = 10 * 60_000;
const STDERR_TAIL = 2_000;

type AskApprovalFn = NonNullable<Parameters<Tool['run']>[1]['askApproval']>;

/** What a server is started with once `${NAME}` values are filled in. */
export interface Launch {
  config: McpServerConfig;
  /** Where a stdio server runs. */
  cwd: string;
}

export interface Connection {
  readonly server: string;
  /** Run-scoped connections have a fixed grant snapshot, never desktop permissions. */
  readonly runAccess?: {
    grants: ReadonlyMap<string, 'read' | 'write'>;
    timeoutMs: number;
    /** Single-use write approvals scoped to this server and run. */
    writes: WeakSet<object>;
    scrub: (text: string) => string;
  };
  /** Identifies the launch, so a changed config gets a new connection. */
  readonly hash: string;
  state: Extract<
    McpServerState,
    'starting' | 'connected' | 'needs-auth' | 'error'
  >;
  error?: string;
  tools: McpToolInfo[];
  /** True when the server declared both `resources` and `io.modelcontextprotocol/skills`. */
  skillsExtension: boolean;
  /** Skills discovered from `skills/list` when `skillsExtension` is true. */
  skills: McpSkillEntry[];
  /** Cache TTL in ms reported by `skills/list`, when given. */
  skillsTtlMs?: number;
  /** Timestamp (ms) when `skills` was last fetched from `skills/list`. */
  skillsFetchedAt?: number;
  /** How to use the server's tools, as the server described it when it connected. */
  instructions?: string;
  /** What the server is, from its own description or title. */
  description?: string;
  /** Settles once the connection is up or has failed. */
  readonly ready: Promise<void>;
  client?: Client;
  /** Turns the connection to `needs-auth` when a call is turned away for lack of a sign-in. */
  lostSignIn?: () => void;
  /** Re-initializes a Streamable HTTP session after the server reports the old one expired (HTTP 404). */
  reconnect?: (staleClient: Client) => Promise<Client | undefined>;
  /** In-flight session re-initialization, so callers arriving mid-reconnect can wait for it. */
  reconnecting?: Promise<Client | undefined>;
  /** Asks the user to sign in (coalesced per server + thread scope) and resolves with the fresh client once connected. */
  signIn?: (
    askApproval: AskApprovalFn,
    signal: AbortSignal,
    scope?: string,
  ) => Promise<{client?: Client; note?: string}>;
  /** Latest live connection for this server key, after a sign-in replaces `conn`. */
  current?: () => Connection | undefined;
}

/** Live MCP connections by key. Hosts decide the keys, so global servers can be shared by every project. */
export class McpManager {
  private readonly connections = new Map<string, Connection>();
  /** In-flight sign-in prompts by key, so parallel calls or subagents wait on one card. */
  private readonly signIns = new Map<
    string,
    Promise<{client?: Client; note?: string; aborted?: boolean}>
  >();

  constructor(private readonly onChange: () => void = () => {}) {}

  get(key: string): Connection | undefined {
    return this.connections.get(key);
  }

  keys(): string[] {
    return [...this.connections.keys()];
  }

  /** The connection for `key`, started if there is none or its launch changed. */
  connect(
    key: string,
    server: string,
    launch: Launch,
    launchHash: string,
    authProvider?: OAuthClientProvider,
  ): Connection {
    const existing = this.connections.get(key);
    if (existing?.hash === launchHash) return existing;
    if (existing) void this.close(key);

    let resolveReady!: () => void;
    const conn: Connection = {
      server,
      hash: launchHash,
      state: 'starting',
      tools: [],
      skillsExtension: false,
      skills: [],
      ready: new Promise(resolve => {
        resolveReady = resolve;
      }),
      current: () => this.connections.get(key),
    };

    const hasToken = Object.keys(launch.config.headers ?? {}).some(
      h => h.toLowerCase() === 'authorization',
    );

    // A server that lists its tools to anyone and only refuses the calls (Google's) wants a sign-in after all.
    if (launch.config.url && !hasToken) {
      conn.lostSignIn = () => {
        if (this.connections.get(key) !== conn) return;
        conn.state = 'needs-auth';
        void conn.client?.close().catch(() => {});
        conn.client = undefined;
        this.onChange();
      };

      conn.signIn = async (askApproval, signal, scope) => {
        const signInKey = `${scope ?? ''}\0${key}`;

        while (!signal.aborted) {
          const latest = this.connections.get(key);

          // Another call or the user already signed in and replaced `conn`.
          if (latest && latest.state === 'connected' && latest.client) {
            return {client: latest.client};
          }

          let pending = this.signIns.get(signInKey);
          const isLeader = !pending;

          if (!pending) {
            pending = (async () => {
              let decision: {approved: boolean; note?: string};

              try {
                decision = await askApproval({
                  decision: 'ask',
                  action: {
                    kind: 'app',
                    proposal: {
                      domain: 'mcp',
                      request: {type: 'mcp.signIn', name: conn.server},
                    },
                  },
                });
              } catch {
                return signal.aborted ? {aborted: true} : {note: 'Cancelled'};
              }

              if (!decision.approved) {
                return signal.aborted ? {aborted: true} : {note: decision.note};
              }

              const next = this.connections.get(key);
              if (!next) return {};
              await next.ready;

              return next.state === 'connected' && next.client
                ? {client: next.client}
                : {};
            })().finally(() => {
              if (this.signIns.get(signInKey) === pending)
                this.signIns.delete(signInKey);
            });

            this.signIns.set(signInKey, pending);
          }

          const raced = await raceSignal(pending, signal);
          if (!raced.done) return {note: 'Cancelled'};
          if (raced.value.aborted && !isLeader) continue;

          return {client: raced.value.client, note: raced.value.note};
        }

        return {note: 'Cancelled'};
      };
    }

    if (launch.config.url) {
      conn.reconnect = async staleClient => {
        if (this.connections.get(key) !== conn) return undefined;

        // Another parallel call already replaced the stale client.
        if (
          conn.state === 'connected' &&
          conn.client &&
          conn.client !== staleClient
        ) {
          return conn.client;
        }

        conn.reconnecting ??= (async () => {
          staleClient.onclose = undefined;
          if (conn.client === staleClient) conn.client = undefined;
          await staleClient.close().catch(() => {});
          if (this.connections.get(key) !== conn) return undefined;
          await this.start(key, conn, launch, authProvider);

          return conn.state === 'connected' ? conn.client : undefined;
        })().finally(() => {
          conn.reconnecting = undefined;
        });

        return conn.reconnecting;
      };
    }

    this.connections.set(key, conn);
    this.onChange();
    void this.start(key, conn, launch, authProvider).finally(resolveReady);

    return conn;
  }

  async close(key: string): Promise<void> {
    const conn = this.connections.get(key);
    if (!conn) return;
    this.connections.delete(key);
    this.onChange();
    await conn.client?.close().catch(() => {});
  }

  async closeAll(): Promise<void> {
    await Promise.all(this.keys().map(key => this.close(key)));
  }

  private async start(
    key: string,
    conn: Connection,
    {config, cwd}: Launch,
    authProvider?: OAuthClientProvider,
  ): Promise<void> {
    const current = () => this.connections.get(key) === conn;
    let stderr = '';

    try {
      let client: Client;

      if (config.command) {
        const transport = new StdioClientTransport({
          command: config.command,
          args: config.args,
          env: config.env,
          cwd,
          stderr: 'pipe',
        });

        transport.stderr?.on('data', (chunk: Buffer) => {
          stderr = (stderr + chunk.toString()).slice(-STDERR_TAIL);
        });

        client = await connectClient(transport);
      } else {
        const url = new URL(config.url!);
        const proxy =
          authProvider instanceof OAuthProvider
            ? authProvider.tokenProxy
            : undefined;

        const proxied = tokenProxyFetch(proxy, briefRefusals);
        const opts = {
          requestInit: {headers: config.headers},
          authProvider,
          fetch:
            authProvider instanceof OAuthProvider
              ? singleFlightRefreshFetch(authProvider, proxied)
              : proxied,
        };

        try {
          client = await connectClient(
            new StreamableHTTPClientTransport(url, opts),
          );
        } catch (err) {
          if (isUnauthorized(err)) throw err;

          // Servers from before the streamable HTTP transport only speak SSE.
          try {
            client = await connectClient(new SSEClientTransport(url, opts));
          } catch {
            throw err;
          }
        }
      }

      if (!current()) {
        await client.close().catch(() => {});

        return;
      }

      conn.client = client;
      conn.tools = await listAllTools(client);
      conn.skillsExtension = supportsSkillsExtension(client);

      if (conn.skillsExtension) {
        try {
          const listed = await listAllSkills(client);
          conn.skills = listed.skills;
          conn.skillsTtlMs = listed.ttlMs;
          conn.skillsFetchedAt = Date.now();
        } catch {
          conn.skills = [];
        }
      } else {
        conn.skills = [];
      }

      conn.instructions = client.getInstructions()?.trim() || undefined;
      const info = client.getServerVersion();
      conn.description =
        info?.description?.trim() || info?.title?.trim() || undefined;

      conn.state = 'connected';

      client.onclose = () => {
        if (!current() || conn.state !== 'connected') return;
        conn.state = 'error';
        conn.error = withStderr('The server stopped.', stderr);
        this.onChange();
      };
    } catch (err) {
      if (!current()) return;
      const hasToken = Object.keys(config.headers ?? {}).some(
        h => h.toLowerCase() === 'authorization',
      );

      if (isUnauthorized(err) && !hasToken) {
        // A server that wants a sign-in; with a token header set, the token is what's wrong.
        conn.state = 'needs-auth';
      } else {
        conn.state = 'error';
        conn.error = withStderr(describeError(err), stderr);
      }

      await conn.client?.close().catch(() => {});
      conn.client = undefined;
    }

    if (current()) this.onChange();
  }
}

async function connectClient(transport: Transport): Promise<Client> {
  const client = new Client(
    {name: 'rokura', version: '0.1.0'},
    {capabilities: {extensions: {[SKILLS_EXTENSION_ID]: {}}}},
  );

  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new Error("The server didn't respond within a minute.")),
      CONNECT_TIMEOUT_MS,
    );
  });

  try {
    await Promise.race([client.connect(transport), timeout]);

    return client;
  } catch (err) {
    await client.close().catch(() => {});
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

async function listAllTools(client: Client): Promise<McpToolInfo[]> {
  if (!client.getServerCapabilities()?.tools) return [];
  const all: McpToolInfo[] = [];
  let cursor: string | undefined;

  do {
    const page = await client.listTools(cursor ? {cursor} : undefined);
    all.push(...page.tools);
    cursor = page.nextCursor;
  } while (cursor);

  return all;
}

const REFUSAL_BODY_MAX = 300;

/**
 * Fetches, and swaps the body of a refused request (HTTP 400 and up) for a short account of why: the SDK puts the body in
 * its error as it is, and Google's servers send their whole tool list along with a refusal, which drowns the status.
 */
function isOAuthErrorBody(body: string): boolean {
  try {
    const parsed = JSON.parse(body) as {error?: unknown} | null;

    return typeof parsed?.error === 'string' && parsed.error.length > 0;
  } catch {
    return false;
  }
}

const briefRefusals: typeof fetch = async (input, init) => {
  const res = await fetch(input, init);
  if (res.status < 400) return res;
  const text = await res.text().catch(() => '');

  // Preserve RFC 6749 OAuth error JSON (e.g. {"error":"invalid_grant"}) so the SDK's
  // parseErrorResponse can classify it and invalidate dead tokens.
  if (isOAuthErrorBody(text)) {
    const headers = new Headers(res.headers);
    headers.delete('content-encoding');
    headers.delete('content-length');

    return new Response(text, {
      status: res.status,
      statusText: res.statusText,
      headers,
    });
  }

  const message = describeRefusal(res, text);
  checkToolResponse(res, init?.body, message);

  return new Response(message, {
    status: res.status,
    statusText: res.statusText,
    headers: res.headers,
  });
};

/** `HTTP 403 Forbidden: <the reason>`, from the WWW-Authenticate header, a JSON error, or the start of the body. */
export function describeRefusal(
  res: Pick<Response, 'status' | 'statusText' | 'headers'>,
  body: string,
): string {
  const head = `HTTP ${res.status}${res.statusText ? ` ${res.statusText}` : ''}`;
  const challenge = res.headers.get('www-authenticate') ?? '';
  const fromHeader =
    /error_description="([^"]*)"/.exec(challenge)?.[1] ??
    /error="([^"]*)"/.exec(challenge)?.[1];

  const reason = fromHeader ?? jsonReason(body) ?? body.trim();

  return reason ? `${head}: ${reason.slice(0, REFUSAL_BODY_MAX)}` : head;
}

function jsonReason(body: string): string | undefined {
  let parsed: unknown;

  try {
    parsed = JSON.parse(body);
  } catch {
    return undefined;
  }

  const obj = parsed as {
    error?: {message?: unknown} | string;
    result?: unknown;
  } | null;

  if (typeof obj?.error === 'string') return obj.error;
  if (typeof obj?.error?.message === 'string') return obj.error.message;
  // Google's way: a refusal carrying an ordinary answer, with no reason in it.
  if (obj?.result !== undefined)
    return 'the server refused the request without saying why';

  return undefined;
}

const isUnauthorized = (err: unknown) =>
  err instanceof UnauthorizedError ||
  (err as {code?: unknown} | null)?.code === 401;

const isSessionExpired = (err: unknown) =>
  err instanceof StreamableHTTPError && err.code === 404;

const IMAGE_MEDIA_TYPES = new Set([
  'image/png',
  'image/jpeg',
  'image/gif',
  'image/webp',
]);

function normalizeImageMediaType(mimeType: string): string | undefined {
  const base = mimeType.split(';', 1)[0]?.trim().toLowerCase();
  const normalized = base === 'image/jpg' ? 'image/jpeg' : base;

  return normalized && IMAGE_MEDIA_TYPES.has(normalized)
    ? normalized
    : undefined;
}

function needsSignInMessage(
  server: string,
  subagent?: boolean,
  turnedAway = false,
): string {
  if (subagent) {
    return turnedAway
      ? `The ${server} MCP server turned the call away: its sign-in expired. Subagents can't trigger sign-in; stop and report this to the parent thread so it can ask the user to sign in.`
      : `The ${server} MCP server needs a sign-in. Subagents can't trigger sign-in; stop and report this to the parent thread so it can ask the user to sign in.`;
  }

  return turnedAway
    ? `The ${server} MCP server turned the call away: it needs a sign-in. Call ${APP_TOOLS.mcp} (in the loop namespace) with action "sign_in" and name "${server}" to give the user a Sign in card here, then retry once it connects.`
    : `The ${server} MCP server needs a sign-in. Call ${APP_TOOLS.mcp} (in the loop namespace) with action "sign_in" and name "${server}" to give the user a Sign in card here, then retry once it connects.`;
}

function describeError(err: unknown): string {
  const message = err instanceof Error ? err.message : String(err);
  if ((err as NodeJS.ErrnoException)?.code === 'ENOENT')
    return `Command not found. ${message}`;
  if (/connection closed/i.test(message))
    return "The command exited without starting an MCP server. Check it's the server itself, not an installer or setup wizard.";
  if (isUnauthorized(err) || /\b401\b|unauthorized/i.test(message))
    return `${message}. The server didn't accept the credentials: check the Authorization header's token.`;

  return message;
}

function withStderr(message: string, stderr: string): string {
  const tail = stderr.trim();

  return tail ? `${message}\n${tail}` : message;
}

/** A run never follows desktop configuration changes. */
function activeConnection(conn: Connection) {
  return conn.runAccess ? conn : (conn.current?.() ?? conn);
}

/** The connection's tools, by their names on the server. */
export function connectionTools(conn: Connection): Tools {
  const out: Tools = conn.runAccess ? Object.create(null) : {};
  if (conn.state !== 'connected') return out;

  for (const info of conn.tools) {
    if (conn.runAccess && !conn.runAccess.grants.has(info.name)) continue;
    out[info.name] ??= mcpTool(conn, info);
  }

  return out;
}

function mcpTool(conn: Connection, info: McpToolInfo): Tool {
  const schema = {...info.inputSchema, type: 'object'} as JSONSchema7;
  const access = conn.runAccess;
  const readOnly = access
    ? access.grants.get(info.name) === 'read'
    : info.annotations?.readOnlyHint === true;

  const description =
    info.description ||
    info.title ||
    `${info.name} from the ${conn.server} MCP server.`;

  return {
    spec: {
      description: readOnly ? `${description}\n(Read-only.)` : description,
      inputSchema: jsonSchema(schema),
      jsonSchema: schema,
      parse: input =>
        input && typeof input === 'object' && !Array.isArray(input)
          ? {ok: true, input}
          : {ok: false, error: 'Expected an object.'},
    },
    policy: {
      readOnly,
      ...(access && {concurrent: readOnly}),
      async approval(input, {policy, parentPolicy}) {
        const action = {
          kind: 'mcp' as const,
          server: conn.server,
          tool: info.name,
          input,
        };

        if (access) {
          if (!readOnly && parentPolicy)
            return {
              decision: 'deny',
              readOnly,
              action,
              refusal: 'Subagents cannot call run-scoped MCP write tools.',
            };
          const allowed = readOnly || policy === 'yolo';
          if (allowed && !readOnly) access.writes.add(action);

          return {decision: allowed ? 'allow' : 'deny', readOnly, action};
        }

        return {
          decision: decideMcp(policy, readOnly, parentPolicy),
          readOnly,
          action,
        };
      },
    },
    run(input, ctx) {
      const args = input as Record<string, unknown>;
      if (access) return callRunTool(conn, info.name, args, ctx);

      return callTool(
        conn,
        info.name,
        args,
        ctx.signal,
        ctx.callId,
        ctx.subagent,
        ctx.askApproval,
        ctx.approvalScope,
        ctx.steered,
      );
    },
  };
}

/**
 * Runs an MCP client request on `conn` with the same session-reconnect and OAuth sign-in
 * recovery used by `callTool`, returning `{ok: true, value}` or `{ok: false, error}`.
 */
export async function runWithConnectionClient<T>(
  conn: Connection,
  ctx: RemoteSkillContext,
  fn: (client: Client) => Promise<T>,
): Promise<{ok: true; value: T} | {ok: false; error: string}> {
  const active = activeConnection(conn);
  if (active.runAccess)
    return {ok: false, error: 'Remote MCP skills are disabled for runs.'};
  let client = active.client;
  if (!client && active.reconnecting) client = await active.reconnecting;

  const signInError = (turnedAway: boolean, note?: string): string => {
    if (ctx.askApproval && active.signIn) {
      const reason = note ? ` (${note})` : '';

      return `The ${active.server} MCP server needs a sign-in, and sign-in wasn't completed${reason}.`;
    }

    return needsSignInMessage(active.server, ctx.subagent, turnedAway);
  };

  if (active.state === 'needs-auth') {
    if (!active.signIn || !ctx.askApproval) {
      return {ok: false, error: signInError(false)};
    }

    const signedIn = await active.signIn(
      ctx.askApproval,
      ctx.signal,
      ctx.approvalScope,
    );

    if (!signedIn.client) {
      return {ok: false, error: signInError(false, signedIn.note)};
    }

    client = signedIn.client;
  } else if (active.state !== 'connected' || !client) {
    return {
      ok: false,
      error: `The ${active.server} MCP server isn't connected.`,
    };
  }

  const signInAndRetry = async (
    turnedAway: boolean,
  ): Promise<{ok: true; value: T} | {ok: false; error: string}> => {
    if (!active.signIn || !ctx.askApproval) {
      return {ok: false, error: signInError(turnedAway)};
    }

    const signedIn = await active.signIn(
      ctx.askApproval,
      ctx.signal,
      ctx.approvalScope,
    );

    if (!signedIn.client) {
      return {ok: false, error: signInError(turnedAway, signedIn.note)};
    }

    try {
      return {ok: true, value: await fn(signedIn.client)};
    } catch (retryErr) {
      if (isUnauthorized(retryErr)) {
        (conn.current?.() ?? active).lostSignIn?.();

        return {ok: false, error: signInError(true)};
      }

      return {ok: false, error: describeError(retryErr)};
    }
  };

  try {
    return {ok: true, value: await fn(client)};
  } catch (err) {
    if (ctx.signal.aborted) {
      return {ok: false, error: describeError(err)};
    }

    if ((active.state as Connection['state']) === 'needs-auth') {
      return signInAndRetry(true);
    }

    if (
      (isSessionExpired(err) || active.client !== client) &&
      active.reconnect
    ) {
      const fresh = await active.reconnect(client);

      if (!fresh) {
        if ((active.state as Connection['state']) === 'needs-auth') {
          return signInAndRetry(true);
        }

        return {ok: false, error: describeError(err)};
      }

      try {
        return {ok: true, value: await fn(fresh)};
      } catch (retryErr) {
        if (isUnauthorized(retryErr) && active.lostSignIn) {
          active.lostSignIn();

          return signInAndRetry(true);
        }

        return {ok: false, error: describeError(retryErr)};
      }
    }

    if (isUnauthorized(err) && active.lostSignIn) {
      active.lostSignIn();

      return signInAndRetry(true);
    }

    return {ok: false, error: describeError(err)};
  }
}

/**
 * Calls one of the connection's tools and returns the formatted result.
 * Oversized outputs are spilled to disk at the model boundary (`ToolRunner`) rather than inside the tool,
 * so programmatic callers such as `run_script` receive the full uncorrupted payload.
 */
export async function callTool(
  conn: Connection,
  tool: string,
  input: Record<string, unknown>,
  signal: AbortSignal,
  _callId?: string,
  subagent?: boolean,
  askApproval?: AskApprovalFn,
  approvalScope?: string,
  steered?: () => boolean,
): Promise<ToolResult> {
  const active = activeConnection(conn);
  if (active.runAccess)
    return fail('Use the authorized session tool for this run.');

  let client = active.client;
  if (!client && active.reconnecting) client = await active.reconnecting;

  const signInFail = (turnedAway: boolean, note?: string): ToolResult => {
    if (askApproval && active.signIn) {
      const reason = note ? ` (${note})` : '';

      return fail(
        `The ${active.server} MCP server needs a sign-in, and sign-in wasn't completed${reason}.`,
      );
    }

    return fail(needsSignInMessage(active.server, subagent, turnedAway));
  };

  if (active.state === 'needs-auth') {
    if (!active.signIn || !askApproval) return signInFail(false);
    const signedIn = await active.signIn(askApproval, signal, approvalScope);
    if (!signedIn.client) return signInFail(false, signedIn.note);
    client = signedIn.client;
  } else if (active.state !== 'connected' || !client) {
    return fail(`The ${active.server} MCP server isn't connected.`);
  }

  const label = `${active.server} › ${tool}`;
  const invoke = (c: Client) =>
    c.callTool({name: tool, arguments: input}, undefined, {
      signal,
      timeout: CALL_TIMEOUT_MS,
      resetTimeoutOnProgress: true,
    }) as Promise<CallToolResult>;

  type CallOutcome =
    | {ok: true; result: CallToolResult}
    | {ok: false; failed: ToolResult};

  const signInAndRetry = async (turnedAway: boolean): Promise<CallOutcome> => {
    if (!active.signIn || !askApproval)
      return {ok: false, failed: signInFail(turnedAway)};

    const signedIn = await active.signIn(askApproval, signal, approvalScope);
    if (!signedIn.client)
      return {ok: false, failed: signInFail(turnedAway, signedIn.note)};

    try {
      return {ok: true, result: await invoke(signedIn.client)};
    } catch (retryErr) {
      if (!isUnauthorized(retryErr)) throw retryErr;
      (conn.current?.() ?? active).lostSignIn?.();

      return {ok: false, failed: signInFail(true)};
    }
  };

  const handleUnauthorized = async (err: unknown): Promise<CallOutcome> => {
    if (!isUnauthorized(err) || !active.lostSignIn) throw err;
    active.lostSignIn();

    return signInAndRetry(true);
  };

  const recover = async (err: unknown): Promise<CallOutcome> => {
    // Another parallel call may have moved `active.state` to `needs-auth` while this call was in flight.
    if ((active.state as Connection['state']) === 'needs-auth')
      return signInAndRetry(true);

    if (
      (isSessionExpired(err) ||
        (active.client !== client && !signal.aborted)) &&
      active.reconnect
    ) {
      const fresh = await active.reconnect(client);

      if (!fresh) {
        if ((active.state as Connection['state']) === 'needs-auth')
          return signInAndRetry(true);
        throw err;
      }

      try {
        return {ok: true, result: await invoke(fresh)};
      } catch (retryErr) {
        return handleUnauthorized(retryErr);
      }
    }

    return handleUnauthorized(err);
  };

  let result: CallToolResult;

  try {
    result = await withReadRetries(
      active,
      client,
      tool,
      signal,
      invoke,
      steered,
    );
  } catch (err) {
    // A parallel reconnect must not replay a failed write or reset the retry limit.
    if (err instanceof TemporaryToolError || signal.aborted) throw err;
    const outcome = await recover(err);
    if (!outcome.ok) return outcome.failed;
    result = outcome.result;
  }

  const {text, images} = formatResult(result);
  const base = result.isError
    ? {ok: false, output: text, summary: `${label} failed`}
    : ok(text, label);

  return images.length > 0 ? {...base, images} : base;
}

/** No sign-in, retries, session recovery or server errors on this path. */
async function callRunTool(
  conn: Connection,
  tool: string,
  input: Record<string, unknown>,
  {signal, subagent, approved}: Parameters<Tool['run']>[1],
): Promise<ToolResult> {
  if (
    conn.state !== 'connected' ||
    !conn.client ||
    !conn.runAccess ||
    signal.aborted
  )
    return fail('MCP server unavailable.');

  const {grants, timeoutMs, scrub, writes} = conn.runAccess;
  const access = grants.get(tool);
  // Both call_tool and run_script carry the session's approval into run().
  const writeApproved =
    access === 'write' &&
    !subagent &&
    approved?.kind === 'mcp' &&
    approved.server === conn.server &&
    approved.tool === tool &&
    writes.delete(approved);

  if (access !== 'read' && !writeApproved)
    return fail('MCP tool not granted for this run.');

  try {
    const result = (await conn.client.callTool(
      {name: tool, arguments: input},
      undefined,
      {signal, timeout: timeoutMs},
    )) as CallToolResult;

    const {text, images} = formatResult(result);
    const label = `${conn.server} › ${tool}`;

    const safeImages = images.filter(image => {
      const data = Buffer.from(image.data).toString();

      return scrub(data) === data;
    });

    return {
      ok: !result.isError,
      output: scrub(text),
      summary: scrub(result.isError ? `${label} failed` : label),
      ...(safeImages.length && {images: safeImages}),
    };
  } catch {
    return fail(signal.aborted ? 'MCP call cancelled.' : 'MCP call failed.');
  }
}

export interface RawToolResult {
  ok: boolean;
  text: string;
  structuredContent?: unknown;
  needsAuth?: boolean;
  error?: string;
}

/**
 * Host-side raw MCP tool call outside an LLM turn: no interactive approval prompt and no disk spilling.
 */
export async function callToolRaw(
  conn: Connection,
  tool: string,
  input: Record<string, unknown>,
  signal?: AbortSignal,
): Promise<RawToolResult> {
  const active = activeConnection(conn);
  // Raw host calls have no session authorization and are desktop-only.
  if (active.runAccess)
    return {ok: false, text: '', error: 'Raw MCP calls are disabled for runs.'};
  let client = active.client;
  if (!client && active.reconnecting) client = await active.reconnecting;

  if (active.state === 'needs-auth') {
    return {
      ok: false,
      text: '',
      needsAuth: true,
      error: `The ${active.server} MCP server needs sign-in.`,
    };
  }

  if (active.state !== 'connected' || !client) {
    return {
      ok: false,
      text: '',
      error: `The ${active.server} MCP server isn't connected.`,
    };
  }

  const invoke = (c: Client) =>
    c.callTool({name: tool, arguments: input}, undefined, {
      ...(signal ? {signal} : {}),
      timeout: CALL_TIMEOUT_MS,
      resetTimeoutOnProgress: true,
    }) as Promise<CallToolResult>;

  let result: CallToolResult;

  try {
    result = await withReadRetries(active, client, tool, signal, invoke);
  } catch (err) {
    if (err instanceof TemporaryToolError || signal?.aborted) {
      return {
        ok: false,
        text: '',
        error: err instanceof Error ? err.message : String(err),
      };
    }

    if ((active.state as Connection['state']) === 'needs-auth') {
      return {
        ok: false,
        text: '',
        needsAuth: true,
        error: `The ${active.server} MCP server needs sign-in.`,
      };
    }

    if (
      (isSessionExpired(err) ||
        (active.client !== client && !signal?.aborted)) &&
      active.reconnect
    ) {
      const fresh = await active.reconnect(client);

      if (!fresh) {
        if ((active.state as Connection['state']) === 'needs-auth') {
          return {
            ok: false,
            text: '',
            needsAuth: true,
            error: `The ${active.server} MCP server needs sign-in.`,
          };
        }

        return {
          ok: false,
          text: '',
          error: err instanceof Error ? err.message : String(err),
        };
      }

      try {
        result = await invoke(fresh);
      } catch (retryErr) {
        if (isUnauthorized(retryErr) && active.lostSignIn) {
          active.lostSignIn();

          return {
            ok: false,
            text: '',
            needsAuth: true,
            error: `The ${active.server} MCP server needs sign-in.`,
          };
        }

        return {
          ok: false,
          text: '',
          error:
            retryErr instanceof Error ? retryErr.message : String(retryErr),
        };
      }
    } else if (isUnauthorized(err) && active.lostSignIn) {
      active.lostSignIn();

      return {
        ok: false,
        text: '',
        needsAuth: true,
        error: `The ${active.server} MCP server needs sign-in.`,
      };
    } else {
      return {
        ok: false,
        text: '',
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  const {text} = formatResult(result);

  return {
    ok: !result.isError,
    text,
    ...(result.structuredContent !== undefined
      ? {structuredContent: result.structuredContent}
      : {}),
    ...(result.isError ? {error: text} : {}),
  };
}

function formatResult(result: CallToolResult): {
  text: string;
  images: ToolImage[];
} {
  const images: ToolImage[] = [];
  const parts = (result.content ?? []).map(c => {
    switch (c.type) {
      case 'text':
        return c.text;

      case 'image': {
        const mediaType = normalizeImageMediaType(c.mimeType);

        if (mediaType && c.data) {
          images.push({data: Buffer.from(c.data, 'base64'), mediaType});
        }

        return `[image ${mediaType ?? c.mimeType}]`;
      }

      case 'resource':
        return 'text' in c.resource
          ? c.resource.text
          : `[resource ${c.resource.uri}]`;
      case 'resource_link':
        return `[resource ${c.uri}]`;
      default:
        return `[${c.type}${'mimeType' in c ? ` ${c.mimeType}` : ''}]`;
    }
  });

  if (parts.length === 0 && result.structuredContent)
    parts.push(JSON.stringify(result.structuredContent, null, 2));

  return {text: parts.join('\n') || '(no output)', images};
}

function raceSignal<T>(
  promise: Promise<T>,
  signal: AbortSignal,
): Promise<{done: true; value: T} | {done: false}> {
  if (signal.aborted) return Promise.resolve({done: false});

  return new Promise(resolve => {
    const onAbort = () => resolve({done: false});
    signal.addEventListener('abort', onAbort, {once: true});
    promise.then(
      value => {
        signal.removeEventListener('abort', onAbort);
        resolve({done: true, value});
      },
      () => {
        signal.removeEventListener('abort', onAbort);
        resolve({done: false});
      },
    );
  });
}
